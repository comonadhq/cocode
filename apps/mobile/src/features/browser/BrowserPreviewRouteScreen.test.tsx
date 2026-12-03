import { PreviewTabId, type PreviewSessionSnapshot } from "@cocode/contracts";
import * as Option from "effect/Option";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

const { Children, goBack, refreshThreadPreviewTabs, streamMounts, state } = vi.hoisted(() => {
  const state: {
    focused: boolean;
    tabs: ReadonlyArray<PreviewSessionSnapshot>;
    loaded: boolean;
    refreshCount: number;
  } = {
    focused: true,
    tabs: [],
    loaded: true,
    refreshCount: 1,
  };
  const streamMounts: string[] = [];
  return {
    Children: ({ children }: { children?: ReactNode }) => <>{children}</>,
    goBack: vi.fn(),
    refreshThreadPreviewTabs: vi.fn(),
    streamMounts,
    state,
  };
});

vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  View: Children,
}));
vi.mock("react-native-safe-area-context", () => ({
  SafeAreaView: Children,
  useSafeAreaInsets: () => ({ bottom: 0 }),
}));
vi.mock("@react-navigation/native", () => ({
  useNavigation: () => ({ goBack }),
  useIsFocused: () => state.focused,
}));
vi.mock("../../components/ui/SheetHeader", () => ({ SheetHeader: Children }));
vi.mock("../../components/ui/AppActivityIndicator", () => ({
  AppActivityIndicator: () => <span data-loading="true" />,
}));
vi.mock("../../components/ui/Dialog", () => ({ alert: vi.fn() }));
vi.mock("../../components/ui/ControlPill", () => ({ ControlPill: () => null }));
vi.mock("../../components/ui/Menu", () => ({ Menu: Children }));
vi.mock("../../components/ui/useBarInset", () => ({ useContentTopInset: () => 0 }));
vi.mock("../../lib/appState", () => ({ useAppForeground: () => true }));
vi.mock("../../state/session", () => ({
  usePreparedConnection: () => Option.none(),
}));
vi.mock("../settings/appearance/AppearancePreferencesProvider", () => ({
  useAppearancePreferences: () => ({ themeVariables: {} }),
}));
vi.mock("../../state/preview", () => ({
  useThreadServerBrowserTabs: () => ({ tabs: state.tabs, loaded: state.loaded }),
  useThreadPreviewRefreshCount: () => state.refreshCount,
  refreshThreadPreviewTabs,
}));
vi.mock("./BrowserBar", () => ({
  BrowserChrome: ({
    children,
  }: {
    children: (page: { onScrollDirection: () => void }) => ReactNode;
  }) => children({ onScrollDirection: () => {} }),
}));
vi.mock("./BrowserTabMenu", () => ({ BrowserTabMenu: () => null }));
vi.mock("./PreviewStreamWebView", () => ({
  PreviewStreamWebView: ({ tabId }: { tabId: string }) => {
    streamMounts.push(tabId);
    return <div data-tab={tabId} />;
  },
}));

import { BrowserPreviewRouteScreen } from "./BrowserPreviewRouteScreen";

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

function resetMocks() {
  state.focused = true;
  state.tabs = [];
  state.loaded = true;
  state.refreshCount = 1;
  goBack.mockReset();
  refreshThreadPreviewTabs.mockReset();
  streamMounts.length = 0;
}

it("holds a requested initialTabId across a cached empty list until it reconciles, then closes if a fresh list is still empty [control:b01-preview-recovery-empty]", () => {
  resetMocks();
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const container = document.createElement("div");
  const root = createRoot(container);
  const route = {
    params: { environmentId: "env-1", threadId: "thread-1", tabId: "tab-new" },
  };

  try {
    act(() => root.render(<BrowserPreviewRouteScreen route={route} />));
    expect(goBack).not.toHaveBeenCalled();
    expect(refreshThreadPreviewTabs).toHaveBeenCalledTimes(1);
    expect(container.querySelector("[data-loading='true']")).not.toBeNull();

    state.tabs = [makeTab("tab-new")];
    act(() => root.render(<BrowserPreviewRouteScreen route={route} />));
    expect(goBack).not.toHaveBeenCalled();
    expect(streamMounts).toEqual(["tab-new"]);

    state.tabs = [];
    act(() => root.render(<BrowserPreviewRouteScreen route={route} />));
    expect(goBack).toHaveBeenCalledTimes(1);
  } finally {
    act(() => root.unmount());
  }

  resetMocks();
  const emptyContainer = document.createElement("div");
  const emptyRoot = createRoot(emptyContainer);
  try {
    act(() => emptyRoot.render(<BrowserPreviewRouteScreen route={route} />));
    expect(goBack).not.toHaveBeenCalled();

    state.refreshCount = 2;
    act(() => emptyRoot.render(<BrowserPreviewRouteScreen route={route} />));
    expect(goBack).toHaveBeenCalledTimes(1);
  } finally {
    act(() => emptyRoot.unmount());
  }
});

it("does not overwrite a pending initialTabId with an older cached tab before the new tab arrives [control:b01-preview-recovery-stale]", () => {
  resetMocks();
  state.tabs = [makeTab("tab-old")];
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const container = document.createElement("div");
  const root = createRoot(container);
  const route = {
    params: { environmentId: "env-1", threadId: "thread-1", tabId: "tab-new" },
  };

  try {
    act(() => root.render(<BrowserPreviewRouteScreen route={route} />));
    expect(streamMounts).toEqual([]);

    state.tabs = [makeTab("tab-old"), makeTab("tab-new")];
    act(() => root.render(<BrowserPreviewRouteScreen route={route} />));
    expect(streamMounts).toEqual(["tab-new"]);
  } finally {
    act(() => root.unmount());
  }
});
