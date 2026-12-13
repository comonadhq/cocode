import { ensureClientSettingsHydrated, getClientSettings } from "~/hooks/useSettings";
import { requestConfirmDialog } from "~/confirmDialog";

const pendingConfirmations = new Map<Pick<Window, "closed">, number>();

/** Whether a terminal-close action is waiting on settings or user confirmation. */
export function isTerminalCloseConfirmPending(view: Pick<Window, "closed">): boolean {
  return pendingConfirmations.has(view);
}

export async function confirmTerminalClose(
  labels: readonly [string, ...string[]],
  view: Pick<Window, "closed">,
): Promise<boolean> {
  pendingConfirmations.set(view, (pendingConfirmations.get(view) ?? 0) + 1);
  try {
    let shouldConfirm = true;
    try {
      await ensureClientSettingsHydrated();
      shouldConfirm = getClientSettings().confirmTerminalClose;
    } catch {
      // If saved settings cannot be read, keep the destructive confirmation.
    }
    if (view.closed) return false;
    if (!shouldConfirm) return true;
    return (
      (await requestConfirmDialog(
        labels.length === 1
          ? [
              `Close terminal "${labels[0]}"?`,
              "This stops the running process and clears its history.",
            ].join("\n")
          : [
              `Close ${labels.length} terminals?`,
              `This stops their running processes and clears their histories: ${labels
                .map((label) => `"${label}"`)
                .join(", ")}.`,
            ].join("\n"),
        { variant: "destructive" },
        view,
      )) ?? false
    );
  } catch {
    return false;
  } finally {
    const remaining = (pendingConfirmations.get(view) ?? 1) - 1;
    if (remaining === 0) pendingConfirmations.delete(view);
    else pendingConfirmations.set(view, remaining);
  }
}
