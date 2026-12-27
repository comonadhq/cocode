import { scopeThreadRef } from "@cocode/client-runtime/environment";
import { EnvironmentId, ProjectId, ThreadId } from "@cocode/contracts/baseSchemas";
import type { DesktopPreviewBridge } from "@cocode/contracts/ipc";
import type { PreviewSessionSnapshot } from "@cocode/contracts/preview";
import { ServerConfig } from "@cocode/contracts/server";
import {
  DEFAULT_CLIENT_SETTINGS,
  DEFAULT_SERVER_SETTINGS,
  type ClientSettings,
} from "@cocode/contracts/settings";
import * as Schema from "effect/Schema";
import * as Atom from "effect/reactivity/Atom";
import { describe, expect, it, vi } from "vite-plus/test";

import { act, fakeTimers, render } from "../../test/render";

const mocks = vi.hoisted(() => ({
  getClientSettings: vi.fn<() => Promise<ClientSettings | null>>(),
  setClientSettings: vi.fn<(settings: ClientSettings) => Promise<void>>(),
  createTab: vi.fn<DesktopPreviewBridge["createTab"]>(),
  closeTab: vi.fn<DesktopPreviewBridge["closeTab"]>(),
  registerWebview: vi.fn<DesktopPreviewBridge["registerWebview"]>(),
  getPreviewConfig: vi.fn<DesktopPreviewBridge["getPreviewConfig"]>(),
  runAtomCommand: vi.fn(),
}));

vi.mock(import("@cocode/client-runtime/state/runtime"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    runAtomCommand: (...args: ReadonlyArray<unknown>) =>
      mocks.runAtomCommand.getMockImplementation()
        ? mocks.runAtomCommand(...args)
        : (actual.runAtomCommand as (...a: ReadonlyArray<unknown>) => unknown)(...args),
  };
});

vi.mock(import("~/env"), async (original) => ({ ...(await original()), isElectron: true }));

vi.mock(import("~/state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: () => true,
}));

vi.mock(import("~/localApi"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    ensureLocalApi: () => ({ ...actual.ensureLocalApi(), persistence: mocks as never }),
  };
});

// The Electron desktop bridge; a browser has none.
vi.mock(import("~/components/preview/previewBridge"), async (original) => ({
  ...(await original()),
  previewBridge: {
    createTab: mocks.createTab,
    closeTab: mocks.closeTab,
    registerWebview: mocks.registerWebview,
    getPreviewConfig: mocks.getPreviewConfig,
    onStateChange: () => () => {},
  } as never,
}));

vi.mock(import("~/components/preview/usePreviewBridge"), async (original) => ({
  ...(await original()),
  usePreviewBridge: () => undefined,
}));

import {
  __resetClientSettingsPersistenceForTests,
  ensureClientSettingsHydrated,
} from "~/hooks/useSettings";
import {
  readThreadPreviewState,
  reconcilePreviewServerSessions,
  resetPreviewStateForTests,
} from "~/previewStateStore";
import { appAtomRegistry, AppAtomRegistryProvider } from "~/rpc/atomRegistry";
import { environmentPresentations } from "~/state/presentation";
import { previewEnvironment } from "~/state/preview";
import { environmentThreadDetails, environmentThreadShells } from "~/state/threads";
import { makeThreadProjectionFixture } from "~/test-fixtures";
import { ElectronBrowserHost, startElectronBrowserHost } from "./ElectronBrowserHost";
import { previewRuntimeTabId } from "./previewRuntimeTabId";

const decodeServerConfig = Schema.decodeSync(ServerConfig);

const threadRef = scopeThreadRef(
  EnvironmentId.make("host-webview-order"),
  ThreadId.make("thread-webview-order"),
);

const snapshot = (tabId: string, updatedAt: string): PreviewSessionSnapshot => ({
  threadId: threadRef.threadId,
  tabId,
  navStatus: { _tag: "Success", url: `https://example.com/${tabId}`, title: tabId },
  canGoBack: false,
  canGoForward: false,
  updatedAt,
});

function setup(): Disposable {
  __resetClientSettingsPersistenceForTests();
  mocks.getClientSettings.mockReset().mockResolvedValue(DEFAULT_CLIENT_SETTINGS);
  mocks.setClientSettings.mockReset().mockResolvedValue(undefined);
  mocks.createTab.mockReset().mockResolvedValue(undefined);
  mocks.closeTab.mockReset().mockResolvedValue(undefined);
  mocks.registerWebview.mockReset().mockResolvedValue(undefined);
  mocks.getPreviewConfig.mockReset().mockResolvedValue({
    partition: "persist:cocode-preview-default",
    webPreferences: "contextIsolation=yes",
    preloadUrl: null,
  });
  mocks.runAtomCommand.mockReset();
  return {
    [Symbol.dispose]() {
      resetPreviewStateForTests();
      __resetClientSettingsPersistenceForTests();
    },
  };
}

async function renderHost() {
  await using stack = new AsyncDisposableStack();
  const screen = stack.use(
    await render(
      <AppAtomRegistryProvider>
        <ElectronBrowserHost />
      </AppAtomRegistryProvider>,
    ),
  );
  // Unmounting releases each tab on a close timer; run it now so it never fires in a later test.
  stack.defer(async () => {
    using _timers = fakeTimers();
    await screen.unmount();
    await vi.advanceTimersByTimeAsync(0);
  });
  await act(() => ensureClientSettingsHydrated());
  const environment = stack.move();
  return { container: screen.container, [Symbol.asyncDispose]: () => environment.disposeAsync() };
}

describe("ElectronBrowserHost", () => {
  it("never moves a tab's webview when the server reorders tabs by last update", async () => {
    using _state = setup();
    reconcilePreviewServerSessions(threadRef, {
      sessions: [
        snapshot("tab_7", "2026-01-01T00:00:01.000Z"),
        snapshot("tab_8", "2026-01-01T00:00:02.000Z"),
      ],
      serverEpoch: "server-a",
      revision: 1,
    });
    await using screen = await renderHost();

    const host = screen.container.querySelector("[data-electron-browser-host]")!;
    const webviews = () => [...host.querySelectorAll("webview")];
    const before = webviews();
    expect(before.map((node) => node.getAttribute("data-preview-server-tab")).toSorted()).toEqual([
      "tab_7",
      "tab_8",
    ]);

    // Electron destroys a webview's guest when its element leaves the DOM, so a reorder that
    // detaches and re-inserts the element blanks the tab.
    const detached: Node[] = [];
    const observer = new MutationObserver((records) => {
      for (const record of records) detached.push(...record.removedNodes);
    });
    observer.observe(host, { childList: true, subtree: true });

    await act(async () => {
      reconcilePreviewServerSessions(threadRef, {
        sessions: [
          snapshot("tab_8", "2026-01-01T00:00:02.000Z"),
          snapshot("tab_7", "2026-01-01T00:00:03.000Z"),
        ],
        serverEpoch: "server-a",
        revision: 2,
      });
    });
    observer.takeRecords().forEach((record) => detached.push(...record.removedNodes));
    observer.disconnect();

    expect(detached).toEqual([]);
    const after = webviews();
    expect(after).toHaveLength(2);
    expect(after.every((node, index) => node.isSameNode(before[index]!))).toBe(true);
  });

  it("waits for connected serverConfig and thread project metadata before latching a fallback profile", async () => {
    using _state = setup();
    const projectId = ProjectId.make("project-work");
    const envId = EnvironmentId.make("host-profile-latch");
    const ref = scopeThreadRef(envId, ThreadId.make("thread-profile-latch"));
    mocks.getClientSettings.mockResolvedValue({
      ...DEFAULT_CLIENT_SETTINGS,
      browserDefaultProfileId: "default",
      browserProfiles: [{ id: "work", name: "Work", kind: "persistent" }],
    });
    const baseConfig = decodeServerConfig({
      environment: {
        environmentId: envId,
        label: "Local",
        platform: { os: "darwin", arch: "arm64" },
        serverVersion: "1.0.0",
        orchestrationProtocolVersion: 2,
        capabilities: {},
      },
      auth: {
        policy: "loopback-browser",
        bootstrapMethods: ["one-time-token"],
        sessionMethods: ["browser-session-cookie"],
        sessionCookieName: "cocode_session",
      },
      cwd: "/workspace/project",
      keybindingsConfigPath: "/workspace/keybindings.json",
      keybindings: [],
      issues: [],
      providers: [],
      availableEditors: [],
      observability: {
        logsDirectoryPath: "/workspace/logs",
        localTracingEnabled: false,
        otlpTracesEnabled: false,
        otlpMetricsEnabled: false,
      },
      settings: {},
    });
    const configWithOverride: ServerConfig = {
      ...baseConfig,
      settings: {
        ...DEFAULT_SERVER_SETTINGS,
        projectSettingsOverrides: { [projectId]: { projectBrowserProfileId: "work" } },
      },
    };
    const configsAtom = Atom.make<ReadonlyMap<EnvironmentId, ServerConfig>>(new Map());
    const phaseAtom = Atom.make<"connected" | "disconnected">("connected");
    const emptyShellAtom =
      Atom.make<Atom.Type<ReturnType<typeof environmentThreadShells.threadShellAtom>>>(null);
    const quietAtom =
      Atom.make<Atom.Type<ReturnType<typeof environmentThreadDetails.quietThreadAtom>>>(null);

    const serverConfigsDesc = Object.getOwnPropertyDescriptor(
      environmentPresentations,
      "serverConfigsAtom",
    );
    Object.defineProperty(environmentPresentations, "serverConfigsAtom", {
      value: configsAtom,
      configurable: true,
    });
    vi.spyOn(environmentPresentations, "connectionPhaseAtom").mockReturnValue(
      phaseAtom as unknown as ReturnType<typeof environmentPresentations.connectionPhaseAtom>,
    );
    vi.spyOn(environmentThreadShells, "threadShellAtom").mockReturnValue(emptyShellAtom);
    vi.spyOn(environmentThreadDetails, "quietThreadAtom").mockReturnValue(quietAtom);
    try {
      reconcilePreviewServerSessions(ref, {
        sessions: [
          { ...snapshot("tab_latch", "2026-01-01T00:00:01.000Z"), threadId: ref.threadId },
        ],
        serverEpoch: "server-latch",
        revision: 1,
      });
      await using _screen = await renderHost();
      expect(mocks.getPreviewConfig).not.toHaveBeenCalled();

      const projection = makeThreadProjectionFixture();
      await act(async () => {
        appAtomRegistry.set(configsAtom, new Map([[envId, configWithOverride]]));
        appAtomRegistry.set(quietAtom, {
          environmentId: envId,
          projection: {
            ...projection,
            thread: { ...projection.thread, id: ref.threadId, projectId },
          },
        });
      });

      await vi.waitFor(() => {
        expect(mocks.getPreviewConfig).toHaveBeenCalledWith(envId, "work", expect.any(Boolean));
      });
    } finally {
      if (serverConfigsDesc) {
        Object.defineProperty(environmentPresentations, "serverConfigsAtom", serverConfigsDesc);
      }
      vi.restoreAllMocks();
    }
  });

  it("closes the owning preview session, acknowledges success/failure, and unmounts the webview when desktop requests closing a tab", async () => {
    using _state = setup();
    const closeListeners: Array<(request: { requestId: string; tabId: string }) => void> = [];
    const openLinkListeners: Array<
      (event: { tabId: string; url: string; background: boolean; requestId?: string }) => void
    > = [];
    const resolveCloseTab = vi.fn(async (_requestId: string, _closed: boolean) => undefined);
    const resolveOpenLink = vi.fn(async (_requestId: string, _tabId: string | null) => undefined);
    const previousDesktopBridge = window.desktopBridge;
    mocks.runAtomCommand.mockResolvedValue({ _tag: "Success", value: undefined });
    Object.defineProperty(window, "desktopBridge", {
      configurable: true,
      writable: true,
      value: {
        getWindowZoomFactor: () => 1,
        preview: {
          setAnnotationTheme: vi.fn(async () => undefined),
          setShown: vi.fn(async () => undefined),
          onPointerEvent: () => () => {},
          onOpenLink: (
            listener: (event: {
              tabId: string;
              url: string;
              background: boolean;
              requestId?: string;
            }) => void,
          ) => {
            openLinkListeners.push(listener);
            return () => {
              const idx = openLinkListeners.indexOf(listener);
              if (idx >= 0) openLinkListeners.splice(idx, 1);
            };
          },
          resolveOpenLink,
          onCloseTab: (listener: (request: { requestId: string; tabId: string }) => void) => {
            closeListeners.push(listener);
            return () => {
              const idx = closeListeners.indexOf(listener);
              if (idx >= 0) closeListeners.splice(idx, 1);
            };
          },
          resolveCloseTab,
          onTunnelAccessRequest: () => () => {},
          resolveTunnelAccess: vi.fn(async () => undefined),
        },
      },
    });
    const stopHost = startElectronBrowserHost();
    try {
      reconcilePreviewServerSessions(threadRef, {
        sessions: [
          snapshot("tab_keep", "2026-01-01T00:00:01.000Z"),
          snapshot("tab_ext", "2026-01-01T00:00:02.000Z"),
        ],
        serverEpoch: "server-close",
        revision: 1,
      });
      await using screen = await renderHost();

      const host = screen.container.querySelector("[data-electron-browser-host]")!;
      expect(host.querySelectorAll("webview")).toHaveLength(2);
      expect(Object.keys(readThreadPreviewState(threadRef).sessions).toSorted()).toEqual([
        "tab_ext",
        "tab_keep",
      ]);

      const extRuntimeId = previewRuntimeTabId(threadRef, "server-close", "tab_ext");
      const originalExtWebview = host.querySelector('[data-preview-server-tab="tab_ext"]')!;

      // Delayed failed close RPC keeps the original webview mounted until acknowledgement,
      // then restores the session without remounting and acknowledges closed: false.
      const delayedFail = Promise.withResolvers<{ _tag: "Failure"; cause: Error }>();
      mocks.runAtomCommand.mockReturnValueOnce(delayedFail.promise);
      await act(async () => {
        for (const listener of closeListeners) {
          listener({ requestId: "req-fail", tabId: extRuntimeId });
        }
      });
      expect(host.querySelectorAll("webview")).toHaveLength(2);
      expect(host.querySelector('[data-preview-server-tab="tab_ext"]')).toBe(originalExtWebview);
      await act(async () => {
        delayedFail.resolve({ _tag: "Failure", cause: new Error("denied") });
      });
      await vi.waitFor(() => {
        expect(resolveCloseTab).toHaveBeenCalledWith("req-fail", false);
      });
      expect(host.querySelector('[data-preview-server-tab="tab_ext"]')).toBe(originalExtWebview);
      expect(Object.keys(readThreadPreviewState(threadRef).sessions).toSorted()).toEqual([
        "tab_ext",
        "tab_keep",
      ]);

      // Successful close RPC removes the session, unmounts the webview, and acknowledges closed: true.
      await act(async () => {
        for (const listener of closeListeners) {
          listener({ requestId: "req-ok", tabId: extRuntimeId });
        }
      });

      await vi.waitFor(() => {
        expect(mocks.runAtomCommand).toHaveBeenCalledWith(
          appAtomRegistry,
          previewEnvironment.close,
          {
            environmentId: threadRef.environmentId,
            input: { threadId: threadRef.threadId, tabId: "tab_ext" },
          },
        );
        expect(resolveCloseTab).toHaveBeenCalledWith("req-ok", true);
      });
      await vi.waitFor(() => {
        expect(Object.keys(readThreadPreviewState(threadRef).sessions)).toEqual(["tab_keep"]);
        expect(host.querySelectorAll("webview")).toHaveLength(1);
      });

      // Correlates desktop open-link requests back to the newly created runtimeTabId.
      const keepRuntimeId = previewRuntimeTabId(threadRef, "server-close", "tab_keep");
      const openedSnap = snapshot("tab_opened", "2026-01-01T00:00:03.000Z");
      mocks.runAtomCommand.mockResolvedValueOnce({ _tag: "Success", value: openedSnap });
      await act(async () => {
        for (const listener of openLinkListeners) {
          listener({
            requestId: "open-req-1",
            tabId: keepRuntimeId,
            url: "chrome-extension://aeblfdkhhhdcdjpifhhbdiojplfjncoa/options.html",
            background: true,
          });
        }
      });
      await vi.waitFor(() => {
        expect(resolveOpenLink).toHaveBeenCalledWith(
          "open-req-1",
          previewRuntimeTabId(threadRef, "server-close", "tab_opened"),
        );
      });

      mocks.runAtomCommand.mockResolvedValueOnce({ _tag: "Failure", cause: new Error("blocked") });
      await act(async () => {
        for (const listener of openLinkListeners) {
          listener({
            requestId: "open-req-fail",
            tabId: keepRuntimeId,
            url: "https://1password.com/login",
            background: false,
          });
        }
      });
      await vi.waitFor(() => {
        expect(resolveOpenLink).toHaveBeenCalledWith("open-req-fail", null);
      });
    } finally {
      stopHost();
      if (previousDesktopBridge === undefined) {
        Reflect.deleteProperty(window, "desktopBridge");
      } else {
        Object.defineProperty(window, "desktopBridge", {
          configurable: true,
          writable: true,
          value: previousDesktopBridge,
        });
      }
    }
  });
});
