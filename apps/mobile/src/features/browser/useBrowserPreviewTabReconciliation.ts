import type { PreviewSessionSnapshot } from "@cocode/contracts/preview";
import { useEffect, useState } from "react";

import { latestBrowserTab } from "./browserTabs";

export interface BrowserPreviewTabReconciliationInput {
  readonly initialTabId: string | null;
  readonly tabs: ReadonlyArray<PreviewSessionSnapshot>;
  readonly loaded: boolean;
  readonly refreshCount: number;
  readonly focused: boolean;
  readonly onRefresh: () => void;
  readonly onClose: () => void;
  readonly onTabChanged?: () => void;
}

export interface BrowserPreviewTabReconciliation {
  readonly awaitingPendingTab: boolean;
  readonly tab: PreviewSessionSnapshot | null | undefined;
  readonly tabId: string | null;
  readonly selectedTabId: string | null;
  readonly selectTab: (next: string) => void;
}

export function useBrowserPreviewTabReconciliation({
  initialTabId,
  tabs,
  loaded,
  refreshCount,
  focused,
  onRefresh,
  onClose,
  onTabChanged,
}: BrowserPreviewTabReconciliationInput): BrowserPreviewTabReconciliation {
  const [selectedTabId, setSelectedTabId] = useState(initialTabId);
  const [pendingRequest, setPendingRequest] = useState<{
    readonly tabId: string;
    readonly baselineRefresh: number;
  } | null>(() =>
    initialTabId === null ? null : { tabId: initialTabId, baselineRefresh: refreshCount },
  );
  const hasPendingTab =
    pendingRequest !== null && tabs.some((entry) => entry.tabId === pendingRequest.tabId);
  if (pendingRequest !== null && (hasPendingTab || refreshCount > pendingRequest.baselineRefresh)) {
    setPendingRequest(null);
  }
  const awaitingPendingTab =
    pendingRequest !== null && !hasPendingTab && refreshCount <= pendingRequest.baselineRefresh;
  const tab = awaitingPendingTab
    ? undefined
    : (tabs.find((entry) => entry.tabId === selectedTabId) ?? latestBrowserTab(tabs));
  const tabId = tab?.tabId ?? null;
  if (tabId !== null && tabId !== selectedTabId) {
    onTabChanged?.();
    setSelectedTabId(tabId);
  }
  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- refreshes the preview list atom when mounting for a pending tab absent from cache
  useEffect(() => {
    if (awaitingPendingTab) onRefresh();
  }, [awaitingPendingTab, onRefresh]);
  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- closes the focused route through the navigator once the thread has no browser tabs left
  useEffect(() => {
    if (focused && loaded && !awaitingPendingTab && tabs.length === 0) onClose();
  }, [focused, loaded, awaitingPendingTab, tabs.length, onClose]);

  const selectTab = (next: string) => {
    onTabChanged?.();
    setSelectedTabId(next);
  };

  return { awaitingPendingTab, tab, tabId, selectedTabId, selectTab };
}
