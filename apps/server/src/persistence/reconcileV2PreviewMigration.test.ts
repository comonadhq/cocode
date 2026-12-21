import { assert, describe, it } from "@effect/vitest";
import * as NodeSqliteClient from "@cocode/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Migrator from "effect/sql/Migrator";
import * as SqlClient from "effect/sql/SqlClient";

import { migrationManifest, runMigrations } from "./Migrations.ts";
import PullRequestFilesViewed from "./Migrations/053_PullRequestFilesViewed.ts";
import RemoveRedundantProjectionIndexes from "./Migrations/056_RemoveRedundantProjectionIndexes.ts";
import OrchestrationV2 from "./Migrations/055_OrchestrationV2.ts";

const seedPreview = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* runMigrations({ toMigrationInclusive: 52 });
  yield* Migrator.make({})({
    loader: Migrator.fromRecord({ "53_OrchestrationV2": OrchestrationV2 }),
  });
  yield* sql`
    INSERT INTO orchestration_v2_legacy_imports
      (thread_id, source_updated_at, shell_imported_at, transcript_imported_at, imported_message_count)
    VALUES ('preview-thread', '2026-09-15', '2026-09-15', '2026-09-16', 42)
  `;
  yield* sql`
    UPDATE effect_sql_migrations SET created_at = '2026-09-15 00:00:00' WHERE migration_id = 53
  `;
});

describe("V2 preview upgrade", () => {
  it.effect("upgrades a published preview without replaying V2 or losing import progress", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* seedPreview;
      const imports = yield* sql`SELECT * FROM orchestration_v2_legacy_imports`;
      assert.deepStrictEqual(yield* runMigrations(), [
        [53, "PullRequestFilesViewed"],
        [54, "ProjectionThreadsAutoSettleDisabledAt"],
        [56, "RemoveRedundantProjectionIndexes"],
        [57, "ScheduledTaskWebhooks"],
        [58, "WebhookRelayDeliveries"],
        [59, "McpAppModelContext"],
        [60, "ThreadSnapshotWindowIndexes"],
        [61, "PullRequestReviewGuides"],
        [62, "ThreadFailureLookupIndex"],
        [63, "DropUnusedV1Projections"],
        [64, "CanonicalizeThreadPullRequestLinks"],
        [65, "CodexUsageNativeTurnIndex"],
        [66, "RepairClientSettlementTimestamps"],
        [67, "WebhookDedupe"],
        [68, "ShellStopRequestIndex"],
        [69, "ThreadMessageSearch"],
        [70, "PeerLinks"],
        [71, "PeerLinkFence"],
        [72, "WaitingLinkRequestIndex"],
        [73, "ActiveTurnItemIndexes"],
        [74, "ExcludeAttachmentPlaceholdersFromSearch"],
        [75, "SubagentDeliveryState"],
        [76, "ProjectionProjectsPinArchive"],
        [77, "McpClientGrantMetadata"],
        [78, "McpRefreshGeneration"],
        [79, "SharedContext"],
        [80, "SharedContextCaptureHeaders"],
        [81, "RepairBooleanSettledOverride"],
        [82, "DropOrchestrationEventCorrelationIndex"],
        [83, "DelegatedRecoveryIndexes"],
        [84, "ScheduledTaskThreadMode"],
        [85, "ProjectionMessageSearchText"],
        [86, "TurnItemConversationIndex"],
        [87, "CommandReadIndexes"],
        [88, "LastExecutedRunIndex"],
        [89, "TurnItemCounts"],
        [90, "QueuedTurnInputIndex"],
        [91, "ProjectionProjectsCustomTitle"],
        [92, "TurnItemTypeStatusIndex"],
        [93, "ShellThreadReadIndexes"],
        [94, "RepairStaleTitleRegeneration"],
        [95, "IssueTrackerBindings"],
        [96, "QueuedTurnInputIndexJsonValid"],
        [97, "TurnItemMessageOrdinalIndex"],
        [98, "TurnItemInlineWorkOutput"],
        [99, "ActiveShellIndexIndexes"],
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
        [131, "DropCommandReceiptSequenceIndex"],
        [132, "StripStoredToolOutputImageBytes"],
        [133, "PendingSettleScripts"],
        [134, "CleanMessageSearchIndex"],
        [135, "WorkflowOpenedRunReceipts"],
        [136, "WorkflowRunReferenceLookup"],
        [137, "WorkflowRunResultPreviews"],
        [138, "RefreshLinkLabelSearchText"],
        [139, "ScheduledTaskGateScript"],
        [140, "DropUnusedNodeAndTurnItemIndexes"],
        [141, "EffectClaimIndex"],
        [142, "ActiveShellIndexDelegatedFrom"],
        [143, "TurnItemFoldPlanningIndexes"],
        [144, "LimitRecoveryWakeIndex"],
        [145, "PendingHandoffIndex"],
        [146, "ThreadWorktreeLookupIndex"],
        [147, "IssueThreadIndex"],
        [148, "ScheduledTaskSendMode"],
        [149, "SubagentResultTransferIndex"],
        [150, "EffectOutboxPruneIndex"],
        [151, "WorkflowStepThreadIndex"],
        [152, "HomeWidgets"],
        [153, "HomeWidgetInlineWorkOutput"],
        [154, "ActiveThreadGroupIndex"],
        [155, "WebhookTaskDueIndex"],
        [156, "GuestShareLookupIndex"],
        [157, "RunUpdatedEventIndex"],
        [158, "WorkflowRunsByWorkflowIndex"],
        [159, "WorkflowExpiryIndexes"],
        [160, "WorkflowRunningStepIndex"],
        [161, "FreshContextRunIndex"],
        [162, "WorkflowRunsParentWaitIndex"],
        [163, "LiveRunForkIndex"],
        [164, "ProjectSettledThreadsIndex"],
        [165, "TimelineHistoryReadIndexes"],
        [166, "LegacyCommandReceiptsIndex"],
        [167, "ThreadMessageCjkSearch"],
        [168, "ProviderThreadNativeIdIndex"],
        [169, "ProviderTurnUsageIndex"],
        [170, "PendingMergeBackTransferIndex"],
        [171, "RemoteDelegatedTaskIndex"],
        [172, "TurnPlanningIndexes"],
        [173, "LiveWindowReadIndexes"],
        [174, "SharedContextTopicIndexes"],
      ]);
      assert.deepStrictEqual(yield* runMigrations(), []);
      assert.deepStrictEqual(yield* sql`SELECT * FROM orchestration_v2_legacy_imports`, imports);
      const history = yield* sql<{ readonly migration_id: number; readonly name: string }>`
        SELECT migration_id, name FROM effect_sql_migrations ORDER BY migration_id
      `;
      assert.deepStrictEqual(
        history.map((row) => [row.migration_id, row.name] as const),
        migrationManifest,
      );
      assert.deepStrictEqual(
        yield* sql`SELECT created_at FROM effect_sql_migrations WHERE migration_id = 55`,
        [{ created_at: "2026-09-15 00:00:00" }],
      );
      yield* sql`
        INSERT INTO pull_request_files_viewed
          (provider, host, repository, number, viewer, path, revision, viewed_at)
        VALUES ('github', 'github.com', 'owner/repo', 1, 'viewer', 'file.ts', 'revision', '2026-09-17')
      `;
      assert.strictEqual((yield* sql`SELECT * FROM pull_request_files_viewed`).length, 1);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect.each([false, true])(
    "upgrades preview migration 54 with index cleanup %s",
    (withIndexes) =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* runMigrations({ toMigrationInclusive: 52 });
        yield* Migrator.make({})({
          loader: Migrator.fromRecord({
            "53_PullRequestFilesViewed": PullRequestFilesViewed,
            "54_OrchestrationV2": OrchestrationV2,
            ...(withIndexes
              ? { "55_RemoveRedundantProjectionIndexes": RemoveRedundantProjectionIndexes }
              : {}),
          }),
        });
        yield* runMigrations();
        assert.deepStrictEqual(yield* runMigrations(), []);
        const history = yield* sql<{
          readonly migration_id: number;
          readonly name: string;
        }>`SELECT migration_id, name FROM effect_sql_migrations ORDER BY migration_id`;
        assert.deepStrictEqual(
          history.map((row) => [row.migration_id, row.name] as const),
          migrationManifest,
        );
        const columns = yield* sql<{
          readonly name: string;
        }>`PRAGMA table_info(projection_threads)`;
        assert.ok(columns.some((column) => column.name === "auto_settle_disabled_at"));
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("rolls back schema and ledger together on failure and can retry", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* seedPreview;
      yield* sql`
        CREATE TRIGGER fail_preview_upgrade BEFORE INSERT ON effect_sql_migrations
        WHEN NEW.name = 'PullRequestFilesViewed'
        BEGIN SELECT RAISE(ABORT, 'injected failure'); END
      `;
      assert.ok(Exit.isFailure(yield* Effect.exit(runMigrations())));
      assert.deepStrictEqual(
        yield* sql`SELECT migration_id, name FROM effect_sql_migrations WHERE migration_id >= 53`,
        [{ migration_id: 53, name: "OrchestrationV2" }],
      );
      assert.deepStrictEqual(
        yield* sql`SELECT name FROM sqlite_master WHERE name = 'pull_request_files_viewed'`,
        [],
      );
      assert.strictEqual((yield* sql`SELECT * FROM orchestration_v2_legacy_imports`).length, 1);
      yield* sql`DROP TRIGGER fail_preview_upgrade`;
      assert.deepStrictEqual(yield* runMigrations(), [
        [53, "PullRequestFilesViewed"],
        [54, "ProjectionThreadsAutoSettleDisabledAt"],
        [56, "RemoveRedundantProjectionIndexes"],
        [57, "ScheduledTaskWebhooks"],
        [58, "WebhookRelayDeliveries"],
        [59, "McpAppModelContext"],
        [60, "ThreadSnapshotWindowIndexes"],
        [61, "PullRequestReviewGuides"],
        [62, "ThreadFailureLookupIndex"],
        [63, "DropUnusedV1Projections"],
        [64, "CanonicalizeThreadPullRequestLinks"],
        [65, "CodexUsageNativeTurnIndex"],
        [66, "RepairClientSettlementTimestamps"],
        [67, "WebhookDedupe"],
        [68, "ShellStopRequestIndex"],
        [69, "ThreadMessageSearch"],
        [70, "PeerLinks"],
        [71, "PeerLinkFence"],
        [72, "WaitingLinkRequestIndex"],
        [73, "ActiveTurnItemIndexes"],
        [74, "ExcludeAttachmentPlaceholdersFromSearch"],
        [75, "SubagentDeliveryState"],
        [76, "ProjectionProjectsPinArchive"],
        [77, "McpClientGrantMetadata"],
        [78, "McpRefreshGeneration"],
        [79, "SharedContext"],
        [80, "SharedContextCaptureHeaders"],
        [81, "RepairBooleanSettledOverride"],
        [82, "DropOrchestrationEventCorrelationIndex"],
        [83, "DelegatedRecoveryIndexes"],
        [84, "ScheduledTaskThreadMode"],
        [85, "ProjectionMessageSearchText"],
        [86, "TurnItemConversationIndex"],
        [87, "CommandReadIndexes"],
        [88, "LastExecutedRunIndex"],
        [89, "TurnItemCounts"],
        [90, "QueuedTurnInputIndex"],
        [91, "ProjectionProjectsCustomTitle"],
        [92, "TurnItemTypeStatusIndex"],
        [93, "ShellThreadReadIndexes"],
        [94, "RepairStaleTitleRegeneration"],
        [95, "IssueTrackerBindings"],
        [96, "QueuedTurnInputIndexJsonValid"],
        [97, "TurnItemMessageOrdinalIndex"],
        [98, "TurnItemInlineWorkOutput"],
        [99, "ActiveShellIndexIndexes"],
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
        [131, "DropCommandReceiptSequenceIndex"],
        [132, "StripStoredToolOutputImageBytes"],
        [133, "PendingSettleScripts"],
        [134, "CleanMessageSearchIndex"],
        [135, "WorkflowOpenedRunReceipts"],
        [136, "WorkflowRunReferenceLookup"],
        [137, "WorkflowRunResultPreviews"],
        [138, "RefreshLinkLabelSearchText"],
        [139, "ScheduledTaskGateScript"],
        [140, "DropUnusedNodeAndTurnItemIndexes"],
        [141, "EffectClaimIndex"],
        [142, "ActiveShellIndexDelegatedFrom"],
        [143, "TurnItemFoldPlanningIndexes"],
        [144, "LimitRecoveryWakeIndex"],
        [145, "PendingHandoffIndex"],
        [146, "ThreadWorktreeLookupIndex"],
        [147, "IssueThreadIndex"],
        [148, "ScheduledTaskSendMode"],
        [149, "SubagentResultTransferIndex"],
        [150, "EffectOutboxPruneIndex"],
        [151, "WorkflowStepThreadIndex"],
        [152, "HomeWidgets"],
        [153, "HomeWidgetInlineWorkOutput"],
        [154, "ActiveThreadGroupIndex"],
        [155, "WebhookTaskDueIndex"],
        [156, "GuestShareLookupIndex"],
        [157, "RunUpdatedEventIndex"],
        [158, "WorkflowRunsByWorkflowIndex"],
        [159, "WorkflowExpiryIndexes"],
        [160, "WorkflowRunningStepIndex"],
        [161, "FreshContextRunIndex"],
        [162, "WorkflowRunsParentWaitIndex"],
        [163, "LiveRunForkIndex"],
        [164, "ProjectSettledThreadsIndex"],
        [165, "TimelineHistoryReadIndexes"],
        [166, "LegacyCommandReceiptsIndex"],
        [167, "ThreadMessageCjkSearch"],
        [168, "ProviderThreadNativeIdIndex"],
        [169, "ProviderTurnUsageIndex"],
        [170, "PendingMergeBackTransferIndex"],
        [171, "RemoteDelegatedTaskIndex"],
        [172, "TurnPlanningIndexes"],
        [173, "LiveWindowReadIndexes"],
        [174, "SharedContextTopicIndexes"],
      ]);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );
});
