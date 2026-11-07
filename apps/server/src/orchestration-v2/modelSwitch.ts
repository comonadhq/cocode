import {
  isCompactionCommandMessage,
  type ModelSelection,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
} from "@cocode/contracts";
import { modelSelectionsEqual } from "@cocode/shared/model";
import { runRanAfter } from "@cocode/shared/orchestrationV2ThreadError";

export function modelSwitchSince(
  projection: Pick<OrchestrationV2ThreadProjection, "runs" | "turnItems">,
  to: ModelSelection,
  baseline?: ModelSelection,
): Pick<Extract<OrchestrationV2TurnItem, { type: "user_message" }>, "modelSwitch"> {
  const shown = new Set(
    projection.turnItems.flatMap((item) =>
      item.type === "user_message" &&
      !(item.inputIntent === "queued_turn" && item.status === "pending") &&
      !item.messageId.startsWith("async-answer:") &&
      !isCompactionCommandMessage({ role: "user", ...item })
        ? [item.messageId]
        : [],
    ),
  );
  let previous: OrchestrationV2ThreadProjection["runs"][number] | undefined;
  for (const run of projection.runs) {
    if (run.status === "rolled_back" || run.status === "queued") continue;
    if (!shown.has(run.userMessageId) && run.contextHandoffId === null) continue;
    if (previous === undefined || runRanAfter(run, previous)) previous = run;
  }
  const from = previous?.modelSelection ?? baseline;
  return from === undefined || modelSelectionsEqual(from, to) ? {} : { modelSwitch: { from, to } };
}
