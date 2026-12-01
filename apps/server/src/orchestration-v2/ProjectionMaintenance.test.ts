import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  NodeId,
  PlanId,
  type OrchestrationV2AppThread,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2TurnItem,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@cocode/contracts";
import * as Arr from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as SqlClient from "effect/sql/SqlClient";
import * as Statement from "effect/sql/Statement";
import { vi } from "vite-plus/test";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as EventSink from "./EventSink.ts";
import * as EventStore from "./EventStore.ts";
import * as ProjectionMaintenance from "./ProjectionMaintenance.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";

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
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) => sql<{ readonly sequence: number }>`
      INSERT INTO orchestration_events (
        event_id, aggregate_kind, stream_id, stream_version, event_type,
        occurred_at, actor_kind, payload_json, metadata_json, application_event_version
      ) VALUES (
        'event:prune:run-running', 'thread', ${threadId},
        (SELECT MAX(stream_version) + 1 FROM orchestration_events WHERE stream_id = ${threadId}),
        'run.updated', '2026-11-01T00:00:00.000Z', 'server', '{"status":"running"}', '{}', 2
      ) RETURNING sequence
    `,
  );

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
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) => sql<{ readonly sequence: number }>`
      INSERT INTO orchestration_events (
        event_id, aggregate_kind, stream_id, stream_version, event_type,
        occurred_at, actor_kind, payload_json, metadata_json, application_event_version
      ) VALUES (
        ${`${threadId}:${version}`}, 'thread', ${threadId}, ${version}, 'thread.message-appended',
        '2026-10-17', 'user', '{}', '{}', 1
      ) RETURNING sequence
    `,
  ).pipe(Effect.map((rows) => Option.getOrThrow(Arr.head(rows)).sequence));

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

it.effect(
  "[control:prune-retained-day] prunes covered events once the retained day has passed",
  () =>
    Effect.gen(function* () {
      const sink = yield* EventSink.EventSinkV2;
      const eventStore = yield* EventStore.EventStoreV2;
      const events = yield* OrchestrationEventStore.OrchestrationEventStore;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread:prune");
      yield* sink.write({ events: [threadCreated(makeThread(threadId, now), now)] });
      for (const revision of [0, 1, 2]) {
        yield* sink.write({ events: [itemEvent(threadId, now, itemSpecs[0], revision)] });
      }
      yield* sink.write({ events: subagentEvents(threadId, now, 0) });
      yield* insertRunningRunUpdate(threadId);
      yield* sink.write({ events: [itemEvent(threadId, now, itemSpecs[1], 0)] });

      assert.equal((yield* maintenance.pruneEventStore()).deletedEventCount, 0);
      const markedThrough = yield* eventStore.latestSequence();

      yield* sink.write({ events: subagentEvents(threadId, now, 0, "repeat") });
      yield* sink.write({ events: [itemEvent(threadId, now, itemSpecs[0], 3)] });
      const highWater = yield* eventStore.latestSequence();
      const projection = yield* projections.getThreadProjection(threadId);
      yield* captureThroughHead;

      yield* TestClock.adjust("23 hours");
      assert.equal((yield* maintenance.pruneEventStore()).deletedEventCount, 0);
      yield* TestClock.adjust("1 hour");
      assert.equal((yield* maintenance.pruneEventStore()).deletedEventCount, 4);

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

it.effect(
  "[control:prune-head-anchor] keeps the anchor that an idle stream head below the boundary borrows from",
  () =>
    Effect.gen(function* () {
      const sink = yield* EventSink.EventSinkV2;
      const eventStore = yield* EventStore.EventStoreV2;
      const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread:prune-head");
      const busyThreadId = ThreadId.make("thread:prune-head-busy");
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
      yield* maintenance.pruneEventStore();
      yield* TestClock.adjust("1 day");
      assert.equal((yield* maintenance.pruneEventStore()).deletedEventCount, 2);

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

it.effect("the maintenance pass purges threads deleted before purging existed", () =>
  Effect.gen(function* () {
    const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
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
    yield* maintenance.pruneEventStore();
    assert.isAbove(yield* contentRowCount(deleted.id), 0);
    yield* sql`UPDATE orchestration_v2_effect_outbox SET status = 'succeeded'`;

    assert.isAbove((yield* maintenance.pruneEventStore()).purgedRowCount, 0);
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
    assert.equal((yield* maintenance.pruneEventStore()).purgedRowCount, 0);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("a deleted thread's leftover settled request is purged", () =>
  Effect.gen(function* () {
    const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
    const sql = yield* SqlClient.SqlClient;
    const now = yield* DateTime.now;
    const thread = {
      ...makeThread(ThreadId.make("thread:purge-placeholder"), now),
      title: ProjectionMaintenance.DELETED_THREAD_TITLE,
    };
    yield* Effect.flatMap(EventSink.EventSinkV2, (sink) =>
      sink.write({
        events: [{ ...threadCreated(thread, now), id: EventId.make("event:purge:placeholder") }],
      }),
    );
    // A rename in between left its private title in a settled request.
    yield* sql`
      INSERT INTO orchestration_v2_effect_outbox (
        effect_id, command_id, thread_id, effect_type, payload_json, status,
        available_at, created_at, updated_at
      ) VALUES (
        'effect:purge-placeholder', 'command:purge-placeholder', ${thread.id},
        'provider-session.apply-thread-title',
        '{"type":"provider-session.apply-thread-title","title":"private rename"}', 'succeeded',
        '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z'
      )
    `;
    yield* deleteThread(thread, now);

    // The sweep alone finds the leftover request too.
    yield* maintenance.pruneEventStore();
    assert.deepEqual(yield* sql`SELECT effect_id FROM orchestration_v2_effect_outbox`, []);

    // A pass interrupted after the content rows went still leaves a content event.
    yield* Effect.flatMap(EventSink.EventSinkV2, (sink) =>
      sink.write({ events: [itemEvent(thread.id, now, itemSpecs[0], 0, "event:purge:stray")] }),
    );
    yield* sql`DELETE FROM orchestration_v2_projection_turn_items WHERE thread_id = ${thread.id}`;
    yield* sql`DELETE FROM orchestration_v2_turn_item_positions WHERE thread_id = ${thread.id}`;
    yield* maintenance.pruneEventStore();
    // It is the stream head, so its row stays as the tombstone.
    assert.deepEqual(
      yield* sql`SELECT event_type FROM orchestration_events WHERE event_id = 'event:purge:stray'`,
      [{ event_type: "thread.deleted" }],
    );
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
