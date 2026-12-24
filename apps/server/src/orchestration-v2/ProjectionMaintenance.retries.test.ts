import { assert, it } from "@effect/vitest";
import {
  CheckpointId,
  CheckpointScopeId,
  CommandId,
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderThreadId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@cocode/contracts/baseSchemas";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2CheckpointScope,
  OrchestrationV2ExecutionNode,
  OrchestrationV2ProviderThread,
  OrchestrationV2Run,
  OrchestrationV2RunAttempt,
} from "@cocode/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@cocode/contracts/providerInstance";
import * as ProviderAdapter from "@cocode/provider-core/server/ProviderAdapter";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as EffectWorker from "./EffectWorker.ts";
import * as EventSink from "./EventSink.ts";
import * as EventStore from "./EventStore.ts";
import * as ProjectionMaintenance from "./ProjectionMaintenance.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";

it.effect(
  "[control:s3-prune-deterministic-retries] prevents duplicate checkpoint capture, provider turn start, and unsettled webhook delivery after receipt expiry and restart",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const filename = path.join(yield* fs.makeTempDirectoryScoped(), "prune-retries.sqlite");
      const now = yield* DateTime.now;

      const projectId = ProjectId.make("project:s3-prune-retries");
      const threadId = ThreadId.make("thread:s3-prune-retries");
      const runId = RunId.make("run:s3-prune-retries:1");
      const attemptId = RunAttemptId.make("attempt:s3-prune-retries:1");
      const nodeId = NodeId.make("node:s3-prune-retries:1");
      const scopeId = CheckpointScopeId.make("scope:s3-prune-retries:1");
      const providerThreadId = ProviderThreadId.make("provider-thread:s3-prune-retries:1");
      const messageId = MessageId.make("message:s3-prune-retries:1");
      const checkpointId = CheckpointId.make("checkpoint:s3-prune-retries:1");
      const instanceId = ProviderInstanceId.make("codex");
      const driver = ProviderDriverKind.make("codex");
      const modelSelection = { instanceId, model: "gpt-5.4" };

      const checkpointCommandId = CommandId.make(`command:effect:checkpoint.capture:${runId}`);
      const turnStartCommandId = CommandId.make(`command:effect:provider-turn.start:${runId}`);
      const webhookTaskId = "task:s3-prune-retries";
      const webhookDeliveryId = "delivery:s3-prune-retries:1";
      const webhookCommandId = CommandId.make(
        `scheduled-task:${webhookTaskId}:webhook:${webhookDeliveryId}`,
      );
      const webhookInitialMsgCommandId = CommandId.make(`${webhookCommandId}:initial-message`);

      let providerOpenSessionCalls = 0;

      const makeRestartLayer = () => {
        const db = SqlitePersistence.layerFromPath(filename).pipe(
          Layer.provide(NodeServices.layer),
        );
        const eventStoreLayer = EventStore.layer.pipe(Layer.provide(db));
        const projectionStoreLayer = ProjectionStore.layer.pipe(
          Layer.provide(NodeCrypto.layerDigest),
          Layer.provide(db),
        );
        const stores = Layer.mergeAll(db, eventStoreLayer, projectionStoreLayer);
        const maintenanceLayer = ProjectionMaintenance.layer.pipe(Layer.provide(stores));
        const countingAdapter = ProviderAdapter.ProviderAdapter.of({
          instanceId,
          driver,
          getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
          planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
          openSession: () =>
            Effect.sync(() => {
              providerOpenSessionCalls += 1;
              throw new Error("duplicate provider turn start should never open a session");
            }),
        });
        const harnessLayer = ProviderReplayHarness.layerWithRegistry(
          { name: "s3-prune-retries" },
          ProviderAdapterRegistry.layerFromAdapters([countingAdapter]),
          { databaseLayer: db, runEffectWorker: false },
        );
        return Layer.mergeAll(stores, maintenanceLayer, harnessLayer);
      };

      // 1. Seed settled run with checkpointId, checkpoint receipt, and an unsettled scheduled webhook pending row.
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const sink = yield* EventSink.EventSinkV2;
        const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;

        const thread: OrchestrationV2AppThread = {
          id: threadId,
          projectId,
          title: "Retry audit",
          providerInstanceId: instanceId,
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          activeProviderThreadId: providerThreadId,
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
        const providerThread: OrchestrationV2ProviderThread = {
          id: providerThreadId,
          driver,
          providerInstanceId: instanceId,
          providerSessionId: null,
          appThreadId: threadId,
          ownerNodeId: null,
          nativeThreadRef: null,
          nativeConversationHeadRef: null,
          firstRunOrdinal: 1,
          lastRunOrdinal: 1,
          handoffIds: [],
          forkedFrom: null,
          status: "idle",
          createdAt: now,
          updatedAt: now,
        };
        const scope: OrchestrationV2CheckpointScope = {
          id: scopeId,
          threadId,
          runId,
          nodeId,
          parentScopeId: null,
          providerThreadId,
          kind: "root_run",
          ordinalWithinParent: 0,
          advancesAppRunCount: true,
          cwd: "/tmp/s3-prune-retries",
          createdAt: now,
        };
        const settledRun: OrchestrationV2Run = {
          id: runId,
          threadId,
          ordinal: 1,
          providerInstanceId: instanceId,
          modelSelection,
          providerThreadId,
          userMessageId: messageId,
          rootNodeId: nodeId,
          activeAttemptId: attemptId,
          checkpointId,
          contextHandoffId: null,
          status: "completed",
          requestedAt: now,
          startedAt: now,
          completedAt: now,
        };
        const attempt: OrchestrationV2RunAttempt = {
          id: attemptId,
          runId,
          attemptOrdinal: 1,
          rootNodeId: nodeId,
          providerInstanceId: instanceId,
          providerThreadId,
          providerTurnId: null,
          status: "completed",
          reason: "initial",
          startedAt: now,
          completedAt: now,
        };
        const rootNode: OrchestrationV2ExecutionNode = {
          id: nodeId,
          threadId,
          runId,
          parentNodeId: null,
          rootNodeId: nodeId,
          kind: "root_turn",
          status: "completed",
          countsForRun: true,
          providerThreadId,
          providerTurnId: null,
          nativeItemRef: null,
          runtimeRequestId: null,
          checkpointScopeId: scopeId,
          startedAt: now,
          completedAt: now,
        };

        yield* sink.write({
          events: [
            {
              id: EventId.make("evt:retries:thread"),
              type: "thread.created",
              threadId,
              providerInstanceId: instanceId,
              occurredAt: now,
              payload: thread,
            },
            {
              id: EventId.make("evt:retries:pthread"),
              type: "provider-thread.updated",
              threadId,
              driver,
              providerInstanceId: instanceId,
              occurredAt: now,
              payload: providerThread,
            },
          ],
        });

        yield* sink.commitCommand({
          commandId: checkpointCommandId,
          threadId,
          commandType: "checkpoint.capture",
          acceptedAt: now,
          events: [
            {
              id: EventId.make("evt:retries:run-settled"),
              type: "run.updated",
              threadId,
              runId,
              nodeId,
              providerInstanceId: instanceId,
              occurredAt: now,
              payload: settledRun,
            },
            {
              id: EventId.make("evt:retries:node"),
              type: "node.updated",
              threadId,
              runId,
              nodeId,
              providerInstanceId: instanceId,
              occurredAt: now,
              payload: rootNode,
            },
            {
              id: EventId.make("evt:retries:scope"),
              type: "checkpoint-scope.created",
              threadId,
              runId,
              nodeId,
              providerInstanceId: instanceId,
              occurredAt: now,
              payload: scope,
            },
            {
              id: EventId.make("evt:retries:attempt"),
              type: "run-attempt.updated",
              threadId,
              runId,
              nodeId,
              providerInstanceId: instanceId,
              occurredAt: now,
              payload: attempt,
            },
          ],
          effects: [],
        });
        yield* sink.commitCommand({
          commandId: webhookCommandId,
          threadId,
          commandType: "thread.metadata.update",
          acceptedAt: now,
          events: [
            {
              id: EventId.make("evt:retries:webhook-main"),
              type: "thread.metadata-updated",
              threadId,
              occurredAt: now,
              payload: thread,
            },
          ],
          effects: [],
        });
        yield* sink.commitNoopCommand({
          commandId: webhookInitialMsgCommandId,
          threadId,
          commandType: "message.dispatch",
          acceptedAt: now,
        });

        // Unsettled pending webhook row keeps its deterministic receipts protected past 30 days.
        const nowIso = DateTime.formatIso(now);
        yield* sql`
          INSERT INTO scheduled_tasks (
            task_id, title, prompt, enabled, schedule_json, project_id, thread_id,
            workspace_strategy_json, model_selection_json, runtime_mode, interaction_mode,
            created_by, creation_source, created_at, updated_at, next_run_at, last_run_at,
            last_run_status, last_run_error, run_count, thread_mode
          ) VALUES (
            ${webhookTaskId}, 'Webhook retry task', 'Run check', 1, '{"type":"webhook"}',
            ${projectId}, ${threadId}, '{"type":"project"}', '{"instanceId":"codex","model":"gpt-5.4"}',
            'full-access', 'default', 'user', 'web', ${nowIso}, ${nowIso}, NULL, NULL,
            'never', NULL, 0, 'reuse_thread'
          )
        `;
        yield* sql`
          INSERT INTO scheduled_task_webhook_pending (
            delivery_id, task_id, coalesce_key, due_at, state, task_json, request_json, delivery_ids_json
          ) VALUES (
            ${webhookDeliveryId}, ${webhookTaskId}, 'default', 0, 'running', '{}', '{}', '[]'
          )
        `;

        yield* sql`
          UPDATE shared_context_capture_cursor
          SET sequence = (SELECT MAX(sequence) FROM orchestration_events)
          WHERE singleton = 1
        `;
        yield* maintenance.pruneEventStore();
        yield* TestClock.adjust("31 days");
        const pruned = yield* maintenance.pruneEventStore();
        assert.equal(pruned.deletedReceiptCount, 1);
        assert.isTrue(Option.isNone(yield* sink.readCommandReplay(checkpointCommandId)));
        assert.isTrue(Option.isSome(yield* sink.readCommandReplay(webhookCommandId)));
        assert.isTrue(Option.isSome(yield* sink.readCommandReplay(webhookInitialMsgCommandId)));
      }).pipe(Effect.provide(makeRestartLayer()));

      // 2. Restart (fresh services on the same SQLite DB) and re-run deterministic operations after expiry.
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const sink = yield* EventSink.EventSinkV2;
        const outbox = yield* EffectOutbox.EffectOutboxV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;

        const seqBeforeRetry = yield* sink.latestSequence({ threadId });
        // Re-enqueue checkpoint.capture and provider-turn.start effects for the already-settled run after restart.
        yield* outbox.enqueue([
          {
            id: `effect:checkpoint.capture:${runId}:retry`,
            commandId: checkpointCommandId,
            threadId,
            request: { type: "checkpoint.capture", runId, scopeId },
          },
          {
            id: `effect:provider-turn.start:${runId}:retry`,
            commandId: turnStartCommandId,
            threadId,
            request: { type: "provider-turn.start", runId },
          },
        ]);
        yield* worker.drain();

        // Both settled without emitting new events, opening a provider session, or leaving pending outbox work.
        assert.equal(yield* sink.latestSequence({ threadId }), seqBeforeRetry);
        assert.equal(providerOpenSessionCalls, 0);
        const pendingOutbox = yield* sql<{ readonly effect_id: string }>`
          SELECT effect_id FROM orchestration_v2_effect_outbox WHERE status IN ('pending', 'running')
        `;
        assert.deepEqual(pendingOutbox, []);

        // Unsettled webhook delivery still replays cleanly across restart, preventing duplicate dispatch.
        const webhookReplay = yield* sink.readCommandReplay(webhookCommandId);
        assert.isTrue(Option.isSome(webhookReplay));
        assert.deepEqual(
          Option.getOrThrow(webhookReplay).storedEvents.map((s) => s.event.id),
          ["evt:retries:webhook-main"],
        );
        assert.isTrue(Option.isSome(yield* sink.readCommandReplay(webhookInitialMsgCommandId)));

        // Once the pending webhook settles and is removed, both expired webhook receipts prune cleanly.
        yield* sql`DELETE FROM scheduled_task_webhook_pending WHERE delivery_id = ${webhookDeliveryId}`;
        yield* TestClock.adjust("31 days");
        const afterSettle = yield* maintenance.pruneEventStore();
        assert.equal(afterSettle.deletedReceiptCount, 2);
        assert.isTrue(Option.isNone(yield* sink.readCommandReplay(webhookCommandId)));
        assert.isTrue(Option.isNone(yield* sink.readCommandReplay(webhookInitialMsgCommandId)));
        assert.isTrue((yield* maintenance.verify).valid);
      }).pipe(Effect.provide(makeRestartLayer()));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
