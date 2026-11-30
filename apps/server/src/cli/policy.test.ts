import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@cocode/shared/HostProcess";
import * as NetService from "@cocode/shared/Net";
import { ManagedPolicyFileError } from "@cocode/shared/managedPolicyFile";
import { PersistedServerRuntimeState } from "@cocode/shared/serverRuntimeState";
import { assert, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Runtime from "effect/Runtime";
import * as Schema from "effect/Schema";
import * as TestConsole from "effect/testing/TestConsole";
import { Command } from "effect/cli";

import { makeCli } from "../binCli.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import { makePersistedServerRuntimeState } from "../serverRuntimeState.ts";
import { describeRunningServer } from "./policy.ts";

const encodeState = Schema.encodeEffect(Schema.fromJsonString(PersistedServerRuntimeState));
const isManagedPolicyFileError = Schema.is(ManagedPolicyFileError);

const policy = {
  schemaVersion: 1,
  organization: "Example Corp",
  settings: { "storageCleanup.logsAfterDays": { value: 30, locked: true } },
  limits: { connect: false },
};

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, NetService.layer))(
  "cocode policy",
  (it) => {
    const runPolicy = (args: ReadonlyArray<string>, env: Record<string, string> = {}) =>
      Command.runWith(makeCli(), { version: "0.0.0" })(["policy", ...args]).pipe(
        Effect.andThen(TestConsole.logLines),
        Effect.map((lines) => lines.join("\n")),
        Effect.provide(
          Layer.mergeAll(
            ConfigProvider.layer(ConfigProvider.fromEnv({ env })),
            Layer.fresh(TestConsole.layer),
          ),
        ),
      );

    it.effect(
      "[control:policy-cli] check refuses a bad file and show prints the locks and limits",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const dir = yield* fs.makeTempDirectoryScoped({ prefix: "cocode-policy-cli-" });
          const good = path.join(dir, "policy.json");
          const bad = path.join(dir, "bad.json");
          yield* fs.writeFileString(good, JSON.stringify(policy));
          yield* fs.writeFileString(
            bad,
            JSON.stringify({ ...policy, limits: { telemetry: false } }),
          );

          const refused = yield* runPolicy(["check", bad]).pipe(Effect.flip);
          assert.isTrue(isManagedPolicyFileError(refused));
          if (!isManagedPolicyFileError(refused)) return;
          assert.equal(refused[Runtime.errorExitCode], 77);
          assert.include(refused.message, '["limits"]["telemetry"]');

          const shown = yield* runPolicy(["show", "--base-dir", dir], {
            COCODE_DEV_MANAGED_POLICY_PATH: good,
          });
          assert.include(shown, `Managed by Example Corp (${good}, fingerprint `);
          assert.include(shown, "storageCleanup.logsAfterDays = 30 (locked)");
          assert.include(shown, '"connect": false');
          assert.include(shown, "No CoCode server is running from this CoCode home.");
        }).pipe(Effect.scoped),
    );

    it.effect("tells whether the running server loaded the installed policy", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const statePath = (yield* Path.Path).join(
          yield* fs.makeTempDirectoryScoped({ prefix: "cocode-policy-show-" }),
          "server-runtime.json",
        );
        const loaded = (organization: string) =>
          ManagedPolicy.loadedPolicy({
            path: "/etc/cocode/policy.json",
            document: { schemaVersion: 1, organization },
          });
        const installed = yield* loaded("Example Corp");
        const running = (managedPolicy: typeof installed | undefined, current = installed) =>
          Effect.gen(function* () {
            const state = yield* makePersistedServerRuntimeState({
              config: { host: undefined, devUrl: undefined },
              port: 3773,
              ...(managedPolicy === undefined ? {} : { managedPolicy }),
            });
            yield* fs.writeFileString(statePath, yield* encodeState(state));
            return yield* describeRunningServer(statePath, current);
          });

        assert.include(yield* describeRunningServer(statePath, installed), "No CoCode server");
        assert.include(yield* running(installed), "loaded this policy.");
        assert.include(
          yield* running(yield* loaded("Other Corp")),
          "loaded Other Corp's policy from /etc/cocode/policy.json",
        );
        assert.include(yield* running(null), "loaded no policy. Restart CoCode");
        assert.include(yield* running(installed, null), "Restart CoCode to apply");
        assert.include(yield* running(null, null), "runs without a policy, as installed");
        assert.include(yield* running(undefined), "does not report which policy it loaded");
      }).pipe(Effect.scoped),
    );

    it.effect("check reads a ~/ policy file from the home directory", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const home = yield* fs.makeTempDirectoryScoped({ prefix: "cocode-policy-check-" });
        const file = path.join(home, "policy.json");
        yield* fs.writeFileString(
          file,
          JSON.stringify({ schemaVersion: 1, organization: "Tilde Corp" }),
        );

        yield* Command.runWith(makeCli(), { version: "0.0.0" })([
          "policy",
          "check",
          "~/policy.json",
        ]).pipe(Effect.provideService(HostProcess.HomeDirectory, home));

        assert.include((yield* TestConsole.logLines).join("\n"), `Managed by Tilde Corp (${file}`);
      }).pipe(Effect.scoped, Effect.provide(Layer.fresh(TestConsole.layer))),
    );
  },
);
