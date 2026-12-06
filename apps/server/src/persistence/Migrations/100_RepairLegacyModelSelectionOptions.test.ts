import { assert, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeSqliteClient from "@cocode/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "../Migrations.ts";

it.effect(
  "[control:int-legacy-options-array] repairs the affected arrays on a copy of an already upgraded database",
  () =>
    Effect.gen(function* () {
      const files = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* files.makeTempDirectoryScoped({
        prefix: "cocode-legacy-model-options-",
      });
      const original = path.join(directory, "affected.sqlite");
      const copy = path.join(directory, "upgraded.sqlite");
      const timestamp = "2026-11-17T00:00:00.000Z";
      const options = [
        { id: "effort", value: "max" },
        { id: "fastMode", value: true },
      ];
      const wrapped = JSON.stringify(options);
      const selection = (storedOptions: unknown) => ({
        instanceId: "codex",
        model: "gpt-5.4",
        options: storedOptions,
      });
      const eventCases = [
        {
          id: "legacy-thread",
          aggregate: "thread",
          scope: "thread-model-selection",
          version: 1,
          kind: "thread.meta-updated",
          key: "modelSelection",
          before: wrapped,
          after: options,
        },
        {
          id: "legacy-project",
          aggregate: "project",
          scope: "project-model-selection",
          version: 1,
          kind: "project.meta-updated",
          key: "defaultModelSelection",
          before: "[]",
          after: [],
        },
        {
          id: "migration:39:project:affected:baseline",
          aggregate: "project",
          scope: "affected",
          version: 2,
          kind: "project.created",
          key: "defaultModelSelection",
          before: wrapped,
          after: options,
        },
        {
          id: "current-thread",
          aggregate: "thread",
          scope: "current",
          version: 2,
          kind: "thread.created",
          key: "modelSelection",
          before: wrapped,
          after: wrapped,
        },
        {
          id: "different-string-shape",
          aggregate: "thread",
          scope: "unrecognized",
          version: 1,
          kind: "thread.meta-updated",
          key: "modelSelection",
          before: '["unrecognized"]',
          after: '["unrecognized"]',
        },
        {
          id: "different-string-json",
          aggregate: "thread",
          scope: "malformed",
          version: 1,
          kind: "thread.meta-updated",
          key: "modelSelection",
          before: "[unterminated",
          after: "[unterminated",
        },
        {
          id: "already-array",
          aggregate: "thread",
          scope: "canonical",
          version: 1,
          kind: "thread.meta-updated",
          key: "modelSelection",
          before: options,
          after: options,
        },
      ] as const;
      yield* Effect.scoped(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* runMigrations({ toMigrationInclusive: 99 });
          yield* sql`
          INSERT INTO projection_projects (
            project_id, title, workspace_root, default_model_selection_json, scripts_json, created_at, updated_at
          ) VALUES ('affected', 'Fixture', '/test/affected', ${JSON.stringify(selection(wrapped))}, '[]', ${timestamp}, ${timestamp})
        `;
          yield* sql`
          INSERT INTO projection_threads (
            thread_id, project_id, title, model_selection_json, runtime_mode, interaction_mode, created_at, updated_at
          ) VALUES ('affected-thread', 'affected', 'Fixture', ${JSON.stringify(selection(wrapped))}, 'full-access', 'default', ${timestamp}, ${timestamp})
        `;
          for (const event of eventCases) {
            yield* sql`
            INSERT INTO orchestration_events (
              event_id, aggregate_kind, stream_id, stream_version, event_type, occurred_at,
              actor_kind, payload_json, metadata_json, application_event_version
            ) VALUES (
              ${event.id}, ${event.aggregate}, ${event.scope}, 8, ${event.kind}, ${timestamp},
              'server', ${JSON.stringify({ [event.key]: selection(event.before), saved: "kept" })},
              '{}', ${event.version}
            )
          `;
          }
        }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: original }))),
      );
      yield* files.copyFile(original, copy);
      yield* Effect.scoped(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const throughHistoricalUpgrade = { toMigrationInclusive: 130 };
          const installed = yield* runMigrations(throughHistoricalUpgrade);
          const rows = yield* sql<{
            event_id: string;
            stream_version: number;
            payload_json: string;
          }>`
          SELECT event_id, stream_version, payload_json FROM orchestration_events ORDER BY sequence
        `;
          assert.deepEqual(
            rows.map(({ event_id, stream_version, payload_json }) => [
              event_id,
              stream_version,
              JSON.parse(payload_json),
            ]),
            eventCases.map((event) => [
              event.id,
              8,
              { [event.key]: selection(event.after), saved: "kept" },
            ]),
          );
          const projections = yield* sql<{ model: string }>`
          SELECT default_model_selection_json AS model FROM projection_projects
          UNION ALL SELECT model_selection_json FROM projection_threads
        `;
          assert.deepEqual(
            projections.map(({ model }) => JSON.parse(model)),
            [selection(options), selection(options)],
          );
          assert.deepEqual(installed, [
            [100, "RepairLegacyModelSelectionOptions"],
            [101, "BackgroundRecoveryIndexes"],
            [102, "TurnStartReadIndexes"],
            [103, "DelegatedTaskReadIndexes"],
            [104, "ThreadItemCounts"],
            [105, "ProviderTurnAttemptIndex"],
            [106, "AuthConnectDevices"],
            [107, "IssueTrackerAdditionalScopes"],
            [108, "ProjectionProjectsTrackedFolders"],
            [109, "TaskFolders"],
            [110, "WorktreePathKeyIndex"],
            [111, "DeferredSlashCommandIndex"],
            [112, "IssueTrackerAccounts"],
            [113, "Workflows"],
            [114, "SupersededRunAttemptIndex"],
            [115, "LayoutCommandApprovals"],
            [116, "WorkflowSkippedRuns"],
            [117, "WorkflowRunIndexes"],
            [118, "WorkflowRunTags"],
            [119, "ForkHistoryMembership"],
            [120, "WorkflowMailSender"],
            [121, "WorkflowPools"],
            [122, "WorkflowRunSubject"],
            [123, "PeerLinkReachabilityErrors"],
            [124, "SharedContextS3CaptureAndDeliveries"],
            [125, "ReceiptRetentionAndLegacyIndex"],
            [126, "WorkflowRunTagIndex"],
            [127, "PullRequestThreadIndex"],
            [128, "ScheduledTaskPendingOutcome"],
            [129, "ScheduledRunPromptIndex"],
            [130, "RunRestartContinuationIndex"],
          ]);
          assert.deepEqual(yield* runMigrations(throughHistoricalUpgrade), []);
        }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: copy }))),
      );
    }).pipe(Effect.provide(NodeServices.layer)),
);
