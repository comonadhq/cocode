import {
  BrowserExtensionError,
  type BrowserExtensionId,
  type BrowserExtensionListResult,
  type BrowserExtensionSourceInput,
  type BrowserExtensionUpdateResult,
  DEFAULT_BROWSER_PROFILE_ID,
  INCOGNITO_BROWSER_PROFILE_ID,
  type InstalledBrowserExtension,
  type StagedBrowserExtension,
  managedPolicyDeniedMessage,
} from "@cocode/contracts";
import { makeBrowserExtensionStore } from "@cocode/shared/browserExtensions/importer";
import type { Session } from "electron";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Semaphore from "effect/Semaphore";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopManagedPolicy from "../app/DesktopManagedPolicy.ts";
import * as BrowserSession from "./BrowserSession.ts";
import * as PreviewManager from "./Manager.ts";

interface LoadedDesktopExtension {
  readonly electronId: string;
  readonly directory: string;
}

export class DesktopBrowserExtensions extends Context.Service<
  DesktopBrowserExtensions,
  {
    readonly listExtensions: (input: {
      readonly environmentId: string;
      readonly profileId: string;
    }) => Effect.Effect<BrowserExtensionListResult, BrowserExtensionError>;
    readonly stageExtension: (input: {
      readonly environmentId: string;
      readonly profileId: string;
      readonly source: BrowserExtensionSourceInput;
    }) => Effect.Effect<StagedBrowserExtension, BrowserExtensionError>;
    readonly installExtension: (input: {
      readonly environmentId: string;
      readonly profileId: string;
      readonly stagingToken: string;
    }) => Effect.Effect<InstalledBrowserExtension, BrowserExtensionError>;
    readonly setExtensionEnabled: (input: {
      readonly environmentId: string;
      readonly profileId: string;
      readonly extensionId: BrowserExtensionId;
      readonly enabled: boolean;
    }) => Effect.Effect<InstalledBrowserExtension, BrowserExtensionError>;
    readonly uninstallExtension: (input: {
      readonly environmentId: string;
      readonly profileId: string;
      readonly extensionId: BrowserExtensionId;
    }) => Effect.Effect<void, BrowserExtensionError>;
    readonly updateExtension: (input: {
      readonly environmentId: string;
      readonly profileId: string;
      readonly extensionId: BrowserExtensionId;
    }) => Effect.Effect<BrowserExtensionUpdateResult, BrowserExtensionError>;
    readonly clearProfileExtensions: (input: {
      readonly environmentId: string;
      readonly profileId: string;
    }) => Effect.Effect<void, BrowserExtensionError>;
    readonly reconcileSession: (
      environmentId: string,
      profileId: string | undefined,
      browserSession: Session,
    ) => Effect.Effect<void>;
  }
>()("@cocode/desktop/preview/DesktopBrowserExtensions") {}

const bindingKeyFor = (environmentId: string, profileId: string): string =>
  JSON.stringify([environmentId, profileId]);

export interface DesktopBrowserExtensionsOptions {
  readonly storeDir?: string;
  readonly fetchImpl?: typeof fetch;
  readonly publisherKeyHashes?: ReadonlySet<string>;
}

/** @public */
export const make = Effect.fn("DesktopBrowserExtensions.make")(function* (
  options: DesktopBrowserExtensionsOptions = {},
) {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const managedPolicy = yield* DesktopManagedPolicy.DesktopManagedPolicy;
  const browserSession = yield* BrowserSession.BrowserSession;
  const previewManager = yield* PreviewManager.PreviewManager;
  const path = yield* Path.Path;
  const reconcileGate = yield* Semaphore.make(1);

  const checkPolicy = (): Effect.Effect<void, BrowserExtensionError> =>
    managedPolicy.read.pipe(
      Effect.mapError(
        (cause) =>
          new BrowserExtensionError({
            reason: "policy-denied",
            detail: `The managed policy at ${cause.path} could not be read, so browser extensions are not allowed.`,
            cause,
          }),
      ),
      Effect.flatMap((policy) =>
        policy?.document.limits?.browserExtensions === false
          ? Effect.fail(
              new BrowserExtensionError({
                reason: "policy-denied",
                detail: managedPolicyDeniedMessage(
                  policy.document.organization,
                  "installing or running browser extensions",
                ),
              }),
            )
          : Effect.void,
      ),
    );

  const store = yield* makeBrowserExtensionStore({
    storeDir: options.storeDir ?? path.join(environment.stateDir, "desktop-browser-extensions"),
    chromeVersion: process.versions.chrome || "158.0.0.0",
    checkPolicy,
    ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
    ...(options.publisherKeyHashes === undefined
      ? {}
      : { publisherKeyHashes: options.publisherKeyHashes }),
  });

  const loadedBySession = new WeakMap<Session, Map<string, LoadedDesktopExtension>>();
  const loadErrorsByBinding = new Map<string, Map<string, string>>();

  const reconcileSession = Effect.fn("DesktopBrowserExtensions.reconcileSession")(function* (
    environmentId: string,
    profileId: string | undefined,
    session: Session,
  ) {
    const resolvedProfileId = profileId ?? DEFAULT_BROWSER_PROFILE_ID;
    if (resolvedProfileId === INCOGNITO_BROWSER_PROFILE_ID) return;
    const bindingKey = bindingKeyFor(environmentId, resolvedProfileId);

    yield* reconcileGate.withPermit(
      Effect.gen(function* () {
        const desired = yield* store.enabledExtensionDirs(bindingKey, resolvedProfileId);
        const desiredById = new Map(desired.map((item) => [item.extensionId, item]));
        let loaded = loadedBySession.get(session);
        if (loaded === undefined) {
          loaded = new Map();
          loadedBySession.set(session, loaded);
        }
        const errors = new Map<string, string>();
        let unloadedOrReplaced = false;

        for (const [extensionId, current] of loaded.entries()) {
          const next = desiredById.get(extensionId);
          if (next === undefined || next.directory !== current.directory) {
            yield* Effect.try({
              try: () => session.extensions.removeExtension(current.electronId),
              catch: (cause) =>
                new BrowserExtensionError({
                  reason: "runtime-error",
                  detail: "Failed to unload desktop browser extension.",
                  cause,
                }),
            }).pipe(
              Effect.tapError((cause) =>
                Effect.logWarning("Failed to unload desktop browser extension.", {
                  extensionId,
                  cause,
                }),
              ),
              Effect.ignore,
            );
            loaded.delete(extensionId);
            unloadedOrReplaced = true;
          }
        }

        for (const item of desired) {
          const current = loaded.get(item.extensionId);
          if (current !== undefined && current.directory === item.directory) continue;
          const loadedResult = yield* Effect.tryPromise({
            try: () => session.extensions.loadExtension(item.directory, { allowFileAccess: false }),
            catch: (cause) =>
              new BrowserExtensionError({
                reason: "runtime-error",
                detail:
                  cause instanceof Error
                    ? cause.message
                    : "Could not load extension into Electron session.",
                cause,
              }),
          }).pipe(Effect.result);
          if (loadedResult._tag === "Success") {
            loaded.set(item.extensionId, {
              electronId: loadedResult.success.id,
              directory: item.directory,
            });
          } else {
            errors.set(item.extensionId, loadedResult.failure.detail);
            yield* Effect.logWarning("Failed to load desktop browser extension.", {
              extensionId: item.extensionId,
              directory: item.directory,
              cause: loadedResult.failure,
            });
          }
        }

        if (errors.size === 0) {
          loadErrorsByBinding.delete(bindingKey);
        } else {
          loadErrorsByBinding.set(bindingKey, errors);
        }

        if (unloadedOrReplaced) {
          yield* previewManager.reloadSessionGuests(session);
        }
      }),
    );
  });

  const reconcileOpenSessionIfPresent = Effect.fn(
    "DesktopBrowserExtensions.reconcileOpenSessionIfPresent",
  )(function* (environmentId: string, profileId: string) {
    const { scope, persistent, namespace } = BrowserSession.resolvePreviewPartitionScope(
      environmentId,
      profileId,
    );
    if (!persistent) return;
    const existing = yield* browserSession
      .getExistingSession(scope, persistent, namespace)
      .pipe(Effect.orElseSucceed(() => undefined));
    if (existing !== undefined) {
      yield* reconcileSession(environmentId, profileId, existing);
    }
  });

  return DesktopBrowserExtensions.of({
    listExtensions: Effect.fn("DesktopBrowserExtensions.listExtensions")(function* ({
      environmentId,
      profileId,
    }) {
      const bindingKey = bindingKeyFor(environmentId, profileId);
      const extensions = yield* store.list(bindingKey, loadErrorsByBinding.get(bindingKey));
      return { extensions };
    }),
    stageExtension: Effect.fn("DesktopBrowserExtensions.stageExtension")(function* ({
      environmentId,
      profileId,
      source,
    }) {
      return yield* store.stage(bindingKeyFor(environmentId, profileId), profileId, source);
    }),
    installExtension: Effect.fn("DesktopBrowserExtensions.installExtension")(function* ({
      environmentId,
      profileId,
      stagingToken,
    }) {
      const bindingKey = bindingKeyFor(environmentId, profileId);
      const installed = yield* store.install(bindingKey, profileId, stagingToken);
      yield* reconcileOpenSessionIfPresent(environmentId, profileId);
      const loadError = loadErrorsByBinding.get(bindingKey)?.get(installed.extensionId);
      return loadError === undefined ? installed : { ...installed, loadError };
    }),
    setExtensionEnabled: Effect.fn("DesktopBrowserExtensions.setExtensionEnabled")(function* ({
      environmentId,
      profileId,
      extensionId,
      enabled,
    }) {
      const bindingKey = bindingKeyFor(environmentId, profileId);
      const updated = yield* store.setEnabled(bindingKey, profileId, extensionId, enabled);
      yield* reconcileOpenSessionIfPresent(environmentId, profileId);
      const loadError = loadErrorsByBinding.get(bindingKey)?.get(extensionId);
      return loadError === undefined ? updated : { ...updated, loadError };
    }),
    uninstallExtension: Effect.fn("DesktopBrowserExtensions.uninstallExtension")(function* ({
      environmentId,
      profileId,
      extensionId,
    }) {
      const bindingKey = bindingKeyFor(environmentId, profileId);
      yield* store.uninstall(bindingKey, profileId, extensionId);
      loadErrorsByBinding.get(bindingKey)?.delete(extensionId);
      yield* reconcileOpenSessionIfPresent(environmentId, profileId);
    }),
    updateExtension: Effect.fn("DesktopBrowserExtensions.updateExtension")(function* ({
      environmentId,
      profileId,
      extensionId,
    }) {
      const bindingKey = bindingKeyFor(environmentId, profileId);
      const result = yield* store.update(bindingKey, profileId, extensionId);
      if (result.status === "updated") {
        yield* reconcileOpenSessionIfPresent(environmentId, profileId);
      }
      return result;
    }),
    clearProfileExtensions: Effect.fn("DesktopBrowserExtensions.clearProfileExtensions")(
      function* ({ environmentId, profileId }) {
        const bindingKey = bindingKeyFor(environmentId, profileId);
        yield* store.clearBindings([bindingKey]);
        loadErrorsByBinding.delete(bindingKey);
        yield* reconcileOpenSessionIfPresent(environmentId, profileId);
      },
    ),
    reconcileSession,
  });
});

export const layer = Layer.effect(DesktopBrowserExtensions, make());
