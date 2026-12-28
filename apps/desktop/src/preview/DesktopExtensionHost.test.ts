import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import type { InstalledBrowserExtension } from "@cocode/contracts/browserExtension";
import type { DesktopPreviewExtensionStateChangeEvent } from "@cocode/contracts/ipc";
import type { Session, WebContents } from "electron";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { describe, expect, vi } from "vite-plus/test";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopExtensionHost from "./DesktopExtensionHost.ts";
import * as DesktopNativeMessaging from "./DesktopNativeMessaging.ts";
import {
  EXTENSION_CALL_CHANNEL,
  EXTENSION_EVENT_CHANNEL,
  EXTENSION_NATIVE_CONNECT_CHANNEL,
  EXTENSION_NATIVE_DISCONNECT_CHANNEL,
  type ExtensionCallRequest,
  type ExtensionCallResponse,
  type ExtensionEventMessage,
  type ExtensionNativeEventMessage,
  type ExtensionWorldBridge,
} from "./ExtensionPreloadProtocol.ts";
import { installExtensionWorld } from "./ExtensionWorld.ts";
import * as PreviewManager from "./Manager.ts";

const EXT_ID = "aeblfdkhhhdcdjpifhhbdiojplfjncoa";
const OTHER_EXT_ID = "cjpalhdlnbpafiamejdnhcphjbkeiagm";

const sampleInstalled = (
  overrides: Partial<InstalledBrowserExtension> = {},
): InstalledBrowserExtension => ({
  extensionId: EXT_ID,
  name: "Vault Manager",
  version: "2.0.0",
  manifestVersion: 3,
  sourceKind: "chrome-web-store",
  artifactSha256: "a".repeat(64),
  enabled: true,
  permissions: ["storage", "tabs", "nativeMessaging"],
  optionalPermissions: [],
  hostPermissions: ["<all_urls>"],
  installedAt: "2026-12-27T00:00:00.000Z",
  action: {
    hasAction: true,
    defaultTitle: "Vault Manager",
    defaultPopupPath: "popup.html#/vault",
  },
  optionsPagePath: "options.html#/prefs",
  requestsNativeMessaging: true,
  ...overrides,
});

describe("ExtensionWorld & DesktopExtensionHost pure rules", () => {
  it("installs chrome and browser MV3 overlays while preserving native chrome.tabs.sendMessage", async () => {
    const calls: Array<{ api: string; method: string; args: ReadonlyArray<unknown> }> = [];
    const eventListeners: Array<(msg: ExtensionEventMessage) => void> = [];
    const nativeListeners: Array<(msg: ExtensionNativeEventMessage) => void> = [];
    const postedNative: Array<{ portId: string; message: unknown }> = [];

    const bridge: ExtensionWorldBridge = {
      call: async (api, method, args): Promise<ExtensionCallResponse> => {
        calls.push({ api, method, args });
        if (api === "tabs" && method === "query") {
          return { ok: true, value: [{ id: 42, active: true, url: "https://app.example/login" }] };
        }
        if (api === "action" && method === "setBadgeText") {
          return { ok: true, value: undefined };
        }
        if (api === "tabs" && method === "get") {
          return { ok: false, error: "No tab with id: 99." };
        }
        if (api === "action" && method === "getUserSettings") {
          return { ok: true, value: { isOnToolbar: true } };
        }
        if (api === "permissions" && method === "contains") {
          return { ok: true, value: true };
        }
        if (api === "permissions" && method === "getAll") {
          return { ok: true, value: { permissions: ["storage"], origins: ["<all_urls>"] } };
        }
        return { ok: true, value: undefined };
      },
      onEvent: (listener) => {
        eventListeners.push(listener);
        return () => {};
      },
      connectNative: async () => ({ ok: true, portId: "port-1" }),
      postNativeMessage: async (portId, message) => {
        postedNative.push({ portId, message });
        return { ok: true, value: undefined };
      },
      disconnectNative: () => {},
      onNativeEvent: (listener) => {
        nativeListeners.push(listener);
        return () => {};
      },
    };

    const nativeSendMessage = vi.fn(() => Promise.resolve({ filled: true }));
    const fakeGlobal: Record<string, unknown> = {
      chrome: {
        tabs: { sendMessage: nativeSendMessage },
        runtime: { id: EXT_ID },
      },
    };

    installExtensionWorld(bridge, fakeGlobal);
    const chrome = fakeGlobal["chrome"] as Record<
      string,
      Record<string, (...args: unknown[]) => unknown>
    >;
    expect(fakeGlobal["browser"]).toBe(chrome);
    expect(chrome["tabs"]!["sendMessage"]).toBe(nativeSendMessage);

    const queried = await (chrome["tabs"]!["query"]!({
      active: true,
      currentWindow: true,
    }) as Promise<Array<{ id: number }>>);
    expect(queried).toEqual([{ id: 42, active: true, url: "https://app.example/login" }]);

    const callbackError = await new Promise<string | undefined>((resolve) => {
      chrome["tabs"]!["get"]!(99, () => {
        const lastError = (chrome["runtime"] as unknown as { lastError?: { message: string } })
          .lastError;
        resolve(lastError?.message);
      });
    });
    expect(callbackError).toBe("No tab with id: 99.");

    const port = chrome["runtime"]!["connectNative"]!("com.onepassword.host") as {
      postMessage: (msg: unknown) => void;
      onMessage: { addListener: (fn: (msg: unknown) => void) => void };
      onDisconnect: { addListener: (fn: () => void) => void };
    };
    const nativeMessages: Array<unknown> = [];
    let disconnectError: string | undefined;
    port.onMessage.addListener((msg) => nativeMessages.push(msg));
    port.onDisconnect.addListener(() => {
      disconnectError = (chrome["runtime"] as unknown as { lastError?: { message: string } })
        .lastError?.message;
    });
    port.postMessage({ hello: "1p" });
    await Promise.resolve();
    await Promise.resolve();
    expect(postedNative).toEqual([{ portId: "port-1", message: { hello: "1p" } }]);
    nativeListeners.forEach((fn) =>
      fn({ portId: "port-1", kind: "message", payload: { unlocked: true } }),
    );
    expect(nativeMessages).toEqual([{ unlocked: true }]);
    nativeListeners.forEach((fn) =>
      fn({ portId: "port-1", kind: "disconnect", error: "Host closed" }),
    );
    expect(disconnectError).toBe("Host closed");

    const privacy = chrome["privacy"] as unknown as {
      services: {
        autofillEnabled: {
          get: () => Promise<{ value: boolean; levelOfControl: string }>;
          set: (details: { value: boolean }) => Promise<void>;
        };
        safeBrowsingEnabled?: unknown;
      };
      network?: unknown;
    };
    expect(await privacy.services.autofillEnabled.get()).toEqual({
      value: false,
      levelOfControl: "not_controllable",
    });
    await expect(privacy.services.autofillEnabled.set({ value: true })).rejects.toThrow(
      "cannot be controlled",
    );
    expect(privacy.services.safeBrowsingEnabled).toBeUndefined();
    expect(privacy.network).toBeUndefined();

    // webNavigation.onCreatedNavigationTarget / onTabReplaced, action.getUserSettings, and permissions
    const webNav = chrome["webNavigation"] as unknown as {
      onCreatedNavigationTarget: { addListener: (fn: (details: unknown) => void) => void };
      onTabReplaced: { addListener: (fn: (details: unknown) => void) => void };
    };
    const createdNavTargets: Array<unknown> = [];
    const replacedTabs: Array<unknown> = [];
    webNav.onCreatedNavigationTarget.addListener((details) => createdNavTargets.push(details));
    webNav.onTabReplaced.addListener((details) => replacedTabs.push(details));
    eventListeners.forEach((fn) => {
      fn({
        api: "webNavigation",
        event: "onCreatedNavigationTarget",
        args: [{ sourceTabId: 42, tabId: 43, url: "https://app.example/sso" }],
      });
      fn({
        api: "webNavigation",
        event: "onTabReplaced",
        args: [{ replacedTabId: 42, tabId: 44 }],
      });
    });
    expect(createdNavTargets).toEqual([
      { sourceTabId: 42, tabId: 43, url: "https://app.example/sso" },
    ]);
    expect(replacedTabs).toEqual([{ replacedTabId: 42, tabId: 44 }]);

    const userSettings = await (chrome["action"]!["getUserSettings"]!() as Promise<unknown>);
    expect(userSettings).toEqual({ isOnToolbar: true });

    const permissions = chrome["permissions"] as unknown as {
      contains: (query: unknown) => Promise<boolean>;
      getAll: () => Promise<unknown>;
      onAdded: { addListener: (fn: () => void) => void };
      onRemoved: { addListener: (fn: () => void) => void };
    };
    expect(await permissions.contains({ origins: ["https://app.example/*"] })).toBe(true);
    expect(await permissions.getAll()).toEqual({
      permissions: ["storage"],
      origins: ["<all_urls>"],
    });
    expect(typeof permissions.onAdded.addListener).toBe("function");
    expect(typeof permissions.onRemoved.addListener).toBe("function");
  });

  it("clamps anchored popup bounds inside display workArea and scales by zoom", () => {
    const workArea = { x: 0, y: 25, width: 1440, height: 875 };
    const mainWindowBounds = { x: 100, y: 50, width: 1200, height: 800 };

    const anchored = DesktopExtensionHost.computeAnchoredPopupBounds({
      anchor: { x: 1180, y: 40, width: 28, height: 28 },
      mainWindowBounds,
      workArea,
      width: 380,
      height: 520,
      zoomFactor: 1.25,
    });
    expect(anchored.x).toBeGreaterThanOrEqual(workArea.x);
    expect(anchored.x + anchored.width).toBeLessThanOrEqual(workArea.x + workArea.width);
    expect(anchored.y).toBeGreaterThanOrEqual(workArea.y);
    expect(anchored.y + anchored.height).toBeLessThanOrEqual(workArea.y + workArea.height);

    const clampedSize = DesktopExtensionHost.computeAnchoredPopupBounds({
      mainWindowBounds,
      workArea,
      width: 2000,
      height: 50,
    });
    expect(clampedSize.width).toBe(800);
    expect(clampedSize.height).toBe(120);
  });

  it("enforces same-extension and http(s) URL rules for extension tabs", () => {
    expect(
      DesktopExtensionHost.validateExtensionTargetUrl("https://1password.com/", EXT_ID),
    ).toEqual({
      ok: true,
      url: "https://1password.com/",
    });
    expect(DesktopExtensionHost.validateExtensionTargetUrl("options.html#/vault", EXT_ID)).toEqual({
      ok: true,
      url: `chrome-extension://${EXT_ID}/options.html#/vault`,
    });
    expect(
      DesktopExtensionHost.validateExtensionTargetUrl(
        `chrome-extension://${OTHER_EXT_ID}/steal.html`,
        EXT_ID,
      ).ok,
    ).toBe(false);
    expect(DesktopExtensionHost.validateExtensionTargetUrl("javascript:alert(1)", EXT_ID).ok).toBe(
      false,
    );
    expect(DesktopExtensionHost.validateExtensionTargetUrl("../escape.html", EXT_ID).ok).toBe(
      false,
    );
  });
});

it.layer(NodeServices.layer)("DesktopExtensionHost service", (it) => {
  it.effect(
    "enforces session isolation, rejects agent-controlled and suspended triggers, dispatches SW actions, and cleans up on Hard Stop",
    () =>
      Effect.gen(function* () {
        const swHandlers = new Map<
          string,
          (event: unknown, payload: ExtensionCallRequest) => Promise<ExtensionCallResponse>
        >();
        const swGenericHandlers = new Map<string, (event: unknown, payload: unknown) => unknown>();
        const swListeners = new Map<string, (event: unknown, payload: unknown) => void>();
        const swSent: Array<{ channel: string; payload: unknown }> = [];
        let onSwSend: (() => void) | undefined;
        const swStatusListeners: Array<
          (details: { versionId: number; runningStatus: string }) => void
        > = [];
        let activeSwTasks = 0;
        let endedSwTasks = 0;
        const fakeSw = {
          versionId: 7,
          scope: `chrome-extension://${EXT_ID}/`,
          isDestroyed: () => false,
          send: (channel: string, payload: unknown) => {
            swSent.push({ channel, payload });
            onSwSend?.();
          },
          startTask: () => {
            activeSwTasks += 1;
            let ended = false;
            return {
              end: () => {
                if (ended) return;
                ended = true;
                activeSwTasks -= 1;
                endedSwTasks += 1;
              },
            };
          },
          ipc: {
            handle: (channel: string, fn: (event: unknown, payload: unknown) => unknown) => {
              swGenericHandlers.set(channel, fn);
              if (channel === EXTENSION_CALL_CHANNEL) {
                swHandlers.set(
                  channel,
                  fn as (
                    event: unknown,
                    payload: ExtensionCallRequest,
                  ) => Promise<ExtensionCallResponse>,
                );
              }
            },
            on: (channel: string, fn: (event: unknown, payload: unknown) => void) => {
              swListeners.set(channel, fn);
            },
          },
        };
        const workSession = {
          serviceWorkers: {
            on: (
              event: string,
              fn: (details: { versionId: number; runningStatus: string }) => void,
            ) => {
              if (event === "running-status-changed") swStatusListeners.push(fn);
            },
            getAllRunning: () => ({ 7: { scope: fakeSw.scope } }),
            getWorkerFromVersionID: (id: number) => (id === 7 ? fakeSw : undefined),
            startWorkerForScope: async () => fakeSw,
          },
        } as unknown as Session;
        const incognitoSession = {} as unknown as Session;

        let tabController: "human" | "agent" | "none" = "none";
        let closeTabAck = true;
        let pendingConnectGate: PromiseWithResolvers<void> | null = null;
        let navEventListener: ((event: PreviewManager.PreviewNavigationEvent) => void) | undefined;
        let shortcutInterceptor: PreviewManager.PreviewExtensionShortcutInterceptor | null = null;
        const openedPages: Array<{ tabId?: string; url: string; awaitCreatedTab?: boolean }> = [];
        const navigatedExtensionPages: Array<{ tabId: string; url: string }> = [];
        const requestedCloseTabs: Array<string> = [];
        const closedExtensionSessions: Array<{ session: Session; extensionId?: string }> = [];
        const disconnectedNativePorts: Array<string> = [];
        let nextNativePortSeq = 0;
        const killedBindings: Array<string> = [];
        const stateEvents: Array<DesktopPreviewExtensionStateChangeEvent> = [];

        const workMainFrame = {
          routingId: 1,
          url: "https://app.example/login",
          parent: null,
          framesInSubtree: [] as Array<{
            routingId: number;
            url: string;
            parent: unknown;
          }>,
        };
        const workIframe = {
          routingId: 42,
          url: "https://auth.example/embedded-login",
          parent: workMainFrame,
        };
        workMainFrame.framesInSubtree = [workMainFrame, workIframe];
        const workTabWc = {
          id: 101,
          session: workSession,
          mainFrame: workMainFrame,
          getURL: () => "https://app.example/login",
          getTitle: () => "Sign In",
          isDestroyed: () => false,
        } as unknown as WebContents;
        const createdTabWc = {
          id: 303,
          session: workSession,
          getURL: () => "https://1password.com/login",
          getTitle: () => "1Password Login",
          isDestroyed: () => false,
        } as unknown as WebContents;
        const incogTabWc = {
          id: 202,
          session: incognitoSession,
          getURL: () => "https://secret.example/",
          getTitle: () => "Incognito",
          isDestroyed: () => false,
        } as unknown as WebContents;

        const makeSnapshot = (
          tabId: string,
          wc: WebContents,
          session: Session,
        ): PreviewManager.PreviewSessionTabSnapshot => ({
          tabId,
          webContentsId: wc.id,
          webContents: wc,
          session,
          active: true,
          index: 0,
          url: wc.getURL(),
          title: wc.getTitle(),
          status: "complete",
          audible: false,
          audioMuted: false,
          controller: tabController,
          zoomFactor: 1,
        });

        const deps = Layer.mergeAll(
          Layer.succeed(DesktopEnvironment.DesktopEnvironment, {
            platform: "darwin",
            processArch: "arm64",
            extensionPreloadPath: "",
          } as unknown as DesktopEnvironment.DesktopEnvironment["Service"]),
          Layer.succeed(PreviewManager.PreviewManager, {
            listSessionTabs: (session: Session) =>
              Effect.succeed(
                session === workSession
                  ? [makeSnapshot("tab-work", workTabWc, workSession)]
                  : [makeSnapshot("tab-incog", incogTabWc, incognitoSession)],
              ),
            getTabSnapshot: (tabId: string) =>
              Effect.succeed(
                tabId === "tab-work" ? makeSnapshot("tab-work", workTabWc, workSession) : undefined,
              ),
            getMainWindow: Effect.succeedNone,
            openExtensionPage: (input: {
              readonly tabId?: string;
              readonly url: string;
              readonly awaitCreatedTab?: boolean;
            }) =>
              Effect.sync(() => {
                openedPages.push({
                  ...(input.tabId ? { tabId: input.tabId } : {}),
                  url: input.url,
                  ...(input.awaitCreatedTab === undefined
                    ? {}
                    : { awaitCreatedTab: input.awaitCreatedTab }),
                });
                return input.awaitCreatedTab
                  ? makeSnapshot("tab-created", createdTabWc, workSession)
                  : undefined;
              }),
            navigateExtensionPage: (tabId: string, url: string) =>
              Effect.sync(() => {
                navigatedExtensionPages.push({ tabId, url });
                return undefined as never;
              }),
            requestCloseTab: (tabId: string) =>
              Effect.sync(() => {
                requestedCloseTabs.push(tabId);
                return closeTabAck;
              }),
            closeExtensionSessionTabs: (session: Session, extensionId?: string) =>
              Effect.sync(() => {
                closedExtensionSessions.push({
                  session,
                  ...(extensionId === undefined ? {} : { extensionId }),
                });
              }),
            subscribeNavigationEvents: (
              listener: (event: PreviewManager.PreviewNavigationEvent) => void,
            ) =>
              Effect.sync(() => {
                navEventListener = listener;
              }),
            setExtensionShortcutInterceptor: (
              interceptor: PreviewManager.PreviewExtensionShortcutInterceptor | null,
            ) =>
              Effect.sync(() => {
                shortcutInterceptor = interceptor;
              }),
          } as unknown as PreviewManager.PreviewManager["Service"]),
          Layer.succeed(DesktopNativeMessaging.DesktopNativeMessaging, {
            connectPort: () =>
              Effect.promise(async () => {
                if (pendingConnectGate !== null) {
                  await pendingConnectGate.promise;
                }
                return {
                  portId: `native-port-${++nextNativePortSeq}`,
                };
              }),
            disconnectPort: (portId: string) =>
              Effect.sync(() => {
                disconnectedNativePorts.push(portId);
              }),
            killForBinding: (bindingKey: string) =>
              Effect.sync(() => {
                killedBindings.push(bindingKey);
              }),
            killForExtension: () => Effect.void,
            killAll: Effect.void,
            hasActiveActivity: () => false,
          } as unknown as DesktopNativeMessaging.DesktopNativeMessaging["Service"]),
        );

        const host = yield* DesktopExtensionHost.make({ registerGlobalIpc: false }).pipe(
          Effect.provide(deps),
        );
        yield* host.subscribeStateChanges((event) =>
          Effect.sync(() => {
            stateEvents.push(event);
          }),
        );

        const actionOnlyExt = sampleInstalled({
          action: { hasAction: true, defaultTitle: "Quick Fill" },
          commands: [
            { name: "autofill", description: "Autofill login", suggestedKey: "Command+Shift+L" },
            {
              name: "_execute_action",
              description: "Run action",
              suggestedKey: "Command+Shift+X",
            },
          ],
        });
        yield* host.syncLoadedExtensions({
          environmentId: "env-1",
          profileId: "work",
          bindingKey: "env-1:work",
          session: workSession,
          suspended: false,
          nativeMessagingEnabled: false,
          installed: [actionOnlyExt],
          loaded: [{ extensionId: EXT_ID, electronId: EXT_ID, directory: "/ext/vault" }],
        });

        const callHandler = swHandlers.get(EXTENSION_CALL_CHANNEL);
        expect(callHandler).toBeDefined();
        const tabQuery = yield* Effect.promise(() =>
          callHandler!(
            {},
            { api: "tabs", method: "query", args: [{ active: true, currentWindow: true }] },
          ),
        );
        expect(tabQuery).toEqual({
          ok: true,
          value: [
            expect.objectContaining({ id: 101, active: true, url: "https://app.example/login" }),
          ],
        });

        yield* Effect.promise(() =>
          callHandler!({}, { api: "action", method: "setBadgeText", args: [{ text: "3" }] }),
        );
        yield* Effect.promise(() =>
          callHandler!(
            {},
            {
              api: "contextMenus",
              method: "create",
              args: [{ id: "fill-pw", title: "Fill Password", contexts: ["editable"] }],
            },
          ),
        );
        const actions = yield* host.listActions({
          bindingKey: "env-1:work",
          tabId: "tab-work",
          installed: [actionOnlyExt],
          suspended: false,
          nativeMessagingEnabled: false,
        });
        expect(actions.actions[0]?.badgeText).toBe("3");

        const workMenu = host.getContextMenuItemsForContents(workTabWc, {
          isEditable: true,
          selectionText: "",
          linkURL: "",
          srcURL: "",
          pageURL: "https://app.example/login",
          mediaType: "none",
        } as unknown as Electron.ContextMenuParams);
        expect(workMenu).toHaveLength(1);
        expect(workMenu[0]?.label).toBe("Fill Password");

        const incogMenu = host.getContextMenuItemsForContents(incogTabWc, {
          isEditable: true,
          selectionText: "",
          linkURL: "",
          srcURL: "",
          pageURL: "https://secret.example/",
          mediaType: "none",
        } as unknown as Electron.ContextMenuParams);
        expect(incogMenu).toEqual([]);

        const dispatched = yield* host.triggerAction({
          environmentId: "env-1",
          profileId: "work",
          bindingKey: "env-1:work",
          tabId: "tab-work",
          extensionId: EXT_ID,
        });
        expect(dispatched).toEqual({ outcome: "clicked" });
        expect(swSent.some((msg) => msg.channel === EXTENSION_EVENT_CHANNEL)).toBe(true);

        tabController = "agent";
        const agentErr = yield* host
          .triggerAction({
            environmentId: "env-1",
            profileId: "work",
            bindingKey: "env-1:work",
            tabId: "tab-work",
            extensionId: EXT_ID,
          })
          .pipe(Effect.flip);
        expect(agentErr.reason).toBe("agent-controlled");

        tabController = "none";
        const createdTab = yield* Effect.promise(() =>
          callHandler!(
            {},
            { api: "tabs", method: "create", args: [{ url: "https://1password.com/login" }] },
          ),
        );
        expect(createdTab).toEqual({
          ok: true,
          value: expect.objectContaining({ id: 303, url: "https://1password.com/login" }),
        });

        const updatedTab = yield* Effect.promise(() =>
          callHandler!({}, { api: "tabs", method: "update", args: [101, { url: "options.html" }] }),
        );
        expect(updatedTab.ok).toBe(true);
        expect(navigatedExtensionPages).toEqual([
          { tabId: "tab-work", url: `chrome-extension://${EXT_ID}/options.html` },
        ]);

        // S2: tab-created and tab-updated propagate the manager's active selection rather than
        // hardcoding active: true for background tabs.
        swSent.length = 0;
        navEventListener?.({
          kind: "tab-created",
          session: workSession,
          tabId: "tab-bg",
          webContentsId: 404,
          url: "https://bg.example/",
          title: "Background",
          active: false,
          isMainFrame: true,
        });
        navEventListener?.({
          kind: "tab-updated",
          session: workSession,
          tabId: "tab-bg",
          webContentsId: 404,
          url: "https://bg.example/next",
          title: "Background Next",
          active: false,
          isMainFrame: true,
        });
        yield* Effect.yieldNow;
        expect(swSent).toContainEqual({
          channel: EXTENSION_EVENT_CHANNEL,
          payload: expect.objectContaining({
            api: "tabs",
            event: "onCreated",
            args: [expect.objectContaining({ id: 404, active: false })],
          }),
        });
        expect(swSent).toContainEqual({
          channel: EXTENSION_EVENT_CHANNEL,
          payload: expect.objectContaining({
            api: "tabs",
            event: "onUpdated",
            args: [404, expect.anything(), expect.objectContaining({ id: 404, active: false })],
          }),
        });

        // S3: chrome.tabs.remove routes through requestCloseTab and surfaces failed closures.
        closeTabAck = false;
        const failedRemove = yield* Effect.promise(() =>
          callHandler!({}, { api: "tabs", method: "remove", args: [101] }),
        );
        expect(failedRemove.ok).toBe(false);
        closeTabAck = true;
        const removedTab = yield* Effect.promise(() =>
          callHandler!({}, { api: "tabs", method: "remove", args: [101] }),
        );
        expect(removedTab.ok).toBe(true);
        expect(requestedCloseTabs).toEqual(["tab-work", "tab-work"]);

        // S7: Persistent connectNative holds an MV3 worker task and releases/disconnects on port
        // disconnect, worker stop (including in-flight connections), and Hard Stop.
        yield* host.syncLoadedExtensions({
          environmentId: "env-1",
          profileId: "work",
          bindingKey: "env-1:work",
          session: workSession,
          suspended: false,
          nativeMessagingEnabled: true,
          installed: [actionOnlyExt],
          loaded: [{ extensionId: EXT_ID, electronId: EXT_ID, directory: "/ext/vault" }],
        });
        const nativeConnect = swGenericHandlers.get(EXTENSION_NATIVE_CONNECT_CHANNEL)!;
        const nativeDisconnect = swListeners.get(EXTENSION_NATIVE_DISCONNECT_CHANNEL)!;
        const port1 = (yield* Effect.promise(() =>
          Promise.resolve(nativeConnect({}, "com.onepassword.host")),
        )) as { ok: true; portId: string };
        expect(port1).toEqual({ ok: true, portId: "native-port-1" });
        expect(activeSwTasks).toBe(1);
        nativeDisconnect({}, "native-port-1");
        expect(activeSwTasks).toBe(0);
        expect(disconnectedNativePorts).toEqual(["native-port-1"]);

        const port2 = (yield* Effect.promise(() =>
          Promise.resolve(nativeConnect({}, "com.onepassword.host")),
        )) as { ok: true; portId: string };
        expect(port2).toEqual({ ok: true, portId: "native-port-2" });
        expect(activeSwTasks).toBe(1);
        for (const listener of swStatusListeners) {
          listener({ versionId: 7, runningStatus: "stopped" });
        }
        expect(activeSwTasks).toBe(0);
        expect(disconnectedNativePorts).toEqual(["native-port-1", "native-port-2"]);

        // Pending connection invalidated by worker stop releases task immediately and disconnects
        // the late-completing port once connectPort resolves.
        pendingConnectGate = Promise.withResolvers<void>();
        const pendingPortPromise = Promise.resolve(nativeConnect({}, "com.onepassword.host"));
        yield* Effect.promise(() => Promise.resolve());
        expect(activeSwTasks).toBe(1);
        for (const listener of swStatusListeners) {
          listener({ versionId: 7, runningStatus: "stopped" });
        }
        expect(activeSwTasks).toBe(0);
        pendingConnectGate.resolve();
        pendingConnectGate = null;
        const cancelledPort = (yield* Effect.promise(() => pendingPortPromise)) as {
          ok: boolean;
          error?: string;
        };
        expect(cancelledPort.ok).toBe(false);
        expect(disconnectedNativePorts).toEqual([
          "native-port-1",
          "native-port-2",
          "native-port-3",
        ]);

        // webNavigation.getFrame honors the requested frameId and returns null for unknown frames.
        const mainFrameInfo = yield* Effect.promise(() =>
          callHandler!(
            {},
            { api: "webNavigation", method: "getFrame", args: [{ tabId: 101, frameId: 0 }] },
          ),
        );
        expect(mainFrameInfo).toEqual({
          ok: true,
          value: {
            errorOccurred: false,
            url: "https://app.example/login",
            parentFrameId: -1,
            frameId: 0,
          },
        });
        const iframeInfo = yield* Effect.promise(() =>
          callHandler!(
            {},
            { api: "webNavigation", method: "getFrame", args: [{ tabId: 101, frameId: 42 }] },
          ),
        );
        expect(iframeInfo).toEqual({
          ok: true,
          value: {
            errorOccurred: false,
            url: "https://auth.example/embedded-login",
            parentFrameId: 0,
            frameId: 42,
          },
        });
        const missingFrameInfo = yield* Effect.promise(() =>
          callHandler!(
            {},
            { api: "webNavigation", method: "getFrame", args: [{ tabId: 101, frameId: 999 }] },
          ),
        );
        expect(missingFrameInfo).toEqual({ ok: true, value: null });

        // Declared manifest commands dispatch commands.onCommand and _execute_action from guest shortcuts.
        expect(shortcutInterceptor).not.toBeNull();
        swSent.length = 0;
        const twoEventsSent = Promise.withResolvers<void>();
        onSwSend = () => {
          if (swSent.length >= 2) twoEventsSent.resolve();
        };
        expect(
          shortcutInterceptor!({
            session: workSession,
            tabId: "tab-work",
            webContents: workTabWc,
            input: {
              type: "keyDown",
              key: "l",
              code: "KeyL",
              meta: true,
              control: false,
              alt: false,
              shift: true,
              isAutoRepeat: false,
              isComposing: false,
            } as Electron.Input,
          }),
        ).toBe(true);
        expect(
          shortcutInterceptor!({
            session: workSession,
            tabId: "tab-work",
            webContents: workTabWc,
            input: {
              type: "keyDown",
              key: "x",
              code: "KeyX",
              meta: true,
              control: false,
              alt: false,
              shift: true,
              isAutoRepeat: false,
              isComposing: false,
            } as Electron.Input,
          }),
        ).toBe(true);
        yield* Effect.promise(() => twoEventsSent.promise);
        onSwSend = undefined;
        expect(swSent).toContainEqual({
          channel: EXTENSION_EVENT_CHANNEL,
          payload: expect.objectContaining({
            api: "commands",
            event: "onCommand",
            args: ["autofill", expect.objectContaining({ id: 101 })],
          }),
        });
        expect(swSent).toContainEqual({
          channel: EXTENSION_EVENT_CHANNEL,
          payload: expect.objectContaining({
            api: "action",
            event: "onClicked",
            args: [expect.objectContaining({ id: 101 })],
          }),
        });

        // Disabling native messaging while connectPort is in flight cancels the pending launch
        // and disconnects the late-resolving port.
        pendingConnectGate = Promise.withResolvers<void>();
        const disablingConnectPromise = Promise.resolve(nativeConnect({}, "com.onepassword.host"));
        yield* Effect.promise(() => Promise.resolve());
        expect(activeSwTasks).toBe(1);
        yield* host.updateProfileFlags({
          bindingKey: "env-1:work",
          suspended: false,
          nativeMessagingEnabled: false,
        });
        expect(activeSwTasks).toBe(0);
        pendingConnectGate.resolve();
        pendingConnectGate = null;
        const disabledPort = (yield* Effect.promise(() => disablingConnectPromise)) as {
          ok: boolean;
          error?: string;
        };
        expect(disabledPort.ok).toBe(false);
        expect(disconnectedNativePorts).toEqual([
          "native-port-1",
          "native-port-2",
          "native-port-3",
          "native-port-4",
        ]);
        yield* host.updateProfileFlags({
          bindingKey: "env-1:work",
          suspended: false,
          nativeMessagingEnabled: true,
        });

        const port5 = (yield* Effect.promise(() =>
          Promise.resolve(nativeConnect({}, "com.onepassword.host")),
        )) as { ok: true; portId: string };
        expect(port5).toEqual({ ok: true, portId: "native-port-5" });
        expect(activeSwTasks).toBe(1);

        yield* host.openOptions({
          environmentId: "env-1",
          profileId: "work",
          bindingKey: "env-1:work",
          tabId: "tab-work",
          extensionId: EXT_ID,
        });
        expect(openedPages).toEqual([
          { tabId: "tab-work", url: "https://1password.com/login", awaitCreatedTab: true },
          { tabId: "tab-work", url: `chrome-extension://${EXT_ID}/options.html#/prefs` },
        ]);

        yield* host.syncLoadedExtensions({
          environmentId: "env-1",
          profileId: "work",
          bindingKey: "env-1:work",
          session: workSession,
          suspended: true,
          nativeMessagingEnabled: true,
          installed: [actionOnlyExt],
          loaded: [],
        });
        expect(activeSwTasks).toBe(0);
        expect(endedSwTasks).toBe(5);
        expect(disconnectedNativePorts).toEqual([
          "native-port-1",
          "native-port-2",
          "native-port-3",
          "native-port-4",
        ]);
        expect(killedBindings).toEqual(["env-1:work", "env-1:work"]);
        expect(closedExtensionSessions).toEqual([{ session: workSession }]);
        expect(
          shortcutInterceptor!({
            session: workSession,
            tabId: "tab-work",
            webContents: workTabWc,
            input: {
              type: "keyDown",
              key: "l",
              code: "KeyL",
              meta: true,
              control: false,
              alt: false,
              shift: true,
              isAutoRepeat: false,
              isComposing: false,
            } as Electron.Input,
          }),
        ).toBe(false);
        expect(
          host.getContextMenuItemsForContents(workTabWc, {
            isEditable: true,
            selectionText: "",
            linkURL: "",
            srcURL: "",
            pageURL: "https://app.example/login",
            mediaType: "none",
          } as unknown as Electron.ContextMenuParams),
        ).toEqual([]);

        const suspendedErr = yield* host
          .triggerAction({
            environmentId: "env-1",
            profileId: "work",
            bindingKey: "env-1:work",
            tabId: "tab-work",
            extensionId: EXT_ID,
          })
          .pipe(Effect.flip);
        expect(suspendedErr.reason).toBe("suspended");
        expect(stateEvents.at(-1)?.suspended).toBe(true);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "[control:desktop-ext-empty-popup] [control:desktop-ext-sw-fallback] clears popupPath cleanly, falls back to running workers when wake fails, and answers permissions and userSettings",
    () =>
      Effect.gen(function* () {
        const swHandlers = new Map<
          string,
          (event: unknown, payload: ExtensionCallRequest) => Promise<ExtensionCallResponse>
        >();
        const swSent: Array<{ channel: string; payload: unknown }> = [];
        let wakeShouldReject = false;
        const fakeSw = {
          versionId: 11,
          scope: `chrome-extension://${EXT_ID}/`,
          isDestroyed: () => false,
          send: (channel: string, payload: unknown) => {
            swSent.push({ channel, payload });
          },
          ipc: {
            handle: (channel: string, fn: (event: unknown, payload: unknown) => unknown) => {
              if (channel === EXTENSION_CALL_CHANNEL) {
                swHandlers.set(
                  channel,
                  fn as (
                    event: unknown,
                    payload: ExtensionCallRequest,
                  ) => Promise<ExtensionCallResponse>,
                );
              }
            },
            on: () => {},
          },
        };
        const workSession = {
          serviceWorkers: {
            on: () => {},
            getAllRunning: () => ({ 11: { scope: fakeSw.scope } }),
            getWorkerFromVersionID: (id: number) => (id === 11 ? fakeSw : undefined),
            startWorkerForScope: async () => {
              if (wakeShouldReject) {
                throw new Error("Failed to start service worker.");
              }
              return fakeSw;
            },
          },
        } as unknown as Session;

        const workTabWc = {
          id: 501,
          session: workSession,
          getURL: () => "https://app.example.com/login",
          getTitle: () => "Sign In",
          isDestroyed: () => false,
        } as unknown as WebContents;

        const tabSnapshot: PreviewManager.PreviewSessionTabSnapshot = {
          tabId: "tab-work",
          webContentsId: 501,
          webContents: workTabWc,
          session: workSession,
          active: true,
          index: 0,
          url: "https://app.example.com/login",
          title: "Sign In",
          status: "complete",
          audible: false,
          audioMuted: false,
          controller: "none",
          zoomFactor: 1,
        };

        const deps = Layer.mergeAll(
          Layer.succeed(DesktopEnvironment.DesktopEnvironment, {
            platform: "darwin",
            processArch: "arm64",
            extensionPreloadPath: "",
          } as unknown as DesktopEnvironment.DesktopEnvironment["Service"]),
          Layer.succeed(PreviewManager.PreviewManager, {
            listSessionTabs: () => Effect.succeed([tabSnapshot]),
            getTabSnapshot: (tabId: string) =>
              Effect.succeed(tabId === "tab-work" ? tabSnapshot : undefined),
            getMainWindow: Effect.succeedNone,
            openExtensionPage: () => Effect.undefined,
            navigateExtensionPage: () => Effect.void,
            requestCloseTab: () => Effect.succeed(true),
            closeExtensionSessionTabs: () => Effect.void,
            subscribeNavigationEvents: () => Effect.void,
            setExtensionShortcutInterceptor: () => Effect.void,
          } as unknown as PreviewManager.PreviewManager["Service"]),
          Layer.succeed(DesktopNativeMessaging.DesktopNativeMessaging, {
            connectPort: () => Effect.succeed({ portId: "p-1" }),
            disconnectPort: () => Effect.void,
            killForBinding: () => Effect.void,
            killForExtension: () => Effect.void,
            killAll: Effect.void,
            hasActiveActivity: () => false,
          } as unknown as DesktopNativeMessaging.DesktopNativeMessaging["Service"]),
        );

        const host = yield* DesktopExtensionHost.make({ registerGlobalIpc: false }).pipe(
          Effect.provide(deps),
        );

        const popupExt = sampleInstalled({
          permissions: ["storage", "tabs"],
          hostPermissions: ["https://*.example.com/*", "http://localhost/*"],
          action: {
            hasAction: true,
            defaultTitle: "1Password",
            defaultPopupPath: "popup/index.html",
          },
        });
        yield* host.syncLoadedExtensions({
          environmentId: "env-1",
          profileId: "work",
          bindingKey: "env-1:work",
          session: workSession,
          suspended: false,
          nativeMessagingEnabled: false,
          installed: [popupExt],
          loaded: [{ extensionId: EXT_ID, electronId: EXT_ID, directory: "/ext/1p" }],
        });

        const callHandler = swHandlers.get(EXTENSION_CALL_CHANNEL)!;
        expect(
          yield* Effect.promise(() =>
            callHandler({}, { api: "action", method: "getPopup", args: [{}] }),
          ),
        ).toEqual({
          ok: true,
          value: `chrome-extension://${EXT_ID}/popup/index.html`,
        });

        yield* Effect.promise(() =>
          callHandler({}, { api: "action", method: "setPopup", args: [{ popup: "" }] }),
        );
        expect(
          yield* Effect.promise(() =>
            callHandler({}, { api: "action", method: "getPopup", args: [{}] }),
          ),
        ).toEqual({
          ok: true,
          value: "",
        });

        const actions = yield* host.listActions({
          bindingKey: "env-1:work",
          tabId: "tab-work",
          installed: [popupExt],
          suspended: false,
          nativeMessagingEnabled: false,
        });
        expect(actions.actions[0]?.hasPopup).toBe(false);

        wakeShouldReject = true;
        swSent.length = 0;
        const clickResult = yield* host.triggerAction({
          environmentId: "env-1",
          profileId: "work",
          bindingKey: "env-1:work",
          tabId: "tab-work",
          extensionId: EXT_ID,
        });
        expect(clickResult).toEqual({ outcome: "clicked" });
        expect(swSent).toHaveLength(1);
        expect(swSent[0]).toEqual({
          channel: EXTENSION_EVENT_CHANNEL,
          payload: expect.objectContaining({
            api: "action",
            event: "onClicked",
          }),
        });

        wakeShouldReject = false;
        swSent.length = 0;
        yield* host.triggerAction({
          environmentId: "env-1",
          profileId: "work",
          bindingKey: "env-1:work",
          tabId: "tab-work",
          extensionId: EXT_ID,
        });
        expect(swSent).toHaveLength(1);

        expect(
          yield* Effect.promise(() =>
            callHandler({}, { api: "action", method: "getUserSettings", args: [] }),
          ),
        ).toEqual({ ok: true, value: { isOnToolbar: true } });

        expect(
          yield* Effect.promise(() =>
            callHandler({}, { api: "permissions", method: "getAll", args: [] }),
          ),
        ).toEqual({
          ok: true,
          value: {
            permissions: ["storage", "tabs"],
            origins: ["https://*.example.com/*", "http://localhost/*"],
          },
        });
        expect(
          yield* Effect.promise(() =>
            callHandler(
              {},
              {
                api: "permissions",
                method: "contains",
                args: [{ permissions: ["storage"], origins: ["https://app.example.com/*"] }],
              },
            ),
          ),
        ).toEqual({ ok: true, value: true });
        expect(
          yield* Effect.promise(() =>
            callHandler(
              {},
              {
                api: "permissions",
                method: "contains",
                args: [{ origins: ["https://untrusted.other/*"] }],
              },
            ),
          ),
        ).toEqual({ ok: true, value: false });
        expect(
          yield* Effect.promise(() =>
            callHandler(
              {},
              {
                api: "permissions",
                method: "contains",
                args: [{ permissions: ["debugger"] }],
              },
            ),
          ),
        ).toEqual({ ok: true, value: false });
      }).pipe(Effect.scoped),
  );
});
