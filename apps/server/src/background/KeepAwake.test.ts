import * as HostProcess from "@cocode/shared/HostProcess";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import { type ChildProcess, ChildProcessSpawner } from "effect/process";
import * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";
import * as Settings from "../serverSettings.ts";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as KeepAwake from "./KeepAwake.ts";

describe("KeepAwake.holdWhileWanted", () => {
  it.effect("keeps one hold across a gap shorter than the grace and releases after it", () =>
    Effect.gen(function* () {
      const wanted = yield* Queue.unbounded<boolean>();
      const transitions = yield* Queue.unbounded<"held" | "released">();
      const hold = Effect.acquireRelease(Queue.offer(transitions, "held"), () =>
        Queue.offer(transitions, "released"),
      ).pipe(Effect.andThen(Effect.never), Effect.scoped);
      yield* KeepAwake.holdWhileWanted(Stream.fromQueue(wanted), hold, "60 seconds").pipe(
        Effect.forkScoped,
      );

      yield* Queue.offer(wanted, true);
      expect(yield* Queue.take(transitions)).toBe("held");

      yield* Queue.offer(wanted, false);
      yield* TestClock.adjust("30 seconds");
      yield* Queue.offer(wanted, true);
      yield* TestClock.adjust("120 seconds");
      expect(yield* Queue.size(transitions)).toBe(0);

      yield* Queue.offer(wanted, false);
      yield* TestClock.adjust("120 seconds");
      expect(yield* Queue.take(transitions)).toBe("released");
      expect(yield* Queue.size(transitions)).toBe(0);
    }),
  );
});

it.effect(
  "[control:sync-fix-53574] pull request watches keep the machine awake only while checks run on a live thread",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const at = "2026-09-01T00:00:00.000Z";
      const insertThread = (
        id: string,
        watch: object | undefined,
        options: { source?: string; archived?: boolean; deleted?: boolean } = {},
      ) =>
        sql`
          INSERT INTO orchestration_v2_projection_threads (
            thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
            created_at, updated_at, archived_at, deleted_at, payload_json
          ) VALUES (
            ${id}, 'project-1', ${id}, 'codex', 'full-access', 'default', ${at}, ${at},
            ${options.archived ? at : null}, ${options.deleted ? at : null},
            ${JSON.stringify({
              pullRequests: [
                {
                  host: "github.com",
                  repository: "acme/web",
                  number: 7,
                  source: options.source ?? "manual",
                  ...(watch === undefined ? {} : { watch }),
                },
              ],
            })}
          )
        `;

      yield* insertThread("unwatched", undefined);
      yield* insertThread("waiting-on-review", { checksPending: false });
      yield* insertThread("archived", { checksPending: true }, { archived: true });
      yield* insertThread("deleted", { checksPending: true }, { deleted: true });
      yield* insertThread("dismissed", { checksPending: true }, { source: "stack-dismissed" });
      yield* sql`INSERT INTO orchestration_v2_projection_threads (
        thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
        created_at, updated_at, payload_json
      ) VALUES ('not-json', 'project-1', 'not-json', 'codex', 'full-access', 'default',
        ${at}, ${at}, 'not json')`;
      expect(yield* KeepAwake.hasActiveWork).toBe(false);

      yield* insertThread("checks-unread", {});
      expect(yield* KeepAwake.hasActiveWork).toBe(true);
      yield* sql`DELETE FROM orchestration_v2_projection_threads WHERE thread_id = 'checks-unread'`;

      yield* insertThread("checks-running", { checksPending: true });
      expect(yield* KeepAwake.hasActiveWork).toBe(true);
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect(
  "[control:sync-fix-51700] ties the Linux sleep inhibitor to the server without watching device writes",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TEMP TABLE orchestration_v2_projection_runs (status TEXT)`;
      yield* sql`INSERT INTO orchestration_v2_projection_runs VALUES ('running')`;
      const commands = yield* Queue.unbounded<ChildProcess.Command>();
      const spawner = ChildProcessSpawner.make((command) =>
        Queue.offer(commands, command).pipe(Effect.andThen(Effect.never)),
      );
      const dependencies = Layer.mergeAll(
        FileSystem.layerNoop({}),
        Layer.succeed(HostProcess.Platform, "linux"),
        Layer.succeed(HostProcess.Environment, {}),
        Settings.layerTest({ keepAwakeWhileAgentsWork: true }),
        Layer.mock(OrchestrationEventStore.OrchestrationEventStore)({
          latestApplicationSequence: Effect.succeed(0),
          streamApplicationEvents: () => Stream.never,
        }),
        Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
      );
      yield* Layer.build(KeepAwake.layer.pipe(Layer.provide(dependencies)));
      expect(yield* Queue.take(commands)).toMatchObject({
        command: "systemd-inhibit",
        args: [
          "--what=sleep",
          "--who=CoCode",
          "--why=Agents are working",
          "--mode=block",
          "sh",
          "-c",
          'echo && while kill -0 "$0" 2>/dev/null; do sleep 5; done',
          String(process.pid),
        ],
        options: { stdin: "ignore", shell: false, detached: false },
      });
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);
