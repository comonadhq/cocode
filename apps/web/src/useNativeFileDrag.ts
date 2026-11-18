import {
  AuthFilesystemReadScope,
  AuthOrchestrationOperateScope,
  type EnvironmentId,
} from "@cocode/contracts";
import { useAtomValue } from "@effect/atom-react";
import type { DragEvent } from "react";

import { toastManager } from "./components/ui/toast";
import { appAtomRegistry } from "./rpc/atomRegistry";
import { hostEnvironmentIdAtom } from "./state/primaryEnvironment";
import { readEnvironmentScope, useEnvironmentScope } from "./state/session";

export function useNativeFileDrag(
  environmentId: EnvironmentId | null | undefined,
  resolvePath: (() => string | Promise<string>) | undefined,
) {
  const hostId = useAtomValue(hostEnvironmentIdAtom);
  const canRead = useEnvironmentScope(environmentId ?? null, AuthFilesystemReadScope);
  const canOperate = useEnvironmentScope(environmentId ?? null, AuthOrchestrationOperateScope);
  const bridge = typeof window === "undefined" ? undefined : window.desktopBridge;
  const startFileDrag = bridge?.startFileDrag;
  const platform = bridge?.getClientPlatform?.();
  if (
    !startFileDrag ||
    (platform !== "darwin" && platform !== "win32") ||
    !resolvePath ||
    !environmentId ||
    environmentId !== hostId ||
    !canRead ||
    !canOperate
  ) {
    return {};
  }

  return {
    draggable: true,
    onDragStart(event: DragEvent<HTMLElement>) {
      event.preventDefault();
      if (!event.nativeEvent.isTrusted) return;
      event.stopPropagation();

      const pending = new AbortController();
      const cancel = () => pending.abort();
      const listenerOptions = { capture: true, signal: pending.signal };
      window.addEventListener("pointerup", cancel, listenerOptions);
      window.addEventListener("mouseup", cancel, listenerOptions);
      window.addEventListener("blur", cancel, listenerOptions);
      const showFailure = (description: string) => {
        if (pending.signal.aborted) return;
        toastManager.add({ type: "error", title: "Unable to drag file", description });
      };
      void Promise.resolve()
        .then(resolvePath)
        .then((path) => {
          if (
            pending.signal.aborted ||
            appAtomRegistry.get(hostEnvironmentIdAtom) !== environmentId ||
            !readEnvironmentScope(environmentId, AuthFilesystemReadScope) ||
            !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)
          ) {
            return undefined;
          }
          return startFileDrag({ environmentId, path });
        })
        .then(
          (started) => {
            if (started === false) showFailure("The file is unavailable on this computer.");
          },
          (error: unknown) =>
            showFailure(error instanceof Error ? error.message : "The file is unavailable."),
        )
        .finally(cancel);
    },
  };
}
