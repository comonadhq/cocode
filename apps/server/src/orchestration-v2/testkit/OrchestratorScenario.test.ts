import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import { EventId, ProjectId, ThreadId } from "@cocode/contracts/baseSchemas";
import type { OrchestrationV2AppThread } from "@cocode/contracts/orchestrationV2";
import { ProviderInstanceId } from "@cocode/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Scheduler from "effect/Scheduler";

import * as Sqlite from "../../persistence/Sqlite.ts";
import * as EventSink from "../EventSink.ts";
import * as EventStore from "../EventStore.ts";
import * as ProjectionStore from "../ProjectionStore.ts";
import * as OrchestratorScenario from "../../../testkit/OrchestratorScenario.ts";

const layer = EventSink.layer.pipe(
  Layer.provideMerge(
    Layer.merge(
      EventStore.layer,
      ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest)),
    ),
  ),
  Layer.provide(Sqlite.layerMemory),
);

const makeThread = (
  threadId: ThreadId,
  title: string,
  now: DateTime.Utc,
): OrchestrationV2AppThread => {
  const providerInstanceId = ProviderInstanceId.make("codex");
  return {
    id: threadId,
    projectId: ProjectId.make("project:scenario-wait"),
    title,
    createdBy: "user",
    creationSource: "web",
    providerInstanceId,
    modelSelection: { instanceId: providerInstanceId, model: "gpt-5" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: { rootThreadId: threadId, parentThreadId: null, relationshipToParent: null },
    forkedFrom: null,
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
    deletedAt: null,
    settledOverride: null,
    settledAt: null,
    snoozedUntil: null,
    snoozedAt: null,
    lastVisitedAt: null,
  };
};

it.effect.each([false, true] as const)(
  "[control:s3-sched-deterministic-wait] awaits already-committed and forked stored events plus producer Deferred milestones (preventYield=%s)",
  (preventYield) =>
    Effect.gen(function* () {
      const sink = yield* EventSink.EventSinkV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make(`thread:scenario-wait:${preventYield}`);
      const otherThreadId = ThreadId.make(`thread:scenario-wait:other:${preventYield}`);

      // Historical event at or before afterSequence must be skipped.
      const beforeFirst = yield* sink.latestSequence();
      yield* sink.write({
        events: [
          {
            id: EventId.make(`event:before:${preventYield}`),
            type: "thread.created",
            threadId,
            occurredAt: now,
            payload: makeThread(threadId, "Before", now),
          },
        ],
      });
      const afterCreate = yield* sink.latestSequence();
      assert.isAbove(afterCreate, beforeFirst);

      // 1. Event committed BEFORE awaitStoredEvent starts (replay path, zero subscribe gap).
      yield* sink.write({
        events: [
          {
            id: EventId.make(`event:committed-before:${preventYield}`),
            type: "thread.metadata-updated",
            threadId,
            occurredAt: now,
            payload: makeThread(threadId, "Committed before wait", now),
          },
        ],
      });
      const replayed = yield* OrchestratorScenario.awaitStoredEvent({
        afterSequence: afterCreate,
        eventType: "thread.metadata-updated",
        threadId,
        matches: (event) => event.payload.title === "Committed before wait",
      });
      assert.equal(replayed.event.payload.title, "Committed before wait");
      assert.isAbove(replayed.sequence, afterCreate);

      // 2. Event committed AFTER awaitStoredEvent starts by a forked producer (live path),
      // skipping both unrelated threads and non-matching payloads.
      const afterReplay = replayed.sequence;
      const waiter = yield* OrchestratorScenario.awaitStoredEvent({
        afterSequence: afterReplay,
        eventType: "thread.metadata-updated",
        threadId,
        matches: (event) => event.payload.title === "Committed by forked reaction",
      }).pipe(Effect.forkScoped);

      const producer = yield* sink
        .write({
          events: [
            {
              id: EventId.make(`event:other-thread:${preventYield}`),
              type: "thread.created",
              threadId: otherThreadId,
              occurredAt: now,
              payload: makeThread(otherThreadId, "Committed by forked reaction", now),
            },
            {
              id: EventId.make(`event:other-title:${preventYield}`),
              type: "thread.metadata-updated",
              threadId,
              occurredAt: now,
              payload: makeThread(threadId, "Intermediate title", now),
            },
            {
              id: EventId.make(`event:target:${preventYield}`),
              type: "thread.metadata-updated",
              threadId,
              occurredAt: now,
              payload: makeThread(threadId, "Committed by forked reaction", now),
            },
          ],
        })
        .pipe(Effect.forkScoped);

      const live = yield* Fiber.join(waiter);
      yield* Fiber.join(producer);
      assert.equal(live.event.payload.title, "Committed by forked reaction");
      assert.isAbove(live.sequence, afterReplay);

      // 3. Milestone with no stored event synchronizes via a producer-owned Deferred.
      const completed = yield* Deferred.make<string>();
      const nonEventProducer = yield* Deferred.succeed(completed, "consumed").pipe(
        Effect.forkScoped,
      );
      assert.equal(yield* Deferred.await(completed), "consumed");
      yield* Fiber.join(nonEventProducer);
    }).pipe(
      Effect.provideService(Scheduler.PreventSchedulerYield, preventYield),
      Effect.provide(layer),
    ),
);
