import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import type { ManagedPolicyDocument, ManagedPolicyRemote } from "@cocode/contracts/managedPolicy";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Jwk from "effect/jose/Jwk";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as Runtime from "effect/Runtime";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as HostProcess from "./HostProcess.ts";
import {
  ManagedPolicyFileError,
  readManagedPolicy,
  resolveRemotePolicy,
  signRemotePolicy,
} from "./managedPolicyFile.ts";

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
    NodeCrypto.layer,
    Path.layer,
    Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make(() => Effect.die("no remote policy here")),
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

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("resolveRemotePolicy", (it) => {
  const url = "https://it.example/cocode.jwt";
  const strict: ManagedPolicyDocument = {
    schemaVersion: 1,
    organization: "Example Corp",
    limits: { webhookTasks: false },
  };
  const unenforceable: ManagedPolicyDocument = { ...strict, supportUrl: "newer" };

  it.effect("applies only a policy signed for its URL, and blocks without one by default", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fs.makeTempDirectoryScoped({ prefix: "cocode-remote-policy-" });
      const keyPair = Effect.gen(function* () {
        const pair = yield* Jwk.generateKeyPair({ algorithm: "EdDSA" });
        return {
          publicKey: yield* Jwk.importPublic(pair.publicKey, "EdDSA").pipe(
            Effect.flatMap((key) => Jwk.exportSpki(key, { format: "pem" })),
          ),
          privateKey: yield* Jwk.importPrivate(pair.privateKey, "EdDSA").pipe(
            Effect.flatMap((key) => Jwk.exportPkcs8(key, { format: "pem" })),
          ),
        };
      });
      const admin = yield* keyPair;
      const next = yield* keyPair;
      const user = yield* keyPair;
      const sign = ({ privateKey }: typeof admin, document = strict, signedUrl = url) =>
        signRemotePolicy({ document, url: signedUrl, privateKey }).pipe(Effect.map(Redacted.value));
      /** What applies when `url` serves `body`, or cannot be reached. */
      const resolve = (
        body: string | undefined,
        required = false,
        asServer = true,
        installed = true,
        publicKeys: ManagedPolicyRemote["publicKeys"] = [admin.publicKey, next.publicKey],
      ) => {
        const pointer: ManagedPolicyDocument = {
          schemaVersion: 1,
          organization: "Example Corp",
          remote: { url, publicKeys, ...(required ? {} : { required }) },
        };
        return resolveRemotePolicy(
          { source: "profile", document: pointer },
          asServer
            ? (document) =>
                document.supportUrl === undefined
                  ? Effect.void
                  : Effect.fail(new ManagedPolicyFileError({ path: url, reason: "unknown" }))
            : undefined,
          installed,
        ).pipe(
          Effect.map((found) => (found.document === pointer ? "unrestricted" : found.document)),
          Effect.catchTags({ ManagedPolicyFileError: () => Effect.succeed("refused") }),
          Effect.provideService(HostProcess.HomeDirectory, home),
          Effect.provideService(
            HttpClient.HttpClient,
            HttpClient.make((request) =>
              Effect.succeed(
                HttpClientResponse.fromWeb(
                  request,
                  new Response(body ?? "", { status: body === undefined ? 503 : 200 }),
                ),
              ),
            ),
          ),
        );
      };
      const unusable = [
        undefined,
        "<html>Sign in to the network</html>",
        yield* sign(user),
        yield* sign(admin, strict, "https://it.example/laxer.jwt"),
        yield* sign(admin, unenforceable),
        (yield* sign(admin)) + " ".repeat(1024 * 1024),
      ];

      for (const body of unusable) {
        assert.equal(yield* resolve(body), "unrestricted");
        assert.equal(yield* resolve(body, true), "refused");
      }

      assert.deepEqual(yield* resolve(yield* sign(admin)), strict);
      // The desktop app cannot check settings, so its copy stays apart from the server's.
      assert.deepEqual(
        yield* resolve(yield* sign(admin, unenforceable), false, false),
        unenforceable,
      );
      assert.deepEqual(yield* resolve(undefined, true, false), unenforceable);
      // `cocode policy check` on a draft leaves the installed policy's copy alone.
      const draft: ManagedPolicyDocument = { ...strict, limits: { webhookTasks: true } };
      assert.deepEqual(yield* resolve(yield* sign(admin, draft), false, true, false), draft);
      for (const body of unusable) {
        assert.deepEqual(yield* resolve(body), strict);
        assert.deepEqual(yield* resolve(body, true), strict);
        assert.equal(yield* resolve(body, false, true, false), "refused");
      }
      assert.deepEqual(yield* resolve(yield* sign(next, draft), true), draft);

      const cocodeHome = path.join(home, ".cocode");
      for (const name of yield* fs.readDirectory(cocodeHome)) {
        yield* fs.writeFileString(path.join(cocodeHome, name), yield* sign(user));
      }
      assert.equal(yield* resolve(undefined), "unrestricted");
      assert.equal(yield* resolve(undefined, true), "refused");

      // A mistyped key leaves the others working, and with none left startup stops unless told not to.
      const signed = yield* sign(admin);
      const resolveWith = (required: boolean, ...keys: ManagedPolicyRemote["publicKeys"]) =>
        resolve(signed, required, true, true, keys);
      assert.deepEqual(yield* resolveWith(true, "not a key", admin.publicKey), strict);
      assert.equal(yield* resolveWith(false, "not a key"), "unrestricted");
      assert.equal(yield* resolveWith(true, "not a key"), "refused");
    }).pipe(Effect.scoped),
  );
});
