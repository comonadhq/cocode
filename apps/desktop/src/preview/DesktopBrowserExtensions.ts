import {
  BROWSER_EXTENSION_MAX_ARCHIVE_BYTES,
  BrowserExtensionError,
  type BrowserExtensionId,
  type BrowserExtensionListResult,
  type BrowserExtensionPopupAnchor,
  type BrowserExtensionProfileState,
  type BrowserExtensionRuntimeAction,
  type BrowserExtensionSourceInput,
  type BrowserExtensionTriggerActionResult,
  type BrowserExtensionUpdateResult,
  type InstalledBrowserExtension,
  type StagedBrowserExtension,
} from "@cocode/contracts/browserExtension";
import type { DesktopPreviewListExtensionActionsResult } from "@cocode/contracts/ipc";
import {
  DEFAULT_BROWSER_PROFILE_ID,
  INCOGNITO_BROWSER_PROFILE_ID,
} from "@cocode/contracts/browserProfile";
import { managedPolicyDeniedMessage } from "@cocode/contracts/managedPolicy";
import { makeBrowserExtensionStore } from "@cocode/shared/browserExtensions/importer";
import type { Session } from "electron";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Semaphore from "effect/Semaphore";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopManagedPolicy from "../app/DesktopManagedPolicy.ts";
import * as BrowserSession from "./BrowserSession.ts";
import * as DesktopExtensionHost from "./DesktopExtensionHost.ts";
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
    readonly setExtensionsSuspended: (input: {
      readonly environmentId: string;
      readonly profileId: string;
      readonly suspended: boolean;
    }) => Effect.Effect<BrowserExtensionProfileState, BrowserExtensionError>;
    readonly setExtensionsNativeMessaging: (input: {
      readonly environmentId: string;
      readonly profileId: string;
      readonly enabled: boolean;
    }) => Effect.Effect<BrowserExtensionProfileState, BrowserExtensionError>;
    readonly listExtensionActions: (input: {
      readonly environmentId: string;
      readonly profileId: string;
      readonly tabId?: string;
    }) => Effect.Effect<DesktopPreviewListExtensionActionsResult, BrowserExtensionError>;
    readonly triggerExtensionAction: (input: {
      readonly environmentId: string;
      readonly profileId: string;
      readonly tabId: string;
      readonly extensionId: BrowserExtensionId;
      readonly anchor?: BrowserExtensionPopupAnchor;
    }) => Effect.Effect<BrowserExtensionTriggerActionResult, BrowserExtensionError>;
    readonly closeExtensionPopup: (input?: {
      readonly popupId?: string;
    }) => Effect.Effect<void, BrowserExtensionError>;
    readonly openExtensionOptions: (input: {
      readonly environmentId: string;
      readonly profileId: string;
      readonly tabId: string;
      readonly extensionId: BrowserExtensionId;
    }) => Effect.Effect<void, BrowserExtensionError>;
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
    readonly readPickedArchiveFile: (filePath: string) => Effect.Effect<
      {
        readonly kind: "archive";
        readonly fileName: string;
        readonly format: "zip" | "crx";
        readonly bytesBase64: string;
      },
      BrowserExtensionError
    >;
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
  const extensionHost = Option.getOrUndefined(
    yield* Effect.serviceOption(DesktopExtensionHost.DesktopExtensionHost),
  );
  const fileSystem = yield* FileSystem.FileSystem;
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

  const checkNativeMessagingPolicy = (): Effect.Effect<void, BrowserExtensionError> =>
    managedPolicy.read.pipe(
      Effect.mapError(
        (cause) =>
          new BrowserExtensionError({
            reason: "policy-denied",
            detail: `The managed policy at ${cause.path} could not be read, so browser extension native messaging is not allowed.`,
            cause,
          }),
      ),
      Effect.flatMap((policy) =>
        policy?.document.limits?.browserExtensionNativeMessaging === false
          ? Effect.fail(
              new BrowserExtensionError({
                reason: "policy-denied",
                detail: managedPolicyDeniedMessage(
                  policy.document.organization,
                  "browser extension native messaging",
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
    checkNativeMessagingPolicy,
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
    reconcileOptions?: { readonly reloadOnLoad?: boolean },
  ) {
    const resolvedProfileId = profileId ?? DEFAULT_BROWSER_PROFILE_ID;
    if (resolvedProfileId === INCOGNITO_BROWSER_PROFILE_ID) return;
    const bindingKey = bindingKeyFor(environmentId, resolvedProfileId);

    yield* reconcileGate.withPermit(
      Effect.gen(function* () {
        if (extensionHost !== undefined) {
          yield* extensionHost.attachSession({
            environmentId,
            profileId: resolvedProfileId,
            bindingKey,
            session,
          });
        }
        const desired = yield* store.enabledExtensionDirs(bindingKey, resolvedProfileId);
        const desiredById = new Map(desired.map((item) => [item.extensionId, item]));
        let loaded = loadedBySession.get(session);
        if (loaded === undefined) {
          loaded = new Map();
          loadedBySession.set(session, loaded);
        }
        const errors = new Map<string, string>();
        let unloadedOrReplaced = false;
        let loadedAny = false;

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

        const pendingDesired = desired.filter((item) => {
          const current = loaded.get(item.extensionId);
          return current === undefined || current.directory !== item.directory;
        });

        if (extensionHost !== undefined && pendingDesired.length > 0) {
          const preState = yield* store
            .getProfileState(bindingKey, resolvedProfileId, loadErrorsByBinding.get(bindingKey))
            .pipe(Effect.catch(() => Effect.undefined));
          if (preState !== undefined && !preState.suspended) {
            yield* extensionHost.syncLoadedExtensions({
              environmentId,
              profileId: resolvedProfileId,
              bindingKey,
              session,
              suspended: false,
              nativeMessagingEnabled: preState.nativeMessagingEnabled,
              installed: preState.extensions,
              loaded: desired.map((item) => ({
                extensionId: item.extensionId,
                electronId: loaded.get(item.extensionId)?.electronId ?? item.extensionId,
                directory: item.directory,
              })),
              checkNativeMessagingGate: () =>
                checkPolicy().pipe(Effect.andThen(checkNativeMessagingPolicy())),
            });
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
                detail: "Could not load extension into Electron session.",
                cause,
              }),
          }).pipe(Effect.result);
          if (loadedResult._tag === "Success") {
            loaded.set(item.extensionId, {
              electronId: loadedResult.success.id,
              directory: item.directory,
            });
            loadedAny = true;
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

        if (extensionHost !== undefined) {
          const state = yield* store
            .getProfileState(bindingKey, resolvedProfileId, loadErrorsByBinding.get(bindingKey))
            .pipe(Effect.catch(() => Effect.undefined));
          if (state !== undefined) {
            yield* extensionHost.syncLoadedExtensions({
              environmentId,
              profileId: resolvedProfileId,
              bindingKey,
              session,
              suspended: state.suspended,
              nativeMessagingEnabled: state.nativeMessagingEnabled,
              installed: state.extensions,
              loaded: [...loaded.entries()].map(([extensionId, entry]) => ({
                extensionId,
                electronId: entry.electronId,
                directory: entry.directory,
              })),
              checkNativeMessagingGate: () =>
                checkPolicy().pipe(Effect.andThen(checkNativeMessagingPolicy())),
            });
          }
        }

        if (unloadedOrReplaced || (reconcileOptions?.reloadOnLoad === true && loadedAny)) {
          yield* previewManager.reloadSessionGuests(session);
        }
      }),
    );
  });

  const reconcileOpenSessionIfPresent = Effect.fn(
    "DesktopBrowserExtensions.reconcileOpenSessionIfPresent",
  )(function* (
    environmentId: string,
    profileId: string,
    reconcileOptions?: { readonly reloadOnLoad?: boolean },
  ) {
    const { scope, persistent, namespace } = BrowserSession.resolvePreviewPartitionScope(
      environmentId,
      profileId,
    );
    if (!persistent) return;
    const existing = yield* browserSession
      .getExistingSession(scope, persistent, namespace)
      .pipe(Effect.orElseSucceed(() => undefined));
    if (existing !== undefined) {
      yield* reconcileSession(environmentId, profileId, existing, reconcileOptions);
    }
  });

  return DesktopBrowserExtensions.of({
    listExtensions: Effect.fn("DesktopBrowserExtensions.listExtensions")(function* ({
      environmentId,
      profileId,
    }) {
      const bindingKey = bindingKeyFor(environmentId, profileId);
      return yield* store.listWithState(bindingKey, loadErrorsByBinding.get(bindingKey));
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
      if (!enabled) {
        loadErrorsByBinding.get(bindingKey)?.delete(extensionId);
      }
      yield* reconcileOpenSessionIfPresent(environmentId, profileId);
      const loadError = loadErrorsByBinding.get(bindingKey)?.get(extensionId);
      return loadError === undefined ? updated : { ...updated, loadError };
    }),
    setExtensionsSuspended: Effect.fn("DesktopBrowserExtensions.setExtensionsSuspended")(
      function* ({ environmentId, profileId, suspended }) {
        const bindingKey = bindingKeyFor(environmentId, profileId);
        yield* store.setProfileSuspended(
          bindingKey,
          profileId,
          suspended,
          loadErrorsByBinding.get(bindingKey),
        );
        if (suspended) {
          loadErrorsByBinding.delete(bindingKey);
        }
        yield* reconcileOpenSessionIfPresent(environmentId, profileId, {
          reloadOnLoad: !suspended,
        });
        return yield* store.getProfileState(
          bindingKey,
          profileId,
          loadErrorsByBinding.get(bindingKey),
        );
      },
    ),
    setExtensionsNativeMessaging: Effect.fn(
      "DesktopBrowserExtensions.setExtensionsNativeMessaging",
    )(function* ({ environmentId, profileId, enabled }) {
      const bindingKey = bindingKeyFor(environmentId, profileId);
      const state = yield* store.setProfileNativeMessaging(
        bindingKey,
        profileId,
        enabled,
        loadErrorsByBinding.get(bindingKey),
      );
      if (extensionHost !== undefined) {
        yield* extensionHost.updateProfileFlags({
          bindingKey,
          suspended: state.suspended,
          nativeMessagingEnabled: state.nativeMessagingEnabled,
        });
      }
      return state;
    }),
    listExtensionActions: Effect.fn("DesktopBrowserExtensions.listExtensionActions")(function* ({
      environmentId,
      profileId,
      tabId,
    }) {
      const bindingKey = bindingKeyFor(environmentId, profileId);
      const state = yield* store.getProfileState(
        bindingKey,
        profileId,
        loadErrorsByBinding.get(bindingKey),
      );
      if (extensionHost !== undefined) {
        return yield* extensionHost.listActions({
          bindingKey,
          ...(tabId === undefined ? {} : { tabId }),
          installed: state.extensions,
          suspended: state.suspended,
          nativeMessagingEnabled: state.nativeMessagingEnabled,
        });
      }
      const actions: ReadonlyArray<BrowserExtensionRuntimeAction> = state.extensions
        .filter((ext) => ext.enabled)
        .map((ext) => ({
          extensionId: ext.extensionId,
          title: ext.action?.defaultTitle ?? ext.name,
          badgeText: "",
          ...(ext.action?.defaultIconDataUrl !== undefined
            ? { iconDataUrl: ext.action.defaultIconDataUrl }
            : ext.iconDataUrl !== undefined
              ? { iconDataUrl: ext.iconDataUrl }
              : {}),
          enabled: !state.suspended && ext.loadError === undefined,
          hasPopup: ext.action?.defaultPopupPath !== undefined,
        }));
      return {
        suspended: state.suspended,
        nativeMessagingEnabled: state.nativeMessagingEnabled,
        actions,
      };
    }),
    triggerExtensionAction: Effect.fn("DesktopBrowserExtensions.triggerExtensionAction")(
      function* ({ environmentId, profileId, tabId, extensionId, anchor }) {
        yield* checkPolicy();
        if (extensionHost === undefined) {
          return yield* new BrowserExtensionError({
            reason: "runtime-error",
            detail: "Desktop extension host is not initialized.",
          });
        }
        yield* reconcileOpenSessionIfPresent(environmentId, profileId);
        return yield* extensionHost.triggerAction({
          environmentId,
          profileId,
          bindingKey: bindingKeyFor(environmentId, profileId),
          tabId,
          extensionId,
          ...(anchor === undefined ? {} : { anchor }),
        });
      },
    ),
    closeExtensionPopup: Effect.fn("DesktopBrowserExtensions.closeExtensionPopup")(
      function* (input) {
        if (extensionHost !== undefined) {
          yield* extensionHost.closePopup(input?.popupId);
        }
      },
    ),
    openExtensionOptions: Effect.fn("DesktopBrowserExtensions.openExtensionOptions")(function* ({
      environmentId,
      profileId,
      tabId,
      extensionId,
    }) {
      yield* checkPolicy();
      if (extensionHost === undefined) {
        return yield* new BrowserExtensionError({
          reason: "runtime-error",
          detail: "Desktop extension host is not initialized.",
        });
      }
      yield* reconcileOpenSessionIfPresent(environmentId, profileId);
      yield* extensionHost.openOptions({
        environmentId,
        profileId,
        bindingKey: bindingKeyFor(environmentId, profileId),
        tabId,
        extensionId,
      });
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
        const loadError = loadErrorsByBinding.get(bindingKey)?.get(extensionId);
        if (loadError !== undefined) {
          return {
            status: "updated" as const,
            extension: { ...result.extension, loadError },
          };
        }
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
    readPickedArchiveFile: Effect.fn("DesktopBrowserExtensions.readPickedArchiveFile")(function* (
      filePath: string,
    ) {
      const fileName = path.basename(filePath);
      const lower = fileName.toLowerCase();
      const format = lower.endsWith(".crx") ? "crx" : lower.endsWith(".zip") ? "zip" : null;
      if (format === null) {
        return yield* new BrowserExtensionError({
          reason: "invalid-source",
          detail: "Select a .crx or .zip extension archive.",
        });
      }
      const info = yield* fileSystem.stat(filePath).pipe(
        Effect.mapError(
          (cause) =>
            new BrowserExtensionError({
              reason: "invalid-source",
              detail: "Could not read selected extension archive.",
              cause,
            }),
        ),
      );
      if (Number(info.size) > BROWSER_EXTENSION_MAX_ARCHIVE_BYTES) {
        return yield* new BrowserExtensionError({
          reason: "unsafe-archive",
          detail: "Extension archive exceeds the 25 MB limit.",
        });
      }
      const bytes = yield* fileSystem.readFile(filePath).pipe(
        Effect.mapError(
          (cause) =>
            new BrowserExtensionError({
              reason: "invalid-source",
              detail: "Could not read selected extension archive.",
              cause,
            }),
        ),
      );
      if (bytes.byteLength > BROWSER_EXTENSION_MAX_ARCHIVE_BYTES) {
        return yield* new BrowserExtensionError({
          reason: "unsafe-archive",
          detail: "Extension archive exceeds the 25 MB limit.",
        });
      }
      return {
        kind: "archive" as const,
        fileName,
        format,
        bytesBase64: Buffer.from(bytes).toString("base64"),
      };
    }),
    reconcileSession,
  });
});

export const layer = Layer.effect(DesktopBrowserExtensions, make());
