import {
  CheckpointId,
  CheckpointScopeId,
  MessageId,
  NodeId,
  ProviderInstanceId,
  ProviderDriverKind,
  RunId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2TurnItem,
} from "@cocode/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  createWorkRowCopyCoordinator,
  formatItemCopyText,
  resolveWorkRowCopyText,
  buildThreadFeed,
  createThreadFeedCache,
  messageFoldRunId,
  deriveThreadFeedPresentation,
  type ThreadFeedLatestRun,
  type ThreadFeedEntry,
} from "./threadActivity";

const threadId = ThreadId.make("thread-1");
const sourceThreadId = ThreadId.make("thread-source");
const runId = RunId.make("run-1");

it("keeps historical plan detail accessible from its paged turn item", () => {
  const item = {
    ...base("historical-plan", "2026-08-29T00:00:00.000Z", 1),
    type: "proposed_plan",
    planId: "plan-historical",
    markdown: "Full historical plan text",
    streaming: false,
  } as OrchestrationV2TurnItem;

  const entries = buildThreadFeed([projected(item, 0)]);
  const activity = entries.flatMap((entry) =>
    entry.type === "activity-group" ? entry.activities : [],
  )[0];
  expect(activity?.detail).toBe("Full historical plan text");
  expect(activity?.getFullDetail()).toBe("Full historical plan text");
  expect(activity?.getCopyText()).toBe("Full historical plan text\n");
  expect(activity?.prominent).toBe(true);
  const presented = deriveThreadFeedPresentation(
    buildThreadFeed([
      projected(userMessage(), 0),
      projected(command(), 1),
      projected(item, 2),
      projected(assistantMessage(), 3),
    ]),
    null,
    new Set(),
  );
  expect(presented.map((entry) => entry.type)).toEqual([
    "message",
    "run-fold",
    "activity-group",
    "message",
  ]);
  expect(presented[2]).toMatchObject({ activities: [{ projectedItem: { item } }] });
});

function base(id: string, updatedAt: string, ordinal: number) {
  const timestamp = DateTime.makeUnsafe(updatedAt);
  return {
    id: TurnItemId.make(id),
    threadId,
    runId,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal,
    status: "completed" as const,
    title: null,
    startedAt: timestamp,
    completedAt: timestamp,
    updatedAt: timestamp,
  };
}

function projected(
  item: OrchestrationV2TurnItem,
  position: number,
  visibility: OrchestrationV2ProjectedTurnItem["visibility"] = "local",
): OrchestrationV2ProjectedTurnItem {
  return {
    position,
    visibility,
    sourceThreadId: visibility === "local" ? threadId : sourceThreadId,
    sourceItemId: item.id,
    item,
  };
}

function userMessage(updatedAt = "2026-06-20T00:00:01.000Z") {
  return {
    ...base("item-user", updatedAt, 0),
    type: "user_message" as const,
    messageId: MessageId.make("message-user"),
    createdBy: "user" as const,
    creationSource: "mobile" as const,
    inputIntent: "turn_start" as const,
    text: "Run checks",
    attachments: [],
  };
}

function command(updatedAt = "2026-06-20T00:00:02.000Z") {
  return {
    ...base("item-command", updatedAt, 1),
    type: "command_execution" as const,
    input: "vp check",
    output: "ok",
    exitCode: 0,
  };
}

function assistantMessage(updatedAt = "2026-06-20T00:00:03.000Z") {
  return {
    ...base("item-assistant", updatedAt, 2),
    type: "assistant_message" as const,
    messageId: MessageId.make("message-assistant"),
    text: "Done",
    streaming: false,
  };
}

describe("buildThreadFeed", () => {
  it("retains a full mid-turn message in the collapsed feed", () => {
    const sentMessage = "Draft:\n\n> Thanks, Thursday works.";
    const sent: OrchestrationV2TurnItem = {
      ...base("item-sent", "2026-06-20T00:00:02.500Z", 3),
      type: "dynamic_tool",
      toolName: "mcp__cocode__send_to_user",
      input: { message: sentMessage },
      output: { sentMessage },
    };
    const feed = buildThreadFeed([
      projected(userMessage(), 0),
      projected(command(), 1),
      projected(sent, 2),
      projected(assistantMessage(), 3),
    ]);
    const presented = deriveThreadFeedPresentation(feed, null, new Set());
    expect(presented.map((entry) => entry.type)).toEqual([
      "message",
      "run-fold",
      "sent-message",
      "message",
    ]);
    expect(presented[2]).toMatchObject({ runId, text: sentMessage });
  });

  it("folds each run of a provider-native subagent thread like a normal turn", () => {
    const runless = <T extends OrchestrationV2TurnItem>(item: T, id: string, ordinal: number) => ({
      ...item,
      id: TurnItemId.make(id),
      runId: null,
      ordinal,
    });
    const prompt = (id: string, ordinal: number, at: string) =>
      runless(
        { ...userMessage(at), messageId: MessageId.make(id), creationSource: "provider" as const },
        id,
        ordinal,
      );
    const answer = (id: string, ordinal: number, at: string) =>
      runless({ ...assistantMessage(at), messageId: MessageId.make(id) }, id, ordinal);
    const { exitCode: _exitCode, ...completedCommand } = command("2026-06-20T00:01:17.000Z");
    const feed = (resumeRunning: boolean) =>
      buildThreadFeed(
        [
          prompt("launch", 1, "2026-06-20T00:00:00.000Z"),
          runless(command("2026-06-20T00:00:04.000Z"), "launch-ls", 2),
          answer("launch-answer", 3, "2026-06-20T00:00:08.000Z"),
          prompt("resume", 4, "2026-06-20T00:01:12.000Z"),
          resumeRunning
            ? runless(
                { ...completedCommand, status: "running", completedAt: null, output: "" },
                "resume-ls",
                5,
              )
            : runless(command("2026-06-20T00:01:17.000Z"), "resume-ls", 5),
          ...(resumeRunning ? [] : [answer("resume-answer", 6, "2026-06-20T00:01:20.000Z")]),
        ].map((item, position) => projected(item, position)),
      );
    const shape = (entries: ReadonlyArray<ThreadFeedEntry>) =>
      entries.map((entry) =>
        entry.type === "run-fold"
          ? `fold:${entry.label}`
          : entry.type === "message"
            ? `${entry.message.role}:${entry.message.id}`
            : entry.type,
      );

    const settled = deriveThreadFeedPresentation(feed(false), null, new Set());
    expect(shape(settled)).toEqual([
      "user:launch",
      "fold:Worked for 8s",
      "assistant:launch-answer",
      "user:resume",
      "fold:Worked for 8s",
      "assistant:resume-answer",
    ]);
    const launchFold = settled.find((entry) => entry.type === "run-fold");
    if (launchFold?.type !== "run-fold") throw new Error("Expected the launch fold");
    expect(
      shape(deriveThreadFeedPresentation(feed(false), null, new Set([launchFold.runId]))),
    ).toEqual([
      "user:launch",
      "fold:Worked for 8s",
      "activity-group",
      "assistant:launch-answer",
      "user:resume",
      "fold:Worked for 8s",
      "assistant:resume-answer",
    ]);

    const working = deriveThreadFeedPresentation(
      feed(true),
      null,
      new Set(),
      new Set(),
      "2026-06-20T00:01:12.000Z",
      true,
    );
    expect(shape(working)).toEqual([
      "user:launch",
      "fold:Worked for 8s",
      "assistant:launch-answer",
      "user:resume",
      "fold:Working",
      "activity-group",
    ]);
    expect(working[4]).toMatchObject({
      id: settled[4]?.id,
      workingSince: "2026-06-20T00:01:12.000Z",
    });
  });

  it("does not show Thinking once the provider turn has ended or its reply is streaming", () => {
    const startedAt = "2026-04-01T00:00:01.000Z";
    const run = { runId, status: "running" as const, startedAt, completedAt: null };
    expect(
      deriveThreadFeedPresentation(
        [],
        { ...run, turnEnded: true },
        new Set(),
        new Set(),
        startedAt,
      ),
    ).toEqual([]);
    const streamingReply = buildThreadFeed([
      projected(userMessage(), 0),
      projected({ ...assistantMessage(), streaming: true }, 1),
    ]);
    expect(
      deriveThreadFeedPresentation(streamingReply, run, new Set(), new Set(), startedAt).map(
        (row) => row.type,
      ),
    ).toEqual(["message", "run-fold", "message"]);
  });
});

describe("subagent continued by a later turn", () => {
  const run2 = RunId.make("run-2");
  const at = (second: number) => `2026-10-09T10:00:${String(second).padStart(2, "0")}.000Z`;
  const item = (id: string, itemRunId: RunId, ordinal: number, second: number) => ({
    ...base(id, at(second), ordinal),
    runId: itemRunId,
  });
  const user = (id: string, itemRunId: RunId, ordinal: number, second: number) => ({
    ...item(id, itemRunId, ordinal, second),
    type: "user_message" as const,
    messageId: MessageId.make(id),
    createdBy: "user" as const,
    creationSource: "mobile" as const,
    inputIntent: "turn_start" as const,
    text: `Prompt ${id}`,
    attachments: [],
  });
  const assistant = (id: string, itemRunId: RunId, ordinal: number, second: number) => ({
    ...item(id, itemRunId, ordinal, second),
    type: "assistant_message" as const,
    messageId: MessageId.make(id),
    text: `Answer ${id}`,
    streaming: false,
  });
  const reasoning = (id: string, itemRunId: RunId, ordinal: number, second: number) => ({
    ...item(id, itemRunId, ordinal, second),
    type: "reasoning" as const,
    text: "Thinking",
    streaming: false,
  });
  const items: OrchestrationV2TurnItem[] = [
    user("prompt-1", runId, 1_000_001, 0),
    reasoning("reasoning-1", runId, 1_000_002, 1),
    {
      ...item("subagent", run2, 1_000_003, 2),
      type: "subagent",
      subagentId: NodeId.make("subagent"),
      origin: "provider_native",
      driver: ProviderDriverKind.make("claudeAgent"),
      providerInstanceId: ProviderInstanceId.make("claudeAgent"),
      childThreadId: null,
      prompt: "Research the bug",
      result: "Found it",
    },
    assistant("answer-1", runId, 1_000_004, 3),
    user("prompt-2", run2, 2_000_001, 30),
    reasoning("reasoning-2", run2, 2_000_002, 31),
    assistant("answer-2", run2, 2_000_003, 32),
    {
      ...item("send-message", run2, 2_000_004, 33),
      type: "dynamic_tool",
      toolName: "SendMessage",
      input: { to: "subagent" },
      output: "Sent",
    },
    assistant("closing-2", run2, 2_000_005, 41),
  ];

  it("keeps each turn's fold between its own prompt and answer", () => {
    const feed = buildThreadFeed(items.map((entry, index) => projected(entry, index)));
    const running = {
      runId: run2,
      status: "running" as const,
      startedAt: at(30),
      completedAt: null,
    };
    const cache = createThreadFeedCache();
    const live = deriveThreadFeedPresentation(
      feed,
      running,
      new Set(),
      new Set(),
      at(30),
      false,
      cache,
    );
    expect(live[3]?.id).toBe("prompt-2");
    expect(live[4]).toMatchObject({ id: `run-fold:${run2}`, workingSince: at(30) });
    expect(live.filter((entry) => entry.type === "run-fold")).toHaveLength(2);
    expect(
      deriveThreadFeedPresentation(feed, running, new Set(), new Set(), at(30), false, cache),
    ).toEqual(live);
    const ended = deriveThreadFeedPresentation(
      feed,
      { ...running, turnEnded: true },
      new Set(),
      new Set(),
      at(30),
      false,
      cache,
    );
    expect(
      ended.some((entry) => entry.type === "run-fold" && entry.workingSince !== undefined),
    ).toBe(false);
    const presented = deriveThreadFeedPresentation(
      feed,
      { runId: run2, status: "completed", startedAt: at(30), completedAt: at(41) },
      new Set(),
    );
    expect(presented.map((entry) => entry.id)).toEqual([
      "prompt-1",
      `run-fold:${runId}`,
      "answer-1",
      "prompt-2",
      `run-fold:${run2}`,
      "closing-2",
    ]);
  });
});

it("[control:sync-panel-wait] keeps the wait status unless the last visible group shows every active subagent", () => {
  const startedAt = "2026-06-20T00:00:01.000Z";
  const child = (id: string, ordinal: number): OrchestrationV2TurnItem => ({
    ...base(id, startedAt, ordinal),
    status: "running",
    completedAt: null,
    type: "subagent",
    subagentId: NodeId.make(id),
    origin: "provider_native",
    driver: ProviderDriverKind.make("codex"),
    providerInstanceId: ProviderInstanceId.make("codex"),
    childThreadId: null,
    prompt: "Check files",
    result: null,
  });
  const present = (
    split: boolean,
    toolCallVisibility: "showAll" | "zen" = "showAll",
    providerStartingLabel?: string,
  ) =>
    deriveThreadFeedPresentation(
      buildThreadFeed([
        projected(userMessage(), 0),
        projected(child("a", 1), 1),
        ...(split ? [projected(assistantMessage(), 2)] : []),
        projected(child("b", 3), 3),
      ]),
      {
        runId,
        status: "running",
        startedAt,
        completedAt: null,
        ...(providerStartingLabel ? { providerStartingLabel } : {}),
      },
      new Set(),
      new Set(),
      startedAt,
      false,
      undefined,
      { toolCallVisibility, revealedMessageId: null },
    );
  expect(present(true).at(-1)).toMatchObject({ type: "thinking", label: "Waiting on 2 subagents" });
  expect(present(false, "zen").at(-1)).toMatchObject({
    type: "thinking",
    label: "Waiting on 2 subagents",
  });
  expect(present(false, "showAll", "Starting Codex").at(-1)).toMatchObject({
    type: "thinking",
    providerStartingLabel: "Starting Codex",
  });
  expect(present(false).map((row) => row.type)).toEqual(["message", "activity-group", "run-fold"]);
});

it("[control:sync-command-ios] refreshes a cached command label when the host platform arrives", () => {
  const startedAt = "2026-06-20T00:00:01.000Z";
  const feed = buildThreadFeed([
    projected(userMessage(), 0),
    projected(
      { ...command(), input: "my\\tool --version", status: "running", completedAt: null },
      1,
    ),
  ]);
  const cache = createThreadFeedCache();
  const label = (windowsHost: boolean) => {
    const rows = deriveThreadFeedPresentation(
      feed,
      { runId, status: "running", startedAt, completedAt: null },
      new Set(),
      new Set(),
      startedAt,
      false,
      cache,
      { toolCallVisibility: "showAll", revealedMessageId: null, windowsHost },
    );
    return rows.flatMap((row) =>
      row.type === "activity-group" ? row.activities.map((item) => item.groupStandIn?.label) : [],
    );
  };
  expect(label(false)).toEqual(["Running mytool"]);
  expect(label(true)).toEqual(["Running tool"]);
  expect(label(false)).toEqual(["Running mytool"]);
});

it.each(
  (["provider_error", "usage_limit"] as const).flatMap((failureClass) =>
    (["completed", "running"] as const).map((toolStatus) => ({ failureClass, toolStatus })),
  ),
)(
  "[control:sync-fix-49837-mobile] keeps a $failureClass failure visible while preceding $toolStatus work collapses and reopens cleanly",
  ({ failureClass, toolStatus }) => {
    const at = "2026-06-20T00:00:04.000Z";
    const error: OrchestrationV2TurnItem = {
      ...base("failure", at, 3),
      type: "error",
      status: "failed",
      failure: {
        class: failureClass,
        message: "The provider stopped this turn.\nRetry later.",
        code: null,
        retryable: true,
      },
    };
    const firstCommand: OrchestrationV2TurnItem = {
      ...base("command", "2026-06-20T00:00:02.000Z", 1),
      type: "command_execution",
      input: "pwd",
      output: "",
      exitCode: 0,
    };
    const secondCommand: OrchestrationV2TurnItem = {
      ...base("command-2", "2026-06-20T00:00:03.000Z", 2),
      type: "command_execution",
      status: toolStatus,
      completedAt:
        toolStatus === "running" ? null : DateTime.makeUnsafe("2026-06-20T00:00:03.000Z"),
      input: "ls",
      output: "",
      ...(toolStatus === "completed" ? { exitCode: 0 } : {}),
    };
    const sourceFeed = buildThreadFeed([
      projected(userMessage(), 0),
      projected(firstCommand, 1),
      projected(secondCommand, 2),
      projected(error, 3),
    ]);
    const historicalFeed = deriveThreadFeedPresentation(
      sourceFeed,
      { runId: RunId.make("newer-run"), status: "completed", startedAt: at, completedAt: at },
      new Set(),
    );
    const whileWorking = deriveThreadFeedPresentation(
      sourceFeed,
      { runId: RunId.make("newer-run"), status: "running", startedAt: at, completedAt: null },
      new Set(),
    );
    for (const entry of historicalFeed) {
      expect(whileWorking.find((row) => row.id === entry.id)).toBe(entry);
    }

    const latestFailedRun = { runId, status: "failed" as const, startedAt: at, completedAt: at };
    const latestFeed = deriveThreadFeedPresentation(sourceFeed, latestFailedRun, new Set());
    for (const collapsedFeed of [historicalFeed, latestFeed]) {
      expect(collapsedFeed.find((entry) => entry.type === "run-fold")).toMatchObject({
        runId,
        expanded: false,
      });
      expect(collapsedFeed.find((entry) => entry.type === "work-toggle")).toBeUndefined();
      const activities = collapsedFeed.flatMap((entry) =>
        entry.type === "activity-group" ? entry.activities : [],
      );
      expect(activities.map((activity) => activity.projectedItem.item.id)).toEqual(["failure"]);
      expect(activities.at(-1)).toMatchObject({
        detail: error.failure.message,
        createdAt: at,
        canExpand: false,
        prominent: true,
      });
    }

    const expanded = deriveThreadFeedPresentation(sourceFeed, latestFailedRun, new Set([runId]));
    expect(expanded.find((entry) => entry.type === "run-fold")).toMatchObject({
      runId,
      expanded: true,
    });
    const workToggle = expanded.find((entry) => entry.type === "work-toggle");
    expect(workToggle).toMatchObject({
      hiddenCount: 2,
      expanded: false,
    });
    expect(
      expanded.flatMap((entry) =>
        entry.type === "activity-group"
          ? entry.activities.map((activity) => activity.projectedItem.item.id)
          : [],
      ),
    ).toEqual(["failure"]);

    const expandedTools = deriveThreadFeedPresentation(
      sourceFeed,
      latestFailedRun,
      new Set([runId]),
      new Set(workToggle ? [workToggle.groupId] : []),
    );
    expect(
      expandedTools.flatMap((entry) =>
        entry.type === "activity-group"
          ? entry.activities.map((activity) => activity.projectedItem.item.id)
          : [],
      ),
    ).toEqual(["command", "command-2", "failure"]);
  },
);

it.each(
  (
    [
      ["failed"],
      ["running"],
      ["running", "running"],
      ["failed", "failed"],
      ["failed", "running"],
      ["completed", "failed"],
      ["failed", "completed"],
      ["completed", "running"],
      ["running", "completed"],
      ["completed", "completed"],
      ["failed", "completed", "completed"],
    ] as const
  ).map((statuses) => ({ statuses })),
)(
  "[control:sync-fix-49837-mobiletail] keeps trailing $statuses tools after the final reply visible while preceding work collapses",
  ({ statuses }) => {
    const at = "2026-06-20T00:00:05.000Z";
    const precedingCommand: OrchestrationV2TurnItem = {
      ...base("command-before", "2026-06-20T00:00:02.000Z", 1),
      type: "command_execution",
      input: "pwd",
      output: "",
      exitCode: 0,
    };
    const reply = assistantMessage("2026-06-20T00:00:03.000Z");
    const trailingFailedCommand: OrchestrationV2TurnItem = {
      ...base("command-after-failed", "2026-06-20T00:00:04.000Z", 3),
      type: "command_execution",
      status: "failed",
      input: "false",
      output: "exit status 1",
      exitCode: 1,
    };
    const error: OrchestrationV2TurnItem = {
      ...base("failure", at, statuses.length + 3),
      type: "error",
      status: "failed",
      failure: {
        class: "provider_error",
        message: "The provider stopped this turn.",
        code: null,
        retryable: true,
      },
    };
    const trailingCommands = statuses.map((status, index): OrchestrationV2TurnItem => ({
      ...trailingFailedCommand,
      id: TurnItemId.make(`trailing-${index}`),
      ordinal: index + 3,
      status,
      input: status === "failed" ? "false" : "pwd",
      output: status === "failed" ? "exit status 1" : "",
      exitCode: status === "running" ? undefined : status === "failed" ? 1 : 0,
      completedAt: status === "running" ? null : trailingFailedCommand.completedAt,
    }));
    const sourceFeed = buildThreadFeed([
      projected(userMessage(), 0),
      projected(precedingCommand, 1),
      projected(reply, 2),
      ...trailingCommands.map((item, index) => projected(item, index + 3)),
      projected(error, statuses.length + 3),
    ]);
    const hasCollapsibleCompletedPair = statuses.some(
      (status, index) => status === "completed" && statuses[index + 1] === "completed",
    );
    const nonCompletedIds = trailingCommands
      .filter((item) => item.status !== "completed")
      .map((item) => item.id);
    for (const latestRun of [
      { runId, status: "failed" as const, startedAt: "2026-06-20T00:00:01.000Z", completedAt: at },
      {
        runId: RunId.make("newer-run"),
        status: "completed" as const,
        startedAt: at,
        completedAt: at,
      },
    ]) {
      const feed = deriveThreadFeedPresentation(sourceFeed, latestRun, new Set());
      expect(feed.some((entry) => entry.type === "run-fold")).toBe(true);
      expect(feed.some((entry) => entry.type === "work-toggle")).toBe(false);
      const visibleGroups = (rows: ReadonlyArray<ThreadFeedEntry>) =>
        rows.flatMap((entry) =>
          entry.type === "activity-group"
            ? [entry.activities.map((activity) => activity.projectedItem.item.id)]
            : [],
        );
      const visibleIds = (rows: ReadonlyArray<ThreadFeedEntry>) => visibleGroups(rows).flat();
      expect(visibleGroups(feed)).toEqual([...nonCompletedIds.map((id) => [id]), ["failure"]]);
      const expanded = deriveThreadFeedPresentation(sourceFeed, latestRun, new Set([runId]));
      const workToggle = expanded.find((entry) => entry.type === "work-toggle");
      if (hasCollapsibleCompletedPair) {
        expect(workToggle).toMatchObject({ hiddenCount: 2, expanded: false });
        for (const id of nonCompletedIds) {
          expect(visibleGroups(expanded)).toContainEqual([id]);
        }
      } else {
        expect(workToggle).toBeUndefined();
        expect(visibleGroups(expanded)).toEqual([
          ["command-before"],
          ...trailingCommands.map((item) => [item.id]),
          ["failure"],
        ]);
      }
      const expandedTools = deriveThreadFeedPresentation(
        sourceFeed,
        latestRun,
        new Set([runId]),
        new Set(workToggle ? [workToggle.groupId] : []),
      );
      expect(visibleIds(expandedTools)).toEqual([
        "command-before",
        ...trailingCommands.map((item) => item.id),
        "failure",
      ]);
    }
  },
);

it("[control:sync-fix-49837-reasoning] settles superseded reasoning before splitting a settled trailing activity group", () => {
  const at = "2026-06-20T00:00:06.000Z";
  const trailingReasoning: OrchestrationV2TurnItem = {
    ...base("trailing-reasoning", "2026-06-20T00:00:04.000Z", 2),
    type: "reasoning",
    status: "running",
    completedAt: null,
    text: "Checking the output before finishing.",
    streaming: true,
  };
  const trailingCommand: OrchestrationV2TurnItem = {
    ...base("trailing-command", "2026-06-20T00:00:05.000Z", 3),
    type: "command_execution",
    status: "completed",
    input: "pwd",
    output: "",
    exitCode: 0,
  };
  const sourceFeed = buildThreadFeed([
    projected(userMessage(), 0),
    projected(assistantMessage("2026-06-20T00:00:03.000Z"), 1),
    projected(trailingReasoning, 2),
    projected(trailingCommand, 3),
  ]);
  const latestRun = {
    runId,
    status: "failed" as const,
    startedAt: "2026-06-20T00:00:01.000Z",
    completedAt: at,
  };
  const collapsed = deriveThreadFeedPresentation(sourceFeed, latestRun, new Set());
  expect(collapsed.some((entry) => entry.type === "run-fold")).toBe(true);
  expect(collapsed.some((entry) => entry.type === "activity-group")).toBe(false);

  const expanded = deriveThreadFeedPresentation(sourceFeed, latestRun, new Set([runId]));
  expect(expanded.filter((entry) => entry.type === "work-toggle")).toMatchObject([
    { hiddenCount: 2, expanded: false },
  ]);
});

it.each(["cancelled", "interrupted"] as const)(
  "[control:sync-fix-52794-mobile] counts %s tool time after a newer turn starts",
  (status) => {
    const at = "2026-06-20T00:00:04.000Z";
    const feed = buildThreadFeed([
      projected(userMessage(), 0),
      projected({ ...command(), status, completedAt: DateTime.makeUnsafe(at) }, 1),
      ...(status === "cancelled"
        ? []
        : [
            projected(
              {
                ...base("interrupt", at, 2),
                type: "run_interrupt_result",
                status: "interrupted",
                message: "Stopped by user",
              },
              2,
            ),
          ]),
    ]);
    const rows = deriveThreadFeedPresentation(
      feed,
      { runId: RunId.make("newer"), status: "completed", startedAt: at, completedAt: at },
      new Set(),
    );
    expect(rows.find((row) => row.type === "run-fold")).toMatchObject({
      runId,
      label: status === "cancelled" ? "Worked for 3s" : "You stopped after 3s",
    });
  },
);

it("[control:sync-fix-53157-mobile] folds settled subagent wakes into the response that launched them", () => {
  const at = (second: number) => `2026-06-20T00:00:${String(second).padStart(2, "0")}.000Z`;
  const inRun = (run: string, item: OrchestrationV2TurnItem) => ({
    ...item,
    runId: RunId.make(run),
  });
  const reply = (id: string, run: string, second: number, ordinal: number) =>
    inRun(run, {
      ...assistantMessage(at(second)),
      ...base(id, at(second), ordinal),
      messageId: MessageId.make(id),
    });
  const wake = (id: string, run: string, second: number, ordinal: number) =>
    inRun(run, {
      ...base(id, at(second), ordinal),
      type: "notification",
      source: { kind: "delegated_task", taskIds: [NodeId.make(id)] },
      outcome: "completed",
      summary: "Subagent finished",
    });
  const feedFor = (intervening: OrchestrationV2TurnItem[] = []) =>
    buildThreadFeed(
      [
        userMessage(at(1)),
        command(at(2)),
        ...["wake-a", "wake-b"].map((id, index): OrchestrationV2TurnItem => ({
          ...base(`child-${id}`, at(2), index + 2),
          type: "subagent",
          subagentId: NodeId.make(id),
          origin: "app_owned",
          driver: ProviderDriverKind.make("codex"),
          providerInstanceId: ProviderInstanceId.make("codex"),
          childThreadId: ThreadId.make(`thread-${id}`),
          prompt: id,
          result: null,
        })),
        reply("launched", "run-1", 3, 4),
        wake("wake-a", "wake-a", 10, 5),
        inRun("wake-a", {
          ...base("command-notice", at(10), 6),
          type: "notification",
          source: { kind: "command" },
          outcome: "completed",
          summary: "Command finished",
        }),
        reply("ack-a", "wake-a", 11, 7),
        ...intervening,
        wake("wake-b", "wake-b", 20, 10),
        reply("final", "wake-b", 21, 11),
      ].map((item, index) => projected(item, index)),
    );
  const feed = feedFor();
  const latestRun = (status: "running" | "completed") => ({
    runId: RunId.make("wake-b"),
    status,
    startedAt: at(20),
    completedAt: status === "completed" ? at(21) : null,
  });
  const rowIds = (status: "running" | "completed", expanded: ReadonlySet<RunId> = new Set()) =>
    deriveThreadFeedPresentation(
      feed,
      latestRun(status),
      expanded,
      new Set(),
      status === "running" ? at(20) : null,
    ).map((entry) => entry.id);

  const settled = rowIds("completed");
  const ack = feed.find((entry) => entry.type === "message" && entry.message.id === "ack-a");
  if (!ack) throw new Error("Missing reply");
  const presented = deriveThreadFeedPresentation(feed, latestRun("completed"), new Set());
  expect(messageFoldRunId(feed, ack.id, presented)).toBe(runId);
  expect(settled.filter((id) => id.startsWith("run-fold:"))).toEqual(["run-fold:run-1"]);
  expect(settled.some((id) => id.includes("final"))).toBe(true);
  expect(settled.some((id) => id.includes("command-notice"))).toBe(true);
  for (const hidden of ["launched", "ack-a", "item-command", "wake-a", "wake-b"]) {
    expect(settled.some((id) => id.includes(hidden))).toBe(false);
  }
  expect(
    deriveThreadFeedPresentation(feed, latestRun("completed"), new Set()).find(
      (entry) => entry.id === "run-fold:run-1",
    ),
  ).toMatchObject({ label: "Worked for 20s" });
  const expanded = rowIds("completed", new Set([runId]));
  for (const shown of ["launched", "ack-a", "wake-a", "wake-b", "final"]) {
    expect(expanded.some((id) => id.includes(shown))).toBe(true);
  }
  const running = rowIds("running");
  expect(running.some((id) => id.includes("wake-b"))).toBe(true);
  expect(running.some((id) => id.includes("launched"))).toBe(false);
  expect(running.some((id) => id.includes("ack-a"))).toBe(true);

  const separated = feedFor([
    inRun("other", {
      ...userMessage(at(12)),
      ...base("question", at(12), 8),
      messageId: MessageId.make("question"),
    }),
    reply("unrelated", "other", 13, 9),
  ]);
  const rows = deriveThreadFeedPresentation(separated, latestRun("completed"), new Set());
  expect(rows.some((row) => row.id.includes("unrelated"))).toBe(true);
  expect(rows.some((row) => row.id.includes("final"))).toBe(true);
});

it("[control:sync-fix-48506-count] marks compacted reasoning as expandable detail-fetch and preserves checkpoint changed-file counts", () => {
  const at = "2026-06-20T00:00:02.000Z";
  const reasoning: OrchestrationV2TurnItem = {
    ...base("compacted-reasoning", at, 1),
    type: "reasoning",
    text: "Single-line reasoning preview…",
    textOmitted: true,
    streaming: false,
  };
  const checkpointMany: OrchestrationV2TurnItem = {
    ...base("compacted-checkpoint-many", at, 2),
    type: "checkpoint",
    checkpointId: CheckpointId.make("cp-many"),
    scopeId: CheckpointScopeId.make("scope-1"),
    files: [],
    filesTotal: { count: 40, additions: 210, deletions: 45 },
    filesOmitted: true,
  };
  const checkpointOne: OrchestrationV2TurnItem = {
    ...base("compacted-checkpoint-one", at, 3),
    type: "checkpoint",
    checkpointId: CheckpointId.make("cp-one"),
    scopeId: CheckpointScopeId.make("scope-1"),
    files: [],
    filesTotal: { count: 1, additions: 4, deletions: 1 },
    filesOmitted: true,
  };
  const checkpointSingleFile: OrchestrationV2TurnItem = {
    ...base("full-checkpoint-one", at, 4),
    type: "checkpoint",
    checkpointId: CheckpointId.make("cp-single"),
    scopeId: CheckpointScopeId.make("scope-1"),
    files: [{ path: "src/only.ts", kind: "modified", additions: 4, deletions: 1 }],
  };

  const fullReasoning: OrchestrationV2TurnItem = {
    ...base("compacted-reasoning", at, 1),
    type: "reasoning",
    text: "Full fetched reasoning text across multiple lines.\nSecond line.",
    streaming: false,
  };

  const feed = buildThreadFeed([projected(reasoning, 0)]);
  const reasoningRow = feed.flatMap((row) =>
    row.type === "activity-group" ? row.activities : [],
  )[0];
  expect(reasoningRow).toMatchObject({
    canExpand: true,
    fetchesDetail: true,
    detail: "Single-line reasoning preview…",
  });
  expect(formatItemCopyText(projected(reasoning, 0), fullReasoning)).toContain(fullReasoning.text);
  expect(formatItemCopyText(projected(checkpointMany, 1), checkpointMany)).toContain(
    "40 changed files",
  );
  expect(formatItemCopyText(projected(checkpointOne, 2), checkpointOne)).toContain(
    "1 changed file",
  );
  expect(formatItemCopyText(projected(checkpointSingleFile, 3), checkpointSingleFile)).toContain(
    "src/only.ts",
  );
});

it("[control:sync-fix-48506-copy] fetches full detail on unexpanded long-press copy for compacted reasoning and subagent items and falls back cleanly on failure or abort", async () => {
  const at = "2026-06-20T00:00:02.000Z";
  const compactedReasoning: OrchestrationV2TurnItem = {
    ...base("compacted-reasoning-copy", at, 1),
    type: "reasoning",
    text: "Short reasoning preview…",
    textOmitted: true,
    streaming: false,
  };
  const fullReasoning: OrchestrationV2TurnItem = {
    ...base("compacted-reasoning-copy", at, 1),
    type: "reasoning",
    text: "Complete uncompacted reasoning body.\nWith every line preserved.",
    streaming: false,
  };
  const compactedSubagent: OrchestrationV2TurnItem = {
    ...base("compacted-subagent-copy", at, 2),
    type: "subagent",
    subagentId: NodeId.make("node:subagent-copy"),
    origin: "app_owned",
    driver: ProviderDriverKind.make("codex"),
    providerInstanceId: ProviderInstanceId.make("codex"),
    childThreadId: null,
    title: "Audit cache",
    prompt: "",
    promptOmitted: true,
    result: "Preview result…",
    resultOmitted: true,
  };
  const {
    promptOmitted: _promptOmitted,
    resultOmitted: _resultOmitted,
    ...subagentBase
  } = compactedSubagent;
  const fullSubagent: OrchestrationV2TurnItem = {
    ...subagentBase,
    prompt: "Audit the full cache invalidation path across every worker.",
    result: "Full subagent report with every file and finding included.",
  };
  const plainReasoning: OrchestrationV2TurnItem = {
    ...base("plain-reasoning-copy", at, 3),
    type: "reasoning",
    text: "Short uncompacted thought.",
    streaming: false,
  };

  const rows = buildThreadFeed([
    projected(compactedReasoning, 0),
    projected(compactedSubagent, 1),
    projected(plainReasoning, 2),
  ]).flatMap((entry) => (entry.type === "activity-group" ? entry.activities : []));
  const [reasoningRow, subagentRow, plainRow] = rows;
  if (!reasoningRow || !subagentRow || !plainRow) throw new Error("Missing copy rows");
  expect(reasoningRow?.fetchesDetail).toBe(true);
  expect(subagentRow?.fetchesDetail).toBe(true);
  expect(plainRow?.fetchesDetail).toBe(false);

  const fetchReasoning = vi.fn(async () => fullReasoning);
  const copiedReasoning = await resolveWorkRowCopyText({
    row: reasoningRow,
    fetchedItem: null,
    isRead: false,
    fetchTurnItem: fetchReasoning,
  });
  expect(fetchReasoning).toHaveBeenCalledWith(
    {
      threadId: reasoningRow.projectedItem.sourceThreadId,
      itemId: reasoningRow.projectedItem.sourceItemId,
      revision: at,
    },
    expect.any(AbortSignal),
  );
  expect(copiedReasoning).toContain(fullReasoning.text);
  expect(copiedReasoning).not.toContain("Short reasoning preview…");

  const fetchSubagent = vi.fn(async () => fullSubagent);
  const copiedSubagent = await resolveWorkRowCopyText({
    row: subagentRow,
    fetchedItem: null,
    isRead: false,
    fetchTurnItem: fetchSubagent,
  });
  expect(fetchSubagent).toHaveBeenCalledWith(
    {
      threadId: subagentRow.projectedItem.sourceThreadId,
      itemId: subagentRow.projectedItem.sourceItemId,
      revision: at,
    },
    expect.any(AbortSignal),
  );
  expect(copiedSubagent).toContain(fullSubagent.prompt);
  expect(copiedSubagent).toContain(fullSubagent.result);

  const fallbackUnavailable = await resolveWorkRowCopyText({
    row: reasoningRow,
    fetchedItem: null,
    isRead: false,
    fetchTurnItem: async () => null,
  });
  expect(fallbackUnavailable).toBe(reasoningRow.getCopyText());

  const fallbackOfflineError = await resolveWorkRowCopyText({
    row: reasoningRow,
    fetchedItem: null,
    isRead: false,
    fetchTurnItem: async () => {
      throw new Error("offline");
    },
  });
  expect(fallbackOfflineError).toBe(reasoningRow.getCopyText());

  const unusedFetch = vi.fn(async () => fullReasoning);
  expect(
    await resolveWorkRowCopyText({
      row: reasoningRow,
      fetchedItem: fullReasoning,
      isRead: false,
      fetchTurnItem: unusedFetch,
    }),
  ).toContain(fullReasoning.text);
  expect(
    await resolveWorkRowCopyText({
      row: plainRow,
      fetchedItem: null,
      isRead: false,
      fetchTurnItem: unusedFetch,
    }),
  ).toBe(plainRow.getCopyText());
  expect(unusedFetch).not.toHaveBeenCalled();

  const abortController = new AbortController();
  const pendingCopy = resolveWorkRowCopyText({
    row: reasoningRow,
    fetchedItem: null,
    isRead: false,
    signal: abortController.signal,
    fetchTurnItem: async (_request, signal) =>
      new Promise<OrchestrationV2TurnItem | null>((resolve) => {
        signal.addEventListener("abort", () => resolve(null), { once: true });
      }),
  });
  abortController.abort();
  expect(await pendingCopy).toBeNull();
});

describe("createWorkRowCopyCoordinator", () => {
  function buildCopyRows() {
    const at = "2026-06-20T00:00:02.000Z";
    const compactedA: OrchestrationV2TurnItem = {
      ...base("compacted-row-a", at, 1),
      type: "reasoning",
      text: "Preview A…",
      textOmitted: true,
      streaming: false,
    };
    const fullA: OrchestrationV2TurnItem = {
      ...base("compacted-row-a", at, 1),
      type: "reasoning",
      text: "Full detail body for row A.",
      streaming: false,
    };
    const compactedB: OrchestrationV2TurnItem = {
      ...base("compacted-row-b", at, 2),
      type: "reasoning",
      text: "Preview B…",
      textOmitted: true,
      streaming: false,
    };
    const fullB: OrchestrationV2TurnItem = {
      ...base("compacted-row-b", at, 2),
      type: "reasoning",
      text: "Full detail body for row B.",
      streaming: false,
    };
    const plainB: OrchestrationV2TurnItem = {
      ...base("plain-row-b", at, 3),
      type: "reasoning",
      text: "Uncompacted row B text.",
      streaming: false,
    };
    const [rowA, rowBAsync, rowBSync] = buildThreadFeed([
      projected(compactedA, 0),
      projected(compactedB, 1),
      projected(plainB, 2),
    ]).flatMap((entry) => (entry.type === "activity-group" ? entry.activities : []));
    if (!rowA || !rowBAsync || !rowBSync) throw new Error("Missing copy rows");
    return { rowA, rowBAsync, rowBSync, fullA, fullB };
  }

  it("[control:sync-fix-48506-sync] aborts row A and ignores its late resolution after a newer synchronous copy of row B completes", async () => {
    const { rowA, rowBSync, fullA } = buildCopyRows();
    const coordinator = createWorkRowCopyCoordinator();
    const deferredA = Promise.withResolvers<OrchestrationV2TurnItem | null>();
    let signalA: AbortSignal | undefined;

    let clipboard: string | null = null;
    let copiedRowId: string | null = null;
    const onCopy = vi.fn((rowId: string, value: string) => {
      copiedRowId = rowId;
      clipboard = value;
    });

    const copyA = coordinator.copy({
      row: rowA,
      fetchedItem: null,
      isRead: false,
      onCopy,
      fetchTurnItem: async (_request, signal) => {
        signalA = signal;
        return deferredA.promise;
      },
    });
    expect(signalA?.aborted).toBe(false);
    expect(onCopy).not.toHaveBeenCalled();

    const copyB = coordinator.copy({
      row: rowBSync,
      fetchedItem: null,
      isRead: false,
      onCopy,
      fetchTurnItem: vi.fn(async () => null),
    });

    expect(signalA?.aborted).toBe(true);
    expect(copiedRowId).toBe(rowBSync.id);
    expect(clipboard).toBe(rowBSync.getCopyText());
    await copyB;

    deferredA.resolve(fullA);
    await copyA;

    expect(onCopy).toHaveBeenCalledTimes(1);
    expect(copiedRowId).toBe(rowBSync.id);
    expect(clipboard).toBe(rowBSync.getCopyText());
  });

  it("[control:sync-fix-48506-async] ignores a slow detail fetch for row A that resolves after a newer async copy of row B starts or completes", async () => {
    const { rowA, rowBAsync, fullA, fullB } = buildCopyRows();
    const coordinator = createWorkRowCopyCoordinator();
    const deferredA = Promise.withResolvers<OrchestrationV2TurnItem | null>();
    const deferredB = Promise.withResolvers<OrchestrationV2TurnItem | null>();
    let signalA: AbortSignal | undefined;
    let signalB: AbortSignal | undefined;

    let clipboard: string | null = null;
    let copiedRowId: string | null = null;
    const onCopy = vi.fn((rowId: string, value: string) => {
      copiedRowId = rowId;
      clipboard = value;
    });

    const copyA = coordinator.copy({
      row: rowA,
      fetchedItem: null,
      isRead: false,
      onCopy,
      fetchTurnItem: async (_request, signal) => {
        signalA = signal;
        return deferredA.promise;
      },
    });
    const copyB = coordinator.copy({
      row: rowBAsync,
      fetchedItem: null,
      isRead: false,
      onCopy,
      fetchTurnItem: async (_request, signal) => {
        signalB = signal;
        return deferredB.promise;
      },
    });

    expect(signalA?.aborted).toBe(true);
    expect(signalB?.aborted).toBe(false);

    deferredB.resolve(fullB);
    await copyB;
    expect(copiedRowId).toBe(rowBAsync.id);
    expect(clipboard).toContain(fullB.text);

    deferredA.resolve(fullA);
    await copyA;
    expect(onCopy).toHaveBeenCalledTimes(1);
    expect(copiedRowId).toBe(rowBAsync.id);
    expect(clipboard).toContain(fullB.text);

    const deferredA2 = Promise.withResolvers<OrchestrationV2TurnItem | null>();
    const deferredB2 = Promise.withResolvers<OrchestrationV2TurnItem | null>();
    const copyA2 = coordinator.copy({
      row: rowA,
      fetchedItem: null,
      isRead: false,
      onCopy,
      fetchTurnItem: async () => deferredA2.promise,
    });
    const copyB2 = coordinator.copy({
      row: rowBAsync,
      fetchedItem: null,
      isRead: false,
      onCopy,
      fetchTurnItem: async () => deferredB2.promise,
    });

    deferredA2.resolve(fullA);
    await copyA2;
    expect(onCopy).toHaveBeenCalledTimes(1);
    expect(copiedRowId).toBe(rowBAsync.id);
    expect(clipboard).toContain(fullB.text);

    deferredB2.resolve(fullB);
    await copyB2;
    expect(onCopy).toHaveBeenCalledTimes(2);
    expect(copiedRowId).toBe(rowBAsync.id);
    expect(clipboard).toContain(fullB.text);
  });

  it("[control:sync-fix-48506-late] drops an already-resolved fetch for row A when row B starts before A's continuation runs, and cancels cleanly on feed teardown", async () => {
    const { rowA, rowBSync, fullA } = buildCopyRows();
    const coordinator = createWorkRowCopyCoordinator();
    const deferredA = Promise.withResolvers<OrchestrationV2TurnItem | null>();

    let clipboard: string | null = null;
    let copiedRowId: string | null = null;
    const onCopy = vi.fn((rowId: string, value: string) => {
      copiedRowId = rowId;
      clipboard = value;
    });

    const copyA = coordinator.copy({
      row: rowA,
      fetchedItem: null,
      isRead: false,
      onCopy,
      fetchTurnItem: () => deferredA.promise,
    });

    deferredA.resolve(fullA);
    await Promise.resolve();
    const copyB = coordinator.copy({
      row: rowBSync,
      fetchedItem: null,
      isRead: false,
      onCopy,
      fetchTurnItem: vi.fn(async () => null),
    });

    await Promise.all([copyA, copyB]);
    expect(onCopy).toHaveBeenCalledTimes(1);
    expect(copiedRowId).toBe(rowBSync.id);
    expect(clipboard).toBe(rowBSync.getCopyText());

    const deferredAfterCancel = Promise.withResolvers<OrchestrationV2TurnItem | null>();
    let cancelSignal: AbortSignal | undefined;
    const copyC = coordinator.copy({
      row: rowA,
      fetchedItem: null,
      isRead: false,
      onCopy,
      fetchTurnItem: async (_request, signal) => {
        cancelSignal = signal;
        return deferredAfterCancel.promise;
      },
    });
    coordinator.cancel();
    expect(cancelSignal?.aborted).toBe(true);
    deferredAfterCancel.resolve(fullA);
    await copyC;
    expect(onCopy).toHaveBeenCalledTimes(1);
  });

  it("[control:sync-fix-48506-newer] prevents a slow work-row copy from overwriting a newer non-work-row clipboard action", async () => {
    const { rowA, fullA } = buildCopyRows();
    const coordinator = createWorkRowCopyCoordinator();

    let clipboard: string | null = null;
    const commitCopy = vi.fn((_rowId: string, value: string) => {
      coordinator.cancel();
      clipboard = value;
    });
    const copyOtherClipboardAction = (value: string) => {
      coordinator.cancel();
      clipboard = value;
    };

    const deferredInFlight = Promise.withResolvers<OrchestrationV2TurnItem | null>();
    let inFlightSignal: AbortSignal | undefined;
    const pendingInFlight = coordinator.copy({
      row: rowA,
      fetchedItem: null,
      isRead: false,
      onCopy: commitCopy,
      fetchTurnItem: async (_request, signal) => {
        inFlightSignal = signal;
        return deferredInFlight.promise;
      },
    });
    expect(inFlightSignal?.aborted).toBe(false);

    copyOtherClipboardAction("$review-skill");
    expect(inFlightSignal?.aborted).toBe(true);

    deferredInFlight.resolve(fullA);
    await pendingInFlight;
    expect(commitCopy).not.toHaveBeenCalled();
    expect(clipboard).toBe("$review-skill");

    const deferredQueued = Promise.withResolvers<OrchestrationV2TurnItem | null>();
    const pendingQueued = coordinator.copy({
      row: rowA,
      fetchedItem: null,
      isRead: false,
      onCopy: commitCopy,
      fetchTurnItem: () => deferredQueued.promise,
    });
    deferredQueued.resolve(fullA);
    await Promise.resolve();
    copyOtherClipboardAction("https://code.comonad.co.uk/thread/123");
    await pendingQueued;
    expect(commitCopy).not.toHaveBeenCalled();
    expect(clipboard).toBe("https://code.comonad.co.uk/thread/123");

    const deferredNext = Promise.withResolvers<OrchestrationV2TurnItem | null>();
    const pendingNext = coordinator.copy({
      row: rowA,
      fetchedItem: null,
      isRead: false,
      onCopy: commitCopy,
      fetchTurnItem: async () => deferredNext.promise,
    });
    deferredNext.resolve(fullA);
    await pendingNext;
    expect(commitCopy).toHaveBeenCalledTimes(1);
    expect(clipboard).toContain(fullA.text);
  });

  it("[control:sync-fix-48506-screens] cancels another screen's pending work-row copy via shared clipboard-start notifications without cancelling itself", async () => {
    const { rowA, rowBAsync, rowBSync, fullA, fullB } = buildCopyRows();
    const clipboardListeners = new Set<() => void>();
    const notifyClipboardWriteStart = () => {
      for (const listener of clipboardListeners) {
        listener();
      }
    };
    const subscribeClipboardWriteStart = (listener: () => void) => {
      clipboardListeners.add(listener);
      return () => {
        clipboardListeners.delete(listener);
      };
    };

    const coordinatorA = createWorkRowCopyCoordinator({ onCopyStart: notifyClipboardWriteStart });
    const coordinatorB = createWorkRowCopyCoordinator({ onCopyStart: notifyClipboardWriteStart });
    const unsubA = subscribeClipboardWriteStart(() => coordinatorA.cancel());
    const unsubB = subscribeClipboardWriteStart(() => coordinatorB.cancel());

    let clipboard: string | null = null;
    const onCopyA = vi.fn((_rowId: string, value: string) => {
      notifyClipboardWriteStart();
      clipboard = value;
    });
    const onCopyB = vi.fn((_rowId: string, value: string) => {
      notifyClipboardWriteStart();
      clipboard = value;
    });

    try {
      const deferredA = Promise.withResolvers<OrchestrationV2TurnItem | null>();
      const deferredB = Promise.withResolvers<OrchestrationV2TurnItem | null>();
      let signalA: AbortSignal | undefined;
      let signalB: AbortSignal | undefined;

      const copyA = coordinatorA.copy({
        row: rowA,
        fetchedItem: null,
        isRead: false,
        onCopy: onCopyA,
        fetchTurnItem: async (_request, signal) => {
          signalA = signal;
          return deferredA.promise;
        },
      });
      expect(signalA?.aborted).toBe(false);

      const copyB = coordinatorB.copy({
        row: rowBAsync,
        fetchedItem: null,
        isRead: false,
        onCopy: onCopyB,
        fetchTurnItem: async (_request, signal) => {
          signalB = signal;
          return deferredB.promise;
        },
      });
      expect(signalA?.aborted).toBe(true);
      expect(signalB?.aborted).toBe(false);

      deferredA.resolve(fullA);
      await copyA;
      expect(onCopyA).not.toHaveBeenCalled();
      expect(clipboard).toBeNull();
      expect(signalB?.aborted).toBe(false);

      deferredB.resolve(fullB);
      await copyB;
      expect(onCopyB).toHaveBeenCalledTimes(1);
      expect(clipboard).toContain(fullB.text);

      const deferredA2 = Promise.withResolvers<OrchestrationV2TurnItem | null>();
      const deferredB2 = Promise.withResolvers<OrchestrationV2TurnItem | null>();
      let signalB2: AbortSignal | undefined;

      const copyA2 = coordinatorA.copy({
        row: rowA,
        fetchedItem: null,
        isRead: false,
        onCopy: onCopyA,
        fetchTurnItem: () => deferredA2.promise,
      });
      deferredA2.resolve(fullA);
      await Promise.resolve();

      const copyB2 = coordinatorB.copy({
        row: rowBAsync,
        fetchedItem: null,
        isRead: false,
        onCopy: onCopyB,
        fetchTurnItem: async (_request, signal) => {
          signalB2 = signal;
          return deferredB2.promise;
        },
      });

      await copyA2;
      expect(onCopyA).not.toHaveBeenCalled();
      expect(signalB2?.aborted).toBe(false);

      deferredB2.resolve(fullB);
      await copyB2;
      expect(onCopyB).toHaveBeenCalledTimes(2);
      expect(clipboard).toContain(fullB.text);

      const deferredA3 = Promise.withResolvers<OrchestrationV2TurnItem | null>();
      let signalA3: AbortSignal | undefined;
      const copyA3 = coordinatorA.copy({
        row: rowA,
        fetchedItem: null,
        isRead: false,
        onCopy: onCopyA,
        fetchTurnItem: async (_request, signal) => {
          signalA3 = signal;
          return deferredA3.promise;
        },
      });
      const copyB3 = coordinatorB.copy({
        row: rowBSync,
        fetchedItem: null,
        isRead: false,
        onCopy: onCopyB,
        fetchTurnItem: vi.fn(async () => null),
      });
      expect(signalA3?.aborted).toBe(true);
      expect(clipboard).toBe(rowBSync.getCopyText());
      await copyB3;

      deferredA3.resolve(fullA);
      await copyA3;
      expect(onCopyA).not.toHaveBeenCalled();
      expect(onCopyB).toHaveBeenCalledTimes(3);
      expect(clipboard).toBe(rowBSync.getCopyText());
    } finally {
      unsubA();
      unsubB();
    }
  });
});

it.each(["hideAll", "hideSuccessful"] as const)(
  "[control:sync-fix-48522-mobile] keeps a deferredTurn run-fold reachable under %s without leaking the hidden tool row",
  (toolCallVisibility) => {
    const makeFeed = (deferredTurn: boolean) => {
      const cmd: OrchestrationV2TurnItem = {
        ...command(),
        id: TurnItemId.make("cmd-anchor"),
        ordinal: 2,
        deferredWork: {
          cursor: "cursor-v2",
          itemCount: 160,
          lastOrdinal: 161,
          ...(deferredTurn ? { deferredTurn: true as const } : {}),
        },
      };
      const answer: OrchestrationV2TurnItem = {
        ...assistantMessage(),
        ordinal: 162,
      };
      return buildThreadFeed([
        projected(userMessage(), 0),
        projected(cmd, 1),
        projected(answer, 2),
      ]);
    };

    const latestRun: ThreadFeedLatestRun = {
      runId,
      status: "completed",
      startedAt: "2026-06-20T00:00:00.000Z",
      completedAt: "2026-06-20T00:00:10.000Z",
    };

    const collapsed = deriveThreadFeedPresentation(
      makeFeed(true),
      latestRun,
      new Set(),
      new Set(),
      null,
      false,
      undefined,
      { toolCallVisibility, revealedMessageId: null },
    );
    expect(collapsed.find((row) => row.type === "run-fold")).toMatchObject({
      type: "run-fold",
      runId,
      expanded: false,
      deferredWorkItemIds: ["cmd-anchor"],
    });
    expect(
      collapsed.some((row) => row.type === "activity-group" || row.type === "work-toggle"),
    ).toBe(false);

    const expanded = deriveThreadFeedPresentation(
      makeFeed(true),
      latestRun,
      new Set([runId]),
      new Set(),
      null,
      false,
      undefined,
      { toolCallVisibility, revealedMessageId: null },
    );
    expect(expanded.find((row) => row.type === "run-fold")).toMatchObject({
      type: "run-fold",
      runId,
      expanded: true,
      deferredWorkItemIds: ["cmd-anchor"],
    });
    expect(
      expanded.some((row) => row.type === "activity-group" || row.type === "work-toggle"),
    ).toBe(false);

    const legacyCollapsed = deriveThreadFeedPresentation(
      makeFeed(false),
      latestRun,
      new Set(),
      new Set(),
      null,
      false,
      undefined,
      { toolCallVisibility, revealedMessageId: null },
    );
    expect(legacyCollapsed.some((row) => row.type === "run-fold")).toBe(false);
  },
);
