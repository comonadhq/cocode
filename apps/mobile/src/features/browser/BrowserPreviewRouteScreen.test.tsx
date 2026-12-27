import {
  BrowserExtensionId,
  type InstalledBrowserExtension,
} from "@cocode/contracts/browserExtension";
import { PreviewTabId, type PreviewSessionSnapshot } from "@cocode/contracts/preview";
import { act, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

import { useBrowserPreviewTabReconciliation } from "./useBrowserPreviewTabReconciliation";
import {
  selectPinnedMobileExtensions,
  settleExtensionTriggerForTab,
  togglePinnedExtensionId,
} from "./useBrowserPinnedExtensionIds";

function makeTab(tabId: string): PreviewSessionSnapshot {
  return {
    threadId: "thread-1",
    tabId: PreviewTabId.make(tabId),
    navStatus: { _tag: "Idle" },
    canGoBack: false,
    canGoForward: false,
    runtime: "server",
    updatedAt: "2026-12-02T00:00:00.000Z",
  };
}

function StreamMountSpy({
  tabId,
  onMountStream,
}: {
  readonly tabId: string;
  readonly onMountStream: (tabId: string) => void;
}) {
  useEffect(() => {
    onMountStream(tabId);
  }, [tabId, onMountStream]);
  return <div data-tab={tabId} />;
}

function BrowserPreviewHarness(props: {
  readonly initialTabId: string | null;
  readonly tabs: ReadonlyArray<PreviewSessionSnapshot>;
  readonly loaded: boolean;
  readonly refreshCount: number;
  readonly focused: boolean;
  readonly onRefresh: () => void;
  readonly onClose: () => void;
  readonly onMountStream: (tabId: string) => void;
}) {
  const { awaitingPendingTab, tab, tabId } = useBrowserPreviewTabReconciliation({
    initialTabId: props.initialTabId,
    tabs: props.tabs,
    loaded: props.loaded,
    refreshCount: props.refreshCount,
    focused: props.focused,
    onRefresh: props.onRefresh,
    onClose: props.onClose,
  });
  if (awaitingPendingTab || !tab || tabId === null) {
    return <span data-loading="true" />;
  }
  return <StreamMountSpy tabId={tabId} onMountStream={props.onMountStream} />;
}

it("holds a requested initialTabId across a cached empty list until it reconciles, then closes if a fresh list is still empty [control:b01-preview-recovery-empty]", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const goBack = vi.fn();
  const refreshThreadPreviewTabs = vi.fn();
  const streamMounts: string[] = [];
  const onMountStream = (id: string) => streamMounts.push(id);
  const container = document.createElement("div");
  const root = createRoot(container);

  try {
    act(() =>
      root.render(
        <BrowserPreviewHarness
          initialTabId="tab-new"
          tabs={[]}
          loaded
          refreshCount={1}
          focused
          onRefresh={refreshThreadPreviewTabs}
          onClose={goBack}
          onMountStream={onMountStream}
        />,
      ),
    );
    expect(goBack).not.toHaveBeenCalled();
    expect(refreshThreadPreviewTabs).toHaveBeenCalledTimes(1);
    expect(container.querySelector("[data-loading='true']")).not.toBeNull();

    act(() =>
      root.render(
        <BrowserPreviewHarness
          initialTabId="tab-new"
          tabs={[makeTab("tab-new")]}
          loaded
          refreshCount={1}
          focused
          onRefresh={refreshThreadPreviewTabs}
          onClose={goBack}
          onMountStream={onMountStream}
        />,
      ),
    );
    expect(goBack).not.toHaveBeenCalled();
    expect(streamMounts).toEqual(["tab-new"]);

    act(() =>
      root.render(
        <BrowserPreviewHarness
          initialTabId="tab-new"
          tabs={[]}
          loaded
          refreshCount={1}
          focused
          onRefresh={refreshThreadPreviewTabs}
          onClose={goBack}
          onMountStream={onMountStream}
        />,
      ),
    );
    expect(goBack).toHaveBeenCalledTimes(1);
  } finally {
    act(() => root.unmount());
  }

  const goBackEmpty = vi.fn();
  const refreshEmpty = vi.fn();
  const emptyContainer = document.createElement("div");
  const emptyRoot = createRoot(emptyContainer);
  try {
    act(() =>
      emptyRoot.render(
        <BrowserPreviewHarness
          initialTabId="tab-new"
          tabs={[]}
          loaded
          refreshCount={1}
          focused
          onRefresh={refreshEmpty}
          onClose={goBackEmpty}
          onMountStream={() => {}}
        />,
      ),
    );
    expect(goBackEmpty).not.toHaveBeenCalled();

    act(() =>
      emptyRoot.render(
        <BrowserPreviewHarness
          initialTabId="tab-new"
          tabs={[]}
          loaded
          refreshCount={2}
          focused
          onRefresh={refreshEmpty}
          onClose={goBackEmpty}
          onMountStream={() => {}}
        />,
      ),
    );
    expect(goBackEmpty).toHaveBeenCalledTimes(1);
  } finally {
    act(() => emptyRoot.unmount());
    vi.unstubAllGlobals();
  }
});

it("does not overwrite a pending initialTabId with an older cached tab before the new tab arrives [control:b01-preview-recovery-stale]", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const goBack = vi.fn();
  const refreshThreadPreviewTabs = vi.fn();
  const streamMounts: string[] = [];
  const onMountStream = (id: string) => streamMounts.push(id);
  const container = document.createElement("div");
  const root = createRoot(container);

  try {
    act(() =>
      root.render(
        <BrowserPreviewHarness
          initialTabId="tab-new"
          tabs={[makeTab("tab-old")]}
          loaded
          refreshCount={1}
          focused
          onRefresh={refreshThreadPreviewTabs}
          onClose={goBack}
          onMountStream={onMountStream}
        />,
      ),
    );
    expect(streamMounts).toEqual([]);

    act(() =>
      root.render(
        <BrowserPreviewHarness
          initialTabId="tab-new"
          tabs={[makeTab("tab-old"), makeTab("tab-new")]}
          loaded
          refreshCount={1}
          focused
          onRefresh={refreshThreadPreviewTabs}
          onClose={goBack}
          onMountStream={onMountStream}
        />,
      ),
    );
    expect(streamMounts).toEqual(["tab-new"]);
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("pins and filters enabled mobile browser extensions while respecting Hard Stop and toolbar cap", () => {
  const makeExt = (
    id: string,
    overrides: Partial<InstalledBrowserExtension> = {},
  ): InstalledBrowserExtension => ({
    extensionId: BrowserExtensionId.make(id),
    name: `Ext ${id.slice(0, 4)}`,
    version: "1.0.0",
    manifestVersion: 3,
    sourceKind: "unpacked",
    artifactSha256: "a".repeat(64),
    enabled: true,
    permissions: [],
    optionalPermissions: [],
    hostPermissions: [],
    installedAt: "2026-12-27T00:00:00.000Z",
    requestsNativeMessaging: false,
    ...overrides,
  });

  const extA = makeExt("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
  const extB = makeExt("bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb");
  const extDisabled = makeExt("cccccccccccccccccccccccccccccccc", { enabled: false });
  const extErrored = makeExt("dddddddddddddddddddddddddddddddd", { loadError: "Invalid" });

  let pinned = togglePinnedExtensionId([], extA.extensionId);
  pinned = togglePinnedExtensionId(pinned, extB.extensionId);
  pinned = togglePinnedExtensionId(pinned, extDisabled.extensionId);
  pinned = togglePinnedExtensionId(pinned, extErrored.extensionId);
  expect(pinned).toEqual([
    extA.extensionId,
    extB.extensionId,
    extDisabled.extensionId,
    extErrored.extensionId,
  ]);

  const active = selectPinnedMobileExtensions({
    extensions: [extA, extB, extDisabled, extErrored],
    pinnedIds: pinned,
    suspended: false,
  });
  expect(active.map((ext) => ext.extensionId)).toEqual([extA.extensionId, extB.extensionId]);

  const capped = selectPinnedMobileExtensions({
    extensions: [extA, extB],
    pinnedIds: pinned,
    suspended: false,
    maxCount: 1,
  });
  expect(capped.map((ext) => ext.extensionId)).toEqual([extA.extensionId]);

  expect(
    selectPinnedMobileExtensions({
      extensions: [extA, extB],
      pinnedIds: pinned,
      suspended: true,
    }),
  ).toEqual([]);

  expect(togglePinnedExtensionId(pinned, extA.extensionId)).not.toContain(extA.extensionId);

  // S11: Late popup result after switching tabs or unmounting is discarded and closed on origin tab.
  const closedStale: Array<{ tabId: string; popupId: string }> = [];
  const staleSwitch = settleExtensionTriggerForTab({
    originTabId: "tab-a",
    currentTabId: "tab-b",
    originGeneration: 1,
    currentGeneration: 2,
    mounted: true,
    result: {
      _tag: "Success",
      value: {
        outcome: "popup",
        popup: { popupId: "popup-stale-1", extensionId: extA.extensionId, width: 320, height: 400 },
      },
    },
    onCloseStalePopup: (tabId, popupId) => closedStale.push({ tabId, popupId }),
  });
  expect(staleSwitch).toEqual({ kind: "stale" });
  expect(closedStale).toEqual([{ tabId: "tab-a", popupId: "popup-stale-1" }]);

  const freshOutcome = settleExtensionTriggerForTab({
    originTabId: "tab-a",
    currentTabId: "tab-a",
    originGeneration: 2,
    currentGeneration: 2,
    mounted: true,
    result: {
      _tag: "Success",
      value: {
        outcome: "popup",
        popup: { popupId: "popup-live", extensionId: extA.extensionId, width: 320, height: 400 },
      },
    },
    onCloseStalePopup: (tabId, popupId) => closedStale.push({ tabId, popupId }),
  });
  expect(freshOutcome).toEqual({
    kind: "popup",
    popup: { popupId: "popup-live", extensionId: extA.extensionId, width: 320, height: 400 },
  });
  expect(closedStale).toHaveLength(1);
});
