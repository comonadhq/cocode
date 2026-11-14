import type {
  EnvironmentId,
  PullRequestDetailView,
  PullRequestRef,
  PullRequestConversationThread,
} from "@cocode/contracts";
import { canResolvePullRequestThread } from "@cocode/client-runtime/pull-request-editing";
import { useState } from "react";

import { pullRequestEnvironment } from "~/state/pullRequests";
import { useAtomCommand } from "~/state/use-atom-command";

import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";

export function PullRequestResolveThreadButton({
  environmentId,
  reference,
  detail,
  thread,
  onRefresh,
}: {
  environmentId: EnvironmentId;
  reference: PullRequestRef;
  detail: PullRequestDetailView;
  thread: Pick<PullRequestConversationThread, "id" | "isResolved" | "canResolve">;
  onRefresh: () => void;
}) {
  const [pending, setPending] = useState(false);
  const setThreadResolution = useAtomCommand(pullRequestEnvironment.setThreadResolution, {
    reportFailure: false,
  });
  if (!detail.capabilities.review.resolve || !canResolvePullRequestThread(detail, thread)) {
    return null;
  }

  const toggle = async () => {
    setPending(true);
    const result = await setThreadResolution({
      environmentId,
      input: { ...reference, threadId: thread.id, resolved: !thread.isResolved },
    });
    setPending(false);
    if (result._tag === "Failure") {
      toastManager.add({ type: "error", title: "The conversation could not be updated" });
      return;
    }
    onRefresh();
  };

  return (
    <Button
      size="xs"
      variant="ghost"
      className="shrink-0"
      disabled={pending}
      onClick={() => void toggle()}
    >
      {thread.isResolved ? "Unresolve" : "Resolve"}
    </Button>
  );
}
