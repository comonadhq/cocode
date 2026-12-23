import * as NodeSqlite from "node:sqlite";
import { assert, it } from "@effect/vitest";
import { CommandId, EventId, MessageId, ProjectId, ThreadId } from "@cocode/contracts/baseSchemas";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2DomainEvent,
} from "@cocode/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@cocode/contracts/providerInstance";
import * as ProviderAdapter from "@cocode/provider-core/server/ProviderAdapter";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as Statement from "effect/sql/Statement";
import { vi } from "vite-plus/test";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as EventSink from "./EventSink.ts";
import * as EventStore from "./EventStore.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";

it.effect.each(["model selection", "no-op"] as const)(
  "a command id racing across two threads accepts only its owner for %s [control:int-command-receipt-owner]",
  (operation) =>
    Effect.gen(function* () {
      const capabilityGate = yield* Ref.make(Effect.void);
      const instanceId = ProviderInstanceId.make("codex");
      const modelSelection = { instanceId, model: "gpt-5.1-codex" };
      const adapter = ProviderAdapter.ProviderAdapter.of({
        instanceId,
        driver: ProviderDriverKind.make("codex"),
        getCapabilities: () =>
          Ref.get(capabilityGate).pipe(Effect.flatten, Effect.as(CodexProviderCapabilities)),
        planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
        openSession: () => Effect.die("This metadata test must not start a provider"),
      });
      const layerDatabase = SqlitePersistence.layerMemory;
      const layerTest = Layer.mergeAll(
        layerDatabase,
        ProjectionStore.layer.pipe(
          Layer.provide(NodeCrypto.layerDigest),
          Layer.provide(layerDatabase),
        ),
        EffectOutbox.layer.pipe(Layer.provide(layerDatabase)),
        ProviderReplayHarness.layerWithRegistry(
          { name: "receipt-race" },
          ProviderAdapterRegistry.layerFromAdapters([adapter]),
          { databaseLayer: layerDatabase, runEffectWorker: false },
        ),
      );
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const projections = yield* ProjectionStore.ProjectionStoreV2;
        const eventSink = yield* EventSink.EventSinkV2;
        const outbox = yield* EffectOutbox.EffectOutboxV2;
        const threadIds = [ThreadId.make("thread:race-a"), ThreadId.make("thread:race-b")] as const;
        for (const threadId of threadIds) {
          yield* orchestrator.dispatch({
            type: "thread.create",
            commandId: CommandId.make(`create:${threadId}`),
            threadId,
            projectId: ProjectId.make("project:receipt-race"),
            title: threadId,
            modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            createdBy: "user",
            creationSource: "web",
          });
        }

        const arrived = yield* Ref.make(0);
        const bothArrived = yield* Deferred.make<void>();
        const raceGate = Effect.gen(function* () {
          if ((yield* Ref.updateAndGet(arrived, (count) => count + 1)) === 2) {
            yield* Deferred.succeed(bothArrived, undefined);
          }
          yield* Deferred.await(bothArrived);
        });
        if (operation === "model selection") yield* Ref.set(capabilityGate, raceGate);
        const getThreadRecords = projections.getThreadRecords;
        using _records = vi
          .spyOn(projections, "getThreadRecords")
          .mockImplementation((...args) =>
            (operation === "no-op" ? raceGate : Effect.void).pipe(
              Effect.andThen(getThreadRecords(...args)),
            ),
          );
        const commandId = CommandId.make("command:shared");
        const dispatch = (threadId: ThreadId) =>
          operation === "model selection"
            ? orchestrator.dispatch({
                type: "thread.model-selection.set",
                commandId,
                threadId,
                modelSelection: { ...modelSelection, model: "gpt-6" },
              })
            : orchestrator.dispatch({ type: "thread.guest-share.close", commandId, threadId });
        const exits = yield* Effect.all(
          [Effect.exit(dispatch(threadIds[0])), Effect.exit(dispatch(threadIds[1]))],
          { concurrency: "unbounded" },
        ).pipe(Effect.ensuring(Ref.set(capabilityGate, Effect.void)));
        assert.deepEqual(exits.map((exit) => exit._tag).sort(), ["Failure", "Success"]);
        const outcomes = exits.map((exit, index) => ({ exit, threadId: threadIds[index] }));
        const winner = outcomes.find(({ exit }) => Exit.isSuccess(exit));
        const loser = outcomes.find(({ exit }) => Exit.isFailure(exit));
        if (winner?.threadId === undefined || loser?.threadId === undefined) {
          return yield* Effect.die("The receipt race must have one winner and one loser");
        }
        if (Exit.isFailure(winner.exit) || Exit.isSuccess(loser.exit)) {
          return yield* Effect.die("The receipt race returned inconsistent outcomes");
        }
        const error = Cause.findErrorOption(loser.exit.cause);
        if (error._tag === "None") return yield* Effect.die("The losing command must reject");
        assert.equal(error.value._tag, "OrchestratorCommandIdConflictError");
        if (error.value._tag !== "OrchestratorCommandIdConflictError") {
          return yield* Effect.die("The losing command must report receipt ownership");
        }
        assert.deepEqual(
          {
            receiptThreadId: error.value.receiptThreadId,
            commandThreadId: error.value.commandThreadId,
          },
          { receiptThreadId: winner.threadId, commandThreadId: loser.threadId },
        );

        const models = yield* Effect.forEach(threadIds, (threadId) =>
          projections
            .getThreadShell(threadId)
            .pipe(Effect.map((shell) => shell?.modelSelection.model)),
        );
        assert.deepEqual(
          Array.from(models),
          threadIds.map((threadId) =>
            operation === "model selection" && threadId === winner.threadId
              ? "gpt-6"
              : "gpt-5.1-codex",
          ),
        );
        assert.deepEqual(
          winner.exit.value.storedEvents.map((event) => ({
            type: event.event.type,
            threadId: event.event.threadId,
          })),
          operation === "model selection"
            ? [{ type: "thread.model-selection-updated", threadId: winner.threadId }]
            : [],
        );
        const replay = yield* dispatch(winner.threadId);
        assert.equal(replay.replayed, true);
        assert.equal(replay.sequence, winner.exit.value.sequence);
        assert.deepEqual(replay.storedEvents, winner.exit.value.storedEvents);
        const persistedEvents = yield* eventSink
          .readByCommandId({ commandId })
          .pipe(Stream.runCollect);
        assert.deepEqual(Array.from(persistedEvents), winner.exit.value.storedEvents);
        assert.deepEqual(yield* outbox.listByCommandId(commandId), []);
        const foreignReplay = yield* dispatch(loser.threadId).pipe(Effect.flip);
        assert.equal(foreignReplay._tag, "OrchestratorCommandIdConflictError");
      }).pipe(Effect.provide(layerTest));
    }),
);

it.effect(
  "[control:s3-prune-atomic-replay] keeps replay atomic against a concurrent prune on a second SQLite connection",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const filename = path.join(yield* fs.makeTempDirectoryScoped(), "receipt-prune-race.sqlite");
      const instanceId = ProviderInstanceId.make("codex");
      const modelSelection = { instanceId, model: "gpt-5.1-codex" };
      const adapter = ProviderAdapter.ProviderAdapter.of({
        instanceId,
        driver: ProviderDriverKind.make("codex"),
        getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
        planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
        openSession: () => Effect.die("This replay test must not start a provider"),
      });
      const layerDatabase = SqlitePersistence.layerFromPath(filename).pipe(
        Layer.provide(NodeServices.layer),
      );
      const layerTest = Layer.mergeAll(
        layerDatabase,
        EffectOutbox.layer.pipe(Layer.provide(layerDatabase)),
        ProviderReplayHarness.layerWithRegistry(
          { name: "receipt-prune-race" },
          ProviderAdapterRegistry.layerFromAdapters([adapter]),
          { databaseLayer: layerDatabase, runEffectWorker: false },
        ),
      );

      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const eventSink = yield* EventSink.EventSinkV2;
        const outbox = yield* EffectOutbox.EffectOutboxV2;
        const threadId = ThreadId.make("thread:atomic-replay");
        const commandId = CommandId.make("command:atomic-replay:send");

        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make("command:atomic-replay:create"),
          threadId,
          projectId: ProjectId.make("project:atomic-replay"),
          title: "Atomic replay",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          createdBy: "user",
          creationSource: "web",
        });

        const sendCommand = {
          type: "message.dispatch" as const,
          commandId,
          threadId,
          messageId: MessageId.make("message:atomic-replay:1"),
          text: "Hello atomic replay",
          attachments: [],
          dispatchMode: { type: "start_immediately" as const },
          createdBy: "user" as const,
          creationSource: "web" as const,
        };
        const first = yield* orchestrator.dispatch(sendCommand);
        const firstSequences = first.storedEvents.map((stored) => stored.sequence);
        assert.isAbove(firstSequences.length, 1);
        const initialOutboxCount = (yield* outbox.listByCommandId(commandId)).length;

        const atEventRead = yield* Deferred.make<void>();
        const releaseEventRead = yield* Deferred.make<void>();
        let sawReceiptLookup = false;
        let held = false;
        const pauseBeforeEvents: Statement.Transformer = (statement) => {
          const [query] = statement.compile();
          if (query.includes("FROM orchestration_command_receipts")) {
            sawReceiptLookup = true;
          } else if (sawReceiptLookup && !held && query.includes("FROM orchestration_events")) {
            held = true;
            return Deferred.succeed(atEventRead, undefined).pipe(
              Effect.andThen(Deferred.await(releaseEventRead)),
              Effect.as(statement),
            );
          }
          return Effect.succeed(statement);
        };

        const replayFiber = yield* orchestrator
          .dispatch(sendCommand)
          .pipe(
            Effect.provideService(Statement.CurrentTransformer, pauseBeforeEvents),
            Effect.forkChild,
          );
        yield* Deferred.await(atEventRead);

        // Commit a prune from an independent SQLite connection between receipt lookup and event read.
        const externalDb = new NodeSqlite.DatabaseSync(filename);
        try {
          externalDb.exec("PRAGMA busy_timeout = 5000;");
          externalDb.exec("BEGIN IMMEDIATE");
          externalDb
            .prepare("DELETE FROM orchestration_command_receipts WHERE command_id = ?")
            .run(commandId);
          externalDb
            .prepare("DELETE FROM orchestration_events WHERE command_id = ?")
            .run(commandId);
          externalDb.exec("COMMIT");
        } finally {
          externalDb.close();
        }

        yield* Deferred.succeed(releaseEventRead, undefined);
        const replayed = yield* Fiber.join(replayFiber);
        assert.equal(replayed.replayed, true);
        assert.equal(replayed.sequence, first.sequence);
        assert.deepEqual(
          replayed.storedEvents.map((stored) => stored.sequence),
          firstSequences,
        );
        assert.equal((yield* outbox.listByCommandId(commandId)).length, initialOutboxCount);

        // After the snapshot closes, the pruned receipt is a clean miss rather than a partial replay.
        const afterPrune = yield* eventSink.readCommandReplay(commandId);
        assert.isTrue(Option.isNone(afterPrune));
      }).pipe(Effect.provide(layerTest));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect(
  "[control:s3-prune-collision-bounded] bounds reservation-collision replays to the current receipt generation",
  () =>
    Effect.gen(function* () {
      const layerDatabase = SqlitePersistence.layerMemory;
      const layerStores = Layer.mergeAll(
        layerDatabase,
        EventStore.layer.pipe(Layer.provide(layerDatabase)),
        ProjectionStore.layer.pipe(
          Layer.provide(NodeCrypto.layerDigest),
          Layer.provide(layerDatabase),
        ),
      );
      const layerTest = Layer.mergeAll(
        layerStores,
        EventSink.layer.pipe(Layer.provide(layerStores)),
      );
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const sink = yield* EventSink.EventSinkV2;
        const now = yield* DateTime.now;
        const threadId = ThreadId.make("thread:collision-bounded");
        const commandId = CommandId.make("command:reused-after-expiry");
        const thread: OrchestrationV2AppThread = {
          id: threadId,
          projectId: ProjectId.make("project:collision-bounded"),
          title: "Bounded collision",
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
        const created: OrchestrationV2DomainEvent = {
          id: EventId.make("event:collision:thread-created"),
          type: "thread.created",
          threadId,
          providerInstanceId: thread.providerInstanceId,
          occurredAt: now,
          payload: thread,
        };
        const gen1 = yield* sink.commitCommand({
          commandId,
          threadId,
          commandType: "thread.create",
          acceptedAt: now,
          events: [created],
          effects: [],
        });
        assert.isTrue(gen1.committed);
        const anchorSequence = gen1.storedEvents[0]!.sequence;

        // Simulate receipt expiry while the thread.created anchor remains in orchestration_events.
        yield* sql`DELETE FROM orchestration_command_receipts WHERE command_id = ${commandId}`;

        // Generation 2: zero-event no-op command reuses commandId; collision must replay empty events.
        const gen2 = yield* sink.commitNoopCommand({
          commandId,
          threadId,
          commandType: "thread.guest-share.close",
          acceptedAt: now,
        });
        assert.isTrue(gen2.committed);
        assert.isNull(gen2.receipt.firstEventSequence);
        const noopCollision = yield* sink.commitNoopCommand({
          commandId,
          threadId,
          commandType: "thread.guest-share.close",
          acceptedAt: now,
        });
        assert.isFalse(noopCollision.committed);
        assert.deepEqual(noopCollision.storedEvents, []);
        const commitCollisionOnNoop = yield* sink.commitCommand({
          commandId,
          threadId,
          commandType: "thread.metadata.update",
          acceptedAt: now,
          events: [
            {
              id: EventId.make("event:collision:never-written"),
              type: "thread.metadata-updated",
              threadId,
              occurredAt: now,
              payload: { ...thread, title: "Ignored" },
            },
          ],
          effects: [],
        });
        assert.isFalse(commitCollisionOnNoop.committed);
        assert.deepEqual(commitCollisionOnNoop.storedEvents, []);

        // Generation 3: multi-event command reuses commandId; collision must exclude the old anchor.
        yield* sql`DELETE FROM orchestration_command_receipts WHERE command_id = ${commandId}`;
        const gen3 = yield* sink.commitCommand({
          commandId,
          threadId,
          commandType: "thread.metadata.update",
          acceptedAt: now,
          events: [
            {
              id: EventId.make("event:collision:gen3:1"),
              type: "thread.metadata-updated",
              threadId,
              occurredAt: now,
              payload: { ...thread, title: "Gen 3 A" },
            },
            {
              id: EventId.make("event:collision:gen3:2"),
              type: "thread.metadata-updated",
              threadId,
              occurredAt: now,
              payload: { ...thread, title: "Gen 3 B" },
            },
          ],
          effects: [],
        });
        assert.isTrue(gen3.committed);
        const gen3Sequences = gen3.storedEvents.map((stored) => stored.sequence);
        assert.isAbove(gen3Sequences[0]!, anchorSequence);
        assert.equal(gen3.receipt.firstEventSequence, gen3Sequences[0]);
        assert.equal(gen3.receipt.resultSequence, gen3Sequences[1]);

        const gen3Collision = yield* sink.commitCommand({
          commandId,
          threadId,
          commandType: "thread.metadata.update",
          acceptedAt: now,
          events: [
            {
              id: EventId.make("event:collision:gen3:dup"),
              type: "thread.metadata-updated",
              threadId,
              occurredAt: now,
              payload: { ...thread, title: "Duplicate" },
            },
          ],
          effects: [],
        });
        assert.isFalse(gen3Collision.committed);
        assert.deepEqual(
          gen3Collision.storedEvents.map((stored) => stored.sequence),
          gen3Sequences,
        );
      }).pipe(Effect.provide(layerTest));
    }),
);
