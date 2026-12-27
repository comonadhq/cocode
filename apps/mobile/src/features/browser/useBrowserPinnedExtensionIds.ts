import type {
  BrowserExtensionId,
  InstalledBrowserExtension,
} from "@cocode/contracts/browserExtension";
import { useAtomValue } from "@effect/atom-react";
import * as AsyncResult from "effect/reactivity/AsyncResult";

import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";

/** Minimum window width (dp/pt) where pinned extension buttons fit beside the browser URL bar. */
export const MOBILE_TOOLBAR_PINNED_MIN_WIDTH = 600;
export const MOBILE_TOOLBAR_MAX_PINNED_ACTIONS = 4;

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
