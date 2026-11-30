import { assert, it } from "@effect/vitest";
import {
  CommandId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
} from "@cocode/contracts";
import * as ProviderAdapter from "@cocode/provider-core/server/ProviderAdapter";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import { vi } from "vite-plus/test";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as EventSink from "./EventSink.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "./testkit/ProviderReplayHarness.ts";

it.effect.each(["model selection", "no-op"] as const)(
  "a command id racing across two threads accepts only its owner for %s [control:int-command-receipt-owner]",
  (operation) =>
    Effect.gen(function* () {
      const capabilityGate = yield* Ref.make(Effect.void);
      const instanceId = ProviderInstanceId.make("codex");
      const modelSelection = { instanceId, model: "gpt-5.1-codex" };
      const adapter = ProviderAdapter.ProviderAdapterV2.of({
        instanceId,
        driver: ProviderDriverKind.make("codex"),
        getCapabilities: () =>
          Ref.get(capabilityGate).pipe(Effect.flatten, Effect.as(CodexProviderCapabilitiesV2)),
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
