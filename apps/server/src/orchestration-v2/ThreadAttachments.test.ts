import {
  EnvironmentId,
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@cocode/contracts/baseSchemas";
import type { ChatFileAttachment } from "@cocode/contracts/chatAttachment";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2DomainEvent,
  OrchestrationV2Run,
} from "@cocode/contracts/orchestrationV2";
import type {
  ThreadAttachmentEntry,
  ThreadAttachmentKind,
  ThreadAttachmentsListInput,
} from "@cocode/contracts/threadAttachments";
import { attachmentsOf, withoutAttachments } from "@cocode/shared/threadAttachments";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as Statement from "effect/sql/Statement";

import {
  makeDynamicToolItem,
  makeMessage,
  makeRun,
  makeThread,
  makeTurnItem,
  messageUpdatedEvent,
  runEvent,
  TEST_PROVIDER_DRIVER,
  TEST_PROVIDER_INSTANCE_ID,
  threadCreatedEvent,
  turnItemUpdatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import { makePersistenceLayers } from "../../testkit/PersistenceLayers.ts";
import * as ServerConfig from "../config.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ThreadAttachments from "./ThreadAttachments.ts";

const layerTest = ThreadAttachments.layer.pipe(
  Layer.provideMerge(makePersistenceLayers().layerStores),
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "thread-attachments-" })),
  Layer.provide(NodeServices.layer),
);

const start = DateTime.makeUnsafe("2026-12-01T10:00:00.000Z");
const at = (minute: number) => DateTime.add(start, { minutes: minute });
const threadId = ThreadId.make("main");
const png = { type: "image", mimeType: "image/png", data: "iVBORw0KGgo=" };

const file = (id: string, mimeType = "text/plain"): ChatFileAttachment => ({
  type: "file",
  id,
  name: `${id}.bin`,
  mimeType,
  sizeBytes: 3,
});

const apply = (events: ReadonlyArray<OrchestrationV2DomainEvent>) =>
  Effect.flatMap(ProjectionStore.ProjectionStoreV2, (store) =>
    Effect.forEach(events, store.apply, { discard: true }),
  );

const thread = (id: ThreadId, overrides: Partial<OrchestrationV2AppThread> = {}, minute = 0) =>
  threadCreatedEvent(
    `event:${id}`,
    makeThread(id, at(minute), { title: `${id} title`, ...overrides }),
  );

const under = (
  parent: ThreadId,
  root: ThreadId,
  lineage: Partial<OrchestrationV2AppThread["lineage"]> = {},
): Pick<OrchestrationV2AppThread, "lineage"> => ({
  lineage: {
    parentThreadId: parent,
    relationshipToParent: "subagent",
    rootThreadId: root,
    ...lineage,
  },
});

const message = (
  owner: ThreadId,
  id: string,
  minute: number,
  fields: NonNullable<Parameters<typeof makeMessage>[3]>,
) => messageUpdatedEvent(`event:${id}`, makeMessage(owner, MessageId.make(id), at(minute), fields));

const tool = (
  owner: ThreadId,
  id: string,
  minute: number,
  fields: NonNullable<Parameters<typeof makeDynamicToolItem>[3]> = {},
) =>
  turnItemUpdatedEvent(
    `event:${id}`,
    makeDynamicToolItem(owner, TurnItemId.make(id), at(minute), {
      output: { content: [png] },
      ...fields,
    }),
  );

const answer = (owner: ThreadId, id: string, minute: number, files: Array<ChatFileAttachment>) =>
  turnItemUpdatedEvent(
    `event:${id}`,
    makeTurnItem(owner, TurnItemId.make(id), at(minute), {
      type: "user_input_request",
      requestId: RuntimeRequestId.make(id),
      questions: [],
      questionAnswer: { requestId: id, answers: {}, attachmentsByQuestionId: { question: files } },
    }),
  );

const list = (input: Partial<ThreadAttachmentsListInput> = {}) =>
  Effect.flatMap(ThreadAttachments.ThreadAttachments, (attachments) =>
    attachments.listThreadAttachments({ threadId, scope: "thread", ...input }),
  );

const cursorOf = ({ nextCursor }: { readonly nextCursor: string | null }) =>
  nextCursor === null ? {} : { cursor: nextCursor };

const keysOf = (entries: ReadonlyArray<ThreadAttachmentEntry>) => entries.map(({ key }) => key);

const listPages = Effect.fn("listPages")(function* (input: Partial<ThreadAttachmentsListInput>) {
  const pages = [yield* list(input)];
  for (let cursor = pages[0]?.nextCursor ?? null; cursor !== null;) {
    const page = yield* list({ ...input, cursor });
    pages.push(page);
    cursor = page.nextCursor;
  }
  return pages;
});

const rendered = { htmlRender: { attachmentId: "page", title: "Report", height: 400 } };

const oneOfEach = [
  thread(threadId),
  message(threadId, "sent", 1, { role: "user", attachments: [file("b"), file("a")] }),
  answer(threadId, "answer", 2, [file("answered")]),
  message(threadId, "answered-message", 3, { role: "user", attachments: [file("answered")] }),
  tool(threadId, "three", 4, { output: { content: [png, png, png] } }),
  tool(threadId, "stripped", 5, {
    output: { content: [{ type: "image", mimeType: "image/png" }, png] },
  }),
  tool(threadId, "render", 6, { toolName: "mcp__cocode__html_render", output: rendered }),
  tool(threadId, "record", 7, {
    toolName: "mcp__cocode__preview_recording_stop",
    output: { id: "recording" },
  }),
  tool(threadId, "saved", 8, {
    toolName: "mcp__cocode__preview_snapshot",
    output: { screenshotPath: "/data/userdata/browser-artifacts/browser-screenshot-orders.png" },
  }),
  tool(threadId, "same-time-b", 9, { output: { content: [png, png] } }),
  tool(threadId, "same-time-a", 9, { output: { content: [png, png] } }),
  message(threadId, "same-time-c", 9, { role: "user", attachments: [file("d"), file("c")] }),
  tool(threadId, "running", 10, { status: "running", updatedAt: at(30) }),
];

const oneOfEachKeys = [
  "tool-image:0:running",
  "tool-image:0:same-time-a",
  "tool-image:1:same-time-a",
  "tool-image:0:same-time-b",
  "tool-image:1:same-time-b",
  "attachment:c",
  "attachment:d",
  "saved-screenshot:saved",
  "attachment:recording",
  "attachment:page",
  "tool-image:1:stripped",
  "tool-image:0:three",
  "tool-image:1:three",
  "tool-image:2:three",
  "attachment:answered",
  "attachment:a",
  "attachment:b",
];

it.effect("every page size gives the same entries, each once, newest first", () =>
  Effect.gen(function* () {
    yield* apply(oneOfEach);
    for (let limit = 1; limit <= oneOfEachKeys.length + 1; limit += 1) {
      const pages = yield* listPages({ limit });
      assert.deepEqual(
        pages.flatMap(({ entries }) => keysOf(entries)),
        oneOfEachKeys,
      );
      assert.deepEqual(
        pages.map(({ total }) => total),
        pages.map(() => oneOfEachKeys.length),
      );
      assert.lengthOf(pages, Math.ceil(oneOfEachKeys.length / limit));
    }
    const { entries } = yield* list();
    assert.deepEqual(entries.at(0), {
      key: "tool-image:0:running",
      kind: "image",
      maker: "agent",
      name: "Image",
      mimeType: "image/png",
      sizeBytes: 8,
      asset: {
        _tag: "tool-output-image",
        threadId,
        itemId: TurnItemId.make("running"),
        index: 0,
      },
      threadId,
      runId: null,
      record: { _tag: "turn-item", itemId: TurnItemId.make("running") },
      createdAt: at(10),
      reverted: false,
    });
    assert.deepEqual(entries.at(-1)?.record, {
      _tag: "message",
      messageId: MessageId.make("sent"),
    });
  }).pipe(Effect.provide(layerTest)),
);

it.effect("no entry shows on two pages when records arrive, finish or shrink between them", () =>
  Effect.gen(function* () {
    yield* apply(oneOfEach);
    const shownFirst = oneOfEachKeys.indexOf("tool-image:0:three") + 1;
    const first = yield* list({ limit: shownFirst });
    assert.deepEqual(keysOf(first.entries), oneOfEachKeys.slice(0, shownFirst));

    const three = makeDynamicToolItem(threadId, TurnItemId.make("three"), at(4), {
      output: { content: [png, png, png] },
    });
    const shrunk = withoutAttachments(three, new Set(["tool-image:0:three"]));
    assert.isFalse("role" in shrunk);
    if ("role" in shrunk) return;
    yield* apply([
      turnItemUpdatedEvent("event:shrunk", shrunk),
      tool(threadId, "running", 10, { completedAt: at(20) }),
      message(threadId, "new", 21, { role: "user", attachments: [file("new"), file("a")] }),
      tool(threadId, "new-shot", 22),
    ]);

    const second = yield* list({ limit: shownFirst, ...cursorOf(first) });
    assert.deepEqual(keysOf(second.entries), oneOfEachKeys.slice(shownFirst));
    assert.isNull(second.nextCursor);
    assert.deepEqual(keysOf((yield* list()).entries), [
      "tool-image:0:new-shot",
      "attachment:new",
      ...oneOfEachKeys.filter((key) => key !== "tool-image:0:three"),
    ]);
  }).pipe(Effect.provide(layerTest)),
);

const run = (
  owner: ThreadId,
  id: string,
  ordinal: number,
  fields: Partial<OrchestrationV2Run> = {},
) =>
  runEvent(
    `event:${id}`,
    "run.created",
    makeRun(owner, RunId.make(id), at(ordinal), { ordinal, ...fields }),
  );

const turnWithFile = (
  owner: ThreadId,
  id: string,
  ordinal: number,
  fields: Partial<OrchestrationV2Run> = {},
  inputIntent: "turn_start" | "queued_turn" = "queued_turn",
) => {
  const attachments = [file(id)];
  const runId = RunId.make(id);
  return [
    run(owner, id, ordinal, fields),
    message(owner, `message:${id}`, ordinal, { role: "user", runId, attachments }),
    turnItemUpdatedEvent(
      `event:item:${id}`,
      makeTurnItem(owner, TurnItemId.make(`item:${id}`), at(ordinal), {
        type: "user_message",
        createdBy: "user",
        creationSource: "web",
        messageId: MessageId.make(`message:${id}`),
        inputIntent,
        text: "Text",
        attachments,
        runId,
        ordinal: ordinal * 2,
      }),
    ),
    ...(fields.startedAt === null
      ? []
      : [tool(owner, `shot:${id}`, ordinal, { runId, ordinal: ordinal * 2 + 1 })]),
  ];
};

const forkOf = (source: ThreadId, runId: string, sideChat = false) => ({
  ...under(source, threadId, {
    relationshipToParent: "fork",
    ...(sideChat ? { sideChat: true } : {}),
  }),
  forkedFrom: { type: "run" as const, threadId: source, runId: RunId.make(runId) },
});

const fork = ThreadId.make("fork");
const forkOfFork = ThreadId.make("fork-of-fork");
const sideChat = ThreadId.make("side-chat");

const forkedThreads = [
  thread(threadId),
  ...turnWithFile(threadId, "kept", 1),
  ...turnWithFile(threadId, "undone-before", 2, { status: "rolled_back" }),
  ...turnWithFile(threadId, "never-sent", 3, { status: "cancelled", startedAt: null }),
  ...turnWithFile(threadId, "never-ran", 4, { status: "cancelled", startedAt: null }, "turn_start"),
  ...turnWithFile(threadId, "stopped", 5, { status: "cancelled" }),
  ...turnWithFile(threadId, "undone-after", 6),
  thread(fork, forkOf(threadId, "undone-after"), 7),
  ...turnWithFile(threadId, "later", 8),
  run(threadId, "undone-after", 6, { status: "rolled_back", completedAt: at(9) }),
  ...turnWithFile(fork, "in-fork", 10),
  thread(forkOfFork, forkOf(fork, "in-fork"), 11),
  ...turnWithFile(fork, "later-in-fork", 12),
  ...turnWithFile(forkOfFork, "in-fork-of-fork", 13),
  thread(sideChat, forkOf(forkOfFork, "in-fork-of-fork", true), 14),
  ...turnWithFile(sideChat, "in-side-chat", 15),
];

const turnKeys = (...ids: ReadonlyArray<string>) =>
  ids.flatMap((id) => [`attachment:${id}`, `tool-image:0:shot:${id}`]);

const timelineKeys = Effect.fn("timelineKeys")(function* (id: ThreadId) {
  const store = yield* ProjectionStore.ProjectionStoreV2;
  const { visibleTurnItems } = yield* store.getThreadProjection(id);
  return visibleTurnItems.flatMap(({ item }) => attachmentsOf(item).map(({ key }) => key));
});

it.effect("a fork lists what its timeline shows, over more than one fork", () =>
  Effect.gen(function* () {
    yield* apply(forkedThreads);
    const listed = yield* list({ threadId: forkOfFork });
    assert.deepEqual(keysOf(listed.entries), [
      ...turnKeys("in-fork-of-fork", "in-fork", "undone-after", "stopped"),
      "attachment:never-ran",
      ...turnKeys("kept"),
    ]);
    assert.sameMembers(keysOf(listed.entries), yield* timelineKeys(forkOfFork));
    assert.deepEqual(
      listed.entries.filter(({ reverted }) => reverted),
      [],
    );
    assert.deepEqual(listed.threads, [
      { threadId: forkOfFork, title: "fork-of-fork title", parentThreadId: fork },
      { threadId: fork, title: "fork title", parentThreadId: threadId },
      { threadId, title: "main title", parentThreadId: null },
    ]);
    assert.deepEqual(
      keysOf((yield* list({ threadId: sideChat })).entries),
      turnKeys("in-side-chat"),
    );

    const path = "/tmp/shot.png";
    yield* apply([
      tool(threadId, "opened", 8, {
        runId: RunId.make("later"),
        viewedImagePath: path,
      }),
      message(fork, "reply", 10, {
        runId: RunId.make("in-fork"),
        mediaSizes: { [path]: { width: 1, height: 1 } },
      }),
    ]);
    const shownImages = (yield* list({ threadId: fork })).entries.filter(({ key }) =>
      key.startsWith("shown-image:"),
    );
    assert.deepEqual(
      shownImages.map(({ record }) => record),
      [{ _tag: "message", messageId: MessageId.make("reply") }],
    );
  }).pipe(Effect.provide(layerTest)),
);

it.effect.each([
  { historyOrigin: undefined, inherited: [] },
  { historyOrigin: "v1_import" as const, inherited: ["tool-image:0:runless"] },
])(
  "a fork shows its source's entries without a run only for imported history ($historyOrigin)",
  ({ historyOrigin, inherited }) =>
    Effect.gen(function* () {
      yield* apply([
        thread(threadId, historyOrigin === undefined ? {} : { historyOrigin }),
        tool(threadId, "runless", 1, { ordinal: 1 }),
        ...turnWithFile(threadId, "forked-at", 2),
        thread(fork, forkOf(threadId, "forked-at"), 3),
      ]);
      const listed = keysOf((yield* list({ threadId: fork })).entries);
      assert.deepEqual(listed, [...turnKeys("forked-at"), ...inherited]);
      assert.sameMembers(listed, yield* timelineKeys(fork));
      assert.include(keysOf((yield* list()).entries), "tool-image:0:runless");
    }).pipe(Effect.provide(layerTest)),
);

it.effect("a thread labels the entries of its own reverted runs", () =>
  Effect.gen(function* () {
    yield* apply(forkedThreads);
    const reverted = turnKeys("undone-after", "undone-before");
    for (const scope of ["thread", "tree"] as const) {
      const { entries } = yield* list({ scope });
      assert.deepEqual(
        entries.flatMap((entry) => (entry.reverted ? [entry.key] : [])),
        reverted,
      );
    }
    yield* apply([
      message(threadId, "sent-again", 20, { role: "user", attachments: [file("undone-before")] }),
    ]);
    assert.deepEqual(
      (yield* list()).entries.flatMap((entry) => (entry.reverted ? [entry.key] : [])),
      reverted.filter((key) => key !== "attachment:undone-before"),
    );
  }).pipe(Effect.provide(layerTest)),
);

it.effect("a deleted thread keeps only what a live fork shows, and leads to its forks", () =>
  Effect.gen(function* () {
    const parent = ThreadId.make("parent");
    const launched = { launchedFrom: { threadId: parent } };
    yield* apply([
      thread(parent),
      ...turnWithFile(parent, "in-parent", 1),
      ...forkedThreads,
      thread(ThreadId.make("fork-of-less"), forkOf(threadId, "kept"), 15),
    ]);
    const deleted = makeThread(threadId, at(0), {
      title: "main title",
      ...launched,
      deletedAt: at(16),
    });
    yield* apply([
      { ...threadCreatedEvent("event:deleted", deleted, at(16)), type: "thread.deleted" },
    ]);

    const expected = [
      ...turnKeys("in-side-chat", "in-fork-of-fork", "later-in-fork", "in-fork", "undone-after"),
      ...turnKeys("stopped"),
      "attachment:never-ran",
      ...turnKeys("in-parent"),
      ...turnKeys("kept"),
    ];
    const listed = yield* list({ threadId: parent, scope: "tree" });
    assert.sameMembers(keysOf(listed.entries), expected);
    assert.equal(listed.total, expected.length);

    const error = yield* Effect.flip(list());
    assert.equal(error._tag, "ThreadAttachmentsReadError");
    assert.equal(error.threadId, threadId);
  }).pipe(Effect.provide(layerTest)),
);

it.effect(
  "the tree is every live thread under the asked one, also when the links form a loop",
  () =>
    Effect.gen(function* () {
      const id = {
        agent: ThreadId.make("agent"),
        nested: ThreadId.make("nested"),
        chat: ThreadId.make("chat"),
        archived: ThreadId.make("archived"),
        deleted: ThreadId.make("deleted"),
        launched: ThreadId.make("launched"),
        launchedAgent: ThreadId.make("launched-agent"),
        launchedToo: ThreadId.make("launched-too"),
        launchedTooAgent: ThreadId.make("launched-too-agent"),
        elsewhere: ThreadId.make("elsewhere"),
        other: ThreadId.make("other"),
      };
      const studio = EnvironmentId.make("studio");
      const remoteTask = (taskId: string): OrchestrationV2DomainEvent => ({
        id: EventId.make(`event:${taskId}`),
        type: "subagent.updated",
        threadId: id.agent,
        occurredAt: at(3),
        payload: {
          id: NodeId.make(taskId),
          threadId: id.agent,
          runId: null,
          parentNodeId: NodeId.make("node"),
          origin: "app_owned",
          createdBy: "agent",
          driver: TEST_PROVIDER_DRIVER,
          providerInstanceId: TEST_PROVIDER_INSTANCE_ID,
          providerThreadId: null,
          childThreadId: null,
          remoteChild: {
            environmentId: studio,
            threadId: ThreadId.make("remote"),
            label: "Studio Mac",
          },
          nativeTaskRef: null,
          prompt: "Check it",
          title: null,
          model: null,
          status: "completed",
          result: null,
          startedAt: at(3),
          completedAt: at(3),
          updatedAt: at(3),
        },
      });
      const created = [
        thread(threadId, { launchedFrom: { threadId: id.launchedAgent } }),
        thread(id.agent, under(threadId, threadId), 1),
        thread(id.nested, under(id.agent, threadId), 2),
        thread(
          id.chat,
          under(threadId, threadId, { relationshipToParent: "fork", sideChat: true }),
          3,
        ),
        thread(id.archived, { ...under(threadId, threadId), archivedAt: at(9) }, 4),
        thread(id.deleted, { ...under(threadId, threadId), deletedAt: at(9) }, 5),
        thread(id.launched, { launchedFrom: { threadId: id.nested } }, 6),
        thread(id.launchedAgent, under(id.launched, id.launched), 7),
        thread(id.elsewhere, { launchedFrom: { threadId, environmentId: studio } }, 8),
        thread(id.other),
        thread(id.launchedToo, { launchedFrom: { threadId: id.nested } }, 10),
        thread(id.launchedTooAgent, under(id.launchedToo, id.launchedToo), 11),
      ];
      yield* apply([
        ...created,
        ...created.map((event, index) => tool(event.threadId, `shot-${event.threadId}`, index)),
        remoteTask("task-one"),
        remoteTask("task-two"),
      ]);

      const tree = yield* list({ scope: "tree" });
      const linked = [
        [id.launchedTooAgent, id.launchedToo],
        [id.launchedToo, id.nested],
        [id.launchedAgent, id.launched],
        [id.launched, id.nested],
        [id.archived, threadId],
        [id.chat, threadId],
        [id.nested, id.agent],
        [id.agent, threadId],
        [threadId, id.launchedAgent],
      ] as const;
      assert.deepEqual(
        tree.entries.map((entry) => entry.threadId),
        linked.map(([linkedId]) => linkedId),
      );
      assert.sameDeepMembers(
        [...tree.threads],
        linked.map(([linkedId, parentThreadId]) => ({
          threadId: linkedId,
          title: `${linkedId} title`,
          parentThreadId,
        })),
      );
      const remoteTasks = [
        {
          environmentId: studio,
          environmentLabel: "Studio Mac",
          threadId: ThreadId.make("remote"),
        },
      ];
      assert.deepEqual(tree.remoteTasks, remoteTasks);

      const ofNested = yield* list({ threadId: id.nested, scope: "tree" });
      assert.sameMembers(
        ofNested.entries.map((entry) => entry.threadId),
        linked.map(([linkedId]) => linkedId),
      );
      const ofChat = yield* list({ threadId: id.chat, scope: "tree" });
      assert.deepEqual(keysOf(ofChat.entries), ["tool-image:0:shot-chat"]);
      assert.deepEqual(ofChat.remoteTasks, []);

      const alone = yield* list({ threadId: id.agent });
      assert.deepEqual(keysOf(alone.entries), ["tool-image:0:shot-agent"]);
      assert.deepEqual(alone.remoteTasks, []);
    }).pipe(Effect.provide(layerTest)),
);

it.effect("a tree names the threads that hold an entry, their parents and launched threads", () =>
  Effect.gen(function* () {
    const id = {
      quiet: ThreadId.make("quiet"),
      quietChild: ThreadId.make("quiet-child"),
      between: ThreadId.make("between"),
      holder: ThreadId.make("holder"),
      launched: ThreadId.make("launched"),
    };
    yield* apply([
      thread(threadId),
      thread(id.quiet, under(threadId, threadId), 1),
      thread(id.quietChild, under(id.quiet, threadId), 2),
      thread(id.between, under(threadId, threadId), 3),
      thread(id.holder, under(id.between, threadId), 4),
      thread(id.launched, { launchedFrom: { threadId: id.quiet } }, 5),
      tool(id.holder, "shot", 6),
    ]);
    const named = [threadId, id.holder, id.between, id.launched, id.quiet];
    for (const kind of [undefined, "video" as const]) {
      const { threads } = yield* list({ scope: "tree", ...(kind === undefined ? {} : { kind }) });
      assert.sameMembers(
        threads.map((entry) => entry.threadId),
        named,
      );
    }
  }).pipe(Effect.provide(layerTest)),
);

it.effect("threads that name each other as parent and fork source are listed once", () =>
  Effect.gen(function* () {
    yield* apply([
      ...turnWithFile(threadId, "in-main", 1),
      ...turnWithFile(fork, "in-fork", 2),
      thread(threadId, forkOf(fork, "in-fork")),
      thread(fork, forkOf(threadId, "in-main")),
    ]);
    for (const scope of ["thread", "tree"] as const) {
      const listed = yield* list({ scope });
      assert.deepEqual(keysOf(listed.entries), turnKeys("in-fork", "in-main"));
      assert.lengthOf(listed.threads, 2);
    }
  }).pipe(Effect.provide(layerTest)),
);

it.effect("a filter keeps the entries of one kind or one maker", () =>
  Effect.gen(function* () {
    const agent = ThreadId.make("agent");
    const deeperThanSqliteReads: unknown = JSON.parse(`${"[".repeat(1_100)}${"]".repeat(1_100)}`);
    const codeModePage = { htmlRender: { attachmentId: "scripted", title: "Script", height: 200 } };
    yield* apply([
      ...oneOfEach,
      message(threadId, "clip", 11, { role: "user", attachments: [file("clip", "video/mp4")] }),
      tool(threadId, "script", 12, { toolName: "execute", output: codeModePage }),
      tool(threadId, "deep", 13, {
        toolName: "Read",
        output: { content: [png], structuredContent: deeperThanSqliteReads },
      }),
      thread(agent, under(threadId, threadId)),
      tool(agent, "agent-shot", 14),
    ]);
    const images = [
      "tool-image:0:deep",
      ...oneOfEachKeys.filter((key) => !key.startsWith("attachment:")),
    ];
    const expected: Record<ThreadAttachmentKind, ReadonlyArray<string>> = {
      image: images,
      page: ["attachment:scripted", "attachment:page"],
      video: ["attachment:clip", "attachment:recording"],
      file: ["c", "d", "answered", "a", "b"].map((id) => `attachment:${id}`),
    };
    for (const kind of ["image", "page", "video", "file"] as const) {
      const pages = yield* listPages({ kind, limit: 2 });
      assert.deepEqual(
        pages.flatMap(({ entries }) => keysOf(entries)),
        [...expected[kind]],
      );
      assert.equal(pages[0]?.total, expected[kind].length);
    }
    for (const [filter, keys] of [
      [{ maker: "user" }, ["attachment:clip", ...expected.file]],
      [
        { maker: "agent" },
        [
          "tool-image:0:deep",
          "attachment:scripted",
          ...oneOfEachKeys.filter((key) => !expected.file.includes(key)),
        ],
      ],
      [{ query: "mAg" }, images],
      [{ query: "cRiP" }, ["attachment:scripted"]],
    ] as const) {
      const pages = yield* listPages({ ...filter, limit: 2 });
      assert.deepEqual(
        pages.flatMap(({ entries }) => keysOf(entries)),
        [...keys],
      );
      assert.lengthOf(pages, Math.ceil(keys.length / 2));
      for (const [index, page] of pages.entries()) {
        assert.equal(page.total, keys.length);
        assert.equal(page.nextCursor === null, index === pages.length - 1);
      }
    }
    const ofAgent = yield* list({ scope: "tree", makerThreadId: agent });
    assert.deepEqual(keysOf(ofAgent.entries), ["tool-image:0:agent-shot"]);
    assert.equal(ofAgent.total, 1);
    assert.lengthOf(ofAgent.threads, 2);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("a reply image drops out when a tool row lists the same file", () =>
  Effect.gen(function* () {
    const size = { width: 1, height: 1 };
    const screenshotPath = "/data/userdata/browser-artifacts/browser-screenshot-orders.png";
    const reply = (id: string, minute: number, ...paths: ReadonlyArray<string>) =>
      message(threadId, id, minute, {
        mediaSizes: Object.fromEntries(paths.map((path) => [path, size])),
      });
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      INSERT INTO projection_projects (
        project_id, title, workspace_root, scripts_json, created_at, updated_at
      ) VALUES ('project', 'Project', '/work/project', '[]', '', '')
    `;
    yield* apply([
      thread(threadId, { projectId: ProjectId.make("project") }),
      tool(threadId, "opened", 1, { viewedImagePath: "/tmp/50% off.png" }),
      tool(threadId, "opened-again", 2, { viewedImagePath: "/tmp/50% off.png" }),
      tool(threadId, "generated", 3, {
        toolName: "image_gen.imagegen",
        output: { savedPath: "/work/project/out/generated.png", content: [png] },
      }),
      tool(threadId, "numbered", 3, { viewedImagePath: "/tmp/a#1.png" }),
      tool(threadId, "embedded", 4, {
        toolName: "mcp__cocode__preview_snapshot",
        output: { content: [png], structuredContent: { screenshotPath } },
      }),
      tool(threadId, "odd-path", 0, { output: { savedPath: 5, content: [png] } }),
      tool(threadId, "in-project", 5, {
        viewedImagePath: "/work/project/logo.png",
        output: "Read",
      }),
      reply("reply", 6, "/tmp/50% off.png", "out/generated.png", screenshotPath),
      reply("reply-with-dots", 6, "./out/generated.png", "docs/../out/generated.png"),
      reply("reply-with-other", 7, "/tmp/a#2.png"),
      reply("reply-with-own", 8, "logo.png"),
    ]);
    const { entries, total } = yield* list();
    assert.deepEqual(keysOf(entries).slice(2), [
      "tool-image:0:embedded",
      "tool-image:0:generated",
      "tool-image:0:numbered",
      "tool-image:0:opened-again",
      "tool-image:0:opened",
      "tool-image:0:odd-path",
    ]);
    assert.equal(total, 8);
    assert.match(entries[0]?.key ?? "", /^shown-image:[0-9a-f]{16}:reply-with-own$/);
    assert.match(entries[1]?.key ?? "", /^shown-image:[0-9a-f]{16}:reply-with-other$/);

    yield* apply([
      thread(threadId, { projectId: ProjectId.make("project"), worktreePath: "/tree" }),
    ]);
    assert.equal((yield* list()).total, 11);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("a reply that shows a screenshot of another thread lists the row that saved it", () =>
  Effect.gen(function* () {
    const agent = ThreadId.make("agent");
    const [deleted, stranger] = [ThreadId.make("deleted"), ThreadId.make("stranger")];
    const [forkedAway, survivor] = [ThreadId.make("forked-away"), ThreadId.make("survivor")];
    const { browserArtifactsDir } = yield* ServerConfig.ServerConfig;
    const otherHome = "/data/userdata/browser-artifacts";
    const pathOf = (name: string) =>
      `${name === "other-home" ? otherHome : browserArtifactsDir}/browser-screenshot-${name}.png`;
    const shot = (owner: ThreadId, name: string, minute: number) =>
      tool(owner, name, minute, {
        toolName: "mcp__cocode__preview_snapshot",
        title: "Order summary",
        output: { screenshotPath: pathOf(name) },
      });
    const reply = (owner: ThreadId, name: string, minute: number, runId?: RunId) =>
      message(owner, `${owner}-shows-${name}`, minute, {
        ...(runId === undefined ? {} : { runId }),
        mediaSizes: { [pathOf(name)]: { width: 1, height: 1 } },
      });
    yield* apply([
      ...turnWithFile(threadId, "first", 1),
      thread(threadId),
      thread(agent, under(threadId, threadId)),
      thread(stranger),
      thread(deleted, { deletedAt: at(9) }),
      thread(forkedAway, { deletedAt: at(9) }),
      ...turnWithFile(forkedAway, "kept-run", 1),
      thread(survivor, forkOf(forkedAway, "kept-run")),
      shot(forkedAway, "fork-shows", 0),
      thread(fork, forkOf(threadId, "first")),
      shot(agent, "below", 1),
      shot(threadId, "above", 2),
      shot(stranger, "elsewhere", 3),
      shot(deleted, "row-is-gone", 4),
      tool(agent, "opened", 5, {
        toolName: "Read",
        viewedImagePath: pathOf("only-opened"),
        output: { content: [png] },
      }),
      reply(threadId, "below", 6, RunId.make("first")),
      reply(threadId, "elsewhere", 7),
      reply(threadId, "row-is-gone", 8),
      reply(threadId, "only-opened", 9),
      reply(threadId, "other-home", 11),
      reply(threadId, "fork-shows", 12),
      reply(agent, "above", 10),
    ]);
    const screenshotsOf = (input: Partial<ThreadAttachmentsListInput>) =>
      Effect.map(list(input), ({ entries }) =>
        entries.flatMap(({ key, threadId: holder, userFilePath }) =>
          key.startsWith("saved-screenshot:") ? [[key, holder, userFilePath]] : [],
        ),
      );
    const rowOf = (name: string, owner: ThreadId) => [`saved-screenshot:${name}`, owner, undefined];
    const fileOf = (name: string) => rowOf(`browser-screenshot-${name}.png`, threadId);

    const own = yield* list();
    const results = yield* listPages({ scope: "tree", query: "DER suM", limit: 1 });
    assert.deepEqual(
      results.flatMap(({ entries }) => keysOf(entries)),
      [
        "saved-screenshot:elsewhere",
        "saved-screenshot:above",
        "saved-screenshot:below",
        "saved-screenshot:fork-shows",
      ],
    );
    assert.deepEqual(
      results.map(({ total }) => total),
      [4, 4, 4, 4],
    );
    const { findThreadAttachment } = yield* ThreadAttachments.ThreadAttachments;
    for (const entry of own.entries) {
      assert.deepEqual(
        (yield* findThreadAttachment({ threadId, scope: "thread", key: entry.key }))?.entry,
        entry,
      );
    }
    assert.deepEqual(yield* screenshotsOf({}), [
      ["saved-screenshot:browser-screenshot-other-home.png", threadId, pathOf("other-home")],
      fileOf("only-opened"),
      fileOf("row-is-gone"),
      rowOf("elsewhere", stranger),
      rowOf("above", threadId),
      rowOf("below", agent),
      rowOf("fork-shows", forkedAway),
    ]);
    assert.sameMembers(
      own.threads.map((named) => named.threadId),
      [threadId, agent, stranger, forkedAway],
    );
    assert.deepEqual(
      yield* screenshotsOf({ threadId: agent }),
      [rowOf("above", threadId)].concat([rowOf("below", agent)]),
    );
    for (const scope of ["thread", "tree"] as const) {
      assert.deepEqual(yield* screenshotsOf({ threadId: fork, scope }), [rowOf("below", agent)]);
    }
  }).pipe(Effect.provide(layerTest)),
);

it.effect("only the rows of the asked page are read beside the attachment index", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* apply(oneOfEach);
    const service = yield* ThreadAttachments.ThreadAttachments;
    const input = { threadId, scope: "thread" } as const;
    yield* sql`
      UPDATE orchestration_v2_projection_turn_items
      SET payload_json = json_remove(payload_json, '$.id')
      WHERE turn_item_id = 'three'
    `;
    assert.equal(
      (yield* service.findThreadAttachment({ ...input, key: "attachment:page" }))?.entry.key,
      "attachment:page",
    );
    yield* sql`
      UPDATE orchestration_v2_projection_turn_items
      SET payload_json = json_remove(payload_json, '$.id')
      WHERE turn_item_id IN ('render', 'record')
    `;
    assert.equal(
      (yield* service.findThreadAttachment({ ...input, key: "attachment:a" }))?.entry.key,
      "attachment:a",
    );
    const keys = ["attachment:a", "tool-image:0:running"] as const;
    const found = yield* service.findThreadAttachments({ ...input, keys });
    assert.deepEqual([...found.keys()].sort(), [...keys]);
    const statements: Array<readonly [string, ReadonlyArray<unknown>]> = [];
    const page = yield* list({ scope: "tree", limit: 3 }).pipe(
      Effect.provideService(Statement.CurrentTransformer, (statement) => {
        statements.push(statement.compile());
        return Effect.succeed(statement);
      }),
    );
    assert.deepEqual(keysOf(page.entries), oneOfEachKeys.slice(0, 3));
    assert.equal(page.total, oneOfEachKeys.length);

    const plans = yield* Effect.forEach(statements, ([query, params]) =>
      sql
        .unsafe<{ readonly detail: string }>(`EXPLAIN QUERY PLAN ${query}`, params)
        .pipe(Effect.map((rows) => rows.map(({ detail }) => detail).join("\n"))),
    );
    const plansWith = (index: string) => plans.filter((plan) => plan.includes(index));
    const [itemPlan, ...otherItemPlans] = plansWith("_turn_items_attachment_idx");
    assert.include(
      itemPlan,
      "USING COVERING INDEX orchestration_v2_projection_turn_items_attachment_idx (thread_id=?)",
    );
    assert.deepEqual(otherItemPlans, []);
    assert.lengthOf(plansWith("_messages_attachment_idx (thread_id=?)"), 1);
    assert.lengthOf(plansWith("_threads_launched_from_idx (<expr>=?)"), 1);
    assert.lengthOf(plansWith("_threads_root_thread_idx (<expr>=?)"), 1);
    assert.deepEqual(
      plans.filter((plan) =>
        /SCAN (?:thread|item|run|\w+_(?:threads|messages|turn_items|runs))\b/.test(plan),
      ),
      [],
    );
  }).pipe(Effect.provide(layerTest)),
);

it.effect(
  "lookup follows list visibility beyond the first page and returns the owner's workspace",
  () =>
    Effect.gen(function* () {
      const child = ThreadId.make("child");
      const deleted = ThreadId.make("deleted");
      yield* apply([
        ...oneOfEach,
        ...Array.from({ length: 61 }, (_, i) => tool(threadId, `new-${i}`, i + 20)),
        thread(child, { ...under(threadId, threadId), worktreePath: "/child" }),
        tool(child, "child-shot", 12),
        thread(deleted, { deletedAt: at(9) }),
      ]);
      const { findThreadAttachment: find } = yield* ThreadAttachments.ThreadAttachments;
      const input = { threadId, scope: "thread" } as const;
      const first = yield* list();
      const second = yield* list(cursorOf(first));
      for (const key of ["attachment:a", "tool-image:2:three"] as const) {
        const entry = second.entries.find((row) => row.key === key);
        assert.isDefined(entry);
        assert.deepEqual((yield* find({ ...input, key }))?.entry, entry);
      }
      const key = "tool-image:0:child-shot";
      assert.isNull(yield* find({ ...input, key }));
      assert.isNull(yield* find({ ...input, key: "attachment:missing" }));
      const result = yield* find({ threadId, scope: "tree", key });
      assert.equal(result?.entry.threadId, child);
      assert.equal(result?.workspaceRoot, "/child");
      const error = yield* Effect.flip(find({ ...input, threadId: deleted, key }));
      assert.equal(error._tag, "ThreadAttachmentsReadError");
    }).pipe(Effect.provide(layerTest)),
);
