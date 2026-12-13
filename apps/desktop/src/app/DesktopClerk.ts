import * as NodeURL from "node:url";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Scope from "effect/Scope";

import { desktopAuthRedirect, readAuthCallback } from "@cocode/shared/auth";
import { codexAuthDeliveryUrl, readCodexAuthHandoff } from "@cocode/shared/codexAuthHandoff";
import * as HostProcess from "@cocode/shared/HostProcess";
import { promptLinkAppPath } from "@cocode/shared/promptLinks";
import { providerAuthReturnUrl } from "@cocode/shared/providerAuthReturnUrl";
import { readPairingAppLink } from "@cocode/shared/remote";
import { receiveCodexAuthCallback, CodexAuthCallbackError } from "./CodexAuthCallback.ts";
import * as DesktopEnvironment from "./DesktopEnvironment.ts";
import * as DesktopUserData from "./DesktopUserData.ts";
import * as DesktopWebLinks from "./DesktopWebLinks.ts";
import * as ElectronApp from "../electron/ElectronApp.ts";
import * as ElectronProtocol from "../electron/ElectronProtocol.ts";
import * as ElectronShell from "../electron/ElectronShell.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import { AUTH_CALLBACK_CHANNEL } from "../ipc/channels.ts";

interface AuthCallbackWebContents {
  readonly send: (channel: string, ...args: readonly unknown[]) => void;
  readonly getURL?: () => string;
  readonly isLoading?: () => boolean;
  readonly on?: (event: string, listener: () => void) => void;
}

function readAuthCallbackWebContents(window: object): AuthCallbackWebContents | undefined {
  const webContents = (window as { readonly webContents?: AuthCallbackWebContents }).webContents;
  if (typeof webContents?.send !== "function") return undefined;
  return webContents;
}

export class DesktopClerk extends Context.Service<
  DesktopClerk,
  {
    readonly configure: Effect.Effect<
      void,
      never,
      | ElectronApp.ElectronApp
      | ElectronWindow.ElectronWindow
      | DesktopWebLinks.DesktopWebLinks
      | Scope.Scope
    >;
  }
>()("@cocode/desktop/app/DesktopClerk") {}

/** @public */
export const make = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const electronApp = yield* ElectronApp.ElectronApp;
  const shell = yield* ElectronShell.ElectronShell;

  // Must not yield: userData is set before Electron emits ready.
  const userDataPath = yield* DesktopUserData.resolveUserDataPath(environment);
  yield* electronApp.setPath("userData", userDataPath);

  // Quit is asynchronous; interrupt before the application runtime is constructed.
  if (!(yield* electronApp.requestSingleInstanceLock)) {
    yield* electronApp.quit;
    return yield* Effect.interrupt;
  }
  // Chromium opens these caches at the first event-loop turn, before ready.
  yield* DesktopUserData.clearStaleGpuCaches({
    userDataPath,
    electronVersion: process.versions.electron,
  });

  const pendingSecondInstances: Array<readonly string[]> = [];
  let handleSecondInstance = (argv: readonly string[]) => {
    pendingSecondInstances.push(argv);
  };
  yield* electronApp.on("second-instance", (_event: unknown, argv: readonly string[]) => {
    handleSecondInstance(argv);
  });
  // macOS hands a launch link to open-url, which can fire before configure runs.
  const pendingOpenUrls: Array<string> = [];
  let handleOpenUrl = (url: string) => {
    pendingOpenUrls.push(url);
    return true;
  };
  yield* electronApp.on("open-url", (event: { preventDefault: () => void }, url: string) => {
    if (handleOpenUrl(url)) event.preventDefault();
  });

  return DesktopClerk.of({
    configure: Effect.gen(function* () {
      const electronApp = yield* ElectronApp.ElectronApp;
      const electronWindow = yield* ElectronWindow.ElectronWindow;
      const webLinks = yield* DesktopWebLinks.DesktopWebLinks;
      const context = yield* Effect.context<ElectronWindow.ElectronWindow>();
      const runPromise = Effect.runPromiseWith(context);
      const desktopScheme = `${ElectronProtocol.getDesktopScheme(environment.isDevelopment)}:`;
      const pendingAuthCallbacks: string[] = [];
      const watchedAuthCallbackContents = new WeakSet<object>();
      let flushAuthCallbacks: Effect.Effect<void, never, ElectronWindow.ElectronWindow> =
        Effect.void;

      const isDesktopRenderer = (webContents: AuthCallbackWebContents) => {
        if (typeof webContents.getURL !== "function") return true;
        const current = webContents.getURL();
        if (current.length === 0) return false;
        try {
          const url = new URL(current);
          return url.protocol === desktopScheme && url.hostname === ElectronProtocol.DESKTOP_HOST;
        } catch {
          return false;
        }
      };

      const watchAuthCallbackLoad = (webContents: AuthCallbackWebContents) => {
        if (watchedAuthCallbackContents.has(webContents) || typeof webContents.on !== "function") {
          return;
        }
        watchedAuthCallbackContents.add(webContents);
        webContents.on("did-finish-load", () => {
          void runPromise(flushAuthCallbacks);
        });
      };

      flushAuthCallbacks = Effect.gen(function* () {
        if (pendingAuthCallbacks.length === 0) return;
        const mainWindow = yield* electronWindow.currentMainOrFirst;
        if (Option.isNone(mainWindow)) return;
        const webContents = readAuthCallbackWebContents(mainWindow.value);
        if (!webContents || !isDesktopRenderer(webContents)) return;
        if (typeof webContents.isLoading === "function" && webContents.isLoading()) {
          watchAuthCallbackLoad(webContents);
          return;
        }
        for (const url of pendingAuthCallbacks.splice(0)) {
          webContents.send(AUTH_CALLBACK_CHANNEL, url);
        }
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Could not deliver desktop auth callback", cause),
        ),
      );

      const authRedirectUri = desktopAuthRedirect(desktopScheme);
      const deliverAuthCallback = (value: string | undefined) => {
        if (!value || readAuthCallback(value, authRedirectUri) === null) return false;
        pendingAuthCallbacks.push(value);
        void runPromise(flushAuthCallbacks);
        return true;
      };

      const startProviderAuthHandoff = (value: string | undefined) => {
        if (!value) return false;
        const request = readCodexAuthHandoff(value, environment.isDevelopment);
        if (!request) return false;
        void runPromise(
          Effect.gen(function* () {
            yield* electronApp.whenReady;
            yield* Effect.tryPromise({
              try: (signal) =>
                receiveCodexAuthCallback(
                  request.authorizationUrl,
                  (url) => runPromise(shell.openExternal(url)),
                  (callbackUrl) => codexAuthDeliveryUrl(request, callbackUrl),
                  signal,
                ),
              catch: () =>
                new CodexAuthCallbackError({
                  detail:
                    "Could not receive hosted web ChatGPT sign-in. Retry or use the redirect URL in the web app.",
                }),
            });
          }).pipe(
            Effect.catch(() => Effect.logWarning("Could not complete ChatGPT desktop handoff.")),
          ),
        );
        return true;
      };
      const resumeProviderAuth = (value: string | undefined) => {
        const destination = providerAuthReturnUrl(value);
        const expectedOrigin = `${ElectronProtocol.getDesktopScheme(environment.isDevelopment)}://app`;
        if (!destination?.startsWith(`${expectedOrigin}/`)) return false;
        void runPromise(
          Effect.gen(function* () {
            const mainWindow = yield* electronWindow.currentMainOrFirst;
            if (Option.isNone(mainWindow)) return;
            yield* Effect.promise(() => mainWindow.value.loadURL(destination));
            yield* electronWindow.reveal(mainWindow.value);
          }).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("Could not return to provider setup", cause),
            ),
          ),
        );
        return true;
      };
      const openAppLink = (value: string | undefined) => {
        if (!value || (promptLinkAppPath(value) === null && readPairingAppLink(value) === null))
          return false;
        void runPromise(webLinks.receive(value));
        return true;
      };
      const args = yield* HostProcess.Arguments;
      for (const value of args) deliverAuthCallback(value);
      args.some((value) => startProviderAuthHandoff(value) || openAppLink(value));
      const openWebLink = (url: string) => {
        if (!DesktopWebLinks.isWebLink(url)) return false;
        void runPromise(webLinks.receive(url));
        return true;
      };
      handleOpenUrl = (url) =>
        deliverAuthCallback(url) ||
        startProviderAuthHandoff(url) ||
        resumeProviderAuth(url) ||
        openWebLink(url) ||
        openAppLink(url);
      for (const url of pendingOpenUrls.splice(0)) handleOpenUrl(url);
      yield* electronApp.on("open-file", (event: { preventDefault: () => void }, path: string) => {
        if (!DesktopWebLinks.isWebPageFile(path)) return;
        event.preventDefault();
        void runPromise(webLinks.receive(NodeURL.pathToFileURL(path).href));
      });
      yield* electronApp.on("browser-window-created", (_event: unknown, window: object) => {
        const webContents = readAuthCallbackWebContents(window);
        if (webContents) watchAuthCallbackLoad(webContents);
        void runPromise(flushAuthCallbacks);
      });
      handleSecondInstance = (argv) => {
        if (environment.isDevelopment && argv?.includes("--cocode-dev-supervised")) return;
        for (const value of argv ?? []) deliverAuthCallback(value);
        if (
          argv?.some(
            (value) =>
              startProviderAuthHandoff(value) || resumeProviderAuth(value) || openAppLink(value),
          )
        )
          return;
        void runPromise(
          Effect.gen(function* () {
            const mainWindow = yield* electronWindow.currentMainOrFirst;
            if (Option.isSome(mainWindow)) yield* electronWindow.reveal(mainWindow.value);
          }),
        );
      };
      for (const argv of pendingSecondInstances.splice(0)) handleSecondInstance(argv);
    }).pipe(Effect.withSpan("desktop.clerk.configure")),
  });
});

export const layer = Layer.effect(DesktopClerk, make);
