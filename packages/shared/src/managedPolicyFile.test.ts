import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Runtime from "effect/Runtime";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { readManagedPolicy } from "./managedPolicyFile.ts";

const MAC_FILE = "/Library/Application Support/CoCode/policy.json";
const LINUX_FILE = "/etc/cocode/policy.json";
const MAC_PROFILE = "/Library/Managed Preferences/uk.co.comonad.cocode.plist";
const PLUTIL = "/usr/bin/plutil";

const document = { schemaVersion: 1, organization: "Example Corp" };
const policy = JSON.stringify(document);

type CommandResult = { readonly stdout: string; readonly exitCode: number };

const machine = (
  files: Readonly<Record<string, string>>,
  commands: Readonly<Record<string, CommandResult>>,
) =>
  Layer.mergeAll(
    FileSystem.layerNoop({
      exists: (path) => Effect.succeed(path in files),
      readFileString: (path) => Effect.succeed(files[path] ?? ""),
    }),
    Layer.succeed(
      ChildProcessSpawner.ChildProcessSpawner,
      ChildProcessSpawner.make((command) => {
        const name = ChildProcess.isStandardCommand(command) ? command.command : "";
        const result = commands[name] ?? { stdout: "", exitCode: 127 };
        return Effect.succeed(
          ChildProcessSpawner.makeHandle({
            pid: ChildProcessSpawner.ProcessId(1),
            exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(result.exitCode)),
            exitStatus: Effect.succeed({
              _tag: "Exited",
              code: ChildProcessSpawner.ExitCode(result.exitCode),
            }),
            isRunning: Effect.succeed(false),
            kill: () => Effect.void,
            unref: Effect.succeed(Effect.void),
            stdin: Sink.drain,
            stdout: Stream.make(new TextEncoder().encode(result.stdout)),
            stderr: Stream.empty,
            all: Stream.empty,
            getInputFd: () => Sink.drain,
            getOutputFd: () => Stream.empty,
          }),
        );
      }),
    ),
  );

const read = (
  platform: NodeJS.Platform,
  files: Readonly<Record<string, string>>,
  commands: Readonly<Record<string, CommandResult>> = {},
) =>
  readManagedPolicy(platform).pipe(
    Effect.map((found) => found?.source),
    Effect.catchTags({
      ManagedPolicyFileError: (error) =>
        Effect.succeed(`exit ${error[Runtime.errorExitCode]}: ${error.reason}`),
    }),
    Effect.provide(machine(files, commands)),
  );

const plutilPrints = (contents: unknown) => ({
  [PLUTIL]: { stdout: JSON.stringify(contents), exitCode: 0 },
});

describe("readManagedPolicy", () => {
  it.effect("[control:policy-sources] reads the CoCode file paths and profile domain", () =>
    Effect.gen(function* () {
      assert.equal(yield* read("darwin", { [MAC_FILE]: policy }), MAC_FILE);
      assert.equal(yield* read("linux", { [LINUX_FILE]: policy }), LINUX_FILE);
      assert.equal(
        yield* read("darwin", { [MAC_PROFILE]: "<plist>" }, plutilPrints(document)),
        MAC_PROFILE,
      );
      assert.equal(
        yield* read(
          "darwin",
          { [MAC_PROFILE]: "<plist>" },
          plutilPrints({ Forced: [{ mcx_preference_settings: document }] }),
        ),
        MAC_PROFILE,
      );
      assert.equal(
        yield* read(
          "darwin",
          { [MAC_PROFILE]: "<plist>" },
          plutilPrints({ ...document, PayloadUUID: "e8c7f49b", _manualProfile: true }),
        ),
        MAC_PROFILE,
      );
      assert.isUndefined(yield* read("darwin", {}));
      assert.isUndefined(yield* read("linux", { [MAC_FILE]: policy }));
    }),
  );

  it.effect("[control:policy-two-sources] refuses a profile beside a file with exit 77", () =>
    Effect.gen(function* () {
      assert.equal(
        yield* read(
          "darwin",
          { [MAC_PROFILE]: "<plist>", [MAC_FILE]: policy },
          plutilPrints(document),
        ),
        `exit 77: a policy file at ${MAC_FILE} also exists; deploy the policy one way`,
      );
      assert.equal(
        yield* read(
          "darwin",
          { [MAC_PROFILE]: "<plist>" },
          { [PLUTIL]: { stdout: "", exitCode: 1 } },
        ),
        "exit 77: the profile cannot be read",
      );
    }),
  );

  it.effect("[control:policy-fork-keys] refuses keys CoCode does not enforce and names them", () =>
    Effect.gen(function* () {
      const refused = yield* Effect.forEach(
        [
          { limits: { telemetry: false } },
          { limits: { updates: { mode: "auto", feedUrl: "https://updates.example/cocode" } } },
          { limits: { updates: { mode: "auto", allowNightly: false } } },
        ],
        (extra) => read("linux", { [LINUX_FILE]: JSON.stringify({ ...document, ...extra }) }),
      );
      assert.include(refused[0], '["limits"]["telemetry"]');
      assert.include(refused[1], '["limits"]["updates"]["feedUrl"]');
      assert.include(refused[2], '["limits"]["updates"]["allowNightly"]');
      for (const reason of refused) assert.match(reason ?? "", /^exit 77: /);
    }),
  );
});
