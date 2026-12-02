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

        // Pre-attach session reconciliation loads the extension with allowFileAccess: false.
        openSession = fakeSession;
        yield* service.reconcileSession("env-1", "work", fakeSession);
        expect(loadExtension).toHaveBeenCalledTimes(1);
        expect(loadExtension).toHaveBeenCalledWith(expect.any(String), { allowFileAccess: false });
        expect(reloadSessionGuests).not.toHaveBeenCalled();

        // Incognito never loads extensions.
        yield* service.reconcileSession("env-1", "incognito", fakeSession);
        expect(loadExtension).toHaveBeenCalledTimes(1);

        // Disabling unloads from the open session and reloads guests to clear injected scripts.
        yield* service.setExtensionEnabled({
          environmentId: "env-1",
          profileId: "work",
          extensionId: installed.extensionId,
          enabled: false,
        });
        expect(removeExtension).toHaveBeenCalledWith("electron-id-1");
        expect(reloadSessionGuests).toHaveBeenCalledWith(fakeSession);

        // Policy denial and unreadable policy both fail closed and unload active extensions.
        yield* service.setExtensionEnabled({
          environmentId: "env-1",
          profileId: "work",
          extensionId: installed.extensionId,
          enabled: true,
        });
        expect(loadExtension).toHaveBeenCalledTimes(2);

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
        expect(removeExtension).toHaveBeenCalledWith("electron-id-2");
        expect(reloadSessionGuests).toHaveBeenCalledTimes(2);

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
});
