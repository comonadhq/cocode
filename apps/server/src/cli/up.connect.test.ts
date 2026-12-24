import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as HostProcess from "@cocode/shared/HostProcess";
import * as NetService from "@cocode/shared/Net";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as TestConsole from "effect/testing/TestConsole";
import * as Command from "effect/cli/Command";

import packageJson from "../../package.json" with { type: "json" };
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as BootService from "../cloud/bootService.ts";
import * as CliState from "../cloud/CliState.ts";
import { CLOUD_HOST_REQUEST_SECRET } from "../cloud/config.ts";
import type { LocalHostRequest } from "../cloud/HostEnrollment.ts";
import * as ServerConfig from "../config.ts";
import { resolveCliAuthConfig } from "./config.ts";
import { UpConnectHooks, upCommand } from "./up.ts";

const layerTest = Layer.mergeAll(
  NodeServices.layer,
  NodeCrypto.layer,
  NetService.layer,
  FetchHttpClient.layer,
);

it.layer(layerTest)("cocode up with CoCode Connect", (it) => {
  it.effect.each([{ installed: false }, { installed: true }])(
    "[control:post-140-host-request-disconnect] withdraws the pending request on --no-connect (service installed: $installed)",
    ({ installed }) =>
      Effect.gen(function* () {
        const events: Array<string> = [];
        const fs = yield* FileSystem.FileSystem;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "cocode-up-connect-test-" });
        const secretsDir = `${baseDir}/userdata/secrets`;
        yield* fs.makeDirectory(secretsDir, { recursive: true });
        yield* fs.writeFileString(`${baseDir}/service.env`, "COCODE_LAN=false\n");
        yield* fs.writeFileString(
          `${secretsDir}/${CLOUD_HOST_REQUEST_SECRET}.bin`,
          JSON.stringify({
            requestId: "fixture-request",
            relayUrl: "https://relay.example.test",
            hostKeyThumbprint: "fixture-key",
            maskedAddress: "u***@example.test",
            status: "pending",
            expiresAt: "2030-12-01T00:00:00.000Z",
            lastError: null,
          } satisfies LocalHostRequest),
        );
        const bootService = BootService.BootService.of({
          status: Effect.succeed({
            supported: true,
            installed,
            current: installed,
            unitPath: `${baseDir}/cocode.service`,
            logPath: `${baseDir}/boot-service.log`,
          }),
          withStopped: (operation) => operation,
          restart: Effect.succeed("restarted" as const),
          install: () => Effect.die("unexpected install"),
          uninstall: Effect.succeed(false),
        });

        yield* Command.runWith(upCommand, { version: packageJson.version })([
          "--base-dir",
          baseDir,
          "--no-connect",
        ]).pipe(
          Effect.provideService(BootService.BootService, bootService),
          Effect.provideService(UpConnectHooks, {
            hasCloudPublicConfig: true,
            linkEnvironmentForConnect: () =>
              CliState.setCliDesiredCloudLink(true, "managed").pipe(
                Effect.tap(() => Effect.sync(() => events.push("link"))),
                Effect.as({ identity: "me@example.com" } as const),
              ),
            disconnectCloud: () =>
              CliState.setCliDesiredCloudLink(false).pipe(
                Effect.tap(() => Effect.sync(() => events.push("unlink"))),
                Effect.as({ status: "succeeded" } as const),
              ),
          }),
          Effect.provideService(HostProcess.Environment, {}),
          Effect.provide(
            Layer.mergeAll(
              ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} })),
              Layer.fresh(TestConsole.layer),
            ),
          ),
        );

        expect(events).toEqual(["unlink"]);
      }),
  );

  it.effect("a failed restart after --connect undoes it, then restarts", () =>
    Effect.gen(function* () {
      const events: Array<string> = [];
      const fs = yield* FileSystem.FileSystem;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "cocode-up-connect-test-" });
      yield* fs.writeFileString(`${baseDir}/service.env`, "COCODE_LAN=false\n");
      const status = {
        supported: true,
        installed: true,
        current: true,
        unitPath: "/home/me/.config/systemd/user/cocode.service",
        logPath: "/home/me/.cocode/userdata/logs/boot-service.log",
      };
      const bootService = BootService.BootService.of({
        status: Effect.succeed(status),
        withStopped: (operation) => operation,
        restart: Effect.sync(() => events.push("restart")).pipe(
          Effect.andThen(Effect.fail(new BootService.BootServiceCommandError({ step: "restart" }))),
        ),
        install: () => Effect.die("an installed, current service is not reinstalled"),
        uninstall: Effect.succeed(false),
      });

      const exit = yield* Command.runWith(upCommand, { version: packageJson.version })([
        "--base-dir",
        baseDir,
        "--connect",
      ]).pipe(
        Effect.provideService(BootService.BootService, bootService),
        Effect.provideService(UpConnectHooks, {
          hasCloudPublicConfig: true,
          linkEnvironmentForConnect: () =>
            CliState.setCliDesiredCloudLink(true, "managed").pipe(
              Effect.tap(() => Effect.sync(() => events.push("link"))),
              Effect.as({ identity: "me@example.com" } as const),
            ),
          disconnectCloud: () =>
            CliState.setCliDesiredCloudLink(false).pipe(
              Effect.tap(() => Effect.sync(() => events.push("unlink"))),
              Effect.as({ status: "succeeded" } as const),
            ),
        }),
        Effect.provideService(HostProcess.Environment, {}),
        Effect.provide(
          Layer.mergeAll(
            ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} })),
            Layer.fresh(TestConsole.layer),
          ),
        ),
        Effect.exit,
      );

      expect(exit._tag).toBe("Failure");
      expect(events).toEqual(["link", "restart", "unlink", "restart"]);
      const config = yield* resolveCliAuthConfig(
        { baseDir: Option.some(baseDir) },
        Option.none(),
      ).pipe(Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} }))));
      const persistedLink = yield* Effect.all({
        desired: CliState.readCliDesiredCloudLink,
        mode: CliState.readCliDesiredLinkMode,
      }).pipe(
        Effect.provide(ServerSecretStore.layer.pipe(Layer.provide(ServerConfig.layer(config)))),
      );
      expect(persistedLink).toEqual({ desired: false, mode: "managed" });
      expect(yield* fs.readFileString(`${baseDir}/service.env`)).toBe("COCODE_LAN=false\n");
    }),
  );
});
