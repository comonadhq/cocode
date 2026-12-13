import type { ModelSelection, ServerProvider } from "@cocode/contracts";

import type { EnvironmentThreadShell } from "./models.ts";

export function resolveUnstartedThreadModelSelection(
  thread: Pick<EnvironmentThreadShell, "modelSelection" | "latestRun" | "itemCount" | "runtime">,
  providers: ReadonlyArray<ServerProvider>,
  resolveDefault: () => ModelSelection | null,
): ModelSelection {
  const selection = thread.modelSelection;
  if (thread.latestRun !== null || thread.itemCount > 0 || thread.runtime) return selection;
  const provider = providers.find((entry) => entry.instanceId === selection.instanceId);
  const unusable =
    provider !== undefined &&
    (!provider.enabled ||
      provider.status === "disabled" ||
      (provider.installed === false &&
        !(provider.status === "warning" && provider.auth.status === "unknown")));
  return (unusable ? resolveDefault() : null) ?? selection;
}
