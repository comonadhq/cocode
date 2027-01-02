// oxlint-disable effecttsgo/node-builtin-import -- CLI integration exercises the Node HTTP boundary.
import * as NodeHttp from "node:http";

import * as HostProcess from "@cocode/shared/HostProcess";
import * as RelayClient from "@cocode/shared/relayClient";
import { assert, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as TestConsole from "effect/testing/TestConsole";

import { layerCliRuntime, runCliWith } from "../binCli.ts";
import {
  CLOUD_CLI_DESIRED_LINK_SECRET,
  CLOUD_CLI_LINK_REQUESTED_SECRET,
} from "../cloud/CliState.ts";
import {
  CLOUD_LINK_REVOKED,
  CLOUD_LINKED_USER_ID,
  RELAY_ENVIRONMENT_CREDENTIAL_SECRET,
} from "../cloud/config.ts";
import {
  makePersistedServerRuntimeState,
  persistServerRuntimeState,
} from "../serverRuntimeState.ts";
import { acquireRelayClientForLink } from "./connect.ts";
import { resolveHostCliCommand } from "./invocation.ts";

const managedExecutable = {
  status: "available",
  executablePath: "/tmp/cloudflared",
  source: "managed",
  version: RelayClient.CLOUDFLARED_VERSION,
} as const;

it.effect("does not install the relay client when the user declines the managed download", () =>
  Effect.gen(function* () {
    let installCalls = 0;
    const result = yield* acquireRelayClientForLink(
      {
        resolve: Effect.succeed({
          status: "missing",
          version: RelayClient.CLOUDFLARED_VERSION,
        }),
        install: Effect.sync(() => {
          installCalls += 1;
          return managedExecutable;
        }),
        installWithProgress: () =>
          Effect.sync(() => {
            installCalls += 1;
            return managedExecutable;
          }),
        pruneManagedVersions: Effect.void,
      },
      () => Effect.succeed(false),
      () => Effect.void,
    );

    assert.isTrue(Option.isNone(result));
    assert.equal(installCalls, 0);
  }),
);

it.layer(layerCliRuntime)("cocode connect unlink and status", (it) => {
  const managedLink = { [CLOUD_CLI_DESIRED_LINK_SECRET]: "managed" };
  const runConnect = (
    recordedPid: number,
    command: "unlink" | "status" | "publish" = "unlink",
    secrets: Readonly<Record<string, string>> = {},
  ) =>
    Effect.gen(function* () {
      const requests: Array<string> = [];
      const warnings: Array<string> = [];
      const server = yield* Effect.acquireRelease(
        Effect.callback<NodeHttp.Server>((resume) => {
          const listening = NodeHttp.createServer((request, response) => {
            requests.push(`${request.method} ${request.url}`);
            response.writeHead(200, { "content-type": "application/json" });
            response.end(JSON.stringify({ ok: true, endpointRuntimeStatus: null }));
          });
          listening.listen(0, "127.0.0.1", () => resume(Effect.succeed(listening)));
        }),
        (listening) => Effect.sync(() => listening.close()),
      );
      const address = server.address();
      if (address === null || typeof address === "string") {
        return yield* Effect.die(new Error("Expected a TCP address"));
      }

      const fs = yield* FileSystem.FileSystem;
      const baseDir = yield* fs.makeTempDirectoryScoped({
        prefix: "cocode-connect-unlink-test-",
      });
      const state = yield* makePersistedServerRuntimeState({
        config: { host: "127.0.0.1", devUrl: undefined },
        port: address.port,
      });
      yield* persistServerRuntimeState({
        path: `${baseDir}/userdata/server-runtime.json`,
        state: { ...state, pid: recordedPid },
      });
      yield* fs.makeDirectory(`${baseDir}/userdata/secrets`, { recursive: true });
      for (const [name, value] of Object.entries(secrets)) {
        yield* fs.writeFileString(`${baseDir}/userdata/secrets/${name}.bin`, value);
      }

      yield* runCliWith(["connect", command, "--base-dir", baseDir], {
        version: "0.0.0",
        cloudEnabled: true,
      }).pipe(
        // TestConsole has no reader for Console.warn.
        Effect.updateService(Console.Console, (console) => ({
          ...console,
          warn: (...args: ReadonlyArray<unknown>) => {
            warnings.push(args.join(" "));
          },
        })),
      );

      return { baseDir, requests, warnings, printed: (yield* TestConsole.logLines).join("\n") };
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(
          ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} })),
          Layer.fresh(TestConsole.layer),
        ),
      ),
    );

  // Above Linux's PID ceiling, as in pair.test.ts: no process can hold it.
  const deadPid = 4_194_305;

  it.effect("does not send a token to whatever took over a dead server's port", () =>
    Effect.gen(function* () {
      const { requests } = yield* runConnect(deadPid);

      assert.deepEqual(requests, []);
    }),
  );

  it.effect("status does not send a token to whatever took over a dead server's port", () =>
    Effect.gen(function* () {
      const { requests } = yield* runConnect(deadPid, "status", managedLink);

      assert.deepEqual(requests, []);
    }),
  );

  it.effect("[control:nightly-cli-home] status suggestions keep the selected home", () =>
    Effect.gen(function* () {
      const { baseDir, printed } = yield* runConnect(deadPid, "status", managedLink);
      assert.include(printed, `connect link --base-dir ${baseDir}`);
      assert.include(printed, `service status --base-dir ${baseDir}`);
    }),
  );

  it.effect("status asks a running server to check reachability", () =>
    Effect.gen(function* () {
      const { requests } = yield* runConnect(process.pid, "status", managedLink);

      assert.deepEqual(requests, ["POST /api/connect/reachability"]);
    }),
  );

  it.effect.each([
    { command: "status", says: "removed from CoCode Connect" },
    { command: "publish", says: "no longer linked to CoCode Connect" },
  ] as const)(
    "$command tells a deregistered publish-only host how to link again without a tunnel",
    ({ command, says }) =>
      Effect.gen(function* () {
        const { baseDir, printed } = yield* runConnect(deadPid, command, {
          [CLOUD_CLI_DESIRED_LINK_SECRET]: "publish_only",
          [CLOUD_LINKED_USER_ID]: "user-123",
          [RELAY_ENVIRONMENT_CREDENTIAL_SECRET]: "credential",
          [CLOUD_LINK_REVOKED]: "true",
        });
        const link = yield* resolveHostCliCommand("connect link", [
          "--base-dir",
          baseDir,
          "--publish-only",
        ]);
        assert.include(printed, says);
        assert.include(printed, `Run \`${link.command}\` to link`);
      }),
  );

  it.effect("asks a running server to stop its tunnel", () =>
    Effect.gen(function* () {
      const { baseDir, requests, printed, warnings } = yield* runConnect(process.pid);

      assert.deepEqual(requests, ["POST /api/connect/unlink"]);
      assert.include(printed, "CoCode Connect is disabled locally.");
      assert.notInclude(warnings.join("\n"), "cloudflared process");
      const { command } = yield* resolveHostCliCommand("connect login", ["--base-dir", baseDir]);
      assert.include(warnings.join("\n"), command);
    }),
  );
});

it.layer(layerCliRuntime)("connect under a managed policy", (it) => {
  it.effect(
    "[control:policy-cli-connect-link] refuses to link when the policy turns Connect off",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "cocode-connect-policy-" });
        const policyPath = `${baseDir}/policy.json`;
        yield* fs.writeFileString(
          policyPath,
          JSON.stringify({
            schemaVersion: 1,
            organization: "Example Corp",
            limits: { connect: false },
          }),
        );
        const refused = yield* runCliWith(
          ["connect", "link", "--headless", "--base-dir", baseDir],
          {
            version: "0.0.0",
            cloudEnabled: true,
          },
        ).pipe(
          Effect.provide(
            ConfigProvider.layer(
              ConfigProvider.fromEnv({ env: { COCODE_DEV_MANAGED_POLICY_PATH: policyPath } }),
            ),
          ),
          Effect.flip,
        );
        assert.equal(refused.message, "Example Corp's policy does not allow CoCode Connect.");
        assert.notInclude((yield* TestConsole.logLines).join("\n"), "CoCode Connect\n");
      }).pipe(Effect.scoped, Effect.provide(Layer.fresh(TestConsole.layer))),
  );
});

it.layer(layerCliRuntime)("cocode connect link next step", (it) => {
  it.effect(
    "requests a fresh link and tells the user to restart a running server, not to start one",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "cocode-connect-link-test-" });
        const relayClientPath = `${baseDir}/bin/cloudflared`;
        yield* fs.makeDirectory(`${baseDir}/bin`, { recursive: true });
        yield* fs.writeFileString(
          relayClientPath,
          `#!/bin/sh\necho "cloudflared version ${RelayClient.CLOUDFLARED_VERSION}"\n`,
        );
        yield* fs.chmod(relayClientPath, 0o755);
        yield* fs.makeDirectory(`${baseDir}/userdata/secrets`, { recursive: true });
        yield* fs.writeFileString(
          `${baseDir}/userdata/secrets/cloud-cli-oauth-token.bin`,
          JSON.stringify({
            accessToken: "access",
            refreshToken: "refresh",
            expiresAtEpochMs: 4_102_444_800_000,
            identity: "user@example.com",
          }),
        );
        const state = yield* makePersistedServerRuntimeState({
          config: { host: "127.0.0.1", devUrl: undefined },
          port: 3773,
        });
        yield* persistServerRuntimeState({
          path: `${baseDir}/userdata/server-runtime.json`,
          state: { ...state, pid: process.pid },
        });

        yield* runCliWith(["connect", "link", "--headless", "--base-dir", baseDir], {
          version: "0.0.0",
          cloudEnabled: true,
        }).pipe(
          Effect.provide(
            ConfigProvider.layer(
              ConfigProvider.fromEnv({ env: { COCODE_CLOUDFLARED_PATH: relayClientPath } }),
            ),
          ),
        );

        const printed = (yield* TestConsole.logLines).join("\n");
        const restart = yield* resolveHostCliCommand("service restart", ["--base-dir", baseDir]);
        const serve = yield* resolveHostCliCommand("serve", ["--base-dir", baseDir]);
        assert.include(printed, "✓ Authorized as user@example.com");
        assert.include(printed, `\`${restart.command}\``);
        assert.notInclude(printed, `\`${serve.command}\``);
        assert.isTrue(
          yield* fs.exists(`${baseDir}/userdata/secrets/${CLOUD_CLI_LINK_REQUESTED_SECRET}.bin`),
        );
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.merge(Layer.succeed(HostProcess.Environment, {}), Layer.fresh(TestConsole.layer)),
        ),
      ),
  );
});
