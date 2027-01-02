import { EnvironmentId, ThreadId } from "@cocode/contracts/baseSchemas";
import {
  BUILT_IN_BROWSER_PROFILES,
  DEFAULT_BROWSER_PROFILE_ID,
} from "@cocode/contracts/browserProfile";
import {
  DEFAULT_PREVIEW_APPEARANCE,
  DEFAULT_PREVIEW_ZOOM_FACTOR,
  FILL_PREVIEW_VIEWPORT,
  type PreviewListProfilesResult,
} from "@cocode/contracts/preview";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { type ComponentProps } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { previewEnvironment } from "~/state/preview";

import type { PreviewableServer } from "./useDiscoveredLocalServers";

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(async (_tabId: string, _url: string): Promise<void> => undefined),
  rememberPreviewUrl: vi.fn(),
  readPreparedConnection: vi.fn(() => ({ httpBaseUrl: "http://172.25.85.75:3773" })),
  readEnvironmentScope: vi.fn((_environmentId?: unknown, _scope?: unknown) => true),
  setAnnotationSendEnabled: vi.fn(async (_tabId: string, _enabled: boolean): Promise<void> => {}),
  cancelPickElement: vi.fn(async (_tabId: string) => undefined),
  openPictureInPicture: vi.fn(async (_tabId: string): Promise<void> => undefined),
  closePictureInPicture: vi.fn(async (_tabId: string): Promise<void> => undefined),
  pickElement: vi.fn(),
  addPreviewAnnotation: vi.fn(),
  addImage: vi.fn(),
  pictureInPicture: false,
  showEmptyState: false,
  idleServerTab: false,
  idleDesktopTab: false,
  idleDesktopOverlay: false,
  loading: false,
  unreachableDesktopOverlay: false,
  nativeServerTab: false,
  streamedServerTab: false,
  serverEpoch: null as string | null,
  servers: [] as PreviewableServer[],
  recordingTabIds: new Set<string>(),
  recordingRuntimeTabId: null as string | null,
  recordVisitForThread: vi.fn(),
  captureScreenshot: vi.fn(),
  stopBrowserRecording: vi.fn(),
  readArtifact: vi.fn(async (_path: string) => new Uint8Array([1, 2, 3])),
  snapshotProfileId: undefined as string | undefined,
  supportsServerBrowser: false,
  listExtensions: vi.fn(async () => ({
    extensions: [] as Array<Record<string, unknown>>,
    suspended: false,
    nativeMessagingEnabled: false,
  })),
  listExtensionActions: vi.fn(async () => ({
    suspended: false,
    nativeMessagingEnabled: false,
    actions: [] as Array<Record<string, unknown>>,
  })),
  setExtensionsSuspended: vi.fn(async (input: { readonly suspended: boolean }) => ({
    profileId: "default",
    suspended: input.suspended,
    nativeMessagingEnabled: false,
    extensions: [] as Array<Record<string, unknown>>,
  })),
  setExtensionEnabled: vi.fn(async () => undefined),
  triggerExtensionAction: vi.fn(async () => ({ outcome: "clicked" as const })),
  openExtensionOptions: vi.fn(async () => undefined),
  onExtensionStateChange: vi.fn(
    (_listener: (event: Record<string, unknown>) => void) => () => undefined,
  ),
}));

const STUB_BROWSER_DEFAULTS = {
  viewport: FILL_PREVIEW_VIEWPORT,
  zoomFactor: DEFAULT_PREVIEW_ZOOM_FACTOR,
  appearance: DEFAULT_PREVIEW_APPEARANCE,
  autoShowFloatingPreview: true,
  profiles: BUILT_IN_BROWSER_PROFILES,
  profileId: DEFAULT_BROWSER_PROFILE_ID,
};

// The desktop bridge only exists inside Electron; the view reads it once at import.
vi.mock(import("./previewBridge"), async (original) => ({
  ...(await original()),
  previewBridge: {
    navigate: mocks.navigate,
    pickElement: mocks.pickElement,
    captureScreenshot: mocks.captureScreenshot,
    readArtifact: mocks.readArtifact,
    revealArtifact: vi.fn(async () => undefined),
    annotationVoice: { onEvent: () => () => {}, update: async () => {} },
    setAnnotationSendEnabled: mocks.setAnnotationSendEnabled,
    cancelPickElement: mocks.cancelPickElement,
    refresh: vi.fn(async () => undefined),
    goBack: vi.fn(async () => undefined),
    goForward: vi.fn(async () => undefined),
    hardReload: vi.fn(async () => undefined),
    openDevTools: vi.fn(async () => undefined),
    setColorScheme: vi.fn(async () => undefined),
    zoomIn: vi.fn(async () => undefined),
    zoomOut: vi.fn(async () => undefined),
    resetZoom: vi.fn(async () => undefined),
    clearCookies: vi.fn(async () => undefined),
    clearCache: vi.fn(async () => undefined),
    pictureInPicture: {
      open: mocks.openPictureInPicture,
      close: mocks.closePictureInPicture,
    },
    findInPage: vi.fn(async () => undefined),
    stopFindInPage: vi.fn(async () => undefined),
    onFindResult: vi.fn(() => () => undefined),
    listExtensions: mocks.listExtensions,
    listExtensionActions: mocks.listExtensionActions,
    setExtensionsSuspended: mocks.setExtensionsSuspended,
    setExtensionEnabled: mocks.setExtensionEnabled,
    triggerExtensionAction: mocks.triggerExtensionAction,
    openExtensionOptions: mocks.openExtensionOptions,
    onExtensionStateChange: mocks.onExtensionStateChange,
  } as never,
}));
vi.mock(import("~/browserHistoryStore"), async (original) => ({
  ...(await original()),
  recordVisitForThread: mocks.recordVisitForThread,
}));
vi.mock(import("~/state/session"), async (original) => ({
  ...(await original()),
  readPreparedConnection: mocks.readPreparedConnection as never,
  readEnvironmentScope: mocks.readEnvironmentScope,
  useEnvironmentScope: mocks.readEnvironmentScope,
}));
vi.mock(import("~/browser/browserDefaults"), async (original) => ({
  ...(await original()),
  useBrowserDefaults: () => STUB_BROWSER_DEFAULTS,
  getBrowserDefaults: () => STUB_BROWSER_DEFAULTS,
}));
vi.mock(import("~/previewStateStore"), async (original) => ({
  ...(await original()),
  rememberPreviewUrl: mocks.rememberPreviewUrl,
  useThreadPreviewState: (() => ({
    activeTabId: "tab-1",
    serverEpoch: mocks.serverEpoch,
    desktopByTabId: {
      "tab-1": {
        hasWebContents: true,
        navStatus: mocks.idleDesktopOverlay
          ? { _tag: "Idle" }
          : mocks.unreachableDesktopOverlay
            ? {
                _tag: "LoadFailed",
                url: "http://example.com/",
                title: "",
                code: -2,
                description: "ERR_FAILED",
              }
            : { _tag: "Success", url: "http://example.com/", title: "Example" },
        canGoBack: false,
        canGoForward: false,
        loading: mocks.loading,
        zoomFactor: 1,
        pictureInPicture: mocks.pictureInPicture,
        colorScheme: "system",
        audioMuted: false,
        audible: false,
        controller: "none",
      },
    },
    recentlySeenUrls: [],
    sessions: mocks.showEmptyState
      ? {}
      : mocks.idleServerTab || mocks.idleDesktopTab
        ? {
            "tab-1": {
              threadId: "thread-1",
              tabId: "tab-1",
              runtime: mocks.idleDesktopTab ? "desktop" : "server",
              navStatus: { _tag: "Idle" },
              canGoBack: false,
              canGoForward: false,
              updatedAt: "2026-07-13T00:00:00.000Z",
            },
          }
        : {
            "tab-1": {
              threadId: "thread-1",
              tabId: "tab-1",
              runtime: mocks.nativeServerTab || mocks.streamedServerTab ? "server" : "desktop",
              navStatus: { _tag: "Success", url: "http://example.com/", title: "Example" },
              canGoBack: false,
              canGoForward: false,
              ...(mocks.snapshotProfileId === undefined
                ? {}
                : { profileId: mocks.snapshotProfileId }),
              updatedAt: "2026-07-13T00:00:00.000Z",
            },
          },
  })) as never,
}));
vi.mock(import("~/state/entities"), async (original) => ({
  ...(await original()),
  useEnvironmentSupportsServerBrowser: () => mocks.supportsServerBrowser,
}));
vi.mock(import("~/connection/catalog"), async (original) => {
  const { Atom } = await import("effect/reactivity");
  const actual = await original();
  const catalogValueAtom = Atom.make({
    isReady: true,
    entries: new Map([[EnvironmentId.make("environment-1"), { target: { label: "WSL" } }]]),
  });
  return {
    ...actual,
    environmentCatalog: {
      ...actual.environmentCatalog,
      catalogValueAtom: catalogValueAtom as never,
    },
  };
});
vi.mock(import("~/state/environments"), async (original) => ({
  ...(await original()),
  useEnvironmentHttpBaseUrl: () => "http://172.25.85.75:3773",
  usePrimaryEnvironmentId: () => null,
}));
vi.mock(import("~/browser/browserRecording"), async (original) => ({
  ...(await original()),
  findActiveBrowserRecordingRuntimeTabId: () => mocks.recordingRuntimeTabId,
  useActiveBrowserRecordingTabIds: () => mocks.recordingTabIds,
  stopBrowserRecording: mocks.stopBrowserRecording,
}));
vi.mock(import("./useDiscoveredLocalServers"), async (original) => ({
  ...(await original()),
  useDiscoveredLocalServers: () => mocks.servers,
}));
vi.mock(import("./usePreviewSession"), async (original) => ({
  ...(await original()),
  usePreviewSession: () => {},
}));

// Capture toasts belong to the capture's thread and only render while it is open.
vi.mock(import("~/hooks/useThreadRouteTarget"), async (original) => ({
  ...(await original()),
  useThreadRouteTarget: () => ({
    kind: "server" as const,
    threadRef: { environmentId: "environment-1", threadId: "thread-1" } as never,
  }),
}));

vi.mock(import("~/browser/previewRuntime"), async (original) => ({
  ...(await original()),
  useRendersServerTabNatively: () => mocks.nativeServerTab,
}));

vi.mock(import("~/browser/browserViewportActions"), { spy: true });
// The real surface opens a preview stream to the server; only its box matters here.
vi.mock(import("~/browser/ServerBrowserSurface"), async (original) => ({
  ...(await original()),
  ServerBrowserSurface: ((props: { className?: string }) => (
    <div data-testid="server-browser-surface" className={props.className} />
  )) as never,
}));

import { useComposerDraftStore } from "~/composerDraftStore";
import { useBrowserPointerStore } from "~/browser/browserPointerStore";
import { previewRuntimeTabId } from "~/browser/previewRuntimeTabId";
import { usePreviewMiniPlayerStore } from "~/previewMiniPlayerStore";
import { PreviewView } from "./PreviewView";
import { ToastProvider } from "~/components/ui/toast";
import { ComposerHandleContext } from "~/composerHandleContext";
import type { ChatComposerHandle } from "../chat/ChatComposer";

const TEST_THREAD_REF = {
  environmentId: EnvironmentId.make("environment-1"),
  threadId: ThreadId.make("thread-1"),
} as const;
const TEST_RUNTIME_TAB_ID = previewRuntimeTabId(TEST_THREAD_REF, null, "tab-1");

function view(onSendAnnotation?: ComponentProps<typeof PreviewView>["onSendAnnotation"]) {
  return (
    <PreviewView
      threadRef={TEST_THREAD_REF}
      tabId="tab-1"
      visible
      {...(onSendAnnotation ? { onSendAnnotation } : {})}
    />
  );
}

// The mocked modules and stores are shared by the whole file, so every test starts by
// resetting them.
function setup() {
  vi.clearAllMocks();
  mocks.readEnvironmentScope.mockReset().mockReturnValue(true);
  mocks.setAnnotationSendEnabled.mockReset().mockResolvedValue(undefined);
  mocks.pickElement.mockReset();
  mocks.pictureInPicture = false;
  mocks.showEmptyState = false;
  mocks.idleServerTab = false;
  mocks.idleDesktopTab = false;
  mocks.idleDesktopOverlay = false;
  mocks.loading = false;
  mocks.unreachableDesktopOverlay = false;
  mocks.nativeServerTab = false;
  mocks.streamedServerTab = false;
  mocks.serverEpoch = null;
  mocks.servers = [];
  mocks.recordingTabIds = new Set();
  mocks.recordingRuntimeTabId = null;
  mocks.listExtensions.mockReset().mockResolvedValue({
    extensions: [],
    suspended: false,
    nativeMessagingEnabled: false,
  });
  mocks.listExtensionActions.mockReset().mockResolvedValue({
    suspended: false,
    nativeMessagingEnabled: false,
    actions: [],
  });
  mocks.setExtensionsSuspended.mockReset().mockImplementation(async (input) => ({
    profileId: "default",
    suspended: input.suspended,
    nativeMessagingEnabled: false,
    extensions: [],
  }));
  mocks.setExtensionEnabled.mockReset().mockResolvedValue(undefined);
  mocks.triggerExtensionAction.mockReset().mockResolvedValue({ outcome: "clicked" });
  mocks.openExtensionOptions.mockReset().mockResolvedValue(undefined);
  mocks.onExtensionStateChange.mockReset().mockReturnValue(() => undefined);
  useComposerDraftStore.setState({
    addPreviewAnnotation: mocks.addPreviewAnnotation,
    addImage: mocks.addImage,
  });
  usePreviewMiniPlayerStore.setState({ byThreadKey: {} });
  useBrowserPointerStore.setState({ byTabId: {} });
}

describe("PreviewView", () => {
  const savedCapture = (kind: "screenshot" | "recording", sizeBytes = 3) => {
    const artifact =
      kind === "screenshot"
        ? { id: "shot", path: "/artifacts/shot.png", mimeType: "image/png", sizeBytes }
        : { id: "clip", path: "/artifacts/clip.webm", mimeType: "video/webm", sizeBytes };
    if (kind === "recording") {
      mocks.recordingRuntimeTabId = TEST_RUNTIME_TAB_ID;
      mocks.stopBrowserRecording.mockResolvedValue(artifact);
    } else {
      mocks.captureScreenshot.mockResolvedValue(artifact);
    }
    return artifact;
  };

  const renderWithComposer = (handle: Partial<ChatComposerHandle>) =>
    render(
      <ComposerHandleContext value={{ current: handle as ChatComposerHandle }}>
        <ToastProvider timeout={0}>{view()}</ToastProvider>
      </ComposerHandleContext>,
    );

  it.each([
    { kind: "screenshot", capture: "Capture screenshot", saved: "Screenshot saved" },
  ] as const)("stages a saved $kind in its chat from Attach to chat", async (capture) => {
    setup();
    const artifact = savedCapture(capture.kind);
    const attachFilesToThread = vi.fn(async (_threadRef: unknown, _files: File[]) => true);
    const attachmentLimitFor = vi.fn(() => ({ maxBytes: 1024, indirectRoute: null }));
    await using _screen = await renderWithComposer({ attachFilesToThread, attachmentLimitFor });
    await userEvent.click(page.getByRole("button", { name: capture.capture }));
    await expect.element(page.getByText(capture.saved)).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Copy path" })).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Copy image" })).not.toBeInTheDocument();
    await userEvent.click(page.getByRole("button", { name: "Attach to chat" }));

    await vi.waitFor(() => expect(attachFilesToThread).toHaveBeenCalledOnce());
    expect(attachmentLimitFor).toHaveBeenCalledWith(TEST_THREAD_REF, {
      name: artifact.path.slice(11),
      type: artifact.mimeType,
    });
    expect(mocks.readArtifact).toHaveBeenCalledWith(artifact.id, 1024);
    const [threadRef, [file]] = attachFilesToThread.mock.calls[0]!;
    expect(threadRef).toBe(TEST_THREAD_REF);
    expect(file).toMatchObject({ name: artifact.path.slice(11), type: artifact.mimeType, size: 3 });

    attachmentLimitFor.mockReturnValue(null as never);
    await userEvent.click(page.getByRole("button", { name: "Attach to chat" }));
    await expect
      .element(page.getByText("Open the chat this capture came from and try again."))
      .toBeVisible();
    expect(mocks.readArtifact).toHaveBeenCalledOnce();
  });

  it("disables Float preview over chat on an idle server tab until a page loads", async () => {
    setup();
    mocks.idleServerTab = true;
    await using screen = await render(view());
    await expect
      .element(page.getByRole("button", { name: "Float preview over chat" }))
      .toBeDisabled();

    mocks.idleServerTab = false;
    mocks.streamedServerTab = true;
    await screen.rerender(view());
    await expect
      .element(page.getByRole("button", { name: "Float preview over chat" }))
      .toBeEnabled();
  });

  it("names a server-reported profile reactively when serverBrowser capability is enabled on a tunneled environment", async () => {
    setup();
    mocks.streamedServerTab = true;
    mocks.snapshotProfileId = "profile-remote-work";
    mocks.supportsServerBrowser = true;
    const listAtom = Atom.make(
      AsyncResult.success<PreviewListProfilesResult>({
        profiles: [
          ...BUILT_IN_BROWSER_PROFILES,
          { id: "profile-remote-work", name: "Remote Work", kind: "persistent" },
        ],
        defaultProfileId: DEFAULT_BROWSER_PROFILE_ID,
      }),
    );
    vi.spyOn(previewEnvironment, "listProfiles").mockReturnValue(
      listAtom as unknown as ReturnType<typeof previewEnvironment.listProfiles>,
    );
    try {
      await using _screen = await render(view());
      await expect.element(page.getByText("Remote Work")).toBeVisible();
    } finally {
      mocks.snapshotProfileId = undefined;
      mocks.supportsServerBrowser = false;
      vi.restoreAllMocks();
    }
  });

  it("opens the Extensions menu, pins and triggers an extension, and toggles Hard Stop / Resume", async () => {
    setup();
    const { updateClientSettings } = await import("~/hooks/useSettings");
    updateClientSettings({ browserPinnedExtensionIds: [] });
    const extId = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    const extension = {
      extensionId: extId,
      name: "1Password",
      version: "2.0.0",
      manifestVersion: 3,
      sourceKind: "chrome-web-store",
      artifactSha256: "b".repeat(64),
      installedAt: "2026-12-27T00:00:00.000Z",
      permissions: ["storage"],
      optionalPermissions: [],
      hostPermissions: [],
      enabled: true,
    };
    const stateListener: { current: ((event: Record<string, unknown>) => void) | null } = {
      current: null,
    };
    mocks.onExtensionStateChange.mockImplementation((listener) => {
      stateListener.current = listener;
      return () => {
        stateListener.current = null;
      };
    });
    mocks.listExtensionActions.mockResolvedValue({
      suspended: false,
      nativeMessagingEnabled: false,
      actions: [
        {
          extensionId: extId,
          title: "1Password",
          badgeText: "3",
          enabled: true,
          hasPopup: true,
        },
      ],
    });
    mocks.listExtensions.mockResolvedValue({
      extensions: [extension],
      suspended: false,
      nativeMessagingEnabled: false,
    });
    mocks.setExtensionsSuspended.mockImplementation(async (input) => ({
      profileId: "default",
      suspended: input.suspended,
      nativeMessagingEnabled: false,
      extensions: [extension],
    }));

    await using _screen = await render(<ToastProvider timeout={0}>{view()}</ToastProvider>);
    await userEvent.click(page.getByRole("button", { name: "Extensions" }));
    await expect.element(page.getByText("1Password")).toBeVisible();

    await userEvent.click(page.getByRole("button", { name: "Pin 1Password" }));
    await expect.element(page.getByRole("button", { name: "1Password" }).first()).toBeVisible();
    await expect.element(page.getByText("3").first()).toBeVisible();

    // Emitting a global update without tab overrides must refresh and keep tab-specific badge "3".
    stateListener.current?.({
      environmentId: TEST_THREAD_REF.environmentId,
      profileId: DEFAULT_BROWSER_PROFILE_ID,
      suspended: false,
      nativeMessagingEnabled: false,
      activePopupId: null,
      actions: [
        {
          extensionId: extId,
          title: "1Password",
          badgeText: "",
          enabled: true,
          hasPopup: true,
        },
      ],
    });
    await vi.waitFor(() =>
      expect(mocks.listExtensionActions).toHaveBeenLastCalledWith({
        environmentId: TEST_THREAD_REF.environmentId,
        profileId: DEFAULT_BROWSER_PROFILE_ID,
        tabId: TEST_RUNTIME_TAB_ID,
      }),
    );
    await expect.element(page.getByText("3").first()).toBeVisible();

    await userEvent.click(page.getByRole("button", { name: "Hard Stop all" }));
    expect(mocks.setExtensionsSuspended).toHaveBeenCalledWith({
      environmentId: TEST_THREAD_REF.environmentId,
      profileId: DEFAULT_BROWSER_PROFILE_ID,
      suspended: true,
    });
    await expect.element(page.getByRole("button", { name: "Resume all" })).toBeVisible();

    await userEvent.click(page.getByRole("button", { name: "Resume all" }));
    expect(mocks.setExtensionsSuspended).toHaveBeenLastCalledWith({
      environmentId: TEST_THREAD_REF.environmentId,
      profileId: DEFAULT_BROWSER_PROFILE_ID,
      suspended: false,
    });

    await userEvent.click(page.getByRole("button", { name: "1Password" }).first());
    await vi.waitFor(() =>
      expect(mocks.triggerExtensionAction).toHaveBeenCalledWith(
        expect.objectContaining({
          environmentId: TEST_THREAD_REF.environmentId,
          profileId: DEFAULT_BROWSER_PROFILE_ID,
          tabId: TEST_RUNTIME_TAB_ID,
          extensionId: extId,
        }),
      ),
    );
    updateClientSettings({ browserPinnedExtensionIds: [] });
  });

  it("explains that extensions are disabled in Incognito profiles", async () => {
    setup();
    mocks.snapshotProfileId = "incognito";
    try {
      await using _screen = await render(view());
      await userEvent.click(page.getByRole("button", { name: "Extensions" }));
      await expect
        .element(page.getByText("Extensions are disabled in Incognito profiles."))
        .toBeVisible();
    } finally {
      mocks.snapshotProfileId = undefined;
    }
  });

  it("keeps Stop recording enabled when the recorded page fails", async () => {
    setup();
    mocks.unreachableDesktopOverlay = true;
    mocks.recordingRuntimeTabId = TEST_RUNTIME_TAB_ID;
    mocks.recordingTabIds = new Set([TEST_RUNTIME_TAB_ID]);
    await using _screen = await render(view());

    await expect.element(page.getByRole("button", { name: "Stop recording" })).toBeEnabled();
  });
});
