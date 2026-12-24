import {
  ContextTransferId,
  EventId,
  GuestMessageId,
  GuestShareId,
  IsoDateTime,
  MessageId,
  NodeId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@cocode/contracts/baseSchemas";
import type { ChatFileAttachment } from "@cocode/contracts/chatAttachment";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2DomainEvent,
} from "@cocode/contracts/orchestrationV2";
import { assert, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import {
  makeMessage,
  makeRun,
  makeThread,
  makeTurnItem,
  messageUpdatedEvent,
  runEvent,
  threadCreatedEvent,
  turnItemUpdatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import { makePersistenceLayers } from "../../testkit/PersistenceLayers.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

const now = DateTime.makeUnsafe("2026-12-01T10:00:00.000Z");
const cleaned = ThreadId.make("cleaned");
const holder = ThreadId.make("holder");
const file: ChatFileAttachment = {
  type: "file",
  id: "shared-file",
  name: "notes.txt",
  mimeType: "text/plain",
  sizeBytes: 3,
};

const thread = (id: ThreadId, overrides: Partial<OrchestrationV2AppThread> = {}) =>
  threadCreatedEvent(`event:${id}`, makeThread(id, now, overrides));

const turn = (ordinal: number, attachments: Array<ChatFileAttachment>) => {
  const runId = RunId.make(`run-${ordinal}`);
  return [
    runEvent(`event:${runId}`, "run.created", makeRun(holder, runId, now, { ordinal })),
    messageUpdatedEvent(
      `event:message-${ordinal}`,
      makeMessage(holder, MessageId.make(`message-${ordinal}`), now, {
        role: "user",
        runId,
        attachments,
      }),
    ),
  ];
};

const forkAt = (id: string, ordinal: number): Array<OrchestrationV2DomainEvent> => {
  const forkId = ThreadId.make(id);
  const runId = RunId.make(`run-${ordinal}`);
  return [
    thread(forkId, {
      lineage: { parentThreadId: holder, relationshipToParent: "fork", rootThreadId: holder },
      forkedFrom: { type: "run", threadId: holder, runId },
    }),
    {
      id: EventId.make(`event:transfer:${id}`),
      type: "context-transfer.created",
      threadId: forkId,
      occurredAt: now,
      payload: {
        id: ContextTransferId.make(`transfer:${id}`),
        type: "fork",
        sourceThreadId: holder,
        targetThreadId: forkId,
        sourcePoint: { threadId: holder, runId },
        basePoint: null,
        createdBy: "user",
        targetRunId: null,
        targetProviderInstanceId: null,
        sourceProviderInstanceId: null,
        status: "pending",
        resolution: null,
        createdAt: now,
        updatedAt: now,
        consumedAt: null,
        error: null,
      },
    },
  ];
};

const question = RuntimeRequestId.make("question");
const answer: Array<OrchestrationV2DomainEvent> = [
  {
    id: EventId.make("event:question"),
    type: "runtime-request.updated",
    threadId: holder,
    nodeId: NodeId.make("node"),
    occurredAt: now,
    payload: {
      id: question,
      nodeId: NodeId.make("node"),
      providerTurnId: null,
      nativeRequestRef: null,
      kind: "user_input",
      status: "resolved",
      responseCapability: { type: "message" },
      createdAt: now,
      resolvedAt: now,
    },
  },
  turnItemUpdatedEvent(
    "event:answer",
    makeTurnItem(holder, TurnItemId.make("answer"), now, {
      type: "user_input_request",
      requestId: question,
      questions: [],
      questionAnswer: {
        requestId: question,
        answers: {},
        attachmentsByQuestionId: { question: [file] },
      },
    }),
  ),
];

const waitingGuest: Pick<OrchestrationV2AppThread, "guestShare"> = {
  guestShare: {
    id: GuestShareId.make("share"),
    host: "env.cocode.test",
    createdAt: IsoDateTime.make("2026-12-01T10:00:00.000Z"),
    expiresAt: IsoDateTime.make("2026-12-02T10:00:00.000Z"),
    guestName: "Guest",
    messages: [
      {
        id: GuestMessageId.make("guest-message"),
        text: "See the file.",
        status: "pending",
        submittedAt: IsoDateTime.make("2026-12-01T10:00:00.000Z"),
        attachments: [file],
      },
    ],
  },
};

const deleted = { deletedAt: now };

const shownElsewhere = (events: ReadonlyArray<OrchestrationV2DomainEvent>) =>
  Effect.gen(function* () {
    const store = yield* ProjectionStore.ProjectionStoreV2;
    yield* Effect.forEach([thread(cleaned), ...events], store.apply, { discard: true });
    return yield* store.getAttachmentIdsShownElsewhere(cleaned, [file.id, "file-of-nobody"]);
  });

it.effect.each([
  { holder: "a message", events: [thread(holder), ...turn(1, [file])], shown: true },
  { holder: "an answer", events: [thread(holder), ...answer], shown: true },
  { holder: "a waiting guest message", events: [thread(holder, waitingGuest)], shown: true },
  {
    holder: "a message of a deleted thread",
    events: [thread(holder, deleted), ...turn(1, [file])],
    shown: false,
  },
  {
    holder: "a live fork of a deleted thread",
    events: [thread(holder, deleted), ...turn(1, [file]), ...forkAt("fork", 1)],
    shown: true,
  },
  {
    holder: "a turn of a deleted thread after its only live fork",
    events: [
      thread(holder, deleted),
      ...turn(1, []),
      ...turn(2, [file]),
      ...forkAt("early-fork", 1),
    ],
    shown: false,
  },
])(
  "[control:attachment-holders] a file in $holder counts as shown elsewhere: $shown",
  ({ events, shown }) =>
    Effect.gen(function* () {
      assert.deepEqual(yield* shownElsewhere(events), shown ? [file.id] : []);
    }).pipe(Effect.provide(makePersistenceLayers().layerStores)),
);

it.effect("rows that SQLite cannot parse do not stop the search in the other threads", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const store = yield* ProjectionStore.ProjectionStoreV2;
    const broken = ThreadId.make("broken");
    yield* shownElsewhere([
      thread(holder),
      ...turn(1, [file]),
      ...answer,
      thread(broken),
      messageUpdatedEvent("event:broken", makeMessage(broken, MessageId.make("broken"), now)),
    ]);
    const cut = '{"attachments":[{"id":';
    yield* sql`UPDATE orchestration_v2_projection_messages SET payload_json = ${cut} WHERE thread_id = ${broken}`;
    yield* sql`UPDATE orchestration_v2_projection_threads SET payload_json = ${cut} WHERE thread_id = ${broken}`;
    yield* sql`UPDATE orchestration_v2_projection_turn_items SET payload_json = ${cut} WHERE thread_id = ${holder}`;
    assert.deepEqual(yield* store.getAttachmentIdsShownElsewhere(cleaned, [file.id]), [file.id]);
    assert.deepEqual(yield* store.getForeignAttachmentIds(cleaned, [file.id]), [file.id]);
  }).pipe(Effect.provide(makePersistenceLayers().layerStores)),
);
