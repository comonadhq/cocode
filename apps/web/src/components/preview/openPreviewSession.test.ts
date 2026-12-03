import {
  DEFAULT_CLIENT_SETTINGS,
  DEFAULT_SERVER_SETTINGS,
  ProjectId,
  ServerConfig,
  type PreviewListProfilesResult,
  type PreviewSessionSnapshot,
  type ScopedThreadRef,
} from "@cocode/contracts";
import * as ClientRuntime from "@cocode/client-runtime/state/runtime";
import * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";
import { Atom, AsyncResult } from "effect/reactivity";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import * as browserDefaults from "~/browser/browserDefaults";
import {
  BrowserSettingsReadError,
  openFileInPreview,
  openUrlInPreview,
} from "~/browser/openFileInPreview";
import * as previewRuntime from "~/browser/previewRuntime";
import { useComposerDraftStore } from "~/composerDraftStore";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentPresentations } from "~/state/presentation";
import { previewEnvironment } from "~/state/preview";
import * as sessionState from "~/state/session";
import { environmentThreadDetails, environmentThreadShells } from "~/state/threads";
import { makeThreadProjectionFixture } from "~/test-fixtures";
import {
  hostRightPanel,
  selectActiveRightPanelSurface,
  useRightPanelStore,
} from "~/rightPanelStore";
import {
  applyPreviewServerSnapshot,
  readThreadPreviewState,
  resetPreviewStateForTests,
  setActivePreviewTab,
} from "~/previewStateStore";

import { addBrowserSurface } from "./addBrowserSurface";
import { openPreviewSession } from "./openPreviewSession";

const threadRef = {
  environmentId: "local" as ScopedThreadRef["environmentId"],
  threadId: "thread-1" as ScopedThreadRef["threadId"],
};

const snapshot: PreviewSessionSnapshot = {
  threadId: threadRef.threadId,
  tabId: "tab-1",
  navStatus: {
    _tag: "Loading",
    url: "https://cocode.chat/",
    title: "",
  },
  canGoBack: false,
  canGoForward: false,
  updatedAt: "2026-06-11T23:00:00.000Z",
};

beforeEach(() => {
  resetPreviewStateForTests();
  useRightPanelStore.setState({ byThreadKey: {}, threadPanelVisibilityByThreadKey: {} });
  __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("openPreviewSession", () => {
  it("duplicates a browser beside its source using its URL, profile, viewport and runtime", async () => {
    const source: PreviewSessionSnapshot = {
      ...snapshot,
      profileId: "work",
      viewport: { _tag: "freeform", width: 800, height: 600 },
      runtime: "server",
    };
    const panels = useRightPanelStore.getState();
    panels.openBrowser(threadRef, source.tabId);
    panels.openBrowser(threadRef, "other-tab");
    const openPreview = vi.fn(async () =>
      AsyncResult.success({ ...source, tabId: "duplicate-tab" }),
    );

    await addBrowserSurface({ threadRef, openPreview, duplicateFrom: source });

    expect(openPreview).toHaveBeenCalledWith({
      environmentId: threadRef.environmentId,
      input: {
        threadId: threadRef.threadId,
        url: "https://cocode.chat/",
        profileId: "work",
        viewport: source.viewport,
        runtime: "server",
        zoomFactor: 1,
        colorScheme: "system",
      },
    });
    const state = useRightPanelStore.getState();
    expect(Object.values(state.byThreadKey)[0]?.surfaces.map((surface) => surface.id)).toEqual([
      `browser:${source.tabId}`,
      "browser:duplicate-tab",
      "browser:other-tab",
    ]);
    expect(selectActiveRightPanelSurface(state.byThreadKey, threadRef)?.id).toBe(
      "browser:duplicate-tab",
    );

    const failed = await addBrowserSurface({
      threadRef,
      duplicateFrom: source,
      openPreview: async () => AsyncResult.failure(Cause.fail(new Error("offline"))),
    });
    expect(failed._tag).toBe("Failure");
    expect(useRightPanelStore.getState().byThreadKey).toBe(state.byThreadKey);

    vi.spyOn(previewRuntime, "previewRuntimeFor").mockReturnValue("server");
    const clientRendered = { ...source, runtime: undefined };
    await addBrowserSurface({ threadRef, openPreview, duplicateFrom: clientRendered });
    expect(openPreview).toHaveBeenLastCalledWith({
      environmentId: threadRef.environmentId,
      input: expect.not.objectContaining({ runtime: expect.anything() }),
    });
  });

  it("duplicates a server browser with its zoom and appearance, as reopening a closed tab does", async () => {
    const source: PreviewSessionSnapshot = {
      ...snapshot,
      runtime: "server",
      zoomFactor: 1.5,
      colorScheme: "dark",
    };
    useRightPanelStore.getState().openBrowser(threadRef, source.tabId);
    const openPreview = vi.fn(async () =>
      AsyncResult.success({ ...source, tabId: "duplicate-tab" }),
    );

    await addBrowserSurface({ threadRef, openPreview, duplicateFrom: source });

    expect(openPreview).toHaveBeenCalledWith({
      environmentId: threadRef.environmentId,
      input: expect.objectContaining({ runtime: "server", zoomFactor: 1.5, colorScheme: "dark" }),
    });
  });

  it.each(["session", "link"] as const)(
    "does not open a %s with unread settings and uses the saved profile on retry",
    async (entryPoint) => {
      const failure = new Error("Settings read failed");
      vi.spyOn(browserDefaults, "resolveBrowserDefaults").mockRejectedValueOnce(failure);
      const viewport = { _tag: "freeform", width: 1280, height: 720 } as const;
      __setClientSettingsForTests({
        ...DEFAULT_CLIENT_SETTINGS,
        browserDefaultViewport: viewport,
        browserDefaultProfileId: "work",
        browserProfiles: [{ id: "work", name: "Work", kind: "persistent" }],
      });
      const openPreview = vi.fn(async () => AsyncResult.success(snapshot));
      const input = { openPreview, threadRef, url: "https://cocode.chat/" };
      const open = entryPoint === "session" ? openPreviewSession : openUrlInPreview;

      const result = await open(input);

      expect(result._tag).toBe("Failure");
      if (result._tag === "Failure") {
        expect(Cause.squash(result.cause)).toBeInstanceOf(BrowserSettingsReadError);
        expect(Cause.squash(result.cause)).toMatchObject({ cause: failure });
      }
      expect(openPreview).not.toHaveBeenCalled();
      expect(readThreadPreviewState(threadRef).snapshot).toBeNull();
      expect(readThreadPreviewState(threadRef).recentlySeenUrls).toEqual([]);

      await expect(open(input)).resolves.toMatchObject({ _tag: "Success" });
      expect(openPreview).toHaveBeenCalledExactlyOnceWith({
        environmentId: threadRef.environmentId,
        input: {
          threadId: threadRef.threadId,
          url: input.url,
          viewport,
          profileId: "work",
        },
      });
    },
  );

  it.each(["new tab", "link"] as const)(
    "opens a server tab from a %s with the default zoom and appearance",
    async (entryPoint) => {
      __setClientSettingsForTests({
        ...DEFAULT_CLIENT_SETTINGS,
        browserDefaultZoomFactor: 0.8,
        browserDefaultAppearance: "dark",
      });
      const openPreview = vi.fn(async () => AsyncResult.success(snapshot));

      if (entryPoint === "link") {
        vi.spyOn(previewRuntime, "previewRuntimeFor").mockReturnValue("server");
        await openUrlInPreview({ openPreview, threadRef, url: "https://cocode.chat/" });
      } else {
        await openPreviewSession({ openPreview, threadRef, runtime: "server" });
      }

      expect(openPreview).toHaveBeenCalledExactlyOnceWith({
        environmentId: threadRef.environmentId,
        input: expect.objectContaining({ runtime: "server", zoomFactor: 0.8, colorScheme: "dark" }),
      });
    },
  );

  it("[control:b03-web-open-profile] applies project overrides on desktop, preserves explicit picks, falls back when stale, and lets server resolve persisted server tabs", async () => {
    const projectId = ProjectId.make("project-work");
    const staleProjectId = ProjectId.make("project-stale");
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      browserDefaultProfileId: "default",
      browserProfiles: [
        { id: "work", name: "Work", kind: "persistent" },
        { id: "personal", name: "Personal", kind: "persistent" },
      ],
    });
    const baseConfig = Schema.decodeSync(ServerConfig)({
      environment: {
        environmentId: threadRef.environmentId,
        label: "Local",
        platform: { os: "darwin", arch: "arm64" },
        serverVersion: "1.0.0",
        orchestrationProtocolVersion: 2,
        capabilities: { serverBrowser: true },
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
    const serverConfig: ServerConfig = {
      ...baseConfig,
      settings: {
        ...DEFAULT_SERVER_SETTINGS,
        projectSettingsOverrides: {
          [projectId]: { projectBrowserProfileId: "work" },
          [staleProjectId]: { projectBrowserProfileId: "removed-profile" },
        },
      },
    };
    const configMap = new Map([[threadRef.environmentId, serverConfig]]);
    const baseProjection = makeThreadProjectionFixture();
    const projectionFor = (targetProjectId: ProjectId) => ({
      ...baseProjection,
      thread: { ...baseProjection.thread, id: threadRef.threadId, projectId: targetProjectId },
    });
    const quietAtom = Atom.make<
      Atom.Type<ReturnType<typeof environmentThreadDetails.quietThreadAtom>>
    >({
      environmentId: threadRef.environmentId,
      projection: projectionFor(projectId),
    });
    const emptyShellAtom =
      Atom.make<Atom.Type<ReturnType<typeof environmentThreadShells.threadShellAtom>>>(null);
    const realGet = appAtomRegistry.get.bind(appAtomRegistry);
    vi.spyOn(environmentThreadShells, "threadShellAtom").mockReturnValue(emptyShellAtom);
    vi.spyOn(environmentThreadDetails, "quietThreadAtom").mockReturnValue(quietAtom);
    vi.spyOn(appAtomRegistry, "get").mockImplementation((atom) => {
      if (atom === environmentPresentations.serverConfigsAtom) {
        return configMap as ReturnType<typeof realGet>;
      }
      return realGet(atom);
    });

    const openPreview = vi.fn(async () => AsyncResult.success(snapshot));

    await openPreviewSession({ openPreview, threadRef, url: "https://work.test/" });
    expect(openPreview).toHaveBeenLastCalledWith({
      environmentId: threadRef.environmentId,
      input: expect.objectContaining({ profileId: "work" }),
    });

    await openUrlInPreview({ openPreview, threadRef, url: "https://link.test/" });
    expect(openPreview).toHaveBeenLastCalledWith({
      environmentId: threadRef.environmentId,
      input: expect.objectContaining({ profileId: "work" }),
    });

    await openPreviewSession({
      openPreview,
      threadRef,
      url: "https://explicit.test/",
      profileId: "personal",
    });
    expect(openPreview).toHaveBeenLastCalledWith({
      environmentId: threadRef.environmentId,
      input: expect.objectContaining({ profileId: "personal" }),
    });

    appAtomRegistry.set(quietAtom, {
      environmentId: threadRef.environmentId,
      projection: projectionFor(staleProjectId),
    });
    await openPreviewSession({ openPreview, threadRef, url: "https://stale.test/" });
    expect(openPreview).toHaveBeenLastCalledWith({
      environmentId: threadRef.environmentId,
      input: expect.objectContaining({ profileId: "default" }),
    });

    appAtomRegistry.set(quietAtom, {
      environmentId: threadRef.environmentId,
      projection: projectionFor(projectId),
    });
    await openPreviewSession({ openPreview, threadRef, runtime: "server" });
    expect(openPreview).toHaveBeenLastCalledWith({
      environmentId: threadRef.environmentId,
      input: expect.not.objectContaining({ profileId: expect.anything() }),
    });

    appAtomRegistry.set(quietAtom, null);
    await openPreviewSession({ openPreview, threadRef, runtime: "server" });
    expect(openPreview).toHaveBeenLastCalledWith({
      environmentId: threadRef.environmentId,
      input: expect.not.objectContaining({ profileId: expect.anything() }),
    });

    const unlinkedProjectId = ProjectId.make("project-unlinked");
    const draftFor = (targetProjectId: ProjectId) => ({
      threadId: threadRef.threadId,
      environmentId: threadRef.environmentId,
      projectId: targetProjectId,
      logicalProjectKey: `project:${targetProjectId}`,
      createdAt: "2026-11-01T00:00:00.000Z",
      runtimeMode: "full-access" as const,
      interactionMode: "default" as const,
      branch: null,
      worktreePath: null,
      envMode: "local" as const,
      startFromOrigin: false,
    });
    const draftStore = useComposerDraftStore.getState();
    const draftSpy = vi
      .spyOn(draftStore, "getDraftThreadByRef")
      .mockReturnValue(draftFor(unlinkedProjectId));
    await openPreviewSession({ openPreview, threadRef, runtime: "server" });
    expect(openPreview).toHaveBeenLastCalledWith({
      environmentId: threadRef.environmentId,
      input: expect.not.objectContaining({ profileId: expect.anything() }),
    });

    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      browserDefaultProfileId: "default",
      browserProfiles: [],
    });
    draftSpy.mockReturnValue(draftFor(projectId));
    const coldListAtom = Atom.make(AsyncResult.initial<PreviewListProfilesResult, never>());
    vi.spyOn(previewEnvironment, "listProfiles").mockReturnValue(
      coldListAtom as unknown as ReturnType<typeof previewEnvironment.listProfiles>,
    );
    const readScopeSpy = vi.spyOn(sessionState, "readEnvironmentScope").mockReturnValue(false);
    const executeQuerySpy = vi.spyOn(ClientRuntime, "executeAtomQuery").mockResolvedValue(
      AsyncResult.success({
        profiles: [
          { id: "default", name: "Default", kind: "persistent" },
          { id: "incognito", name: "Incognito", kind: "incognito" },
          { id: "work", name: "Work", kind: "persistent" },
        ],
        defaultProfileId: "default",
      }),
    );

    await openPreviewSession({ openPreview, threadRef, runtime: "server" });
    expect(executeQuerySpy).not.toHaveBeenCalled();

    readScopeSpy.mockReturnValue(true);
    await openPreviewSession({ openPreview, threadRef, runtime: "server" });
    expect(executeQuerySpy).toHaveBeenCalledOnce();
    expect(openPreview).toHaveBeenLastCalledWith({
      environmentId: threadRef.environmentId,
      input: expect.objectContaining({ profileId: "work" }),
    });
  });
});

describe("openUrlInPreview from a link", () => {
  it.each(["link", "file"] as const)(
    "opens a side chat's %s in the parent's browser panel after the pane unmounts",
    async (entryPoint) => {
      const sideChatRef = { ...threadRef, threadId: "side-chat" as ScopedThreadRef["threadId"] };
      const unhost = hostRightPanel(sideChatRef, threadRef);
      const openPreview = vi.fn(async () => AsyncResult.success(snapshot));
      vi.spyOn(previewRuntime, "isPreviewAvailableFor").mockReturnValue(true);
      vi.spyOn(browserDefaults, "resolveBrowserDefaults").mockImplementation(async () => {
        unhost();
        return browserDefaults.getBrowserDefaults();
      });

      if (entryPoint === "link") {
        await openUrlInPreview({
          openPreview,
          threadRef: sideChatRef,
          url: "https://example.com/",
        });
      } else {
        await openFileInPreview({
          threadRef: sideChatRef,
          filePath: "/repo/index.html",
          workspaceRoot: "/repo",
          httpBaseUrl: "http://localhost:3000",
          createAssetUrl: async () => {
            unhost();
            return AsyncResult.success({ relativeUrl: "/assets/index.html", expiresAt: 0 });
          },
          openPreview,
        });
      }

      expect(openPreview).toHaveBeenCalledWith(
        expect.objectContaining({
          input: expect.objectContaining({ threadId: threadRef.threadId }),
        }),
      );
      expect(readThreadPreviewState(threadRef).activeTabId).toBe(snapshot.tabId);
      expect(readThreadPreviewState(sideChatRef).sessions).toEqual({});
      expect(
        selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, threadRef)?.kind,
      ).toBe("preview");
    },
  );

  // regression: #16961 a background link open switched the active preview tab
  it("keeps the current tab active for a background open", async () => {
    applyPreviewServerSnapshot(threadRef, { ...snapshot, tabId: "tab-current" });

    await openUrlInPreview({
      openPreview: async () => AsyncResult.success(snapshot),
      threadRef,
      url: "https://cocode.chat/",
      background: true,
    });

    const state = readThreadPreviewState(threadRef);
    expect(state.activeTabId).toBe("tab-current");
    expect(Object.keys(state.sessions).toSorted()).toEqual(["tab-1", "tab-current"]);
  });

  it("keeps a tab the user picked while a background open was in flight", async () => {
    applyPreviewServerSnapshot(threadRef, { ...snapshot, tabId: "tab-current" });
    applyPreviewServerSnapshot(threadRef, { ...snapshot, tabId: "tab-other" });
    setActivePreviewTab(threadRef, "tab-current");

    await openUrlInPreview({
      openPreview: async () => {
        applyPreviewServerSnapshot(threadRef, snapshot);
        setActivePreviewTab(threadRef, "tab-other");
        return AsyncResult.success(snapshot);
      },
      threadRef,
      url: "https://cocode.chat/",
      background: true,
    });

    expect(readThreadPreviewState(threadRef).activeTabId).toBe("tab-other");
  });
});
