import {
  jumpDisplay,
  settledJumpIndex,
  collapsedActivityParent,
  matchesJumpSource,
} from "./threadFeedJump";
import { describe, expect, it } from "vite-plus/test";
import {
  CommandId,
  EnvironmentId,
  MessageId,
  PlanId,
  ProjectId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@cocode/contracts/baseSchemas";
import type { OrchestrationV2TurnItem } from "@cocode/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import {
  createThreadFeedCache,
  deriveThreadFeedPresentation,
  buildThreadFeed,
} from "@cocode/client-runtime/work-log/thread-feed";
import type { QueuedThreadMessage } from "../../state/thread-outbox-model";
import {
  appendAcceptedThreadMessages,
  appendPendingTurnRows,
  appendPendingThreadMessages,
  createThreadFeedGrouping,
  deriveQuestionRoundMessageId,
  messageMediaPreviewKey,
  selectPendingAcknowledgedMessages,
  type PendingThreadFeedEntry,
} from "./pending-thread-feed";

const pending = (id: string): QueuedThreadMessage => ({
  environmentId: EnvironmentId.make("env"),
  threadId: ThreadId.make("thread"),
  messageId: MessageId.make(id),
  commandId: CommandId.make(id),
  text: id,
  attachments: [],
  createdAt: "2026-09-06T10:00:00.000Z",
});

const delivered = (
  id: string,
  role: "user" | "assistant",
  runId: RunId | null = null,
  streaming = false,
): PendingThreadFeedEntry => ({
  type: "message",
  id,
  createdAt: "2026-09-06T10:00:00.000Z",
  message: {
    id: MessageId.make(id),
    role,
    text: id,
    attachments: [],
    runId,
    streaming,
    visibility: "local",
    sourceThreadId: ThreadId.make("thread"),
    createdAt: "2026-09-06T10:00:00.000Z",
    updatedAt: "2026-09-06T10:00:00.000Z",
  },
});

it("[control:selected-pending-feed] reserves feed rows when the pending turn starts", () => {
  const message = pending("queued");
  const feed = appendPendingThreadMessages([], [], [message]);
  const options = { dispatchingMessageId: null, mayStart: true, zen: false };
  const sending = { ...options, dispatchingMessageId: message.messageId };
  expect(appendPendingTurnRows(feed, options)).toBe(feed);
  expect(appendPendingTurnRows(feed, sending).slice(1)).toEqual([
    expect.objectContaining({ type: "pending-fold", messageId: message.messageId }),
    expect.objectContaining({ id: "live-activity-row", label: "Sending…" }),
  ]);
  const accepted = appendAcceptedThreadMessages([], [message], null);
  expect(appendPendingTurnRows(accepted, options).slice(1)).toEqual([
    expect.objectContaining({ type: "pending-fold", messageId: message.messageId }),
    expect.objectContaining({ id: "live-activity-row", label: "Starting…" }),
  ]);
  expect(appendPendingTurnRows(accepted, { ...options, mayStart: false })).toBe(accepted);
  expect(appendPendingTurnRows(accepted, { ...options, zen: true }).slice(1)).toEqual([
    expect.objectContaining({ id: "live-activity-row", label: "Starting…" }),
  ]);
  const live = [
    ...accepted,
    {
      type: "thinking" as const,
      id: "live-activity-row",
      createdAt: message.createdAt,
      runId: RunId.make("active-run"),
    },
    ...feed,
  ];
  expect(appendPendingTurnRows(live, sending)).toBe(live);
  const compacting = appendAcceptedThreadMessages([], [{ ...message, text: "/compact" }], null);
  expect(appendPendingTurnRows(compacting, options)).toBe(compacting);
});

it("[control:compat-media-projection] keeps accepted media through projection", () => {
  const attachments = [
    {
      id: "video",
      type: "file" as const,
      name: "clip.mp4",
      mimeType: "video/mp4",
      sizeBytes: 4,
      fileUri: "file:///documents/clip.mp4",
    },
    {
      id: "photo",
      type: "image" as const,
      name: "photo.png",
      mimeType: "image/png",
      sizeBytes: 3,
      fileUri: "file:///documents/photo.png",
      previewUri: "file:///documents/photo.png",
    },
  ];
  const creation = {
    ...pending("first"),
    attachments,
    creation: {
      projectId: ProjectId.make("project"),
      workspaceMode: "worktree" as const,
      branch: "main",
      worktreePath: null,
    },
  };
  const anchored = delivered("first", "user");
  const awaitingProjection = appendAcceptedThreadMessages([anchored], [], creation);
  expect(awaitingProjection).toHaveLength(1);
  expect(awaitingProjection[0]).toMatchObject({
    pendingMessage: { attachments },
    acknowledged: true,
  });
  expect(appendAcceptedThreadMessages([anchored], [], null)).toEqual([anchored]);
  for (const [position, attachment] of attachments.entries()) {
    const stored = {
      ...attachment,
      id: `stored-${position}`,
      mimeType: attachment.mimeType.toUpperCase(),
    };
    const key = messageMediaPreviewKey(creation, position, attachment);
    expect(messageMediaPreviewKey(creation, position, stored)).toBe(key);
    expect(messageMediaPreviewKey(creation, position + 1, stored)).not.toBe(key);
  }
});

it("keeps the same message's image separate across environments and threads", () => {
  const message = pending("repeated-message");
  const attachment = { name: "photo.png", mimeType: "image/png", sizeBytes: 3 };
  const key = messageMediaPreviewKey(message, 0, attachment);
  const otherEnvironment = { ...message, environmentId: EnvironmentId.make("another-env") };
  const otherThread = { ...message, threadId: ThreadId.make("another-thread") };

  expect(messageMediaPreviewKey(otherEnvironment, 0, attachment)).not.toBe(key);
  expect(messageMediaPreviewKey(otherThread, 0, attachment)).not.toBe(key);
});

describe("question round gate", () => {
  const firstRun = RunId.make("run-1");
  const foldOf = (runId: RunId): PendingThreadFeedEntry => ({
    type: "run-fold",
    runId,
    id: `run-fold:${runId}`,
    label: "Worked for 2s",
    expanded: false,
    createdAt: "2026-09-06T11:00:00.000Z",
  });
  const workOf = (runId: RunId): PendingThreadFeedEntry => ({
    type: "activity-group",
    runId,
    id: `work:${runId}`,
    activities: [],
    createdAt: "2026-09-06T11:00:00.000Z",
  });
  const toggleOf = (runId: RunId, live: boolean): PendingThreadFeedEntry => ({
    type: "work-toggle",
    runId,
    id: `work-toggle:${runId}`,
    groupId: `group:${runId}`,
    hiddenCount: 2,
    expanded: false,
    summary: "Ran 2 commands",
    summaryKind: "command",
    hasFailure: false,
    live,
    shimmer: live,
    createdAt: "2026-09-06T11:00:00.000Z",
  });
  const renderOf = (runId: RunId): PendingThreadFeedEntry => ({
    type: "html-render",
    runId,
    id: `render:${runId}`,
    itemId: TurnItemId.make(`item:${runId}`),
    render: { attachmentId: "render", title: "Chart", height: 200 },
    createdAt: "2026-09-06T11:00:00.000Z",
  });
  const published: PendingThreadFeedEntry = {
    type: "published-attachments",
    id: "published:call",
    itemId: TurnItemId.make("publish"),
    runId: firstRun,
    historyEndOrdinal: 2,
    createdAt: "2026-09-06T11:00:00.000Z",
    attachments: [],
    removedAttachments: [{ key: "attachment:plot", kind: "image" }],
  };
  const thinking: PendingThreadFeedEntry = {
    type: "thinking",
    runId: null,
    id: "thinking",
    createdAt: "2026-09-06T11:00:00.000Z",
  };
  const asked = [delivered("prompt", "user", firstRun), delivered("ask", "assistant", firstRun)];
  const itemAt = DateTime.makeUnsafe("2026-09-06T11:00:00.000Z");
  const itemBase = (id: string) => ({
    id: TurnItemId.make(id),
    threadId: ThreadId.make("thread"),
    runId: firstRun,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 0,
    status: "completed" as const,
    title: null,
    startedAt: itemAt,
    completedAt: itemAt,
    updatedAt: itemAt,
  });
  const itemFeed = (item: OrchestrationV2TurnItem) =>
    buildThreadFeed([
      {
        position: 0,
        visibility: "local",
        sourceThreadId: ThreadId.make("thread"),
        sourceItemId: item.id,
        item,
      },
    ]);
  const plan = itemFeed({
    ...itemBase("plan"),
    type: "proposed_plan",
    planId: PlanId.make("plan"),
    markdown: "# Plan",
    streaming: false,
  });
  const sideNote = (runId: RunId) =>
    itemFeed({
      ...itemBase("note"),
      runId,
      type: "assistant_message",
      delivery: "async",
      messageId: MessageId.make("note"),
      text: "The build finished.",
      streaming: false,
    });
  const liveCall = itemFeed({
    ...itemBase("call"),
    type: "command_execution",
    input: "vp check",
  }).map((row): PendingThreadFeedEntry =>
    row.type === "activity-group"
      ? { ...row, activities: row.activities.map((activity) => ({ ...activity, live: true })) }
      : row,
  );

  it("locates a tool attachment in its folded run and work group", () => {
    const fold = { ...foldOf(firstRun), historyEndOrdinal: 1 };
    const toggle = { ...toggleOf(firstRun, false), historyEndOrdinal: 1 };
    const hidden = itemFeed({ ...itemBase("call"), type: "command_execution", input: "vp check" });
    const display = jumpDisplay(MessageId.make("call"));
    const rows = deriveThreadFeedPresentation(
      hidden,
      null,
      new Set([firstRun]),
      new Set(),
      null,
      false,
      createThreadFeedCache(),
      { toolCallVisibility: "hideAll", ...display },
    );
    expect.soft(rows.some((row) => matchesJumpSource(row, "call"))).toBe(true);
    expect.soft(settledJumpIndex(-1, true)).toBeNull();
    expect(settledJumpIndex(-1, false)).toBe(-1);
    expect(settledJumpIndex(0, false)).toBe(0);
    expect(matchesJumpSource(published, "publish")).toBe(true);
    expect(collapsedActivityParent(liveCall, [fold], "call")).toBe(fold);
    expect(collapsedActivityParent(liveCall, [toggle], "call")).toBe(toggle);
    expect(liveCall.some((row) => matchesJumpSource(row, "call"))).toBe(true);
    expect(liveCall.some((row) => matchesJumpSource(row, "other"))).toBe(false);
  });

  it.each([
    ["the answer past the fold of its own run", [...asked, foldOf(firstRun)], true, "ask"],
    ["the answer past work of its own run", [...asked, workOf(firstRun)], true, "ask"],
    [
      "the answer past settled work of its own run",
      [...asked, toggleOf(firstRun, false)],
      true,
      "ask",
    ],
    [
      "nothing while live work of its run follows it",
      [...asked, toggleOf(firstRun, true)],
      true,
      null,
    ],
    ["nothing while a live tool call of its run follows it", [...asked, ...liveCall], true, null],
    ["nothing while thinking follows it", [...asked, thinking], true, null],
    [
      "the answer past viewed images of its run",
      [
        ...asked,
        {
          type: "viewed-images" as const,
          id: "images",
          createdAt: "2026-09-06T11:00:00.000Z",
          runId: firstRun,
          images: [{ path: "/workspace/result.png", pending: false }],
          deleted: [],
        },
      ],
      true,
      "ask",
    ],
    [
      "nothing once viewed images of a later run follow it",
      [
        ...asked,
        {
          type: "viewed-images" as const,
          id: "images",
          createdAt: "2026-09-06T11:00:00.000Z",
          runId: RunId.make("run-2"),
          images: [{ path: "/workspace/result.png", pending: false }],
          deleted: [],
        },
      ],
      true,
      null,
    ],
    [
      "nothing once a later run's work follows it",
      [...asked, workOf(RunId.make("run-2"))],
      true,
      null,
    ],
    ["nothing once a plan of its run follows it", [...asked, ...plan], true, null],
    ["the answer past a side note of its own run", [...asked, ...sideNote(firstRun)], true, "ask"],
    [
      "nothing once a side note of a later run follows it",
      [...asked, ...sideNote(RunId.make("run-2"))],
      true,
      null,
    ],
    [
      "nothing once an HTML render of its run follows it",
      [...asked, renderOf(firstRun)],
      true,
      null,
    ],
    ["nothing after a published attachment was deleted", [...asked, published], true, null],
    ["nothing while the thread does not wait on the user", asked, false, null],
    [
      "nothing once a queued message follows it",
      appendPendingThreadMessages(asked, asked, [pending("queued")]),
      true,
      null,
    ],
    [
      "the newest assistant message, not an older one",
      [
        ...asked,
        delivered("follow-up", "user", RunId.make("run-2")),
        delivered("answer", "assistant", RunId.make("run-2")),
      ],
      true,
      "answer",
    ],
    [
      "nothing while a newer assistant message streams",
      [...asked, delivered("answer", "assistant", RunId.make("run-2"), true)],
      true,
      null,
    ],
  ])("gives %s", (_case, feed, waitsOnUser, expected) => {
    expect(deriveQuestionRoundMessageId(feed, waitsOnUser)).toBe(expected);
  });
});

describe("pending timeline messages", () => {
  it("keeps unchanged row identities while text streams and updates adjacent grouping", () => {
    const group = createThreadFeedGrouping();
    const [first, second, third] = appendPendingThreadMessages(
      [],
      [],
      [pending("first"), pending("second"), pending("third")],
    );
    if (first?.type !== "message" || second?.type !== "message" || third?.type !== "message") {
      throw new Error("Expected message rows");
    }
    const reply = {
      ...third,
      id: "reply",
      message: { ...third.message, role: "assistant" as const, text: "start" },
    };
    const initial = group([first, second, reply], {});
    const streamed = group(
      [first, second, { ...reply, message: { ...reply.message, text: "streamed" } }],
      {},
    );
    expect(streamed[0]).toBe(initial[0]);
    expect(streamed[1]).toBe(initial[1]);
    expect(streamed[2]).not.toBe(initial[2]);
    const appended = group([first, second, third, reply], {});
    expect(appended[0]).toBe(initial[0]);
    expect(appended[1]).not.toBe(initial[1]);
    expect(appended[1]?.userMessageGrouping.groupedWithNext).toBe(true);
    expect(appended[2]?.userMessageGrouping.groupedWithPrevious).toBe(true);
    const removed = group([first, second, reply], {});
    expect(removed[1]?.userMessageGrouping.groupedWithNext).toBe(false);
    const steer = {
      ...second,
      message: { ...second.message, inputIntent: "promoted_queued_to_steer" as const },
    };
    const singleSteer = group([first, steer], {});
    const steers = group(
      [{ ...first, message: { ...first.message, inputIntent: "steer" } }, steer],
      {},
    );
    expect(steers[1]?.userMessageGrouping.continuesSteer).toBe(true);
    expect(singleSteer[1]?.userMessageGrouping.continuesSteer).toBe(false);
    expect(steers[1]).not.toBe(singleSteer[1]);
  });

  it("moves the assistant footer when a later answer arrives in the same run", () => {
    const group = createThreadFeedGrouping();
    const [prompt] = appendPendingThreadMessages([], [], [pending("prompt")]);
    if (prompt?.type !== "message") throw new Error("Expected a prompt");
    const runId = RunId.make("run");
    const answer = (id: string) => ({
      type: "message" as const,
      id,
      createdAt: prompt.createdAt,
      message: { ...prompt.message, role: "assistant" as const, id: MessageId.make(id), runId },
    });
    const first = answer("first");
    const last = answer("last");
    const initial = group([prompt, first], {});
    const feed = [prompt, first, last];
    const appended = group(feed, {});
    expect(appended[0]).toBe(initial[0]);
    expect(appended[1]).not.toBe(initial[1]);
    expect(initial[1]?.terminalAssistant).toBe(true);
    expect(appended[1]?.terminalAssistant).toBe(false);
    expect(appended[2]?.terminalAssistant).toBe(true);

    const folded = group([prompt, first], { unfoldedFeed: feed });
    expect(folded[1]).toBe(appended[1]);
    const failed = group(feed, { failedRunIds: new Set([runId]) });
    expect(failed[1]).toBe(appended[1]);
    expect(failed[2]).not.toBe(appended[2]);
    expect(failed[2]?.failedRun).toBe(true);
  });

  it("keeps the assistant footer on the answer when an async message follows it", () => {
    const group = createThreadFeedGrouping();
    const [prompt] = appendPendingThreadMessages([], [], [pending("prompt")]);
    if (prompt?.type !== "message") throw new Error("Expected a prompt");
    const now = DateTime.makeUnsafe(prompt.createdAt);
    const reply = (id: string, delivery?: "async") => ({
      ...prompt,
      id,
      message: {
        ...prompt.message,
        role: "assistant" as const,
        id: MessageId.make(id),
        runId: RunId.make("run"),
        projectedItem: {
          position: 0,
          visibility: "local" as const,
          sourceThreadId: ThreadId.make("thread"),
          sourceItemId: TurnItemId.make(id),
          item: {
            id: TurnItemId.make(id),
            type: "assistant_message" as const,
            threadId: ThreadId.make("thread"),
            runId: RunId.make("run"),
            nodeId: null,
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: 1,
            messageId: MessageId.make(id),
            status: "completed" as const,
            title: null,
            text: id,
            streaming: false,
            startedAt: now,
            completedAt: now,
            updatedAt: now,
            ...(delivery ? { delivery } : {}),
          },
        },
      },
    });
    const rows = group([prompt, reply("answer"), reply("note", "async")], {});
    expect(rows.map((row) => row.terminalAssistant)).toEqual([false, true, false]);
  });

  it("gives the last reply to each prompt the footer when imported replies have no run", () => {
    const group = createThreadFeedGrouping();
    const [first, second] = appendPendingThreadMessages(
      [],
      [],
      [pending("first"), pending("second")],
    );
    if (first?.type !== "message" || second?.type !== "message") {
      throw new Error("Expected prompts");
    }
    const reply = (id: string) => ({
      type: "message" as const,
      id,
      createdAt: first.createdAt,
      message: {
        ...first.message,
        role: "assistant" as const,
        id: MessageId.make(id),
        runId: null,
      },
    });
    const rows = group(
      [first, reply("progress"), reply("first-answer"), second, reply("second-answer")],
      {},
    );
    expect(rows.filter((row) => row.terminalAssistant).map((row) => row.id)).toEqual([
      "first-answer",
      "second-answer",
    ]);
  });

  it("marks the synthetic creation prompt pending without duplicating it", () => {
    const queued = {
      ...pending("creation"),
      creation: {
        projectId: ProjectId.make("project"),
        workspaceMode: "local" as const,
        branch: "main",
        worktreePath: null,
      },
    };
    const [prompt] = appendPendingThreadMessages([], [], [queued]);
    if (!prompt) throw new Error("Expected prompt");
    const synthetic = { ...prompt, pendingMessage: undefined };
    const result = appendPendingThreadMessages([synthetic], [synthetic], [queued]);
    expect(result).toHaveLength(1);
    expect(result[0]?.pendingMessage).toEqual(queued);
    expect(result[0]?.acknowledged).toBe(false);

    const accepted = appendAcceptedThreadMessages([], [queued], queued);
    expect(accepted.map((entry) => entry.id)).toEqual([queued.messageId]);
    expect(accepted[0]?.pendingMessage).toBe(queued);
    expect(accepted[0]?.acknowledged).toBe(true);
  });

  it("keeps pending messages after newer agent activity in queue order", () => {
    const activity = {
      type: "thinking",
      runId: null,
      id: "thinking",
      createdAt: "2026-09-06T11:00:00.000Z",
    } as const;
    const entries = appendPendingThreadMessages(
      [activity],
      [],
      [pending("first"), pending("second")],
    );
    expect(entries.map((entry) => entry.id)).toEqual(["thinking", "first", "second"]);
    expect(entries[1]?.pendingMessage?.text).toBe("first");
  });

  it("reuses the message id and suppresses the pending copy when delivery appears", () => {
    const queued = pending("sent");
    const optimistic = appendPendingThreadMessages([], [], [queued])[0]!;
    const delivered = { ...optimistic, pendingMessage: undefined };
    expect(appendPendingThreadMessages([delivered], [delivered], [queued])).toEqual([delivered]);
    expect(appendPendingThreadMessages([], [delivered], [queued])).toEqual([]);
  });

  it("stops showing an acknowledged message once the thread catches up, even when the feed hides it", () => {
    // A rolled-back or cancelled queued run keeps its message in projection.messages
    // while its user_message item leaves the visible feed.
    const echoed = pending("rolled-back");
    // A bounded projection pages an applied message out; it must not come back as pending.
    const pagedOut = { ...pending("paged-out"), sequence: 40 };
    const waiting = { ...pending("waiting"), sequence: 50 };
    const shown = selectPendingAcknowledgedMessages([echoed, pagedOut, waiting], {
      threadKey: "env:thread",
      queuedMessages: [],
      sequence: 45,
      projectedMessages: [{ id: echoed.messageId }],
    });
    expect(shown).toEqual([waiting]);
    expect(appendPendingThreadMessages([], [], shown).map((entry) => entry.id)).toEqual([
      "waiting",
    ]);
  });
});
