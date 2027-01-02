import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  ContextTransferId,
  EventId,
  MessageId,
  NodeId,
  PlanId,
  ProjectId,
  ProviderThreadId,
  RunAttemptId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@cocode/contracts/baseSchemas";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2DomainEvent,
  OrchestrationV2TurnItem,
} from "@cocode/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@cocode/contracts/providerInstance";
import { historicalMessage, limitCommandOutput } from "@cocode/provider-core/server/handoffBudget";
import * as NodeSqliteClient from "@cocode/shared/nodeSqliteClient";
import { attachmentsOf, shownImagesOf } from "@cocode/shared/threadAttachments";
import * as Arr from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as SqlClient from "effect/sql/SqlClient";
import * as Statement from "effect/sql/Statement";
import type * as Tracer from "effect/Tracer";
import { vi } from "vite-plus/test";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as EventSink from "./EventSink.ts";
import * as EventStore from "./EventStore.ts";
import * as ProjectionMaintenance from "./ProjectionMaintenance.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";
import {
  makeDynamicToolItem,
  makeMessage,
  makeNode,
  makeProviderThread,
  makeRun,
  makeThread as makeFixtureThread,
  makeTurnItem,
  messageUpdatedEvent,
  nodeUpdatedEvent,
  providerThreadUpdatedEvent,
  runEvent,
  TEST_MODEL_SELECTION,
  TEST_PROVIDER_DRIVER,
  TEST_PROVIDER_INSTANCE_ID,
  threadCreatedEvent,
  turnItemUpdatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import { makePersistenceLayers } from "../../testkit/PersistenceLayers.ts";
import * as ProjectionReplay from "../../testkit/ProjectionReplay.ts";

const database = SqlitePersistence.layerMemory;
const eventStoreProvided = EventStore.layer.pipe(Layer.provideMerge(database));
const projectionStoreProvided = ProjectionStore.layer.pipe(
  Layer.provide(NodeCrypto.layerDigest),
  Layer.provideMerge(database),
);
const stores = Layer.mergeAll(database, eventStoreProvided, projectionStoreProvided);
const layerTest = Layer.mergeAll(
  stores,
  OrchestrationEventStore.layer.pipe(Layer.provide(database)),
  EventSink.layer.pipe(Layer.provide(stores)),
  ProjectionMaintenance.layer.pipe(Layer.provide(stores)),
);

const providerInstanceId = ProviderInstanceId.make("codex");
const providerDriver = ProviderDriverKind.make("codex");
const modelSelection = { instanceId: providerInstanceId, model: "gpt-5.4" };

function makeThread(threadId: ThreadId, now: DateTime.Utc): OrchestrationV2AppThread {
  return {
    id: threadId,
    projectId: ProjectId.make(`project:${threadId}`),
    title: "Turn item compaction",
    providerInstanceId,
    modelSelection,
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
}

function threadCreated(thread: OrchestrationV2AppThread, now: DateTime.Utc) {
  return {
    id: EventId.make("event:turn-item-compaction:thread"),
    type: "thread.created",
    threadId: thread.id,
    providerInstanceId,
    occurredAt: now,
    payload: thread,
  } satisfies OrchestrationV2DomainEvent;
}

const itemSpecs = [
  { key: "command", type: "command_execution", ordinal: 10 },
  { key: "reasoning", type: "reasoning", ordinal: 20 },
  { key: "todo", type: "todo_list", ordinal: 30 },
  { key: "commanded", type: "command_execution", ordinal: 40 },
] as const;

function itemEvent(
  threadId: ThreadId,
  now: DateTime.Utc,
  spec: (typeof itemSpecs)[number],
  revision: number,
  eventId = `event:turn-item-compaction:${spec.key}:${revision}`,
): OrchestrationV2DomainEvent {
  const id = TurnItemId.make(`turn-item:compaction:${spec.key}`);
  const growing = `${spec.key}:${revision}:` + "x".repeat((revision + 1) * 192);
  const completed = revision === 69;
  const base = {
    id,
    threadId,
    runId: null,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: spec.ordinal,
    status: completed ? ("completed" as const) : ("running" as const),
    title: spec.key,
    startedAt: now,
    completedAt: completed ? now : null,
    updatedAt: now,
  };
  let payload: OrchestrationV2TurnItem;
  switch (spec.type) {
    case "command_execution":
      payload = {
        ...base,
        type: "command_execution",
        input: `run ${spec.key}`,
        output: growing,
      };
      break;
    case "reasoning":
      payload = { ...base, type: "reasoning", text: growing, streaming: !completed };
      break;
    case "todo_list":
      payload = {
        ...base,
        type: "todo_list",
        planId: PlanId.make("plan:turn-item-compaction"),
        steps: [{ id: "step", text: growing, status: completed ? "completed" : "running" }],
        explanation: growing,
      };
      break;
  }
  return {
    id: EventId.make(eventId),
    type: "turn-item.updated",
    threadId,
    occurredAt: now,
    payload,
  };
}

function subagentEvents(
  threadId: ThreadId,
  now: DateTime.Utc,
  revision: number,
  eventSuffix = String(revision),
): ReadonlyArray<OrchestrationV2DomainEvent> {
  const id = NodeId.make("subagent:turn-item-compaction");
  const prompt = revision === 0 ? "Review prompt A. ".repeat(40) : "Review prompt B. ".repeat(40);
  const progress = `Review progress ${revision}`;
  return [
    {
      id: EventId.make(`event:turn-item-compaction:subagent:${eventSuffix}`),
      type: "subagent.updated",
      threadId,
      occurredAt: now,
      payload: {
        id,
        threadId,
        runId: null,
        parentNodeId: NodeId.make("node:turn-item-compaction-parent"),
        origin: "provider_native",
        createdBy: "agent",
        driver: providerDriver,
        providerInstanceId,
        providerThreadId: null,
        childThreadId: null,
        nativeTaskRef: {
          driver: providerDriver,
          nativeId: "compaction-review",
          strength: "strong",
        },
        prompt,
        progress,
        title: "Review",
        model: null,
        status: "running",
        result: null,
        startedAt: now,
        completedAt: null,
        updatedAt: now,
      },
    },
    {
      id: EventId.make(`event:turn-item-compaction:subagent-item:${eventSuffix}`),
      type: "turn-item.updated",
      threadId,
      occurredAt: now,
      payload: {
        id: TurnItemId.make("turn-item:compaction:subagent"),
        threadId,
        runId: null,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 50,
        status: "running",
        title: "Review",
        startedAt: now,
        completedAt: null,
        updatedAt: now,
        type: "subagent",
        subagentId: id,
        origin: "provider_native",
        driver: providerDriver,
        providerInstanceId,
        childThreadId: null,
        prompt,
        progress,
        result: null,
      },
    },
  ] satisfies ReadonlyArray<OrchestrationV2DomainEvent>;
}

const insertRunningRunUpdate = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const sink = yield* EventSink.EventSinkV2;
    const now = yield* DateTime.now;
    yield* sink.write({
      events: [
        runEvent(
          "event:prune:run-running",
          "run.updated",
          makeRun(threadId, RunId.make("run:prune:running"), now, { status: "running" }),
        ),
      ],
    });
  });

const captureThroughHead = Effect.flatMap(
  SqlClient.SqlClient,
  (sql) => sql`
    UPDATE shared_context_capture_cursor
    SET sequence = (SELECT MAX(sequence) FROM orchestration_events)
    WHERE singleton = 1
  `,
);

const seedImportedLegacyThread = (threadId: string) =>
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) => sql`
      INSERT INTO orchestration_v2_legacy_imports (
        thread_id, source_updated_at, shell_imported_at, transcript_imported_at,
        imported_message_count
      ) VALUES (${threadId}, '2026-10-17', '2026-10-17', '2026-10-17', 0)
    `,
  );

const insertImportedLegacyEvent = (threadId: string, version: number) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const store = yield* EventStore.EventStoreV2;
    const rows = yield* sql<{ readonly sequence: number }>`
      INSERT INTO orchestration_events (
        event_id, aggregate_kind, stream_id, stream_version, event_type,
        occurred_at, actor_kind, payload_json, metadata_json, application_event_version
      ) VALUES (
        ${`${threadId}:${version}`}, 'thread', ${threadId}, ${version}, 'thread.message-appended',
        '2026-10-17', 'user', '{}', '{}', 1
      ) RETURNING sequence
    `;
    const sequence = Option.getOrThrow(Arr.head(rows)).sequence;
    if (sequence > store.recent.head) store.recent.head = sequence;
    return sequence;
  });

const latestSequence = Effect.flatMap(
  SqlClient.SqlClient,
  (sql) => sql<{ readonly sequence: number }>`
    SELECT MAX(sequence) AS sequence FROM orchestration_events
  `,
).pipe(Effect.map((rows) => Option.getOrThrow(Arr.head(rows)).sequence));

const remainingSequences = Effect.flatMap(
  SqlClient.SqlClient,
  (sql) => sql<{ readonly sequence: number }>`
    SELECT sequence FROM orchestration_events ORDER BY sequence
  `,
).pipe(Effect.map((rows) => rows.map((row) => row.sequence)));

const remainingEventIds = (threadId: ThreadId) =>
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) => sql<{ readonly event_id: string }>`
      SELECT event_id FROM orchestration_events WHERE stream_id = ${threadId} ORDER BY sequence
    `,
  ).pipe(Effect.map((rows) => rows.map((row) => row.event_id)));

it.effect.each([false, true])(
  "[control:prune-retained-day] prunes covered events once the retained day has passed (offline=%s)",
  (offline) =>
    Effect.gen(function* () {
      const sink = yield* EventSink.EventSinkV2;
      const eventStore = yield* EventStore.EventStoreV2;
      const events = yield* OrchestrationEventStore.OrchestrationEventStore;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
      const prune = () => maintenance.pruneEventStore(Effect.void, { offline });
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread:prune");
      yield* sink.write({ events: [threadCreated(makeThread(threadId, now), now)] });
      for (const revision of [0, 1, 2]) {
        yield* sink.write({ events: [itemEvent(threadId, now, itemSpecs[0], revision)] });
      }
      yield* sink.write({ events: subagentEvents(threadId, now, 0) });
      yield* insertRunningRunUpdate(threadId);
      yield* sink.write({ events: [itemEvent(threadId, now, itemSpecs[1], 0)] });

      assert.equal((yield* prune()).deletedEventCount, 0);
      const markedThrough = yield* eventStore.latestSequence();

      yield* sink.write({ events: subagentEvents(threadId, now, 0, "repeat") });
      yield* sink.write({ events: [itemEvent(threadId, now, itemSpecs[0], 3)] });
      const highWater = yield* eventStore.latestSequence();
      const projection = yield* projections.getThreadProjection(threadId);
      yield* captureThroughHead;

      yield* TestClock.adjust("23 hours");
      assert.equal((yield* prune()).deletedEventCount, 0);
      yield* TestClock.adjust("1 hour");
      assert.equal((yield* prune()).deletedEventCount, 4);

      assert.deepEqual(yield* remainingEventIds(threadId), [
        "event:turn-item-compaction:thread",
        "event:turn-item-compaction:subagent:0",
        "event:turn-item-compaction:subagent-item:0",
        "event:prune:run-running",
        "event:turn-item-compaction:subagent:repeat",
        "event:turn-item-compaction:subagent-item:repeat",
        "event:turn-item-compaction:command:3",
      ]);
      assert.equal(yield* events.prunedThroughSequence, markedThrough);
      assert.equal(yield* eventStore.latestSequence(), highWater);
      assert.equal(yield* eventStore.latestSequence({ threadId }), highWater);
      assert.deepEqual(yield* projections.getThreadProjection(threadId), projection);
      const repeated = yield* eventStore
        .read({ threadId, eventType: "subagent.updated", afterSequence: markedThrough })
        .pipe(Stream.runCollect);
      assert.deepEqual(
        Array.from(repeated, (stored) =>
          stored.event.type === "subagent.updated" ? stored.event.payload.prompt : null,
        ),
        ["Review prompt A. ".repeat(40)],
      );
    }).pipe(Effect.provide(layerTest)),
);

it.effect.each([
  { offline: false, otherStreams: 0 },
  { offline: true, otherStreams: 0 },
  { offline: false, otherStreams: 600 },
])(
  "[control:prune-head-anchor] keeps the anchor that an idle stream head below the boundary borrows from (offline=$offline, other streams=$otherStreams)",
  ({ offline, otherStreams }) =>
    Effect.gen(function* () {
      const sink = yield* EventSink.EventSinkV2;
      const eventStore = yield* EventStore.EventStoreV2;
      const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
      const sql = yield* SqlClient.SqlClient;
      const prune = () => maintenance.pruneEventStore(Effect.void, { offline });
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread:prune-head");
      const busyThreadId = ThreadId.make("thread:prune-head-busy");
      yield* sql`
        WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${otherStreams})
        INSERT INTO orchestration_events (
          event_id, aggregate_kind, stream_id, stream_version, event_type,
          occurred_at, actor_kind, payload_json, metadata_json, application_event_version
        )
        SELECT
          'event:other-stream:' || i, CASE WHEN i % 2 = 0 THEN 'zz-other' ELSE 'thread' END,
          'thread:zz-other-' || i, 1, 'message.updated', ${DateTime.formatIso(now)}, 'server',
          '{}', '{}', 2
        FROM n
        WHERE ${otherStreams} > 0
      `;
      (yield* EventStore.EventStoreV2).recent.head = otherStreams;
      yield* sink.write({ events: [threadCreated(makeThread(threadId, now), now)] });
      yield* sink.write({ events: subagentEvents(threadId, now, 0) });
      yield* sink.write({ events: subagentEvents(threadId, now, 0, "repeat") });
      yield* sink.write({
        events: [
          {
            ...threadCreated(makeThread(busyThreadId, now), now),
            id: EventId.make("event:prune-head:busy-thread"),
          },
        ],
      });
      yield* captureThroughHead;
      yield* prune();
      yield* TestClock.adjust("1 day");
      assert.equal((yield* prune()).deletedEventCount, 2);

      assert.deepEqual(yield* remainingEventIds(threadId), [
        "event:turn-item-compaction:thread",
        "event:turn-item-compaction:subagent-item:0",
        "event:turn-item-compaction:subagent-item:repeat",
      ]);
      const stored = yield* eventStore.read({ threadId }).pipe(Stream.runCollect);
      const head = Array.from(stored).at(-1)?.event;
      assert.deepEqual(
        head?.type === "turn-item.updated" && head.payload.type === "subagent"
          ? head.payload.prompt
          : null,
        "Review prompt A. ".repeat(40),
      );
    }).pipe(Effect.provide(layerTest)),
);

it.effect(
  "[control:prune-appended-anchor] keeps an anchor that a row appended during the pass borrows from",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const sink = yield* EventSink.EventSinkV2;
        const eventStore = yield* EventStore.EventStoreV2;
        const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
        const now = yield* DateTime.now;
        const threadId = ThreadId.make("thread:prune-race");
        yield* sink.write({ events: [threadCreated(makeThread(threadId, now), now)] });
        yield* sink.write({ events: subagentEvents(threadId, now, 0) });
        yield* maintenance.pruneEventStore();
        yield* sink.write({ events: [itemEvent(threadId, now, itemSpecs[0], 0)] });
        yield* captureThroughHead;
        yield* TestClock.adjust("1 day");

        const scanStarted = yield* Deferred.make<void>();
        const releaseScan = yield* Deferred.make<void>();
        let blocked = false;
        const blockFirstScanPage: Statement.Transformer = (statement) => {
          const [query] = statement.compile();
          if (!blocked && query.includes("END AS prunable")) {
            blocked = true;
            return Deferred.succeed(scanStarted, undefined).pipe(
              Effect.andThen(Deferred.await(releaseScan)),
              Effect.as(statement),
            );
          }
          return Effect.succeed(statement);
        };
        const pass = yield* maintenance
          .pruneEventStore()
          .pipe(
            Effect.provideService(Statement.CurrentTransformer, blockFirstScanPage),
            Effect.forkScoped,
          );
        yield* Deferred.await(scanStarted);
        yield* sink.write({ events: subagentEvents(threadId, now, 0, "late") });
        yield* Deferred.succeed(releaseScan, undefined);
        assert.equal((yield* Fiber.join(pass)).deletedEventCount, 0);

        const late = yield* eventStore
          .read({ threadId, eventType: "subagent.updated" })
          .pipe(Stream.runCollect);
        assert.deepEqual(
          Array.from(late, (stored) =>
            stored.event.type === "subagent.updated" ? stored.event.payload.prompt : null,
          ),
          ["Review prompt A. ".repeat(40), "Review prompt A. ".repeat(40)],
        );
      }),
    ).pipe(Effect.provide(layerTest)),
);

it.effect("keeps the rows a command wrote and their prompt anchors for a receipt replay", () =>
  Effect.gen(function* () {
    const sink = yield* EventSink.EventSinkV2;
    const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
    const now = yield* DateTime.now;
    const threadId = ThreadId.make("thread:prune-replay");
    const commandId = CommandId.make("command:prune-replay");
    yield* sink.write({ events: [threadCreated(makeThread(threadId, now), now)] });
    yield* sink.write({ events: subagentEvents(threadId, now, 0) });
    yield* sink.commitCommand({
      commandId,
      threadId,
      commandType: "delegated_task.request",
      acceptedAt: now,
      events: subagentEvents(threadId, now, 0, "commanded"),
      effects: [],
    });
    for (const revision of [0, 1]) {
      yield* sink.write({ events: [itemEvent(threadId, now, itemSpecs[0], revision)] });
    }
    yield* captureThroughHead;
    yield* maintenance.pruneEventStore();
    yield* TestClock.adjust("1 day");
    yield* maintenance.pruneEventStore();

    const replayed = yield* sink.readByCommandId({ commandId }).pipe(Stream.runCollect);
    assert.deepEqual(
      Array.from(replayed, ({ event }) =>
        event.type === "subagent.updated"
          ? event.payload.prompt
          : event.type === "turn-item.updated" && event.payload.type === "subagent"
            ? event.payload.prompt
            : null,
      ),
      ["Review prompt A. ".repeat(40), "Review prompt A. ".repeat(40)],
    );
    assert.deepEqual(yield* remainingEventIds(threadId), [
      "event:turn-item-compaction:thread",
      "event:turn-item-compaction:subagent:0",
      "event:turn-item-compaction:subagent-item:0",
      "event:turn-item-compaction:subagent:commanded",
      "event:turn-item-compaction:subagent-item:commanded",
      "event:turn-item-compaction:command:1",
    ]);
  }).pipe(Effect.provide(layerTest)),
);

it.effect(
  "[control:prune-capture-floor] keeps every event from the capture cursor on, also imported v1 events",
  () =>
    Effect.gen(function* () {
      const sink = yield* EventSink.EventSinkV2;
      const events = yield* OrchestrationEventStore.OrchestrationEventStore;
      const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread:prune-floor");
      const legacyThreadId = "thread:prune-floor-legacy";
      yield* seedImportedLegacyThread(legacyThreadId);
      yield* sink.write({ events: [threadCreated(makeThread(threadId, now), now)] });
      const created = yield* latestSequence;
      yield* sink.write({ events: [itemEvent(threadId, now, itemSpecs[0], 0)] });
      yield* sink.write({ events: [itemEvent(threadId, now, itemSpecs[0], 1)] });
      yield* insertImportedLegacyEvent(legacyThreadId, 0);
      yield* sink.write({ events: [itemEvent(threadId, now, itemSpecs[0], 2)] });
      yield* captureThroughHead;
      const cursor = yield* latestSequence;
      const legacyAfterCursor = yield* insertImportedLegacyEvent(legacyThreadId, 1);
      yield* sink.write({ events: [itemEvent(threadId, now, itemSpecs[0], 3)] });
      const head = yield* latestSequence;

      yield* maintenance.pruneEventStore();
      yield* TestClock.adjust("1 day");
      yield* maintenance.pruneEventStore();

      assert.deepEqual(yield* remainingSequences, [created, cursor, legacyAfterCursor, head]);
      assert.equal(yield* events.prunedThroughSequence, cursor - 1);
    }).pipe(Effect.provide(layerTest)),
);

it.effect(
  "[control:prune-missing-cursor] prunes no event while shared-context capture has no cursor",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const sink = yield* EventSink.EventSinkV2;
      const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread:prune-no-cursor");
      const legacyThreadId = "thread:prune-no-cursor-legacy";
      yield* seedImportedLegacyThread(legacyThreadId);
      yield* sink.write({ events: [threadCreated(makeThread(threadId, now), now)] });
      for (const revision of [0, 1, 2]) {
        yield* sink.write({ events: [itemEvent(threadId, now, itemSpecs[0], revision)] });
      }
      yield* insertImportedLegacyEvent(legacyThreadId, 0);
      const before = yield* remainingSequences;
      yield* sql`DELETE FROM shared_context_capture_cursor`;

      yield* maintenance.pruneEventStore();
      yield* TestClock.adjust("1 day");
      yield* maintenance.pruneEventStore();

      assert.deepEqual(yield* remainingSequences, before);
    }).pipe(Effect.provide(layerTest)),
);

function messageUpdated(threadId: ThreadId, now: DateTime.Utc, text: string) {
  return {
    id: EventId.make(`event:purge:${threadId}:message`),
    type: "message.updated",
    threadId,
    occurredAt: now,
    payload: {
      createdBy: "user",
      creationSource: "web",
      id: MessageId.make(`message:${threadId}`),
      threadId,
      runId: null,
      nodeId: null,
      role: "user",
      text,
      attachments: [],
      streaming: false,
      createdAt: now,
      updatedAt: now,
    },
  } satisfies OrchestrationV2DomainEvent;
}

const writeThread = (thread: OrchestrationV2AppThread, now: DateTime.Utc) =>
  Effect.flatMap(EventSink.EventSinkV2, (sink) =>
    Effect.gen(function* () {
      yield* sink.write({
        events: [{ ...threadCreated(thread, now), id: EventId.make(`event:purge:${thread.id}`) }],
      });
      yield* sink.write({ events: [messageUpdated(thread.id, now, `secret in ${thread.id}`)] });
      yield* sink.write({
        events: [itemEvent(thread.id, now, itemSpecs[0], 0, `event:purge:${thread.id}:item`)],
      });
    }),
  );

const deleteThread = (thread: OrchestrationV2AppThread, now: DateTime.Utc) =>
  Effect.flatMap(EventSink.EventSinkV2, (sink) =>
    sink.write({
      events: [
        {
          id: EventId.make(`event:purge:${thread.id}:deleted`),
          type: "thread.deleted",
          threadId: thread.id,
          providerInstanceId,
          occurredAt: now,
          payload: { ...thread, deletedAt: now, updatedAt: now },
        },
      ],
    }),
  );

const contentRowCount = (threadId: ThreadId) =>
  Effect.flatMap(SqlClient.SqlClient, (sql) =>
    Effect.forEach(ProjectionMaintenance.DELETED_THREAD_CONTENT_TABLES, (table) =>
      sql<{ readonly count: number }>`
          SELECT COUNT(*) AS count FROM ${sql(table)} WHERE thread_id = ${threadId}
        `.pipe(Effect.map((rows) => rows[0]?.count ?? 0)),
    ),
  ).pipe(Effect.map((counts) => counts.reduce((sum, count) => sum + count, 0)));

const searchMatches = (text: string) =>
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) => sql<{ readonly count: number }>`
      SELECT COUNT(*) AS count FROM orchestration_v2_message_search
      WHERE orchestration_v2_message_search MATCH ${`"${text}"`}
    `,
  ).pipe(Effect.map((rows) => rows[0]?.count ?? 0));

const ingest = (events: ReadonlyArray<OrchestrationV2DomainEvent>) =>
  Effect.flatMap(EventSink.EventSinkV2, (sink) => sink.write({ events }));

const pruneSteps = Effect.flatMap(ProjectionMaintenance.ProjectionMaintenanceV2, (maintenance) =>
  maintenance.pruneSteps(),
);

const itemIds = (threadId: ThreadId) =>
  Effect.flatMap(ProjectionStore.ProjectionStoreV2, (projections) =>
    projections.getThreadProjection(threadId),
  ).pipe(Effect.map((projection) => projection.turnItems.map((item) => String(item.id))));

it.effect("steps of idle threads go and everything a person reads stays", () =>
  Effect.gen(function* () {
    const now = yield* DateTime.now;
    const start = (id: string, overrides: Partial<OrchestrationV2AppThread> = {}) => {
      const threadId = ThreadId.make(`thread:${id}`);
      const step = (name: string, ordinal: number, more: object = {}) =>
        turnItemUpdatedEvent(
          `event:${id}:${name}`,
          makeDynamicToolItem(threadId, TurnItemId.make(`${id}/${name}`), now, {
            ordinal,
            ...more,
          }),
        );
      return ingest([
        threadCreatedEvent(`event:${id}`, makeFixtureThread(threadId, now, overrides)),
        step("read", 1),
        step("unnamed", 2, { toolName: null }),
        step("failed", 3, { status: "failed" }),
        step("page", 4, { output: { htmlRender: { attachmentId: "page" } } }),
        step("recording", 5, { toolName: "mcp__cocode__preview_recording_stop" }),
        turnItemUpdatedEvent(`event:${id}:answer`, {
          ...makeDynamicToolItem(threadId, TurnItemId.make(`${id}/answer`), now, { ordinal: 6 }),
          type: "assistant_message",
          messageId: MessageId.make(`message:${id}`),
          text: "Done",
          attachments: [],
          streaming: false,
        } as OrchestrationV2TurnItem),
      ]);
    };
    const lineage = (sideChat: boolean): OrchestrationV2AppThread["lineage"] => ({
      parentThreadId: ThreadId.make("thread:main"),
      rootThreadId: ThreadId.make("thread:main"),
      relationshipToParent: sideChat ? "fork" : "subagent",
      ...(sideChat ? { sideChat: true } : {}),
    });
    yield* start("main");
    yield* start("child", { lineage: lineage(false) });
    yield* start("side", { lineage: lineage(true) });
    yield* start("working", { lineage: lineage(false) });
    yield* start("forked");
    const forkOf = (source: string, id: string, deletedAt: DateTime.Utc | null) =>
      threadCreatedEvent(
        `event:${id}`,
        makeFixtureThread(ThreadId.make(`thread:${id}`), now, {
          deletedAt,
          forkedFrom: {
            type: "run",
            threadId: ThreadId.make(`thread:${source}`),
            runId: RunId.make(`run:${source}`),
          },
        }),
      );
    yield* ingest([forkOf("forked", "fork", now), forkOf("fork", "fork-of-fork", null)]);
    yield* start("native", { lineage: lineage(false) });
    yield* ingest([
      nodeUpdatedEvent(
        "event:native:root",
        makeNode(ThreadId.make("thread:native"), NodeId.make("node:native"), now, {
          kind: "root_turn",
          status: "running",
        }),
      ),
    ]);
    const working = ThreadId.make("thread:working");
    yield* ingest([
      runEvent(
        "event:working:run",
        "run.created",
        makeRun(working, RunId.make("run:working"), now, { status: "running" }),
      ),
    ]);
    const all = ["read", "unnamed", "failed", "page", "recording", "answer"];
    const kept = all.slice(2);
    const remaining = Effect.forEach(
      ["child", "main", "side", "working", "forked", "native"],
      (id) =>
        Effect.map(itemIds(ThreadId.make(`thread:${id}`)), (ids) =>
          ids.map((itemId) => itemId.slice(id.length + 1)),
        ),
    );

    yield* TestClock.adjust("47 hours");
    yield* pruneSteps;
    assert.deepEqual(yield* remaining, [all, all, all, all, all, all]);
    yield* TestClock.adjust("1 hour");
    assert.equal((yield* pruneSteps).deletedStepCount, 2);
    assert.deepEqual(yield* remaining, [kept, all, all, all, all, all]);
    yield* TestClock.adjust("28 days");
    yield* pruneSteps;
    // A file restore reads a side chat's steps, a running thread is not idle, and a live fork of a
    // deleted fork still shows the first thread's steps.
    assert.deepEqual(yield* remaining, [kept, kept, all, all, all, all]);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("output from before a compaction shrinks two days later, once", () =>
  Effect.gen(function* () {
    const now = yield* DateTime.now;
    const threadId = ThreadId.make("thread:compacted");
    const base = (name: string, ordinal: number) => {
      const {
        toolName: _toolName,
        input: _input,
        output: _output,
        type: _type,
        ...item
      } = makeDynamicToolItem(threadId, TurnItemId.make(name), now, { ordinal });
      return item;
    };
    const log = `${"line\n".repeat(4_000)}exited with exit code 2`;
    const items: ReadonlyArray<OrchestrationV2TurnItem> = [
      { ...base("command", 1), type: "command_execution", input: "make", output: log },
      makeDynamicToolItem(threadId, TurnItemId.make("tool"), now, {
        ordinal: 2,
        input: { path: "a.ts", content: "x".repeat(20_000) },
        output: { threadId: "thread:linked", text: log },
      }),
      makeDynamicToolItem(threadId, TurnItemId.make("recording"), now, {
        ordinal: 3,
        toolName: "mcp__cocode__preview_recording_stop",
        output: { id: "recording", note: log },
      }),
      makeDynamicToolItem(threadId, TurnItemId.make("other-conversation"), now, {
        ordinal: 4,
        providerThreadId: ProviderThreadId.make("provider-thread:other"),
        output: log,
      }),
      {
        ...base("finished-after", 5),
        type: "command_execution",
        input: "make",
        output: log,
        updatedAt: DateTime.add(now, { minutes: 1 }),
      },
      { ...base("compaction", 6), type: "compaction", driver: TEST_PROVIDER_DRIVER },
      { ...base("later", 7), type: "command_execution", input: "make", output: log },
    ];
    yield* ingest([
      threadCreatedEvent("event:compacted", makeFixtureThread(threadId, now)),
      ...items.map((item) => turnItemUpdatedEvent(`event:${item.id}`, item)),
    ]);
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const read = Effect.map(
      projections.getThreadProjection(threadId),
      (projection) => projection.turnItems,
    );
    const before = yield* read;
    const side = ThreadId.make("thread:compacted-side");
    yield* ingest([
      threadCreatedEvent(
        "event:compacted-side",
        makeFixtureThread(side, now, {
          lineage: {
            parentThreadId: threadId,
            rootThreadId: threadId,
            relationshipToParent: "fork",
            sideChat: true,
          },
        }),
      ),
      ...items.map((item) =>
        turnItemUpdatedEvent(`event:side:${item.id}`, {
          ...item,
          id: TurnItemId.make(`side:${item.id}`),
          threadId: side,
        }),
      ),
    ]);
    const sideRead = Effect.map(
      projections.getThreadProjection(side),
      (projection) => projection.turnItems,
    );
    const sideBefore = yield* sideRead;
    const handoff = (item: OrchestrationV2TurnItem) => historicalMessage(limitCommandOutput(item));

    yield* TestClock.adjust("47 hours");
    assert.equal((yield* pruneSteps).expiredOutputCount, 0);
    yield* TestClock.adjust("1 hour");
    assert.equal((yield* pruneSteps).expiredOutputCount, 2);
    const [command, tool, ...rest] = yield* read;
    assert.deepEqual(rest, before.slice(2));
    assert.deepEqual(yield* sideRead, sideBefore);
    // Another provider gets the same text, and the red mark outlives the output it was read from.
    assert.deepEqual(handoff(command!), handoff(before[0]!));
    assert.deepInclude(command, { outputIndicatesFailure: true });
    assert.deepInclude(tool, { output: { threadId: "thread:linked" }, outputExpired: true });
    assert.isBelow(JSON.stringify(tool).length, 6_000);
    assert.equal((yield* pruneSteps).expiredOutputCount, 0);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("[control:attachments-stored-count] count and previews follow each write", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const now = yield* DateTime.now;
    const thread = makeThread(ThreadId.make("thread:counted"), now);
    const file = (id: string) =>
      ({ type: "file", id, name: `${id}.txt`, mimeType: "text/plain", sizeBytes: 3 }) as const;
    const png = { type: "image", mimeType: "image/png", data: "A".repeat(8_000) };
    const sent = makeMessage(thread.id, MessageId.make("sent"), now, {
      role: "user",
      attachments: [file("one")],
    });
    const reply = makeMessage(thread.id, MessageId.make("reply"), now, { streaming: true });
    const shot = makeDynamicToolItem(thread.id, TurnItemId.make("shot"), now, {
      ordinal: 2,
      status: "running",
    });
    const stored = (table: "messages" | "turn_items", id: "message_id" | "turn_item_id") =>
      sql<{ readonly id: string; readonly count: number }>`
        SELECT ${sql(id)} AS id, attachment_count AS count
        FROM ${sql(`orchestration_v2_projection_${table}`)} WHERE thread_id = ${thread.id}
      `;
    const counts = Effect.gen(function* () {
      const rows = [
        ...(yield* stored("messages", "message_id")),
        ...(yield* stored("turn_items", "turn_item_id")),
      ];
      return Object.fromEntries(rows.map(({ id, count }) => [id, count]));
    });
    const listed = Effect.map(projections.getThreadProjection(thread.id), (projection) =>
      Object.fromEntries([
        ...projection.messages.map((message) => [
          message.id,
          attachmentsOf(message).length + shownImagesOf(message).length,
        ]),
        ...projection.turnItems
          .filter((item) => item.type !== "user_message")
          .map((item) => [item.id, attachmentsOf(item).length]),
      ]),
    );
    const previewed = sql<{ readonly record_id: string }>`
      SELECT record_id FROM thread_attachment_previews ORDER BY record_id
    `.pipe(Effect.map((rows) => rows.map((row) => row.record_id)));

    yield* ingest([
      threadCreated(thread, now),
      messageUpdatedEvent("event:sent", sent),
      turnItemUpdatedEvent("event:sent:item", {
        ...makeTurnItem(thread.id, TurnItemId.make("sent-item"), now, {
          type: "user_message",
          createdBy: "user",
          creationSource: "web",
          messageId: sent.id,
          inputIntent: "turn_start",
          text: sent.text,
          attachments: sent.attachments,
        }),
      }),
      messageUpdatedEvent("event:reply", reply),
      turnItemUpdatedEvent("event:shot", shot),
    ]);
    assert.deepEqual(yield* counts, { sent: 1, "sent-item": 0, reply: 0, shot: 0 });

    const replyWithFile = { ...reply, attachments: [file("two")] };
    const deeperThanSqliteReads: unknown = JSON.parse(`${"[".repeat(1_100)}${"]".repeat(1_100)}`);
    const shotWithImages = {
      ...shot,
      output: { content: [png, png], structuredContent: deeperThanSqliteReads },
    };
    yield* ingest([
      messageUpdatedEvent("event:reply:file", replyWithFile),
      turnItemUpdatedEvent("event:shot:images", shotWithImages),
    ]);
    const grown = { sent: 1, reply: 1, shot: 2 };
    assert.deepEqual(yield* counts, { ...grown, "sent-item": 0 });
    assert.deepEqual(yield* listed, grown);

    for (const recordId of ["reply", "sent", "shot"]) {
      yield* sql`
        INSERT INTO thread_attachment_previews (
          record_id, entry_key, source_revision, mime_type, width, height, created_at, bytes
        ) VALUES (
          ${recordId}, 'entry', 'first', 'image/jpeg', 2, 1, ${DateTime.formatIso(now)},
          ${new Uint8Array([1])}
        )
      `;
    }
    yield* sql`
      INSERT INTO thread_attachment_previews
      SELECT record_id, 'attachment:one', source_revision, mime_type, width, height, created_at, bytes
      FROM thread_attachment_previews WHERE record_id = 'sent'
    `;
    yield* ingest([
      messageUpdatedEvent("event:sent:swapped", { ...sent, attachments: [file("three")] }),
    ]);
    assert.deepEqual(yield* counts, { ...grown, "sent-item": 0 });
    assert.deepEqual(yield* previewed, ["reply", "sent", "shot"]);
    yield* ingest([
      messageUpdatedEvent("event:reply:text", { ...replyWithFile, text: "More" }),
      turnItemUpdatedEvent("event:shot:title", { ...shotWithImages, title: "Screen" }),
    ]);
    assert.deepEqual(yield* counts, { ...grown, "sent-item": 0 });
    yield* ingest([
      messageUpdatedEvent("event:reply:finished", {
        ...replyWithFile,
        streaming: false,
        mediaSizes: { "a.png": { width: 1, height: 1 } },
      }),
    ]);
    assert.deepEqual(yield* listed, { sent: 1, reply: 2, shot: 2 });
    assert.deepEqual(yield* counts, { sent: 1, "sent-item": 0, reply: 2, shot: 2 });
    assert.deepEqual(yield* previewed, ["reply", "sent", "shot"]);

    yield* ingest([
      turnItemUpdatedEvent("event:shot:finished", {
        ...shot,
        status: "completed",
        output: { content: [{ type: "image", mimeType: "image/png" }, png] },
      }),
      turnItemUpdatedEvent(
        "event:compaction",
        makeTurnItem(thread.id, TurnItemId.make("compaction"), now, {
          type: "compaction",
          ordinal: 3,
          driver: TEST_PROVIDER_DRIVER,
        }),
      ),
    ]);
    const shrunk = { sent: 1, reply: 2, shot: 1, compaction: 0 };
    assert.deepEqual(yield* listed, shrunk);
    assert.deepEqual(yield* counts, { ...shrunk, "sent-item": 0 });
    assert.deepEqual(yield* previewed, ["reply", "sent"]);

    yield* TestClock.adjust("2 days");
    assert.equal((yield* pruneSteps).expiredOutputCount, 1);
    assert.deepEqual(yield* listed, { ...shrunk, shot: 0 });
    assert.deepEqual(yield* counts, { ...shrunk, "sent-item": 0, shot: 0 });

    yield* deleteThread(thread, now);
    yield* maintenance.purgeDeletedThread(thread.id);
    assert.deepEqual(yield* counts, {});
    assert.deepEqual(yield* previewed, []);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("clients see the same thread after finished step nodes are dropped", () =>
  Effect.gen(function* () {
    const now = yield* DateTime.now;
    const threadId = ThreadId.make("thread:nodes");
    const runId = RunId.make("run:nodes");
    const root = (attempt: number) => NodeId.make(`node:root:${attempt}`);
    const attempts = [1, 2].map((attemptOrdinal): OrchestrationV2DomainEvent => ({
      id: EventId.make(`event:attempt:${attemptOrdinal}`),
      type: "run-attempt.created",
      threadId,
      runId,
      occurredAt: now,
      payload: {
        id: RunAttemptId.make(`attempt:${attemptOrdinal}`),
        runId,
        attemptOrdinal,
        providerInstanceId: TEST_PROVIDER_INSTANCE_ID,
        providerThreadId: ProviderThreadId.make("provider-thread:nodes"),
        providerTurnId: null,
        rootNodeId: root(attemptOrdinal),
        reason: attemptOrdinal === 1 ? "initial" : "steering_restart",
        status: attemptOrdinal === 1 ? "superseded" : "completed",
        startedAt: now,
        completedAt: now,
      },
    }));
    const step = (name: string, attempt: number, ordinal: number, parentNodeId = root(attempt)) => {
      const nodeId = NodeId.make(`node:${name}`);
      return [
        nodeUpdatedEvent(
          `event:node:${name}`,
          makeNode(threadId, nodeId, now, {
            runId,
            parentNodeId,
            rootNodeId: root(attempt),
            kind: "tool_call",
            status: "completed",
          }),
        ),
        turnItemUpdatedEvent(
          `event:item:${name}`,
          makeDynamicToolItem(threadId, TurnItemId.make(name), now, { runId, nodeId, ordinal }),
        ),
      ];
    };
    yield* ingest([
      threadCreatedEvent("event:nodes", makeFixtureThread(threadId, now)),
      runEvent("event:run", "run.created", makeRun(threadId, runId, now)),
      ...attempts,
      ...[1, 2].map((attempt) =>
        nodeUpdatedEvent(
          `event:root:${attempt}`,
          makeNode(threadId, root(attempt), now, { runId, kind: "root_turn", status: "completed" }),
        ),
      ),
      ...step("superseded", 1, 1),
      ...step("current", 2, 2),
      ...step("nested", 2, 3, NodeId.make("node:current")),
    ]);
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const read = Effect.map(projections.getThreadProjection(threadId), (projection) => ({
      ...projection,
      nodes: projection.nodes.toSorted((left, right) => left.id.localeCompare(right.id)),
    }));
    const before = yield* read;
    // Only the current top-level step can recover its parent from the run.
    assert.equal((yield* pruneSteps).deletedNodeCount, 1);
    assert.deepEqual(yield* read, before);
    assert.equal((yield* pruneSteps).deletedNodeCount, 0);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("a subagent that ended without an answer keeps its status", () =>
  Effect.gen(function* () {
    const now = yield* DateTime.now;
    const threadId = ThreadId.make("thread:cancelled-child");
    const root = NodeId.make("node:child-root");
    const nodeId = NodeId.make("node:child-step");
    const node = (id: NodeId, kind: "root_turn" | "tool_call") =>
      nodeUpdatedEvent(
        `event:${id}`,
        makeNode(threadId, id, now, { rootNodeId: root, kind, status: "cancelled" }),
      );
    yield* ingest([
      threadCreatedEvent("event:child", makeFixtureThread(threadId, now)),
      node(root, "root_turn"),
      node(nodeId, "tool_call"),
      // Claude's child tools name neither a run nor a provider turn.
      turnItemUpdatedEvent(
        "event:child-item",
        makeDynamicToolItem(threadId, TurnItemId.make("child-step"), now, {
          nodeId,
          status: "cancelled",
        }),
      ),
    ]);
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const rootStatus = Effect.map(
      projections.getThreadSnapshotWindow(threadId, { rowLimit: 75 }),
      ({ projection }) => projection.nodes.find((entry) => entry.id === root)?.status,
    );
    assert.equal(yield* rootStatus, "cancelled");
    assert.equal((yield* pruneSteps).deletedNodeCount, 1);
    assert.equal(yield* rootStatus, "cancelled");
  }).pipe(Effect.provide(layerTest)),
);

it.effect("a deleted thread keeps only its tombstone", () =>
  Effect.gen(function* () {
    const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const now = yield* DateTime.now;
    const deleted = makeThread(ThreadId.make("thread:purge-deleted"), now);
    const live = makeThread(ThreadId.make("thread:purge-live"), now);
    yield* writeThread(deleted, now);
    yield* writeThread(live, now);
    const liveProjection = yield* projections.getThreadProjection(live.id);
    assert.equal(yield* searchMatches("secret in thread:purge-deleted"), 1);

    yield* deleteThread(deleted, now);
    assert.isAbove(yield* maintenance.purgeDeletedThread(deleted.id), 0);

    assert.equal(yield* contentRowCount(deleted.id), 0);
    assert.equal(yield* searchMatches("secret in thread:purge-deleted"), 0);
    assert.deepEqual(yield* remainingEventIds(deleted.id), [
      "event:purge:thread:purge-deleted",
      "event:purge:thread:purge-deleted:deleted",
    ]);
    const tombstone = yield* Effect.flatMap(
      SqlClient.SqlClient,
      (sql) => sql<{ readonly deleted_at: string | null; readonly title: string }>`
        SELECT deleted_at, title FROM orchestration_v2_projection_threads
        WHERE thread_id = ${deleted.id}
      `,
    );
    assert.isNotNull(tombstone[0]?.deleted_at ?? null);
    assert.equal(tombstone[0]?.title, ProjectionMaintenance.DELETED_THREAD_TITLE);
    const leaked = yield* Effect.flatMap(
      SqlClient.SqlClient,
      (sql) => sql<{ readonly count: number }>`
        SELECT
          (SELECT COUNT(*) FROM orchestration_events
            WHERE stream_id = ${deleted.id} AND payload_json LIKE ${`%${deleted.title}%`})
          + (SELECT COUNT(*) FROM orchestration_v2_projection_threads
            WHERE thread_id = ${deleted.id} AND payload_json LIKE ${`%${deleted.title}%`})
          AS count
      `,
    );
    assert.equal(leaked[0]?.count, 0);
    assert.deepEqual(yield* projections.getThreadProjection(live.id), liveProjection);
    assert.equal(yield* maintenance.purgeDeletedThread(deleted.id), 0);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("a deleted run-fork source stays until its last live fork is deleted", () =>
  Effect.gen(function* () {
    const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
    const now = yield* DateTime.now;
    const source = makeThread(ThreadId.make("thread:purge-source"), now);
    const fork: OrchestrationV2AppThread = {
      ...makeThread(ThreadId.make("thread:purge-fork"), now),
      forkedFrom: { type: "run", threadId: source.id, runId: RunId.make("run:purge-source") },
    };
    yield* writeThread(source, now);
    yield* writeThread(fork, now);

    yield* deleteThread(source, now);
    assert.equal(yield* maintenance.purgeDeletedThread(source.id), 0);
    assert.isAbove(yield* contentRowCount(source.id), 0);

    yield* deleteThread(fork, now);
    yield* maintenance.purgeDeletedThread(fork.id);
    assert.equal(yield* contentRowCount(source.id), 0);
    assert.equal(yield* contentRowCount(fork.id), 0);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("a purge finds pending merge-backs without scanning every context transfer", () =>
  Effect.gen(function* () {
    const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
    const sql = yield* SqlClient.SqlClient;
    const now = yield* DateTime.now;
    const deleted = makeThread(ThreadId.make("thread:purge-merge-back-plan"), now);
    yield* writeThread(deleted, now);
    yield* deleteThread(deleted, now);

    const queries: Array<readonly [string, ReadonlyArray<unknown>]> = [];
    const capture: Statement.Transformer = (statement) => {
      const [query, params] = statement.compile();
      if (query.includes("WITH RECURSIVE shown")) queries.push([query, params]);
      return Effect.succeed(statement);
    };
    yield* maintenance
      .purgeDeletedThread(deleted.id)
      .pipe(Effect.provideService(Statement.CurrentTransformer, capture));

    const [purgeable] = queries;
    assert.isDefined(purgeable);
    const plan = (yield* sql.unsafe<{ readonly detail: string }>(
      `EXPLAIN QUERY PLAN ${purgeable![0]}`,
      purgeable![1],
    )).map((row) => row.detail);
    // Walking a full index still visits every transfer ever made; only a partial index stays small.
    for (const step of plan.filter((detail) => detail.startsWith("SCAN transfer"))) {
      const index = /USING (?:COVERING )?INDEX (\S+)/.exec(step)?.[1];
      const [info] = yield* sql<{ readonly partial: number }>`
        SELECT partial FROM pragma_index_list('orchestration_v2_projection_context_transfers')
        WHERE name = ${index ?? ""}
      `;
      assert.equal(info?.partial, 1, step);
    }
  }).pipe(Effect.provide(layerTest)),
);

it.effect.each([false, true])(
  "the maintenance pass purges threads deleted before purging existed (offline=%s)",
  (offline) =>
    Effect.gen(function* () {
      const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
      const prune = () => maintenance.pruneEventStore(Effect.void, { offline });
      const now = yield* DateTime.now;
      const deleted = makeThread(ThreadId.make("thread:purge-backfill"), now);
      // Renamed to the placeholder before deletion; its first title is still on record.
      const renamed = makeThread(ThreadId.make("thread:purge-renamed"), now);
      yield* Effect.flatMap(EventSink.EventSinkV2, (sink) =>
        sink.write({
          events: [{ ...threadCreated(renamed, now), id: EventId.make("event:purge:renamed") }],
        }),
      );
      yield* deleteThread({ ...renamed, title: ProjectionMaintenance.DELETED_THREAD_TITLE }, now);
      yield* writeThread(deleted, now);
      yield* deleteThread(deleted, now);
      // A late transcript import leaves a content event as the stream head.
      const sink = yield* EventSink.EventSinkV2;
      yield* sink.write({
        events: [itemEvent(deleted.id, now, itemSpecs[1], 0, "event:purge:late-item")],
      });
      const sql = yield* SqlClient.SqlClient;
      yield* sql`
        INSERT INTO orchestration_v2_effect_outbox (
          effect_id, command_id, thread_id, effect_type, payload_json, status,
          available_at, created_at, updated_at
        ) VALUES (
          'effect:purge-backfill', 'command:purge-backfill', ${deleted.id}, 'terminal.cleanup',
          '{"type":"terminal.cleanup"}', 'pending', '2026-11-01T00:00:00.000Z',
          '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z'
        )
      `;

      // An earlier effect still reads the thread, so the pass waits for it.
      yield* prune();
      assert.isAbove(yield* contentRowCount(deleted.id), 0);
      yield* sql`UPDATE orchestration_v2_effect_outbox SET status = 'succeeded'`;

      assert.isAbove((yield* prune()).purgedRowCount, 0);
      assert.equal(yield* contentRowCount(deleted.id), 0);
      assert.deepEqual(yield* sql`SELECT effect_id FROM orchestration_v2_effect_outbox`, []);
      const stream = yield* EventStore.EventStoreV2.pipe(
        Effect.flatMap((store) => store.read({ threadId: deleted.id }).pipe(Stream.runCollect)),
      );
      assert.deepEqual(
        Array.from(stream, (stored) => stored.event.type),
        ["thread.created", "thread.deleted", "thread.deleted"],
      );
      const leaked = yield* sql<{ readonly count: number }>`
        SELECT COUNT(*) AS count FROM orchestration_events
        WHERE stream_id = ${deleted.id}
          AND (payload_json LIKE '%reasoning:0%' OR payload_json LIKE ${`%${deleted.title}%`})
      `;
      assert.equal(leaked[0]?.count, 0);
      const renamedLeaks = yield* sql<{ readonly count: number }>`
        SELECT COUNT(*) AS count FROM orchestration_events
        WHERE stream_id = ${renamed.id} AND payload_json LIKE ${`%${renamed.title}%`}
      `;
      assert.equal(renamedLeaks[0]?.count, 0);
      assert.equal((yield* prune()).purgedRowCount, 0);
    }).pipe(Effect.provide(layerTest)),
);

it.effect("an interrupted purge leaves a stream that still decodes", () =>
  Effect.gen(function* () {
    const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
    const eventStore = yield* EventStore.EventStoreV2;
    const sink = yield* EventSink.EventSinkV2;
    const now = yield* DateTime.now;
    const thread = makeThread(ThreadId.make("thread:purge-interrupted"), now);
    yield* sink.write({ events: [{ ...threadCreated(thread, now), id: EventId.make("event:i") }] });
    yield* sink.write({ events: subagentEvents(thread.id, now, 0, "anchor") });
    yield* deleteThread(thread, now);
    // A late update borrows the anchor's prompt and becomes the stream head.
    yield* sink.write({ events: subagentEvents(thread.id, now, 0, "borrower") });

    const failAfterEvents: Statement.Transformer = (statement) =>
      statement.compile()[0].includes("DELETE FROM orchestration_v2_effect_outbox")
        ? Effect.die("interrupted")
        : Effect.succeed(statement);
    const exit = yield* maintenance
      .purgeDeletedThread(thread.id)
      .pipe(Effect.provideService(Statement.CurrentTransformer, failAfterEvents), Effect.exit);
    assert.isTrue(exit._tag === "Failure");

    const stream = yield* eventStore.read({ threadId: thread.id }).pipe(Stream.runCollect);
    assert.equal(Array.from(stream).at(-1)?.event.type, "thread.deleted");
  }).pipe(Effect.provide(layerTest)),
);

it.effect(
  "[control:s3-prune-receipt-cutoffs] enforces 1-day visit and 30-day receipt cutoffs, sequence bounds, and repeat stability",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const sink = yield* EventSink.EventSinkV2;
      const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
      const t0 = yield* DateTime.now;

      // Pure planPrunePass boundary checks.
      const noCursorPlan = ProjectionMaintenance.planPrunePass(
        {
          head: 100,
          projections: 100,
          captureCursor: 0,
          prunedThrough: 0,
          mark: { sequence: 80, updatedAt: DateTime.subtractDuration(t0, "2 days") },
        },
        t0,
      );
      assert.equal(noCursorPlan.events?.throughSequence, 0);
      assert.equal(noCursorPlan.receipts.throughResultSequence, -1);
      assert.equal(noCursorPlan.legacyThroughSequence, 0);
      assert.equal(noCursorPlan.captureHeadersThroughSequence, 0);

      const laggingProjectionsPlan = ProjectionMaintenance.planPrunePass(
        {
          head: 100,
          projections: 40,
          captureCursor: 90,
          prunedThrough: 0,
          mark: { sequence: 80, updatedAt: DateTime.subtractDuration(t0, "1 day") },
        },
        t0,
      );
      assert.deepEqual(laggingProjectionsPlan.events, {
        throughSequence: 40,
        boundedBy: "projections",
      });
      assert.equal(laggingProjectionsPlan.receipts.throughResultSequence, 40);
      assert.equal(
        DateTime.toEpochMillis(t0) -
          DateTime.toEpochMillis(laggingProjectionsPlan.receipts.acceptedBefore),
        Duration.toMillis(ProjectionMaintenance.RETAINED_RECEIPT_HISTORY),
      );

      const threadId = ThreadId.make("thread:receipt-cutoffs");
      const thread = makeThread(threadId, t0);
      const visitCmd = CommandId.make("cmd:cutoff:visit");
      const otherCmd = CommandId.make("cmd:cutoff:other");
      const beyondCaptureCmd = CommandId.make("cmd:cutoff:beyond-capture");

      yield* sink.write({ events: [threadCreated(thread, t0)] });
      yield* sink.write({ events: subagentEvents(threadId, t0, 0) });
      yield* sink.commitCommand({
        commandId: visitCmd,
        threadId,
        commandType: "thread.visit",
        acceptedAt: t0,
        events: [
          {
            id: EventId.make("evt:cutoff:visit"),
            type: "thread.visited",
            threadId,
            occurredAt: t0,
            payload: { ...thread, lastVisitedAt: t0, updatedAt: t0 },
          },
        ],
        effects: [],
      });
      yield* sink.commitCommand({
        commandId: otherCmd,
        threadId,
        commandType: "delegated_task.request",
        acceptedAt: t0,
        events: subagentEvents(threadId, t0, 0, "other"),
        effects: [],
      });
      // Keep capture cursor right after otherCmd; a later command stays ahead of capture.
      yield* captureThroughHead;
      yield* sink.commitCommand({
        commandId: beyondCaptureCmd,
        threadId,
        commandType: "thread.visit",
        acceptedAt: t0,
        events: [
          {
            id: EventId.make("evt:cutoff:beyond"),
            type: "thread.visited",
            threadId,
            occurredAt: t0,
            payload: { ...thread, lastVisitedAt: t0, updatedAt: t0 },
          },
        ],
        effects: [],
      });
      yield* sink.write({ events: [itemEvent(threadId, t0, itemSpecs[0], 0)] });

      // Mark at t0.
      assert.equal((yield* maintenance.pruneEventStore()).deletedReceiptCount, 0);

      // 1 day minus 1 ms: neither visit nor other receipt is due.
      yield* TestClock.adjust(24 * 60 * 60 * 1000 - 1);
      assert.equal((yield* maintenance.pruneEventStore()).deletedReceiptCount, 0);
      assert.isTrue(Option.isSome(yield* sink.readCommandReplay(visitCmd)));

      // Exact 1 day edge: visitCmd (<= captureCursor) prunes; otherCmd & beyondCaptureCmd stay.
      yield* TestClock.adjust(1);
      const dayOne = yield* maintenance.pruneEventStore();
      assert.equal(dayOne.deletedReceiptCount, 1);
      assert.isTrue(Option.isNone(yield* sink.readCommandReplay(visitCmd)));
      assert.isTrue(Option.isSome(yield* sink.readCommandReplay(otherCmd)));
      assert.isTrue(Option.isSome(yield* sink.readCommandReplay(beyondCaptureCmd)));

      // 30 days minus 1 ms from t0: otherCmd is still retained with its events and prompt anchor.
      yield* TestClock.adjust(29 * 24 * 60 * 60 * 1000 - 1);
      assert.equal((yield* maintenance.pruneEventStore()).deletedReceiptCount, 0);
      assert.isTrue(Option.isSome(yield* sink.readCommandReplay(otherCmd)));

      // Exact 30 days edge: otherCmd expires and its events + unreferenced prompt anchor prune too.
      yield* TestClock.adjust(1);
      // Advance mark again so events become due on this pass (mark was refreshed at 30d-1ms).
      yield* TestClock.adjust("1 day");
      const dayThirty = yield* maintenance.pruneEventStore();
      assert.equal(dayThirty.deletedReceiptCount, 1);
      assert.isAbove(dayThirty.deletedEventCount, 0);
      assert.isTrue(Option.isNone(yield* sink.readCommandReplay(otherCmd)));
      // beyondCaptureCmd is STILL ahead of captureCursor, so it stays untouched.
      assert.isTrue(Option.isSome(yield* sink.readCommandReplay(beyondCaptureCmd)));
      assert.notInclude(
        yield* remainingEventIds(threadId),
        "event:turn-item-compaction:subagent:other",
      );
      assert.notInclude(
        yield* remainingEventIds(threadId),
        "event:turn-item-compaction:subagent:0",
      );
      assert.isTrue((yield* maintenance.verify).valid);

      // Repeat stability: immediate re-run deletes nothing.
      const repeat = yield* maintenance.pruneEventStore();
      assert.equal(repeat.deletedReceiptCount, 0);
      assert.equal(repeat.deletedEventCount, 0);
      assert.equal(repeat.deletedCaptureHeaderCount, 0);
      assert.deepEqual(
        yield* sql<{ readonly command_id: string }>`
          SELECT command_id FROM orchestration_command_receipts ORDER BY command_id
        `,
        [{ command_id: beyondCaptureCmd }],
      );
    }).pipe(Effect.provide(layerTest)),
);

it.effect(
  "[control:s3-prune-receipt-race-and-interrupt] preserves a reinserted receipt generation under CAS and resumes cleanly after interruption",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const sink = yield* EventSink.EventSinkV2;
        const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
        const t0 = yield* DateTime.now;
        const threadId = ThreadId.make("thread:receipt-race-cas");
        const thread = makeThread(threadId, t0);
        const racedCmd = CommandId.make("cmd:cas:raced");
        const expiredCmd = CommandId.make("cmd:cas:expired");

        yield* sink.write({ events: [threadCreated(thread, t0)] });
        yield* sink.commitCommand({
          commandId: racedCmd,
          threadId,
          commandType: "thread.visit",
          acceptedAt: t0,
          events: [
            {
              id: EventId.make("evt:cas:raced:gen1"),
              type: "thread.visited",
              threadId,
              occurredAt: t0,
              payload: { ...thread, lastVisitedAt: t0, updatedAt: t0 },
            },
          ],
          effects: [],
        });
        yield* sink.commitCommand({
          commandId: expiredCmd,
          threadId,
          commandType: "thread.visit",
          acceptedAt: t0,
          events: [
            {
              id: EventId.make("evt:cas:expired"),
              type: "thread.visited",
              threadId,
              occurredAt: t0,
              payload: { ...thread, lastVisitedAt: t0, updatedAt: t0 },
            },
          ],
          effects: [],
        });
        yield* sink.write({ events: [itemEvent(threadId, t0, itemSpecs[0], 0)] });
        yield* captureThroughHead;
        yield* maintenance.pruneEventStore();
        yield* TestClock.adjust("2 days");
        const tNow = yield* DateTime.now;

        // Pause right before receipt delete transaction begins, replace racedCmd with a fresh generation, then resume.
        const beforeDelete = yield* Deferred.make<void>();
        const releaseDelete = yield* Deferred.make<void>();
        let held = false;
        const realWithTransaction = sql.withTransaction.bind(sql);
        const holdTransaction: typeof sql.withTransaction = <A, E, R>(
          effect: Effect.Effect<A, E, R>,
        ) => {
          if (!held) {
            held = true;
            return Deferred.succeed(beforeDelete, undefined).pipe(
              Effect.andThen(Deferred.await(releaseDelete)),
              Effect.andThen(realWithTransaction(effect)),
            );
          }
          return realWithTransaction(effect);
        };
        using _txSpy = vi.spyOn(sql, "withTransaction").mockImplementation(holdTransaction);

        const passFiber = yield* maintenance.pruneEventStore().pipe(Effect.forkScoped);
        yield* Deferred.await(beforeDelete);
        yield* sql`DELETE FROM orchestration_command_receipts WHERE command_id = ${racedCmd}`;
        const gen2 = yield* sink.commitCommand({
          commandId: racedCmd,
          threadId,
          commandType: "thread.visit",
          acceptedAt: tNow,
          events: [
            {
              id: EventId.make("evt:cas:raced:gen2"),
              type: "thread.visited",
              threadId,
              occurredAt: tNow,
              payload: { ...thread, lastVisitedAt: tNow, updatedAt: tNow },
            },
          ],
          effects: [],
        });
        yield* Deferred.succeed(releaseDelete, undefined);

        const racedSummary = yield* Fiber.join(passFiber);
        // Only expiredCmd was deleted by the CAS pass; racedCmd gen2 survived intact with its event.
        assert.equal(racedSummary.deletedReceiptCount, 1);
        const retained = Option.getOrThrow(yield* sink.readCommandReplay(racedCmd));
        assert.equal(retained.receipt.resultSequence, gen2.receipt.resultSequence);
        assert.deepEqual(
          retained.storedEvents.map((e) => e.event.id),
          ["evt:cas:raced:gen2"],
        );

        // Now interrupt between receipt deletion and event deletion and verify clean resume.
        const secondCmd = CommandId.make("cmd:cas:interrupt");
        yield* sink.commitCommand({
          commandId: secondCmd,
          threadId,
          commandType: "thread.visit",
          acceptedAt: tNow,
          events: [
            {
              id: EventId.make("evt:cas:interrupt"),
              type: "thread.visited",
              threadId,
              occurredAt: tNow,
              payload: { ...thread, lastVisitedAt: tNow, updatedAt: tNow },
            },
          ],
          effects: [],
        });
        yield* sink.write({ events: [itemEvent(threadId, tNow, itemSpecs[0], 1)] });
        yield* captureThroughHead;
        // Advance past the previous mark so this pass sets a fresh mark covering evt:cas:interrupt.
        yield* TestClock.adjust("1 day");
        yield* maintenance.pruneEventStore();
        const markBeforeInterrupt = yield* sql<{ readonly last_sequence: number }>`
          SELECT last_sequence FROM orchestration_v2_projection_metadata
          WHERE projection_name = ${OrchestrationEventStore.EVENT_LOG_PRUNE_MARK}
        `;
        yield* TestClock.adjust("2 days");

        const failEventDelete: Statement.Transformer = (statement) =>
          statement.compile()[0].includes("DELETE FROM orchestration_events")
            ? Effect.die("crash between receipt and event prune")
            : Effect.succeed(statement);
        const crashed = yield* maintenance
          .pruneEventStore()
          .pipe(Effect.provideService(Statement.CurrentTransformer, failEventDelete), Effect.exit);
        assert.equal(crashed._tag, "Failure");
        // Prune mark did not advance during the interrupted pass.
        const markAfterInterrupt = yield* sql<{ readonly last_sequence: number }>`
          SELECT last_sequence FROM orchestration_v2_projection_metadata
          WHERE projection_name = ${OrchestrationEventStore.EVENT_LOG_PRUNE_MARK}
        `;
        assert.deepEqual(markAfterInterrupt, markBeforeInterrupt);

        // Rerun completes the interrupted event cleanup and passes verify().
        const resumed = yield* maintenance.pruneEventStore();
        assert.isAbove(resumed.deletedEventCount, 0);
        assert.notInclude(yield* remainingEventIds(threadId), "evt:cas:interrupt");
        assert.isTrue((yield* maintenance.verify).valid);
      }),
    ).pipe(Effect.provide(layerTest)),
);

it.effect(
  "[control:s3-prune-anchors-and-resume] preserves all live anchors, verify(), prompt reads, and resume across the pruned boundary",
  () =>
    Effect.gen(function* () {
      const sink = yield* EventSink.EventSinkV2;
      const eventStore = yield* EventStore.EventStoreV2;
      const events = yield* OrchestrationEventStore.OrchestrationEventStore;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
      const t0 = yield* DateTime.now;
      const threadId = ThreadId.make("thread:anchors-resume");
      const thread = makeThread(threadId, t0);
      const createCmd = CommandId.make("cmd:anchors:create");
      const neighborCmd = CommandId.make("cmd:anchors:neighbor");

      yield* sink.commitCommand({
        commandId: createCmd,
        threadId,
        commandType: "thread.create",
        acceptedAt: t0,
        events: [threadCreated(thread, t0)],
        effects: [],
      });
      yield* sink.commitCommand({
        commandId: neighborCmd,
        threadId,
        commandType: "thread.metadata.update",
        acceptedAt: t0,
        events: [
          {
            id: EventId.make("evt:anchors:deletable-neighbor"),
            type: "thread.metadata-updated",
            threadId,
            occurredAt: t0,
            payload: { ...thread, title: "Old title" },
          },
        ],
        effects: [],
      });
      yield* sink.write({ events: subagentEvents(threadId, t0, 0) });
      yield* insertRunningRunUpdate(threadId);
      yield* sink.write({ events: [itemEvent(threadId, t0, itemSpecs[0], 0)] });
      yield* captureThroughHead;
      yield* maintenance.pruneEventStore();

      // Write a borrowing subagent update and a fresh head after the mark.
      yield* sink.write({ events: subagentEvents(threadId, t0, 0, "after-mark") });
      yield* sink.write({ events: [itemEvent(threadId, t0, itemSpecs[0], 1)] });
      yield* captureThroughHead;

      yield* TestClock.adjust("31 days");
      const summary = yield* maintenance.pruneEventStore();
      assert.equal(summary.deletedReceiptCount, 2);
      assert.isAbove(summary.deletedEventCount, 0);

      const kept = yield* remainingEventIds(threadId);
      assert.include(kept, "event:turn-item-compaction:thread");
      assert.include(kept, "event:prune:run-running");
      assert.include(kept, "event:turn-item-compaction:subagent:0");
      assert.include(kept, "event:turn-item-compaction:command:1");
      assert.notInclude(kept, "evt:anchors:deletable-neighbor");

      // verify() passes after actual receipt + event deletion.
      const verification = yield* maintenance.verify;
      assert.isTrue(verification.valid);

      // Prompt reads, thread/application resume, and shell reads all work across prunedThrough.
      const prunedThrough = yield* events.prunedThroughSequence;
      assert.isAbove(prunedThrough, 0);
      const head = yield* eventStore.latestSequence();
      const stats = yield* events.getAgentReplayStats({
        threadId,
        afterSequence: prunedThrough,
        throughSequence: head,
        maxEvents: 100,
      });
      assert.isAbove(stats.eventCount, 0);
      const appReplay = yield* events
        .readApplicationEvents({ afterSequence: prunedThrough, throughSequence: head })
        .pipe(Stream.runCollect);
      assert.isAbove(Array.from(appReplay).length, 0);
      const prompts = yield* eventStore
        .read({ threadId, eventType: "subagent.updated", afterSequence: prunedThrough })
        .pipe(Stream.runCollect);
      assert.deepEqual(
        Array.from(prompts, (s) =>
          s.event.type === "subagent.updated" ? s.event.payload.prompt : null,
        ),
        ["Review prompt A. ".repeat(40)],
      );
      assert.isNotNull(yield* projections.getThreadShell(threadId));
    }).pipe(Effect.provide(layerTest)),
);

it.effect(
  "[control:s3-prune-capture-headers] prunes capture headers through cursor inclusive, preserves zero/missing cursor, next header, and pending captures",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
        const insertHeader = (sequence: number) => sql`
          INSERT INTO shared_context_capture_headers (sequence, account_id, header_json)
          VALUES (${sequence}, 'acct:test', '{"version":1}')
        `;
        const remainingHeaders = () =>
          sql<{ readonly sequence: number }>`
            SELECT sequence FROM shared_context_capture_headers ORDER BY sequence ASC
          `.pipe(Effect.map((rows) => rows.map((row) => row.sequence)));

        yield* sql`
          INSERT INTO shared_context_partitions (account_id, state_json)
          VALUES ('acct:test', '{}')
        `;
        yield* insertHeader(9);
        yield* insertHeader(10);
        yield* insertHeader(11);

        // Missing cursor deletes zero headers.
        yield* sql`DELETE FROM shared_context_capture_cursor`;
        assert.equal((yield* maintenance.pruneEventStore()).deletedCaptureHeaderCount, 0);
        assert.deepEqual(yield* remainingHeaders(), [9, 10, 11]);

        // Zero cursor deletes zero headers.
        yield* sql`
          INSERT INTO shared_context_capture_cursor (singleton, sequence)
          VALUES (1, 0)
        `;
        assert.equal((yield* maintenance.pruneEventStore()).deletedCaptureHeaderCount, 0);
        assert.deepEqual(yield* remainingHeaders(), [9, 10, 11]);

        // Seed an interrupted pending capture row to confirm header pruning never touches pending recovery.
        yield* sql`
          INSERT INTO shared_context_pending_captures (
            account_id, thread_id, logical_key, run_id, first_sequence, last_sequence,
            driver, source_class, header_json, event_json, boundary
          ) VALUES (
            'acct:test', 'thread:pending', 'turn-item:1', NULL, 9, 10,
            'codex', 'assistant_message', '{"version":1}', '{"text":"pending"}', 'interrupted'
          )
        `;

        // Set cursor = 10, pause before header delete while cursor advances to 11, then resume.
        yield* sql`UPDATE shared_context_capture_cursor SET sequence = 10 WHERE singleton = 1`;
        const beforeHeaderDelete = yield* Deferred.make<void>();
        const releaseHeaderDelete = yield* Deferred.make<void>();
        let held = false;
        const holdHeaderDelete: Statement.Transformer = (statement) => {
          const [query] = statement.compile();
          if (!held && query.includes("DELETE FROM shared_context_capture_headers")) {
            held = true;
            return Deferred.succeed(beforeHeaderDelete, undefined).pipe(
              Effect.andThen(Deferred.await(releaseHeaderDelete)),
              Effect.as(statement),
            );
          }
          return Effect.succeed(statement);
        };

        const pass = yield* maintenance
          .pruneEventStore()
          .pipe(
            Effect.provideService(Statement.CurrentTransformer, holdHeaderDelete),
            Effect.forkScoped,
          );
        yield* Deferred.await(beforeHeaderDelete);
        yield* sql`UPDATE shared_context_capture_cursor SET sequence = 11 WHERE singleton = 1`;
        yield* Deferred.succeed(releaseHeaderDelete, undefined);

        const summary = yield* Fiber.join(pass);
        assert.equal(summary.deletedCaptureHeaderCount, 2);
        // Header 11 (next header at pass start) and the interrupted pending capture both survived.
        assert.deepEqual(yield* remainingHeaders(), [11]);
        const pending = yield* sql<{ readonly logical_key: string; readonly boundary: string }>`
          SELECT logical_key, boundary FROM shared_context_pending_captures
        `;
        assert.deepEqual(pending, [{ logical_key: "turn-item:1", boundary: "interrupted" }]);

        // Next pass sees cursor = 11 and deletes header 11.
        assert.equal((yield* maintenance.pruneEventStore()).deletedCaptureHeaderCount, 1);
        assert.deepEqual(yield* remainingHeaders(), []);
      }),
    ).pipe(Effect.provide(layerTest)),
);

it.effect(
  "[control:s3-prune-legacy-partial-index] uses partial indexes for legacy and v2 receipt discovery and deletes imported legacy rows",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
      const nowIso = DateTime.formatIso(yield* DateTime.now);

      const legacyPlan = yield* sql<{ readonly detail: string }>`
        EXPLAIN QUERY PLAN
        SELECT receipt.rowid AS row_id, receipt.command_id
        FROM orchestration_command_receipts AS receipt
          INDEXED BY idx_orch_command_receipts_legacy_thread
        WHERE receipt.command_type = 'legacy'
          AND receipt.aggregate_kind = 'thread'
          AND receipt.rowid > 0
          AND receipt.rowid <= 100
        ORDER BY receipt.rowid ASC
        LIMIT 50
      `;
      const legacyText = legacyPlan.map((row) => row.detail).join("\n");
      assert.include(legacyText, "idx_orch_command_receipts_legacy_thread");
      assert.notInclude(legacyText, "SCAN");
      assert.notInclude(legacyText, "TEMP B-TREE");

      const visitPlan = yield* sql<{ readonly detail: string }>`
        EXPLAIN QUERY PLAN
        SELECT receipt.rowid AS row_id, receipt.command_id, receipt.accepted_at, receipt.result_sequence
        FROM orchestration_command_receipts AS receipt
          INDEXED BY idx_orch_command_receipts_v2_visits
        WHERE receipt.command_type = 'thread.visit'
          AND receipt.accepted_at <= ${nowIso}
          AND (receipt.accepted_at, receipt.rowid) > ('', 0)
          AND receipt.rowid <= 100
        ORDER BY receipt.accepted_at ASC, receipt.rowid ASC
        LIMIT 50
      `;
      const visitText = visitPlan.map((row) => row.detail).join("\n");
      assert.include(visitText, "idx_orch_command_receipts_v2_visits");
      assert.notInclude(visitText, "TEMP B-TREE");

      const otherPlan = yield* sql<{ readonly detail: string }>`
        EXPLAIN QUERY PLAN
        SELECT receipt.rowid AS row_id, receipt.command_id, receipt.accepted_at, receipt.result_sequence
        FROM orchestration_command_receipts AS receipt
          INDEXED BY idx_orch_command_receipts_v2_other
        WHERE receipt.command_type NOT IN ('legacy', 'thread.visit')
          AND receipt.accepted_at <= ${nowIso}
          AND (receipt.accepted_at, receipt.rowid) > ('', 0)
          AND receipt.rowid <= 100
        ORDER BY receipt.accepted_at ASC, receipt.rowid ASC
        LIMIT 50
      `;
      const otherText = otherPlan.map((row) => row.detail).join("\n");
      assert.include(otherText, "idx_orch_command_receipts_v2_other");
      assert.notInclude(otherText, "TEMP B-TREE");

      // Positive control: imported legacy receipt deletes cleanly while unimported legacy and fresh v2 stay.
      yield* seedImportedLegacyThread("thread:legacy-imported");
      yield* sql`
        INSERT INTO orchestration_command_receipts (
          command_id, aggregate_kind, aggregate_id, accepted_at, first_event_sequence,
          result_sequence, status, command_type
        ) VALUES
          ('cmd:legacy:imported', 'thread', 'thread:legacy-imported', ${nowIso}, NULL, 0, 'accepted', 'legacy'),
          ('cmd:legacy:pending', 'thread', 'thread:legacy-pending', ${nowIso}, NULL, 0, 'accepted', 'legacy'),
          ('cmd:v2:fresh', 'thread', 'thread:v2', ${nowIso}, NULL, 0, 'accepted', 'thread.visit')
      `;
      const summary = yield* maintenance.pruneEventStore();
      assert.equal(summary.deletedReceiptCount, 1);
      assert.deepEqual(
        yield* sql<{ readonly command_id: string }>`
          SELECT command_id FROM orchestration_command_receipts ORDER BY command_id
        `,
        [{ command_id: "cmd:legacy:pending" }, { command_id: "cmd:v2:fresh" }],
      );
    }).pipe(Effect.provide(layerTest)),
);

const { layerAll: compactionReplayLayer } = makePersistenceLayers();

it.layer(compactionReplayLayer)("ProjectionMaintenanceV2 and ProjectionReplay", (it) => {
  it.effect("prunes covered history, imported v1 events, and legacy receipts", () =>
    Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
      const sql = yield* SqlClient.SqlClient;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      const nowIso = DateTime.formatIso(now);
      const threadId = ThreadId.make("thread:maintenance-compact");
      const thread = makeFixtureThread(threadId, now);
      const messageId = MessageId.make("message:maintenance-compact");
      const nodeId = NodeId.make("node:maintenance-compact");

      const threadStateEvent = (
        suffix: string,
        type: "thread.visited" | "thread.metadata-updated" | "thread.tags-updated",
      ): OrchestrationV2DomainEvent => ({
        id: EventId.make(`event:maintenance-compact:${suffix}`),
        type,
        threadId,
        providerInstanceId: TEST_PROVIDER_INSTANCE_ID,
        occurredAt: now,
        payload: { ...thread, lastVisitedAt: now },
      });
      const userMessageEvent = (suffix: string, text: string) =>
        messageUpdatedEvent(
          `event:maintenance-compact:${suffix}`,
          makeMessage(threadId, messageId, now, { role: "user", text }),
        );
      const nodeStateEvent = (suffix: string, status: "running" | "completed") =>
        nodeUpdatedEvent(
          `event:maintenance-compact:${suffix}`,
          makeNode(threadId, nodeId, now, { status }),
        );
      const itemStateEvent = (suffix: string, text: string) =>
        turnItemUpdatedEvent(`event:maintenance-compact:${suffix}`, {
          id: TurnItemId.make("turn-item:maintenance-compact"),
          threadId,
          runId: null,
          nodeId: null,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 1,
          status: "completed",
          title: null,
          startedAt: now,
          completedAt: now,
          updatedAt: now,
          type: "assistant_message",
          messageId,
          text,
          streaming: false,
        });

      yield* eventSink.write({
        events: [
          threadCreatedEvent("event:maintenance-compact:create", thread),
          threadStateEvent("meta", "thread.metadata-updated"),
          threadStateEvent("visit-1", "thread.visited"),
          userMessageEvent("message-1", "streaming"),
          nodeStateEvent("node-1", "running"),
          itemStateEvent("item-1", "streaming"),
          itemStateEvent("item-middle", "still streaming"),
          ...Array.from({ length: 501 }, (_, index) =>
            threadStateEvent(`history-${index}`, "thread.visited"),
          ),
          threadStateEvent("tags-1", "thread.tags-updated"),
          threadStateEvent("visit-2", "thread.visited"),
          userMessageEvent("message-2", "final"),
          nodeStateEvent("node-2", "completed"),
          itemStateEvent("item-2", "final"),
          // Older clients skip tag events, so these must not remove the rename above.
          threadStateEvent("tags-2", "thread.tags-updated"),
        ],
      });
      const beforeCompaction = yield* projections.getThreadProjection(threadId);

      const importedV1ThreadId = "thread:maintenance-compact-v1-imported";
      const pendingV1ThreadId = "thread:maintenance-compact-v1-pending";
      const eventStore = yield* EventStore.EventStoreV2;
      const insertV1Event = (streamId: string, version: number) =>
        sql<{ readonly sequence: number }>`
        INSERT INTO orchestration_events (
          event_id, aggregate_kind, stream_id, stream_version, event_type,
          occurred_at, actor_kind, payload_json, metadata_json, application_event_version
        )
        VALUES (
          ${`event:v1:${streamId}:${version}`}, 'thread', ${streamId}, ${version},
          'thread.message-appended', ${nowIso}, 'user', '{}', '{}', 1
        )
        RETURNING sequence
      `.pipe(
          Effect.tap((rows) =>
            Effect.sync(() => {
              const sequence = rows[0]?.sequence ?? 0;
              if (sequence > eventStore.recent.head) eventStore.recent.head = sequence;
            }),
          ),
        );
      yield* insertV1Event(importedV1ThreadId, 1);
      yield* insertV1Event(importedV1ThreadId, 2);
      yield* insertV1Event(pendingV1ThreadId, 1);
      yield* sql`
        INSERT INTO orchestration_v2_legacy_imports (
          thread_id, source_updated_at, shell_imported_at, transcript_imported_at,
          imported_message_count, last_error
        )
        VALUES
          (${importedV1ThreadId}, ${nowIso}, ${nowIso}, ${nowIso}, 2, NULL),
          (${pendingV1ThreadId}, ${nowIso}, ${nowIso}, NULL, 0, NULL)
        ON CONFLICT(thread_id) DO NOTHING
      `;
      yield* sql`
        INSERT INTO orchestration_command_receipts (
          command_id, aggregate_kind, aggregate_id, accepted_at, result_sequence, status, command_type
        )
        VALUES
          ('command:maintenance-compact:legacy', 'thread', ${importedV1ThreadId}, ${nowIso}, 1, 'accepted', 'legacy'),
          ('command:maintenance-compact:pending', 'thread', ${pendingV1ThreadId}, ${nowIso}, 1, 'accepted', 'legacy')
        ON CONFLICT(command_id) DO NOTHING
      `;

      yield* captureThroughHead;
      const marked = yield* maintenance.pruneEventStore();
      yield* TestClock.adjust("1 day");
      const summary = yield* maintenance.pruneEventStore();
      assert.isAtLeast(summary.deletedEventCount, 504);
      assert.equal(marked.deletedReceiptCount + summary.deletedReceiptCount, 1);

      const remaining = yield* sql<{ readonly event_id: string }>`
        SELECT event_id FROM orchestration_events
        WHERE aggregate_kind = 'thread' AND stream_id = ${threadId}
        ORDER BY sequence ASC
      `;
      assert.deepEqual(
        remaining.map((row) => row.event_id),
        ["event:maintenance-compact:create", "event:maintenance-compact:tags-2"],
      );

      const remainingV1 = yield* sql<{ readonly stream_id: string }>`
        SELECT stream_id FROM orchestration_events
        WHERE application_event_version = 1
          AND stream_id IN (${importedV1ThreadId}, ${pendingV1ThreadId})
      `;
      assert.deepEqual(
        remainingV1.map((row) => row.stream_id),
        [pendingV1ThreadId],
      );

      const remainingReceipts = yield* sql<{ readonly command_id: string }>`
        SELECT command_id FROM orchestration_command_receipts
        WHERE command_id IN ('command:maintenance-compact:legacy', 'command:maintenance-compact:pending')
      `;
      assert.deepEqual(
        remainingReceipts.map((row) => row.command_id),
        ["command:maintenance-compact:pending"],
      );

      yield* sql`
        INSERT INTO orchestration_command_receipts (
          command_id, aggregate_kind, aggregate_id, accepted_at, result_sequence, status, command_type
        )
        VALUES ('command:maintenance-compact:ordinary', 'thread', ${threadId}, ${nowIso}, 1, 'accepted', 'thread.turn.start')
      `;
      yield* sql`
        UPDATE orchestration_v2_legacy_imports SET transcript_imported_at = ${nowIso}
        WHERE thread_id = ${pendingV1ThreadId}
      `;
      const afterImport = yield* maintenance.pruneEventStore();
      assert.equal(afterImport.deletedReceiptCount, 1);
      assert.deepEqual(yield* projections.getThreadProjection(threadId), beforeCompaction);
    }),
  );

  it.effect("verifies and rebuilds projections with cross-thread subagent relations", () =>
    Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const replay = yield* ProjectionReplay.ProjectionReplay;
      const sql = yield* SqlClient.SqlClient;
      const now = yield* DateTime.now;
      const parentThreadId = ThreadId.make("thread:maintenance-cross-thread:parent");
      const childThreadId = ThreadId.make("thread:maintenance-cross-thread:child");
      const childProviderThreadId = ProviderThreadId.make(
        "provider-thread:maintenance-cross-thread:child",
      );
      const subagentId = NodeId.make("subagent:maintenance-cross-thread");
      const spawnTransferId = ContextTransferId.make("transfer:maintenance-cross-thread:spawn");
      const resultTransferId = ContextTransferId.make("transfer:maintenance-cross-thread:result");

      yield* eventSink.write({
        events: [
          threadCreatedEvent(
            "event:maintenance-cross:parent",
            makeFixtureThread(parentThreadId, now),
          ),
          threadCreatedEvent(
            "event:maintenance-cross:child",
            makeFixtureThread(childThreadId, now, {
              createdBy: "agent",
              creationSource: "provider",
              lineage: {
                parentThreadId,
                relationshipToParent: "subagent",
                rootThreadId: parentThreadId,
              },
            }),
          ),
          {
            id: EventId.make("event:maintenance-cross:subagent"),
            type: "subagent.updated",
            threadId: parentThreadId,
            nodeId: subagentId,
            providerInstanceId: TEST_PROVIDER_INSTANCE_ID,
            occurredAt: now,
            payload: {
              id: subagentId,
              threadId: parentThreadId,
              runId: null,
              parentNodeId: NodeId.make("node:maintenance-cross:parent"),
              origin: "app_owned",
              createdBy: "agent",
              driver: TEST_PROVIDER_DRIVER,
              providerInstanceId: TEST_PROVIDER_INSTANCE_ID,
              providerThreadId: childProviderThreadId,
              childThreadId,
              nativeTaskRef: null,
              prompt: "Inspect the child flow",
              title: "Cross-thread child",
              model: TEST_MODEL_SELECTION.model,
              status: "completed",
              result: "done",
              startedAt: now,
              completedAt: now,
              updatedAt: now,
            },
          },
          {
            id: EventId.make("event:maintenance-cross:spawn-transfer"),
            type: "context-transfer.created",
            threadId: childThreadId,
            providerInstanceId: TEST_PROVIDER_INSTANCE_ID,
            occurredAt: now,
            payload: {
              id: spawnTransferId,
              type: "subagent_spawn",
              sourceThreadId: parentThreadId,
              targetThreadId: childThreadId,
              sourcePoint: { threadId: parentThreadId },
              basePoint: null,
              sourceProviderInstanceId: TEST_PROVIDER_INSTANCE_ID,
              targetProviderInstanceId: TEST_PROVIDER_INSTANCE_ID,
              targetRunId: null,
              status: "consumed",
              resolution: null,
              createdBy: "agent",
              error: null,
              createdAt: now,
              updatedAt: now,
              consumedAt: now,
            },
          },
          providerThreadUpdatedEvent(
            "event:maintenance-cross:provider-thread",
            makeProviderThread(childThreadId, childProviderThreadId, now),
            now,
            parentThreadId,
          ),
          {
            id: EventId.make("event:maintenance-cross:result-transfer"),
            type: "context-transfer.created",
            threadId: parentThreadId,
            providerInstanceId: TEST_PROVIDER_INSTANCE_ID,
            occurredAt: now,
            payload: {
              id: resultTransferId,
              type: "subagent_result",
              sourceThreadId: childThreadId,
              targetThreadId: parentThreadId,
              sourcePoint: { threadId: childThreadId },
              basePoint: null,
              sourceProviderInstanceId: TEST_PROVIDER_INSTANCE_ID,
              targetProviderInstanceId: TEST_PROVIDER_INSTANCE_ID,
              targetRunId: null,
              status: "consumed",
              resolution: null,
              createdBy: "system",
              error: null,
              createdAt: now,
              updatedAt: now,
              consumedAt: now,
            },
          },
        ],
      });

      const assertCrossThreadProjection = Effect.gen(function* () {
        const parent = yield* projectionStore.getThreadProjection(parentThreadId);
        const child = yield* projectionStore.getThreadProjection(childThreadId);
        const expectedTransferIds = [spawnTransferId, resultTransferId].toSorted();
        assert.deepEqual(
          parent.contextTransfers.map((transfer) => transfer.id).toSorted(),
          expectedTransferIds,
        );
        assert.deepEqual(
          child.contextTransfers.map((transfer) => transfer.id).toSorted(),
          expectedTransferIds,
        );
        assert.deepEqual(
          parent.providerThreads.map((providerThread) => providerThread.id),
          [childProviderThreadId],
        );
        assert.equal(child.thread.activeProviderThreadId, childProviderThreadId);
      });

      yield* assertCrossThreadProjection;
      assert.isTrue((yield* replay.verify).valid);
      yield* sql`
        UPDATE orchestration_v2_projection_provider_threads SET payload_json = '{}'
        WHERE provider_thread_id = ${childProviderThreadId}
      `;
      assert.deepEqual(
        new Set((yield* replay.verify).unreadableThreadIds),
        new Set([parentThreadId, childThreadId]),
      );
      assert.isTrue((yield* replay.rebuild).valid);
      yield* assertCrossThreadProjection;
    }),
  );

  it.effect(
    "allocates collision-free item positions beyond 100 items and rebuilds equivalently",
    () =>
      Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
        const replay = yield* ProjectionReplay.ProjectionReplay;
        const sql = yield* SqlClient.SqlClient;
        const now = yield* DateTime.now;
        const threadId = ThreadId.make("thread:maintenance-many-items");
        const runId = RunId.make("run:maintenance-many-items");
        const providerThreadId = ProviderThreadId.make("provider-thread:maintenance-many-items");

        const items = Array.from({ length: 151 }, (_, index) =>
          makeDynamicToolItem(threadId, TurnItemId.make(`turn-item:many:${index}`), now, {
            runId,
            ordinal: index % 3,
            toolName: `tool-${index}`,
            input: { index },
            output: { completed: true },
          }),
        );

        yield* eventSink.write({
          events: [
            threadCreatedEvent("event:maintenance-many:thread", makeFixtureThread(threadId, now)),
            providerThreadUpdatedEvent(
              "event:maintenance-many:provider-thread",
              makeProviderThread(threadId, providerThreadId, now, { status: "active" }),
            ),
            runEvent("event:maintenance-many:run", "run.created", makeRun(threadId, runId, now)),
            ...items.map((item, index) =>
              turnItemUpdatedEvent(`event:maintenance-many:item:${index}`, item),
            ),
          ],
        });

        const beforeUpdate = yield* projectionStore.getThreadProjection(threadId);
        assert.equal(beforeUpdate.thread.activeProviderThreadId, providerThreadId);
        const ordinals = beforeUpdate.turnItems.map((item) => item.ordinal);
        assert.lengthOf(ordinals, 151);
        assert.equal(new Set(ordinals).size, 151);
        assert.isTrue(ordinals.every((ordinal) => ordinal > 1_000_000));
        assert.isTrue(
          ordinals.every((ordinal, index) => index === 0 || ordinal > ordinals[index - 1]!),
        );

        yield* eventSink.write({
          events: [
            turnItemUpdatedEvent("event:maintenance-many:update", {
              ...items[0]!,
              ordinal: 99_999_999,
              title: "Updated",
            }),
          ],
        });
        const afterUpdate = yield* projectionStore.getThreadProjection(threadId);
        assert.equal(afterUpdate.turnItems[0]?.ordinal, ordinals[0]);
        assert.equal((yield* projectionStore.getThreadShell(threadId))?.itemCount, 151);
        assert.isTrue((yield* replay.verify).valid);

        yield* sql`
          UPDATE orchestration_v2_projection_turn_items SET payload_json = '{}'
          WHERE turn_item_id = ${items[75]!.id}
        `;
        const broken = yield* replay.verify;
        assert.isFalse(broken.valid);
        assert.deepEqual(broken.unreadableThreadIds, [threadId]);

        const rebuilt = yield* replay.rebuild;
        assert.isTrue(rebuilt.valid);
        assert.lengthOf((yield* projectionStore.getThreadProjection(threadId)).turnItems, 151);
        assert.equal((yield* projectionStore.getThreadShell(threadId))?.itemCount, 151);
      }),
  );
});

it.effect.each(["events", "receipts"] as const)(
  "allows writes while compaction waits for the reader to discover obsolete %s",
  (kind) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "compaction-reader-" });
      const database = SqlitePersistence.layerFromPath(path.join(directory, "statev2.sqlite"));
      const maintenanceLayer = ProjectionMaintenance.layer.pipe(
        Layer.provide(
          Layer.merge(
            EventStore.layer,
            ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest)),
          ),
        ),
        Layer.provideMerge(database),
      );

      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
        const now = DateTime.formatIso(yield* DateTime.now);
        yield* sql`
          INSERT INTO orchestration_v2_legacy_imports (
            thread_id, source_updated_at, shell_imported_at, transcript_imported_at,
            imported_message_count, last_error
          ) VALUES ('imported', ${now}, ${now}, ${now}, 1, NULL)
        `;
        for (const streamId of ["imported", "pending"]) {
          if (kind === "events") {
            yield* sql`
              INSERT INTO orchestration_events (
                event_id, aggregate_kind, stream_id, stream_version, event_type,
                occurred_at, actor_kind, payload_json, metadata_json, application_event_version
              ) VALUES (
                ${streamId}, 'thread', ${streamId}, 1, 'thread.message-appended',
                ${now}, 'user', '{}', '{}', 1
              )
            `;
          } else {
            yield* sql`
              INSERT INTO orchestration_command_receipts (
                command_id, aggregate_kind, aggregate_id, accepted_at, result_sequence,
                status, command_type
              ) VALUES (${streamId}, 'thread', ${streamId}, ${now}, 1, 'accepted', 'legacy')
            `;
          }
        }
        if (kind === "events") {
          yield* captureThroughHead;
        }
        yield* sql`CREATE TABLE concurrent_writes (value TEXT)`;

        const readerHeld = yield* Deferred.make<void>();
        const releaseReader = yield* Deferred.make<void>();
        const discoveryStarted = yield* Deferred.make<Tracer.Span>();
        const observeDiscovery: Statement.Transformer = (statement, _sql, _fiber, span) => {
          const [query] = statement.compile();
          const pageQuery =
            kind === "events" ? /^\s*SELECT\s+event\.sequence/ : /^\s*SELECT\s+receipt\.rowid/;
          return pageQuery.test(query)
            ? Deferred.succeed(discoveryStarted, span).pipe(
                Effect.andThen(Deferred.await(readerHeld)),
                Effect.as(statement),
              )
            : Effect.succeed(statement);
        };

        const compacted = yield* Deferred.make<void>();
        const compaction = yield* maintenance.pruneEventStore().pipe(
          Effect.provideService(Statement.CurrentTransformer, observeDiscovery),
          Effect.provideService(Statement.SpanPropagationEnabled, true),
          Effect.tap(() => Deferred.succeed(compacted, undefined)),
          Effect.forkChild,
        );
        const discoverySpan = yield* Deferred.await(discoveryStarted);

        const reader = yield* sql
          .withTransaction(
            Deferred.succeed(readerHeld, undefined).pipe(
              Effect.andThen(Deferred.await(releaseReader)),
            ),
          )
          .pipe(NodeSqliteClient.readOnly, Effect.forkChild);
        yield* Deferred.await(readerHeld);

        yield* sql`INSERT INTO concurrent_writes VALUES ('committed')`;
        assert.isFalse(yield* Deferred.isDone(compacted));
        assert.deepEqual(yield* sql`SELECT value FROM concurrent_writes`, [{ value: "committed" }]);

        if (kind === "events") {
          yield* sql`
            INSERT INTO orchestration_events (
              event_id, aggregate_kind, stream_id, stream_version, event_type,
              occurred_at, actor_kind, payload_json, metadata_json, application_event_version
            ) VALUES (
              'after-bound', 'thread', 'imported', 2, 'thread.message-appended',
              ${now}, 'user', '{}', '{}', 1
            )
          `;
        } else {
          yield* sql`
            INSERT INTO orchestration_command_receipts (
              command_id, aggregate_kind, aggregate_id, accepted_at, result_sequence,
              status, command_type
            ) VALUES ('after-bound', 'thread', 'imported', ${now}, 1, 'accepted', 'legacy')
          `;
        }

        yield* Deferred.succeed(releaseReader, undefined);
        yield* Fiber.join(reader);
        const result = yield* Fiber.join(compaction);
        assert.equal(discoverySpan.attributes.get("db.connection"), "reader");
        assert.equal(result.deletedEventCount, kind === "events" ? 1 : 0);
        assert.equal(result.deletedReceiptCount, kind === "receipts" ? 1 : 0);
        const retained =
          kind === "events"
            ? yield* sql`SELECT event_id AS id FROM orchestration_events ORDER BY sequence`
            : yield* sql`SELECT command_id AS id FROM orchestration_command_receipts ORDER BY rowid`;
        assert.deepEqual(retained, [{ id: "pending" }, { id: "after-bound" }]);
      }).pipe(Effect.provide(maintenanceLayer));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

const blankPayload = {
  "recent item event": `UPDATE orchestration_events SET payload_json = '' WHERE event_id = 'event:turn-item-compaction:command:2'`,
  "old run event": `UPDATE orchestration_events SET payload_json = '' WHERE event_id = 'event:prune:run-running'`,
  "event of a thread left to purge": `UPDATE orchestration_events SET payload_json = '' WHERE event_id = 'event:purge:thread:interrupted'`,
  "purged deleted thread": `UPDATE orchestration_v2_projection_threads SET payload_json = '' WHERE thread_id = 'thread:purged'`,
};

it.effect.each(
  Object.entries(blankPayload).flatMap(([damaged, damage]) =>
    [false, true].map((offline) => ({ damaged, damage, offline })),
  ),
)("history cleanup survives a blank $damaged (offline=$offline)", ({ damage, offline }) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
    const prune = () => maintenance.pruneEventStore(Effect.void, { offline });
    const now = yield* DateTime.now;
    const threadId = ThreadId.make("thread:prune");
    const purged = makeThread(ThreadId.make("thread:purged"), now);
    const interrupted = makeThread(ThreadId.make("thread:interrupted"), now);
    yield* ingest([threadCreated(makeThread(threadId, now), now)]);
    yield* ingest([itemEvent(threadId, now, itemSpecs[0], 0)]);
    yield* insertRunningRunUpdate(threadId);
    yield* ingest([itemEvent(threadId, now, itemSpecs[0], 1)]);
    yield* writeThread(purged, now);
    yield* deleteThread(purged, now);
    yield* maintenance.purgeDeletedThread(purged.id);
    yield* prune();
    yield* ingest([itemEvent(threadId, now, itemSpecs[0], 2)]);
    // Deleted, but its own purge never ran, so the pass has to remove its content.
    yield* writeThread(interrupted, now);
    yield* deleteThread(interrupted, now);

    yield* captureThroughHead;
    yield* sql.unsafe(damage);
    yield* TestClock.adjust("1 day");
    assert.isAbove((yield* prune()).deletedEventCount, 0);
    assert.equal(yield* contentRowCount(interrupted.id), 0);
    assert.equal((yield* prune()).purgedRowCount, 0);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("a live fork keeps its history when the deleted fork between them is damaged", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
    const now = yield* DateTime.now;
    const forkOf = (id: string, source: ThreadId): OrchestrationV2AppThread => ({
      ...makeThread(ThreadId.make(id), now),
      forkedFrom: { type: "run", threadId: source, runId: RunId.make(`run:${source}`) },
    });
    const source = makeThread(ThreadId.make("thread:source"), now);
    const middle = forkOf("thread:middle", source.id);
    yield* writeThread(source, now);
    yield* writeThread(middle, now);
    yield* writeThread(forkOf("thread:leaf", middle.id), now);
    yield* sql`
      INSERT INTO orchestration_v2_projection_context_transfers (
        context_transfer_id, source_thread_id, target_thread_id, type, status, updated_at,
        payload_json
      ) VALUES (
        'transfer:middle', ${source.id}, ${middle.id}, 'fork', 'consumed',
        ${DateTime.formatIso(now)}, '{}'
      )
    `;
    yield* deleteThread(source, now);
    yield* deleteThread(middle, now);
    yield* sql`
      UPDATE orchestration_v2_projection_threads SET payload_json = ''
      WHERE thread_id = ${middle.id}
    `;

    yield* maintenance.pruneEventStore();
    assert.isAbove(yield* contentRowCount(source.id), 0);
  }).pipe(Effect.provide(layerTest)),
);
