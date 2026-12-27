import type {
  BrowserExtensionId,
  BrowserExtensionTriggerActionResult,
  InstalledBrowserExtension,
} from "@cocode/contracts/browserExtension";
import { useAtomValue } from "@effect/atom-react";
import * as AsyncResult from "effect/reactivity/AsyncResult";

import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";

/** Minimum window width (dp/pt) where pinned extension buttons fit beside the browser URL bar. */
export const MOBILE_TOOLBAR_PINNED_MIN_WIDTH = 600;
export const MOBILE_TOOLBAR_MAX_PINNED_ACTIONS = 4;

export function settleExtensionTriggerForTab(input: {
  readonly originTabId: string;
  readonly currentTabId: string | null;
  readonly originGeneration: number;
  readonly currentGeneration: number;
  readonly mounted: boolean;
  readonly result:
    | { readonly _tag: "Success"; readonly value: BrowserExtensionTriggerActionResult }
    | { readonly _tag: "Failure" };
  readonly onCloseStalePopup: (tabId: string, popupId: string) => void;
}):
  | { readonly kind: "stale" }
  | { readonly kind: "failed" }
  | { readonly kind: "clicked" }
  | {
      readonly kind: "popup";
      readonly popup: Extract<BrowserExtensionTriggerActionResult, { outcome: "popup" }>["popup"];
    } {
  const isStale =
    !input.mounted ||
    input.currentGeneration !== input.originGeneration ||
    input.currentTabId !== input.originTabId;
  if (isStale) {
    if (input.result._tag === "Success" && input.result.value.outcome === "popup") {
      input.onCloseStalePopup(input.originTabId, input.result.value.popup.popupId);
    }
    return { kind: "stale" };
  }
  if (input.result._tag === "Failure") return { kind: "failed" };
  if (input.result.value.outcome === "popup") {
    return { kind: "popup", popup: input.result.value.popup };
  }
  return { kind: "clicked" };
}

export function togglePinnedExtensionId(
  current: ReadonlyArray<string>,
  extensionId: BrowserExtensionId,
): ReadonlyArray<string> {
  return current.includes(extensionId)
    ? current.filter((id) => id !== extensionId)
    : [...current, extensionId];
}

export function selectPinnedMobileExtensions(input: {
  readonly extensions: ReadonlyArray<InstalledBrowserExtension>;
  readonly pinnedIds: ReadonlyArray<string>;
  readonly suspended: boolean;
  readonly maxCount?: number;
}): ReadonlyArray<InstalledBrowserExtension> {
  if (input.suspended) return [];
  const enabledById = new Map<string, InstalledBrowserExtension>();
  for (const ext of input.extensions) {
    if (ext.enabled && ext.loadError === undefined) {
      enabledById.set(ext.extensionId, ext);
    }
  }
  const pinned: Array<InstalledBrowserExtension> = [];
  for (const id of input.pinnedIds) {
    const ext = enabledById.get(id);
    if (ext !== undefined) {
      pinned.push(ext);
      if (input.maxCount !== undefined && pinned.length >= input.maxCount) break;
    }
  }
  return pinned;
}

export function useBrowserPinnedExtensionIds() {
  const preferencesResult = useAtomValue(mobilePreferencesAtom);
  const savePreferences = useAtomCommand(saveMobilePreferences, { reportFailure: false });
  const pinnedIds = AsyncResult.isSuccess(preferencesResult)
    ? (preferencesResult.value.browserPinnedExtensionIds ?? [])
    : [];

  const togglePinned = (extensionId: BrowserExtensionId) => {
    void savePreferences({
      transform: (current) => ({
        browserPinnedExtensionIds: togglePinnedExtensionId(
          current.browserPinnedExtensionIds ?? [],
          extensionId,
        ),
      }),
    });
  };

  return { pinnedIds, togglePinned } as const;
}
