import {
  MessageId,
  RunId,
  TurnItemId,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
} from "@cocode/contracts";
import { expect, it, describe } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import { v2Now, v2Projection, v2ThreadId } from "./orchestrationV2TestFixtures.ts";
import {
  applyThreadHistoryPage,
  applyThreadStreamItem,
  initialThreadStreamState,
} from "./threadStream.ts";

const LATER = DateTime.makeUnsafe("2026-06-20T00:00:01.000Z");
const MESSAGE_ID = MessageId.make("msg-stream-delta");
const ITEM_ID = TurnItemId.make("item-stream-delta");
const RUN_ID = RunId.make("run-stream-delta");

function streamingProjection(text: string, streaming = true): OrchestrationV2ThreadProjection {
  const message: OrchestrationV2ConversationMessage = {
    id: MESSAGE_ID,
    threadId: v2ThreadId,
    runId: RUN_ID,
    nodeId: null,
    role: "assistant",
    text,
    attachments: [],
    streaming,
    createdBy: "agent",
    creationSource: "provider",
    createdAt: v2Now,
    updatedAt: v2Now,
  };
  const item: OrchestrationV2TurnItem = {
    id: ITEM_ID,
    type: "assistant_message",
    threadId: v2ThreadId,
    runId: RUN_ID,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 1,
    status: streaming ? "running" : "completed",
    title: null,
    startedAt: v2Now,
    completedAt: streaming ? null : LATER,
    updatedAt: v2Now,
    messageId: MESSAGE_ID,
    text,
    streaming,
  };
  return {
    ...v2Projection,
    messages: [message],
    turnItems: [item],
    visibleTurnItems: [
      {
        position: 0,
        visibility: "local",
        sourceThreadId: v2ThreadId,
        sourceItemId: ITEM_ID,
        item,
      },
    ],
  };
}

describe("applyThreadStreamItem text-delta", () => {
  it("applies matching text-deltas and leaves state intact on mismatch", () => {
    const seeded = applyThreadStreamItem(initialThreadStreamState, {
      kind: "snapshot",
      snapshotSequence: 10,
      projection: streamingProjection("Hel"),
    });
    const updated = applyThreadStreamItem(seeded, {
      kind: "text-delta",
      sequence: 11,
      target: "message",
      id: MESSAGE_ID,
      mirrorItemId: ITEM_ID,
      offset: 3,
      chunk: "lo",
      occurredAt: LATER,
    });
    expect(updated.sequence).toBe(11);
    expect(updated.projection?.messages[0]?.text).toBe("Hello");
    expect(updated.projection?.turnItems[0]).toMatchObject({ text: "Hello" });

    const mismatched = applyThreadStreamItem(updated, {
      kind: "text-delta",
      sequence: 12,
      target: "message",
      id: MESSAGE_ID,
      mirrorItemId: ITEM_ID,
      offset: 99,
      chunk: "!",
      occurredAt: LATER,
    });
    expect(mismatched).toBe(updated);
  });

  it("[control:sync-fix-48472-stream] restores pruned messages via applyThreadHistoryPage without overwriting live records", () => {
    const seeded = applyThreadStreamItem(initialThreadStreamState, {
      kind: "snapshot",
      snapshotSequence: 10,
      historyCursor: "cursor-1",
      hasMoreHistory: true,
      projection: streamingProjection("Live final", false),
    });
    const earlierId = MessageId.make("msg-earlier");
    const earlierItem: OrchestrationV2TurnItem = {
      id: TurnItemId.make("item-earlier"),
      type: "assistant_message",
      threadId: v2ThreadId,
      runId: RUN_ID,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 0,
      status: "completed",
      title: null,
      startedAt: v2Now,
      completedAt: v2Now,
      updatedAt: v2Now,
      messageId: earlierId,
      text: "Earlier pruned reply",
      streaming: false,
    };
    const duplicateLiveItem: OrchestrationV2TurnItem = {
      ...earlierItem,
      id: ITEM_ID,
      ordinal: 1,
      messageId: MESSAGE_ID,
      text: "Stale page copy",
    };

    const paged = applyThreadHistoryPage(seeded, "cursor-1", {
      snapshotSequence: 10,
      items: [
        {
          position: 0,
          visibility: "local",
          sourceThreadId: v2ThreadId,
          sourceItemId: earlierItem.id,
          item: earlierItem,
        },
        {
          position: 1,
          visibility: "local",
          sourceThreadId: v2ThreadId,
          sourceItemId: duplicateLiveItem.id,
          item: duplicateLiveItem,
        },
      ],
      nextCursor: null,
      hasMoreHistory: false,
    });

    expect(paged.projection?.messages.map((message) => [message.id, message.text])).toEqual([
      [earlierId, "Earlier pruned reply"],
      [MESSAGE_ID, "Live final"],
    ]);
  });
});
