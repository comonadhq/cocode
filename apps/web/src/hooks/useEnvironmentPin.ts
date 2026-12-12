import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@cocode/client-runtime/state/runtime";
import type { EnvironmentId, ResolvedKeybindingsConfig } from "@cocode/contracts";
import type { KeyboardEvent } from "react";

import { isProjectPinShortcut } from "../components/ProjectPinButton";
import { stackedThreadToast, toastManager } from "../components/ui/toast";
import { environmentCatalog } from "../connection/catalog";
import { useAtomCommand } from "../state/use-atom-command";

export function isPinnedSectionBoundary<T>(
  items: ReadonlyArray<T>,
  index: number,
  isPinned: (item: T) => boolean,
): boolean {
  return index > 0 && items.findIndex((item) => !isPinned(item)) === index;
}

export function handleHighlightedPinKeyDown<T>(
  event: KeyboardEvent<HTMLElement>,
  keybindings: ResolvedKeybindingsConfig,
  items: ReadonlyArray<T>,
  getId: (item: T) => string,
  onToggle: (item: T) => void,
): void {
  if (!isProjectPinShortcut(event, keybindings)) return;
  const highlighted = event.currentTarget.querySelector<HTMLElement>(
    "[data-highlighted][data-pin-item-id]",
  );
  const itemId = highlighted?.dataset.pinItemId;
  const item = itemId ? items.find((candidate) => getId(candidate) === itemId) : undefined;
  if (!item) return;
  event.preventDefault();
  event.stopPropagation();
  onToggle(item);
}

export function useSetEnvironmentPinned() {
  const setPinned = useAtomCommand(environmentCatalog.setPinned, { reportFailure: false });
  return (environmentId: EnvironmentId, pinned: boolean) => {
    void setPinned({ environmentId, pinned }).then((result) => {
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: pinned ? "Could not pin environment" : "Could not unpin environment",
            description:
              error instanceof Error
                ? error.message
                : pinned
                  ? "Failed to pin the environment."
                  : "Failed to unpin the environment.",
          }),
        );
      }
    });
  };
}
