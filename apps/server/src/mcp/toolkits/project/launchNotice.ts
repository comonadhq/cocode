import {
  CommandId,
  type EnvironmentId,
  MessageId,
  type ProjectId,
  type RunId,
  type ThreadId,
} from "@cocode/contracts/baseSchemas";
import type { OrchestrationV2Run } from "@cocode/contracts/orchestrationV2";
import { MAX_MCP_WAIT_TIMEOUT_MS } from "@cocode/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import { runOutcome } from "../../../orchestration-v2/RestartBackgroundNote.ts";
import { isTerminalRunStatus } from "../../../orchestration-v2/ThreadManagementService.ts";
import * as PeerForwarding from "../../../peer/PeerForwarding.ts";
import { readCaller } from "../../threadAccess.ts";

const noticeWaitMs = 24 * 60 * 60 * 1_000;

interface Launch {
  readonly callerId: ThreadId;
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  readonly runId: RunId;
  readonly link: string | undefined;
  readonly environmentId?: EnvironmentId;
}

export const deliverLaunchNotice = Effect.fn("mcp.deliverLaunchNotice")(function* (launch: Launch) {
  const { scope, threads } = yield* readCaller();
  const { environmentId, callerId, threadId, projectId, runId } = launch;
  if (scope.thread?.threadId !== callerId) return;
  const wait = { threadId, runId, untilDelegatedWorkSettled: true };
  let status: OrchestrationV2Run["status"] | "idle" | undefined;
  if (environmentId === undefined) {
    const result = yield* threads.waitForThread({ ...wait, projectId, timeoutMs: noticeWaitMs });
    const run = result.resultRun ?? result.run;
    status = result.timedOut || run === null ? undefined : runOutcome(run);
  } else {
    const peer = yield* Effect.serviceOption(PeerForwarding.PeerForwarding);
    if (Option.isNone(peer)) return;
    const result = yield* peer.value
      .waitForThread(scope, environmentId, { ...wait, timeoutMs: MAX_MCP_WAIT_TIMEOUT_MS })
      .pipe(
        Effect.repeat({
          while: (page) => page.timedOut && page.threadId === threadId && page.runId === runId,
          schedule: Schedule.spaced("1 second"),
        }),
        Effect.timeoutOption(noticeWaitMs),
      );
    if (Option.isNone(result) || result.value.threadId !== threadId || result.value.runId !== runId)
      return;
    status = result.value.resultRun?.status ?? result.value.status;
  }
  if (status === undefined || status === "idle" || !isTerminalRunStatus(status)) return;
  const { caller } = yield* readCaller();
  if (
    caller?.id !== callerId ||
    caller.archivedAt !== null ||
    caller.providerInstanceId !== scope.thread.providerInstanceId
  )
    return;
  const key = [callerId, environmentId ?? scope.environmentId, threadId, runId]
    .map((id) => `${id.length}:${id}`)
    .join("");
  const host = environmentId === undefined ? "" : ` environmentId ${environmentId}`;
  yield* threads.dispatch({
    type: "message.dispatch",
    commandId: CommandId.make(`server:launch-notice:${key}`),
    threadId: callerId,
    messageId: MessageId.make(`message:launch-notice:${key}`),
    text: `The thread you launched, ${launch.link ?? threadId}, ended with status ${status}. Read it with cocode_thread_read threadId ${threadId}${host}.`,
    notification: {
      source: { kind: "system", launchedThreadId: threadId },
      threads: [{ threadId, ...(environmentId === undefined ? {} : { environmentId }) }],
      outcome:
        status === "completed" || status === "failed"
          ? status
          : status === "rolled_back"
            ? "unknown"
            : "cancelled",
      summary: `Launched thread ${status}`,
    },
    attachments: [],
    dispatchMode: { type: "queue_after_active" },
    createdBy: "agent",
    creationSource: "server",
  });
});
