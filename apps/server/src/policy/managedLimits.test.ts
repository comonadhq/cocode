import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { SERVER_EXIT_CODE_MANAGED_POLICY } from "@cocode/contracts/desktopBootstrap";
import type { ManagedPolicyDocument } from "@cocode/contracts/managedPolicy";
import * as HostProcess from "@cocode/shared/HostProcess";
import { layerTailscaleServeOwnership, TAILSCALE_SERVE_ROUTES_FILENAME } from "@cocode/tailscale";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Runtime from "effect/Runtime";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as EnvironmentAuthPolicy from "../auth/EnvironmentAuthPolicy.ts";
import * as ServerConfig from "../config.ts";
import * as ProcessRunner from "../processRunner.ts";
import { prepareServerStartup } from "../server.ts";
import * as ServerOwnership from "../serverOwnership.ts";
import * as ManagedLimits from "./managedLimits.ts";
import * as ManagedPolicy from "./ManagedPolicy.ts";

const desktopAndLocal = {
  document: {
    schemaVersion: 1 as const,
    organization: "Example Corp",
    limits: { clients: ["desktop", "local-browser"] },
  } satisfies ManagedPolicyDocument,
};

it.effect(
  "[control:policy-bind-loopback] binds only the loopback address it approved when remote clients are not allowed",
  () =>
    Effect.gen(function* () {
      const bind = (
        host: string | undefined,
        policy: { readonly document: ManagedPolicyDocument | undefined } = desktopAndLocal,
      ) =>
        ManagedLimits.checkServerReachability(policy, {
          authPolicy: EnvironmentAuthPolicy.resolveServerAuthPolicy({ mode: "web", host }),
          host,
          tailscaleServeEnabled: false,
        });
      assert.equal(
        (yield* bind("0.0.0.0").pipe(Effect.flip)).message,
        "Example Corp's policy does not allow remote clients, so the server cannot listen on 0.0.0.0.",
      );
      for (const host of ["", "127.office.example", "127.0.0.1e0"]) {
        const error = yield* bind(host).pipe(Effect.flip);
        assert.include(error.message, "does not allow remote clients", host);
      }
      for (const [host, address] of [
        [undefined, "127.0.0.1"],
        ["localhost", "127.0.0.1"],
        ["127.0.0.2", "127.0.0.2"],
        ["[::1]", "::1"],
      ] as const) {
        assert.equal(yield* bind(host), address);
      }
      const service = yield* ManagedLimits.checkServerReachability(desktopAndLocal, {
        authPolicy: "remote-reachable",
        host: "0.0.0.0",
        tailscaleServeEnabled: false,
        privateNetworkOnly: true,
      }).pipe(Effect.flip);
      assert.include(service.message, "set COCODE_HOST=127.0.0.1 in its service.env");
      const serve = yield* ManagedLimits.checkServerReachability(desktopAndLocal, {
        authPolicy: "loopback-browser",
        host: undefined,
        tailscaleServeEnabled: true,
      }).pipe(Effect.flip);
      assert.include(serve.message, "so Tailscale Serve cannot be turned on");
      assert.equal(yield* bind("localhost", { document: undefined }), "localhost");
      assert.equal(yield* bind(undefined, { document: undefined }), "127.0.0.1");
    }),
);

it.effect(
  "refuses a desktop server that the policy leaves out with the managed policy exit code",
  () =>
    Effect.gen(function* () {
      const refused = yield* ManagedLimits.checkServerReachability(
        {
          document: {
            schemaVersion: 1,
            organization: "Example Corp",
            limits: { clients: ["local-browser", "remote"] },
          },
        },
        {
          authPolicy: EnvironmentAuthPolicy.resolveServerAuthPolicy({
            mode: "desktop",
            host: "127.0.0.1",
          }),
          host: "127.0.0.1",
          tailscaleServeEnabled: false,
        },
      ).pipe(Effect.flip);
      assert.equal(refused.message, "Example Corp's policy does not allow the desktop app.");
      assert.equal(Runtime.getErrorExitCode(refused), SERVER_EXIT_CODE_MANAGED_POLICY);
    }),
);

it.effect("refuses to run without authentication under a policy that sets no limits", () =>
  Effect.gen(function* () {
    const refused = yield* ManagedLimits.checkServerReachability(
      { document: { schemaVersion: 1, organization: "Example Corp" } },
      { authPolicy: "unsafe-no-auth", host: undefined, tailscaleServeEnabled: false },
    ).pipe(Effect.flip);
    assert.equal(
      refused.message,
      "Example Corp's policy does not allow running without authentication.",
    );
  }),
);

it.effect(
  "[control:s2-serve-startup-order] sweeps verified Serve routes after ownership acquisition and before reachability refusal with zero spawns when empty",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const calls: Array<ReadonlyArray<string>> = [];
      let activeDnsName = "host-a.tail.ts.net";
      let serveStatusOk = true;
      let serveStatusJson = JSON.stringify({
        Web: {
          "host-a.tail.ts.net:443": {
            Handlers: { "/": { Proxy: "http://127.0.0.1:3773" } },
          },
        },
      });
      const spawner = ChildProcessSpawner.make((command) => {
        const args = ChildProcess.isStandardCommand(command) ? command.args.map(String) : [];
        calls.push(args);
        const stdout =
          args[0] === "status"
            ? JSON.stringify({
                BackendState: "Running",
                Self: { DNSName: `${activeDnsName}.`, CapMap: { https: [] } },
              })
            : args[0] === "serve" && args[1] === "status"
              ? serveStatusJson
              : "";
        const exitCode = args[0] === "serve" && args[1] === "status" && !serveStatusOk ? 1 : 0;
        return Effect.succeed(
          ChildProcessSpawner.makeHandle({
            pid: ChildProcessSpawner.ProcessId(1),
            exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(exitCode)),
            exitStatus: Effect.succeed({
              _tag: "Exited",
              code: ChildProcessSpawner.ExitCode(exitCode),
            }),
            isRunning: Effect.succeed(false),
            kill: () => Effect.void,
            unref: Effect.succeed(Effect.void),
            stdin: Sink.drain,
            stdout: Stream.make(new TextEncoder().encode(stdout)),
            stderr: Stream.empty,
            all: Stream.empty,
            getInputFd: () => Sink.drain,
            getOutputFd: () => Stream.empty,
          }),
        );
      });

      const makeConfig = (dir: string, tailscaleServeEnabled: boolean) =>
        Effect.gen(function* () {
          const base = yield* ServerConfig.ServerConfig.pipe(
            Effect.provide(ServerConfig.layerTest(process.cwd(), dir)),
          );
          return { ...base, tailscaleServeEnabled };
        });

      const runStartup = (
        config: ServerConfig.ServerConfig["Service"],
        policy?: ManagedPolicyDocument,
      ) =>
        Effect.scoped(prepareServerStartup({ config })).pipe(
          Effect.provide(
            Layer.mergeAll(
              ManagedPolicy.layerTest(policy),
              Layer.effect(
                ServerOwnership.ServerOwnership,
                ServerOwnership.acquireServerOwnership(config.serverRuntimeStatePath),
              ),
              layerTailscaleServeOwnership(config.stateDir).pipe(
                Layer.provide(Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner)),
                Layer.provide(Layer.succeed(HostProcess.Platform, "linux")),
              ),
            ),
          ),
        );

      // 1) No provenance file -> zero tailscale subprocess spawns.
      const emptyDir = yield* fs.makeTempDirectoryScoped({ prefix: "cocode-s2-serve-empty-" });
      const emptyConfig = yield* makeConfig(emptyDir, false);
      const emptyStarted = yield* runStartup(emptyConfig, desktopAndLocal.document);
      assert.equal(emptyStarted.bindHost, "127.0.0.1");
      assert.deepEqual(calls, []);

      // 2) Ownership contention fails before sweeping Serve routes (0 tailscale spawns).
      const contendedDir = yield* fs.makeTempDirectoryScoped({
        prefix: "cocode-s2-serve-contended-",
      });
      const contendedConfig = yield* makeConfig(contendedDir, false);
      yield* fs.makeDirectory(contendedConfig.stateDir, { recursive: true });
      yield* fs.writeFileString(
        path.join(contendedConfig.stateDir, TAILSCALE_SERVE_ROUTES_FILENAME),
        JSON.stringify({
          version: 1,
          routes: [
            {
              ownerId: "owner-1",
              magicDnsName: "host-a.tail.ts.net",
              servePort: 443,
              mount: "/",
              localHost: "127.0.0.1",
              localPort: 3773,
              state: "owned",
            },
          ],
        }),
      );
      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* ServerOwnership.acquireServerOwnership(contendedConfig.serverRuntimeStatePath);
          const ownerErr = yield* runStartup(contendedConfig).pipe(Effect.flip);
          assert.equal(ownerErr._tag, "ServerAlreadyRunningError");
        }),
      );
      assert.deepEqual(calls, []);

      // 3) Unreadable status or MagicDNS mismatch makes 0 destructive `off` calls and retains record.
      serveStatusOk = false;
      const refusedWhileUnreadable = yield* runStartup(
        { ...contendedConfig, tailscaleServeEnabled: true },
        desktopAndLocal.document,
      ).pipe(Effect.flip);
      assert.equal(refusedWhileUnreadable._tag, "ManagedPolicyRefusedError");
      assert.deepEqual(
        calls.filter((args) => args.includes("off")),
        [],
      );
      assert.isTrue(
        yield* fs.exists(path.join(contendedConfig.stateDir, TAILSCALE_SERVE_ROUTES_FILENAME)),
      );

      calls.length = 0;
      serveStatusOk = true;
      activeDnsName = "host-b.tail.ts.net";
      const refusedWhileMismatched = yield* runStartup(
        { ...contendedConfig, tailscaleServeEnabled: true },
        desktopAndLocal.document,
      ).pipe(Effect.flip);
      assert.equal(refusedWhileMismatched._tag, "ManagedPolicyRefusedError");
      assert.deepEqual(
        calls.filter((args) => args.includes("off")),
        [],
      );
      assert.isTrue(
        yield* fs.exists(path.join(contendedConfig.stateDir, TAILSCALE_SERVE_ROUTES_FILENAME)),
      );

      // 4) Once live status matches, sweepRecorded closes the route BEFORE reachability refuses.
      calls.length = 0;
      activeDnsName = "host-a.tail.ts.net";
      const refusedAfterSweep = yield* runStartup(
        { ...contendedConfig, tailscaleServeEnabled: true },
        desktopAndLocal.document,
      ).pipe(Effect.flip);
      assert.equal(refusedAfterSweep._tag, "ManagedPolicyRefusedError");
      assert.deepEqual(
        calls.filter((args) => args.includes("off")),
        [["serve", "--https=443", "--set-path=/", "off"]],
      );
      assert.isFalse(
        yield* fs.exists(path.join(contendedConfig.stateDir, TAILSCALE_SERVE_ROUTES_FILENAME)),
      );
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          NodeServices.layer,
          NodeCrypto.layer,
          ProcessRunner.layer.pipe(Layer.provide(NodeServices.layer)),
        ),
      ),
    ),
);
