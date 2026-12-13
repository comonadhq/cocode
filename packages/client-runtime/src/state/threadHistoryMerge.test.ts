import {
  NodeId,
  RunId,
  TurnItemId,
  ProviderInstanceId,
  type OrchestrationV2ThreadProjection,
  MessageId,
  ThreadId,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2Subagent,
} from "@cocode/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";

import { v2MessageRow, v2Projection, v2ThreadId } from "./orchestrationV2TestFixtures.ts";
import {
  mergeOlderMessagesIntoProjection,
  mergeOlderHistoryIntoProjection,
  mergeRestoredHistoryMessagesIntoProjection,
  mergeOlderSubagentsIntoProjection,
} from "./threadHistoryMerge.ts";
import {
  INITIAL_THREAD_HISTORY_AUTO_LOAD_STATE,
  resolveThreadHistoryPrefetchDistance,
  THREAD_HISTORY_LOAD_START_TIMEOUT_MS,
  THREAD_HISTORY_SETTLE_TIMEOUT_MS,
  transitionThreadHistoryAutoLoad,
  type ThreadHistoryAutoLoadBoundary,
  type ThreadHistoryAutoLoadState,
  type ThreadHistoryAutoLoadViewport,
} from "./threadHistoryAutoLoad.ts";
import { applyOrchestrationV2ProjectionEvent } from "./orchestrationV2Projection.ts";
import { derivePendingThreadRequests } from "./threadRequests.ts";

const NOW = DateTime.makeUnsafe("2026-06-20T00:00:00.000Z");

function row(index: number): OrchestrationV2ProjectedTurnItem {
  const id = `item-${index}` as never;
  return {
    position: index,
    visibility: "local",
    sourceThreadId: v2ThreadId,
    sourceItemId: id,
    item: {
      id,
      type: "command_execution",
      threadId: v2ThreadId,
      runId: null,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: index + 1,
      status: "completed",
      title: `Command ${index}`,
      input: `cmd-${index}`,
      output: `out-${index}`,
      exitCode: 0,
      startedAt: NOW,
      completedAt: NOW,
      updatedAt: NOW,
    },
  };
}

describe("threadHistoryMerge", () => {
  it("[control:sync-fix-48472-order] restores local history in ordinal order between the script and live messages", () => {
    const script: OrchestrationV2ConversationMessage = {
      id: MessageId.make("script"),
      threadId: v2ThreadId,
      runId: null,
      nodeId: null,
      role: "user",
      text: "start",
      attachments: [],
      streaming: false,
      createdBy: "user",
      creationSource: "web",
      createdAt: NOW,
      updatedAt: NOW,
      workflowScript: true,
    };
    const live = { ...script, workflowScript: false, id: MessageId.make("live"), text: "current" };
    const items = Array.from({ length: 1000 }, (_, i) => v2MessageRow(String(i), i + 1));
    const held = items.filter((_, i) => i % 2 === 1);
    const projection = {
      ...v2Projection,
      messages: [
        script,
        ...held.map(({ item }) => ({
          ...live,
          id: MessageId.make(String(item.ordinal - 1)),
          text: String(item.ordinal - 1),
        })),
        live,
      ],
      visibleTurnItems: [...held, v2MessageRow("live", 1001)],
    };
    const inherited = {
      ...v2MessageRow("other", 1),
      visibility: "inherited" as const,
      sourceThreadId: ThreadId.make("other"),
    };
    const page = [...items.toReversed(), inherited, v2MessageRow("live", 1001)];
    const restored = mergeRestoredHistoryMessagesIntoProjection(projection, page);
    expect(restored.messages.map((item) => item.text)).toEqual([
      "start",
      ...items.map((_, i) => String(i)),
      "current",
    ]);
    expect(restored.messages.at(-1)).toBe(live);
    expect(mergeRestoredHistoryMessagesIntoProjection(restored, page)).toBe(restored);
  });
  it("fills activity around partial messages in canonical order and preserves live edits", () => {
    const initial = { ...v2Projection, turnItems: [row(4).item], visibleTurnItems: [row(4)] };
    const preview = [row(1), row(3)];
    const partial = mergeOlderHistoryIntoProjection(initial, preview);
    const updated = { ...row(1), item: { ...row(1).item, title: "newer live title" } };
    const live = {
      ...partial,
      visibleTurnItems: partial.visibleTurnItems.map((entry) =>
        entry.sourceItemId === updated.sourceItemId ? updated : entry,
      ),
      turnItems: partial.turnItems.map((item) =>
        item.id === updated.item.id ? updated.item : item,
      ),
    };
    const complete = mergeOlderHistoryIntoProjection(live, [row(0), row(1), row(2), row(3)]);
    expect(complete.visibleTurnItems.map((entry) => entry.sourceItemId)).toEqual([
      "item-0",
      "item-1",
      "item-2",
      "item-3",
      "item-4",
    ]);
    expect(complete.visibleTurnItems[1]?.item).toBe(updated.item);
    expect(complete.visibleTurnItems.map((entry) => entry.position)).toEqual([0, 1, 2, 3, 4]);
    expect(new Set(complete.turnItems.map((item) => item.id)).size).toBe(5);
    const anchorItem = {
      ...updated.item,
      deferredWork: { cursor: "work", itemCount: 4, lastOrdinal: 5 },
    };
    const deferred = {
      ...live,
      turnItems: live.turnItems.map((item) => (item.id === anchorItem.id ? anchorItem : item)),
      visibleTurnItems: live.visibleTurnItems.map((entry) =>
        entry.item.id === anchorItem.id ? { ...entry, item: anchorItem } : entry,
      ),
    };
    const loadedWork = mergeOlderHistoryIntoProjection(deferred, [row(1), row(2), row(3)], {
      anchorId: anchorItem.id,
      nextCursor: null,
    });
    expect(loadedWork.visibleTurnItems.map((entry) => entry.sourceItemId)).toEqual([
      "item-1",
      "item-2",
      "item-3",
      "item-4",
    ]);
    expect(loadedWork.visibleTurnItems[0]?.item.title).toBe("newer live title");
    expect(loadedWork.visibleTurnItems[0]?.item.deferredWork).toBeUndefined();
    const hidden = {
      ...partial,
      visibleTurnItems: partial.visibleTurnItems.filter(
        (entry) => entry.sourceItemId !== preview[0]!.sourceItemId,
      ),
    };
    const hiddenComplete = mergeOlderHistoryIntoProjection(hidden, [
      row(0),
      row(1),
      row(2),
      row(3),
    ]);
    expect(hiddenComplete.visibleTurnItems.map((entry) => entry.sourceItemId)).toEqual([
      "item-0",
      "item-2",
      "item-3",
      "item-4",
    ]);
  });

  it("prepends older rows and dedupes by source identity", () => {
    const recent = [row(2), row(3)];
    const projection = {
      ...v2Projection,
      turnItems: recent.map((entry) => entry.item),
      visibleTurnItems: recent.map((entry, position) => ({ ...entry, position })),
    };
    const older = [row(0), row(1), row(2)];
    const merged = mergeOlderHistoryIntoProjection(projection, older);
    expect(merged.visibleTurnItems.map((entry) => entry.sourceItemId)).toEqual([
      "item-0",
      "item-1",
      "item-2",
      "item-3",
    ]);
    expect(merged.visibleTurnItems.map((entry) => entry.position)).toEqual([0, 1, 2, 3]);
    expect(merged.turnItems.map((item) => item.id)).toEqual([
      "item-2",
      "item-3",
      "item-0",
      "item-1",
    ]);
  });

  it("adds older subagent records and keeps the newer record of one already held", () => {
    const subagent = (id: string, model: string) =>
      ({ id, model, status: "completed" }) as unknown as OrchestrationV2Subagent;
    const live = subagent("agent-live", "claude-sonnet-live");
    const projection = { ...v2Projection, subagents: [live] };
    const merged = mergeOlderSubagentsIntoProjection(projection, [
      subagent("agent-old", "claude-haiku-4-5-20251001"),
      subagent("agent-live", "claude-sonnet-stale"),
    ]);
    expect(merged.subagents.map((agent) => [agent.id, agent.model])).toEqual([
      ["agent-old", "claude-haiku-4-5-20251001"],
      ["agent-live", "claude-sonnet-live"],
    ]);
    expect(mergeOlderSubagentsIntoProjection(projection, undefined)).toBe(projection);
  });

  it("fills inherited activity without confusing identical item IDs from different source threads", () => {
    const inherited = (index: number) => ({
      ...row(index),
      visibility: "inherited" as const,
      sourceThreadId: "fork-source" as never,
    });
    const local = row(1);
    const preview = { ...inherited(1), item: { ...row(1).item, title: "newer inherited title" } };
    const projection = {
      ...v2Projection,
      turnItems: [local.item],
      visibleTurnItems: [preview, local],
    };
    const merged = mergeOlderHistoryIntoProjection(projection, [inherited(0), inherited(1)]);
    expect(
      merged.visibleTurnItems.map((entry) => [entry.sourceThreadId, entry.sourceItemId]),
    ).toEqual([
      ["fork-source", "item-0"],
      ["fork-source", "item-1"],
      [v2ThreadId, "item-1"],
    ]);
    expect(merged.visibleTurnItems[1]?.item).toBe(preview.item);
    expect(merged.turnItems).toEqual([local.item]);
    expect(mergeOlderHistoryIntoProjection(merged, [inherited(0), inherited(1)])).toBe(merged);
  });

  it("retains merged older rows when a live turn-item update arrives", () => {
    const recent = [row(2), row(3)];
    const projection = {
      ...v2Projection,
      turnItems: recent.map((entry) => entry.item),
      visibleTurnItems: recent.map((entry, position) => ({ ...entry, position })),
    };
    const merged = mergeOlderHistoryIntoProjection(projection, [row(0), row(1)]);
    const liveItem = {
      ...row(3).item,
      output: "streamed",
    };
    const next = applyOrchestrationV2ProjectionEvent(merged, {
      id: "event-live-item" as never,
      type: "turn-item.updated",
      threadId: v2ThreadId,
      occurredAt: NOW,
      payload: liveItem,
    } as never);
    expect(next?.visibleTurnItems.map((entry) => entry.sourceItemId)).toEqual([
      "item-0",
      "item-1",
      "item-2",
      "item-3",
    ]);
    expect(next?.visibleTurnItems[3]?.item).toEqual(liveItem);
  });

  it.each(["completed", "rolled_back"] as const)(
    "keeps a pending question actionable when paging a %s run",
    (status) => {
      const recent = row(5);
      const runId = "question-run" as never;
      const nodeId = "question-node" as never;
      const card = {
        id: "item-question" as never,
        type: "user_input_request" as const,
        threadId: v2ThreadId,
        runId,
        nodeId,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 1,
        status: "running" as const,
        title: null,
        requestId: "request-question" as never,
        responseMode: "message" as const,
        questions: [{ id: "scope", header: "Scope", question: "Which scope?", options: [] }],
        startedAt: NOW,
        completedAt: null,
        updatedAt: NOW,
      };
      const coldOpen = {
        ...v2Projection,
        runs: [
          {
            id: runId,
            threadId: v2ThreadId,
            ordinal: 1,
            providerInstanceId: v2Projection.thread.providerInstanceId,
            modelSelection: v2Projection.thread.modelSelection,
            providerThreadId: null,
            userMessageId: "question-message" as never,
            rootNodeId: nodeId,
            activeAttemptId: null,
            status,
            requestedAt: NOW,
            startedAt: NOW,
            completedAt: NOW,
            checkpointId: null,
            contextHandoffId: null,
          },
        ],
        runtimeRequests: [
          {
            id: card.requestId,
            nodeId,
            providerTurnId: null,
            nativeRequestRef: null,
            kind: "user_input" as const,
            status: "pending" as const,
            responseCapability: { type: "message" as const },
            createdAt: NOW,
            resolvedAt: null,
          },
        ],
        turnItems: [card, recent.item],
        visibleTurnItems: [{ ...recent, position: 0 }],
      };

      // A row of the run that was never in the window, such as one paged in after a rollback.
      const ran = { ...row(1), item: { ...row(1).item, runId } };
      const merged = mergeOlderHistoryIntoProjection(coldOpen, [
        { ...row(0), position: 0 },
        ran,
        {
          position: 1,
          visibility: "local",
          sourceThreadId: v2ThreadId,
          sourceItemId: card.id,
          item: card,
        },
      ]);

      expect(merged.visibleTurnItems.map((entry) => String(entry.sourceItemId))).toEqual(
        status === "rolled_back"
          ? ["item-0", "item-5"]
          : ["item-0", "item-1", "item-question", "item-5"],
      );
      expect(merged.turnItems).toContain(card);
      const pending = derivePendingThreadRequests(merged).userInputs;
      expect(pending).toEqual(derivePendingThreadRequests(coldOpen).userInputs);
      expect(pending).toHaveLength(1);
      expect(pending[0]).toMatchObject({
        requestId: card.requestId,
        dismissible: true,
        questions: card.questions.map((question) => ({ ...question, multiSelect: false })),
      });
    },
  );
  const messageFields = (ordinal: number) => {
    const item = row(ordinal).item;
    if (item.type !== "command_execution") throw new Error("Expected a command fixture");
    return item;
  };
  it("merges deferred assistant messages in turn-item ordinal order while preserving held records", () => {
    const makeMessage = (
      id: string,
      role: "user" | "assistant",
      text: string,
      seconds: number,
    ): OrchestrationV2ConversationMessage => ({
      id: MessageId.make(id),
      threadId: v2ThreadId,
      runId: RunId.make("run-1"),
      nodeId: NodeId.make("node-1"),
      role,
      text,
      attachments: [],
      streaming: false,
      createdAt: DateTime.makeUnsafe(`2026-06-20T00:00:${String(seconds).padStart(2, "0")}.000Z`),
      updatedAt: DateTime.makeUnsafe(`2026-06-20T00:00:${String(seconds).padStart(2, "0")}.000Z`),
      createdBy: role === "user" ? "user" : "agent",
      creationSource: "web",
    });
    const makeMessageRow = (
      ordinal: number,
      id: string,
      messageId: string,
      role: "user" | "assistant",
      text: string,
    ): OrchestrationV2ProjectedTurnItem => ({
      position: ordinal,
      visibility: "local",
      sourceThreadId: v2ThreadId,
      sourceItemId: TurnItemId.make(id),
      item:
        role === "user"
          ? {
              ...messageFields(ordinal),
              id: TurnItemId.make(id),
              type: "user_message",
              createdBy: "user",
              creationSource: "web",
              inputIntent: "turn_start",
              messageId: MessageId.make(messageId),
              text,
              attachments: [],
              ordinal,
            }
          : {
              ...messageFields(ordinal),
              id: TurnItemId.make(id),
              type: "assistant_message",
              messageId: MessageId.make(messageId),
              text,
              streaming: false,
              ordinal,
            },
    });

    const userRow = makeMessageRow(1, "item-user", "msg-user", "user", "Do the refactor");
    const anchorBase = row(1);
    const anchorRow: OrchestrationV2ProjectedTurnItem = {
      ...anchorBase,
      sourceItemId: TurnItemId.make("item-work-1"),
      item: {
        ...anchorBase.item,
        id: TurnItemId.make("item-work-1"),
        ordinal: 2,
        deferredWork: { cursor: "work-v2", itemCount: 3, lastOrdinal: 4, deferredTurn: true },
      },
    };
    const midAssistantRow = makeMessageRow(
      3,
      "item-mid-1",
      "msg-mid-1",
      "assistant",
      "Checking files...",
    );
    const midAssistantRow2 = makeMessageRow(
      4,
      "item-mid-2",
      "msg-mid-2",
      "assistant",
      "Running checks...",
    );
    const finalAssistantRow = makeMessageRow(
      5,
      "item-final",
      "msg-final",
      "assistant",
      "All done.",
    );

    const userMsg = makeMessage("msg-user", "user", "Do the refactor", 1);
    const finalMsg = makeMessage("msg-final", "assistant", "All done (held).", 5);
    const midMsg1 = makeMessage("msg-mid-1", "assistant", "Checking files...", 3);
    const midMsg2 = makeMessage("msg-mid-2", "assistant", "Running checks...", 4);

    const initial: OrchestrationV2ThreadProjection = {
      ...v2Projection,
      messages: [userMsg, finalMsg],
      turnItems: [userRow.item, anchorRow.item, finalAssistantRow.item],
      visibleTurnItems: [userRow, anchorRow, finalAssistantRow],
    };

    expect(mergeOlderMessagesIntoProjection(initial, undefined)).toBe(initial);
    expect(mergeOlderMessagesIntoProjection(initial, [])).toBe(initial);
    expect(mergeOlderMessagesIntoProjection(initial, [finalMsg])).toBe(initial);

    expect(
      mergeOlderHistoryIntoProjection(initial, [anchorRow], {
        anchorId: anchorRow.sourceItemId,
        nextCursor: null,
      }),
    ).toBe(initial);
    const dtCursorOnlyAnchor: OrchestrationV2ProjectedTurnItem = {
      ...anchorRow,
      item: {
        ...anchorRow.item,
        deferredWork: {
          cursor: Buffer.from(JSON.stringify({ v: 1, dt: true }), "utf8").toString("base64url"),
          itemCount: 3,
          lastOrdinal: 4,
        },
      },
    };
    const dtCursorOnlyInitial: OrchestrationV2ThreadProjection = {
      ...initial,
      turnItems: [userRow.item, dtCursorOnlyAnchor.item, finalAssistantRow.item],
      visibleTurnItems: [userRow, dtCursorOnlyAnchor, finalAssistantRow],
    };
    expect(
      mergeOlderHistoryIntoProjection(dtCursorOnlyInitial, [dtCursorOnlyAnchor], {
        anchorId: dtCursorOnlyAnchor.sourceItemId,
        nextCursor: null,
      }),
    ).toBe(dtCursorOnlyInitial);

    const expandedItems = mergeOlderHistoryIntoProjection(
      initial,
      [anchorRow, midAssistantRow, midAssistantRow2],
      { anchorId: anchorRow.sourceItemId, nextCursor: null, deferredTurn: true },
    );
    const expanded = mergeOlderMessagesIntoProjection(expandedItems, [
      midMsg2,
      makeMessage("msg-final", "assistant", "Stale duplicate", 5),
      midMsg1,
      midMsg1,
    ]);

    expect(expanded.messages.map((message) => String(message.id))).toEqual([
      "msg-user",
      "msg-mid-1",
      "msg-mid-2",
      "msg-final",
    ]);
    expect(expanded.messages[3]?.text).toBe("All done (held).");
    expect(expanded.visibleTurnItems.map((entry) => String(entry.sourceItemId))).toEqual([
      "item-user",
      "item-work-1",
      "item-mid-1",
      "item-mid-2",
      "item-final",
    ]);
    expect(expanded.visibleTurnItems[1]?.item.deferredWork).toBeUndefined();

    const rolledBackProjection: OrchestrationV2ThreadProjection = {
      ...initial,
      runs: [
        {
          id: RunId.make("run-rolled-back"),
          threadId: v2ThreadId,
          ordinal: 2,
          providerInstanceId: ProviderInstanceId.make("codex"),
          modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
          providerThreadId: null,
          userMessageId: MessageId.make("msg-user"),
          rootNodeId: NodeId.make("node-rb"),
          activeAttemptId: null,
          status: "rolled_back",
          requestedAt: NOW,
          startedAt: NOW,
          completedAt: NOW,
          checkpointId: null,
          contextHandoffId: null,
        },
      ],
    };
    const rolledBackMsg: OrchestrationV2ConversationMessage = {
      ...makeMessage("msg-rolled-back", "assistant", "Should stay hidden", 6),
      runId: RunId.make("run-rolled-back"),
    };
    const afterRollbackMerge = mergeOlderMessagesIntoProjection(rolledBackProjection, [
      rolledBackMsg,
    ]);
    expect(afterRollbackMerge).toBe(rolledBackProjection);
    expect(afterRollbackMerge.messages.some((message) => message.id === rolledBackMsg.id)).toBe(
      false,
    );
  });

  it("places older restored prompts before a held queued prompt with no visible row", () => {
    const makeMessage = (
      id: string,
      text: string,
      seconds: number,
      runId: string,
    ): OrchestrationV2ConversationMessage => ({
      id: MessageId.make(id),
      threadId: v2ThreadId,
      runId: RunId.make(runId),
      nodeId: NodeId.make(`node-${runId}`),
      role: "user",
      text,
      attachments: [],
      streaming: false,
      createdAt: DateTime.makeUnsafe(`2026-06-20T00:00:${String(seconds).padStart(2, "0")}.000Z`),
      updatedAt: DateTime.makeUnsafe(`2026-06-20T00:00:${String(seconds).padStart(2, "0")}.000Z`),
      createdBy: "user",
      creationSource: "web",
    });
    const makeUserRow = (
      ordinal: number,
      id: string,
      messageId: string,
      text: string,
      runId: string,
    ): OrchestrationV2ProjectedTurnItem => ({
      position: ordinal,
      visibility: "local",
      sourceThreadId: v2ThreadId,
      sourceItemId: TurnItemId.make(id),
      item: {
        ...messageFields(ordinal),
        id: TurnItemId.make(id),
        runId: RunId.make(runId),
        type: "user_message",
        createdBy: "user",
        creationSource: "web",
        inputIntent: "turn_start",
        messageId: MessageId.make(messageId),
        text,
        attachments: [],
        ordinal,
      },
    });

    const workflowMsg: OrchestrationV2ConversationMessage = {
      ...makeMessage("msg-workflow", "Workflow script", 1, "run-0"),
      workflowScript: true,
    };
    const u1Row = makeUserRow(10, "item-u1", "msg-u1", "First prompt", "run-1");
    const u1Msg = makeMessage("msg-u1", "First prompt", 10, "run-1");
    const u2Row = makeUserRow(30, "item-u2", "msg-u2", "Older detached prompt", "run-2");
    const u2Msg = makeMessage("msg-u2", "Older detached prompt", 30, "run-2");
    const queuedMsg = makeMessage("msg-queued", "Queued follow-up", 50, "run-queued");

    const holdingQueued: OrchestrationV2ThreadProjection = {
      ...v2Projection,
      runs: [
        {
          id: RunId.make("run-queued"),
          threadId: v2ThreadId,
          ordinal: 4,
          providerInstanceId: ProviderInstanceId.make("codex"),
          modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
          providerThreadId: null,
          userMessageId: queuedMsg.id,
          rootNodeId: NodeId.make("node-run-queued"),
          activeAttemptId: null,
          status: "queued",
          requestedAt: queuedMsg.createdAt,
          startedAt: null,
          completedAt: null,
          checkpointId: null,
          contextHandoffId: null,
        },
      ],
      messages: [workflowMsg, u1Msg, queuedMsg],
      turnItems: [u1Row.item],
      visibleTurnItems: [u1Row],
    };

    const withRestoredRow = mergeOlderHistoryIntoProjection(holdingQueued, [u2Row]);
    const merged = mergeOlderMessagesIntoProjection(withRestoredRow, [u2Msg]);

    expect(merged.messages.map((message) => String(message.id))).toEqual([
      "msg-workflow",
      "msg-u1",
      "msg-u2",
      "msg-queued",
    ]);
    expect(merged.messages.findLast((message) => message.role === "user")?.id).toBe(queuedMsg.id);

    const sameTimestampNoRuns: OrchestrationV2ThreadProjection = {
      ...holdingQueued,
      runs: [],
      messages: [
        { ...workflowMsg, createdAt: u2Msg.createdAt, updatedAt: u2Msg.createdAt },
        u1Msg,
        { ...queuedMsg, createdAt: u2Msg.createdAt, updatedAt: u2Msg.createdAt },
      ],
    };
    const mergedTied = mergeOlderMessagesIntoProjection(
      mergeOlderHistoryIntoProjection(sameTimestampNoRuns, [u2Row]),
      [u2Msg],
    );
    expect(mergedTied.messages.map((message) => String(message.id))).toEqual([
      "msg-workflow",
      "msg-u1",
      "msg-u2",
      "msg-queued",
    ]);
  });
});

describe("threadHistoryAutoLoad", () => {
  const viewport = (
    overrides: Partial<ThreadHistoryAutoLoadViewport> = {},
  ): ThreadHistoryAutoLoadViewport => ({
    scrollOffset: 2_400,
    viewportSize: 800,
    contentSize: 3_200,
    timestampMs: 1_000,
    suppressed: false,
    ...overrides,
  });

  const boundary = (
    overrides: Partial<ThreadHistoryAutoLoadBoundary> = {},
  ): ThreadHistoryAutoLoadBoundary => ({
    hasMoreHistory: true,
    loading: false,
    error: null,
    leadingItemId: "item-100",
    ...overrides,
  });

  it("never triggers on initial open, suppressed restore, or a small nudge near the bottom, then prefetches on deeper upward scroll", () => {
    let state: ThreadHistoryAutoLoadState = INITIAL_THREAD_HISTORY_AUTO_LOAD_STATE;
    const settled = transitionThreadHistoryAutoLoad(state, {
      type: "sync",
      viewport: viewport({
        scrollOffset: 1_928,
        viewportSize: 748,
        contentSize: 2_676,
        suppressed: true,
      }),
      boundary: boundary(),
    });
    expect(settled.effect).toBeNull();
    state = settled.state;

    const afterUnsuppress = transitionThreadHistoryAutoLoad(state, {
      type: "sync",
      viewport: viewport({
        scrollOffset: 1_928,
        viewportSize: 748,
        contentSize: 2_676,
        timestampMs: 1_050,
      }),
      boundary: boundary(),
    });
    expect(afterUnsuppress.effect).toBeNull();
    state = afterUnsuppress.state;

    const scrollingDown = transitionThreadHistoryAutoLoad(state, {
      type: "scroll",
      viewport: viewport({
        scrollOffset: 1_928,
        viewportSize: 748,
        contentSize: 2_676,
        timestampMs: 1_100,
      }),
      boundary: boundary(),
    });
    expect(scrollingDown.effect).toBeNull();
    state = scrollingDown.state;

    const smallNudge = transitionThreadHistoryAutoLoad(state, {
      type: "scroll",
      viewport: viewport({
        scrollOffset: 1_868,
        viewportSize: 748,
        contentSize: 2_676,
        timestampMs: 1_200,
      }),
      boundary: boundary(),
    });
    expect(smallNudge.effect).toBeNull();
    expect(smallNudge.state.phase).toBe("idle");
    state = smallNudge.state;

    const scrollingUp = transitionThreadHistoryAutoLoad(state, {
      type: "scroll",
      viewport: viewport({
        scrollOffset: 900,
        viewportSize: 748,
        contentSize: 2_676,
        timestampMs: 1_700,
      }),
      boundary: boundary(),
    });
    expect(scrollingUp.effect).toBe("load");
    expect(scrollingUp.state.phase).toBe("requesting");
  });

  it("scales base lookahead to short scroll ranges and expands during fast upward flings", () => {
    expect(resolveThreadHistoryPrefetchDistance(800, 0)).toBe(1_000);
    expect(resolveThreadHistoryPrefetchDistance(748, 0, 1_928)).toBe(935);
    expect(resolveThreadHistoryPrefetchDistance(748, 0, 600)).toBe(390);
    expect(resolveThreadHistoryPrefetchDistance(800, 3_000)).toBe(2_400);

    const slowBase = transitionThreadHistoryAutoLoad(INITIAL_THREAD_HISTORY_AUTO_LOAD_STATE, {
      type: "scroll",
      viewport: viewport({ scrollOffset: 1_800, contentSize: 4_400, timestampMs: 1_000 }),
      boundary: boundary(),
    }).state;
    const slowUp = transitionThreadHistoryAutoLoad(slowBase, {
      type: "scroll",
      viewport: viewport({ scrollOffset: 1_700, contentSize: 4_400, timestampMs: 1_350 }),
      boundary: boundary(),
    });
    expect(slowUp.effect).toBeNull();

    const fastBase = transitionThreadHistoryAutoLoad(INITIAL_THREAD_HISTORY_AUTO_LOAD_STATE, {
      type: "scroll",
      viewport: viewport({ scrollOffset: 2_200, contentSize: 4_400, timestampMs: 1_000 }),
      boundary: boundary(),
    }).state;
    const fastUp = transitionThreadHistoryAutoLoad(fastBase, {
      type: "scroll",
      viewport: viewport({ scrollOffset: 1_700, contentSize: 4_400, timestampMs: 1_100 }),
      boundary: boundary(),
    });
    expect(fastUp.effect).toBe("load");
    expect(fastUp.state.phase).toBe("requesting");
  });

  it("loads top history on explicit intent-up when already resting at offset 0", () => {
    const result = transitionThreadHistoryAutoLoad(INITIAL_THREAD_HISTORY_AUTO_LOAD_STATE, {
      type: "intent-up",
      viewport: viewport({ scrollOffset: 0, contentSize: 600 }),
      boundary: boundary(),
    });
    expect(result.effect).toBe("load");
    expect(result.state.phase).toBe("requesting");
  });

  it("[control:sync-history-49827] loads at most four earlier pages and waits for each layout before the next page", () => {
    let state: ThreadHistoryAutoLoadState = INITIAL_THREAD_HISTORY_AUTO_LOAD_STATE;
    const nearTop = viewport({ scrollOffset: 0 });
    const effects = [];
    for (let page = 0; page <= 4; page += 1) {
      const current = boundary({ leadingItemId: String(page) });
      const next = transitionThreadHistoryAutoLoad(state, {
        type: page === 0 ? "intent-up" : "layout-settled",
        viewport: nearTop,
        boundary: current,
      });
      effects.push(next.effect);
      if (page === 4) break;
      const loading = transitionThreadHistoryAutoLoad(next.state, {
        type: "sync",
        viewport: nearTop,
        boundary: { ...current, loading: true },
      });
      const done = transitionThreadHistoryAutoLoad(loading.state, {
        type: "sync",
        viewport: nearTop,
        boundary: boundary({ leadingItemId: String(page + 1) }),
      });
      expect([loading.effect, done.effect, done.state.phase]).toEqual([null, null, "settling"]);
      state = done.state;
    }
    expect(effects).toEqual(["load", "load", "load", "load", null]);
  });
  it("cancels automatic continuation on user scroll reversal without treating prepend anchoring as a reversal", () => {
    const startUp = transitionThreadHistoryAutoLoad(INITIAL_THREAD_HISTORY_AUTO_LOAD_STATE, {
      type: "intent-up",
      viewport: viewport({ scrollOffset: 0, contentSize: 2_000, timestampMs: 1_000 }),
      boundary: boundary({ leadingItemId: "item-100" }),
    });
    expect(startUp.state.phase).toBe("requesting");

    const bottomAppendWhileRequesting = transitionThreadHistoryAutoLoad(startUp.state, {
      type: "sync",
      viewport: viewport({ scrollOffset: 0, contentSize: 2_400, timestampMs: 1_020 }),
      boundary: boundary({ leadingItemId: "item-100" }),
    });
    expect(bottomAppendWhileRequesting.state.phase).toBe("requesting");

    const reversedWhileRequesting = transitionThreadHistoryAutoLoad(
      bottomAppendWhileRequesting.state,
      {
        type: "scroll",
        viewport: viewport({ scrollOffset: 120, contentSize: 2_400, timestampMs: 1_050 }),
        boundary: boundary({ leadingItemId: "item-100" }),
      },
    );
    expect(reversedWhileRequesting.state.phase).toBe("requesting");
    const loadingAfterReverse = transitionThreadHistoryAutoLoad(reversedWhileRequesting.state, {
      type: "sync",
      viewport: viewport({ scrollOffset: 120, contentSize: 2_400, timestampMs: 1_080 }),
      boundary: boundary({ loading: true, leadingItemId: "item-100" }),
    });
    expect(loadingAfterReverse.state.phase).toBe("loading");
    const settlingAfterReverse = transitionThreadHistoryAutoLoad(loadingAfterReverse.state, {
      type: "sync",
      viewport: viewport({ scrollOffset: 120, contentSize: 2_400, timestampMs: 1_120 }),
      boundary: boundary({ loading: false, leadingItemId: "item-80" }),
    });
    expect(settlingAfterReverse.state.phase).toBe("settling");
    const settledAfterReverse = transitionThreadHistoryAutoLoad(settlingAfterReverse.state, {
      type: "layout-settled",
      viewport: viewport({ scrollOffset: 120, contentSize: 2_600, timestampMs: 1_160 }),
      boundary: boundary({ loading: false, leadingItemId: "item-80" }),
    });
    expect(settledAfterReverse.effect).toBeNull();
    expect(settledAfterReverse.state.phase).toBe("idle");

    for (const reversePhase of ["loading", "settling"] as const) {
      let state = transitionThreadHistoryAutoLoad(INITIAL_THREAD_HISTORY_AUTO_LOAD_STATE, {
        type: "intent-up",
        viewport: viewport({ scrollOffset: 0, contentSize: 2_000, timestampMs: 2_000 }),
        boundary: boundary({ leadingItemId: "item-100" }),
      }).state;
      state = transitionThreadHistoryAutoLoad(state, {
        type: "sync",
        viewport: viewport({ scrollOffset: 0, contentSize: 2_000, timestampMs: 2_020 }),
        boundary: boundary({ loading: true, leadingItemId: "item-100" }),
      }).state;
      if (reversePhase === "loading") {
        state = transitionThreadHistoryAutoLoad(state, {
          type: "scroll",
          viewport: viewport({ scrollOffset: 90, contentSize: 2_000, timestampMs: 2_050 }),
          boundary: boundary({ loading: true, leadingItemId: "item-100" }),
        }).state;
      }
      state = transitionThreadHistoryAutoLoad(state, {
        type: "sync",
        viewport: viewport({ scrollOffset: 0, contentSize: 2_000, timestampMs: 2_080 }),
        boundary: boundary({ loading: false, leadingItemId: "item-80" }),
      }).state;
      expect(state.phase).toBe("settling");
      if (reversePhase === "settling") {
        state = transitionThreadHistoryAutoLoad(state, {
          type: "scroll",
          viewport: viewport({ scrollOffset: 90, contentSize: 2_000, timestampMs: 2_100 }),
          boundary: boundary({ loading: false, leadingItemId: "item-80" }),
        }).state;
      }
      const settled = transitionThreadHistoryAutoLoad(state, {
        type: "layout-settled",
        viewport: viewport({ scrollOffset: 90, contentSize: 2_200, timestampMs: 2_140 }),
        boundary: boundary({ loading: false, leadingItemId: "item-80" }),
      });
      expect(settled.effect).toBeNull();
      expect(settled.state.phase).toBe("idle");
    }

    let mvcpState = transitionThreadHistoryAutoLoad(INITIAL_THREAD_HISTORY_AUTO_LOAD_STATE, {
      type: "intent-up",
      viewport: viewport({ scrollOffset: 0, contentSize: 2_000, timestampMs: 4_000 }),
      boundary: boundary({ leadingItemId: "item-100" }),
    }).state;
    mvcpState = transitionThreadHistoryAutoLoad(mvcpState, {
      type: "sync",
      viewport: viewport({ scrollOffset: 0, contentSize: 2_000, timestampMs: 4_020 }),
      boundary: boundary({ loading: true, leadingItemId: "item-100" }),
    }).state;
    mvcpState = transitionThreadHistoryAutoLoad(mvcpState, {
      type: "sync",
      viewport: viewport({ scrollOffset: 0, contentSize: 2_000, timestampMs: 4_060 }),
      boundary: boundary({ loading: false, leadingItemId: "item-80" }),
    }).state;
    expect(mvcpState.phase).toBe("settling");
    mvcpState = transitionThreadHistoryAutoLoad(mvcpState, {
      type: "scroll",
      viewport: viewport({ scrollOffset: 200, contentSize: 2_200, timestampMs: 4_080 }),
      boundary: boundary({ loading: false, leadingItemId: "item-80" }),
    }).state;
    const mvcpSettled = transitionThreadHistoryAutoLoad(mvcpState, {
      type: "layout-settled",
      viewport: viewport({ scrollOffset: 200, contentSize: 2_200, timestampMs: 4_100 }),
      boundary: boundary({ loading: false, leadingItemId: "item-80" }),
    });
    expect(mvcpSettled.effect).toBe("load");
    expect(mvcpSettled.state.phase).toBe("requesting");
  });

  it("recovers from settling after the settle timeout and clears lastScroll when layout-settled arrives while suppressed", () => {
    const enterSettling = (timestampMs: number) => {
      const requesting = transitionThreadHistoryAutoLoad(INITIAL_THREAD_HISTORY_AUTO_LOAD_STATE, {
        type: "intent-up",
        viewport: viewport({ scrollOffset: 0, contentSize: 1_200, timestampMs }),
        boundary: boundary({ leadingItemId: "item-100" }),
      });
      const settling = transitionThreadHistoryAutoLoad(requesting.state, {
        type: "sync",
        viewport: viewport({ scrollOffset: 0, contentSize: 1_200, timestampMs: timestampMs + 50 }),
        boundary: boundary({ loading: false, leadingItemId: "item-80" }),
      });
      expect(settling.state.phase).toBe("settling");
      return settling.state;
    };

    const settlingState = enterSettling(1_000);
    const timedOutSync = transitionThreadHistoryAutoLoad(settlingState, {
      type: "sync",
      viewport: viewport({
        scrollOffset: 0,
        contentSize: 1_200,
        timestampMs: 1_050 + THREAD_HISTORY_SETTLE_TIMEOUT_MS,
      }),
      boundary: boundary({ leadingItemId: "item-80" }),
    });
    expect(timedOutSync.effect).toBeNull();
    expect(timedOutSync.state.phase).toBe("idle");

    const timedOutIntent = transitionThreadHistoryAutoLoad(settlingState, {
      type: "intent-up",
      viewport: viewport({
        scrollOffset: 0,
        contentSize: 1_200,
        timestampMs: 1_050 + THREAD_HISTORY_SETTLE_TIMEOUT_MS,
      }),
      boundary: boundary({ leadingItemId: "item-80" }),
    });
    expect(timedOutIntent.effect).toBe("load");
    expect(timedOutIntent.state.phase).toBe("requesting");

    const suppressedSettled = transitionThreadHistoryAutoLoad(settlingState, {
      type: "layout-settled",
      viewport: viewport({
        scrollOffset: 2_400,
        contentSize: 3_200,
        timestampMs: 1_100,
        suppressed: true,
      }),
      boundary: boundary({ leadingItemId: "item-80" }),
    });
    expect(suppressedSettled.effect).toBeNull();
    expect(suppressedSettled.state).toEqual({ phase: "idle", lastScroll: null });
  });

  it("pauses on error, clears when error resolves, and recovers if a load never starts", () => {
    const started = transitionThreadHistoryAutoLoad(INITIAL_THREAD_HISTORY_AUTO_LOAD_STATE, {
      type: "intent-up",
      viewport: viewport({ scrollOffset: 0, contentSize: 600, timestampMs: 1_000 }),
      boundary: boundary(),
    });
    expect(started.state.phase).toBe("requesting");

    const errored = transitionThreadHistoryAutoLoad(started.state, {
      type: "sync",
      viewport: viewport({ scrollOffset: 0, contentSize: 600, timestampMs: 1_100 }),
      boundary: boundary({ error: "Network offline" }),
    });
    expect(errored.state.phase).toBe("paused-error");

    const blocked = transitionThreadHistoryAutoLoad(errored.state, {
      type: "intent-up",
      viewport: viewport({ scrollOffset: 0, contentSize: 600, timestampMs: 1_200 }),
      boundary: boundary({ error: "Network offline" }),
    });
    expect(blocked.effect).toBeNull();
    expect(blocked.state.phase).toBe("paused-error");

    const cleared = transitionThreadHistoryAutoLoad(blocked.state, {
      type: "sync",
      viewport: viewport({ scrollOffset: 0, contentSize: 600, timestampMs: 1_300 }),
      boundary: boundary({ error: null }),
    });
    expect(cleared.state.phase).toBe("idle");

    const stuck = transitionThreadHistoryAutoLoad(cleared.state, {
      type: "intent-up",
      viewport: viewport({ scrollOffset: 0, contentSize: 600, timestampMs: 1_400 }),
      boundary: boundary(),
    });
    expect(stuck.state.phase).toBe("requesting");

    const timedOut = transitionThreadHistoryAutoLoad(stuck.state, {
      type: "sync",
      viewport: viewport({
        scrollOffset: 0,
        contentSize: 600,
        timestampMs: 1_400 + THREAD_HISTORY_LOAD_START_TIMEOUT_MS,
      }),
      boundary: boundary(),
    });
    expect(timedOut.state.phase).toBe("idle");
    const recoveredOnIntent = transitionThreadHistoryAutoLoad(stuck.state, {
      type: "intent-up",
      viewport: viewport({
        scrollOffset: 0,
        contentSize: 600,
        timestampMs: 1_400 + THREAD_HISTORY_LOAD_START_TIMEOUT_MS,
      }),
      boundary: boundary(),
    });
    expect(recoveredOnIntent.effect).toBe("load");
    expect(transitionThreadHistoryAutoLoad(stuck.state, { type: "reset" }).state).toEqual(
      INITIAL_THREAD_HISTORY_AUTO_LOAD_STATE,
    );
  });

  it("drops stale scroll baseline across suppressed restores and manual content resizes", () => {
    const preRestore = transitionThreadHistoryAutoLoad(INITIAL_THREAD_HISTORY_AUTO_LOAD_STATE, {
      type: "scroll",
      viewport: viewport({ scrollOffset: 2_400, contentSize: 3_200, timestampMs: 1_000 }),
      boundary: boundary(),
    }).state;
    const suppressed = transitionThreadHistoryAutoLoad(preRestore, {
      type: "sync",
      viewport: viewport({
        scrollOffset: 2_400,
        contentSize: 3_200,
        timestampMs: 1_050,
        suppressed: true,
      }),
      boundary: boundary(),
    }).state;
    expect(suppressed).toEqual({ phase: "idle", lastScroll: null });
    const postRestore = transitionThreadHistoryAutoLoad(suppressed, {
      type: "sync",
      viewport: viewport({ scrollOffset: 100, contentSize: 3_200, timestampMs: 1_100 }),
      boundary: boundary(),
    }).state;
    const scrollDownAfterRestore = transitionThreadHistoryAutoLoad(postRestore, {
      type: "scroll",
      viewport: viewport({ scrollOffset: 200, contentSize: 3_200, timestampMs: 1_150 }),
      boundary: boundary(),
    });
    expect(scrollDownAfterRestore.effect).toBeNull();

    const beforeManualSync = transitionThreadHistoryAutoLoad(
      INITIAL_THREAD_HISTORY_AUTO_LOAD_STATE,
      {
        type: "scroll",
        viewport: viewport({ scrollOffset: 1_000, contentSize: 4_000, timestampMs: 2_000 }),
        boundary: boundary({ hasMoreHistory: false }),
      },
    ).state;
    const afterManualSync = transitionThreadHistoryAutoLoad(beforeManualSync, {
      type: "sync",
      viewport: viewport({ scrollOffset: 1_000, contentSize: 10_000, timestampMs: 2_050 }),
      boundary: boundary({ hasMoreHistory: false, leadingItemId: "item-40" }),
    }).state;
    expect(afterManualSync).toEqual({ phase: "idle", lastScroll: null });
    const anchoredScroll = transitionThreadHistoryAutoLoad(afterManualSync, {
      type: "scroll",
      viewport: viewport({ scrollOffset: 7_000, contentSize: 10_000, timestampMs: 2_100 }),
      boundary: boundary({ hasMoreHistory: false, leadingItemId: "item-40" }),
    });
    expect(anchoredScroll.effect).toBeNull();
  });

  it("ignores iOS top and bottom rubber-band overscroll rebound", () => {
    const bottomOverscrolled = transitionThreadHistoryAutoLoad(
      INITIAL_THREAD_HISTORY_AUTO_LOAD_STATE,
      {
        type: "scroll",
        viewport: viewport({
          scrollOffset: 460,
          viewportSize: 800,
          contentSize: 1_200,
          timestampMs: 1_000,
        }),
        boundary: boundary({ hasMoreHistory: true }),
      },
    ).state;
    const bottomRebound = transitionThreadHistoryAutoLoad(bottomOverscrolled, {
      type: "scroll",
      viewport: viewport({
        scrollOffset: 400,
        viewportSize: 800,
        contentSize: 1_200,
        timestampMs: 1_080,
      }),
      boundary: boundary({ hasMoreHistory: true }),
    });
    expect(bottomRebound.effect).toBeNull();

    const topPull = transitionThreadHistoryAutoLoad(INITIAL_THREAD_HISTORY_AUTO_LOAD_STATE, {
      type: "intent-up",
      viewport: viewport({
        scrollOffset: -40,
        viewportSize: 800,
        contentSize: 4_000,
        timestampMs: 2_000,
      }),
      boundary: boundary({ hasMoreHistory: true }),
    });
    expect(topPull.effect).toBe("load");
    const topRebound = transitionThreadHistoryAutoLoad(topPull.state, {
      type: "scroll",
      viewport: viewport({
        scrollOffset: 0,
        viewportSize: 800,
        contentSize: 4_000,
        timestampMs: 2_060,
      }),
      boundary: boundary({ hasMoreHistory: true, loading: true }),
    });
    expect(topRebound.state.phase).toBe("loading");
    if (topRebound.state.phase === "loading") {
      expect(topRebound.state.continueLoading).toBe(true);
    }
  });
});
