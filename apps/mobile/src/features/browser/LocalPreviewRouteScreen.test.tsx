import {
  AuthOrchestrationReadScope,
  EnvironmentId,
  PreviewTabId,
  ThreadId,
} from "@cocode/contracts";
import { requirePresent } from "@cocode/shared/testing/requirePresent";
import type { ComponentProps, ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

import type { TunnelWebView } from "./TunnelWebView";

const { Children, tunnel, loaded, state, navigate, goBack, openStreamedTab } = vi.hoisted(() => {
  const tunnel: { props: ComponentProps<typeof TunnelWebView> | null } = { props: null };
  const state = {
    canOpen: true,
    canRead: true,
    focused: true,
  };
  return {
    Children: ({ children }: { children?: ReactNode }) => <>{children}</>,
    tunnel,
    loaded: [] as string[],
    state,
    navigate: vi.fn(),
    goBack: vi.fn(),
    openStreamedTab: vi.fn(),
  };
});

vi.mock("react-native", () => ({ View: Children }));
vi.mock("react-native-safe-area-context", () => ({
  SafeAreaView: Children,
  useSafeAreaInsets: () => ({ bottom: 0 }),
}));
vi.mock("@react-navigation/native", () => ({
  useNavigation: () => ({ navigate, goBack }),
  useIsFocused: () => state.focused,
}));
vi.mock("@effect/atom-react", () => ({
  useAtomValue: () => state.canOpen,
}));
vi.mock("../../components/ui/AppText", () => ({ AppText: Children }));
vi.mock("../../components/ui/Button", () => ({
  Button: ({
    label,
    disabled,
    onPress,
  }: {
    label: string;
    disabled?: boolean;
    onPress?: () => void;
  }) => (
    <button disabled={disabled} onClick={onPress}>
      {label}
    </button>
  ),
}));
vi.mock("../../components/ui/Dialog", () => ({ alert: vi.fn() }));
vi.mock("../../components/ui/EmptyState", () => ({
  EmptyState: ({ title }: { title: string }) => <p>{title}</p>,
}));
vi.mock("../../components/ui/Notice", () => ({
  Notice: ({ message }: { message: string }) => <p>{message}</p>,
}));
vi.mock("../../state/entities", () => ({ useEnvironmentPreviewTunnelOff: () => false }));
vi.mock("../../state/environments", () => ({
  useEnvironments: () => ({ presentationById: new Map() }),
}));
vi.mock("../../state/preview", () => ({
  previewEnvironment: { open: { permissionAtom: () => "preview-open-permission" } },
}));
vi.mock("../../state/session", () => ({
  useEnvironmentScope: (_environmentId: EnvironmentId, scope: string) =>
    scope === AuthOrchestrationReadScope ? state.canRead : false,
  readEnvironmentScope: (_environmentId: EnvironmentId, scope: string) =>
    scope === AuthOrchestrationReadScope ? state.canRead : false,
}));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: () => openStreamedTab,
}));
vi.mock("../settings/appearance/AppearancePreferencesProvider", () => ({
  useAppearancePreferences: () => ({ themeVariables: {} }),
}));
vi.mock("./BrowserBar", () => ({
  BrowserChrome: ({
    children,
  }: {
    children: (page: { topInset: number; onScrollDirection: () => void }) => ReactNode;
  }) => children({ topInset: 0, onScrollDirection: () => {} }),
}));
vi.mock("./TunnelWebView", () => ({
  TunnelWebView: (props: ComponentProps<typeof TunnelWebView>) => {
    tunnel.props = props;
    loaded.push(props.url);
    return null;
  },
}));

import { LocalPreviewRouteScreen, LocalPreviewScreen } from "./LocalPreviewRouteScreen";

function resetMocks() {
  state.canOpen = true;
  state.canRead = true;
  state.focused = true;
  tunnel.props = null;
  loaded.length = 0;
  navigate.mockReset();
  goBack.mockReset();
  openStreamedTab.mockReset();
}

it("drops a page's unroutable notice when the next page commits, so that page's report shows", () => {
  resetMocks();
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const container = document.createElement("div");
  const root = createRoot(container);
  const view = () => requirePresent(tunnel.props);
  act(() =>
    root.render(
      <LocalPreviewScreen
        environmentId={EnvironmentId.make("environment")}
        url="http://localhost:3000/"
        onClose={() => {}}
      />,
    ),
  );

  act(() => view().onUnroutable?.({ reason: "loopback", url: "http://127.0.0.1:3000/x.png" }));
  expect(container.textContent).toContain("This page also loads 127.0.0.1:3000");

  act(() => {
    view().onPageCommit?.();
    view().onNavigationChange({
      url: "http://localhost:3000/about",
      title: "About",
      loading: true,
      canGoBack: true,
      canGoForward: false,
    });
  });
  act(() => view().onUnroutable?.({ reason: "insecure", url: "http://localhost:3000/about" }));

  expect(container.textContent).toContain("This page needs a secure connection");
  expect(container.textContent).not.toContain("This page also loads");
  act(() => root.unmount());
});

it("gives the webview only web addresses from the route, on open and on a later link", () => {
  resetMocks();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const root = createRoot(document.createElement("div"));
  const show = (url: string) => {
    loaded.length = 0;
    act(() =>
      root.render(<LocalPreviewRouteScreen route={{ params: { environmentId: "env-1", url } }} />),
    );
    return loaded.at(-1);
  };

  try {
    expect(show("http://0.0.0.0:5173/app")).toBe("http://localhost:5173/app");
    expect(show("javascript:document.title='x'")).toBe("");
    expect(show("https://example.com/docs")).toBe("https://example.com/docs");
    expect(show("file:///data/local/tmp/a.html")).toBe("");
    expect(show("intent://example.com#Intent;scheme=http;end")).toBe("");
  } finally {
    act(() => root.unmount());
  }
});

it("opens a new streamed tab with runtime server, deduplicates taps, and drops late navigation after unmount [control:b01-local-preview-runtime]", async () => {
  resetMocks();
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const pending = Promise.withResolvers<{
    readonly _tag: "Success";
    readonly value: { readonly tabId: PreviewTabId };
  }>();
  openStreamedTab.mockReturnValue(pending.promise);

  const container = document.createElement("div");
  const root = createRoot(container);
  const environmentId = EnvironmentId.make("env-1");
  const threadId = ThreadId.make("thread-1");

  try {
    act(() =>
      root.render(
        <LocalPreviewScreen
          environmentId={environmentId}
          url="http://localhost:3000/app"
          streamedFrom={{ threadId }}
          onClose={() => {}}
        />,
      ),
    );
    act(() =>
      requirePresent(tunnel.props).onUnroutable?.({
        reason: "loopback",
        url: "http://127.0.0.1:18991/blocked.png",
      }),
    );

    const button = requirePresent(container.querySelector("button"));
    expect(button.textContent).toBe("Open in streamed browser");

    act(() => {
      button.click();
      button.click();
    });

    expect(openStreamedTab).toHaveBeenCalledTimes(1);
    expect(openStreamedTab).toHaveBeenCalledWith(
      {
        environmentId,
        input: { threadId, url: "http://localhost:3000/app", runtime: "server" },
      },
      { signal: expect.any(AbortSignal) },
    );

    await act(async () => {
      pending.resolve({ _tag: "Success", value: { tabId: PreviewTabId.make("tab-server-1") } });
      await pending.promise;
    });

    expect(navigate).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledWith("ThreadBrowserPreview", {
      environmentId,
      threadId,
      tabId: PreviewTabId.make("tab-server-1"),
    });

    // Blur and refocus while an open request is still in flight: abort it and drop its late reply.
    const staleAfterBlur = Promise.withResolvers<{
      readonly _tag: "Success";
      readonly value: { readonly tabId: PreviewTabId };
    }>();
    let staleSignal: AbortSignal | undefined;
    openStreamedTab.mockReset();
    openStreamedTab.mockImplementation(
      (_value: unknown, call?: { readonly signal?: AbortSignal }) => {
        staleSignal = call?.signal;
        return staleAfterBlur.promise;
      },
    );
    navigate.mockReset();

    act(() => {
      button.click();
    });
    expect(staleSignal?.aborted).toBe(false);

    state.focused = false;
    act(() =>
      root.render(
        <LocalPreviewScreen
          environmentId={environmentId}
          url="http://localhost:3000/app"
          streamedFrom={{ threadId }}
          onClose={() => {}}
        />,
      ),
    );
    expect(staleSignal?.aborted).toBe(true);

    state.focused = true;
    act(() =>
      root.render(
        <LocalPreviewScreen
          environmentId={environmentId}
          url="http://localhost:3000/app"
          streamedFrom={{ threadId }}
          onClose={() => {}}
        />,
      ),
    );

    await act(async () => {
      staleAfterBlur.resolve({
        _tag: "Success",
        value: { tabId: PreviewTabId.make("tab-stale-after-blur") },
      });
      await staleAfterBlur.promise;
    });
    expect(navigate).not.toHaveBeenCalled();

    const late = Promise.withResolvers<{
      readonly _tag: "Success";
      readonly value: { readonly tabId: PreviewTabId };
    }>();
    let unmountSignal: AbortSignal | undefined;
    openStreamedTab.mockReset();
    openStreamedTab.mockImplementation(
      (_value: unknown, call?: { readonly signal?: AbortSignal }) => {
        unmountSignal = call?.signal;
        return late.promise;
      },
    );
    navigate.mockReset();

    act(() => {
      button.click();
    });
    expect(unmountSignal?.aborted).toBe(false);
    act(() => root.unmount());
    expect(unmountSignal?.aborted).toBe(true);

    await act(async () => {
      late.resolve({ _tag: "Success", value: { tabId: PreviewTabId.make("tab-late") } });
      await late.promise;
    });

    expect(navigate).not.toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
  }
});

it("gates new streamed tab creation on preview:operate while allowing read-only existing-tab opens [control:b01-local-preview-auth]", () => {
  resetMocks();
  state.canOpen = false;
  state.canRead = true;
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const container = document.createElement("div");
  const root = createRoot(container);
  const environmentId = EnvironmentId.make("env-1");
  const threadId = ThreadId.make("thread-1");

  try {
    act(() =>
      root.render(
        <LocalPreviewScreen
          environmentId={environmentId}
          url="http://localhost:3000/app"
          streamedFrom={{ threadId }}
          onClose={() => {}}
        />,
      ),
    );
    act(() =>
      requirePresent(tunnel.props).onUnroutable?.({
        reason: "loopback",
        url: "http://127.0.0.1:18991/blocked.png",
      }),
    );
    expect(container.querySelector("button")).toBeNull();

    act(() =>
      root.render(
        <LocalPreviewScreen
          environmentId={environmentId}
          url="http://localhost:3000/app"
          streamedFrom={{ threadId, tabId: "tab-existing" }}
          onClose={() => {}}
        />,
      ),
    );
    const button = requirePresent(container.querySelector("button"));
    act(() => button.click());
    expect(openStreamedTab).not.toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledWith("ThreadBrowserPreview", {
      environmentId,
      threadId,
      tabId: "tab-existing",
    });

    navigate.mockReset();
    state.canRead = false;
    act(() =>
      root.render(
        <LocalPreviewScreen
          environmentId={environmentId}
          url="http://localhost:3000/app"
          streamedFrom={{ threadId, tabId: "tab-existing" }}
          onClose={() => {}}
        />,
      ),
    );
    expect(container.querySelector("button")).toBeNull();
  } finally {
    act(() => root.unmount());
  }
});
