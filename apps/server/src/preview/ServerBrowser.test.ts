import * as NodeEvents from "node:events";
import { requirePresent } from "@cocode/shared/testing/requirePresent";
import * as NodeVM from "node:vm";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Playwright download mocks perform real file operations outside the Effect runtime.
import * as NodeFSP from "node:fs/promises";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@cocode/shared/HostProcess";
import { it } from "@effect/vitest";
import { EnvironmentId, ProjectId, ThreadId } from "@cocode/contracts/baseSchemas";
import type { BrowserProfileId } from "@cocode/contracts/browserProfile";
import { PreviewTabId, type PreviewViewportSetting } from "@cocode/contracts/preview";
import type {
  PreviewAutomationResizeResult,
  PreviewAutomationSnapshot,
  PreviewAutomationSnapshotMetadata,
  PreviewAutomationStatus,
} from "@cocode/contracts/previewAutomation";
import { ProviderInstanceId } from "@cocode/contracts/providerInstance";
import { DEFAULT_SERVER_SETTINGS } from "@cocode/contracts/settings";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";
import { beforeEach, expect, vi } from "vite-plus/test";

import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as Broker from "../mcp/PreviewAutomationBroker.ts";
import * as ProjectionStoreV2 from "../orchestration-v2/ProjectionStore.ts";
import { v2PullRequestThread } from "../../testkit/PullRequestFixtures.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as DesktopChannel from "./DesktopBrowserChannel.ts";
import * as Manager from "./Manager.ts";
import * as PreviewAgentActivity from "./PreviewAgentActivity.ts";
import * as ServerBrowser from "./ServerBrowser.ts";
import * as PreviewBrowser from "./PreviewBrowser.ts";

const fakeContextsLayer = Layer.succeed(ServerBrowser.ServerBrowserContextsProvider, {
  grantPreviewPermissions: async () => {},
  presentAsChrome: async () => {},
  create: (options) => {
    const openByProfile = new Map<string, Array<ReturnType<typeof makeContext>>>();
    return {
      async contextFor(profileId: string, isolationKey?: string) {
        if (realContextOverride) return realContextOverride;
        contextRequests.push({ profileId, isolated: isolationKey !== undefined });
        if (contextFailure) throw contextFailure;
        const context = makeContext(options.onContextClose);
        const setupFailure = pageSetupFailure;
        if (setupFailure) {
          context.newCDPSession = async () => {
            throw setupFailure;
          };
        }
        contexts.push(context);
        if (isolationKey === undefined && profileId !== "incognito") {
          const list = openByProfile.get(profileId) ?? [];
          list.push(context);
          openByProfile.set(profileId, list);
          for (const startupPage of nextStartupPages.splice(0)) {
            startupPage.context = () => context as never;
            context.addStartupPage(startupPage);
          }
          options.onPersistentContextCreated?.(profileId, context as unknown as BrowserContext);
          const onCreated = nextPersistentContextHook;
          nextPersistentContextHook = null;
          onCreated?.(context);
        }
        return context as unknown as BrowserContext;
      },
      async scratchPage() {
        return (encoderPageOverride ?? makeEncoderPage()) as unknown as Page;
      },
      async connectDesktopPage(endpoint: string) {
        if (realDesktopPage) return realDesktopPage();
        const context = makeContext(undefined, desktopPageUrl);
        context.page.viewportSize.mockReturnValue(null);
        const setup = desktopSetup;
        const { newCDPSession } = context;
        context.newCDPSession = async (target) => {
          await setup?.();
          return newCDPSession(target);
        };
        const browser = { close: vi.fn(async () => {}) };
        desktopConnections.push({ endpoint, context, browser });
        desktopConnectionStarted?.resolve();
        await desktopConnectionGate?.promise;
        return { browser: browser as unknown as Browser, page: context.page as unknown as Page };
      },
      async restartProfile(
        profileId: string,
        restartOptions?: {
          readonly onBeforeClose?: (context: BrowserContext) => Promise<void> | void;
        },
      ) {
        restartedProfiles.push(profileId);
        const open = openByProfile.get(profileId) ?? [];
        openByProfile.delete(profileId);
        for (const context of open) {
          await restartOptions?.onBeforeClose?.(context as unknown as BrowserContext);
          await context.close();
        }
      },
      async clearProfile(
        profileId: string,
        clearOptions?: { readonly onBeforeReopen?: () => Promise<void> },
      ) {
        clearedProfiles.push(profileId);
        await clearOptions?.onBeforeReopen?.();
      },
      async close() {
        for (const context of contexts) await context.close();
      },
    };
  },
});

const PNG_HEADER = (() => {
  const header = Buffer.alloc(24);
  header.write("IHDR", 12);
  header.writeUInt32BE(1280, 16);
  header.writeUInt32BE(800, 20);
  return header.toString("base64");
})();

function makeSession(viewport: { width: number; height: number }) {
  const events = new NodeEvents.EventEmitter();
  return {
    on: vi.fn((name: string, callback: (...args: unknown[]) => void) => events.on(name, callback)),
    off: (name: string, callback: (...args: unknown[]) => void) => events.off(name, callback),
    emit: (name: string, ...args: unknown[]) => events.emit(name, ...args),
    emitAsync: (name: string, ...args: unknown[]) =>
      Promise.all(events.listeners(name).map((listener) => listener(...args))),
    detach: vi.fn(async () => {}),
    send: vi.fn(async (method: string, input?: unknown): Promise<Record<string, unknown>> => {
      if (method === "Page.getNavigationHistory") return { currentIndex: 0, entries: [{}] };
      if (method === "Page.getLayoutMetrics") return { cssVisualViewport: { pageX: 0, pageY: 0 } };
      if (method === "Page.captureScreenshot") {
        if ((input as { format: string }).format === "jpeg" && heldStill) await heldStill();
        // A snapshot sizes its screenshot from the PNG header; viewers get JPEG frames as-is.
        return { data: (input as { format: string }).format === "png" ? PNG_HEADER : "ZnJhbWU=" };
      }
      // Snapshots shrink their screenshot in the page; the header stands in for the result.
      if (method === "Runtime.callFunctionOn") return { result: { value: PNG_HEADER } };
      if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "main" } } };
      if (method === "Page.createIsolatedWorld") {
        const name =
          typeof input === "object" && input !== null && "worldName" in input
            ? input.worldName
            : undefined;
        const contextIds = new Map([
          ["cocode-preview", 1],
          ["cocode-preview-viewport", 9],
          ["cocode-preview-title", 11],
        ]);
        return { executionContextId: typeof name === "string" ? (contextIds.get(name) ?? 7) : 7 };
      }
      if (
        method === "Runtime.evaluate" &&
        typeof input === "object" &&
        input !== null &&
        "contextId" in input &&
        input.contextId === 11
      ) {
        if ("awaitPromise" in input && input.awaitPromise) return new Promise(() => {});
        return { result: { type: "undefined" } };
      }
      if (method === "Runtime.evaluate" && (input as { contextId?: number }).contextId === 1) {
        return { result: { value: [] } };
      }
      // The recorder drops its last copy on every copy or cut key it sees.
      if (
        method === "Input.dispatchKeyEvent" &&
        ["copy", "cut"].includes((input as { commands?: Array<string> }).commands?.[0] ?? "")
      ) {
        pageCopy = keyCopy;
      }
      if (method === "Runtime.evaluate" && (input as { contextId?: number }).contextId === 7) {
        const value = pageCopy;
        pageCopy = "";
        return { result: { value } };
      }
      if (method === "Runtime.evaluate" && (input as { contextId?: number }).contextId === 9)
        return desktopSizeAnswer?.() ?? { result: { value: { ...viewport } } };
      return { result: { value: "evaluated" } };
    }),
  };
}

function fileChooserElement(accept: string) {
  return {
    getAttribute: async () => accept,
    evaluate: (probe: (element: { ownerDocument: unknown }) => boolean) =>
      Promise.resolve(
        probe({
          ownerDocument: (globalThis as typeof globalThis & { document?: unknown }).document,
        }),
      ),
  };
}

function makeContext(onClose?: (context: BrowserContext) => void, initialUrl = "about:blank") {
  const events = new NodeEvents.EventEmitter();
  const sessions: ReturnType<typeof makeSession>[] = [];
  let url = initialUrl;
  let viewport: ReturnType<Page["viewportSize"]> = { width: 1280, height: 800 };
  const cssViewport = { width: 1920, height: 1080 };
  let closed = false;
  let contextClosed = false;
  const page = {
    on: (name: string, callback: (...args: unknown[]) => void) => events.on(name, callback),
    once: (name: string, callback: (...args: unknown[]) => void) => events.once(name, callback),
    off: (name: string, callback: (...args: unknown[]) => void) => events.off(name, callback),
    emit: (name: string, ...args: unknown[]) => events.emit(name, ...args),
    mouse: { move: async () => {}, click: vi.fn(async () => {}) },
    emitAsync: (name: string, ...args: unknown[]) =>
      Promise.all(events.listeners(name).map((listener) => listener(...args))),
    setDefaultTimeout: vi.fn(),
    setDefaultNavigationTimeout: vi.fn(),
    context: () => context,
    mainFrame: () => page,
    frames: () => [page],
    url: () => url,
    commit: (next: string) => {
      url = next;
    },
    title: vi.fn(async () => "test page"),
    viewportSize: vi.fn(() => viewport),
    setViewportSize: vi.fn(async (size: typeof viewport) => {
      viewport = size;
    }),
    goto: vi.fn(async (next: string, _options?: { timeout?: number; waitUntil?: string }) => {
      const pending = initialNavigation;
      initialNavigation = null;
      await pending?.();
      url = next;
      events.emit("load");
    }),
    goBack: vi.fn(async () => {}),
    goForward: vi.fn(async () => {}),
    reload: vi.fn(async () => {}),
    emulateMedia: vi.fn(async () => {}),
    waitForLoadState: vi.fn(async (_state?: string, _options?: { timeout?: number }) => {}),
    consoleMessages: vi.fn(async () => []),
    pageErrors: vi.fn(async () => []),
    evaluate: vi.fn(async (script?: unknown) =>
      String(script).includes("getEntriesByType")
        ? []
        : { url, title: "test page", loading: false, visibleText: "delete" },
    ),
    ariaSnapshot: vi.fn(async () => '- button "delete" [ref=e1]'),
    locator: vi.fn((): unknown => {
      throw new Error("Unexpected locator action");
    }),
    isClosed: () => closed,
    opener: vi.fn(async () => null),
    // Models Playwright: unload handlers always run, but `beforeunload` only with
    // `runBeforeUnload`, and a guarding page stays open behind a `beforeunload` dialog.
    beforeUnload: "none" as "none" | "listen" | "guard",
    unloadEvents: [] as string[],
    beforeUnloadDialog: null as null | {
      accept: ReturnType<typeof vi.fn>;
      dismiss: ReturnType<typeof vi.fn>;
    },
    // Set to hold the page open after `beforeunload` until resolved, as Playwright's
    // `runBeforeUnload` close resolves before the page actually closes.
    unloadGate: null as PromiseWithResolvers<void> | null,
    removed: false,
    pagehideBinding: null as (() => void) | null,
    pagehideWatched: Promise.withResolvers<void>(),
    close: vi.fn(async (options?: { runBeforeUnload?: boolean }) => {
      if (closed) return;
      const finish = () => {
        if (closed || page.removed) return;
        page.unloadEvents.push("pagehide");
        page.pagehideBinding?.();
        page.unloadEvents.push("visibilitychange");
        closed = true;
        events.emit("close");
      };
      if (!options?.runBeforeUnload || page.beforeUnload === "none") return finish();
      page.unloadEvents.push("beforeunload");
      if (page.beforeUnload === "listen" && page.unloadGate) {
        void page.unloadGate.promise.then(finish);
        return;
      }
      if (page.beforeUnload === "listen") return finish();
      const dialog = {
        type: () => "beforeunload",
        message: () => "",
        defaultValue: () => "",
        accept: vi.fn(async () => finish()),
        dismiss: vi.fn(async () => {}),
      };
      page.beforeUnloadDialog = dialog;
      events.emit("dialog", dialog);
    }),
  };
  const contextEvents = new NodeEvents.EventEmitter();
  const contextPages: Array<unknown> = [];
  const context = {
    page,
    sessions,
    cssViewport,
    pages: () => [...contextPages],
    addStartupPage: (startupPage: unknown) => {
      contextPages.push(startupPage);
    },
    on: (name: string, callback: (...args: unknown[]) => void) => contextEvents.on(name, callback),
    off: (name: string, callback: (...args: unknown[]) => void) =>
      contextEvents.off(name, callback),
    emit: (name: string, ...args: unknown[]) => contextEvents.emit(name, ...args),
    newPage: async () => {
      // Mirrors Playwright: BrowserContext emits "page" before newPage() resolves.
      contextEvents.emit("page", page);
      return page as unknown as Page;
    },
    grantPermissions: vi.fn(async () => {}),
    newCDPSession: async (_target: unknown) => {
      const session = makeSession(cssViewport);
      const send = session.send.getMockImplementation()!;
      // A desktop close listens for `pagehide` through a binding on this session.
      session.send.mockImplementation(async (method, input) => {
        const binding = (input as { expression?: string } | undefined)?.expression?.match(
          /pagehide", \(\) => (\w+)\(/,
        )?.[1];
        if (method !== "Runtime.evaluate" || !binding) return send(method, input);
        page.pagehideBinding = () => session.emit("Runtime.bindingCalled", { name: binding });
        page.pagehideWatched.resolve();
        return { result: { type: "undefined" } };
      });
      sessions.push(session);
      return session;
    },
    closing: Promise.withResolvers<void>(),
    close: vi.fn(async () => {
      if (contextClosed) return;
      contextClosed = true;
      context.closing.resolve();
      await page.close();
      onClose?.(context as unknown as BrowserContext);
    }),
  };
  return context;
}

// Runs the real encoder script against fake canvas and MediaRecorder globals.
function makeEncoderPage() {
  let paintedFrame = "";
  const pointers = new Map<string, [number, number]>();
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => ({
      drawImage(bitmap: { pixels: string }) {
        paintedFrame = bitmap.pixels;
      },
      fillRect() {},
      save() {},
      restore() {},
      fill() {},
      stroke() {},
      beginPath() {},
      arc() {},
      scale() {},
      translate(x: number, y: number) {
        pointers.set(paintedFrame, [x, y]);
      },
    }),
    captureStream: (frameRate?: number) => ({
      frameRate,
      getTracks: () => [],
      getVideoTracks: () => [{ requestFrame() {} }],
    }),
  };
  const video = {
    play: async () => {},
    pause() {},
    requestVideoFrameCallback: (callback: () => void) => queueMicrotask(callback),
  };
  class FakeMediaRecorder {
    static isTypeSupported = (type: string) => type === "video/webm";
    mimeType = "video/webm";
    state = "inactive";
    onstart: (() => void) | null = null;
    onstop: (() => void) | null = null;
    ondataavailable: ((event: { data: Blob }) => void) | null = null;
    readonly stream: { frameRate?: number };
    constructor(stream: { frameRate?: number }) {
      this.stream = stream;
    }
    start() {
      this.state = "recording";
      this.onstart?.();
    }
    stop() {
      this.state = "inactive";
      this.ondataavailable?.({ data: new Blob([paintedFrame]) });
      this.onstop?.();
    }
  }
  const sandbox: Record<string, unknown> = {
    document: { createElement: (tag: string) => (tag === "video" ? video : canvas) },
    Path2D: function Path2D() {},
    MediaRecorder: FakeMediaRecorder,
    createImageBitmap: async (blob: Blob) => ({
      width: 1280,
      height: 800,
      pixels: await blob.text(),
      close() {},
    }),
    atob,
    btoa,
    Blob,
    performance,
    setInterval,
    clearInterval,
  };
  sandbox.window = sandbox;
  const context = NodeVM.createContext(sandbox);
  return {
    ...makeContext().page,
    pointers,
    evaluate: vi.fn(async (script: string | ((arg: unknown) => unknown), arg?: unknown) =>
      typeof script === "string"
        ? NodeVM.runInContext(script, context)
        : NodeVM.runInContext(`(${script.toString()})`, context)(arg),
    ),
  };
}

const contexts: ReturnType<typeof makeContext>[] = [];
let encoderPageOverride: Page | ReturnType<typeof makeEncoderPage> | undefined;
let realContextOverride: BrowserContext | undefined;
let realDesktopPage: (() => Promise<{ browser: Browser; page: Page }>) | undefined;
const contextRequests: Array<{ profileId: string; isolated: boolean }> = [];
const restartedProfiles: string[] = [];
const clearedProfiles: string[] = [];
let heldStill: (() => Promise<void>) | null = null;
let pageCopy = "";
let keyCopy = "";
const nextStartupPages: Array<ReturnType<typeof makeContext>["page"]> = [];
let nextPersistentContextHook: ((context: ReturnType<typeof makeContext>) => void) | null = null;
let contextFailure: Error | null = null;
let pageSetupFailure: Error | null = null;
let initialNavigation: (() => Promise<void>) | null = null;
let desktopRendersNext = false;
let desktopPageUrl = "about:blank";
/** Runs before a connected desktop page answers its setup commands. */
let desktopSetup: (() => Promise<void>) | null = null;
/** Replaces the answer to the desktop page's size reads. */
let desktopSizeAnswer: (() => Promise<Record<string, unknown>>) | null = null;
const desktopDetaches = new NodeEvents.EventEmitter();
let desktopDetachReady = Promise.withResolvers<void>();
let desktopReleased = Promise.withResolvers<void>();
const desktopTabs = new Set<string>();
const desktopRenders = (tabId: string) => {
  if (desktopRendersNext) {
    desktopRendersNext = false;
    desktopTabs.add(tabId);
  }
  return desktopTabs.has(tabId);
};
const shownDesktopTabs = new (class extends Set<string> {
  override add(tabId: string) {
    super.add(tabId);
    desktopDetaches.emit("shown", tabId);
    return this;
  }
})();
const showDesktopTab = (tabId: string) => {
  shownDesktopTabs.add(tabId);
};
const releasedDesktopTabs: Array<string> = [];
const desktopViewerSizes: Array<string | null> = [];
const desktopViewerSizeOffers = new NodeEvents.EventEmitter();
const threadProjects = new Map<ThreadId, ProjectId>();
const projectBrowserProfileOverrides = new Map<ProjectId, BrowserProfileId>();
let desktopConnectionStarted: PromiseWithResolvers<void> | null = null;
let desktopConnectionGate: PromiseWithResolvers<void> | null = null;
const desktopConnections: Array<{
  endpoint: string;
  context: ReturnType<typeof makeContext>;
  browser: { close: ReturnType<typeof vi.fn> };
}> = [];
const testThread = {
  threadId: ThreadId.make("browser-test-thread"),
  providerSessionId: "agent-a",
  providerInstanceId: ProviderInstanceId.make("codex"),
};
const scope = {
  environmentId: EnvironmentId.make("browser-test-environment"),
  thread: testThread,
  client: undefined,
  requestNamespace: "browser-test",
  capabilities: new Set(["preview"] as const),
  issuedAt: 1,
};
const asSession = (providerSessionId: string) => ({
  ...scope,
  thread: { ...testThread, providerSessionId },
});
const dependencies = Layer.mergeAll(
  Broker.layer,
  Manager.layer,
  Layer.succeed(ServerEnvironment.ServerEnvironment, {
    getEnvironmentId: Effect.succeed(scope.environmentId),
    getDescriptor: Effect.die("unused descriptor"),
  }),
  Layer.effect(
    PreviewBrowser.PreviewBrowser,
    Effect.map(PreviewBrowser.PreviewBrowser, (base) =>
      PreviewBrowser.PreviewBrowser.of({
        ...base,
        fullInstalled: Effect.succeedNone,
      }),
    ),
  ).pipe(Layer.provide(PreviewBrowser.layer), Layer.provide(FetchHttpClient.layer)),
  Layer.effect(
    ManagedPolicy.ManagedPolicy,
    ManagedPolicy.fromDocument("/test/policy.json", undefined),
  ),
  Layer.succeed(DesktopChannel.DesktopBrowserChannel, {
    available: true,
    awaitAttached: (key) => Effect.sync(() => desktopRenders(key.tabId)),
    detached: Stream.callback<{ threadId: string; tabId: string }>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const onDetach = (key: { threadId: string; tabId: string }) =>
            Queue.offerUnsafe(queue, key);
          desktopDetaches.on("detach", onDetach);
          desktopDetachReady.resolve();
          return onDetach;
        }),
        (onDetach) => Effect.sync(() => desktopDetaches.off("detach", onDetach)),
      ),
    ),
    attached: Stream.callback<{ threadId: string; tabId: string }>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const onAttach = (key: { threadId: string; tabId: string }) =>
            Queue.offerUnsafe(queue, key);
          desktopDetaches.on("attach", onAttach);
          return onAttach;
        }),
        (onAttach) => Effect.sync(() => desktopDetaches.off("attach", onAttach)),
      ),
    ),
    isAttached: (key) => Effect.sync(() => desktopRenders(key.tabId)),
    isShown: (key) => shownDesktopTabs.has(key.tabId),
    shown: Stream.empty,
    isRecording: () => false,
    awaitShown: (key, timeout) =>
      shownDesktopTabs.has(key.tabId)
        ? Effect.succeed(true)
        : Effect.callback<boolean>((resume) => {
            const onShown = (tabId: string) => {
              if (tabId === key.tabId) resume(Effect.succeed(true));
            };
            desktopDetaches.on("shown", onShown);
            return Effect.sync(() => desktopDetaches.off("shown", onShown));
          }).pipe(Effect.timeoutOrElse({ duration: timeout, orElse: () => Effect.succeed(false) })),
    loadFailure: () => undefined,
    endpoint: (key) =>
      Effect.acquireRelease(Effect.succeed(`ws://desktop/${key.tabId}`), () =>
        Effect.sync(() => {
          releasedDesktopTabs.push(key.tabId);
          desktopDetaches.emit("release", key.tabId);
          desktopReleased.resolve();
        }),
      ),
    pointer: () => Effect.void,
    viewerSize: (_key, size) =>
      Effect.sync(() => {
        desktopViewerSizes.push(size && `${size.width}x${size.height}`);
        desktopViewerSizeOffers.emit("offer");
      }),
    turn: () => Effect.void,
  }),
  PreviewAgentActivity.layer,
  Layer.effect(
    ProjectionStoreV2.ProjectionStoreV2,
    Effect.map(ProjectionStoreV2.ProjectionStoreV2, (base) =>
      ProjectionStoreV2.ProjectionStoreV2.of({
        ...base,
        getThreadShell: (threadId) => {
          const projectId = threadProjects.get(threadId);
          return Effect.succeed(
            projectId === undefined
              ? null
              : v2PullRequestThread({
                  id: threadId,
                  projectId,
                  title: "Thread",
                  modelSelection: {
                    instanceId: ProviderInstanceId.make("codex"),
                    model: "gpt-5",
                  },
                  runtimeMode: "full-access",
                  interactionMode: "default",
                  branch: null,
                  worktreePath: null,
                  pullRequests: [],
                  latestUserMessageAt: null,
                  createdAt: "2026-08-01T00:00:00.000Z",
                  updatedAt: "2026-08-01T00:00:00.000Z",
                  archivedAt: null,
                  settledOverride: null,
                  settledAt: null,
                }),
          );
        },
      }),
    ),
  ).pipe(Layer.provide(ProjectionStoreV2.layer), Layer.provide(SqlitePersistence.layerMemory)),
  Layer.effect(
    ServerSettings.ServerSettingsService,
    Effect.map(ServerSettings.ServerSettingsService, (base) =>
      ServerSettings.ServerSettingsService.of({
        ...base,
        getSettings: Effect.sync(() => ({
          ...DEFAULT_SERVER_SETTINGS,
          projectSettingsOverrides: Object.fromEntries(
            [...projectBrowserProfileOverrides.entries()].map(
              ([projectId, projectBrowserProfileId]) => [projectId, { projectBrowserProfileId }],
            ),
          ),
        })),
      }),
    ),
  ).pipe(Layer.provide(ServerSettings.layerTest())),
  fakeContextsLayer,
).pipe(
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "cocode-server-browser-" })),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);
const layer = ServerBrowser.layer.pipe(Layer.provideMerge(dependencies));
const ready = Effect.gen(function* () {
  const browser = yield* ServerBrowser.ServerBrowser;
  const broker = yield* Broker.PreviewAutomationBroker;
  yield* Effect.yieldNow;
  const opened = yield* broker.invoke<PreviewAutomationStatus>({
    scope,
    operation: "open",
    input: { reuseExistingTab: false, show: false },
  });
  const tabId = PreviewTabId.make(opened.tabId!);
  return { browser, broker, tabId };
});
const viewerInput = (tabId: string, canOperate: boolean) => ({
  threadId: scope.thread.threadId,
  tabId,
  canOperate,
  maxWidth: 1280,
  maxHeight: 800,
  quality: 70,
});
/** Fills a viewer's output with frames; resolves once every one of them is acknowledged. */
const stallViewer = (viewer: ServerBrowser.ServerBrowserViewer) => {
  const output = viewer.output as unknown as Queue.Queue<ServerBrowser.ServerBrowserViewerOutput>;
  const acked = Promise.withResolvers<void>();
  let unacked = 0;
  const ack = Effect.sync(() => {
    if (--unacked === 0) acked.resolve();
  });
  while (Queue.offerUnsafe(output, { _tag: "frame", data: Buffer.alloc(0), ack })) unacked++;
  return Effect.promise(() => acked.promise);
};
const viewportSizes = (items: ReadonlyArray<ServerBrowser.ServerBrowserViewerOutput>) =>
  items.flatMap((item) => (item._tag === "viewport" ? [`${item.width}x${item.height}`] : []));
const openDesktopViewer = Effect.gen(function* () {
  const browser = yield* ServerBrowser.ServerBrowser;
  const manager = yield* Manager.PreviewManager;
  desktopRendersNext = true;
  const { tabId } = yield* manager.open({ threadId: scope.thread.threadId, runtime: "server" });
  const viewer = yield* browser.attachViewer(viewerInput(tabId, true));
  const context = desktopConnections[0]!.context;
  const cdp = context.sessions[0]!;
  const resize = (width: number, height: number) => {
    Object.assign(context.cssViewport, { width, height });
    return Effect.promise(() => cdp.emitAsync("Page.frameResized"));
  };
  return { tabId, viewer, context, cdp, resize };
});

beforeEach(() => {
  contexts.length = 0;
  encoderPageOverride = undefined;
  realContextOverride = undefined;
  realDesktopPage = undefined;
  contextRequests.length = 0;
  restartedProfiles.length = 0;
  clearedProfiles.length = 0;
  heldStill = null;
  contextFailure = null;
  pageSetupFailure = null;
  initialNavigation = null;
  pageCopy = "";
  keyCopy = "";
  nextStartupPages.length = 0;
  nextPersistentContextHook = null;
  desktopTabs.clear();
  shownDesktopTabs.clear();
  threadProjects.clear();
  projectBrowserProfileOverrides.clear();
  desktopConnectionStarted = null;
  desktopConnectionGate = null;
  desktopRendersNext = false;
  desktopPageUrl = "about:blank";
  desktopSetup = null;
  desktopSizeAnswer = null;
  desktopDetachReady = Promise.withResolvers<void>();
  desktopReleased = Promise.withResolvers<void>();
  releasedDesktopTabs.length = 0;
  desktopViewerSizes.length = 0;
  desktopConnections.length = 0;
});

it.effect("preview_open reports its navigation timeout instead of the request budget", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { broker, tabId } = yield* ready;
      const manager = yield* Manager.PreviewManager;
      initialNavigation = async () => {
        throw Object.assign(new Error("page.goto: Timeout 15000ms exceeded."), {
          name: "TimeoutError",
        });
      };

      const error = yield* broker
        .invoke<PreviewAutomationStatus>({
          scope,
          operation: "open",
          input: {
            url: "http://localhost:1337/",
            reuseExistingTab: false,
            show: false,
          },
        })
        .pipe(Effect.flip);

      expect(error).toMatchObject({
        _tag: "PreviewAutomationTimeoutError",
        timeoutMs: 15_000,
      });
      expect(error.message).toBe("Preview automation open timed out after 15000ms.");
      const { sessions } = yield* manager.list({ threadId: scope.thread.threadId });
      expect(sessions.map((session) => session.tabId)).toEqual([tabId]);
      expect(contexts[1]!.page.close).toHaveBeenCalled();
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("preview_open fails within a minute when a desktop page stops answering its setup", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { broker } = yield* ready;
      const stalled = Promise.withResolvers<void>();
      const answered = Promise.withResolvers<void>();
      desktopSetup = () => {
        stalled.resolve();
        return answered.promise;
      };
      desktopRendersNext = true;
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          vi.useRealTimers();
          answered.resolve();
        }),
      );

      const outcome = yield* broker
        .invoke<PreviewAutomationStatus>({
          scope,
          operation: "open",
          input: { url: "http://localhost:1337/", reuseExistingTab: false, open: false },
        })
        .pipe(
          Effect.flip,
          Effect.map((error) => error._tag),
          Effect.timeoutOrElse({
            duration: "1 minute",
            orElse: () => Effect.succeed("still blocked after a minute"),
          }),
          Effect.forkScoped,
        );
      yield* Effect.promise(() => stalled.promise);
      yield* Effect.promise(() => vi.advanceTimersByTimeAsync(59_000));
      yield* TestClock.adjust("59 seconds");
      yield* TestClock.adjust("1 second");

      expect(yield* Fiber.join(outcome)).toBe("PreviewAutomationTimeoutError");
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("a user's desktop tab outlives a stalled setup that an agent stops waiting for", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { broker, browser } = yield* ready;
      const manager = yield* Manager.PreviewManager;
      const stalled = Promise.withResolvers<void>();
      const answered = Promise.withResolvers<void>();
      const cleared = Promise.withResolvers<void>();
      desktopSetup = () => {
        stalled.resolve();
        return answered.promise;
      };
      desktopRendersNext = true;
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          vi.useRealTimers();
          answered.resolve();
        }),
      );

      const { tabId } = yield* manager.open({
        threadId: scope.thread.threadId,
        runtime: "server",
      });
      yield* Effect.promise(() => stalled.promise);
      yield* Effect.promise(() => vi.advanceTimersByTimeAsync(20_000));
      expect(releasedDesktopTabs).toEqual([]);
      const error = yield* broker
        .invoke<PreviewAutomationStatus>({ scope, tabId, operation: "open", input: {} })
        .pipe(Effect.flip);
      expect(error).toMatchObject({ _tag: "PreviewAutomationTimeoutError", timeoutMs: 15_000 });

      answered.resolve();
      yield* browser.attachViewer(viewerInput(tabId, true));
      const { send } = desktopConnections[0]!.context.sessions[0]!;
      const answer = send.getMockImplementation()!;
      send.mockImplementation(async (method, params) => {
        if (method === "Network.clearBrowserCookies") cleared.resolve();
        return answer(method, params);
      });
      yield* manager.adjust({ threadId: scope.thread.threadId, tabId, clear: "cookies" });
      yield* Effect.promise(() => cleared.promise);
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("an implicit open never replaces the agent's own tab while it reconnects", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const broker = yield* Broker.PreviewAutomationBroker;
      const manager = yield* Manager.PreviewManager;
      yield* ServerBrowser.ServerBrowser;
      yield* Effect.yieldNow;
      const stalled = Promise.withResolvers<void>();
      const answered = Promise.withResolvers<void>();
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          vi.useRealTimers();
          answered.resolve();
        }),
      );
      const open = (session: typeof scope) =>
        broker.invoke<PreviewAutomationStatus>({
          scope: session,
          operation: "open",
          input: { open: false },
        });
      const other = asSession("agent-b");

      desktopRendersNext = true;
      const tabId = PreviewTabId.make((yield* open(scope)).tabId!);
      // Reading the tab makes it the one the broker remembers for the other agent.
      yield* broker.invoke<unknown>({ scope: other, tabId, operation: "snapshot", input: {} });

      yield* Effect.promise(() => desktopDetachReady.promise);
      desktopSetup = () => {
        stalled.resolve();
        return answered.promise;
      };
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const key = { threadId: scope.thread.threadId, tabId };
      desktopDetaches.emit("detach", key);
      yield* Effect.promise(() => desktopReleased.promise);
      desktopDetaches.emit("attach", key);
      yield* Effect.promise(() => stalled.promise);
      yield* Effect.promise(() => vi.advanceTimersByTimeAsync(19_000));

      expect(yield* open(scope).pipe(Effect.flip)).toMatchObject({
        _tag: "PreviewAutomationTimeoutError",
        timeoutMs: 15_000,
      });
      const { sessions } = yield* manager.list({ threadId: scope.thread.threadId });
      expect(sessions.map((session) => session.tabId)).toEqual([tabId]);
      vi.useRealTimers();
      expect((yield* open(other)).tabId).not.toBe(tabId);

      answered.resolve();
      yield* broker.invoke<unknown>({ scope, operation: "snapshot", input: {} });
      expect((yield* open(scope)).tabId).toBe(tabId);
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("navigate returns the committed page while its load event is still pending", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { broker, tabId } = yield* ready;
      const page = contexts[0]!.page;
      page.title.mockResolvedValue("Heavy page");
      const heavy = "http://localhost:5173/heavy";
      const timedOut = (method: string, timeout: number | undefined) =>
        Object.assign(new Error(`${method}: Timeout ${timeout}ms exceeded.`), {
          name: "TimeoutError",
        });
      // The document commits and parses, but a stalled subresource holds back `load`.
      page.goto.mockImplementation(async (next, options) => {
        page.commit(next);
        page.emit("request", {
          url: () => next,
          isNavigationRequest: () => true,
          frame: () => page,
        });
        if (options?.waitUntil === "load") throw timedOut("page.goto", options.timeout);
      });
      page.waitForLoadState.mockImplementation(async (state, options) => {
        if (state === undefined || state === "load") {
          throw timedOut("page.waitForLoadState", options?.timeout);
        }
      });

      const status = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        tabId,
        operation: "navigate",
        input: { url: heavy, timeoutMs: 4_000 },
      });

      expect(status).toMatchObject({ url: heavy, title: "Heavy page", loading: true });
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect.each([
  { name: "an agent navigate", message: null },
  { name: "a viewer navigate", message: { type: "navigate", url: "http://localhost:5173/next" } },
  { name: "a viewer Back", message: { type: "history", delta: -1 } },
  { name: "a viewer Forward", message: { type: "history", delta: 1 } },
  { name: "a viewer Reload", message: { type: "reload" } },
  { name: "a viewer hard reload", message: { type: "reload", ignoreCache: true } },
])("$name stops a page script that never yields before it navigates", ({ message }) =>
  Effect.scoped(
    Effect.gen(function* () {
      const { browser, broker, tabId } = yield* ready;
      const viewer = message ? yield* browser.attachViewer(viewerInput(tabId, true)) : null;
      if (viewer) yield* viewer.input({ type: "takeControl" });
      const { page, sessions } = requirePresent(contexts[0]);
      // As in Chrome: the hung renderer answers nothing, and a terminate reaches it only while
      // no navigation is pending.
      let stopped = false;
      const probed = Promise.withResolvers<void>();
      const navigatedAfterStop: Array<boolean> = [];
      for (const cdp of sessions) {
        const send = cdp.send.getMockImplementation()!;
        cdp.send.mockImplementation((method, input) => {
          if (
            method === "Runtime.evaluate" &&
            typeof input === "object" &&
            input !== null &&
            "expression" in input &&
            input.expression === "0"
          ) {
            probed.resolve();
            return new Promise(() => {});
          }
          if (method === "Page.getNavigationHistory") {
            return Promise.resolve({
              currentIndex: 1,
              entries: [{ url: "http://localhost:5173/prev" }, { url: "http://localhost:5173/" }],
            });
          }
          if (method === "Runtime.terminateExecution") stopped = true;
          if (method === "Page.reload") navigatedAfterStop.push(stopped);
          return send(method, input);
        });
      }
      const goto = requirePresent(page.goto.getMockImplementation());
      page.goto.mockImplementation(async (next, options) => {
        navigatedAfterStop.push(stopped);
        return goto(next, options);
      });
      for (const method of ["goBack", "goForward", "reload"] as const) {
        page[method].mockImplementation(async () => {
          navigatedAfterStop.push(stopped);
        });
      }

      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const result = yield* (
        viewer
          ? viewer.input(message)
          : broker.invoke<PreviewAutomationStatus>({
              scope,
              tabId,
              operation: "navigate",
              input: { url: "http://localhost:5173/next", timeoutMs: 5_000 },
            })
      ).pipe(Effect.forkScoped);
      const probing = yield* Effect.raceFirst(
        Effect.promise(() => probed.promise).pipe(Effect.as(true)),
        Fiber.await(result).pipe(Effect.as(false)),
      );
      if (probing) yield* Effect.promise(() => vi.advanceTimersByTimeAsync(1_000));
      yield* Fiber.join(result);

      expect(navigatedAfterStop).toEqual([true]);
    }),
  ).pipe(Effect.ensuring(Effect.sync(() => vi.useRealTimers())), Effect.provide(layer)),
);

it.effect("navigate fails when the page never commits within its timeout", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { broker, tabId } = yield* ready;
      contexts[0]!.page.goto.mockImplementation(async () => {
        throw Object.assign(new Error("page.goto: Timeout 4000ms exceeded."), {
          name: "TimeoutError",
        });
      });

      const error = yield* broker
        .invoke<PreviewAutomationStatus>({
          scope,
          tabId,
          operation: "navigate",
          input: { url: "http://10.255.255.1/", timeoutMs: 4_000 },
        })
        .pipe(Effect.flip);

      expect(error).toMatchObject({ _tag: "PreviewAutomationTimeoutError", timeoutMs: 4_000 });
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("[control:sync-fix-50155] warns when desktop misses a tab", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { broker, tabId } = yield* ready;
      const manager = yield* Manager.PreviewManager;
      desktopRendersNext = true;
      const desktopTab = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        operation: "open",
        input: { reuseExistingTab: false, show: false },
      });
      const { sessions } = yield* manager.list({ threadId: scope.thread.threadId });
      const headlessOf = (id: string | null) =>
        sessions.find((session) => session.tabId === id)?.headless;

      expect(headlessOf(tabId)).toBe(true);
      expect(headlessOf(desktopTab.tabId)).toBeUndefined();
      const headless = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        tabId,
        operation: "status",
        input: {},
      });
      expect(headless.profileWarning).toContain("desktop profile");
      expect(desktopTab.profileWarning).toBeUndefined();
      const events = yield* manager.subscribeEvents;
      requirePresent(contexts[0]).page.emit("popup", makeContext().page);
      let event = yield* PubSub.take(events);
      while (event.type !== "opened") event = yield* PubSub.take(events);
      const popup = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        tabId: event.snapshot.tabId,
        operation: "status",
        input: {},
      });
      expect(popup.profileWarning).toBe(headless.profileWarning);
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("a server started without the desktop browser channel marks its tabs headless", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { broker, tabId } = yield* ready;
      const manager = yield* Manager.PreviewManager;
      const { sessions } = yield* manager.list({ threadId: scope.thread.threadId });

      const status = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        tabId,
        operation: "status",
        input: {},
      });
      expect(status.profileWarning).toBeUndefined();
      expect(sessions.find((session) => session.tabId === tabId)?.headless).toBe(true);
    }),
  ).pipe(
    Effect.provide(
      ServerBrowser.layer.pipe(
        Layer.provide(DesktopChannel.layer),
        Layer.provideMerge(dependencies),
      ),
    ),
  ),
);

it.effect("viewer navigate Stop settles", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { browser, broker, tabId } = yield* ready;
      const manager = yield* Manager.PreviewManager;
      const events = yield* manager.subscribeEvents;
      const viewer = yield* browser.attachViewer(viewerInput(tabId, true));
      yield* viewer.input({ type: "takeControl" });
      const started = Promise.withResolvers<void>();
      const committed = Promise.withResolvers<void>();
      const page = contexts[0]!.page;
      page.goto.mockImplementationOnce(() => {
        started.resolve();
        return committed.promise;
      });
      const navigation = yield* viewer
        .input({ type: "navigate", url: "http://10.255.255.1/" })
        .pipe(Effect.forkScoped);
      yield* Effect.promise(() => started.promise);
      const cdp = contexts[0]!.sessions.at(-1)!;
      const send = cdp.send.getMockImplementation()!;
      const request = {
        url: () => "https://example.com/pending",
        method: () => "GET",
        isNavigationRequest: () => true,
        frame: () => page,
        failure: () => ({ errorText: "net::ERR_ABORTED" }),
      };
      const typed = Promise.withResolvers<void>();
      let cancelled = false;
      cdp.send.mockImplementation(async (operation, input) => {
        if (operation === "Input.insertText") typed.resolve();
        if (operation === "Page.stopLoading") {
          cancelled = true;
          committed.reject(new Error("net::ERR_ABORTED"));
          page.emit("requestfailed", request);
        }
        return send(operation, input);
      });
      const correction = yield* Effect.gen(function* () {
        yield* viewer.input({ type: "navigate", url: "http://localhost:5173/fixed" });
        yield* viewer.input({ type: "text", text: "hello" });
      }).pipe(Effect.forkScoped);
      yield* Effect.addFinalizer(() => Effect.sync(() => committed.resolve()));
      // The text reaches the page while the first navigation is still uncommitted.
      yield* Effect.promise(() => typed.promise);
      expect(page.goto).toHaveBeenLastCalledWith(
        "http://localhost:5173/fixed",
        expect.objectContaining({ waitUntil: "commit" }),
      );
      expect(contexts[0]!.sessions.at(-1)!.send).toHaveBeenCalledWith("Input.insertText", {
        text: "hello",
      });
      page.emit("request", request);
      let loadingEvent = yield* PubSub.take(events);
      while (
        loadingEvent.type !== "navigated" ||
        loadingEvent.snapshot.navStatus._tag !== "Loading"
      ) {
        loadingEvent = yield* PubSub.take(events);
      }
      const reader = yield* browser.attachViewer(viewerInput(tabId, false));
      yield* reader.input({ type: "stopLoading" });
      expect(cancelled).toBe(false);
      yield* viewer.input({ type: "stopLoading" });
      expect(cancelled).toBe(true);
      using timeout = vi.spyOn(globalThis, "setTimeout");
      expect(timeout).not.toHaveBeenCalledWith(expect.any(Function), 5_000);
      const status = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        tabId,
        operation: "status",
        input: {},
      });
      expect(status.loading).toBe(false);
      let settled = yield* PubSub.take(events);
      while (settled.type !== "navigated" || settled.snapshot.navStatus._tag !== "Success") {
        settled = yield* PubSub.take(events);
      }
      expect(settled.snapshot.navStatus.url).toBe("http://localhost:5173/fixed");
      expect(page.goto).toHaveBeenCalledTimes(2);
      yield* viewer.input({ type: "releaseControl" });
      yield* Fiber.join(navigation);
      yield* Fiber.join(correction);
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("viewer Back does not return to the tab's initial about:blank", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { browser, tabId } = yield* ready;
      const viewer = yield* browser.attachViewer(viewerInput(tabId, true));
      yield* viewer.input({ type: "takeControl" });
      const { page, sessions } = contexts[0]!;
      let firstEntryUrl = "about:blank";
      for (const cdp of sessions) {
        const send = cdp.send.getMockImplementation()!;
        cdp.send.mockImplementation(async (method, input) =>
          method === "Page.getNavigationHistory"
            ? {
                currentIndex: 1,
                entries: [{ url: firstEntryUrl }, { url: "http://localhost:5173/" }],
              }
            : send(method, input),
        );
      }

      yield* viewer.input({ type: "history", delta: -1 });
      expect(page.goBack).not.toHaveBeenCalled();

      firstEntryUrl = "http://localhost:5173/start";
      yield* viewer.input({ type: "history", delta: -1 });
      expect(page.goBack).toHaveBeenCalledOnce();
      yield* viewer.input({ type: "releaseControl" });
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect.each([
  { stalled: false, waitMs: 80 },
  { stalled: true, waitMs: 300 },
])(
  "waits for the recorded glide and bounds the encoder delay (stalled: $stalled)",
  ({ stalled, waitMs }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const { broker, tabId } = yield* ready;
        const { page } = requirePresent(contexts[0]);
        const encoder = makeEncoderPage();
        encoderPageOverride = encoder;
        yield* broker.invoke({ scope, tabId, operation: "recordingStart", input: {} });
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
        const started = Promise.withResolvers<void>();
        const release = Promise.withResolvers<void>();
        const evaluate = requirePresent(encoder.evaluate.getMockImplementation());
        encoder.evaluate.mockImplementationOnce(async (script, arg) => {
          started.resolve();
          await release.promise;
          return evaluate(script, arg);
        });
        const clicked = yield* broker
          .invoke({
            scope,
            tabId,
            operation: "click",
            input: { x: 50, y: 10 },
          })
          .pipe(Effect.forkScoped);
        yield* Effect.promise(() => started.promise);
        yield* Effect.promise(() => vi.advanceTimersByTimeAsync(waitMs));
        if (!stalled) release.resolve();
        yield* Effect.promise(() => vi.advanceTimersByTimeAsync(339));
        expect(page.mouse.click.mock.calls).toEqual([]);
        yield* Effect.promise(() => vi.advanceTimersByTimeAsync(1));
        expect(page.mouse.click.mock.calls).toEqual([[50, 10, { button: "left", clickCount: 1 }]]);
        yield* Fiber.join(clicked);
        yield* broker.invoke({ scope, tabId, operation: "recordingStop", input: {} });
      }),
    ).pipe(Effect.ensuring(Effect.sync(() => vi.useRealTimers())), Effect.provide(layer)),
);

it.effect.each([
  { desktop: false, initial: [360, 240], resized: [360, 240] },
  { desktop: true, initial: [120, 80], resized: [240, 160] },
])(
  "[control:sync-clip-50644-f7830b] records the cursor at the zoomed page position from start to stop (desktop: $desktop)",
  ({ desktop, initial, resized }) =>
    Effect.scoped(
      Effect.gen(function* () {
        desktopRendersNext = desktop;
        const { broker, tabId } = yield* ready;
        const context = requirePresent(desktop ? desktopConnections[0]?.context : contexts[0]);
        const cdp = requirePresent(context.sessions[0]);
        if (!desktop) {
          const manager = yield* Manager.PreviewManager;
          yield* manager.adjust({ threadId: scope.thread.threadId, tabId, zoomFactor: 2 });
        }
        const encoder = makeEncoderPage();
        encoderPageOverride = encoder;
        yield* broker.invoke({ scope, tabId, operation: "recordingStart", input: {} });
        yield* broker.invoke({ scope, tabId, operation: "hover", input: { x: 182, y: 122 } });
        if (desktop) {
          context.cssViewport.width = 960;
          yield* Effect.promise(() => cdp.emitAsync("Page.frameResized"));
        }
        const session = requirePresent(context.sessions.at(-1));
        session.emit("Page.screencastFrame", {
          data: Buffer.from("live").toString("base64"),
          sessionId: 7,
          metadata: { deviceWidth: 1280 },
        });
        const send = requirePresent(cdp.send.getMockImplementation());
        cdp.send.mockImplementation((method, input) =>
          method === "Page.captureScreenshot"
            ? Promise.resolve({ data: Buffer.from("final").toString("base64") })
            : send(method, input),
        );
        yield* broker.invoke({ scope, tabId, operation: "recordingStop", input: {} });
        expect([...encoder.pointers]).toEqual([
          ["frame", initial],
          ["live", resized],
          ["final", resized],
        ]);
      }),
    ).pipe(Effect.provide(layer)),
);

it.effect("saves a large recording as a binary download and removes its staged file", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { broker, tabId } = yield* ready;
      const fs = yield* FileSystem.FileSystem;
      const bytes = 8 * 1024 * 1024;
      const payload = Buffer.alloc(bytes, 0x5a);
      let stagedPath: string | undefined;
      const download = Promise.withResolvers<{ saveAs: (path: string) => Promise<void> }>();
      const sandbox = NodeVM.createContext({
        __cocodeRecorder: {
          frame: async () => true,
          stop: async () => ({ mimeType: "video/webm", count: 1, bytes }),
          chunk: async () => {
            throw new Error("Large recording used Base64 export");
          },
          download: () =>
            download.resolve({
              saveAs: async (path) => {
                stagedPath = path;
                await NodeFSP.writeFile(path, payload);
              },
            }),
        },
      });
      encoderPageOverride = {
        ...makeContext().page,
        evaluate: async (script: string | ((arg: unknown) => unknown), arg?: unknown) =>
          typeof script === "function"
            ? NodeVM.runInContext(`(${script.toString()})`, sandbox)(arg)
            : undefined,
        waitForEvent: () => download.promise,
      } as unknown as Page;

      yield* broker.invoke({ scope, tabId, operation: "recordingStart", input: {} });
      const artifact = yield* broker.invoke<{ path: string; sizeBytes: number }>({
        scope,
        tabId,
        operation: "recordingStop",
        input: {},
      });
      expect(artifact.sizeBytes).toBe(bytes);
      expect(Buffer.from(yield* fs.readFile(artifact.path)).equals(payload)).toBe(true);
      expect(stagedPath).toBeDefined();
      expect(yield* fs.exists(stagedPath!)).toBe(false);
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect.each([
  { refreshFails: false, expected: "final frame" },
  { refreshFails: true, expected: "frame" },
])(
  "saves the last page state when stopping a recording ($refreshFails)",
  ({ refreshFails, expected }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const { broker, tabId } = yield* ready;
        const fs = yield* FileSystem.FileSystem;
        yield* broker.invoke({ scope, tabId, operation: "recordingStart", input: {} });

        const cdp = contexts[0]!.sessions[0]!;
        const send = requirePresent(cdp.send.getMockImplementation());
        cdp.send.mockImplementation((method, input) => {
          if (method !== "Page.captureScreenshot") return send(method, input);
          return refreshFails
            ? Promise.reject(new Error("Page cannot capture a frame"))
            : Promise.resolve({ data: Buffer.from("final frame").toString("base64") });
        });
        const artifact = yield* broker.invoke<{ path: string }>({
          scope,
          tabId,
          operation: "recordingStop",
          input: {},
        });
        expect(yield* fs.readFileString(artifact.path)).toBe(expected);
      }),
    ).pipe(Effect.provide(layer)),
);

it.effect("a recording start that times out does not silently leave the tab recording", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { broker, tabId } = yield* ready;
      const cdp = contexts[0]!.sessions[0]!;
      const send = cdp.send.getMockImplementation()!;
      const capturing = Promise.withResolvers<void>();
      const firstFrame = Promise.withResolvers<void>();
      cdp.send.mockImplementation(async (method, input) => {
        if (method === "Page.captureScreenshot") {
          capturing.resolve();
          await firstFrame.promise;
        }
        return send(method, input);
      });
      const start = yield* broker
        .invoke<void>({ scope, tabId, operation: "recordingStart", input: {} })
        .pipe(Effect.flip, Effect.forkScoped);
      yield* Effect.promise(() => capturing.promise);
      yield* TestClock.adjust("16 seconds");
      const error = yield* Fiber.join(start);
      expect(error._tag).toBe("PreviewAutomationTimeoutError");

      // Queued before the late frame, so it runs right after the start settles.
      const stop = yield* broker
        .invoke({ scope, tabId, operation: "recordingStop", input: {} })
        .pipe(Effect.exit, Effect.forkScoped({ startImmediately: true }));
      firstFrame.resolve();
      const stillRecording = Exit.isSuccess(yield* Fiber.join(stop));
      const warned = /recording may|recording_stop/i.test(error.message);
      expect({ stillRecording, warned }).not.toEqual({ stillRecording: true, warned: false });
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("a stop sent while the recording start is still queued stops that recording", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { broker, tabId } = yield* ready;
      const cdp = contexts[0]!.sessions[0]!;
      const send = cdp.send.getMockImplementation()!;
      const busy = Promise.withResolvers<void>();
      const finish = Promise.withResolvers<void>();
      cdp.send.mockImplementation(async (method, input) => {
        if (
          method === "Runtime.evaluate" &&
          (input as { expression?: string }).expression?.includes("busy()")
        ) {
          busy.resolve();
          await finish.promise;
        }
        return send(method, input);
      });
      const invoke = (operation: "evaluate" | "recordingStart" | "recordingStop", input = {}) =>
        broker
          .invoke({ scope, tabId, operation, input })
          .pipe(Effect.exit, Effect.forkScoped({ startImmediately: true }));
      const evaluate = yield* invoke("evaluate", { expression: "busy()" });
      yield* Effect.promise(() => busy.promise);
      const start = yield* invoke("recordingStart");
      const stop = yield* invoke("recordingStop");
      // Status is answered outside the queue, once the requests sent before it have arrived.
      yield* broker.invoke({ scope, tabId, operation: "status", input: {} });
      finish.resolve();
      yield* Fiber.join(evaluate);
      expect(Exit.isSuccess(yield* Fiber.join(start))).toBe(true);
      expect(Exit.isSuccess(yield* Fiber.join(stop))).toBe(true);
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect.each([
  { order: ["recordingStart", "recordingStop"], succeeds: [true, true], recording: false },
  { order: ["recordingStop", "recordingStart"], succeeds: [false, true], recording: true },
] as const)(
  "$order sent while the page reopens take effect in that order",
  ({ order, succeeds, recording }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const { broker, tabId } = yield* ready;
        const reopened = makeContext();
        const newSession = reopened.newCDPSession;
        const reopening = Promise.withResolvers<void>();
        const finish = Promise.withResolvers<void>();
        reopened.newCDPSession = async (target) => {
          reopening.resolve();
          await finish.promise;
          return newSession(target);
        };
        realContextOverride = reopened as unknown as BrowserContext;
        contexts[0]!.page.emit("crash");
        yield* Effect.promise(() => reopening.promise);
        const send = (operation: "recordingStart" | "recordingStop") =>
          broker
            .invoke({ scope, tabId, operation, input: {} })
            .pipe(Effect.exit, Effect.forkScoped({ startImmediately: true }));
        const sent = yield* Effect.forEach(order, send);
        // Status does not wait for the page, so both requests have arrived once it answers.
        yield* broker.invoke({ scope, tabId, operation: "status", input: {} });
        finish.resolve();
        const answers = yield* Effect.forEach(sent, Fiber.join);
        expect(answers.map(Exit.isSuccess)).toEqual(succeeds);
        expect(Exit.isSuccess(yield* Fiber.join(yield* send("recordingStop")))).toBe(recording);
      }),
    ).pipe(Effect.provide(layer)),
);

it.effect("a person keeps control of an agent's tab when its page crashes", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { broker, tabId } = yield* ready;
      const browser = yield* ServerBrowser.ServerBrowser;
      const attach = (sessionId: string) =>
        browser.attachViewer({ ...viewerInput(tabId, true), sessionId });
      const act = broker.invoke<void>({
        scope,
        tabId,
        operation: "evaluate",
        input: { expression: "1" },
      });
      const refused = { reason: "humanControl" };
      yield* (yield* attach("person")).input({ type: "takeControl" });
      contexts[0]!.page.emit("crash");
      expect(yield* act.pipe(Effect.flip)).toMatchObject(refused);

      yield* (yield* attach("someone-else")).input({ type: "takeControl" });
      const returned = yield* attach("person");
      expect(yield* act.pipe(Effect.flip)).toMatchObject(refused);

      yield* returned.input({ type: "releaseControl" });
      expect(Exit.isSuccess(yield* act.pipe(Effect.exit))).toBe(true);

      // An agent's close that ran out of time must not close the page that comes back later.
      desktopRendersNext = true;
      const desktopTab = PreviewTabId.make(
        (yield* broker.invoke<PreviewAutomationStatus>({
          scope,
          operation: "open",
          input: { open: false, reuseExistingTab: false },
        })).tabId!,
      );
      yield* Effect.promise(() => desktopDetachReady.promise);
      desktopConnections[0]!.context.page.emit("crash");
      const closing = yield* broker
        .invoke<void>({ scope, tabId: desktopTab, operation: "close", input: {}, timeoutMs: 1 })
        .pipe(Effect.flip, Effect.forkScoped({ startImmediately: true }));
      yield* TestClock.adjust(1);
      // "Not found" would make the broker forget a tab that is still open.
      expect(yield* Fiber.join(closing)).toMatchObject({ _tag: "PreviewAutomationTimeoutError" });
      // So would a status without the tab, and the next open would add a second one.
      expect(yield* broker.invoke({ scope, operation: "status", input: {} })).toMatchObject({
        tabId: desktopTab,
      });
      const key = { threadId: scope.thread.threadId, tabId: desktopTab };
      desktopDetaches.emit("detach", key);
      desktopDetaches.emit("attach", key);
      yield* broker.invoke<void>({
        scope,
        tabId: desktopTab,
        operation: "evaluate",
        input: { expression: "1" },
      });
      const manager = yield* Manager.PreviewManager;
      const { sessions } = yield* manager.list({ threadId: scope.thread.threadId });
      expect(sessions.map((session) => session.tabId)).toContain(desktopTab);

      // Closing the tab while an agent waits for its next page must not set it up again.
      desktopConnections.at(-1)!.context.page.emit("crash");
      const connections = desktopConnections.length;
      const waiting = yield* broker
        .invoke<void>({
          scope,
          tabId: desktopTab,
          operation: "evaluate",
          input: { expression: "1" },
        })
        .pipe(Effect.flip, Effect.forkScoped({ startImmediately: true }));
      yield* broker.invoke({ scope, tabId: desktopTab, operation: "status", input: {} });
      yield* manager.close(key);
      desktopDetaches.emit("detach", key);
      expect(yield* Fiber.join(waiting)).toMatchObject({
        _tag: "PreviewAutomationTabNotFoundError",
      });
      expect(desktopConnections).toHaveLength(connections);
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("enforces provider ownership and explicit targets when a session has multiple tabs", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { broker, tabId } = yield* ready;
      const foreign = yield* broker
        .invoke<void>({
          scope: asSession("agent-b"),
          tabId,
          operation: "navigate",
          input: { url: "http://localhost:5173/foreign" },
        })
        .pipe(Effect.flip);
      expect(foreign).toMatchObject({
        _tag: "PreviewAutomationControlInterruptedError",
        reason: "agentMismatch",
      });
      expect(contexts[0]!.page.goto).not.toHaveBeenCalledWith(
        "http://localhost:5173/foreign",
        expect.anything(),
      );
      yield* broker.invoke<PreviewAutomationSnapshot>({
        scope: asSession("agent-b"),
        tabId,
        operation: "snapshot",
        input: {},
      });
      const foreignEvaluate = yield* broker
        .invoke<void>({
          scope: asSession("agent-b"),
          tabId,
          operation: "evaluate",
          input: { expression: "read()" },
        })
        .pipe(Effect.flip);
      expect(foreignEvaluate).toMatchObject({
        _tag: "PreviewAutomationControlInterruptedError",
        reason: "agentMismatch",
      });
      yield* broker.invoke({
        scope,
        operation: "open",
        input: { reuseExistingTab: false, show: false },
      });
      const ambiguous = yield* broker
        .invoke<void>({ scope, operation: "evaluate", input: { expression: "ambiguous()" } })
        .pipe(Effect.flip);
      expect(ambiguous).toMatchObject({
        _tag: "PreviewAutomationControlInterruptedError",
        reason: "tabRequired",
      });
      const ambiguousStop = yield* broker
        .invoke<void>({ scope, operation: "recordingStop", input: {} })
        .pipe(Effect.flip);
      expect(ambiguousStop).toMatchObject({
        _tag: "PreviewAutomationControlInterruptedError",
        reason: "tabRequired",
      });
      const explicitStop = yield* broker
        .invoke<void>({ scope, tabId, operation: "recordingStop", input: {} })
        .pipe(Effect.flip);
      expect(explicitStop).toMatchObject({
        _tag: "PreviewAutomationExecutionError",
        cause: { _tag: "PreviewAutomationRecordingNotActiveError" },
      });
      const result = yield* broker.invoke({
        scope,
        tabId,
        operation: "evaluate",
        input: { expression: "owned()" },
      });
      expect(result).toBe("evaluated");
      expect(contexts).toHaveLength(2);

      const manager = yield* Manager.PreviewManager;
      const unclaimed = yield* manager.open({
        threadId: scope.thread.threadId,
        runtime: "server",
      });
      const closeUnclaimed = yield* broker
        .invoke<void>({
          scope,
          tabId: PreviewTabId.make(unclaimed.tabId),
          operation: "close",
          input: {},
        })
        .pipe(Effect.flip);
      expect(closeUnclaimed).toMatchObject({
        _tag: "PreviewAutomationControlInterruptedError",
        reason: "unclaimedTab",
      });
      expect(closeUnclaimed.message).toBe(
        "This tab has no agent owner. Ask the user to close it in the browser panel.",
      );
      expect((yield* manager.list({ threadId: scope.thread.threadId })).sessions).toContainEqual(
        expect.objectContaining({ tabId: unclaimed.tabId }),
      );
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("refuses a press aimed at a picture of another page size until a new one arrives", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { browser, tabId } = yield* ready;
      const viewer = yield* browser.attachViewer(viewerInput(tabId, true));
      const session = requirePresent(contexts[0]?.sessions.at(-1));
      yield* viewer.input({ type: "takeControl" });
      const receiveFrame = Stream.fromQueue(viewer.output).pipe(
        Stream.filter((item) => item._tag === "frame"),
        Stream.runHead,
        Effect.map((frame) => Option.getOrThrow(frame).onReceived?.()),
      );
      const resize = (width: number, height: number) =>
        viewer.input({ type: "viewport", setting: { _tag: "freeform", width, height } });
      const mouse = (action: "down" | "up" | "move") =>
        viewer.input({ type: "mouse", action, button: "left", x: 5, y: 5, buttons: 1 });
      const sentMouse = () =>
        session.send.mock.calls.flatMap(([method, input]) =>
          method === "Input.dispatchMouseEvent" &&
          typeof input === "object" &&
          input !== null &&
          "type" in input
            ? [input.type]
            : [],
        );
      yield* receiveFrame;
      yield* resize(768, 1024);
      session.emit("Page.screencastFrame", {
        data: makeJpeg(512, 683),
        sessionId: 1,
        metadata: { deviceWidth: 768, deviceHeight: 1024 },
      });
      yield* receiveFrame;
      yield* mouse("down");
      expect(sentMouse()).toEqual(["mousePressed"]);

      // The same shape, and Chromium draws nothing: only the refused press asks for a picture.
      yield* resize(540, 720);
      yield* mouse("up");
      yield* mouse("down");
      yield* mouse("move");
      yield* mouse("up");
      expect(sentMouse()).toEqual(["mousePressed", "mouseReleased", "mouseMoved"]);

      yield* receiveFrame;
      yield* mouse("down");
      expect(sentMouse().at(-1)).toBe("mousePressed");
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("keeps a tab's zoom when its viewer resizes", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const browser = yield* ServerBrowser.ServerBrowser;
      const manager = yield* Manager.PreviewManager;
      const { tabId } = yield* manager.open({
        threadId: scope.thread.threadId,
        runtime: "server",
        zoomFactor: 1.5,
      });
      const viewer = yield* browser.attachViewer(viewerInput(tabId, true));
      yield* viewer.input({ type: "takeControl" });
      const cdp = requirePresent(requirePresent(contexts[0]).sessions[0]);
      cdp.send.mockClear();
      // Resizing the page resets Chromium's device metrics, so zoom must be applied again.
      yield* viewer.input({ type: "resize", width: 390, height: 844 });
      expect(cdp.send).toHaveBeenCalledWith(
        "Emulation.setDeviceMetricsOverride",
        expect.objectContaining({ deviceScaleFactor: 3 }),
      );
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect(
  "streams to a read-only viewer without allowing takeover, input, or viewport changes",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { browser, tabId } = yield* ready;
        const viewer = yield* browser.attachViewer(viewerInput(tabId, false));
        const page = contexts[0]!.page;
        page.setViewportSize.mockClear();
        const session = contexts[0]!.sessions.at(-1)!;
        session.send.mockClear();
        for (const message of [
          { type: "takeControl" },
          { type: "key", action: "down", key: "a", text: "a" },
          { type: "resize", width: 390, height: 844 },
          { type: "viewport", setting: { _tag: "freeform", width: 390, height: 844 } },
        ])
          yield* viewer.input(message);
        expect(page.setViewportSize).not.toHaveBeenCalled();
        expect(session.send.mock.calls.some(([method]) => method.startsWith("Input."))).toBe(false);
        const outputs = yield* Stream.fromQueue(viewer.output).pipe(
          Stream.takeUntil((output) => output._tag === "frame"),
          Stream.runCollect,
        );
        expect(outputs).toContainEqual(
          expect.objectContaining({ _tag: "frame", data: Buffer.from("frame") }),
        );
        expect(outputs).toContainEqual(expect.objectContaining({ _tag: "viewport" }));
        expect(outputs).toContainEqual(
          expect.objectContaining({ _tag: "control", canOperate: false, controller: "agent" }),
        );
        const operator = yield* browser.attachViewer(viewerInput(tabId, true));
        yield* operator.input({ type: "takeControl" });
        yield* operator.input({ type: "text", text: "typed" });
        yield* operator.input({ type: "resize", width: 390, height: 844 });
        expect(contexts[0]!.sessions.at(-1)!.send).toHaveBeenCalledWith("Input.insertText", {
          text: "typed",
        });
        expect(page.setViewportSize).toHaveBeenCalledWith({ width: 390, height: 844 });
        yield* operator.input({ type: "releaseControl" });
      }),
    ).pipe(Effect.provide(layer)),
);

it.effect(
  "[control:sync-fix-30055] takeover waits for the running agent and revokes snapshot refs before returning control",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { browser, broker, tabId } = yield* ready;
        const snapshot = yield* broker.invoke<PreviewAutomationSnapshot>({
          scope,
          tabId,
          operation: "snapshot",
          input: {},
        });
        const ref = /\[ref=([^\]]+)\]/.exec(String(snapshot.accessibilityTree))![1]!;
        const viewer = yield* browser.attachViewer(viewerInput(tabId, true));
        const started = Promise.withResolvers<void>();
        const finish = Promise.withResolvers<Record<string, unknown>>();
        const session = contexts[0]!.sessions[0]!;
        session.send.mockImplementationOnce(async () => {
          started.resolve();
          return finish.promise;
        });
        const running = yield* broker
          .invoke({ scope, tabId, operation: "evaluate", input: { expression: "pending()" } })
          .pipe(Effect.forkScoped);
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => finish.resolve({ result: { value: "finished" } })),
        );
        yield* Effect.promise(() => started.promise);
        const takeover = yield* viewer.input({ type: "takeControl" }).pipe(Effect.forkScoped);
        let control = yield* Queue.take(viewer.output);
        while (control._tag !== "control" || control.controller !== "you") {
          control = yield* Queue.take(viewer.output);
        }
        const rejected = yield* broker
          .invoke<void>({ scope, tabId, operation: "evaluate", input: { expression: "racing()" } })
          .pipe(Effect.flip);
        expect(rejected).toMatchObject({
          _tag: "PreviewAutomationControlInterruptedError",
          reason: "humanControl",
        });
        finish.resolve({ result: { value: "finished" } });
        expect(yield* Fiber.join(running)).toBe("finished");
        yield* Fiber.join(takeover);
        const status = yield* broker.invoke<PreviewAutomationStatus>({
          scope,
          tabId,
          operation: "status",
          input: {},
        });
        expect(status.control).toMatchObject({ owner: "human", ownedByCaller: true });
        const observed = yield* broker.invoke<PreviewAutomationSnapshot>({
          scope,
          tabId,
          operation: "snapshot",
          input: {},
        });
        const observedRef = requirePresent(
          /\[ref=([^\]]+)\]/.exec(String(observed.accessibilityTree))?.[1],
        );
        yield* viewer.input({ type: "releaseControl" });
        for (const staleRef of [ref, observedRef]) {
          const stale = yield* broker
            .invoke<void>({
              scope,
              tabId,
              operation: "click",
              input: { locator: `aria-ref=${staleRef}` },
            })
            .pipe(Effect.flip);
          expect(stale._tag).toBe("PreviewAutomationInvalidSelectorError");
        }
        expect(contexts[0]!.page.locator).not.toHaveBeenCalled();
        expect(
          yield* broker.invoke({
            scope,
            tabId,
            operation: "evaluate",
            input: { expression: "resumed()" },
          }),
        ).toBe("evaluated");
      }),
    ).pipe(Effect.provide(layer)),
);

it.effect.each([
  { leave: "release", stalled: false },
  { leave: "disconnect", stalled: false },
  { leave: "release", stalled: true },
] as const)(
  "an agent's tab drops the viewer's size on $leave, with the resize stalled: $stalled",
  ({ leave, stalled }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const { browser, broker, tabId } = yield* ready;
        const page = contexts[0]!.page;
        const before = page.viewportSize();
        const viewerScope = yield* Scope.fork(yield* Effect.scope);
        const viewer = yield* browser
          .attachViewer(viewerInput(tabId, true))
          .pipe(Scope.provide(viewerScope));
        yield* viewer.input({ type: "takeControl" });
        yield* viewer.input({ type: "resize", width: 390, height: 844 });
        expect(page.viewportSize()).toEqual({ width: 390, height: 844 });

        if (stalled) {
          // Chromium answers a resize only once an open dialog or a busy script is done.
          vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
          const resizing = Promise.withResolvers<void>();
          const answer = Promise.withResolvers<void>();
          yield* Effect.addFinalizer(() =>
            Effect.sync(() => {
              vi.useRealTimers();
              answer.resolve();
            }),
          );
          const resize = page.setViewportSize.getMockImplementation()!;
          page.setViewportSize.mockImplementationOnce(async (size) => {
            await resize(size);
            resizing.resolve();
            await answer.promise;
          });
          const releasing = yield* viewer
            .input({ type: "releaseControl" })
            .pipe(Effect.forkScoped({ startImmediately: true }));
          yield* Effect.promise(() => resizing.promise);
          yield* Effect.promise(() => vi.advanceTimersByTimeAsync(250));
          yield* Fiber.join(releasing);
        } else if (leave === "release") yield* viewer.input({ type: "releaseControl" });
        else yield* Scope.close(viewerScope, Exit.void);

        expect(page.viewportSize()).toEqual(before);
        yield* broker.invoke({ scope, tabId, operation: "evaluate", input: { expression: "1" } });
      }),
    ).pipe(Effect.provide(layer)),
);

it.effect("the next viewer answers a dialog whose click outlived the viewer that made it", () => {
  const answered = Promise.withResolvers<void>();
  return Effect.scoped(
    Effect.gen(function* () {
      const browser = yield* ServerBrowser.ServerBrowser;
      const manager = yield* Manager.PreviewManager;
      const { tabId } = yield* manager.open({ threadId: scope.thread.threadId, runtime: "server" });
      const firstScope = yield* Scope.fork(yield* Effect.scope);
      const first = yield* browser
        .attachViewer(viewerInput(tabId, true))
        .pipe(Scope.provide(firstScope));
      const watcher = yield* browser.attachViewer(viewerInput(tabId, false));

      // Chromium answers the release of a click that opens `alert()` only once the alert closes.
      const { page, sessions } = contexts[0]!;
      const send = sessions[1]!.send.getMockImplementation()!;
      const held = Promise.withResolvers<void>();
      sessions[1]!.send.mockImplementation(async (method, input) => {
        if ((input as { type?: string } | undefined)?.type === "mouseReleased") {
          held.resolve();
          await answered.promise;
        }
        return send(method, input);
      });
      const mouse = { type: "mouse", x: 40, y: 50, button: "left" };
      yield* first.input({ ...mouse, action: "down", buttons: 1 });
      yield* first.input({ ...mouse, action: "up", buttons: 0 }).pipe(Effect.forkScoped);
      yield* Effect.promise(() => held.promise);
      const accept = vi.fn(async () => answered.resolve());
      page.emit("dialog", {
        type: () => "alert",
        message: () => "Saved",
        defaultValue: () => "",
        accept,
      });
      yield* Queue.clear(watcher.output);

      const leaving = yield* Scope.close(firstScope, Exit.void).pipe(
        Effect.forkScoped({ startImmediately: true }),
      );
      const heard = yield* Queue.clear(watcher.output);
      expect(heard, "the watcher hears that control is free").toContainEqual(
        expect.objectContaining({ _tag: "control", controller: "unclaimed" }),
      );

      const next = yield* browser.attachViewer(viewerInput(tabId, true));
      const control = (yield* Queue.clear(next.output)).findLast((item) => item._tag === "control");
      expect(control).toMatchObject({ controller: "you", dialog: { message: "Saved" } });
      yield* next.input({ type: "dialog", accept: true });
      expect(accept).toHaveBeenCalledOnce();
      yield* Fiber.join(leaving);
      yield* next.input({ ...mouse, action: "down", x: 7, y: 8, buttons: 1 });
      expect(sessions.at(-1)!.send).toHaveBeenCalledWith(
        "Input.dispatchMouseEvent",
        expect.objectContaining({ type: "mousePressed", x: 7, y: 8 }),
      );
      // A run that fails before the answer still has to let its viewers leave.
    }).pipe(Effect.ensuring(Effect.sync(() => answered.resolve()))),
  ).pipe(Effect.provide(layer));
});

it.effect("reports a pending dialog without evaluating the page and resolves it explicitly", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { broker, tabId } = yield* ready;
      const page = contexts[0]!.page;
      yield* broker.invoke({
        scope,
        tabId,
        operation: "navigate",
        input: { url: "http://localhost:5173" },
      });
      const started = Promise.withResolvers<void>();
      const resolvedEvaluation = Promise.withResolvers<Record<string, unknown>>();
      const session = contexts[0]!.sessions[0]!;
      const send = session.send.getMockImplementation()!;
      session.send.mockImplementation(async (method, input) => {
        if (method !== "Runtime.evaluate") return send(method, input);
        started.resolve();
        return resolvedEvaluation.promise;
      });
      const blockedAction = yield* broker
        .invoke<void>({
          scope,
          tabId,
          operation: "evaluate",
          input: { expression: 'confirm("Delete row?")' },
        })
        .pipe(Effect.flip, Effect.forkScoped);
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => resolvedEvaluation.resolve({ result: { value: true } })),
      );
      yield* Effect.promise(() => started.promise);
      // The 4,000-character cap falls between the halves of the emoji, and of the flag.
      const message = `Delete row?${" ".repeat(3_988)}😀`;
      const defaultValue = `Delete row?${" ".repeat(3_987)}🇺🇸`;
      const dialog = {
        type: () => "confirm",
        message: () => message,
        defaultValue: () => defaultValue,
        accept: vi.fn(async () => {
          resolvedEvaluation.resolve({ result: { value: true } });
        }),
        dismiss: vi.fn(async () => {}),
      };
      page.emit("dialog", dialog);
      expect(yield* Fiber.join(blockedAction)).toMatchObject({
        _tag: "PreviewAutomationControlInterruptedError",
        reason: "dialogPending",
      });
      page.title.mockClear();
      const status = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        tabId,
        operation: "status",
        input: {},
      });
      expect(status.dialog).toMatchObject({
        type: "confirm",
        message: message.slice(0, 3_999),
        defaultValue: defaultValue.slice(0, 3_998),
      });
      expect(page.title).not.toHaveBeenCalled();
      expect(dialog.dismiss).not.toHaveBeenCalled();
      const reuse = yield* broker
        .invoke<void>({
          scope,
          tabId,
          operation: "open",
          input: { url: "http://localhost:5173/other" },
        })
        .pipe(Effect.flip);
      expect(reuse).toMatchObject({
        _tag: "PreviewAutomationControlInterruptedError",
        reason: "dialogPending",
      });
      expect(page.goto).toHaveBeenCalledTimes(1);
      yield* broker.invoke({ scope, tabId, operation: "dialog", input: { accept: true } });
      expect(dialog.accept).toHaveBeenCalledTimes(1);
      const resolved = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        tabId,
        operation: "status",
        input: {},
      });
      expect(resolved.dialog).toBeNull();
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect(
  "keeps a pending JS prompt's dialogId across reconnects, and an answer naming it never reaches the next prompt",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { browser, broker, tabId } = yield* ready;
        const page = contexts[0]!.page;
        const openPrompt = () => ({
          type: () => "prompt",
          message: () => "Enter token",
          defaultValue: () => "initial",
          accept: vi.fn(async () => {}),
          dismiss: vi.fn(async () => {}),
        });
        const firstDialog = openPrompt();
        page.emit("dialog", firstDialog);

        const readControlDialogId = Effect.fnUntraced(function* () {
          const viewerScope = yield* Scope.fork(yield* Effect.scope);
          const viewer = yield* browser
            .attachViewer(viewerInput(tabId, false))
            .pipe(Scope.provide(viewerScope));
          const control = yield* Stream.fromQueue(viewer.output).pipe(
            Stream.filter((item) => item._tag === "control"),
            Stream.runHead,
          );
          yield* Scope.close(viewerScope, Exit.void);
          expect(Option.isSome(control)).toBe(true);
          return Option.isSome(control) ? control.value.dialog?.dialogId : undefined;
        });

        const firstId = yield* readControlDialogId();
        const reconnectedId = yield* readControlDialogId();
        expect(firstId).toBeTypeOf("string");
        expect(reconnectedId).toBe(firstId);

        yield* broker.invoke({ scope, tabId, operation: "dialog", input: { accept: false } });
        const secondDialog = openPrompt();
        page.emit("dialog", secondDialog);

        const secondId = yield* readControlDialogId();
        expect(secondId).toBeTypeOf("string");
        expect(secondId).not.toBe(firstId);

        yield* Effect.exit(
          broker.invoke({
            scope,
            tabId,
            operation: "dialog",
            input: { accept: true, dialogId: firstId },
          }),
        );
        const viewer = yield* browser.attachViewer(viewerInput(tabId, true));
        yield* viewer.input({ type: "takeControl" });
        yield* viewer.input({ type: "dialog", accept: true, dialogId: firstId });
        expect(secondDialog.accept).not.toHaveBeenCalled();
        yield* viewer.input({ type: "dialog", accept: true, dialogId: secondId });
        expect(secondDialog.accept).toHaveBeenCalledTimes(1);
      }),
    ).pipe(Effect.provide(layer)),
);

const basicChallenge = {
  requestId: "auth-1",
  frameId: "main",
  resourceType: "Document",
  request: { url: "http://localhost:18914/", method: "GET", headers: {} },
  authChallenge: {
    source: "Server",
    origin: "http://localhost:18914",
    scheme: "basic",
    realm: "test",
  },
};

it.effect("an HTTP Basic challenge asks for credentials and sends them to Chromium", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { broker, browser, tabId } = yield* ready;
      const page = contexts[0]!.page;
      const session = contexts[0]!.sessions[0]!;
      // Without handleAuthRequests, Chromium renders the 401 body and never asks.
      expect(session.send).toHaveBeenCalledWith(
        "Fetch.enable",
        expect.objectContaining({ handleAuthRequests: true }),
      );
      const signedIn = Promise.withResolvers<void>();
      yield* Effect.addFinalizer(() => Effect.sync(() => signedIn.resolve()));
      // Chromium holds the navigation until the challenge is answered.
      page.goto.mockImplementationOnce(async () => {
        session.emit("Fetch.authRequired", basicChallenge);
        await signedIn.promise;
      });
      yield* broker.invoke({
        scope,
        tabId,
        operation: "navigate",
        input: { url: "http://localhost:18914/" },
      });
      const pending = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        tabId,
        operation: "status",
        input: {},
      });
      expect(pending.dialog).toMatchObject({
        type: "auth",
        message: "http://localhost:18914 asks you to sign in. It says: test",
      });
      const viewer = yield* browser.attachViewer(viewerInput(tabId, true));
      yield* viewer.input({ type: "takeControl" });
      expect(pending.dialog?.authChallengeId).toBeTypeOf("string");
      yield* viewer.input({ type: "dialog", accept: false, authChallengeId: "stale" });
      expect(session.send).not.toHaveBeenCalledWith("Fetch.continueWithAuth", expect.anything());
      yield* viewer.input({
        type: "dialog",
        accept: true,
        authChallengeId: pending.dialog?.authChallengeId,
        username: "tester",
        password: "hunter2",
      });
      expect(session.send).toHaveBeenCalledWith("Fetch.continueWithAuth", {
        requestId: "auth-1",
        authChallengeResponse: {
          response: "ProvideCredentials",
          username: "tester",
          password: "hunter2",
        },
      });
      expect(yield* Queue.clear(viewer.output)).toContainEqual(
        expect.objectContaining({ _tag: "control", dialog: null }),
      );
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("closing a desktop tab during setup unloads its page before disconnecting", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { broker } = yield* ready;
      const manager = yield* Manager.PreviewManager;
      desktopRendersNext = true;
      const gate = (desktopConnectionGate = Promise.withResolvers<void>());
      const started = (desktopConnectionStarted = Promise.withResolvers<void>());
      yield* Effect.addFinalizer(() => Effect.sync(() => gate.resolve()));
      const opening = yield* broker
        .invoke<PreviewAutomationStatus>({
          scope,
          operation: "open",
          input: { reuseExistingTab: false, open: false },
        })
        .pipe(Effect.result, Effect.forkScoped);
      yield* Effect.promise(() => started.promise);
      const { context, browser } = desktopConnections[0]!;
      const page = context.page;
      page.beforeUnload = "listen";
      page.unloadGate = Promise.withResolvers<void>();
      const { sessions } = yield* manager.list({ threadId: testThread.threadId });
      const session = requirePresent(sessions.find((candidate) => !candidate.headless));
      const closing = yield* manager
        .close({ threadId: testThread.threadId, tabId: session.tabId })
        .pipe(Effect.forkScoped({ startImmediately: true }));
      expect(page.isClosed()).toBe(false);
      gate.resolve();
      yield* Effect.promise(() =>
        Promise.race([page.pagehideWatched.promise, desktopReleased.promise]),
      );
      expect((yield* manager.list({ threadId: testThread.threadId })).sessions).toEqual(
        expect.arrayContaining([expect.objectContaining({ tabId: session.tabId })]),
      );
      page.unloadGate.resolve();
      yield* Fiber.join(closing);
      expect(yield* Fiber.join(opening)).toMatchObject({ _tag: "Failure" });
      yield* Effect.promise(() => desktopReleased.promise);
      expect(page.unloadEvents).toEqual(["beforeunload", "pagehide", "visibilitychange"]);
      expect(page.isClosed()).toBe(true);
      expect(browser.close).toHaveBeenCalled();
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect.each(["agent", "client", "all", "concurrent"] as const)(
  "[control:int-desktop-tab-unload] closing a desktop tab waits for unload before removal (%s)",
  (source) =>
    Effect.scoped(
      Effect.gen(function* () {
        const { broker } = yield* ready;
        const manager = yield* Manager.PreviewManager;
        desktopRendersNext = true;
        const opened = yield* broker.invoke<PreviewAutomationStatus>({
          scope,
          operation: "open",
          input: { reuseExistingTab: false, open: false },
        });
        const tabId = PreviewTabId.make(opened.tabId!);
        const { context, browser } = requirePresent(desktopConnections[0]);
        const page = context.page;
        const events = yield* manager.subscribeEvents;
        const sessionClosed = Promise.withResolvers<void>();
        yield* Effect.gen(function* () {
          while ((yield* PubSub.take(events)).type !== "closed");
          page.removed = true;
          sessionClosed.resolve();
        }).pipe(Effect.forkScoped);
        page.beforeUnload = "listen";
        page.unloadGate = Promise.withResolvers<void>();
        const close = () => manager.close({ threadId: testThread.threadId, tabId });
        const closing = yield* (
          source === "agent"
            ? broker.invoke({ scope, tabId, operation: "close", input: {} })
            : source === "all"
              ? manager.close({ threadId: testThread.threadId })
              : source === "concurrent"
                ? Effect.all([close(), close()], { concurrency: "unbounded", discard: true })
                : close()
        ).pipe(Effect.forkScoped);
        yield* Effect.promise(() =>
          Promise.race([page.pagehideWatched.promise, sessionClosed.promise]),
        );
        expect(browser.close).not.toHaveBeenCalled();
        const openedDuringClose =
          source === "all"
            ? yield* manager.open({ threadId: testThread.threadId, runtime: "server" })
            : undefined;
        page.unloadGate.resolve();
        yield* Fiber.join(closing);
        yield* Effect.promise(() => desktopReleased.promise);
        expect(page.unloadEvents).toEqual(["beforeunload", "pagehide", "visibilitychange"]);
        expect(browser.close).toHaveBeenCalledTimes(1);
        if (openedDuringClose) {
          const remaining = yield* manager.list({ threadId: testThread.threadId });
          expect(remaining.sessions.map((session) => session.tabId)).toContain(
            openedDuringClose.tabId,
          );
        }
      }),
    ).pipe(Effect.provide(layer)),
);

it.effect("closing a tab with an unsaved-changes guard still closes it", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const browser = yield* ServerBrowser.ServerBrowser;
      const broker = yield* Broker.PreviewAutomationBroker;
      yield* Effect.yieldNow;
      const reportProfiles = yield* browser.profileReporter;
      yield* reportProfiles({
        profiles: [{ id: "profile-work", name: "Work", kind: "persistent" }],
        defaultProfileId: "profile-work",
      });
      const opened = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        operation: "open",
        input: { reuseExistingTab: false, show: false, profileId: "profile-work" },
      });
      const tabId = PreviewTabId.make(opened.tabId!);
      expect(contextRequests).toEqual([{ profileId: "profile-work", isolated: false }]);
      const page = contexts[0]!.page;
      page.beforeUnload = "guard";
      yield* broker.invoke({ scope, tabId, operation: "close", input: {} });
      expect(page.beforeUnloadDialog).not.toBeNull();
      expect(page.beforeUnloadDialog!.accept).toHaveBeenCalledTimes(1);
      expect(page.isClosed()).toBe(true);
      expect(page.unloadEvents).toEqual(["beforeunload", "pagehide", "visibilitychange"]);
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("a tab whose renderer crashes stays open instead of vanishing", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { browser, broker, tabId } = yield* ready;
      const url = `https://example.com/app?${"a".repeat(3000)}`;
      requirePresent(contexts[0]).page.commit(url);
      yield* Effect.promise(() => requirePresent(contexts[0]).page.emitAsync("crash"));
      const status = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        tabId,
        operation: "status",
        input: {},
      });
      expect(status.tabId).toBe(tabId);
      expect(status.loadError).toEqual({
        url: url.slice(0, 2048),
        code: -2,
        description: "Page crashed",
      });
      // The crashed page cannot load anything again, so Reload goes to the page that replaced it.
      const viewer = yield* browser.attachViewer(viewerInput(tabId, true));
      yield* viewer.input({ type: "takeControl" });
      yield* viewer.input({ type: "reload" });
      expect(requirePresent(contexts[1]).page.goto).toHaveBeenCalledWith(url, expect.anything());
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("a request whose frame is not available yet is not a main navigation", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { broker, tabId } = yield* ready;
      const page = contexts[0]!.page;
      const frameless = {
        url: () => "https://example.com/early",
        method: () => "GET",
        isNavigationRequest: () => true,
        frame: () => {
          throw new Error("Frame for this navigation request is not available");
        },
        failure: () => ({ errorText: "net::ERR_CONNECTION_REFUSED" }),
      };
      expect(() => page.emit("request", frameless)).not.toThrow();
      const statusAfterRequest = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        tabId,
        operation: "status",
        input: {},
      });
      expect(statusAfterRequest.loading).toBe(false);
      expect(() => page.emit("requestfailed", frameless)).not.toThrow();
      const status = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        tabId,
        operation: "status",
        input: {},
      });
      expect(status.loading).toBe(false);
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("a navigation that fails while a load reads its title keeps its failure", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { tabId } = yield* ready;
      const manager = yield* Manager.PreviewManager;
      const events = yield* manager.subscribeEvents;
      const page = contexts[0]!.page;
      const heldTitle = Promise.withResolvers<string>();
      page.title.mockImplementationOnce(() => heldTitle.promise);
      yield* Effect.promise(() => page.goto("https://example.com/first"));
      const failing = {
        url: () => "https://example.com/missing",
        method: () => "GET",
        isNavigationRequest: () => true,
        frame: () => page,
        failure: () => ({ errorText: "net::ERR_NAME_NOT_RESOLVED" }),
      };
      page.emit("request", failing);
      page.emit("requestfailed", failing);
      heldTitle.resolve("Held");
      page.emit("load");

      const statuses: Array<string> = [];
      while (!statuses.at(-1)?.startsWith("Success")) {
        const event = yield* PubSub.take(events);
        if (event.type === "failed" && event.tabId === tabId) {
          statuses.push(`LoadFailed ${event.url}`);
        } else if (event.type === "navigated" && event.tabId === tabId) {
          const status = event.snapshot.navStatus;
          if (status._tag === "Success") statuses.push(`Success ${status.title}`);
          else if (status._tag === "Loading") statuses.push(`Loading ${status.url}`);
        }
      }
      expect(statuses).toEqual([
        "Loading https://example.com/missing",
        "LoadFailed https://example.com/missing",
        "Success test page",
      ]);
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect.each([
  {
    name: "hover burst before a click",
    inputs: [
      ...Array.from({ length: 120 }, (_, x) => ({
        type: "mouse",
        action: "move",
        x,
        buttons: 0,
        button: "none",
      })),
      { type: "mouse", action: "down", x: 119, buttons: 1, button: "left" },
      { type: "mouse", action: "up", x: 119, buttons: 0, button: "left" },
    ],
    expected: [
      { type: "mouseMoved", x: -1 },
      { type: "mouseMoved", x: 119 },
      { type: "mousePressed", x: 119 },
      { type: "mouseReleased", x: 119 },
    ],
  },
  {
    name: "wheel burst before a click",
    inputs: [
      ...Array.from({ length: 120 }, () => ({
        type: "wheel",
        x: 100,
        y: 200,
        deltaX: 0,
        deltaY: 12,
      })),
      { type: "mouse", action: "down", x: 100, buttons: 1, button: "left" },
      { type: "mouse", action: "up", x: 100, buttons: 0, button: "left" },
    ],
    expected: [
      { type: "mouseMoved", x: -1 },
      { type: "mouseWheel", x: 100, y: 200, deltaX: 0, deltaY: 1440 },
      { type: "mousePressed", x: 100 },
      { type: "mouseReleased", x: 100 },
    ],
  },
  {
    name: "modifier changes and drag points",
    inputs: [
      { type: "mouse", action: "move", x: 1, buttons: 0, button: "none" },
      { type: "mouse", action: "move", x: 2, buttons: 0, button: "none", modifiers: 2 },
      { type: "mouse", action: "move", x: 3, buttons: 0, button: "none", modifiers: 2 },
      { type: "mouse", action: "down", x: 3, buttons: 1, button: "left" },
      { type: "mouse", action: "move", x: 4, buttons: 1, button: "left" },
      { type: "mouse", action: "move", x: 5, buttons: 1, button: "left" },
      { type: "mouse", action: "up", x: 5, buttons: 0, button: "left" },
    ],
    expected: [
      { type: "mouseMoved", x: -1 },
      { type: "mouseMoved", x: 1, modifiers: 0 },
      { type: "mouseMoved", x: 3, modifiers: 2 },
      { type: "mousePressed", x: 3 },
      { type: "mouseMoved", x: 4 },
      { type: "mouseMoved", x: 5 },
      { type: "mouseReleased", x: 5 },
    ],
  },
  {
    name: "wheel and keyboard boundaries",
    inputs: [
      { type: "mouse", action: "move", x: 1, buttons: 0, button: "none" },
      { type: "wheel", x: 1, deltaY: 20 },
      { type: "wheel", x: 1, deltaY: 30 },
      { type: "mouse", action: "move", x: 2, buttons: 0, button: "none" },
      { type: "key", action: "down", key: "a", code: "KeyA", text: "a" },
      { type: "mouse", action: "move", x: 3, buttons: 0, button: "none" },
    ],
    expected: [
      { type: "mouseMoved", x: -1 },
      { type: "mouseMoved", x: 1 },
      { type: "mouseWheel", deltaY: 50 },
      { type: "mouseMoved", x: 2 },
      { type: "keyDown", key: "a" },
      { type: "mouseMoved", x: 3 },
    ],
  },
  {
    name: "wheel position, modifier and direction boundaries",
    inputs: [
      { type: "wheel", x: 1, deltaX: 5, deltaY: 10 },
      { type: "wheel", x: 1, deltaX: 5, deltaY: 10 },
      { type: "wheel", x: 2, deltaY: 10 },
      { type: "wheel", x: 2, deltaY: 10, modifiers: 2 },
      { type: "wheel", x: 2, deltaY: -10, modifiers: 2 },
      { type: "wheel", x: 2, deltaY: -10, modifiers: 2 },
    ],
    expected: [
      { type: "mouseMoved", x: -1 },
      { type: "mouseWheel", x: 1, deltaX: 10, deltaY: 20, modifiers: 0 },
      { type: "mouseWheel", x: 2, deltaX: 0, deltaY: 10, modifiers: 0 },
      { type: "mouseWheel", x: 2, deltaY: 10, modifiers: 2 },
      { type: "mouseWheel", x: 2, deltaY: -20, modifiers: 2 },
    ],
  },
  {
    name: "text, navigation and resize boundaries",
    inputs: [
      { type: "mouse", action: "move", x: 1, buttons: 0, button: "none" },
      { type: "text", text: "typed" },
      { type: "mouse", action: "move", x: 2, buttons: 0, button: "none" },
      { type: "navigate", url: "http://localhost:5173/next" },
      { type: "mouse", action: "move", x: 3, buttons: 0, button: "none" },
      { type: "resize", width: 640, height: 480 },
      { type: "mouse", action: "move", x: 4, buttons: 0, button: "none" },
    ],
    expected: [
      { type: "mouseMoved", x: -1 },
      { type: "mouseMoved", x: 1 },
      { text: "typed" },
      { type: "mouseMoved", x: 2 },
      { type: "mouseMoved", x: 3 },
      { type: "mouseMoved", x: 4 },
    ],
  },
  {
    name: "ambiguous button fields",
    inputs: [
      { type: "mouse", action: "move", x: 1, button: "none" },
      { type: "mouse", action: "move", x: 2, button: "none" },
      { type: "mouse", action: "move", x: 3, buttons: 0 },
      { type: "mouse", action: "move", x: 4, buttons: 0 },
    ],
    expected: [-1, 1, 2, 3, 4].map((x) => ({ type: "mouseMoved", x })),
  },
])("orders streamed input correctly for $name", (testCase) =>
  Effect.scoped(
    Effect.gen(function* () {
      const { browser, tabId } = yield* ready;
      const viewer = yield* browser.attachViewer(viewerInput(tabId, true));
      yield* viewer.input({ type: "takeControl" });
      const session = contexts[0]!.sessions.at(-1)!;
      const send = session.send.getMockImplementation()!;
      const started = Promise.withResolvers<void>();
      const finish = Promise.withResolvers<void>();
      yield* Effect.addFinalizer(() => Effect.sync(() => finish.resolve()));
      session.send.mockClear();
      session.send.mockImplementationOnce(async (method, input) => {
        started.resolve();
        await finish.promise;
        return send(method, input);
      });
      const running = yield* viewer
        .input({ type: "mouse", action: "move", x: -1, button: "none", buttons: 0 })
        .pipe(Effect.forkScoped({ startImmediately: true }));
      yield* Effect.promise(() => started.promise);
      const waiting = yield* Effect.forEach(testCase.inputs, (input) =>
        viewer.input(input).pipe(Effect.forkScoped({ startImmediately: true })),
      );
      finish.resolve();
      yield* Effect.forEach([running, ...waiting], Fiber.join);
      const dispatched = session.send.mock.calls.flatMap(([method, input]) =>
        method.startsWith("Input.") ? [input] : [],
      );
      expect(dispatched).toHaveLength(testCase.expected.length);
      expect(dispatched).toMatchObject(testCase.expected);
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("only the controlling viewer's copy and cut keys reach its clipboard", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { browser, tabId } = yield* ready;
      const watcher = yield* browser.attachViewer(viewerInput(tabId, false));
      const viewer = yield* browser.attachViewer(viewerInput(tabId, true));
      yield* viewer.input({ type: "takeControl" });
      const clipboard = (queue: typeof viewer.output) =>
        Queue.clear(queue).pipe(
          Effect.map((items) => items.filter((item) => item._tag === "clipboard")),
        );
      pageCopy = "unprompted";
      yield* viewer.input({ type: "mouse", action: "move", x: 10, y: 10 });
      yield* viewer.input({ type: "wheel", x: 10, y: 10, deltaY: 40 });
      yield* viewer.input({ type: "key", action: "down", key: "v", code: "KeyV", modifiers: 4 });
      yield* viewer.input({ type: "unknown" });
      expect(yield* clipboard(viewer.output)).toEqual([]);
      keyCopy = "copied";
      yield* viewer.input({ type: "key", action: "down", key: "c", code: "KeyC", modifiers: 4 });
      const cdp = contexts[0]!.sessions.at(-1)!;
      expect(cdp.send).toHaveBeenCalledWith(
        "Input.dispatchKeyEvent",
        expect.objectContaining({ key: "c", commands: ["copy"] }),
      );
      expect(yield* clipboard(viewer.output)).toEqual([{ _tag: "clipboard", text: "copied" }]);
      keyCopy = "cut";
      yield* viewer.input({ type: "key", action: "down", key: "x", code: "KeyX", modifiers: 2 });
      expect(yield* clipboard(viewer.output)).toEqual([{ _tag: "clipboard", text: "cut" }]);
      pageCopy = "left over";
      keyCopy = "";
      yield* viewer.input({ type: "key", action: "down", key: "c", code: "KeyC", modifiers: 4 });
      expect(yield* clipboard(viewer.output)).toEqual([]);
      expect(yield* clipboard(watcher.output)).toEqual([]);
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("a page download is saved, offered to the controller, and listed for the agent", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { browser, broker, tabId } = yield* ready;
      const page = contexts[0]!.page;
      const viewer = yield* browser.attachViewer(viewerInput(tabId, true));
      yield* viewer.input({ type: "takeControl" });
      yield* Queue.clear(viewer.output);
      const fs = yield* FileSystem.FileSystem;
      const original = `${yield* fs.makeTempDirectoryScoped()}/chromium-download`;
      yield* fs.writeFileString(original, "a,b");
      const released = Promise.withResolvers<void>();
      page.emit("download", {
        failure: async () => null,
        delete: async () => {
          try {
            await NodeFSP.rm(original);
          } finally {
            released.resolve();
          }
        },
        saveAs: (path: string) => NodeFSP.copyFile(original, path),
        suggestedFilename: () => "report.csv",
        url: () => 'data:text/csv;charset="a,b",a b\'c',
      });
      let offered = yield* Queue.take(viewer.output);
      while (offered._tag !== "download") offered = yield* Queue.take(viewer.output);
      expect(offered).toMatchObject({ _tag: "download", fileName: "report.csv", sizeBytes: 3 });
      yield* Effect.promise(() => released.promise);
      expect(yield* fs.exists(original)).toBe(false);
      const file = yield* browser.openDownload({
        threadId: scope.thread.threadId,
        tabId,
        downloadId: offered.id,
      });
      expect(Option.isSome(file) && file.value.fileName).toBe("report.csv");
      expect(yield* fs.readFileString(Option.getOrThrow(file).path)).toBe("a,b");
      if ((yield* HostProcess.Platform) !== "win32") {
        expect((yield* fs.stat(Option.getOrThrow(file).path)).mode & 0o777).toBe(0o600);
      }
      const status = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        tabId,
        operation: "status",
        input: {},
      });
      expect(status.downloads).toEqual([
        expect.objectContaining({
          fileName: "report.csv",
          sizeBytes: 3,
          url: "data:text/csv,…",
        }),
      ]);
      expect(
        Option.isNone(
          yield* browser.openDownload({
            threadId: scope.thread.threadId,
            tabId,
            downloadId: "guess",
          }),
        ),
      ).toBe(true);
      if ((yield* HostProcess.Platform) !== "win32") {
        const folder = (yield* Path.Path).dirname(Option.getOrThrow(file).path);
        yield* fs.chmod(folder, 0o755);
        page.emit("download", {
          failure: async () => null,
          delete: async () => {},
          saveAs: (path: string) => NodeFSP.writeFile(path, "c"),
          suggestedFilename: () => "again.csv",
          url: () => "https://example.test/again.csv",
        });
        let again = yield* Queue.take(viewer.output);
        while (again._tag !== "download") again = yield* Queue.take(viewer.output);
        expect((yield* fs.stat(folder)).mode & 0o777).toBe(0o700);
      }
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("a saved download keeps its file extension so clients can open its path", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { browser, broker, tabId } = yield* ready;
      const page = contexts[0]!.page;
      const viewer = yield* browser.attachViewer(viewerInput(tabId, true));
      yield* viewer.input({ type: "takeControl" });
      yield* Queue.clear(viewer.output);
      page.emit("download", {
        failure: async () => null,
        delete: async () => {},
        saveAs: (path: string) => NodeFSP.writeFile(path, "%PDF-1.4"),
        suggestedFilename: () => "document.pdf",
        url: () => "https://example.test/document.pdf",
      });
      let offered = yield* Queue.take(viewer.output);
      while (offered._tag !== "download") offered = yield* Queue.take(viewer.output);
      const status = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        tabId,
        operation: "status",
        input: {},
      });
      const saved = status.downloads?.find((entry) => entry.fileName === "document.pdf");
      expect(saved?.path).toMatch(/\.pdf$/);
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("[control:sync-fix-53270-title] watches a clipped emoji title", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { tabId } = yield* ready;
      const { page, sessions } = contexts[0]!;
      const documentTitle = `a${"😀".repeat(300)}`;
      page.title.mockImplementation(async () => documentTitle);
      const send = sessions[0]!.send;
      const respond = send.getMockImplementation()!;
      const watched = Promise.withResolvers<string>();
      send.mockImplementation((method, input) => {
        const evaluate = input as { contextId?: number; expression?: string } | undefined;
        if (method === "Runtime.evaluate" && evaluate?.contextId === 11) {
          watched.resolve(evaluate.expression!);
        }
        return respond(method, input);
      });
      const manager = yield* Manager.PreviewManager;
      const events = yield* manager.subscribeEvents;
      yield* Effect.promise(() => page.goto("https://example.com/emoji"));
      let event = yield* PubSub.take(events);
      while (
        event.type !== "navigated" ||
        event.tabId !== tabId ||
        event.snapshot.navStatus._tag !== "Success"
      ) {
        event = yield* PubSub.take(events);
      }
      const { title } = event.snapshot.navStatus;
      expect(title).toBe(`a${"😀".repeat(255)}`);
      expect(title.isWellFormed()).toBe(true);

      const watch = yield* Effect.promise(() => watched.promise);
      const binding = "__cocodePreviewTitleChanged";
      expect(send).toHaveBeenCalledWith("Runtime.addBinding", {
        name: binding,
        executionContextName: "cocode-preview-title",
      });
      expect(send).toHaveBeenCalledWith("Runtime.evaluate", { contextId: 11, expression: watch });
      const cdp = requirePresent(sessions[0]);
      page.title.mockClear();
      const changedIn = (name: string, executionContextId: number) =>
        Effect.promise(() =>
          cdp.emitAsync("Runtime.bindingCalled", { name, executionContextId, payload: "" }),
        );
      yield* changedIn(binding, 10);
      yield* changedIn("unrelated", 11);
      expect(page.title).not.toHaveBeenCalled();
      yield* changedIn(binding, 11);
      expect(page.title).toHaveBeenCalledOnce();
      const changed = /const truncate = [\s\S]*?const changed = \(\) => .*;\n/.exec(watch)![0];
      const titleChanged = new Function("document", `${changed} return changed();`) as (document: {
        title: string;
      }) => boolean;
      expect(titleChanged({ title: documentTitle })).toBe(false);
      expect(titleChanged({ title: "Other" })).toBe(true);
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("a tab showing a data: page reports its URL without the content", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { broker, tabId } = yield* ready;
      const sibling = yield* broker.invoke<PreviewAutomationStatus>({
        scope: asSession("agent-b"),
        operation: "open",
        input: { reuseExistingTab: false, show: false },
      });
      yield* Effect.promise(() => contexts[1]!.page.goto("data:text/html,<p>SIBLING-SECRET</p>"));
      const manager = yield* Manager.PreviewManager;
      const events = yield* manager.subscribeEvents;
      yield* Effect.promise(() => contexts[0]!.page.goto("data:text/html,<p>SECRET-KEY</p>"));
      let event = yield* PubSub.take(events);
      while (
        event.type !== "navigated" ||
        event.tabId !== tabId ||
        event.snapshot.navStatus._tag !== "Success"
      ) {
        event = yield* PubSub.take(events);
      }
      const status = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        tabId,
        operation: "status",
        input: {},
      });
      expect(event.snapshot.navStatus).toMatchObject({ url: "data:text/html,…" });
      expect(status.url).toBe("data:text/html,…");
      expect(status.tabs?.find((entry) => entry.tabId === tabId)?.url).toBe("data:text/html,…");
      expect(status.tabs?.find((entry) => entry.tabId === sibling.tabId)?.url).toBe(
        "data:text/html,…",
      );
      expect(JSON.stringify([event, status])).not.toContain("SECRET-KEY");
      expect(JSON.stringify([event, status])).not.toContain("SIBLING-SECRET");

      const { title } = contexts[0]!.page;
      title.mockClear();
      const icon = yield* broker.invoke({
        scope,
        tabId,
        operation: "status",
        input: { urlOnly: true },
        updateCurrentTab: false,
      });
      expect(icon).toEqual({ url: "data:text/html,…" });
      expect(title).not.toHaveBeenCalled();
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("a restarted server removes the previous run's downloads and keeps its profiles", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { stateDir } = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const previousTab = path.join(stateDir, "server-browser", "downloads", "previous-tab");
      const profile = path.join(stateDir, "server-browser", "profiles", "default");
      yield* fs.makeDirectory(previousTab, { recursive: true });
      yield* fs.makeDirectory(profile, { recursive: true });
      yield* fs.writeFileString(path.join(previousTab, "report.csv"), "a,b");
      yield* fs.writeFileString(path.join(profile, "Preferences"), "{}");

      yield* Layer.build(ServerBrowser.layer);

      expect(yield* fs.exists(previousTab)).toBe(false);
      expect(yield* fs.readFileString(path.join(profile, "Preferences"))).toBe("{}");
    }),
  ).pipe(Effect.provide(dependencies)),
);

it.effect("a page's file picker goes to the controller and takes its uploaded files", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { browser, tabId } = yield* ready;
      const page = contexts[0]!.page;
      const viewer = yield* browser.attachViewer(viewerInput(tabId, true));
      yield* viewer.input({ type: "takeControl" });
      const setFiles = vi.fn(async (_files: unknown) => {});
      page.emit("filechooser", {
        isMultiple: () => false,
        element: () => fileChooserElement(".csv"),
        setFiles,
      });
      let offered = yield* Queue.take(viewer.output);
      while (offered._tag !== "fileChooser") offered = yield* Queue.take(viewer.output);
      expect(offered).toMatchObject({ multiple: false, accept: ".csv" });
      const file = (name: string) => ({ name, mimeType: "text/csv", buffer: Buffer.from(name) });
      const answer = (chooserId: string) =>
        browser.answerFileChooser({
          threadId: scope.thread.threadId,
          tabId,
          chooserId,
          files: [file("a.csv"), file("b.csv")],
        });
      expect(yield* answer("other")).toBe(false);
      expect(yield* answer(offered.id)).toBe(true);
      expect(setFiles).toHaveBeenCalledExactlyOnceWith([file("a.csv")]);
      let closed = yield* Queue.take(viewer.output);
      while (closed._tag !== "fileChooserClosed") closed = yield* Queue.take(viewer.output);
      expect(closed.id).toBe(offered.id);
      expect(yield* answer(offered.id)).toBe(false);
    }),
  ).pipe(Effect.provide(layer)),
);

/** A controlling viewer on a real Chromium page; `click` presses and releases at a point. */
const realSelectPage = (html: string) =>
  Effect.gen(function* () {
    const chromiumBrowser = yield* Effect.acquireRelease(
      Effect.promise(() => chromium.launch({ headless: true })),
      (launched) => Effect.promise(() => launched.close()),
    );
    const context = yield* Effect.promise(() => chromiumBrowser.newContext());
    realContextOverride = context;
    const { browser, tabId } = yield* ready;
    const page = context.pages()[0]!;
    yield* Effect.promise(() => page.setContent(html));
    const viewer = yield* browser.attachViewer(viewerInput(tabId, true));
    yield* viewer.input({ type: "takeControl" });
    yield* Queue.clear(viewer.output);
    const click = (x: number, y: number, modifiers = 0) =>
      Effect.gen(function* () {
        const press = { type: "mouse", button: "left", x, y, clickCount: 1, modifiers };
        yield* viewer.input({ ...press, action: "down", buttons: 1 });
        yield* viewer.input({ ...press, action: "up", buttons: 0 });
      });
    const output = (tag: string) =>
      Queue.clear(viewer.output).pipe(
        Effect.map((items) => items.filter((item) => (item as { _tag: string })._tag === tag)),
      ) as Effect.Effect<Array<{ _tag: string; id: string; options?: unknown }>>;
    const evaluate = (expression: string) => Effect.promise(() => page.evaluate(expression));
    return { page, viewer, click, output, evaluate };
  });

it.live("[control:sync-fix-50091] scroll closes the select menu", () =>
  Effect.scoped(
    Effect.gen(function* () {
      // Chromium draws the select popup outside the page, so the screencast never shows it.
      const { viewer, click, output, evaluate } = yield* realSelectPage(
        `<select style="position: absolute; left: 40px; top: 60px; width: 200px; height: 30px">
          <option>One</option><option disabled>Two</option><option selected>Three</option>
        </select>
        <script>
          for (const type of ["input", "change"])
            document.querySelector("select").addEventListener(type, () => {
              document.body.dataset.events = (document.body.dataset.events ?? "") + type + " ";
            });
        </script>`,
      );
      yield* click(140, 75);
      const offers = yield* output("selectMenu");
      expect(offers, "the viewer is offered the select's options").toEqual([
        {
          _tag: "selectMenu",
          id: expect.any(String),
          options: [
            { label: "One", disabled: false },
            { label: "Two", disabled: true },
            { label: "Three", disabled: false },
          ],
          selectedIndex: 2,
          x: 40,
          y: 60,
          width: 200,
          height: 30,
        },
      ]);
      expect(
        yield* evaluate(`document.querySelector("select").matches(":open")`),
        "the native picker stays closed",
      ).toBe(false);
      const chosen = () =>
        evaluate(
          `({ value: document.querySelector("select").value, events: document.body.dataset.events ?? "" })`,
        );
      yield* viewer.input({ type: "selectMenu", id: "unknown", index: 0 });
      expect(yield* chosen()).toEqual({ value: "Three", events: "" });
      yield* viewer.input({ type: "selectMenu", id: requirePresent(offers[0]).id, index: 0 });
      expect(yield* chosen()).toEqual({ value: "One", events: "input change " });

      yield* click(140, 75);
      const { id } = requirePresent((yield* output("selectMenu"))[0]);
      yield* viewer.input({ type: "wheel", x: 140, y: 75, deltaY: 40 });
      expect(yield* output("selectMenuClosed")).toEqual([{ _tag: "selectMenuClosed", id }]);
      yield* viewer.input({ type: "selectMenu", id, index: 2 });
      expect(yield* chosen()).toEqual({ value: "One", events: "input change " });
    }),
  ).pipe(Effect.provide(layer)),
);

it.live("a select in a same-origin frame is offered where the viewer sees it", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const frame = `<body style='margin: 0'><select style='position: absolute; left: 10px; top: 20px; width: 100px; height: 20px'><option>One</option><option selected>Two</option></select>`;
      const { viewer, click, output, evaluate } = yield* realSelectPage(
        `<iframe style="position: absolute; left: 20px; top: 30px; width: 300px; height: 200px; border: 5px solid; padding: 0; transform: scale(2); transform-origin: 0 0" srcdoc="${frame}"></iframe>
        <iframe sandbox style="position: absolute; left: 20px; top: 500px; width: 300px; height: 200px; border: 0" srcdoc="${frame}"></iframe>`,
      );
      yield* click(100, 100);
      const offers = yield* output("selectMenu");
      expect(offers, "the frame's select is mapped into the streamed viewport").toEqual([
        expect.objectContaining({ selectedIndex: 1, x: 50, y: 80, width: 200, height: 40 }),
      ]);
      yield* viewer.input({ type: "selectMenu", id: offers[0]!.id, index: 0 });
      expect(
        yield* evaluate(
          `document.querySelector("iframe").contentDocument.querySelector("select").value`,
        ),
      ).toBe("One");
      yield* click(80, 535);
      expect(yield* output("selectMenu"), "an opaque-origin frame keeps the native press").toEqual(
        [],
      );
    }),
  ).pipe(Effect.provide(layer)),
);

it.live("a select that page handlers leave empty or unopenable offers no menu", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { click, output } = yield* realSelectPage(
        `<select id="emptied" style="position: absolute; left: 40px; top: 60px; width: 200px; height: 30px">
          <option>One</option><option>Two</option>
        </select>
        <select id="disabled" style="position: absolute; left: 40px; top: 160px; width: 200px; height: 30px">
          <option>One</option>
        </select>
        <script>
          emptied.addEventListener("mousedown", () => {
            for (const option of emptied.options) option.hidden = true;
          });
          disabled.addEventListener("mousedown", () => { disabled.disabled = true; });
        </script>`,
      );
      yield* click(140, 75);
      expect(yield* output("selectMenu"), "every option was hidden").toEqual([]);
      yield* click(140, 175);
      expect(yield* output("selectMenu"), "the select was disabled").toEqual([]);
    }),
  ).pipe(Effect.provide(layer)),
);

it.live("a snapshot's console entries include what the page threw and never caught", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const chromiumBrowser = yield* Effect.acquireRelease(
        Effect.promise(() => chromium.launch({ headless: true })),
        (launched) => Effect.promise(() => launched.close()),
      );
      const context = yield* Effect.promise(() => chromiumBrowser.newContext());
      realContextOverride = context;
      const { broker, tabId } = yield* ready;
      const page = context.pages()[0]!;
      yield* Effect.promise(() =>
        page.setContent(`<button onclick="cart.total()">Total</button>
          <script>console.error("Cart failed to load")</script>`),
      );
      yield* Effect.promise(() =>
        Promise.all([page.waitForEvent("pageerror"), page.click("button")]),
      );
      const { consoleEntries } = yield* broker.invoke<PreviewAutomationSnapshotMetadata>({
        scope,
        tabId,
        operation: "snapshot",
        input: { pixelsRequired: false },
      });
      expect(consoleEntries.map(({ level, text }) => ({ level, text }))).toEqual([
        { level: "error", text: "Cart failed to load" },
        { level: "error", text: "Uncaught ReferenceError: cart is not defined" },
      ]);
    }),
  ).pipe(Effect.provide(layer)),
);

it.live("a desktop tab's first snapshot lists what its page logged and requested on load", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const profile = yield* fs.makeTempDirectoryScoped();
      const desktop = yield* Effect.acquireRelease(
        Effect.promise(() =>
          chromium.launchPersistentContext(profile, {
            headless: true,
            args: ["--remote-debugging-port=0"],
          }),
        ),
        (context) => Effect.promise(() => context.close()),
      );
      const url = "http://preview.test/";
      yield* Effect.promise(() =>
        desktop.route(`${url}**`, (route) =>
          route.request().url() === url
            ? route.fulfill({
                contentType: "text/html",
                body: `<h1>Probe</h1><script>console.error("boom-load"); fetch("/missing.json")</script>`,
              })
            : route.fulfill({ status: 404 }),
        ),
      );
      const [port] = (yield* fs.readFileString(`${profile}/DevToolsActivePort`)).split("\n");
      // The desktop loads the page itself, before the server connects to it.
      realDesktopPage = async () => {
        await desktop.pages()[0]!.goto(url, { waitUntil: "networkidle" });
        const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
        return { browser, page: browser.contexts()[0]!.pages()[0]! };
      };
      const broker = yield* Broker.PreviewAutomationBroker;
      yield* Effect.yieldNow;
      desktopRendersNext = true;
      const { tabId } = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        operation: "open",
        input: { url, reuseExistingTab: false, open: false },
      });
      const snapshot = yield* broker.invoke<PreviewAutomationSnapshotMetadata>({
        scope,
        tabId: PreviewTabId.make(tabId!),
        operation: "snapshot",
        input: { pixelsRequired: false },
      });
      expect(snapshot.visibleText).toBe("Probe");
      expect.soft(snapshot.consoleEntries.map(({ text }) => text)).toContain("boom-load");
      expect(snapshot.networkEntries.map((entry) => [entry.url, entry.status])).toEqual(
        expect.arrayContaining([
          [url, 200],
          [`${url}missing.json`, 404],
        ]),
      );
    }),
  ).pipe(Effect.provide(layer)),
);

it.live.each([
  {
    operation: "navigate" as const,
    input: { url: "http://preview.test/next" },
    dialog: "beforeunload",
  },
  { operation: "evaluate" as const, input: { expression: "alert('hi')" }, dialog: "alert" },
])("$operation returns when the page opens a dialog", ({ operation, input, dialog }) =>
  Effect.scoped(
    Effect.gen(function* () {
      const chromiumBrowser = yield* Effect.acquireRelease(
        Effect.promise(() => chromium.launch({ headless: true })),
        (launched) => Effect.promise(() => launched.close()),
      );
      const context = yield* Effect.promise(() => chromiumBrowser.newContext());
      realContextOverride = context;
      const { broker, tabId } = yield* ready;
      const page = context.pages()[0]!;
      yield* Effect.promise(async () => {
        await context.route("http://preview.test/**", (route) =>
          route.fulfill({
            contentType: "text/html",
            body: "<input><script>onbeforeunload = (event) => event.preventDefault()</script>",
          }),
        );
        await page.goto("http://preview.test/");
        // Chromium only asks before leaving a page the user has interacted with.
        await page.locator("input").press("a");
      });
      const outcome = yield* broker
        .invoke({ scope, tabId, operation, input, timeoutMs: 2_000 })
        .pipe(Effect.match({ onFailure: (error) => error._tag, onSuccess: () => "returned" }));
      const status = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        tabId,
        operation: "status",
        input: {},
      });
      expect(status.dialog?.type).toBe(dialog);
      expect(outcome).not.toBe("PreviewAutomationTimeoutError");
    }),
  ).pipe(Effect.provide(layer)),
);

it.live("opening a new tab returns when its page opens a dialog", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const chromiumBrowser = yield* Effect.acquireRelease(
        Effect.promise(() => chromium.launch({ headless: true })),
        (launched) => Effect.promise(() => launched.close()),
      );
      const context = yield* Effect.promise(() => chromiumBrowser.newContext());
      realContextOverride = context;
      yield* Effect.promise(() =>
        context.route("http://preview.test/**", (route) =>
          route.fulfill({ contentType: "text/html", body: "<script>alert('hi')</script>" }),
        ),
      );
      const broker = yield* Broker.PreviewAutomationBroker;
      yield* Effect.yieldNow;
      const opened = yield* broker
        .invoke<PreviewAutomationStatus>({
          scope,
          operation: "open",
          input: { url: "http://preview.test/", show: false },
          timeoutMs: 30_000,
        })
        .pipe(Effect.timeout("10 seconds"));
      expect(opened.dialog).toMatchObject({ type: "alert", message: "hi" });
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("a desktop tab reports the size the desktop draws after a resize", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { broker } = yield* ready;
      const manager = yield* Manager.PreviewManager;
      const failReads = () => Promise.reject(new Error("Cannot find context with specified id"));
      desktopSizeAnswer = failReads;
      desktopRendersNext = true;
      const opened = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        operation: "open",
        input: { reuseExistingTab: false, show: false },
      });
      const tabId = PreviewTabId.make(opened.tabId!);
      const { context } = desktopConnections.at(-1)!;
      const cdp = context.sessions[0]!;
      const events = yield* manager.subscribeEvents;
      const status = broker
        .invoke<PreviewAutomationStatus>({ scope, tabId, operation: "status", input: {} })
        .pipe(Effect.map((result) => result.viewport));
      const resize = (input: Record<string, unknown>, width: number, height: number) =>
        Effect.gen(function* () {
          const result = yield* broker
            .invoke<PreviewAutomationResizeResult>({ scope, tabId, operation: "resize", input })
            .pipe(Effect.forkScoped);
          let event = yield* PubSub.take(events);
          while (event.type !== "resized" || event.tabId !== tabId) {
            event = yield* PubSub.take(events);
          }
          Object.assign(context.cssViewport, { width, height });
          yield* Effect.promise(() => cdp.emitAsync("Page.frameResized"));
          return (yield* Fiber.join(result)).viewport;
        });

      expect(
        yield* resize({ mode: "freeform", width: 900, height: 600 }, 900, 600),
      ).toBeUndefined();
      // A hidden guest takes the new size only while the desktop paints it, which a capture asks for.
      expect(cdp.send).toHaveBeenCalledWith(
        "Page.captureScreenshot",
        expect.objectContaining({ clip: expect.anything() }),
      );
      desktopSizeAnswer = null;
      expect(yield* resize({ mode: "freeform", width: 1280, height: 760 }, 1280, 760)).toEqual({
        width: 1280,
        height: 760,
      });
      desktopSizeAnswer = failReads;
      expect(yield* status).toEqual({ width: 1280, height: 760 });
      expect(
        yield* resize({ mode: "freeform", width: 1000, height: 700 }, 1000, 700),
      ).toBeUndefined();
      desktopSizeAnswer = null;
      expect(yield* resize({ mode: "freeform", width: 844, height: 390 }, 560, 760)).toEqual({
        width: 560,
        height: 760,
      });
      expect(yield* status).toEqual({ width: 560, height: 760 });
      const unpainted = Promise.withResolvers<void>();
      heldStill = () => unpainted.promise;
      // Fill asks for no size, so a page that keeps its size without a resize is not undrawn.
      const kept = yield* broker
        .invoke<PreviewAutomationResizeResult>({
          scope,
          tabId,
          operation: "resize",
          input: { mode: "fill" },
        })
        .pipe(Effect.forkScoped);
      let keptEvent = yield* PubSub.take(events);
      while (keptEvent.type !== "resized" || keptEvent.tabId !== tabId) {
        keptEvent = yield* PubSub.take(events);
      }
      yield* TestClock.adjust("1 second");
      expect((yield* Fiber.join(kept)).viewport).toEqual({ width: 560, height: 760 });
      // A desktop that never draws the new size, such as a minimized window, fails the resize.
      const undrawn = yield* broker
        .invoke<PreviewAutomationResizeResult>({
          scope,
          tabId,
          operation: "resize",
          input: { mode: "freeform", width: 1440, height: 900 },
        })
        .pipe(Effect.exit, Effect.forkScoped);
      let undrawnEvent = yield* PubSub.take(events);
      while (undrawnEvent.type !== "resized" || undrawnEvent.tabId !== tabId) {
        undrawnEvent = yield* PubSub.take(events);
      }
      yield* TestClock.adjust("1 second");
      expect(Exit.isFailure(yield* Fiber.join(undrawn))).toBe(true);
      // The same size again still waits for a draw rather than reporting the old size.
      const retried = yield* broker
        .invoke<PreviewAutomationResizeResult>({
          scope,
          tabId,
          operation: "resize",
          input: { mode: "freeform", width: 1440, height: 900 },
        })
        .pipe(Effect.exit, Effect.forkScoped);
      let retriedEvent = yield* PubSub.take(events);
      while (retriedEvent.type !== "resized" || retriedEvent.tabId !== tabId) {
        retriedEvent = yield* PubSub.take(events);
      }
      yield* TestClock.adjust("1 second");
      expect(Exit.isFailure(yield* Fiber.join(retried))).toBe(true);
      heldStill = null;
      unpainted.resolve();
      expect(yield* resize({ mode: "fill" }, 1234, 700)).toEqual({ width: 1234, height: 700 });
      let reads = 0;
      desktopSizeAnswer = async () => {
        reads += 1;
        return { result: { value: { width: 1, height: 1 } } };
      };
      expect(yield* status).toEqual({ width: 1234, height: 700 });
      expect(reads).toBe(0);
      const pending = yield* Queue.unbounded<PromiseWithResolvers<Record<string, unknown>>>();
      const heldAnswer = () => {
        const read = Promise.withResolvers<Record<string, unknown>>();
        Queue.offerUnsafe(pending, read);
        return read.promise;
      };
      desktopSizeAnswer = heldAnswer;
      const answer = (width: number, height: number) => ({ result: { value: { width, height } } });
      const refill = broker
        .invoke<PreviewAutomationResizeResult>({
          scope,
          tabId,
          operation: "resize",
          input: { mode: "fill" },
        })
        .pipe(
          Effect.map((result) => result.viewport),
          Effect.forkScoped,
        );
      const url = context.page.url();
      using urlRead = vi.spyOn(context.page, "url");
      const startStatus = Effect.gen(function* () {
        const started = Promise.withResolvers<void>();
        urlRead.mockImplementationOnce(() => {
          started.resolve();
          return url;
        });
        const fiber = yield* Effect.forkScoped(status);
        yield* Effect.promise(() => started.promise);
        return fiber;
      });
      const filled = yield* refill;
      const read = yield* Queue.take(pending);
      const during = yield* startStatus;
      read.resolve(answer(1100, 650));
      expect(yield* Fiber.join(during)).toEqual({ width: 1100, height: 650 });
      expect(yield* Fiber.join(filled)).toEqual({ width: 1100, height: 650 });
      const outdated = yield* refill;
      const oldRead = yield* Queue.take(pending);
      const later = yield* startStatus;
      yield* Effect.promise(() => cdp.emitAsync("Page.frameResized"));
      desktopSizeAnswer = async () => answer(1000, 600);
      oldRead.resolve(answer(1100, 650));
      expect(yield* Fiber.join(later)).toEqual({ width: 1000, height: 600 });
      expect(yield* Fiber.join(outdated)).toBeUndefined();
      desktopSizeAnswer = heldAnswer;
      const reloaded = yield* refill;
      const pageRead = yield* Queue.take(pending);
      const navigated = yield* startStatus;
      yield* Effect.promise(() => cdp.emitAsync("Page.loadEventFired"));
      desktopSizeAnswer = async () => answer(900, 560);
      pageRead.resolve(answer(1000, 600));
      expect(yield* Fiber.join(navigated)).toEqual({ width: 900, height: 560 });
      expect(yield* Fiber.join(reloaded)).toBeUndefined();
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("a stalled desktop viewer still gets its size, control and reconnect", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { tabId, viewer, context, resize } = yield* openDesktopViewer;
      const output =
        viewer.output as unknown as Queue.Queue<ServerBrowser.ServerBrowserViewerOutput>;
      // Ready once the sizes measured on attach and on a first resize both arrived.
      yield* resize(1920, 1080);
      expect(viewportSizes(yield* Queue.takeAll(viewer.output))).toEqual([
        "1920x1080",
        "1920x1080",
      ]);
      yield* Effect.promise(() => desktopDetachReady.promise);
      yield* viewer.input({ type: "takeControl" });
      context.page.emit("filechooser", {
        isMultiple: () => false,
        element: () => fileChooserElement(".csv"),
        setFiles: vi.fn(async () => {}),
      });
      let chooser = yield* Queue.take(viewer.output);
      while (chooser._tag !== "fileChooser") chooser = yield* Queue.take(viewer.output);
      yield* Queue.clear(viewer.output);
      // A resize compacts a full backlog but keeps control, the open picker and
      // one-time notifications in order.
      yield* viewer.input({ type: "takeControl" });
      const notifications: Array<ServerBrowser.ServerBrowserViewerOutput> = [
        { _tag: "fileChooserClosed", id: "chooser-0" },
        { _tag: "popup", tabId: "popup-1" },
        { _tag: "download", id: "download-1", fileName: "report.csv", sizeBytes: 3 },
        { _tag: "clipboard", text: "copied" },
      ];
      for (const item of notifications) Queue.offerUnsafe(output, item);
      let acked = stallViewer(viewer);
      yield* resize(1000, 600);
      expect(yield* Queue.takeAll(viewer.output)).toEqual([
        chooser,
        ...notifications,
        expect.objectContaining({ _tag: "control", controller: "you" }),
        { _tag: "viewport", width: 1000, height: 600 },
      ]);
      yield* acked;
      // A control change keeps only the newest size.
      yield* resize(900, 500);
      yield* resize(1200, 700);
      acked = stallViewer(viewer);
      yield* viewer.input({ type: "releaseControl" });
      expect(yield* Queue.takeAll(viewer.output)).toEqual([
        expect.objectContaining({ _tag: "control", controller: "unclaimed" }),
        { _tag: "viewport", width: 1200, height: 700 },
      ]);
      yield* acked;
      // Notifications that no longer fit go oldest first, never the size.
      let copies = 0;
      while (Queue.offerUnsafe(output, { _tag: "clipboard", text: `copy ${copies}` })) copies++;
      yield* resize(1000, 600);
      const compacted = yield* Queue.takeAll(viewer.output);
      expect(compacted.at(0)).toEqual({ _tag: "clipboard", text: "copy 1" });
      expect(compacted.at(-1)).toEqual({ _tag: "viewport", width: 1000, height: 600 });
      // The desktop takes the page back; a resize after it cannot bury the reconnect.
      acked = stallViewer(viewer);
      desktopDetaches.emit("detach", { threadId: scope.thread.threadId, tabId });
      yield* Effect.promise(() => desktopReleased.promise);
      yield* resize(1000, 600);
      expect(yield* Queue.takeAll(viewer.output)).toEqual([{ _tag: "reconnect" }]);
      yield* acked;
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("the tab the desktop shows is visible and picked for agents without a tab", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const broker = yield* Broker.PreviewAutomationBroker;
      const manager = yield* Manager.PreviewManager;
      yield* ServerBrowser.ServerBrowser;
      yield* Effect.yieldNow;
      const openDesktopTab = Effect.fn("openDesktopTab")(function* (url: string) {
        desktopRendersNext = true;
        const opened = yield* manager.open({
          threadId: scope.thread.threadId,
          url,
          runtime: "server",
        });
        const tabId = PreviewTabId.make(opened.tabId);
        yield* broker.invoke({ scope, tabId, operation: "status", input: {} });
        return tabId;
      });
      const recentTab = yield* openDesktopTab("http://localhost:5173/recent");
      const shownTab = yield* openDesktopTab("http://localhost:5173/shown");
      yield* broker.invoke({ scope, tabId: recentTab, operation: "status", input: {} });

      showDesktopTab(shownTab);
      const status = yield* broker.invoke<PreviewAutomationStatus>({
        scope: asSession("agent-b"),
        operation: "status",
        input: {},
      });
      expect(status).toMatchObject({
        tabId: shownTab,
        visible: true,
        tabs: [
          expect.objectContaining({ tabId: recentTab, visible: false }),
          expect.objectContaining({ tabId: shownTab, visible: true }),
        ],
      });
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect(
  "agents read a human's tab with no arguments and act on it only while nobody drives",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const browser = yield* ServerBrowser.ServerBrowser;
        const broker = yield* Broker.PreviewAutomationBroker;
        const manager = yield* Manager.PreviewManager;
        yield* Effect.yieldNow;
        const opened = yield* manager.open({
          threadId: scope.thread.threadId,
          url: "http://localhost:5173/mine",
          runtime: "server",
        });
        const tabId = PreviewTabId.make(opened.tabId);
        const viewer = yield* browser.attachViewer(viewerInput(tabId, true));
        const status = yield* broker.invoke<PreviewAutomationStatus>({
          scope,
          operation: "status",
          input: {},
        });
        expect(status).toMatchObject({
          tabId,
          control: { owner: "human", ownedByCaller: false },
        });
        expect(status.tabs).toEqual([
          expect.objectContaining({ tabId, owner: "human", ownedByCaller: false, visible: true }),
        ]);
        const evaluated = yield* broker
          .invoke<void>({ scope, operation: "evaluate", input: { expression: "read()" } })
          .pipe(Effect.flip);
        expect(evaluated).toMatchObject({
          _tag: "PreviewAutomationControlInterruptedError",
          reason: "humanControl",
        });
        yield* broker.invoke<PreviewAutomationSnapshot>({
          scope,
          tabId,
          operation: "snapshot",
          input: {},
        });
        const refused = yield* broker
          .invoke<void>({
            scope,
            tabId,
            operation: "navigate",
            input: { url: "http://localhost:5173/agent" },
          })
          .pipe(Effect.flip);
        expect(refused).toMatchObject({
          _tag: "PreviewAutomationControlInterruptedError",
          reason: "humanControl",
        });
        yield* viewer.input({ type: "releaseControl" });
        const released = yield* broker.invoke<PreviewAutomationStatus>({
          scope,
          tabId,
          operation: "status",
          input: {},
        });
        expect(released.control).toMatchObject({ owner: "unclaimed", ownedByCaller: false });
        yield* broker.invoke({
          scope,
          tabId,
          operation: "navigate",
          input: { url: "http://localhost:5173/agent" },
        });
        expect(contexts[0]!.page.goto).toHaveBeenCalledWith(
          "http://localhost:5173/agent",
          expect.anything(),
        );
        yield* viewer.input({ type: "takeControl" });
        const retaken = yield* broker
          .invoke<void>({ scope, tabId, operation: "press", input: { key: "Enter" } })
          .pipe(Effect.flip);
        expect(retaken).toMatchObject({ reason: "humanControl" });
      }),
    ).pipe(Effect.provide(layer)),
);

it.effect("preview_open returns when the desktop reports this reveal is off screen", () =>
  Effect.scoped(
    Effect.gen(function* () {
      desktopRendersNext = true;
      const { broker, tabId } = yield* ready;
      const manager = yield* Manager.PreviewManager;
      yield* manager.events.pipe(
        Stream.runForEach((event) => {
          if (event.type !== "navigated" || !event.snapshot.revealRequest) return Effect.void;
          return manager.reportStatus({
            threadId: scope.thread.threadId,
            tabId,
            offscreenRevealId: event.snapshot.revealRequest.id,
          });
        }),
        Effect.forkScoped({ startImmediately: true }),
      );
      const opened = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        tabId,
        operation: "open",
        input: { open: true },
      });
      expect(opened.visible).toBe(false);
      expect(opened.notVisibleReason).toContain("No client");
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("preview_open reports a tab it shows as visible once the client attaches", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const browser = yield* ServerBrowser.ServerBrowser;
      const broker = yield* Broker.PreviewAutomationBroker;
      const manager = yield* Manager.PreviewManager;
      const events = yield* manager.subscribeEvents;
      yield* Effect.yieldNow;
      yield* Effect.gen(function* () {
        let event;
        do event = yield* PubSub.take(events);
        while (event.type !== "navigated" || !event.snapshot.revealRequest);
        yield* browser.attachViewer(viewerInput(event.tabId, false)).pipe(Effect.forkScoped);
      }).pipe(Effect.forkScoped);

      const opened = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        operation: "open",
        input: { reuseExistingTab: false, open: true },
      });

      expect(opened.visible).toBe(true);
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("preview_open reports a hidden desktop tab it reveals as visible", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const broker = yield* Broker.PreviewAutomationBroker;
      const manager = yield* Manager.PreviewManager;
      yield* ServerBrowser.ServerBrowser;
      const events = yield* manager.subscribeEvents;
      yield* Effect.yieldNow;
      desktopRendersNext = true;
      const created = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        operation: "open",
        input: { reuseExistingTab: false, open: false },
      });
      const tabId = PreviewTabId.make(requirePresent(created.tabId));
      expect(created.visible).toBe(false);
      expect(created.notVisibleReason).toContain("browser panel");
      yield* Effect.gen(function* () {
        let event;
        do event = yield* PubSub.take(events);
        while (event.type !== "navigated" || !event.snapshot.revealRequest);
        yield* Effect.yieldNow;
        yield* Effect.sync(() => showDesktopTab(tabId));
      }).pipe(Effect.forkScoped);

      const opened = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        tabId,
        operation: "open",
        input: { open: true },
      });

      expect(opened.visible).toBe(true);
      expect(opened.notVisibleReason).toBeUndefined();
      expect(opened.tabs).toEqual([expect.objectContaining({ tabId, visible: true })]);
    }),
  ).pipe(Effect.provide(layer)),
);

// regression: #70895 an open that had just asked for a reveal said that reopening would not show the tab
it.effect.each([{ open: undefined }, { open: false }])(
  "preview_open says a tab may still be opening only when it did not wait: $open",
  ({ open }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const { browser, broker } = yield* ready;
        const opened = yield* broker.invoke<PreviewAutomationStatus>({
          scope,
          operation: "open",
          input: { reuseExistingTab: false, ...(open === undefined ? {} : { open }) },
        });
        const tabId = PreviewTabId.make(opened.tabId!);
        const readStatus = broker.invoke<PreviewAutomationStatus>({
          scope,
          tabId,
          operation: "status",
          input: {},
        });
        const status = yield* readStatus;
        // The first reply sends the agent to preview_status, so both must agree.
        for (const { visible, notVisibleReason } of [opened, status]) {
          expect(visible).toBe(false);
          expect(notVisibleReason?.includes("may still be opening")).toBe(open === undefined);
          expect(notVisibleReason?.includes("will not show it")).toBe(open !== undefined);
        }

        // Once the user has seen the tab, hiding it does not mean it is still opening.
        const viewer = yield* browser.attachViewer(viewerInput(tabId, true));
        yield* viewer.setPaused(true);
        const hidden = yield* readStatus;
        expect(hidden.visible).toBe(false);
        expect(hidden.notVisibleReason).toContain("will not show it");
      }),
    ).pipe(Effect.provide(layer)),
);

it.effect("browser automation stays available without an open tab", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { broker, tabId } = yield* ready;
      const emptyScope = {
        ...scope,
        thread: { ...scope.thread, threadId: ThreadId.make("empty-browser-thread") },
      };
      const empty = yield* broker.invoke<PreviewAutomationStatus>({
        scope: emptyScope,
        operation: "status",
        input: {},
      });
      expect(empty).toMatchObject({ available: true, visible: false, tabId: null });
      yield* broker.invoke({ scope, tabId, operation: "close", input: {} });
      const closed = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        operation: "status",
        input: {},
      });
      expect(closed).toMatchObject({ available: true, visible: false, tabId: null });
      expect(contexts).toHaveLength(1);
      const reopened = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        operation: "open",
        input: { open: false },
      });
      expect(reopened.available).toBe(true);
      expect(reopened.tabId).not.toBeNull();
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("a session's own tab stays its default while other sessions' tabs are listed", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { broker, tabId } = yield* ready;
      const other = yield* broker.invoke<PreviewAutomationStatus>({
        scope: asSession("agent-b"),
        operation: "open",
        input: { reuseExistingTab: false, show: false },
      });
      const status = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        operation: "status",
        input: {},
      });
      expect(status.tabId).toBe(tabId);
      expect(status.tabs).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ tabId, owner: "agent", ownedByCaller: true }),
          expect.objectContaining({ tabId: other.tabId, owner: "agent", ownedByCaller: false }),
        ]),
      );
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("status falls back to the remaining tab when the remembered tab closed", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { broker, tabId: remainingTab } = yield* ready;
      const second = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        operation: "open",
        input: { reuseExistingTab: false, show: false },
      });
      const closedTab = PreviewTabId.make(second.tabId!);
      contexts[1]!.page.emit("close");

      const status = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        operation: "status",
        input: {},
      });
      expect(status.tabId).toBe(remainingTab);

      const explicit = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        tabId: closedTab,
        operation: "status",
        input: {},
      });
      expect(explicit.tabId).toBeNull();
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("new agent tabs open at the reported default viewport and reused tabs keep theirs", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { browser, broker, tabId: unreported } = yield* ready;
      const manager = yield* Manager.PreviewManager;
      const reportProfiles = yield* browser.profileReporter;
      const report = { profiles: [], defaultProfileId: "default" };
      const size = { width: 1440, height: 900 };
      const open = (input: { tabId?: PreviewTabId; reuseExistingTab: boolean }) =>
        broker.invoke<PreviewAutomationStatus>({
          scope,
          operation: "open",
          ...(input.tabId === undefined ? {} : { tabId: input.tabId }),
          input: { reuseExistingTab: input.reuseExistingTab, show: false },
        });
      expect(contexts[0]!.page.viewportSize()).toEqual({ width: 1280, height: 800 });

      yield* reportProfiles({ ...report, defaultViewport: { _tag: "freeform", ...size } });
      // Browser clients and older desktops omit it, which keeps the last reported size.
      yield* reportProfiles(report);
      const reused = yield* open({ tabId: unreported, reuseExistingTab: true });
      expect(reused.viewportSetting).toEqual({ _tag: "fill" });
      expect(contexts[0]!.page.viewportSize()).toEqual({ width: 1280, height: 800 });

      const opened = yield* open({ reuseExistingTab: false });
      expect(opened).toMatchObject({
        viewportSetting: { _tag: "freeform", ...size },
        viewport: size,
      });
      expect(contexts[1]!.page.viewportSize()).toEqual(size);

      // The desktop draws its tabs itself, at the size the session names.
      desktopRendersNext = true;
      const onDesktop = yield* open({ reuseExistingTab: false });
      const { sessions } = yield* manager.list({ threadId: scope.thread.threadId });
      expect(sessions.find((session) => session.tabId === onDesktop.tabId)).toMatchObject({
        viewport: { _tag: "freeform", ...size },
      });
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect(
  "preview_open picks a reported profile by id or name and defaults to the reported one",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const browser = yield* ServerBrowser.ServerBrowser;
        const broker = yield* Broker.PreviewAutomationBroker;
        const manager = yield* Manager.PreviewManager;
        yield* Effect.yieldNow;
        const reportProfiles = yield* browser.profileReporter;
        yield* reportProfiles({
          profiles: [{ id: "profile-work", name: "Work", kind: "persistent" }],
          defaultProfileId: "profile-work",
        });
        const openWith = (profileId?: string) =>
          broker.invoke<PreviewAutomationStatus>({
            scope,
            operation: "open",
            input: {
              reuseExistingTab: false,
              show: false,
              ...(profileId === undefined ? {} : { profileId }),
            },
          });
        const byDefault = yield* openWith();
        const byName = yield* openWith("WORK");
        const byId = yield* openWith("incognito");
        const { sessions } = yield* manager.list({ threadId: scope.thread.threadId });
        const profileOf = (tabId: string | null) =>
          sessions.find((session) => session.tabId === tabId)?.profileId;
        expect(profileOf(byDefault.tabId)).toBe("profile-work");
        expect(profileOf(byName.tabId)).toBe("profile-work");
        expect(profileOf(byId.tabId)).toBe("incognito");
        expect(contextRequests).toEqual([
          { profileId: "profile-work", isolated: false },
          { profileId: "profile-work", isolated: false },
          { profileId: "incognito", isolated: true },
        ]);
        expect(byDefault).toMatchObject({
          defaultProfileId: "profile-work",
          profiles: [
            { id: "default", name: "Default" },
            { id: "incognito", name: "Incognito", incognito: true },
            { id: "profile-work", name: "Work" },
          ],
        });
        const unknown = yield* openWith("Personal").pipe(Effect.flip);
        expect(unknown).toMatchObject({
          _tag: "PreviewAutomationExecutionError",
          reason:
            'No browser profile is named "Personal". Use one of: Default (id default), Incognito (id incognito), Work (id profile-work).',
        });
      }),
    ).pipe(Effect.provide(layer)),
);

it.effect(
  "[control:b03-server-profile-resolution] preview_status, preview_open, and listProfiles resolve projectBrowserProfileId with stale fallback and honor explicit overrides",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const browser = yield* ServerBrowser.ServerBrowser;
        const broker = yield* Broker.PreviewAutomationBroker;
        const manager = yield* Manager.PreviewManager;
        yield* Effect.yieldNow;
        const reportProfiles = yield* browser.profileReporter;
        yield* reportProfiles({
          profiles: [
            { id: "profile-work", name: "Work", kind: "persistent" },
            { id: "profile-staging", name: "Staging", kind: "persistent" },
          ],
          defaultProfileId: "profile-work",
        });

        const listed = yield* browser.listProfiles;
        expect(listed).toEqual({
          profiles: [
            { id: "default", name: "Default", kind: "persistent" },
            { id: "incognito", name: "Incognito", kind: "incognito" },
            { id: "profile-work", name: "Work", kind: "persistent" },
            { id: "profile-staging", name: "Staging", kind: "persistent" },
          ],
          defaultProfileId: "profile-work",
        });

        const projectStaging = ProjectId.make("project-staging");
        const projectIncognito = ProjectId.make("project-incognito");
        const projectStale = ProjectId.make("project-stale");
        const threadStaging = ThreadId.make("thread-staging");
        const threadIncognito = ThreadId.make("thread-incognito");
        const threadStale = ThreadId.make("thread-stale");
        threadProjects.set(threadStaging, projectStaging);
        threadProjects.set(threadIncognito, projectIncognito);
        threadProjects.set(threadStale, projectStale);
        projectBrowserProfileOverrides.set(projectStaging, "profile-staging");
        projectBrowserProfileOverrides.set(projectIncognito, "incognito");
        projectBrowserProfileOverrides.set(projectStale, "profile-deleted");

        const scopeFor = (threadId: ThreadId) => ({
          ...scope,
          thread: { ...testThread, threadId },
        });
        const statusFor = (threadId: ThreadId) =>
          broker.invoke<PreviewAutomationStatus>({
            scope: scopeFor(threadId),
            operation: "status",
            input: {},
          });
        const openFor = (threadId: ThreadId, profileId?: string) =>
          broker.invoke<PreviewAutomationStatus>({
            scope: scopeFor(threadId),
            operation: "open",
            input: {
              reuseExistingTab: false,
              show: false,
              ...(profileId === undefined ? {} : { profileId }),
            },
          });

        expect((yield* statusFor(threadStaging)).defaultProfileId).toBe("profile-staging");
        expect((yield* statusFor(threadIncognito)).defaultProfileId).toBe("incognito");
        expect((yield* statusFor(threadStale)).defaultProfileId).toBe("profile-work");

        expect(
          (yield* browser.openPreview({ threadId: threadStaging, runtime: "server" })).profileId,
        ).toBe("profile-staging");
        expect(
          (yield* browser.openPreview({ threadId: threadStale, runtime: "server" })).profileId,
        ).toBe("profile-work");
        expect(
          (yield* browser.openPreview({
            threadId: threadStaging,
            runtime: "server",
            profileId: "default",
          })).profileId,
        ).toBe("default");

        const openedStaging = yield* openFor(threadStaging);
        const openedIncognito = yield* openFor(threadIncognito);
        const openedStale = yield* openFor(threadStale);
        const openedExplicit = yield* openFor(threadStaging, "default");

        const profileOf = (threadId: ThreadId, tabId: string | null) =>
          manager
            .list({ threadId })
            .pipe(
              Effect.map(
                ({ sessions }) => sessions.find((session) => session.tabId === tabId)?.profileId,
              ),
            );
        expect(yield* profileOf(threadStaging, openedStaging.tabId)).toBe("profile-staging");
        expect(yield* profileOf(threadIncognito, openedIncognito.tabId)).toBe("incognito");
        expect(yield* profileOf(threadStale, openedStale.tabId)).toBe("profile-work");
        expect(yield* profileOf(threadStaging, openedExplicit.tabId)).toBe("default");
        expect(contextRequests).toEqual([
          { profileId: "profile-staging", isolated: false },
          { profileId: "profile-work", isolated: false },
          { profileId: "default", isolated: false },
          { profileId: "profile-staging", isolated: false },
          { profileId: "incognito", isolated: true },
          { profileId: "profile-work", isolated: false },
          { profileId: "default", isolated: false },
        ]);
      }),
    ).pipe(Effect.provide(layer)),
);

const gateSaveCleanup = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const cleanupStarted = yield* Deferred.make<void>();
  const releaseCleanup = yield* Deferred.make<void>();
  let paused = false;
  return {
    cleanupStarted,
    releaseCleanup,
    pauseNext: () => {
      paused = true;
    },
    fs: FileSystem.FileSystem.of({
      ...fs,
      remove: (target, options) =>
        fs.remove(target, options).pipe(
          Effect.tap(() => {
            if (!paused) return Effect.void;
            paused = false;
            return Deferred.succeed(cleanupStarted, undefined).pipe(
              Effect.andThen(Deferred.await(releaseCleanup)),
            );
          }),
        ),
    }),
  };
});

it.effect(
  "an agent opens a reported profile after a restart, before any client reports again",
  () =>
    Effect.gen(function* () {
      const gate = yield* gateSaveCleanup;
      const persistent = (name: string) =>
        ({ id: `profile-${name.toLowerCase()}`, name, kind: "persistent" }) as const;
      const fromA = [
        persistent("Work"),
        ...Array.from({ length: 12 }, (_, n) => persistent(`A${n}`)),
      ];
      const fromB = [
        persistent("Shared"),
        ...Array.from({ length: 12 }, (_, n) => persistent(`B${n}`)),
      ];
      yield* Effect.gen(function* () {
        const browser = yield* ServerBrowser.ServerBrowser;
        const clientA = yield* Scope.make();
        const reportFromA = yield* browser.profileReporter.pipe(
          Effect.provideService(Scope.Scope, clientA),
        );
        const reportFromB = yield* browser.profileReporter;
        const reportFromC = yield* browser.profileReporter;
        yield* reportFromA({ profiles: fromA, defaultProfileId: "profile-work" });
        gate.pauseNext();
        const savingB = yield* reportFromB({
          profiles: fromB,
          defaultProfileId: "profile-shared",
        }).pipe(Effect.forkScoped({ startImmediately: true }));
        yield* Effect.raceFirst(
          Deferred.await(gate.cleanupStarted),
          Fiber.join(savingB).pipe(
            Effect.andThen(Effect.die("save finished before the cleanup gate")),
          ),
        );
        const savingC = yield* reportFromC({
          profiles: [],
          defaultProfileId: "profile-shared",
        }).pipe(Effect.forkScoped({ startImmediately: true }));
        yield* Scope.close(clientA, Exit.void);
        yield* Deferred.succeed(gate.releaseCleanup, undefined);
        yield* Fiber.join(savingB);
        yield* Fiber.join(savingC);
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.fresh(ServerBrowser.layer).pipe(
            Layer.provide(Layer.succeed(FileSystem.FileSystem, gate.fs)),
          ),
        ),
      );

      const restarted = yield* Effect.gen(function* () {
        const broker = yield* Broker.PreviewAutomationBroker;
        yield* ServerBrowser.ServerBrowser;
        yield* Effect.yieldNow;
        return yield* broker.invoke<PreviewAutomationStatus>({
          scope,
          operation: "open",
          input: { reuseExistingTab: false, show: false, profileId: "Work" },
        });
      }).pipe(Effect.provide(Layer.fresh(ServerBrowser.layer)));

      expect(contextRequests).toEqual([{ profileId: "profile-work", isolated: false }]);
      expect(restarted.tabs).toMatchObject([{ profileId: "profile-work" }]);
      expect(restarted).toMatchObject({
        defaultProfileId: "profile-shared",
        profiles: [
          { id: "default", name: "Default" },
          { id: "incognito", name: "Incognito", incognito: true },
          ...[...fromA, ...fromB].map(({ id, name }) => ({ id, name })),
        ],
      });
    }).pipe(Effect.provide(dependencies)),
);

it.effect("profiles reported by one client survive another client's report", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { browser, broker } = yield* ready;
      contextRequests.length = 0;
      restartedProfiles.length = 0;
      clearedProfiles.length = 0;
      const work = { id: "profile-work", name: "Work", kind: "persistent" } as const;
      const shared = { id: "profile-shared", name: "Shared", kind: "persistent" } as const;
      const openWork = () =>
        broker.invoke<PreviewAutomationStatus>({
          scope,
          operation: "open",
          input: { reuseExistingTab: false, show: false, profileId: work.id },
        });
      const reportFromA = yield* browser.profileReporter;
      const clientB = yield* Scope.make();
      const reportFromB = yield* browser.profileReporter.pipe(
        Effect.provideService(Scope.Scope, clientB),
      );
      yield* reportFromA({ profiles: [work, shared], defaultProfileId: work.id });
      yield* reportFromB({ profiles: [shared], defaultProfileId: shared.id });
      expect(yield* openWork()).toMatchObject({
        defaultProfileId: shared.id,
        profiles: [
          { id: "default", name: "Default" },
          { id: "incognito", name: "Incognito", incognito: true },
          { id: work.id, name: work.name },
          { id: shared.id, name: shared.name },
        ],
      });
      expect(contextRequests).toEqual([{ profileId: work.id, isolated: false }]);
      yield* Scope.close(clientB, Exit.void);
      expect(yield* openWork()).toMatchObject({ defaultProfileId: work.id });
      yield* reportFromA({ profiles: [shared], defaultProfileId: shared.id });
      const removed = yield* openWork().pipe(Effect.flip);
      expect(removed).toMatchObject({
        _tag: "PreviewAutomationExecutionError",
        reason:
          'No browser profile is named "profile-work". Use one of: Default (id default), Incognito (id incognito), Shared (id profile-shared).',
      });
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("failed session and browser launches release capacity, as does closing a tab", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { broker, tabId } = yield* ready;
      const manager = yield* Manager.PreviewManager;
      const open = broker.invoke<PreviewAutomationStatus>({
        scope,
        operation: "open",
        input: { reuseExistingTab: false, show: false },
      });
      for (let count = 1; count < 7; count++) yield* open;
      const failSession = vi
        .spyOn(manager, "open")
        .mockImplementationOnce(() => Effect.die(new Error("session creation failed")));
      yield* Effect.addFinalizer(() => Effect.sync(() => failSession.mockRestore()));
      expect(yield* open.pipe(Effect.result)).toMatchObject({ _tag: "Failure" });
      failSession.mockRestore();
      const events = yield* manager.subscribeEvents;
      contextFailure = new Error("Chromium launch failed");
      expect(yield* open.pipe(Effect.result)).toMatchObject({ _tag: "Failure" });
      let failedSession = yield* PubSub.take(events);
      while (failedSession.type !== "opened") failedSession = yield* PubSub.take(events);
      // A failed launch must not leave a session a viewer can relaunch past the budget.
      expect((yield* manager.list({ threadId: scope.thread.threadId })).sessions).toHaveLength(7);
      contextFailure = null;
      pageSetupFailure = new Error("Target page, context or browser has been closed");
      expect(yield* open.pipe(Effect.result)).toMatchObject({ _tag: "Failure" });
      pageSetupFailure = null;
      expect(contexts.at(-1)!.close).toHaveBeenCalled();
      expect(contexts.at(-1)!.page.isClosed()).toBe(true);
      expect((yield* manager.list({ threadId: scope.thread.threadId })).sessions).toHaveLength(7);
      expect((yield* open).available).toBe(true);
      expect(yield* open.pipe(Effect.flip)).toMatchObject({ reason: "tabLimit" });
      expect(
        yield* broker
          .invoke<PreviewAutomationStatus>({
            scope,
            tabId: PreviewTabId.make(failedSession.tabId),
            operation: "open",
            input: { show: false },
          })
          .pipe(Effect.flip),
      ).toMatchObject({ _tag: "PreviewAutomationTabNotFoundError" });
      const browser = yield* ServerBrowser.ServerBrowser;
      expect(
        yield* browser.attachViewer(viewerInput(failedSession.tabId, false)).pipe(Effect.flip),
      ).toMatchObject({ _tag: "ServerBrowserTabNotFoundError" });
      yield* broker.invoke({ scope, tabId, operation: "close", input: {} });
      expect((yield* open).available).toBe(true);
      const status = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        operation: "status",
        input: {},
      });
      expect(status.tabs).toHaveLength(8);
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("a full server takes back the slot of the longest idle agent tab nobody views", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const broker = yield* Broker.PreviewAutomationBroker;
      const manager = yield* Manager.PreviewManager;
      yield* ServerBrowser.ServerBrowser;
      yield* Effect.yieldNow;
      const now = vi.spyOn(Date, "now").mockReturnValue(0);
      yield* Effect.addFinalizer(() => Effect.sync(() => now.mockRestore()));
      const open = (providerSessionId: string) => {
        desktopRendersNext = true;
        return broker.invoke<PreviewAutomationStatus>({
          scope: asSession(providerSessionId),
          operation: "open",
          input: { reuseExistingTab: false, open: false },
        });
      };
      const opened: Array<string> = [];
      for (let index = 0; index < 32; index++) {
        now.mockReturnValue(index);
        opened.push((yield* open(`agent-${Math.floor(index / 8)}`)).tabId!);
      }

      now.mockReturnValue(100);
      yield* broker.invoke<PreviewAutomationStatus>({
        scope: asSession("agent-observer"),
        operation: "status",
        tabId: PreviewTabId.make(opened[0]!),
        input: {},
      });

      now.mockReturnValue(29 * 60 * 1000);
      expect(yield* open("agent-new").pipe(Effect.flip)).toMatchObject({ reason: "tabLimit" });
      expect(releasedDesktopTabs).toEqual([]);

      now.mockReturnValue(31 * 60 * 1000);
      expect(yield* open("agent-3").pipe(Effect.flip)).toMatchObject({ reason: "tabLimit" });
      expect(releasedDesktopTabs).toEqual([]);
      opened.forEach(showDesktopTab);
      expect(yield* open("agent-new").pipe(Effect.flip)).toMatchObject({ reason: "tabLimit" });
      expect(releasedDesktopTabs).toEqual([]);
      shownDesktopTabs.clear();
      showDesktopTab(requirePresent(opened[1]));
      const firstClosingPage = requirePresent(desktopConnections[2]).context.page;
      firstClosingPage.beforeUnload = "listen";
      const events = yield* manager.subscribeEvents;
      const releases = yield* Queue.unbounded<string>();
      const recordRelease = (tabId: string) => Queue.offerUnsafe(releases, tabId);
      desktopDetaches.on("release", recordRelease);
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => desktopDetaches.off("release", recordRelease)),
      );
      const fresh = yield* open("agent-new");
      expect(fresh.tabId).toBeDefined();
      expect(yield* Queue.take(releases)).toBe(opened[2]);
      expect(firstClosingPage.unloadEvents).toEqual([
        "beforeunload",
        "pagehide",
        "visibilitychange",
      ]);
      yield* Stream.fromSubscription(events).pipe(
        Stream.filter((event) => event.type === "closed" && event.tabId === opened[2]),
        Stream.runHead,
      );
      expect(releasedDesktopTabs).toEqual([opened[2]]);
      const { sessions } = yield* manager.list({ threadId: scope.thread.threadId });
      expect(sessions.map((session) => session.tabId).toSorted()).toEqual(
        [...opened.filter((tabId) => tabId !== opened[2]), fresh.tabId!].toSorted(),
      );

      const closingPage = requirePresent(desktopConnections[3]).context.page;
      closingPage.beforeUnload = "listen";
      closingPage.unloadGate = Promise.withResolvers<void>();
      const closeRequests = yield* Queue.unbounded<void>();
      const close = manager.close;
      const closeSpy = vi
        .spyOn(manager, "close")
        .mockImplementation((input) =>
          Queue.offer(closeRequests, undefined).pipe(Effect.andThen(close(input))),
        );
      yield* Effect.addFinalizer(() => Effect.sync(() => closeSpy.mockRestore()));
      const firstOpen = yield* open("agent-concurrent").pipe(Effect.forkScoped);
      yield* Queue.take(closeRequests);
      yield* Effect.promise(() => closingPage.pagehideWatched.promise);
      const secondOpen = yield* open("agent-concurrent").pipe(Effect.forkScoped);
      yield* Queue.take(closeRequests);
      closingPage.unloadGate.resolve();
      const concurrent = yield* Effect.all([Fiber.join(firstOpen), Fiber.join(secondOpen)]);
      expect(concurrent.every((status) => status.available)).toBe(true);
      const remaining = (yield* manager.list({ threadId: scope.thread.threadId })).sessions;
      expect(remaining).toHaveLength(32);
      const closedBeforeReturn = yield* Deferred.make<void>();
      const finishClose = yield* Deferred.make<void>();
      let heldClose = false;
      closeSpy.mockImplementation((input) => {
        const hold = !heldClose;
        heldClose = true;
        return close(input).pipe(
          Effect.andThen(
            hold
              ? Deferred.succeed(closedBeforeReturn, undefined).pipe(
                  Effect.andThen(Deferred.await(finishClose)),
                )
              : Effect.void,
          ),
        );
      });
      const reclaimingOpen = yield* open("agent-reclaiming").pipe(Effect.forkScoped);
      yield* Deferred.await(closedBeforeReturn);
      const takingFreedSlot = yield* open("agent-taking-free-slot");
      expect(takingFreedSlot.available).toBe(true);
      yield* Deferred.succeed(finishClose, undefined);
      expect((yield* Fiber.join(reclaimingOpen)).available).toBe(true);
      expect((yield* manager.list({ threadId: scope.thread.threadId })).sessions).toHaveLength(32);
      expect(remaining.some((session) => session.tabId === opened[3])).toBe(false);
      expect(remaining.some((session) => session.tabId === opened[4])).toBe(false);
    }),
  ).pipe(Effect.provide(layer)),
);

const certificateError = {
  url: "https://device.local/",
  code: -202,
  description: "ERR_CERT_AUTHORITY_INVALID",
};
const dataUrl = `data:text/html,${"PAYLOAD".repeat(300)}`;

it.effect("reports why a page failed to load while the tab shows the error page", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { broker, tabId } = yield* ready;
      const page = contexts[0]!.page;
      const request = {
        url: () => certificateError.url,
        method: () => "GET",
        isNavigationRequest: () => true,
        frame: () => page,
        failure: () => ({ errorText: "net::ERR_CERT_AUTHORITY_INVALID" }),
      };
      const status = () =>
        broker.invoke<PreviewAutomationStatus>({ scope, tabId, operation: "status", input: {} });
      const snapshot = () =>
        broker.invoke<PreviewAutomationSnapshot>({
          scope,
          tabId,
          operation: "snapshot",
          input: {},
        });
      expect(yield* status()).not.toHaveProperty("loadError");
      expect(yield* snapshot()).not.toHaveProperty("loadError");
      page.emit("request", request);
      page.emit("requestfailed", request);
      page.url = () => "chrome-error://chromewebdata/";
      expect(yield* status()).toMatchObject({
        url: certificateError.url,
        loadError: certificateError,
      });
      expect(yield* snapshot()).toMatchObject({
        url: certificateError.url,
        loadError: certificateError,
      });

      const subframeRequest = {
        ...request,
        url: () => "https://frame.local/",
        frame: () => ({}),
      };
      page.emit("request", subframeRequest);
      page.emit("requestfailed", subframeRequest);
      expect(yield* status()).toMatchObject({
        url: certificateError.url,
        loadError: certificateError,
      });

      page.emit("request", { ...request, url: () => "https://device.local/login" });
      expect(yield* status()).not.toHaveProperty("loadError");
      expect(yield* snapshot()).not.toHaveProperty("loadError");

      const dataRequest = { ...request, url: () => dataUrl };
      page.emit("request", dataRequest);
      page.emit("requestfailed", dataRequest);
      expect((yield* status()).loadError?.url).toBe("data:text/html,…");
      initialNavigation = async () => {
        page.emit("request", request);
        page.emit("requestfailed", request);
      };
      const error = yield* broker
        .invoke<PreviewAutomationStatus>({
          scope,
          tabId,
          operation: "navigate",
          input: { url: certificateError.url },
        })
        .pipe(Effect.flip);
      expect(error).toMatchObject({
        _tag: "PreviewAutomationExecutionError",
        reason: `Navigation to ${certificateError.url} failed: ${certificateError.description}`,
      });
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("preview_open rejects a desktop navigation that failed before automation attached", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { broker, tabId } = yield* ready;
      const manager = yield* Manager.PreviewManager;
      const channel = yield* DesktopChannel.DesktopBrowserChannel;
      desktopRendersNext = true;
      desktopPageUrl = "chrome-error://chromewebdata/";
      const failure = {
        ...certificateError,
        url: "https://user:secret@device.local/?token=private#fragment",
      };
      using _failure = vi.spyOn(channel, "loadFailure").mockReturnValue(failure);
      const error = yield* broker
        .invoke<PreviewAutomationStatus>({
          scope,
          operation: "open",
          input: { url: failure.url, reuseExistingTab: false, open: false },
        })
        .pipe(Effect.flip);
      expect(error).toMatchObject({
        _tag: "PreviewAutomationExecutionError",
        reason: `Navigation to ${certificateError.url} failed: ${certificateError.description}`,
      });
      expect(JSON.stringify(error)).not.toMatch(/secret|private|fragment/);
      const { sessions } = yield* manager.list({ threadId: scope.thread.threadId });
      expect(sessions.map((session) => session.tabId)).toEqual([tabId]);
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("[control:sync-fix-50640] reports success for a popup already loaded at adoption", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const browser = yield* ServerBrowser.ServerBrowser;
      const manager = yield* Manager.PreviewManager;
      const opened = yield* manager.open({ threadId: scope.thread.threadId, runtime: "server" });
      const viewer = yield* browser.attachViewer(viewerInput(opened.tabId, true));
      yield* viewer.input({ type: "takeControl" });
      const url = "http://localhost:5173/popup";
      const popup = makeContext(undefined, url).page;
      requirePresent(contexts[0]).page.emit("popup", popup);
      let message = yield* Queue.take(viewer.output);
      while (message._tag !== "popup") message = yield* Queue.take(viewer.output);
      const { sessions } = yield* manager.list({ threadId: scope.thread.threadId });
      expect(sessions.find((session) => session.tabId === message.tabId)?.navStatus).toEqual({
        _tag: "Success",
        title: "test page",
        url,
      });
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("[control:sync-fix-50431-owner] a popup opens in its opener's appearance", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const browser = yield* ServerBrowser.ServerBrowser;
      const manager = yield* Manager.PreviewManager;
      const opened = yield* manager.open({
        threadId: scope.thread.threadId,
        runtime: "server",
        colorScheme: "dark",
      });
      yield* browser.attachViewer(viewerInput(opened.tabId, true));
      const events = yield* manager.subscribeEvents;
      requirePresent(contexts[0]).page.emit("popup", makeContext().page);
      let event = yield* PubSub.take(events);
      while (event.type !== "opened") event = yield* PubSub.take(events);
      expect(event.snapshot.colorScheme).toBe("dark");
      expect(event.snapshot.openerTabId).toBe(opened.tabId);
    }),
  ).pipe(Effect.provide(layer)),
);

it.live(
  "[control:int-browser-title] a page's title change without navigation reaches its session",
  () =>
    Effect.gen(function* () {
      const native = yield* Effect.acquireRelease(
        Effect.promise(() => chromium.launch({ headless: true })),
        (browser) => Effect.promise(() => browser.close()),
      );
      const context = yield* Effect.promise(() => native.newContext());
      yield* Effect.promise(() =>
        context.route("**/*", (route) =>
          route.fulfill({ contentType: "text/html", body: "<title>Original</title>" }),
        ),
      );
      let watched = Promise.withResolvers<void>();
      const newSession = context.newCDPSession.bind(context);
      vi.spyOn(context, "newCDPSession").mockImplementation(async (page) => {
        const cdp = await newSession(page);
        const send = cdp.send.bind(cdp);
        vi.spyOn(cdp, "send").mockImplementation((...args) => {
          const result = send(...args);
          if (
            args[0] === "Runtime.evaluate" &&
            args[1] &&
            "expression" in args[1] &&
            args[1].expression.includes("__cocodePreviewTitleChanged")
          ) {
            const ready = watched;
            void result.then(
              () => ready.resolve(),
              (error: unknown) => ready.reject(error),
            );
            void ready.promise.catch(() => undefined);
          }
          return result;
        });
        return cdp;
      });
      realContextOverride = context;
      yield* Effect.gen(function* () {
        const { broker, tabId } = yield* ready;
        const manager = yield* Manager.PreviewManager;
        const events = yield* manager.subscribeEvents;
        yield* broker.invoke({
          scope,
          tabId,
          operation: "navigate",
          input: { url: "https://fixture.test/" },
        });
        const successes: Array<{ title: string; url: string; back: boolean; forward: boolean }> =
          [];
        const navigatedTo = Effect.fn(function* (title: string) {
          for (;;) {
            const event = yield* PubSub.take(events);
            if (event.type !== "navigated") continue;
            const { navStatus } = event.snapshot;
            if (navStatus._tag === "Success") {
              successes.push({
                title: navStatus.title,
                url: navStatus.url,
                back: event.snapshot.canGoBack,
                forward: event.snapshot.canGoForward,
              });
              if (navStatus.title === title) return navStatus;
            }
          }
        });
        expect((yield* navigatedTo("Original"))._tag).toBe("Success");
        const page = requirePresent(context.pages()[0]);
        yield* Effect.promise(() => watched.promise);
        watched = Promise.withResolvers<void>();
        yield* Effect.promise(() =>
          page.evaluate("document.head.replaceWith(document.head.cloneNode(true))"),
        );
        for (const title of ["Replaced", "Updated", "Final"]) {
          if (title === "Final")
            yield* Effect.promise(() =>
              page.evaluate(
                "document.documentElement.replaceWith(document.documentElement.cloneNode(true))",
              ),
            );
          yield* Effect.promise(() =>
            page.evaluate(
              `document.title = ${JSON.stringify(title)}; ${title === "Updated" ? "history.pushState({}, '', '/next')" : ""}`,
            ),
          );
          expect(yield* navigatedTo(title)).toEqual({
            _tag: "Success",
            url: title === "Replaced" ? "https://fixture.test/" : "https://fixture.test/next",
            title,
          });
          yield* Effect.promise(() => watched.promise);
          watched = Promise.withResolvers<void>();
        }
        expect(successes.filter(({ title }) => title === "Updated")).toEqual([
          { title: "Updated", url: "https://fixture.test/next", back: true, forward: false },
        ]);
        yield* Effect.promise(() =>
          context.route("**/drawing.svg", (route) =>
            route.fulfill({
              contentType: "image/svg+xml",
              body: '<svg xmlns="http://www.w3.org/2000/svg"><title>Drawing</title></svg>',
            }),
          ),
        );
        yield* Effect.promise(() => page.goto("https://fixture.test/drawing.svg"));
        yield* navigatedTo("Drawing");
        yield* Effect.promise(() => watched.promise);
        yield* Effect.promise(() =>
          page.evaluate("document.querySelector('title').textContent = 'Renamed drawing'"),
        );
        expect(yield* navigatedTo("Renamed drawing")).toEqual({
          _tag: "Success",
          url: "https://fixture.test/drawing.svg",
          title: "Renamed drawing",
        });
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.scoped),
);

it.effect(
  "[control:b04-server-cli] manages per-profile MV3 extensions, restarts without wiping storage, preserves on clear, removes on profile delete, and enforces ManagedPolicy",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "cocode-srv-ext-" });
      const extDir = path.join(tempDir, "sample-ext");
      yield* fs.makeDirectory(extDir, { recursive: true });
      yield* fs.writeFileString(
        path.join(extDir, "manifest.json"),
        JSON.stringify({
          manifest_version: 3,
          name: "Server Helper",
          version: "1.0.0",
          permissions: ["storage"],
        }),
      );

      yield* Effect.gen(function* () {
        const browser = yield* ServerBrowser.ServerBrowser;
        const staged = yield* browser.stageExtension({
          profileId: "work",
          source: { kind: "unpacked", directoryPath: extDir },
        });
        expect(staged.name).toBe("Server Helper");

        const installed = yield* browser.installExtension({
          profileId: "work",
          stagingToken: staged.stagingToken,
        });
        expect(installed.enabled).toBe(true);
        expect(restartedProfiles).toEqual(["work"]);
        expect(clearedProfiles).toEqual([]);

        yield* browser.clearProfile("work");
        expect(clearedProfiles).toEqual(["work"]);
        expect((yield* browser.listExtensions({ profileId: "work" })).extensions).toHaveLength(1);

        const disabled = yield* browser.setExtensionEnabled({
          profileId: "work",
          extensionId: installed.extensionId,
          enabled: false,
        });
        expect(disabled.enabled).toBe(false);
        expect(restartedProfiles).toEqual(["work", "work"]);

        yield* browser.clearProfile("work", { removeExtensions: true });
        expect((yield* browser.listExtensions({ profileId: "work" })).extensions).toEqual([]);
      }).pipe(Effect.provide(layer));

      const deniedLayer = ServerBrowser.layer.pipe(
        Layer.provide(
          Layer.effect(
            ManagedPolicy.ManagedPolicy,
            ManagedPolicy.fromDocument("/etc/cocode/policy.json", {
              schemaVersion: 1,
              organization: "Example Corp",
              limits: { browserExtensions: false },
            }),
          ),
        ),
        Layer.provideMerge(dependencies),
      );
      const deniedErr = yield* Effect.gen(function* () {
        const browser = yield* ServerBrowser.ServerBrowser;
        return yield* browser
          .stageExtension({
            profileId: "work",
            source: { kind: "unpacked", directoryPath: extDir },
          })
          .pipe(Effect.flip);
      }).pipe(Effect.provide(deniedLayer));
      expect(deniedErr.reason).toBe("policy-denied");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect(
  "preserves open tab sessions across threads and reconnects viewers when extension changes restart a profile",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "cocode-srv-ext-restart-" });
      const extDir = path.join(tempDir, "sample-ext");
      yield* fs.makeDirectory(extDir, { recursive: true });
      yield* fs.writeFileString(
        path.join(extDir, "manifest.json"),
        JSON.stringify({
          manifest_version: 3,
          name: "Restart Preserver",
          version: "1.0.0",
          permissions: ["storage"],
        }),
      );

      yield* Effect.gen(function* () {
        const browser = yield* ServerBrowser.ServerBrowser;
        const manager = yield* Manager.PreviewManager;
        const threadOne = scope.thread.threadId;
        const threadTwo = ThreadId.make("thread-ext-2");
        const threadOther = ThreadId.make("thread-ext-other");

        const tabOne = yield* browser.openPreview({
          threadId: threadOne,
          runtime: "server",
          profileId: "work",
          url: "https://app-one.test/dashboard",
        });
        const tabTwo = yield* browser.openPreview({
          threadId: threadTwo,
          runtime: "server",
          profileId: "work",
          url: "https://app-two.test/settings",
        });
        const tabOther = yield* browser.openPreview({
          threadId: threadOther,
          runtime: "server",
          profileId: "default",
          url: "https://other.test/",
        });

        const viewer = yield* browser.attachViewer(viewerInput(tabOne.tabId, true));
        yield* browser.attachViewer({
          ...viewerInput(tabTwo.tabId, true),
          threadId: threadTwo,
        });
        yield* browser.attachViewer({
          ...viewerInput(tabOther.tabId, true),
          threadId: threadOther,
        });
        yield* Queue.takeAll(viewer.output);

        const otherOriginalContext = contexts[2]!;
        expect(otherOriginalContext.page.isClosed()).toBe(false);

        const staged = yield* browser.stageExtension({
          profileId: "work",
          source: { kind: "unpacked", directoryPath: extDir },
        });
        const installed = yield* browser.installExtension({
          profileId: "work",
          stagingToken: staged.stagingToken,
        });

        const threadOneSessions = (yield* manager.list({ threadId: threadOne })).sessions;
        const threadTwoSessions = (yield* manager.list({ threadId: threadTwo })).sessions;
        expect(threadOneSessions.map((session) => session.tabId)).toEqual([tabOne.tabId]);
        expect(threadTwoSessions.map((session) => session.tabId)).toEqual([tabTwo.tabId]);

        const viewerMessages = yield* Queue.takeAll(viewer.output);
        expect(viewerMessages).toContainEqual({ _tag: "reconnect" });
        expect(viewerMessages).not.toContainEqual({ _tag: "gone" });

        const reopenedContexts = contexts.slice(3);
        expect(reopenedContexts).toHaveLength(2);
        expect(reopenedContexts.map((ctx) => ctx.page.url()).sort()).toEqual([
          "https://app-one.test/dashboard",
          "https://app-two.test/settings",
        ]);
        expect(otherOriginalContext.page.isClosed()).toBe(false);

        yield* browser.setExtensionEnabled({
          profileId: "work",
          extensionId: installed.extensionId,
          enabled: false,
        });
        expect((yield* manager.list({ threadId: threadOne })).sessions.map((s) => s.tabId)).toEqual(
          [tabOne.tabId],
        );
        expect((yield* manager.list({ threadId: threadTwo })).sessions.map((s) => s.tabId)).toEqual(
          [tabTwo.tabId],
        );
        expect(
          contexts
            .slice(5)
            .map((ctx) => ctx.page.url())
            .sort(),
        ).toEqual(["https://app-one.test/dashboard", "https://app-two.test/settings"]);

        // Re-enable, then Hard Stop: preserves per-extension enabled flag while suspending runtime and blocking triggers.
        yield* browser.setExtensionEnabled({
          profileId: "work",
          extensionId: installed.extensionId,
          enabled: true,
        });
        const hardStopped = yield* browser.setExtensionsSuspended({
          profileId: "work",
          suspended: true,
        });
        expect(hardStopped.suspended).toBe(true);
        expect(hardStopped.extensions[0]?.enabled).toBe(true);

        const suspendedTriggerErr = yield* browser
          .triggerExtensionAction({
            threadId: threadOne,
            tabId: tabOne.tabId,
            extensionId: installed.extensionId,
          })
          .pipe(Effect.flip);
        expect(suspendedTriggerErr.reason).toBe("suspended");

        const resumed = yield* browser.setExtensionsSuspended({
          profileId: "work",
          suspended: false,
        });
        expect(resumed.suspended).toBe(false);
        expect(resumed.extensions[0]?.enabled).toBe(true);
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect(
  "associates extension-created tabs with the triggering thread, adopts startup/concurrent extension pages, and excludes extension tabs from automation open",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "cocode-srv-ext-routing-" });
      const extDir = path.join(tempDir, "vault-ext");
      yield* fs.makeDirectory(extDir, { recursive: true });
      yield* fs.writeFileString(
        path.join(extDir, "manifest.json"),
        JSON.stringify({
          manifest_version: 3,
          name: "Vault Helper",
          version: "1.0.0",
          permissions: ["storage", "tabs"],
          options_page: "options.html",
        }),
      );

      yield* Effect.gen(function* () {
        const browser = yield* ServerBrowser.ServerBrowser;
        const manager = yield* Manager.PreviewManager;
        const broker = yield* Broker.PreviewAutomationBroker;
        const threadOne = scope.thread.threadId;
        const threadTwo = ThreadId.make("thread-ext-routing-2");

        const staged = yield* browser.stageExtension({
          profileId: "work",
          source: { kind: "unpacked", directoryPath: extDir },
        });
        const installed = yield* browser.installExtension({
          profileId: "work",
          stagingToken: staged.stagingToken,
        });
        const extOrigin = `chrome-extension://${installed.extensionId}`;

        // S6: A verified extension startup page already present at persistent context launch is
        // queued until the first host tab exists, a verified onboarding page arriving between
        // newManagedPage() and tabs.set() is also queued, and a concurrent extension page emitted
        // during newManagedPage() is matched by identity rather than swallowed.
        const eventsSub = yield* manager.subscribeEvents;
        const startupOnboardingPage = makeContext(undefined, `${extOrigin}/onboarding.html`).page;
        nextStartupPages.push(startupOnboardingPage);

        const tabOne = yield* browser.openPreview({
          threadId: threadOne,
          runtime: "server",
          profileId: "work",
          url: "https://thread-one.test/login",
        });
        const startupAdopted = yield* Stream.fromSubscription(eventsSub).pipe(
          Stream.filter(
            (event) =>
              event.type === "opened" &&
              event.threadId === threadOne &&
              event.snapshot.openerTabId === tabOne.tabId,
          ),
          Stream.take(1),
          Stream.runCollect,
        );
        expect(startupAdopted.length).toBe(1);
        expect(startupOnboardingPage.isClosed()).toBe(false);

        // S6: Verify a page emitted AFTER newManagedPage() resolves and BEFORE tabs.set() is queued
        // and adopted once the first host tab registers.
        const freshProfile = "work-mid-setup";
        const stagedFresh = yield* browser.stageExtension({
          profileId: freshProfile,
          source: { kind: "unpacked", directoryPath: extDir },
        });
        const installedFresh = yield* browser.installExtension({
          profileId: freshProfile,
          stagingToken: stagedFresh.stagingToken,
        });
        const freshExtOrigin = `chrome-extension://${installedFresh.extensionId}`;
        const midSetupOnboardingPage = makeContext(
          undefined,
          `${freshExtOrigin}/mid-setup.html`,
        ).page;
        nextPersistentContextHook = (ctx) => {
          const origSetViewport = ctx.page.setViewportSize;
          ctx.page.setViewportSize = vi.fn(async (size) => {
            midSetupOnboardingPage.context = () => ctx as never;
            ctx.emit("page", midSetupOnboardingPage);
            return origSetViewport(size);
          });
        };
        const freshThread = ThreadId.make("thread-ext-mid-setup");
        const freshTab = yield* browser.openPreview({
          threadId: freshThread,
          runtime: "server",
          profileId: freshProfile,
          url: "https://fresh-profile.test/",
        });
        const midSetupAdopted = yield* Stream.fromSubscription(eventsSub).pipe(
          Stream.filter(
            (event) =>
              event.type === "opened" &&
              event.threadId === freshThread &&
              event.snapshot.openerTabId === freshTab.tabId,
          ),
          Stream.take(1),
          Stream.runCollect,
        );
        expect(midSetupAdopted.length).toBe(1);
        expect(midSetupOnboardingPage.isClosed()).toBe(false);

        // S6: If first-tab setup fails while a startup onboarding page is still verifying,
        // rechecking pending hosts closes the orphan instead of queueing it for another thread.
        const failProfile = "work-setup-fail";
        const stagedFail = yield* browser.stageExtension({
          profileId: failProfile,
          source: { kind: "unpacked", directoryPath: extDir },
        });
        const installedFail = yield* browser.installExtension({
          profileId: failProfile,
          stagingToken: stagedFail.stagingToken,
        });
        const orphanOnboardingPage = makeContext(undefined, "about:blank").page;
        const orphanVerifyStarted = Promise.withResolvers<void>();
        const orphanVerifyGate = Promise.withResolvers<void>();
        orphanOnboardingPage.waitForLoadState.mockImplementationOnce(async () => {
          orphanVerifyStarted.resolve();
          await orphanVerifyGate.promise;
          orphanOnboardingPage.commit(
            `chrome-extension://${installedFail.extensionId}/orphan.html`,
          );
        });
        nextStartupPages.push(orphanOnboardingPage);
        pageSetupFailure = new Error("cdp attach failed");
        const failThread = ThreadId.make("thread-ext-fail");
        const openedFail = yield* browser.openPreview({
          threadId: failThread,
          runtime: "server",
          profileId: failProfile,
          url: "https://fail-profile.test/",
        });
        const failExit = yield* Effect.exit(
          browser.attachViewer({
            ...viewerInput(openedFail.tabId, true),
            threadId: failThread,
          }),
        );
        pageSetupFailure = null;
        expect(Exit.isFailure(failExit)).toBe(true);
        yield* Effect.promise(() => orphanVerifyStarted.promise);

        // Thread B opens the same profile BEFORE Setup A's orphan finishes verification:
        // Setup A's invalidated epoch ensures the orphan closes instead of adopting into Thread B.
        const threadB = ThreadId.make("thread-ext-after-fail");
        const tabB = yield* browser.openPreview({
          threadId: threadB,
          runtime: "server",
          profileId: failProfile,
          url: "https://thread-b.test/",
        });
        orphanVerifyGate.resolve();
        yield* Effect.promise(
          () =>
            new Promise<void>((resolve) => {
              if (orphanOnboardingPage.isClosed()) return resolve();
              orphanOnboardingPage.once("close", () => resolve());
            }),
        );
        expect(orphanOnboardingPage.isClosed()).toBe(true);
        expect((yield* manager.list({ threadId: threadB })).sessions.map((s) => s.tabId)).toEqual([
          tabB.tabId,
        ]);

        // S12: Revalidate actionability inside the serialized options queue so releasing an
        // agent-owned tab while queued fails with agent-controlled instead of opening options.
        const agentTab = yield* manager.open({
          threadId: threadB,
          runtime: "server",
          profileId: failProfile,
          automationOwner: "agent-a",
          url: "https://agent-owned.test/",
        });
        const agentViewer = yield* browser.attachViewer({
          ...viewerInput(agentTab.tabId, true),
          threadId: threadB,
        });
        yield* agentViewer.input({ type: "takeControl" });
        const queueHold = Promise.withResolvers<void>();
        const queueStarted = Promise.withResolvers<void>();
        const tabBContext = contexts.find((ctx) => ctx.page.url() === "https://thread-b.test/")!;
        tabBContext.page.goto.mockImplementationOnce(async (next: string) => {
          queueStarted.resolve();
          await queueHold.promise;
          tabBContext.page.commit(next);
        });
        const firstOptionsFiber = yield* Effect.forkChild(
          browser.openExtensionOptions({
            threadId: threadB,
            tabId: tabB.tabId,
            extensionId: installedFail.extensionId,
          }),
        );
        yield* Effect.promise(() => queueStarted.promise);
        const queuedAgentOptionsFiber = yield* Effect.forkChild(
          browser
            .openExtensionOptions({
              threadId: threadB,
              tabId: agentTab.tabId,
              extensionId: installedFail.extensionId,
            })
            .pipe(Effect.flip),
        );
        yield* Effect.yieldNow;
        yield* agentViewer.input({ type: "releaseControl" });
        queueHold.resolve();
        yield* Fiber.join(firstOptionsFiber);
        const queuedErr = yield* Fiber.join(queuedAgentOptionsFiber);
        expect(queuedErr.reason).toBe("agent-controlled");

        // S12: Releasing human control during the extension-store read itself is also rejected
        // by the post-read live tab & control recheck.
        yield* agentViewer.input({ type: "takeControl" });
        const fsService = yield* FileSystem.FileSystem;
        const origReadFileString = fsService.readFileString.bind(fsService);
        let registryReads = 0;
        const readSpy = vi
          .spyOn(fsService, "readFileString")
          .mockImplementation((filePath: string, encoding?: string) => {
            if (filePath.endsWith("registry.json")) {
              registryReads += 1;
              if (registryReads === 2) {
                return Effect.gen(function* () {
                  const content = yield* origReadFileString(filePath, encoding);
                  yield* agentViewer.input({ type: "releaseControl" });
                  return content;
                });
              }
            }
            return origReadFileString(filePath, encoding);
          });
        try {
          const midReadErr = yield* browser
            .openExtensionOptions({
              threadId: threadB,
              tabId: agentTab.tabId,
              extensionId: installedFail.extensionId,
            })
            .pipe(Effect.flip);
          expect(midReadErr.reason).toBe("agent-controlled");
          expect(registryReads).toBe(2);
        } finally {
          readSpy.mockRestore();
        }

        const tabOneContext = contexts[0]!;
        const concurrentExtPage = makeContext(undefined, `${extOrigin}/welcome.html`).page;
        concurrentExtPage.context = () => tabOneContext as never;
        const origNewPage = tabOneContext.newPage.bind(tabOneContext);
        tabOneContext.newPage = async () => {
          tabOneContext.emit("page", concurrentExtPage);
          return origNewPage();
        };

        // Open tabTwo on threadTwo AFTER tabOne so threadTwo has a newer createdAt/usedAt.
        const tabTwo = yield* browser.openPreview({
          threadId: threadTwo,
          runtime: "server",
          profileId: "work",
          url: "https://thread-two.test/other",
        });
        expect(tabTwo.tabId).toBeTruthy();

        // S5: Human triggers openExtensionOptions on threadOne's tabOne; even though threadTwo's
        // tabTwo was created more recently, subsequent extension-created pages belong to threadOne.
        yield* browser.openExtensionOptions({
          threadId: threadOne,
          tabId: tabOne.tabId,
          extensionId: installed.extensionId,
        });

        // S5: Arrival-time capture preserves Thread 1 ownership even if Thread 2 triggers an
        // extension action while Thread 1's new page is still awaiting load.
        const createdLoginPage = makeContext(undefined, "about:blank").page;
        const loginLoadGate = Promise.withResolvers<void>();
        createdLoginPage.waitForLoadState.mockImplementationOnce(async () => {
          await loginLoadGate.promise;
          createdLoginPage.commit("https://vault.example/unlock");
        });
        createdLoginPage.context = () => tabOneContext as never;
        tabOneContext.emit("page", createdLoginPage);
        yield* browser.openExtensionOptions({
          threadId: threadTwo,
          tabId: tabTwo.tabId,
          extensionId: installed.extensionId,
        });
        loginLoadGate.resolve();

        const adoptedOpened = yield* Stream.fromSubscription(eventsSub).pipe(
          Stream.filter(
            (event) =>
              event.type === "opened" &&
              event.threadId === threadOne &&
              event.snapshot.openerTabId === tabOne.tabId,
          ),
          Stream.take(3),
          Stream.runCollect,
        );
        expect(adoptedOpened.length).toBe(3);
        const threadOneAfter = (yield* manager.list({ threadId: threadOne })).sessions;
        const threadTwoAfter = (yield* manager.list({ threadId: threadTwo })).sessions;
        const optionsTab = threadOneAfter.find(
          (session) => session.tabId !== tabOne.tabId && session.openerTabId === tabOne.tabId,
        );
        expect(optionsTab).toBeDefined();
        expect(threadTwoAfter.filter((s) => s.openerTabId === tabTwo.tabId)).toHaveLength(1);
        expect(
          threadTwoAfter.some(
            (s) =>
              (s.navStatus._tag === "Loading" || s.navStatus._tag === "Success") &&
              s.navStatus.url === "https://vault.example/unlock",
          ),
        ).toBe(false);
        expect(concurrentExtPage.isClosed()).toBe(false);
        expect(createdLoginPage.isClosed()).toBe(false);

        // S9: Automation open refuses to reuse or navigate an explicit extension tab ID.
        const openExtErr = yield* broker
          .invoke<PreviewAutomationStatus>({
            scope,
            operation: "open",
            tabId: optionsTab!.tabId,
            input: { url: "https://hijack.test/", reuseExistingTab: true, show: false },
          })
          .pipe(Effect.flip);
        expect(openExtErr._tag).toBe("PreviewAutomationTabNotFoundError");

        // S9: Implicit reuseExistingTab=true also skips extension tabs instead of reusing them.
        const implicitOpen = yield* broker.invoke<PreviewAutomationStatus>({
          scope,
          operation: "open",
          input: { url: "https://agent.test/", reuseExistingTab: true, show: false },
        });
        expect(implicitOpen.tabId).toBeTruthy();
        expect(implicitOpen.tabId).not.toBe(optionsTab!.tabId);
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("a desktop tab offers its newest viewer's size only while the setting is fill", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const browser = yield* ServerBrowser.ServerBrowser;
      yield* Effect.yieldNow;
      const first = yield* Scope.make();
      const { tabId, viewer } = yield* openDesktopViewer.pipe(Scope.provide(first));
      yield* viewer.input({ type: "resize", width: 1200, height: 900 });
      yield* viewer.input({
        type: "viewport",
        setting: { _tag: "freeform", width: 390, height: 844 },
      });
      yield* viewer.input({ type: "resize", width: 1000, height: 700 });
      yield* viewer.input({ type: "viewport", setting: { _tag: "fill" } });
      const second = yield* Scope.make();
      yield* browser.attachViewer(viewerInput(tabId, false)).pipe(Scope.provide(second));
      yield* Scope.close(second, Exit.void);
      yield* Scope.close(first, Exit.void);
      expect(desktopViewerSizes).toEqual(["1200x900", null, "1000x700", "1000x700", null]);
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("a desktop tab offers its viewer's size when the setting changes elsewhere", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const manager = yield* Manager.PreviewManager;
      yield* Effect.yieldNow;
      const { tabId, viewer } = yield* openDesktopViewer;
      yield* viewer.input({ type: "resize", width: 1200, height: 900 });
      const resize = (viewport: PreviewViewportSetting) =>
        Effect.gen(function* () {
          const offered = new Promise((resolve) => desktopViewerSizeOffers.once("offer", resolve));
          yield* manager.resize({ threadId: scope.thread.threadId, tabId, viewport });
          yield* Effect.promise(() => offered);
        });
      yield* resize({ _tag: "freeform", width: 390, height: 844 });
      yield* viewer.input({ type: "resize", width: 1000, height: 700 });
      yield* resize({ _tag: "fill" });
      expect(desktopViewerSizes).toEqual(["1200x900", null, "1000x700"]);
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("a desktop tab stops using a viewer's size once that viewer releases control", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { viewer } = yield* openDesktopViewer;
      yield* viewer.input({ type: "resize", width: 1200, height: 900 });
      yield* viewer.input({ type: "releaseControl" });
      expect(desktopViewerSizes).toEqual(["1200x900", null]);
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("a paused viewer releases held input and keeps its control and size", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { browser, broker, tabId } = yield* ready;
      const viewer = yield* browser.attachViewer(viewerInput(tabId, true));
      yield* viewer.input({ type: "takeControl" });
      yield* viewer.input({ type: "resize", width: 1000, height: 700 });
      yield* viewer.input({
        type: "mouse",
        action: "down",
        x: 40,
        y: 50,
        button: "left",
        buttons: 1,
      });
      yield* viewer.input({ type: "key", action: "down", key: "Shift", code: "ShiftLeft" });
      const context = requirePresent(contexts[0]);
      const session = requirePresent(context.sessions.at(-1));
      const dispatched = () =>
        session.send.mock.calls.flatMap(([method, input]) =>
          method.startsWith("Input.") ? [input] : [],
        );
      yield* Queue.clear(viewer.output);
      session.send.mockClear();

      yield* viewer.setPaused(true);
      expect(dispatched()).toEqual([
        { type: "keyUp", key: "Shift", code: "ShiftLeft" },
        { type: "mouseReleased", button: "left", x: 40, y: 50, buttons: 0, clickCount: 1 },
      ]);
      expect((yield* Queue.clear(viewer.output)).filter((item) => item._tag === "control")).toEqual(
        [],
      );
      expect(
        yield* broker
          .invoke<void>({ scope, tabId, operation: "press", input: { key: "Enter" } })
          .pipe(Effect.flip),
      ).toMatchObject({
        _tag: "PreviewAutomationControlInterruptedError",
        reason: "humanControl",
      });

      yield* viewer.setPaused(false);
      yield* viewer.input({
        type: "viewport",
        setting: { _tag: "freeform", width: 390, height: 844 },
      });
      yield* viewer.input({ type: "viewport", setting: { _tag: "fill" } });
      expect(context.page.viewportSize()).toEqual({ width: 1000, height: 700 });
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect(
  "a pending prompt keeps its dialogId across reconnects and the next prompt gets one",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { browser, broker, tabId } = yield* ready;
        const page = requirePresent(contexts[0]).page;
        const openPrompt = () =>
          page.emit("dialog", {
            type: () => "prompt",
            message: () => "Enter token",
            defaultValue: () => "initial",
            accept: async () => undefined,
            dismiss: async () => undefined,
          });
        const readDialogId = Effect.scoped(
          Effect.gen(function* () {
            const viewer = yield* browser.attachViewer(viewerInput(tabId, false));
            const control = yield* Stream.fromQueue(viewer.output).pipe(
              Stream.filter((item) => item._tag === "control"),
              Stream.runHead,
            );
            return requirePresent(Option.getOrThrow(control).dialog).dialogId;
          }),
        );

        openPrompt();
        const firstId = yield* readDialogId;
        expect(yield* readDialogId).toBe(firstId);

        yield* broker.invoke({ scope, tabId, operation: "dialog", input: { accept: false } });
        openPrompt();
        expect(yield* readDialogId).not.toBe(firstId);
      }),
    ).pipe(Effect.provide(layer)),
);

const makeJpeg = (width: number, height: number) => {
  const bytes = Buffer.alloc(17);
  bytes.writeUInt16BE(0xffd8, 0);
  bytes.writeUInt16BE(0xffc0, 2);
  bytes.writeUInt16BE(11, 4);
  bytes[6] = 8;
  bytes.writeUInt16BE(height, 7);
  bytes.writeUInt16BE(width, 9);
  bytes[11] = 1;
  bytes.writeUInt16BE(0xffd9, 15);
  return bytes.toString("base64");
};

const interceptViewerStills = (respond: {
  readonly capture: () => string;
  readonly shrink: () => Promise<string>;
}) => {
  const context = requirePresent(contexts[0]);
  const newCdpSession = context.newCDPSession.bind(context);
  context.newCDPSession = async (target) => {
    const cdp = await newCdpSession(target);
    const send = requirePresent(cdp.send.getMockImplementation());
    cdp.send.mockImplementation(async (method, input) => {
      if (
        method === "Page.captureScreenshot" &&
        Predicate.hasProperty(input, "format") &&
        input.format === "jpeg"
      ) {
        return { data: respond.capture() };
      }
      if (method === "Runtime.callFunctionOn") {
        return { result: { value: await respond.shrink() } };
      }
      return send(method, input);
    });
    return cdp;
  };
};

const nextFrame = (viewer: ServerBrowser.ServerBrowserViewer) =>
  Stream.fromQueue(viewer.output).pipe(
    Stream.filter((item) => item._tag === "frame"),
    Stream.runHead,
    Effect.map(Option.getOrThrow),
  );

it.effect("a stale settle still never replaces a newer live frame, and a crisp one follows", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { browser, tabId } = yield* ready;
      const staleShrink = Promise.withResolvers<string>();
      const staleShrinkStarted = Promise.withResolvers<void>();
      yield* Effect.addFinalizer(() => Effect.sync(() => staleShrink.resolve("")));
      const freshCrisp = makeJpeg(1280, 801);
      let captures = 0;
      interceptViewerStills({
        capture: () => makeJpeg(2560, 1600 + ++captures),
        shrink: () => {
          if (captures !== 2) return Promise.resolve(freshCrisp);
          staleShrinkStarted.resolve();
          return staleShrink.promise;
        },
      });
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date", "performance"] });
      yield* Effect.addFinalizer(() => Effect.sync(() => vi.useRealTimers()));
      const viewer = yield* browser.attachViewer({
        ...viewerInput(tabId, false),
        maxWidth: 1280,
        maxHeight: 800,
        quality: 70,
      });
      yield* nextFrame(viewer);
      yield* Queue.clear(viewer.output);
      const session = requirePresent(requirePresent(contexts[0]).sessions.at(-1));
      const stream = Effect.fnUntraced(function* (sessionId: number, label: string) {
        const data = Buffer.from(label).toString("base64");
        session.emit("Page.screencastFrame", { data, sessionId, metadata: {} });
        const frame = yield* nextFrame(viewer);
        yield* Effect.forkScoped(frame.ack);
        yield* Effect.promise(() => vi.advanceTimersByTimeAsync(40));
        return Buffer.from(frame.data).toString();
      });

      for (let frame = 1; frame <= 4; frame += 1) yield* stream(frame, `motion-${frame}`);
      yield* Effect.promise(() => vi.advanceTimersByTimeAsync(205));
      yield* Effect.promise(() => staleShrinkStarted.promise);
      expect(yield* stream(5, "newer-live-frame")).toBe("newer-live-frame");
      staleShrink.resolve(makeJpeg(1280, 800));
      yield* Effect.promise(() => vi.advanceTimersByTimeAsync(205));

      expect(Buffer.from((yield* nextFrame(viewer)).data).toString("base64")).toBe(freshCrisp);
      expect(captures).toBe(3);
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("a paused viewer gets no frames and still keeps an idle agent tab open", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const now = vi.spyOn(Date, "now").mockReturnValue(1_000);
      yield* Effect.addFinalizer(() => Effect.sync(() => now.mockRestore()));
      const { browser, broker, tabId } = yield* ready;
      const viewerScope = yield* Scope.fork(yield* Effect.scope);
      const viewer = yield* browser
        .attachViewer({ ...viewerInput(tabId, false), paused: true })
        .pipe(Scope.provide(viewerScope));
      const session = requirePresent(requirePresent(contexts[0]).sessions.at(-1));
      session.emit("Page.screencastFrame", {
        data: Buffer.from("paused").toString("base64"),
        sessionId: 1,
        metadata: {},
      });
      yield* broker.invoke({ scope, tabId, operation: "snapshot", input: {} });
      expect(session.send).toHaveBeenCalledWith("Page.screencastFrameAck", { sessionId: 1 });
      expect(session.send).not.toHaveBeenCalledWith("Page.startScreencast", expect.anything());
      expect((yield* Queue.clear(viewer.output)).filter((item) => item._tag === "frame")).toEqual(
        [],
      );

      now.mockReturnValue(31 * 60_000 + 1_000);
      yield* TestClock.adjust("2 minutes");
      const status = broker.invoke<PreviewAutomationStatus>({
        scope,
        tabId,
        operation: "status",
        input: {},
      });
      expect((yield* status).tabId).toBe(tabId);
      yield* viewer.setPaused(false);
      yield* nextFrame(viewer);

      yield* Scope.close(viewerScope, Exit.void);
      now.mockReturnValue(62 * 60_000 + 1_000);
      yield* TestClock.adjust("2 minutes");
      expect(
        yield* browser.attachViewer(viewerInput(tabId, false)).pipe(Effect.flip),
      ).toMatchObject({ _tag: "ServerBrowserTabNotFoundError" });
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("[control:sync-fix-52822-viewer] resizes the screencast without losing control", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { browser, tabId } = yield* ready;
      const viewer = yield* browser.attachViewer(viewerInput(tabId, true));
      yield* viewer.input({ type: "takeControl" });
      const viewerCdp = requirePresent(requirePresent(contexts[0]).sessions.at(-1));
      yield* Queue.clear(viewer.output);
      viewerCdp.send.mockClear();

      yield* viewer.setFrameCap(1920, 1200);
      expect(viewerCdp.send).toHaveBeenCalledWith(
        "Page.startScreencast",
        expect.objectContaining({ maxWidth: 1920, maxHeight: 1200 }),
      );
      expect(
        (yield* Queue.clear(viewer.output)).filter(
          (item) => item._tag === "control" && item.controller !== "you",
        ),
      ).toEqual([]);
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("[control:sync-fix-51570-stream] clears a dialog after the desktop answers", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { viewer, context, cdp } = yield* openDesktopViewer;
      context.page.emit("dialog", {
        type: () => "beforeunload",
        message: () => "",
        defaultValue: () => "",
        accept: async () => undefined,
        dismiss: async () => undefined,
      });
      expect(yield* Queue.clear(viewer.output)).toContainEqual(
        expect.objectContaining({
          _tag: "control",
          dialog: expect.objectContaining({ type: "beforeunload" }),
        }),
      );
      yield* Effect.promise(() => cdp.emitAsync("Page.javascriptDialogClosed"));
      expect(yield* Queue.clear(viewer.output)).toContainEqual(
        expect.objectContaining({ _tag: "control", dialog: null }),
      );
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("[control:sync-fix-48490] sends changed frames and acknowledges duplicates", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { browser, tabId } = yield* ready;
      const viewer = yield* browser.attachViewer(viewerInput(tabId, false));
      const session = requirePresent(requirePresent(contexts[0]).sessions.at(-1));
      yield* Stream.fromQueue(viewer.output).pipe(
        Stream.filter((item) => item._tag === "frame"),
        Stream.runHead,
      );
      yield* Queue.clear(viewer.output);
      session.send.mockClear();
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      yield* Effect.addFinalizer(() => Effect.sync(() => vi.useRealTimers()));

      const frameA = Buffer.from("frame-A").toString("base64");
      const frameB = Buffer.from("frame-B").toString("base64");
      session.emit("Page.screencastFrame", { data: frameA, sessionId: 1, metadata: {} });
      session.emit("Page.screencastFrame", { data: frameA, sessionId: 2, metadata: {} });
      session.emit("Page.screencastFrame", { data: frameB, sessionId: 3, metadata: {} });

      session.emit("Page.screencastFrame", { data: frameA, sessionId: 4, metadata: {} });
      const delivered = (yield* Queue.takeAll(viewer.output)).filter(
        (item) => item._tag === "frame",
      );
      expect(delivered.map((item) => item.data.toString())).toEqual([
        "frame-A",
        "frame-B",
        "frame-A",
      ]);
      for (const item of delivered) yield* Effect.forkScoped(item.ack);
      yield* Effect.promise(() => vi.advanceTimersByTimeAsync(100));
      const acknowledgements = session.send.mock.calls
        .filter(([method]) => method === "Page.screencastFrameAck")
        .map(([, payload]) => payload);
      expect(acknowledgements).toHaveLength(4);
      expect(acknowledgements).toEqual(
        expect.arrayContaining([
          { sessionId: 1 },
          { sessionId: 2 },
          { sessionId: 3 },
          { sessionId: 4 },
        ]),
      );
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect.skipIf(HostProcess.Platform.defaultValue() !== "linux")(
  "a page nobody watches stops painting until an agent or a viewer needs it",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const chromiumBrowser = yield* Effect.acquireRelease(
          Effect.promise(() => chromium.launch({ headless: true })),
          (launched) => Effect.promise(() => launched.close()),
        );
        const context = yield* Effect.promise(() => chromiumBrowser.newContext());
        realContextOverride = context;
        const now = vi.spyOn(Date, "now").mockReturnValue(0);
        yield* Effect.addFinalizer(() => Effect.sync(() => now.mockRestore()));
        const { browser, broker, tabId } = yield* ready;
        const page = requirePresent(context.pages()[0]);
        yield* Effect.promise(() =>
          page.setContent(`<button onclick="document.title += 'clicked'">Go</button><p>old</p>
          <select disabled><option>a<option>b</select>
          <script>
            const [news, choice] = document.querySelectorAll("p, select");
            let changes = 0;
            document.addEventListener("visibilitychange", async () => {
              const current = ++changes;
              choice.disabled = true;
              for (let frame = 1; !document.hidden && current === changes; frame++) {
                await new Promise(requestAnimationFrame);
                if (frame === 10) news.textContent = "new";
                if (frame === 60) choice.disabled = false;
              }
            });
          </script>`),
        );
        const becomes = (state: "hidden" | "visible") =>
          Effect.promise(() =>
            page.evaluate(`new Promise((resolve, reject) => {
            const check = () => document.visibilityState === "${state}" && resolve();
            document.addEventListener("visibilitychange", check);
            check();
            setTimeout(() => reject(new Error("The page is not ${state}.")), 5_000);
          })`),
          );
        const leaveAlone = Effect.gen(function* () {
          now.mockReturnValue(now() + 2 * 60_000);
          yield* TestClock.adjust("1 minute");
          yield* becomes("hidden");
        });
        yield* leaveAlone;

        // Many pages show their news some frames after their return, and an agent must see it.
        expect(
          yield* broker.invoke({
            scope,
            tabId,
            operation: "evaluate",
            input: { expression: `document.querySelector("p").textContent` },
          }),
        ).toBe("new");
        yield* leaveAlone;

        // This click expires while the page wakes up. Sent late, it would act twice after a retry.
        const click = { scope, tabId, operation: "click", input: { x: 20, y: 18 } } as const;
        yield* broker.invoke<void>({ ...click, timeoutMs: 250 }).pipe(Effect.flip);
        yield* leaveAlone;
        // Chromium never answers a click on a page that does not paint.
        yield* broker.invoke(click);
        expect(yield* Effect.promise(() => page.title())).toBe("clicked");
        yield* leaveAlone;

        // Its clock includes the wake-up, so it ends before the dropdown becomes active.
        const select = { locator: "select", values: ["b"] };
        yield* broker
          .invoke<void>({ scope, tabId, operation: "select", input: select, timeoutMs: 900 })
          .pipe(Effect.flip);
        yield* leaveAlone;

        const viewer = yield* browser.attachViewer(viewerInput(tabId, false));
        yield* becomes("visible");
        yield* viewer.setPaused(true);
        yield* leaveAlone;
        yield* viewer.setPaused(false);
        yield* becomes("visible");
        yield* viewer.setPaused(true);
        yield* leaveAlone;

        // This page never answers, so the wake-up takes its full 2 seconds. A navigation with next to
        // no time left would open the page after the agent gave up.
        yield* Effect.promise(() => page.evaluate("void setTimeout(() => { for (;;); })"));
        const goto = vi.spyOn(page, "goto");
        const next = { url: "http://localhost:1/", readiness: "none" };
        yield* broker
          .invoke<void>({ scope, tabId, operation: "navigate", input: next, timeoutMs: 2_500 })
          .pipe(Effect.exit);
        expect(goto.mock.calls[0]?.[1]?.timeout).not.toBe(1);
      }),
    ).pipe(Effect.provide(layer)),
);

it.live(
  "a recording whose encoder crashes mid-take reports the crash instead of a raw Playwright error",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const chromiumBrowser = yield* Effect.acquireRelease(
          Effect.promise(() => chromium.launch({ headless: true })),
          (launched) => Effect.promise(() => launched.close()),
        );
        realContextOverride = yield* Effect.promise(() => chromiumBrowser.newContext());
        const encoderContext = yield* Effect.promise(() => chromiumBrowser.newContext());
        const encoder = yield* Effect.promise(() => encoderContext.newPage());
        encoderPageOverride = encoder;
        const { broker, tabId } = yield* ready;
        yield* broker.invoke({ scope, tabId, operation: "recordingStart", input: {} });
        // The encoder's renderer dies (as on out-of-memory); the recorded tab stays healthy.
        const crashed = new Promise<void>((resolve) => encoder.once("crash", () => resolve()));
        yield* Effect.promise(() => encoder.goto("chrome://crash").catch(() => undefined));
        yield* Effect.promise(() => crashed);
        const status = yield* broker.invoke<PreviewAutomationStatus>({
          scope,
          tabId,
          operation: "status",
          input: {},
        });
        expect(status.tabId).toBe(tabId);
        const failure = yield* broker
          .invoke<void>({ scope, tabId, operation: "recordingStop", input: {} })
          .pipe(Effect.flip);
        expect(JSON.stringify(failure)).not.toContain("page.evaluate: Target crashed");
        expect(JSON.stringify(failure)).toMatch(/recorder|encoder/i);
      }),
    ).pipe(Effect.provide(layer)),
);
