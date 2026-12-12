import type { ScopedThreadRef } from "@cocode/contracts";
import { useNavigate } from "@tanstack/react-router";

import { toastManager } from "./components/ui/toast";
import { useOwnerWindow } from "./lib/ownerWindow";
import { closeThreadPopout, openThreadPopout, useThreadPopoutStore } from "./threadPopoutStore";
import { buildThreadRouteParams } from "./threadRoutes";

export function popOutThread(threadRef: ScopedThreadRef): void {
  const reportFailure = (error?: unknown) => {
    toastManager.add({
      type: "error",
      title: "Could not open the thread window",
      ...(error instanceof Error ? { description: error.message } : {}),
    });
  };
  void openThreadPopout(threadRef).then((opened) => {
    if (!opened) reportFailure();
  }, reportFailure);
}

export function useReturnToMainWindow(): (() => void) | null {
  const view = useOwnerWindow();
  const navigate = useNavigate();
  const threadRef = useThreadPopoutStore(
    (state) => state.popouts.find((popout) => popout.window === view)?.threadRef,
  );
  if (threadRef === undefined) return null;
  return () => {
    closeThreadPopout(threadRef);
    void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(threadRef) });
  };
}
