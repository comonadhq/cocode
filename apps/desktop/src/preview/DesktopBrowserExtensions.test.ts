import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import { ManagedPolicyFileError } from "@cocode/shared/managedPolicyFile";
import type { Session } from "electron";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { expect, vi } from "vite-plus/test";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopManagedPolicy from "../app/DesktopManagedPolicy.ts";
import * as BrowserSession from "./BrowserSession.ts";
import * as DesktopBrowserExtensions from "./DesktopBrowserExtensions.ts";
import * as DesktopExtensionHost from "./DesktopExtensionHost.ts";
import * as DesktopNativeMessaging from "./DesktopNativeMessaging.ts";
import {
  EXTENSION_CALL_CHANNEL,
  type ExtensionCallRequest,
  type ExtensionCallResponse,
} from "./ExtensionPreloadProtocol.ts";
import * as PreviewManager from "./Manager.ts";

it.layer(NodeServices.layer)("DesktopBrowserExtensions", (it) => {
  it.effect(
    "[control:b04-desktop] reconciles extensions before guest attach, unloads and reloads guests on disable, rejects incognito, and fails closed on policy",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "cocode-desktop-ext-" });
        const extDir = path.join(tempDir, "sample-ext");
        yield* fs.makeDirectory(extDir, { recursive: true });
        yield* fs.writeFileString(
          path.join(extDir, "manifest.json"),
          JSON.stringify({
            manifest_version: 3,
            name: "Desktop Helper",
            version: "1.0.0",
            permissions: ["storage"],
          }),
        );

        let policyMode: "allow" | "deny" | "corrupt" = "allow";
        let electronSeq = 0;
        const loadExtension = vi.fn(async (dir: string) => ({
          id: `electron-id-${++electronSeq}`,
          name: "Desktop Helper",
          path: dir,
          url: `chrome-extension://electron-id-${electronSeq}/`,
          version: "1.0.0",
          manifest: {},
        }));
        const removeExtension = vi.fn();
        const fakeSession = {
          extensions: {
            loadExtension,
            removeExtension,
          },
        } as unknown as Session;
        let openSession: Session | undefined = fakeSession;
        const reloadSessionGuests = vi.fn(() => Effect.void);

        const deps = Layer.mergeAll(
          Layer.succeed(DesktopEnvironment.DesktopEnvironment, {
            stateDir: tempDir,
          } as unknown as DesktopEnvironment.DesktopEnvironment["Service"]),
          Layer.succeed(DesktopManagedPolicy.DesktopManagedPolicy, {
            read: Effect.suspend(() => {
              if (policyMode === "corrupt") {
                return Effect.fail(
                  new ManagedPolicyFileError({
                    path: "/etc/cocode/policy.json",
                    reason: "invalid json",
                  }),
                );
              }
              if (policyMode === "deny") {
                return Effect.succeed({
                  source: "/etc/cocode/policy.json",
                  document: {
                    schemaVersion: 1 as const,
                    organization: "Example Corp",
                    limits: { browserExtensions: false },
                  },
                });
              }
              return Effect.undefined;
            }),
          }),
          Layer.succeed(BrowserSession.BrowserSession, {
            getExistingSession: () => Effect.succeed(openSession),
          } as unknown as BrowserSession.BrowserSession["Service"]),
          Layer.succeed(PreviewManager.PreviewManager, {
            reloadSessionGuests,
          } as unknown as PreviewManager.PreviewManager["Service"]),
        );

        const service = yield* DesktopBrowserExtensions.make({
          storeDir: path.join(tempDir, "store"),
        }).pipe(Effect.provide(deps));

        const staged = yield* service.stageExtension({
          environmentId: "env-1",
          profileId: "work",
          source: { kind: "unpacked", directoryPath: extDir },
        });
        openSession = undefined;
        const installed = yield* service.installExtension({
          environmentId: "env-1",
          profileId: "work",
          stagingToken: staged.stagingToken,
        });
        expect(installed.enabled).toBe(true);
        expect(loadExtension).not.toHaveBeenCalled();

        openSession = fakeSession;
        yield* service.reconcileSession("env-1", "work", fakeSession);
        expect(loadExtension).toHaveBeenCalledTimes(1);
        expect(loadExtension).toHaveBeenCalledWith(expect.any(String), { allowFileAccess: false });
        expect(reloadSessionGuests).not.toHaveBeenCalled();

        yield* service.reconcileSession("env-1", "incognito", fakeSession);
        expect(loadExtension).toHaveBeenCalledTimes(1);

        yield* service.setExtensionEnabled({
          environmentId: "env-1",
          profileId: "work",
          extensionId: installed.extensionId,
          enabled: false,
        });
        expect(removeExtension).toHaveBeenCalledWith("electron-id-1");
        expect(reloadSessionGuests).toHaveBeenCalledWith(fakeSession);

        loadExtension.mockRejectedValueOnce(new Error("broken manifest"));
        const failedEnable = yield* service.setExtensionEnabled({
          environmentId: "env-1",
          profileId: "work",
          extensionId: installed.extensionId,
          enabled: true,
        });
        expect(failedEnable.loadError).toBe("Could not load extension into Electron session.");

        openSession = undefined;
        const disabledClosed = yield* service.setExtensionEnabled({
          environmentId: "env-1",
          profileId: "work",
          extensionId: installed.extensionId,
          enabled: false,
        });
        expect(disabledClosed.loadError).toBeUndefined();

        openSession = fakeSession;
        yield* service.setExtensionEnabled({
          environmentId: "env-1",
          profileId: "work",
          extensionId: installed.extensionId,
          enabled: true,
        });
        expect(loadExtension).toHaveBeenCalledTimes(3);

        const hardStopped = yield* service.setExtensionsSuspended({
          environmentId: "env-1",
          profileId: "work",
          suspended: true,
        });
        expect(hardStopped.suspended).toBe(true);
        expect(hardStopped.extensions[0]?.enabled).toBe(true);
        expect(removeExtension).toHaveBeenCalledWith("electron-id-2");
        expect(reloadSessionGuests).toHaveBeenCalledTimes(2);

        const resumed = yield* service.setExtensionsSuspended({
          environmentId: "env-1",
          profileId: "work",
          suspended: false,
        });
        expect(resumed.suspended).toBe(false);
        expect(loadExtension).toHaveBeenCalledTimes(4);
        expect(reloadSessionGuests).toHaveBeenCalledTimes(3);

        const missingArchive = yield* service
          .readPickedArchiveFile(path.join(tempDir, "missing.zip"))
          .pipe(Effect.flip);
        expect(missingArchive.reason).toBe("invalid-source");

        policyMode = "deny";
        const denied = yield* service
          .stageExtension({
            environmentId: "env-1",
            profileId: "work",
            source: { kind: "unpacked", directoryPath: extDir },
          })
          .pipe(Effect.flip);
        expect(denied.reason).toBe("policy-denied");

        yield* service.reconcileSession("env-1", "work", fakeSession);
        expect(removeExtension).toHaveBeenCalledWith("electron-id-3");
        expect(reloadSessionGuests).toHaveBeenCalledTimes(4);

        policyMode = "corrupt";
        const corruptErr = yield* service
          .stageExtension({
            environmentId: "env-1",
            profileId: "work",
            source: { kind: "unpacked", directoryPath: extDir },
          })
          .pipe(Effect.flip);
        expect(corruptErr.reason).toBe("policy-denied");
      }).pipe(Effect.scoped),
  );

  it.effect(
    "[control:desktop-ext-boot-race] [control:desktop-ext-load-failure] [control:desktop-ext-suspended-guard] serves boot SW IPC before loadExtension resolves, evicts failed loads, and remaps mismatched electronIds",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "cocode-desktop-boot-" });
        const extDir = path.join(tempDir, "onepass-mock");
        yield* fs.makeDirectory(extDir, { recursive: true });
        yield* fs.writeFileString(
          path.join(extDir, "manifest.json"),
          JSON.stringify({
            manifest_version: 3,
            name: "1Password Mock",
            version: "1.0.0",
            permissions: ["storage", "tabs"],
            host_permissions: ["<all_urls>"],
            action: {
              default_title: "1Password",
              default_popup: "popup/index.html",
            },
          }),
        );
        yield* fs.makeDirectory(path.join(extDir, "popup"), { recursive: true });
        yield* fs.writeFileString(path.join(extDir, "popup/index.html"), "<html></html>");

        const swHandlersByVersion = new Map<
          number,
          (event: unknown, payload: ExtensionCallRequest) => Promise<ExtensionCallResponse>
        >();
        const swStatusListeners: Array<
          (details: { versionId: number; runningStatus: string }) => void
        > = [];
        const runningWorkers = new Map<
          number,
          {
            readonly versionId: number;
            readonly scope: string;
            readonly isDestroyed: () => boolean;
            readonly send: () => void;
            readonly ipc: {
              readonly handle: (
                channel: string,
                fn: (event: unknown, payload: unknown) => unknown,
              ) => void;
              readonly on: () => void;
            };
          }
        >();

        const registerSw = (versionId: number, electronId: string) => {
          const worker = {
            versionId,
            scope: `chrome-extension://${electronId}/`,
            isDestroyed: () => false,
            send: () => {},
            ipc: {
              handle: (channel: string, fn: (event: unknown, payload: unknown) => unknown) => {
                if (channel === EXTENSION_CALL_CHANNEL) {
                  swHandlersByVersion.set(
                    versionId,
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
          runningWorkers.set(versionId, worker);
          for (const listener of swStatusListeners) {
            listener({ versionId, runningStatus: "starting" });
          }
          return swHandlersByVersion.get(versionId)!;
        };

        let loadMode: "boot-ipc" | "fail" | "remapped" = "boot-ipc";
        let expectedExtensionId = "";
        let bootSetPopupResult: ExtensionCallResponse | undefined;
        let bootTabsQueryResult: ExtensionCallResponse | undefined;
        const remappedElectronId = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

        const loadExtension = vi.fn(async (dir: string) => {
          if (loadMode === "fail") {
            throw new Error("extension load exploded");
          }
          if (loadMode === "remapped") {
            return {
              id: remappedElectronId,
              name: "1Password Mock",
              path: dir,
              url: `chrome-extension://${remappedElectronId}/`,
              version: "1.0.0",
              manifest: {},
            };
          }
          // Electron starts the MV3 service worker during loadExtension, before its Promise resolves.
          const call = registerSw(1, expectedExtensionId);
          bootSetPopupResult = await call(
            {},
            { api: "action", method: "setPopup", args: [{ popup: "" }] },
          );
          bootTabsQueryResult = await call({}, { api: "tabs", method: "query", args: [{}] });
          return {
            id: expectedExtensionId,
            name: "1Password Mock",
            path: dir,
            url: `chrome-extension://${expectedExtensionId}/`,
            version: "1.0.0",
            manifest: {},
          };
        });
        const removeExtension = vi.fn();

        const fakeSession = {
          extensions: { loadExtension, removeExtension },
          serviceWorkers: {
            on: (
              event: string,
              fn: (details: { versionId: number; runningStatus: string }) => void,
            ) => {
              if (event === "running-status-changed") swStatusListeners.push(fn);
            },
            getAllRunning: () =>
              Object.fromEntries(
                [...runningWorkers.entries()].map(([id, worker]) => [id, { scope: worker.scope }]),
              ),
            getWorkerFromVersionID: (id: number) => runningWorkers.get(id),
            startWorkerForScope: async (scope: string) =>
              [...runningWorkers.values()].find((worker) => worker.scope === scope),
          },
        } as unknown as Session;

        const baseDeps = Layer.mergeAll(
          Layer.succeed(DesktopEnvironment.DesktopEnvironment, {
            stateDir: tempDir,
            platform: "darwin",
            processArch: "arm64",
            extensionPreloadPath: "",
          } as unknown as DesktopEnvironment.DesktopEnvironment["Service"]),
          Layer.succeed(DesktopManagedPolicy.DesktopManagedPolicy, {
            read: Effect.undefined,
          }),
          Layer.succeed(BrowserSession.BrowserSession, {
            getExistingSession: () => Effect.succeed(fakeSession),
          } as unknown as BrowserSession.BrowserSession["Service"]),
          Layer.succeed(PreviewManager.PreviewManager, {
            listSessionTabs: vi.fn(() => Effect.succeed([])),
            closeExtensionSessionTabs: vi.fn(() => Effect.void),
            subscribeNavigationEvents: vi.fn(() => Effect.void),
            setExtensionShortcutInterceptor: vi.fn(() => Effect.void),
            reloadSessionGuests: vi.fn(() => Effect.void),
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
          Effect.provide(baseDeps),
        );
        const service = yield* DesktopBrowserExtensions.make({
          storeDir: path.join(tempDir, "store"),
        }).pipe(
          Effect.provide(
            Layer.mergeAll(
              baseDeps,
              Layer.succeed(DesktopExtensionHost.DesktopExtensionHost, host),
            ),
          ),
        );

        const staged = yield* service.stageExtension({
          environmentId: "env-1",
          profileId: "work",
          source: { kind: "unpacked", directoryPath: extDir },
        });
        expectedExtensionId = staged.extensionId;

        const installed = yield* service.installExtension({
          environmentId: "env-1",
          profileId: "work",
          stagingToken: staged.stagingToken,
        });
        expect(installed.extensionId).toBe(expectedExtensionId);
        expect(bootSetPopupResult).toEqual({ ok: true, value: undefined });
        expect(bootTabsQueryResult).toEqual({ ok: true, value: [] });

        // Post-load reconcile preserves boot-time defaultAction overrides (popupPath === null).
        const actionsAfterBoot = yield* service.listExtensionActions({
          environmentId: "env-1",
          profileId: "work",
        });
        expect(actionsAfterBoot.actions[0]?.hasPopup).toBe(false);

        // Failed load evicts any pre-registered host entry so stale SW calls fail as unregistered.
        yield* service.setExtensionEnabled({
          environmentId: "env-1",
          profileId: "work",
          extensionId: expectedExtensionId,
          enabled: false,
        });
        loadMode = "fail";
        const failedEnable = yield* service.setExtensionEnabled({
          environmentId: "env-1",
          profileId: "work",
          extensionId: expectedExtensionId,
          enabled: true,
        });
        expect(failedEnable.loadError).toBe("Could not load extension into Electron session.");
        const staleCall = yield* Effect.promise(() =>
          Promise.resolve(
            swHandlersByVersion.get(1)!({}, { api: "tabs", method: "query", args: [{}] }),
          ),
        );
        expect(staleCall).toEqual({
          ok: false,
          error: "Extension is not registered in this profile.",
        });

        // Mismatched electronId from loadExtension remaps extensionIdByElectronId without leaving the old key.
        yield* service.setExtensionEnabled({
          environmentId: "env-1",
          profileId: "work",
          extensionId: expectedExtensionId,
          enabled: false,
        });
        loadMode = "remapped";
        yield* service.setExtensionEnabled({
          environmentId: "env-1",
          profileId: "work",
          extensionId: expectedExtensionId,
          enabled: true,
        });
        const remappedSwCall = registerSw(2, remappedElectronId);
        expect(
          yield* Effect.promise(() =>
            Promise.resolve(remappedSwCall({}, { api: "tabs", method: "query", args: [{}] })),
          ),
        ).toEqual({ ok: true, value: [] });
        expect(
          yield* Effect.promise(() =>
            Promise.resolve(
              swHandlersByVersion.get(1)!({}, { api: "tabs", method: "query", args: [{}] }),
            ),
          ),
        ).toEqual({ ok: false, error: "Extension is not registered in this profile." });

        // Suspended profile skips pre-registration and rejects extension calls.
        yield* service.setExtensionsSuspended({
          environmentId: "env-1",
          profileId: "work",
          suspended: true,
        });
        const loadCountBeforeSuspendedReconcile = loadExtension.mock.calls.length;
        yield* service.reconcileSession("env-1", "work", fakeSession);
        expect(loadExtension.mock.calls.length).toBe(loadCountBeforeSuspendedReconcile);
        const suspendedCall = yield* Effect.promise(() =>
          Promise.resolve(remappedSwCall({}, { api: "tabs", method: "query", args: [{}] })),
        );
        expect(suspendedCall.ok).toBe(false);
      }).pipe(Effect.scoped),
  );
});
