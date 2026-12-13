import {
  MessageId,
  NodeId,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2Run,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from "@cocode/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { queuedRunsInDeliveryOrder } from "./QueuedRunOrder.ts";

const threadId = ThreadId.make("queue");
const providerInstanceId = ProviderInstanceId.make("codex");
type Delivery = Pick<OrchestrationV2ConversationMessage, "delegatedCompletion" | "notification">;
const completion: Delivery = {
  delegatedCompletion: {
    generation: 1,
    parentRunId: RunId.make("run:parent"),
    taskIds: [NodeId.make("task:child")],
  },
};
const wake: Delivery = {
  notification: {
    source: { kind: "background_task" },
    outcome: "updated",
    summary: "Background activity updated",
  },
};

function deliveryOrder(
  entries: ReadonlyArray<{
    id: string;
    time: string;
    position: number;
    delivery?: Delivery;
  }>,
) {
  const messages: OrchestrationV2ConversationMessage[] = [];
  const runs: OrchestrationV2Run[] = [];
  for (const [index, { id, time, position, delivery }] of entries.entries()) {
    const requestedAt = DateTime.makeUnsafe(`2026-01-01T${time}Z`);
    const runId = RunId.make("run:" + id);
    const userMessageId = MessageId.make("message:" + id);
    messages.push({
      id: userMessageId,
      threadId,
      runId,
      nodeId: null,
      role: "user",
      text: id,
      createdBy: delivery ? "agent" : "user",
      creationSource: delivery ? "provider" : "web",
      attachments: [],
      streaming: false,
      createdAt: requestedAt,
      updatedAt: requestedAt,
      ...delivery,
    });
    runs.push({
      id: runId,
      threadId,
      ordinal: index + 1,
      queuePosition: position,
      requestedAt,
      status: "queued",
      userMessageId,
      providerInstanceId,
      modelSelection: { instanceId: providerInstanceId, model: "gpt-5.4" },
      providerThreadId: null,
      rootNodeId: null,
      activeAttemptId: null,
      startedAt: null,
      completedAt: null,
      checkpointId: null,
      contextHandoffId: null,
    });
  }
  return queuedRunsInDeliveryOrder({ messages, runs }).map((run) => run.id);
}

describe("queued run delivery order", () => {
  it.each([
    { name: "completions", delivery: completion },
    { name: "notifications", delivery: wake },
  ])(
    "[control:sync-fix-52020] interleaves $name by request time and keeps manual queue order",
    ({ delivery }) => {
      expect(
        deliveryOrder([
          { id: "earlier", position: 3, time: "09:59:00", delivery },
          { id: "old", position: 2, time: "10:00:00" },
          { id: "moved", position: 1, time: "10:02:00" },
          { id: "later", position: 4, time: "10:03:00", delivery },
        ]),
      ).toEqual(["run:earlier", "run:moved", "run:old", "run:later"]);
    },
  );

  it("keeps independent positions for messages, notifications and completions", () => {
    expect(
      deliveryOrder([
        { id: "wake", position: 2, time: "10:00:00", delivery: wake },
        { id: "user", position: 3, time: "10:01:00" },
        { id: "completion", position: 1, time: "10:02:00", delivery: completion },
      ]),
    ).toEqual(["run:wake", "run:user", "run:completion"]);
  });

  it("keeps the position of a requeued notification ahead of earlier notifications", () => {
    expect(
      deliveryOrder([
        { id: "waiting", position: 2, time: "10:00:00", delivery: wake },
        { id: "requeued", position: 1, time: "10:05:00", delivery: wake },
      ]),
    ).toEqual(["run:requeued", "run:waiting"]);
  });
});
