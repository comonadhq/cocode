import { assert, describe, it } from "@effect/vitest";
import * as NodeSqliteClient from "@cocode/shared/nodeSqliteClient";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as CliError from "effect/cli/CliError";
import * as SqlClient from "effect/sql/SqlClient";
import * as Ref from "effect/Ref";
import * as Logger from "effect/Logger";
import * as Console from "effect/Console";
import * as NodeUtil from "node:util";
import {
  CommandId,
  EnvironmentId,
  EventId,
  MessageId,
  ProjectId,
  ThreadId,
} from "@cocode/contracts/baseSchemas";
import type { OrchestrationV2AppThread } from "@cocode/contracts/orchestrationV2";
import { ProviderInstanceId } from "@cocode/contracts/providerInstance";
import { serializeAssistantCitation } from "@cocode/shared/assistantCitations";
import type { DatabaseMigrationProgress as Progress } from "@cocode/contracts/server";
import {
  databaseMigrationProgress,
  DATABASE_MIGRATION_PROGRESS_MESSAGE,
} from "@cocode/shared/databaseMigrationLog";
import * as DatabaseMigrationProgress from "./DatabaseMigrationProgress.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as EventStore from "../orchestration-v2/EventStore.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as SqlitePersistence from "./Sqlite.ts";

import { BUILD_MIGRATION_HEAD, migrationManifest, runMigrations } from "./Migrations.ts";
import installedQueuedTurnInputIndex from "./Migrations/090_QueuedTurnInputIndex.ts";

const v2Migrations = migrationManifest.filter(([id]) => id >= 55);
const newerMigrationId = BUILD_MIGRATION_HEAD + 1;

const history = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly migration_id: number; readonly name: string }>`
    SELECT migration_id, name FROM effect_sql_migrations ORDER BY migration_id
  `;
  return rows.map((row) => [row.migration_id, row.name] as const);
});

const v2TableCount = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'orchestration_v2_%'
  `;
  return rows.length;
});

describe("runMigrations", () => {
  it.effect.each(["image/png", "IMAGE/PNG"])(
    "[control:post-140-sqlite-upgrade] strips %s bytes from projections and the event log on upgrade",
    (mimeType) =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* runMigrations({ toMigrationInclusive: 130 });
        const receiptIndex = sql`
        SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_orch_command_receipts_sequence'
      `;
        assert.deepStrictEqual(yield* receiptIndex, [
          { name: "idx_orch_command_receipts_sequence" },
        ]);
        const data = "iVBORw0KGgo".padEnd(4096, "A");
        const payload = JSON.stringify({
          id: "item-read",
          threadId: "thread-1",
          type: "dynamic_tool",
          status: "completed",
          toolName: "Read",
          viewedImagePath: "/repo/shot.png",
          output:
            mimeType === "image/png"
              ? {
                  content: [
                    { type: "image", source: { type: "base64", data, media_type: mimeType } },
                  ],
                  structuredContent: { type: "image", file: { type: mimeType, sizeBytes: 3072 } },
                }
              : { result: { mimeType, data } },
        });
        yield* sql`
        INSERT INTO orchestration_v2_projection_turn_items (
          turn_item_id, thread_id, ordinal, type, status, updated_at, payload_json
        ) VALUES (
          'item-read', 'thread-1', 1, 'dynamic_tool', 'completed', '2026-12-01T00:00:00.000Z', ${payload}
        )
      `;
        yield* sql`
        INSERT INTO orchestration_events (
          event_id, aggregate_kind, stream_id, stream_version, event_type, occurred_at,
          command_id, causation_event_id, correlation_id, actor_kind, payload_json, metadata_json,
          application_event_version
        ) VALUES (
          'event-read', 'thread', 'thread-1', 0, 'turn-item.updated', '2026-12-01T00:00:00.000Z',
          NULL, NULL, NULL, 'provider', ${payload}, '{}', 2
        )
      `;

        yield* runMigrations();

        const [row] = yield* sql<{ readonly payload_json: string }>`
        SELECT payload_json FROM orchestration_v2_projection_turn_items WHERE turn_item_id = 'item-read'
      `;
        assert.isDefined(row);
        assert.notInclude(row?.payload_json ?? "", data);
        assert.include(row?.payload_json ?? "", '"viewedImagePath":"/repo/shot.png"');
        assert.include(row?.payload_json ?? "", '"sizeBytes":3072');
        const [event] = yield* sql<{ readonly payload_json: string }>`
        SELECT payload_json FROM orchestration_events WHERE event_id = 'event-read'
      `;
        assert.strictEqual(event?.payload_json, row?.payload_json);
        assert.deepStrictEqual(yield* receiptIndex, []);
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("builds the authored and resuming message indexes past a malformed user message", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 189 });
      yield* sql`
        INSERT INTO orchestration_v2_projection_messages
          (message_id, thread_id, role, streaming, created_at, updated_at, payload_json)
        VALUES ('broken', 'thread-a', 'user', 0, '2026-01-01', '2026-01-01', 'not json')
      `;

      yield* runMigrations({ toMigrationInclusive: 193 });

      const indexes = yield* sql`PRAGMA index_list(orchestration_v2_projection_messages)`;
      assert.includeMembers(
        indexes.map((index) => index.name),
        [
          "orchestration_v2_projection_messages_latest_authored_idx",
          "orchestration_v2_projection_messages_resuming_idx",
        ],
      );
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("refreshes the search text of settled messages with multiline or quoted code", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 194 });
      const code = "Find `before\nold\\_東京\nafter`.";
      const stale = "Find `before\nold_東京\nafter`.";
      const quote = serializeAssistantCitation({
        version: 1,
        environmentId: EnvironmentId.make("environment"),
        threadId: ThreadId.make("thread"),
        messageId: MessageId.make("message"),
        text: "東京",
        start: 0,
        end: 2,
        prefix: "",
        suffix: "",
      });
      const insert = (
        id: string,
        streaming: number,
        text: string,
        searchText: string | null,
      ) => sql`
        INSERT INTO orchestration_v2_projection_messages (
          message_id, thread_id, role, streaming, created_at, updated_at, payload_json, search_text
        ) VALUES (
          ${id}, 'thread', 'user', ${streaming}, '2026-12-01T00:00:00.000Z',
          '2026-12-01T00:00:00.000Z', ${JSON.stringify({ text })}, ${searchText}
        )
      `;
      yield* insert("code", 0, code, stale);
      yield* insert("quote", 0, `See \`${quote}\`.`, null);
      yield* insert("streaming", 1, code, stale);

      yield* runMigrations({ toMigrationInclusive: 195 });

      const rows = yield* sql`
        SELECT message_id, search_text, cjk_bigrams
        FROM orchestration_v2_projection_messages ORDER BY message_id
      `;
      assert.deepStrictEqual(rows, [
        { message_id: "code", search_text: null, cjk_bigrams: "東京" },
        { message_id: "quote", search_text: "See `東京`.", cjk_bigrams: "東京" },
        { message_id: "streaming", search_text: stale, cjk_bigrams: null },
      ]);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("backfills each thread head and retains item order across the progress migration", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 200 });
      const at = "2026-01-01T00:00:00.000Z";
      for (const id of ["a", "b"])
        yield* sql`
        INSERT INTO orchestration_v2_projection_threads(thread_id,project_id,title,default_provider,runtime_mode,interaction_mode,created_at,updated_at,payload_json)
        VALUES(${id},'p',${id},'codex','full-access','default',${at},${at},'{}')`;
      yield* sql`INSERT INTO orchestration_events(event_id,aggregate_kind,stream_id,stream_version,event_type,occurred_at,actor_kind,payload_json,metadata_json,application_event_version)
        VALUES ('e1','thread','a',1,'thread.created',${at},'user','{}','{}',2), ('e2','thread','b',1,'thread.created',${at},'user','{}','{}',2),
          ('e3','thread','a',2,'turn-item.updated',${at},'user','{}','{}',2)`;
      yield* sql`INSERT INTO orchestration_v2_projection_turn_items(turn_item_id,thread_id,ordinal,type,status,updated_at,payload_json)
        VALUES('i','a',12,'command_execution','running',${at},'{}')`;
      yield* runMigrations();
      assert.deepEqual(
        (yield* sql`SELECT last_sequence FROM orchestration_v2_projection_threads ORDER BY thread_id`).map(
          (row) => row.last_sequence,
        ),
        [3, 2],
      );
      assert.deepEqual(
        (yield* sql`SELECT ordinal FROM orchestration_v2_projection_turn_items INDEXED BY orchestration_v2_projection_turn_items_window_ordinal_idx WHERE inline_work_output >= 0 AND thread_id='a'`).map(
          (row) => row.ordinal,
        ),
        [12],
      );
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("refuses to start when another migration took a V2 id", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 54 });
      yield* sql`
        INSERT INTO effect_sql_migrations (migration_id, name) VALUES (55, 'FutureMainMigration')
      `;
      const before = yield* history;

      assert.deepStrictEqual(yield* runMigrations({ toMigrationInclusive: 54 }), []);
      const exit = yield* Effect.exit(runMigrations());

      assert.isTrue(Exit.isFailure(exit));
      assert.include(String(exit), "55_OrchestrationV2 (recorded: FutureMainMigration)");
      assert.deepStrictEqual(yield* history, before);
      assert.strictEqual(yield* v2TableCount, 0);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("upgrades a database at exactly 54, then rechecks it without a write lock", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 54 });
      const current = yield* Ref.make<Progress | null>(null);
      const steps: Array<Progress | null> = [];
      const loggedSteps: Array<Progress | null> = [];
      let output = "";
      const pretty = Logger.consolePretty({ mode: "tty", colors: false });
      const logger = Logger.make((options) => {
        pretty.log(options);
        if (String(options.message).startsWith(DATABASE_MIGRATION_PROGRESS_MESSAGE)) {
          steps.push(Ref.getUnsafe(current));
          loggedSteps.push(databaseMigrationProgress(output.slice(-4_000)));
        }
      });
      assert.deepStrictEqual(
        yield* runMigrations().pipe(
          Effect.provideService(DatabaseMigrationProgress.DatabaseMigrationProgress, { current }),
          Effect.provide(Logger.layer([logger], { mergeWithExisting: false })),
          Effect.provideService(Console.Console, {
            ...globalThis.console,
            log: (...args) => {
              output += `${NodeUtil.format(...args)}\n`;
            },
          }),
        ),
        v2Migrations,
      );
      assert.deepStrictEqual(
        steps.map((step) => step && { current: step.current, total: step.total }),
        v2Migrations.map((_, index) => ({ current: index + 1, total: v2Migrations.length })),
      );
      assert.isTrue(steps.some((step) => step?.long));
      assert.deepStrictEqual(loggedSteps, steps);
      assert.isNull(yield* Ref.get(current));
      assert.deepStrictEqual(
        yield* runMigrations().pipe(
          Effect.provideService(DatabaseMigrationProgress.DatabaseMigrationProgress, { current }),
        ),
        [],
      );
      assert.isNull(yield* Ref.get(current));
      assert.deepStrictEqual(yield* history, migrationManifest);
      assert.isAbove(yield* v2TableCount, 0);

      yield* sql`PRAGMA query_only = ON`;
      assert.deepStrictEqual(yield* runMigrations(), []);
      assert.deepStrictEqual(yield* history, migrationManifest);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("keeps the migrations that finished before a later one failed", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 85 });
      yield* sql`CREATE TABLE orchestration_v2_projection_turn_item_counts (thread_id TEXT)`;

      const current = yield* Ref.make<Progress | null>(null);
      const exit = yield* Effect.exit(
        runMigrations().pipe(
          Effect.provideService(DatabaseMigrationProgress.DatabaseMigrationProgress, { current }),
        ),
      );

      assert.isTrue(Exit.isFailure(exit));
      assert.isNull(yield* Ref.get(current));
      assert.deepStrictEqual(
        yield* history,
        migrationManifest.filter(([id]) => id <= 88),
      );
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect.each([89, 95])(
    "[control:int-queued-index-repair] preserves legacy items and indexes queued input from migration %s",
    (from) =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* runMigrations({ toMigrationInclusive: from });
        const originalHistory = yield* history;
        const insertItem = (id: string, type: string, payload: string) => sql`
          INSERT INTO orchestration_v2_projection_turn_items (
            turn_item_id, thread_id, run_id, ordinal, type, status, updated_at, payload_json
          )
          VALUES (${id}, 'thread-1', ${id}, 1, ${type}, 'completed', '2026-01-01T00:00:00Z', ${payload})
        `;
        const malformed = "{not json";
        const queued = '{"inputIntent":"queued_turn"}';
        if (from === 89) {
          yield* insertItem("legacy", "user_message", malformed);
        } else {
          yield* sql`DROP INDEX orchestration_v2_projection_turn_items_queued_input_idx`;
          yield* installedQueuedTurnInputIndex;
        }
        yield* insertItem("queued", "user_message", queued);
        yield* insertItem("assistant", "assistant_message", queued);
        yield* insertItem("ordinary", "user_message", '{"inputIntent":"turn_start"}');

        yield* runMigrations();
        yield* insertItem("later", "user_message", malformed);
        assert.deepStrictEqual(
          (yield* history).filter(([id]) => id <= from),
          originalHistory,
        );
        assert.deepStrictEqual(yield* runMigrations(), []);
        const legacy = yield* sql`
          SELECT turn_item_id, payload_json FROM orchestration_v2_projection_turn_items
          WHERE turn_item_id IN ('legacy', 'later') ORDER BY turn_item_id
        `;
        assert.deepStrictEqual(legacy, [
          { turn_item_id: "later", payload_json: malformed },
          ...(from === 89 ? [{ turn_item_id: "legacy", payload_json: malformed }] : []),
        ]);
        const indexed = yield* sql`
          SELECT run_id FROM orchestration_v2_projection_turn_items
            INDEXED BY orchestration_v2_projection_turn_items_queued_input_idx
          WHERE type = 'user_message'
            AND CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.inputIntent') END = 'queued_turn'
        `;
        assert.deepStrictEqual(indexed, [{ run_id: "queued" }]);
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("rejects unknown migrations but permits a lower partial target", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();
      assert.deepStrictEqual(yield* runMigrations({ toMigrationInclusive: 55 }), []);
      yield* sql`
        INSERT INTO effect_sql_migrations (migration_id, name)
        VALUES (${newerMigrationId}, 'NewerV2Migration')
      `;

      const failure = yield* Effect.flip(runMigrations());
      assert.equal(failure._tag, "MigrationError");
      assert.include(failure.message, `${newerMigrationId}_NewerV2Migration`);
      assert.equal(CliError.getUserMessage(failure), failure.message);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("seeks one webhook task's claimed deliveries in delivery order", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();
      const rows = yield* sql<{ readonly detail: string }>`
        EXPLAIN QUERY PLAN
        SELECT delivery_id, task_json, request_json, state FROM scheduled_task_webhook_pending
        WHERE task_id = 'task' AND state IN ('dispatching', 'running', 'completed', 'failed')
        ORDER BY due_at, rowid LIMIT 1
      `;
      const details = rows.map((row) => row.detail);
      assert.isTrue(
        details.some(
          (detail) =>
            detail.includes("idx_webhook_pending_task_due") && detail.includes("task_id=?"),
        ),
        details.join("\n"),
      );
      assert.isFalse(
        details.some((detail) => detail.includes("TEMP B-TREE")),
        details.join("\n"),
      );
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("seeks the provider thread that owns a native id, past malformed payloads", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 167 });
      yield* sql`
        INSERT INTO orchestration_v2_projection_provider_threads
          (provider_thread_id, thread_id, provider, status, updated_at, payload_json, driver, provider_instance_id)
        VALUES
          ('owned', 'thread-a', 'codex', 'idle', '2026-01-01', '{"nativeThreadRef":{"nativeId":"n1"}}', 'codex', 'codex'),
          ('broken', 'thread-b', 'codex', 'idle', '2026-01-01', 'not json', 'codex', 'codex')
      `;
      yield* runMigrations();
      const rows = yield* sql<{ readonly detail: string }>`
        EXPLAIN QUERY PLAN
        SELECT 1 FROM orchestration_v2_projection_provider_threads
        WHERE driver = 'codex'
          AND provider_instance_id = 'codex'
          AND thread_id IS NOT 'thread-c'
          AND (
            CASE
              WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.nativeThreadRef.nativeId')
            END
          ) = 'n1'
        LIMIT 1
      `;
      const details = rows.map((row) => row.detail).join("\n");
      assert.include(details, "orchestration_v2_projection_provider_threads_native_id_idx");
      assert.include(details, "<expr>=?");
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect(
    "[control:s3-prune-migration-bounds] backfills first_event_sequence across receipt kinds and bounds reused command IDs across restart",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const filename = path.join(yield* fs.makeTempDirectoryScoped(), "mig-125-bounds.sqlite");
        const threadId = ThreadId.make("thread:mig125");
        const projectId = ProjectId.make("project:mig125");
        const now = DateTime.makeUnsafe("2026-01-01T00:00:00.000Z");
        const nowIso = DateTime.formatIso(now);
        const threadPayload: OrchestrationV2AppThread = {
          id: threadId,
          projectId,
          title: "Migrated thread",
          providerInstanceId: ProviderInstanceId.make("codex"),
          modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          activeProviderThreadId: null,
          lineage: { rootThreadId: threadId, parentThreadId: null, relationshipToParent: null },
          forkedFrom: null,
          createdBy: "user",
          creationSource: "web",
          createdAt: now,
          updatedAt: now,
          archivedAt: null,
          settledOverride: null,
          settledAt: null,
          lastVisitedAt: null,
          deletedAt: null,
        };
        const threadJson = JSON.stringify({
          ...threadPayload,
          createdAt: nowIso,
          updatedAt: nowIso,
        });

        // 1. Seed a pre-125 database with every receipt kind.
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* runMigrations({ toMigrationInclusive: 124 });
          yield* sql`
            INSERT INTO orchestration_events (
              sequence, event_id, aggregate_kind, stream_id, stream_version, event_type,
              occurred_at, command_id, causation_event_id, correlation_id, actor_kind,
              payload_json, metadata_json, application_event_version
            ) VALUES
              (1, 'evt:anchor', 'thread', ${threadId}, 0, 'thread.created', ${nowIso}, 'cmd:anchor', NULL, 'cmd:anchor', 'server', ${threadJson}, '{}', 2),
              (10, 'evt:multi:1', 'thread', ${threadId}, 1, 'thread.metadata-updated', ${nowIso}, 'cmd:multi', NULL, 'cmd:multi', 'server', ${threadJson}, '{}', 2),
              (11, 'evt:multi:2', 'thread', ${threadId}, 2, 'thread.metadata-updated', ${nowIso}, 'cmd:multi', NULL, 'cmd:multi', 'server', ${threadJson}, '{}', 2),
              (12, 'evt:multi:3', 'thread', ${threadId}, 3, 'thread.metadata-updated', ${nowIso}, 'cmd:multi', NULL, 'cmd:multi', 'server', ${threadJson}, '{}', 2),
              (13, 'evt:proj:1', 'project', ${projectId}, 0, 'project.created', ${nowIso}, 'cmd:proj', NULL, 'cmd:proj', 'server', '{}', '{}', 2)
          `;
          yield* sql`
            INSERT INTO orchestration_v2_projection_threads (
              thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
              active_provider_thread_id, created_at, updated_at, archived_at, deleted_at,
              payload_json, provider_instance_id
            ) VALUES (
              ${threadId}, ${projectId}, 'Migrated thread', 'codex', 'full-access', 'default',
              NULL, ${nowIso}, ${nowIso}, NULL, NULL, ${threadJson}, 'codex'
            )
          `;
          yield* sql`
            INSERT INTO orchestration_command_receipts (
              command_id, aggregate_kind, aggregate_id, accepted_at, result_sequence, status, error, command_type
            ) VALUES
              ('cmd:anchor', 'thread', ${threadId}, ${nowIso}, 1, 'accepted', NULL, 'thread.create'),
              ('cmd:multi', 'thread', ${threadId}, ${nowIso}, 12, 'accepted', NULL, 'message.dispatch'),
              ('cmd:noop', 'thread', ${threadId}, ${nowIso}, 12, 'accepted', NULL, 'thread.visit'),
              ('cmd:rejected', 'thread', ${threadId}, ${nowIso}, 12, 'rejected', 'bad input', 'message.dispatch'),
              ('cmd:proj', 'project', ${projectId}, ${nowIso}, 13, 'accepted', NULL, 'project.create'),
              ('cmd:legacy', 'thread', ${threadId}, ${nowIso}, 0, 'accepted', NULL, 'legacy')
          `;
        }).pipe(Effect.provide(NodeSqliteClient.layer({ filename })));

        const makeSinkLayer = () => {
          const db = SqlitePersistence.layerFromPath(filename);
          const stores = Layer.mergeAll(
            db,
            EventStore.layer.pipe(Layer.provide(db)),
            ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest), Layer.provide(db)),
          );
          return Layer.mergeAll(stores, EventSink.layer.pipe(Layer.provide(stores)));
        };

        // 2. Upgrade through migration 125 and verify exact backfilled bounds + replays.
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const sink = yield* EventSink.EventSinkV2;
          const rows = yield* sql<{
            readonly command_id: string;
            readonly first_event_sequence: number | null;
            readonly result_sequence: number;
          }>`
            SELECT command_id, first_event_sequence, result_sequence
            FROM orchestration_command_receipts
            ORDER BY command_id ASC
          `;
          assert.deepStrictEqual(rows, [
            { command_id: "cmd:anchor", first_event_sequence: 1, result_sequence: 1 },
            { command_id: "cmd:legacy", first_event_sequence: null, result_sequence: 0 },
            { command_id: "cmd:multi", first_event_sequence: 10, result_sequence: 12 },
            { command_id: "cmd:noop", first_event_sequence: null, result_sequence: 12 },
            { command_id: "cmd:proj", first_event_sequence: 13, result_sequence: 13 },
            { command_id: "cmd:rejected", first_event_sequence: null, result_sequence: 12 },
          ]);

          const anchorReplay = Option.getOrThrow(
            yield* sink.readCommandReplay(CommandId.make("cmd:anchor")),
          );
          assert.deepStrictEqual(
            anchorReplay.storedEvents.map((e) => e.sequence),
            [1],
          );
          const multiReplay = Option.getOrThrow(
            yield* sink.readCommandReplay(CommandId.make("cmd:multi")),
          );
          assert.deepStrictEqual(
            multiReplay.storedEvents.map((e) => e.sequence),
            [10, 11, 12],
          );
          const noopReplay = Option.getOrThrow(
            yield* sink.readCommandReplay(CommandId.make("cmd:noop")),
          );
          assert.deepStrictEqual(noopReplay.storedEvents, []);
          const rejectedReplay = Option.getOrThrow(
            yield* sink.readCommandReplay(CommandId.make("cmd:rejected")),
          );
          assert.deepStrictEqual(rejectedReplay.storedEvents, []);

          // Expire cmd:anchor while its thread.created event at sequence 1 survives, then reuse it as a zero-event no-op.
          yield* sql`DELETE FROM orchestration_command_receipts WHERE command_id = 'cmd:anchor'`;
          const noopReused = yield* sink.commitNoopCommand({
            commandId: CommandId.make("cmd:anchor"),
            threadId,
            commandType: "thread.visit",
            acceptedAt: now,
          });
          assert.isTrue(noopReused.committed);
          assert.isNull(noopReused.receipt.firstEventSequence);
        }).pipe(Effect.provide(makeSinkLayer()));

        // 3. Reopen the DB (restart) and assert the zero-event reuse still replays [] (never sequence 1).
        const gen3Sequences = yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const sink = yield* EventSink.EventSinkV2;
          const afterRestartNoop = Option.getOrThrow(
            yield* sink.readCommandReplay(CommandId.make("cmd:anchor")),
          );
          assert.isNull(afterRestartNoop.receipt.firstEventSequence);
          assert.deepStrictEqual(afterRestartNoop.storedEvents, []);

          // Expire again and reuse cmd:anchor for a new multi-event generation.
          yield* sql`DELETE FROM orchestration_command_receipts WHERE command_id = 'cmd:anchor'`;
          const gen3 = yield* sink.commitCommand({
            commandId: CommandId.make("cmd:anchor"),
            threadId,
            commandType: "thread.metadata.update",
            acceptedAt: now,
            events: [
              {
                id: EventId.make("evt:anchor:reused:1"),
                type: "thread.metadata-updated",
                threadId,
                occurredAt: now,
                payload: { ...threadPayload, title: "Reused 1" },
              },
              {
                id: EventId.make("evt:anchor:reused:2"),
                type: "thread.metadata-updated",
                threadId,
                occurredAt: now,
                payload: { ...threadPayload, title: "Reused 2" },
              },
            ],
            effects: [],
          });
          assert.isTrue(gen3.committed);
          return gen3.storedEvents.map((e) => e.sequence);
        }).pipe(Effect.provide(makeSinkLayer()));

        // 4. Reopen again (restart) and verify replay returns ONLY the new generation's sequences.
        yield* Effect.gen(function* () {
          const sink = yield* EventSink.EventSinkV2;
          const afterRestartMulti = Option.getOrThrow(
            yield* sink.readCommandReplay(CommandId.make("cmd:anchor")),
          );
          assert.strictEqual(afterRestartMulti.receipt.firstEventSequence, gen3Sequences[0]);
          assert.strictEqual(afterRestartMulti.receipt.resultSequence, gen3Sequences[1]);
          assert.deepStrictEqual(
            afterRestartMulti.storedEvents.map((e) => e.sequence),
            gen3Sequences,
          );
        }).pipe(Effect.provide(makeSinkLayer()));
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});

it.effect("registers every migration file", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const files = yield* fs.readDirectory(path.join(import.meta.dirname, "Migrations"));
    assert.deepStrictEqual(
      files
        .flatMap((name) => {
          const match = /^(\d+)_(\w+)\.ts$/.exec(name);
          return match ? [[Number(match[1]), match[2]] as const] : [];
        })
        .toSorted(([a], [b]) => a - b),
      migrationManifest,
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);
