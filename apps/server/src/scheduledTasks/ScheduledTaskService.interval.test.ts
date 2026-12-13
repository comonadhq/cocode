import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import { ProjectId, ProviderInstanceId, ScheduledTaskUpsertInput } from "@cocode/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import { afterEach, vi } from "vite-plus/test";

import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";
import { ServerActivation } from "../serverActivation.ts";
import * as ScheduledTaskService from "./ScheduledTaskService.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";

afterEach(() => vi.unstubAllEnvs());

const dependencies = Layer.mergeAll(
  NodeCrypto.layer,
  Scheduler.layer,
  Layer.mock(ThreadLaunchService.ThreadLaunchService)({
    launch: () => Effect.die("synthetic dispatch failure"),
    isNonGitProject: () => Effect.succeed(false),
  }),
  Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
    namedProjectsRoot: "/projects",
    isScratchProject: () => Effect.succeed(false),
  }),
  Layer.mock(ThreadManagementService.ThreadManagementService)({}),
  Layer.mock(SecretRequests.SecretRequests)({}),
);
const serviceLayer = ScheduledTaskService.layer.pipe(
  Layer.provide(ManagedPolicy.layerTest()),
  Layer.provide(dependencies),
);
const decodeInput = Schema.decodeUnknownEffect(ScheduledTaskUpsertInput);
const input = {
  commandId: "interval-duration",
  title: "Interval review",
  prompt: "Review the open pull requests.",
  enabled: true,
  projectId: "project-interval-duration",
  workspaceStrategy: { type: "root" },
  modelSelection: { instanceId: "codex", model: "gpt-5.4" },
  runtimeMode: "full-access",
  interactionMode: "default",
};

it.effect.each([
  {
    zone: "America/New_York",
    from: "2026-03-08T06:30:00.000Z",
    everyMs: 7_200_000,
    expected: "2026-03-08T08:30:00.000Z",
  },
  {
    zone: "America/New_York",
    from: "2026-11-01T05:30:00.000Z",
    everyMs: 7_200_000,
    expected: "2026-11-01T07:30:00.000Z",
  },
  {
    zone: "America/New_York",
    from: "2026-11-01T06:30:00.000Z",
    everyMs: 60_000,
    expected: "2026-11-01T06:31:00.000Z",
  },
  {
    zone: "UTC",
    from: "2026-11-01T06:30:00.000Z",
    everyMs: 60_000,
    expected: "2026-11-01T06:31:00.000Z",
  },
  {
    zone: "Asia/Tokyo",
    from: "2026-03-08T06:30:00.000Z",
    everyMs: 7_200_000,
    expected: "2026-03-08T08:30:00.000Z",
  },
] as const)("persists elapsed interval $zone from $from", ({ zone, from, everyMs, expected }) =>
  Effect.gen(function* () {
    vi.stubEnv("TZ", zone);
    yield* TestClock.setTime(Date.parse(from));
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const decoded = yield* decodeInput({ ...input, schedule: { type: "interval", everyMs } });
      const created = yield* service.upsert(decoded);
      expect(created.task.nextRunAt).toBe(expected);
      expect((yield* service.list()).tasks[0]?.nextRunAt).toBe(expected);

      const paused = yield* service.setEnabled({ id: created.task.id, enabled: false });
      expect(paused.task.nextRunAt).toBeNull();
      const resumed = yield* service.setEnabled({ id: created.task.id, enabled: true });
      expect(resumed.task.nextRunAt).toBe(expected);

      // Exercise completion rescheduling without starting any provider process.
      const completed = yield* service.runNow({ id: created.task.id });
      expect(completed.task.lastRunStatus).toBe("failed");
      expect(completed.threadId).toBeNull();
      expect(completed.task.runCount).toBe(1);
      expect(completed.task.nextRunAt).toBe(expected);
      expect((yield* service.list()).tasks[0]?.nextRunAt).toBe(expected);
    }).pipe(Effect.provide(serviceLayer));
  }).pipe(
    // Keep the real scheduler parked while exercising finite service actions.
    Effect.provideService(ServerActivation, Effect.never),
    Effect.provide(SqlitePersistence.layerMemory),
  ),
);

it.effect.each([
  { from: "2026-03-07T23:30:00.000Z", expected: "2026-03-08T13:00:00.000Z" },
  { from: "2026-10-31T23:30:00.000Z", expected: "2026-11-01T14:00:00.000Z" },
] as const)("keeps fixed-time schedules on the local calendar from $from", ({ from, expected }) =>
  Effect.gen(function* () {
    vi.stubEnv("TZ", "America/New_York");
    yield* TestClock.setTime(Date.parse(from));
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const decoded = yield* decodeInput({
        ...input,
        schedule: { type: "fixed_time", timeOfDay: "09:00" },
      });
      const created = yield* service.upsert(decoded);
      expect(created.task.nextRunAt).toBe(expected);
      expect((yield* service.list()).tasks[0]?.nextRunAt).toBe(expected);
    }).pipe(Effect.provide(serviceLayer));
  }).pipe(
    Effect.provideService(ServerActivation, Effect.never),
    Effect.provide(SqlitePersistence.layerMemory),
  ),
);

const slowLaunchLayer = ScheduledTaskService.layer.pipe(
  Layer.provide(ManagedPolicy.layerTest()),
  Layer.provide(
    Layer.merge(
      dependencies,
      Layer.mock(ThreadLaunchService.ThreadLaunchService)({
        launch: () => TestClock.adjust("2 minutes").pipe(Effect.andThen(Effect.die("synthetic"))),
      }),
    ),
  ),
);

it.effect("runs a one-time schedule once and rejects past times", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-11-01T07:59:00.000Z"));
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const decoded = yield* decodeInput({
        ...input,
        schedule: { type: "once", runAt: "2026-11-01T03:00:00-05:00" },
      });
      const created = yield* service.upsert(decoded);
      expect(created.task.schedule).toEqual({ type: "once", runAt: "2026-11-01T08:00:00.000Z" });
      expect(created.task.nextRunAt).toBe("2026-11-01T08:00:00.000Z");

      const early = yield* service.runNow({ id: created.task.id });
      expect(early.task.nextRunAt).toBe("2026-11-01T08:00:00.000Z");

      const due = yield* service.runNow({ id: created.task.id });
      expect(due.task.nextRunAt).toBeNull();
      expect((yield* service.list()).tasks[0]?.nextRunAt).toBeNull();

      yield* service.setEnabled({ id: created.task.id, enabled: false });
      const resumed = yield* service
        .setEnabled({ id: created.task.id, enabled: true })
        .pipe(Effect.flip);
      expect(resumed.message).toBe("The run time has passed. Pick a time in the future.");

      const past = yield* service
        .upsert({ ...decoded, commandId: undefined, title: "Late" })
        .pipe(Effect.flip);
      expect(past.message).toBe("The run time has passed. Pick a time in the future.");
    }).pipe(Effect.provide(slowLaunchLayer));
  }).pipe(
    Effect.provideService(ServerActivation, Effect.never),
    Effect.provide(SqlitePersistence.layerMemory),
  ),
);

const ONCE = { type: "once", runAt: "2026-11-01T08:00:00Z" } as const;
const MOVED = "2030-01-01T00:00:00.000Z";

const onceInput = {
  ...input,
  commandId: "once-race",
  schedule: { type: "once", runAt: "2026-11-01T08:00:00Z" },
};

it.effect.each([
  { change: "a run completes", saved: ONCE, edited: ONCE, pause: false, expected: MOVED },
  {
    change: "a run completes during a padded-time edit",
    saved: { type: "fixed_time", timeOfDay: "9:00" },
    edited: { type: "fixed_time", timeOfDay: "09:00" },
    pause: false,
    expected: MOVED,
  },
  {
    change: "another client pauses the task",
    saved: ONCE,
    edited: ONCE,
    pause: true,
    expected: "2026-11-01T08:00:00.000Z",
  },
] as const)(
  "a title save keeps the stored next run only while nothing else changed: $change",
  ({ saved, edited, pause, expected }) =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-11-01T07:00:00.000Z"));
      const writeMidSave = Layer.unwrap(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          return Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
            namedProjectsRoot: "/projects",
            isScratchProject: () =>
              sql`UPDATE scheduled_tasks SET next_run_at = ${MOVED}, enabled = ${pause ? 0 : 1}`.pipe(
                Effect.as(false),
                Effect.orDie,
              ),
          });
        }),
      );
      const layer = ScheduledTaskService.layer.pipe(
        Layer.provide(ManagedPolicy.layerTest()),
        Layer.provide(Layer.merge(dependencies, writeMidSave)),
      );
      yield* Effect.gen(function* () {
        const service = yield* ScheduledTaskService.ScheduledTaskService;
        const worktree = { type: "worktree", baseRef: "main" };
        yield* service.upsert(
          yield* decodeInput({
            ...onceInput,
            schedule: saved,
            workspaceStrategy: { type: "root" },
          }),
        );
        const renamed = yield* service.upsert(
          yield* decodeInput({
            ...onceInput,
            schedule: edited,
            workspaceStrategy: worktree,
            title: "Renamed",
          }),
        );
        expect(renamed.task.enabled).toBe(true);
        expect(renamed.task.nextRunAt).toBe(expected);
      }).pipe(Effect.provide(layer));
    }).pipe(
      Effect.provideService(ServerActivation, Effect.never),
      Effect.provide(SqlitePersistence.layerMemory),
    ),
);

it.effect("reports the stored task when the row was replaced during the run", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-11-01T07:00:00.000Z"));
    const replaceRowDuringLaunch = Layer.unwrap(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        return Layer.mock(ThreadLaunchService.ThreadLaunchService)({
          launch: () =>
            sql`UPDATE scheduled_tasks SET last_run_status = 'never', last_run_at = NULL, run_count = 0`.pipe(
              Effect.orDie,
              Effect.andThen(Effect.die("synthetic dispatch failure")),
            ),
        });
      }),
    );
    const layer = ScheduledTaskService.layer.pipe(
      Layer.provide(ManagedPolicy.layerTest()),
      Layer.provide(Layer.merge(dependencies, replaceRowDuringLaunch)),
    );
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const created = yield* service.upsert(yield* decodeInput(onceInput));
      const ran = yield* service.runNow({ id: created.task.id });
      expect(ran.task.runCount).toBe(0);
      expect(ran.task.lastRunStatus).toBe("never");
    }).pipe(Effect.provide(layer));
  }).pipe(
    Effect.provideService(ServerActivation, Effect.never),
    Effect.provide(SqlitePersistence.layerMemory),
  ),
);

it.effect.each([
  { outcome: "edit", exit: 0, launches: 0, status: "never" },
  { outcome: "policy", exit: 0, launches: 0, status: "failed" },
  { outcome: "bound", exit: 0, launches: 1, status: "failed" },
  { outcome: "vanished", exit: 0, launches: 0, status: "failed" },
  { outcome: "move", exit: 0, launches: 0, status: "failed" },
  { outcome: "interrupt", exit: 0, launches: 0, status: "never" },
  { outcome: "pass", exit: 0, launches: 1, status: "failed" },
  { outcome: "deny", exit: 1, launches: 0, status: "never" },
  { outcome: "spawn", exit: 0, launches: 0, status: "failed" },
  { outcome: "timeout", exit: 0, launches: 0, status: "failed" },
  { outcome: "removed", exit: 0, launches: 0, status: "failed" },
  { outcome: "pause", exit: 0, launches: 0, status: "never" },
])(
  "[control:sync-gate] checks the saved checkout before a scheduled run with $outcome",
  ({ outcome, exit, launches, status }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const checkout = yield* fs.makeTempDirectoryScoped();
      const checks = yield* Ref.make<Array<string | undefined>>([]);
      const sends = yield* Ref.make(0);
      const started = yield* Deferred.make<Fiber.Fiber<unknown, unknown>>();
      const finish = yield* Deferred.make<void>();
      const due = yield* Deferred.make<Effect.Effect<void>>();
      const bound = ["bound", "vanished", "move"].includes(outcome);
      const root = yield* fs.makeTempDirectoryScoped();
      const owner = yield* Ref.make(ProjectId.make(input.projectId));
      const suspended = ["pause", "edit", "interrupt", "move"].includes(outcome);
      const fixtureDispatch = Ref.update(sends, (n) => n + 1).pipe(
        Effect.andThen(Effect.die("fixture dispatch")),
      );
      const layer = ScheduledTaskService.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            dependencies,
            outcome === "policy"
              ? ManagedPolicy.layerTest({
                  schemaVersion: 1,
                  organization: "Test",
                  limits: { maxRuntimeMode: "approval-required" },
                })
              : ManagedPolicy.layerTest(),
            Layer.succeed(Scheduler.Scheduler, {
              register: <E, R>(name: string, work: Effect.Effect<void, E, R>) =>
                name === "scheduled-tasks"
                  ? Effect.context<R>().pipe(
                      Effect.flatMap((context) =>
                        Deferred.succeed(
                          due,
                          work.pipe(Effect.orDie, Effect.provideContext(context)),
                        ),
                      ),
                      Effect.asVoid,
                    )
                  : Effect.void,
            }),
            Layer.mock(ThreadLaunchService.ThreadLaunchService)({
              launch: () => fixtureDispatch,
              isNonGitProject: () => Effect.succeed(false),
            }),
            Layer.mock(ThreadManagementService.ThreadManagementService)({
              sendToThread: () => fixtureDispatch,
              getThreadShell: (threadId) =>
                Ref.get(owner).pipe(
                  Effect.map((projectId) => {
                    const now = DateTime.makeUnsafe("2026-09-20T00:00:00.000Z");
                    return {
                      id: threadId,
                      projectId,
                      title: "Bound",
                      providerInstanceId: ProviderInstanceId.make("codex"),
                      modelSelection: {
                        instanceId: ProviderInstanceId.make("codex"),
                        model: "gpt-5.4",
                      },
                      runtimeMode: "full-access",
                      interactionMode: "default",
                      branch: null,
                      worktreePath: checkout,
                      activeProviderThreadId: null,
                      lineage: {
                        rootThreadId: threadId,
                        parentThreadId: null,
                        relationshipToParent: null,
                      },
                      forkedFrom: null,
                      createdBy: "user",
                      creationSource: "web",
                      activeRunId: null,
                      latestRunId: null,
                      status: "idle",
                      pendingRuntimeRequest: null,
                      latestVisibleMessage: null,
                      latestUserMessageAt: null,
                      hasActionableProposedPlan: false,
                      itemCount: 0,
                      visibleItemCount: 0,
                      createdAt: now,
                      updatedAt: now,
                      archivedAt: null,
                      settledOverride: null,
                      settledAt: null,
                      lastVisitedAt: null,
                      deletedAt: null,
                    };
                  }),
                ),
            }),
            Layer.mock(ProcessRunner.ProcessRunner)({
              run: ({ cwd }) =>
                Effect.gen(function* () {
                  yield* Ref.update(checks, (previous) => [...previous, cwd]);
                  yield* Deferred.succeed(started, yield* Effect.fiber);
                  if (suspended) yield* Deferred.await(finish);
                  if (outcome === "spawn")
                    return yield* new ProcessRunner.ProcessSpawnError({
                      command: "shell",
                      argumentCount: 2,
                      cause: new Error("Process unavailable"),
                    });
                  return {
                    stdout: "",
                    stderr: "",
                    code: ChildProcessSpawner.ExitCode(exit),
                    timedOut: outcome === "timeout",
                    stdoutTruncated: false,
                    stderrTruncated: false,
                    stdoutInvalidUtf8: false,
                    stderrInvalidUtf8: false,
                  };
                }),
            }),
          ),
        ),
      );
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`INSERT INTO projection_projects ${sql.insert({
          project_id: input.projectId,
          title: "Project",
          workspace_root: root,
          scripts_json: "[]",
          created_at: "2026-11-01T08:00:00.000Z",
          updated_at: "2026-11-01T08:00:00.000Z",
        })}`;
        const service = yield* ScheduledTaskService.ScheduledTaskService;
        const draft = {
          ...input,
          runtimeMode: "approval-required",
          ...(bound
            ? {
                workspaceStrategy: { type: "root" },
                threadId: "thread:scheduled",
                schedule: { type: "once", runAt: "1970-01-01T00:01:00.000Z" },
              }
            : {
                workspaceStrategy: { type: "existing_worktree", worktreePath: checkout },
                schedule: { type: "interval", everyMs: 60000 },
              }),
        };
        const { task } = yield* service.upsert(
          yield* decodeInput({ ...draft, gateScript: "test -f ready" }),
        );
        const edited = yield* service.upsert(
          yield* decodeInput({ ...draft, id: task.id, title: "Edited" }),
        );
        expect(edited.task.gateScript).toBe("test -f ready");
        if (outcome === "removed" || outcome === "vanished")
          yield* fs.remove(checkout, { recursive: true });
        yield* TestClock.adjust("61 seconds");
        const work = yield* Deferred.await(due);
        yield* work;
        const refused = ["vanished", "policy", "removed"].includes(outcome);
        if (refused) {
          yield* service.subscribeList().pipe(
            Stream.filter((snapshot) => snapshot.tasks[0]?.lastRunStatus === "failed"),
            Stream.runHead,
          );
        } else {
          const running = yield* Deferred.await(started);
          if (outcome === "pause") yield* service.setEnabled({ id: task.id, enabled: false });
          if (outcome === "edit")
            yield* service.upsert(
              yield* decodeInput({ ...draft, id: task.id, prompt: "New prompt" }),
            );
          if (outcome === "move") yield* Ref.set(owner, ProjectId.make("other"));
          if (outcome === "interrupt") yield* Fiber.interrupt(running);
          if (suspended) yield* Deferred.succeed(finish, undefined);
          if (outcome !== "interrupt") expect((yield* Fiber.await(running))._tag).toBe("Success");
        }
        yield* work;
        expect(yield* Ref.get(checks)).toEqual(refused ? [] : [checkout]);
        expect(yield* Ref.get(sends)).toBe(launches);
        const saved = (yield* service.list()).tasks[0];
        expect(saved?.lastRunStatus).toBe(status);
        if (bound) expect(saved?.nextRunAt).toBeNull();
        if (outcome === "spawn") expect(saved?.lastRunError).toBe("The gate script could not run.");
        if (outcome === "timeout") expect(saved?.lastRunError).toContain("timed out");
        if (outcome === "removed") expect(saved?.lastRunError).toContain("checkout");
        if (outcome === "deny") {
          yield* service.runNow({ id: task.id }).pipe(Effect.result);
          expect(yield* Ref.get(sends)).toBe(1);
          expect(yield* Ref.get(checks)).toEqual([checkout]);
          const cleared = yield* service.upsert(
            yield* decodeInput({ ...draft, id: task.id, gateScript: null }),
          );
          expect(cleared.task.gateScript).toBeUndefined();
        }
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.provide(Layer.merge(SqlitePersistence.layerMemory, NodeFileSystem.layer))),
);
