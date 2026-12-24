// oxlint-disable effecttsgo/node-builtin-import -- Serves a fake release feed and relay over real HTTP to the published launcher.
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { COCODE_CLI_OAUTH_CLIENT_ID } from "@cocode/shared/auth";
import { BRAND_NPM_PACKAGE, BRAND_RELEASES_URL } from "@cocode/shared/brand";
import * as HostProcess from "@cocode/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeEvents from "node:events";
import * as NodeHttp from "node:http";

import { buildNpmLauncher } from "./build-npm-launcher.ts";

const VERSION = "1.2.3";
const RELAY_URL = "https://relay.example.test";
const ENV_TOKEN = "env-token";
const DEVICE_TOKEN = "device-token";
const DEVICE_CODE = "device-code";
const USER_CODE = "ABCD-EFGH";
const VERIFICATION_URL = `https://code.example.test/device?code=${USER_CODE}`;
const decodeManifest = Schema.decodeEffect(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);

const decodeLauncherStopMessage = Schema.decodeUnknownSync(
  Schema.Union([
    Schema.Struct({
      kind: Schema.Literal("ready"),
      runtime: Schema.Int,
      provider: Schema.Int,
    }),
    Schema.Struct({ kind: Schema.Literal("signal") }),
    Schema.Struct({ kind: Schema.Literal("deadline"), armed: Schema.Boolean }),
  ]),
);

const collect = <E>(stream: Stream.Stream<Uint8Array, E>) =>
  stream.pipe(
    Stream.decodeText(),
    Stream.runFold(
      () => "",
      (acc, chunk) => acc + chunk,
    ),
  );

const run = Effect.fn("test.run")(function* (
  command: string,
  args: ReadonlyArray<string>,
  options: { readonly cwd: string; readonly env: Record<string, string | undefined> },
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const child = yield* spawner.spawn(
    ChildProcess.make(command, args, { cwd: options.cwd, env: options.env, extendEnv: false }),
  );
  const [stdout, stderr, exitCode] = yield* Effect.all(
    [collect(child.stdout), collect(child.stderr), child.exitCode.pipe(Effect.map(Number))],
    { concurrency: "unbounded" },
  );
  return { stdout, stderr, exitCode };
}, Effect.scoped);

const listen = Effect.fn("test.listen")(function* (handler: NodeHttp.RequestListener) {
  const server = NodeHttp.createServer(handler);
  yield* Effect.acquireRelease(
    Effect.callback<void>((resume) => {
      server.listen(0, "127.0.0.1", () => resume(Effect.void));
    }),
    () =>
      Effect.callback<void>((resume) => {
        server.close(() => resume(Effect.void));
      }),
  );
  const address = server.address();
  if (address === null || typeof address === "string") return yield* Effect.die("no TCP address");
  return `http://127.0.0.1:${address.port}`;
});

const readBody = (request: NodeHttp.IncomingMessage) =>
  new Promise<string>((resolve) => {
    let body = "";
    request.on("data", (chunk) => {
      body += chunk;
    });
    request.on("end", () => resolve(body));
  });

const serveFakeRelease = Effect.fn("test.serveFakeRelease")(function* (
  root: string,
  executable = `#!/bin/sh
if [ "$1" = "--version" ] && [ -z "$COCODE_NPM_LAUNCHER_PATH" ]; then echo "${VERSION}"; exit 0; fi
echo "stub $* launcher=$COCODE_NPM_LAUNCHER_PATH"
exit 7
`,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const key = `${yield* HostProcess.Platform}-${yield* HostProcess.Architecture}`;
  const stem = `cocode-${VERSION}-${key}`;
  const archiveName = `${stem}.tar.gz`;
  yield* fs.makeDirectory(path.join(root, "release", stem, "node_modules/native"), {
    recursive: true,
  });
  yield* fs.writeFileString(path.join(root, "release", stem, "cocode"), executable);
  yield* fs.chmod(path.join(root, "release", stem, "cocode"), 0o755);
  const tar = yield* run("tar", ["-czf", archiveName, stem], {
    cwd: path.join(root, "release"),
    env: { PATH: (yield* HostProcess.Environment).PATH },
  });
  assert.equal(tar.exitCode, 0, tar.stderr);
  const archive = yield* fs.readFile(path.join(root, "release", archiveName));
  let checksum = NodeCrypto.createHash("sha256").update(archive).digest("hex");
  const feedAuthorizations: Array<string | undefined> = [];
  const assetAuthorizations: Array<string | undefined> = [];
  const accepted = new Set([`Bearer ${ENV_TOKEN}`, `Bearer ${DEVICE_TOKEN}`]);
  const assetUrl = yield* listen((request, response) => {
    assetAuthorizations.push(request.headers.authorization);
    response.writeHead(200, { "Content-Length": archive.length }).end(archive);
  });
  const feedUrl = yield* listen((request, response) => {
    feedAuthorizations.push(request.headers.authorization);
    if (!accepted.has(request.headers.authorization ?? "")) {
      response.writeHead(401).end();
    } else if (request.url === `/download/v${VERSION}/SHA256SUMS`) {
      response.end(`${checksum}  ${archiveName}\n`);
    } else if (request.url === `/download/v${VERSION}/${archiveName}`) {
      response.writeHead(302, { Location: `${assetUrl}/${archiveName}` }).end();
    } else {
      response.writeHead(404).end();
    }
  });
  return {
    feedUrl,
    feedAuthorizations,
    assetAuthorizations,
    corruptChecksum: () => {
      checksum = "0".repeat(64);
    },
  };
});

const serveFakeRelay = Effect.fn("test.serveFakeRelay")(function* () {
  const requests: Array<{ readonly url: string; readonly body: string }> = [];
  const url = yield* listen((request, response) => {
    void readBody(request).then((body) => {
      requests.push({ url: request.url ?? "", body });
      const polls = requests.filter((entry) => entry.url === "/cli/oauth/token").length;
      if (request.url === "/cli/device") {
        response.end(
          JSON.stringify({
            device_code: DEVICE_CODE,
            user_code: USER_CODE,
            verification_uri: "https://code.example.test/device",
            verification_uri_complete: VERIFICATION_URL,
            expires_in: 600,
            interval: 0,
          }),
        );
      } else if (request.url === "/cli/oauth/token" && polls === 1) {
        response.writeHead(400).end(JSON.stringify({ error: "authorization_pending" }));
      } else if (request.url === "/cli/oauth/token") {
        response.end(
          JSON.stringify({
            access_token: DEVICE_TOKEN,
            refresh_token: "refresh-token",
            expires_in: 3600,
            token_type: "bearer",
          }),
        );
      } else {
        response.writeHead(404).end();
      }
    });
  });
  return { url, requests };
});

const buildAndUnpack = Effect.fn("test.buildAndUnpack")(function* (root: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const output = yield* buildNpmLauncher({
    version: VERSION,
    relayUrl: RELAY_URL,
    outputDir: path.join(root, "out"),
  });
  const installed = path.join(root, "installed");
  yield* fs.makeDirectory(installed);
  const unpack = yield* run("tar", ["-xzf", output.tarball, "-C", installed], {
    cwd: root,
    env: { PATH: (yield* HostProcess.Environment).PATH },
  });
  assert.equal(unpack.exitCode, 0, unpack.stderr);
  const packageDir = path.join(installed, "package");
  return { output, packageDir, launcher: path.join(packageDir, "bin/cocode.mjs") };
});

it.layer(NodeServices.layer)("build-npm-launcher", (it) => {
  it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "publishes a launcher that downloads with COCODE_ACCESS_TOKEN, verifies, caches, and runs the release executable",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        // macOS temp directories sit under /var, a link to /private/var, and the launcher
        // reports the resolved path it runs from.
        const root = yield* fs.realPath(
          yield* fs.makeTempDirectoryScoped({ prefix: "cocode-npm-launcher-test-" }),
        );
        const { output, packageDir, launcher } = yield* buildAndUnpack(root);

        const manifest = yield* decodeManifest(
          yield* fs.readFileString(path.join(output.packageDir, "package.json")),
        );
        assert.equal(manifest.name, BRAND_NPM_PACKAGE);
        assert.equal(manifest.version, VERSION);
        assert.deepStrictEqual(manifest.bin, { cocode: "./bin/cocode.mjs" });
        assert.deepStrictEqual(manifest.cocode, {
          releasesUrl: BRAND_RELEASES_URL,
          relayUrl: RELAY_URL,
          oauthClientId: COCODE_CLI_OAUTH_CLIENT_ID,
        });
        assert.isUndefined(manifest.dependencies);
        assert.isUndefined(manifest.optionalDependencies);

        const release = yield* serveFakeRelease(root);
        const relay = yield* serveFakeRelay();
        const home = path.join(root, "home");
        const signedOut = {
          PATH: (yield* HostProcess.Environment).PATH,
          COCODE_HOME: home,
          COCODE_RELEASES_URL: release.feedUrl,
          COCODE_RELAY_URL: relay.url,
        };
        const env = { ...signedOut, COCODE_ACCESS_TOKEN: ENV_TOKEN };
        const first = yield* run(process.execPath, [launcher, "serve", "a b"], {
          cwd: root,
          env,
        });
        assert.equal(first.stdout.trim(), `stub serve a b launcher=${launcher}`, first.stderr);
        assert.equal(first.exitCode, 7);
        assert.deepStrictEqual(release.feedAuthorizations, [
          `Bearer ${ENV_TOKEN}`,
          `Bearer ${ENV_TOKEN}`,
        ]);
        assert.deepStrictEqual(release.assetAuthorizations, [undefined]);
        assert.deepStrictEqual(relay.requests, []);
        const versionDir = path.join(home, "runtime/versions", VERSION);
        assert.equal(
          (yield* fs.readFileString(path.join(versionDir, ".install-complete"))).trim(),
          VERSION,
        );
        assert.isTrue(yield* fs.exists(path.join(versionDir, "node_modules/native")));
        assert.deepStrictEqual(
          (yield* fs.readDirectory(path.join(home, "runtime/versions"))).sort(),
          [VERSION],
        );

        const second = yield* run(process.execPath, [launcher, "--version"], {
          cwd: root,
          env: signedOut,
        });
        assert.equal(second.exitCode, 7, second.stderr);
        assert.equal(release.feedAuthorizations.length, 2);
        assert.deepStrictEqual(relay.requests, []);

        const ipcServer = path.join(home, "runtime/versions", VERSION, "cocode");
        yield* fs.writeFileString(
          ipcServer,
          `#!${process.execPath}\nprocess.on("SIGTERM", () => process.exit(23));\nprocess.on("message", (m) => process.send({ reply: m }));\nprocess.send({ args: process.argv.slice(2) });\n`,
        );
        const legacy = NodeChildProcess.fork(
          path.join(packageDir, "dist/bin.mjs"),
          ["__service-preflight", "a b"],
          { env, silent: true },
        );
        yield* Effect.promise(async () => {
          assert.deepStrictEqual((await NodeEvents.EventEmitter.once(legacy, "message"))[0], {
            args: ["__service-preflight", "a b"],
          });
          const reply = NodeEvents.EventEmitter.once(legacy, "message");
          legacy.send({ type: "trial-accepted" });
          assert.deepStrictEqual((await reply)[0], { reply: { type: "trial-accepted" } });
          const exit = NodeEvents.EventEmitter.once(legacy, "exit");
          legacy.kill("SIGTERM");
          assert.deepStrictEqual(await exit, [23, null]);
        });

        const raceHome = path.join(root, "race-home");
        const launch = run(process.execPath, [launcher, "--version"], {
          cwd: root,
          env: { ...env, COCODE_HOME: raceHome },
        });
        const [one, two] = yield* Effect.all([launch, launch], { concurrency: "unbounded" });
        assert.equal(one.exitCode, 7, one.stderr);
        assert.equal(two.exitCode, 7, two.stderr);
        assert.deepStrictEqual(yield* fs.readDirectory(path.join(raceHome, "runtime/versions")), [
          VERSION,
        ]);

        // A peer's executable and sidecar stay available after every later rename or removal,
        // even when it publishes after our missing-marker read.
        const staleHome = path.join(root, "stale-home");
        const staleDir = path.join(staleHome, "runtime/versions", VERSION);
        const peerDir = path.join(root, "peer-runtime");
        yield* fs.makeDirectory(staleDir, { recursive: true });
        yield* fs.writeFileString(path.join(staleDir, "cocode"), "");
        yield* fs.makeDirectory(peerDir);
        yield* fs.writeFileString(
          path.join(peerDir, "cocode"),
          '#!/bin/sh\necho "peer $*"\nexit 7\n',
        );
        yield* fs.chmod(path.join(peerDir, "cocode"), 0o755);
        yield* fs.writeFileString(path.join(peerDir, ".install-complete"), `${VERSION}\n`);
        yield* fs.writeFileString(path.join(peerDir, "sidecar"), "peer sidecar");
        const peerChecks = path.join(root, "peer-checks.txt");
        // The peer publishes after the launcher's rename fails and it reads the marker.
        const peerHook = path.join(root, "peer-publishes.mjs");
        yield* fs.writeFileString(
          peerHook,
          `import fs from "node:fs";
import { spawnSync } from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
const dir = ${JSON.stringify(staleDir)};
const { readFileSync, renameSync, rmSync } = fs;
let checking = false;
let published = false;
const checkPeer = () => {
  const child = spawnSync(dir + "/cocode", ["--version"], { encoding: "utf8" });
  let sidecar;
  try {
    sidecar = readFileSync(dir + "/sidecar", "utf8");
  } catch (error) {
    sidecar = error.code;
  }
  fs.appendFileSync(${JSON.stringify(peerChecks)},
    [child.status, child.error?.code ?? child.stdout.trim(), sidecar].join("|") + "\\n");
};
fs.renameSync = (from, to) => {
  try {
    return renameSync(from, to);
  } catch (error) {
    checking ||= to === dir;
    throw error;
  } finally {
    if (published) checkPeer();
  }
};
fs.rmSync = (...args) => {
  try {
    return rmSync(...args);
  } finally {
    if (published) checkPeer();
  }
};
fs.readFileSync = (file, ...rest) => {
  try {
    return readFileSync(file, ...rest);
  } finally {
    if (checking && file === dir + "/.install-complete") {
      checking = false;
      rmSync(dir, { recursive: true });
      renameSync(${JSON.stringify(peerDir)}, dir);
      published = true;
      checkPeer();
    }
  }
};
syncBuiltinESMExports();
`,
        );
        const recovered = yield* run(
          process.execPath,
          ["--import", peerHook, launcher, "--version"],
          { cwd: root, env: { ...env, COCODE_HOME: staleHome } },
        );
        const checks = (yield* fs.readFileString(peerChecks)).trim().split("\n");
        assert.isAtLeast(checks.length, 2);
        assert.deepStrictEqual([...new Set(checks)], ["7|peer --version|peer sidecar"]);
        assert.equal(recovered.stdout.trim(), "peer --version", recovered.stderr);
        assert.equal(recovered.exitCode, 7);
        assert.deepStrictEqual(yield* fs.readDirectory(path.join(staleHome, "runtime/versions")), [
          VERSION,
        ]);

        // While another launch holds the lock, a stale folder is left alone and the error says
        // how to clear a lock left by a crash.
        const staleOnlyHome = path.join(root, "stale-only-home");
        const staleOnlyDir = path.join(staleOnlyHome, "runtime/versions", VERSION);
        yield* fs.makeDirectory(staleOnlyDir, { recursive: true });
        yield* fs.writeFileString(path.join(staleOnlyDir, "cocode"), "incomplete");
        yield* fs.makeDirectory(`${staleOnlyDir}.lock`);
        const locked = yield* run(process.execPath, [launcher, "--version"], {
          cwd: root,
          env: { ...env, COCODE_HOME: staleOnlyHome },
        });
        assert.equal(locked.exitCode, 1);
        assert.include(locked.stderr, `delete ${staleOnlyDir}.lock`);
        assert.equal(yield* fs.readFileString(path.join(staleOnlyDir, "cocode")), "incomplete");

        // Without a peer, the stale folder is replaced by our own download.
        yield* fs.remove(`${staleOnlyDir}.lock`, { recursive: true });
        const replaced = yield* run(process.execPath, [launcher, "--version"], {
          cwd: root,
          env: { ...env, COCODE_HOME: staleOnlyHome },
        });
        assert.equal(
          replaced.stdout.trim(),
          `stub --version launcher=${launcher}`,
          replaced.stderr,
        );
        assert.equal(replaced.exitCode, 7);
        assert.deepStrictEqual(
          yield* fs.readDirectory(path.join(staleOnlyHome, "runtime/versions")),
          [VERSION],
        );

        // A surviving marker alone cannot make a missing executable runnable.
        yield* fs.remove(path.join(staleOnlyDir, "cocode"));
        const repaired = yield* run(process.execPath, [launcher, "--version"], {
          cwd: root,
          env: { ...env, COCODE_HOME: staleOnlyHome },
        });
        assert.equal(
          repaired.stdout.trim(),
          `stub --version launcher=${launcher}`,
          repaired.stderr,
        );
        assert.equal(repaired.exitCode, 7);

        release.corruptChecksum();
        const corrupt = yield* run(process.execPath, [launcher, "--version"], {
          cwd: root,
          env: { ...env, COCODE_HOME: path.join(root, "other-home") },
        });
        assert.equal(corrupt.exitCode, 1);
        assert.include(corrupt.stderr, "checksum mismatch");
        assert.deepStrictEqual(
          yield* fs.readDirectory(path.join(root, "other-home/runtime/versions")),
          [],
        );
      }),
  );

  it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "[control:nightly-cli-shutdown] stops its stalled runtime after the deadline",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "cocode-launcher-stop-" });
        const output = yield* buildNpmLauncher({
          version: VERSION,
          relayUrl: RELAY_URL,
          outputDir: path.join(root, "out"),
        });
        const hostPath = (yield* HostProcess.Environment).PATH;
        const installed = path.join(root, "package-root");
        yield* fs.makeDirectory(installed);
        const unpack = yield* run("tar", ["-xzf", output.tarball, "-C", installed], {
          cwd: root,
          env: { PATH: hostPath },
        });
        assert.equal(unpack.exitCode, 0, unpack.stderr);
        const home = path.join(root, "home");
        const versionDir = path.join(home, "runtime/versions", VERSION);
        yield* fs.makeDirectory(versionDir, { recursive: true });
        yield* fs.writeFileString(path.join(versionDir, ".install-complete"), VERSION);
        const childPath = path.join(versionDir, "cocode");
        yield* fs.writeFileString(
          childPath,
          `#!${process.execPath}
const provider = require("node:child_process").spawn(
  process.execPath, ["-e", "process.stdin.resume()"], { stdio: ["pipe", "inherit", "inherit"] },
);
provider.once("spawn", () => process.send({ kind: "ready", runtime: process.pid, provider: provider.pid }));
process.on("SIGTERM", () => process.send({ kind: "signal" }));
`,
        );
        yield* fs.chmod(childPath, 0o755);
        const clock = path.join(root, "launcher-clock.mjs");
        yield* fs.writeFileString(
          clock,
          `
const setRealTimeout = globalThis.setTimeout;
let expire;
globalThis.setTimeout = (callback, delay, ...args) => {
  if (delay !== 5000) return setRealTimeout(callback, delay, ...args);
  expire = () => callback(...args);
  return setRealTimeout(() => {}, delay).unref();
};
process.on("message", (message) => {
  if (message !== "expire") return;
  process.send({ kind: "deadline", armed: expire !== undefined }, () => expire?.());
});
`,
        );

        const launcher = NodeChildProcess.fork(
          path.join(installed, "package/bin/cocode.mjs"),
          ["serve"],
          {
            cwd: root,
            env: { PATH: hostPath, COCODE_HOME: home },
            silent: true,
            execArgv: ["--import", clock],
          },
        );
        const messages = NodeEvents.EventEmitter.on(launcher, "message");
        const receive = async () => {
          const next = await messages.next();
          if (next.done) throw new Error("Launcher IPC closed");
          const [message]: unknown[] = next.value;
          return decodeLauncherStopMessage(message);
        };
        const stdout = launcher.stdout;
        if (!stdout) throw new Error("Missing launcher output pipe");
        const exit = NodeEvents.EventEmitter.once(launcher, "exit");
        const close = NodeEvents.EventEmitter.once(stdout, "close");
        let owned: number[] = [];
        let finished = false;
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            if (finished) return;
            launcher.kill("SIGKILL");
            for (const pid of owned) {
              try {
                process.kill(pid, "SIGKILL");
              } catch (cause) {
                if (
                  typeof cause !== "object" ||
                  cause === null ||
                  !("code" in cause) ||
                  cause.code !== "ESRCH"
                ) {
                  throw cause;
                }
              }
            }
          }),
        );

        const ready = yield* Effect.promise(receive);
        if (ready.kind !== "ready") throw new Error("Runtime did not send its owned PIDs");
        owned = [ready.provider, ready.runtime];
        launcher.kill("SIGTERM");
        assert.deepStrictEqual(yield* Effect.promise(receive), { kind: "signal" });
        launcher.send("expire");
        assert.deepStrictEqual(yield* Effect.promise(receive), { kind: "deadline", armed: true });
        const status = yield* Effect.promise(() => exit);
        yield* Effect.promise(() => close);
        finished = true;
        assert.deepStrictEqual(status, [137, null]);
      }),
  );

  it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "signs in with the device code flow when COCODE_ACCESS_TOKEN is unset",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.realPath(
          yield* fs.makeTempDirectoryScoped({ prefix: "cocode-npm-launcher-test-" }),
        );
        const { launcher } = yield* buildAndUnpack(root);
        const release = yield* serveFakeRelease(root);
        const relay = yield* serveFakeRelay();

        const result = yield* run(process.execPath, [launcher, "--version"], {
          cwd: root,
          env: {
            PATH: (yield* HostProcess.Environment).PATH,
            COCODE_HOME: path.join(root, "home"),
            COCODE_RELEASES_URL: release.feedUrl,
            COCODE_RELAY_URL: relay.url,
          },
        });

        assert.equal(result.stdout.trim(), `stub --version launcher=${launcher}`, result.stderr);
        assert.equal(result.exitCode, 7);
        assert.include(result.stderr, `  ${VERIFICATION_URL}\nCode: ${USER_CODE}\n`);
        const poll = new URLSearchParams({
          grant_type: "urn:ietf:params:oauth:grant-type:device_code",
          device_code: DEVICE_CODE,
          client_id: COCODE_CLI_OAUTH_CLIENT_ID,
        }).toString();
        assert.deepStrictEqual(relay.requests, [
          {
            url: "/cli/device",
            body: new URLSearchParams({ client_id: COCODE_CLI_OAUTH_CLIENT_ID }).toString(),
          },
          { url: "/cli/oauth/token", body: poll },
          { url: "/cli/oauth/token", body: poll },
        ]);
        assert.deepStrictEqual(release.feedAuthorizations, [
          `Bearer ${DEVICE_TOKEN}`,
          `Bearer ${DEVICE_TOKEN}`,
        ]);
      }),
  );

  it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "stops before sign-in on a platform without a release archive",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.realPath(
          yield* fs.makeTempDirectoryScoped({ prefix: "cocode-npm-launcher-test-" }),
        );
        const { launcher } = yield* buildAndUnpack(root);
        const release = yield* serveFakeRelease(root);
        const relay = yield* serveFakeRelay();
        const hosts = [
          { name: "windows", host: { platform: "win32", arch: "x64" }, message: "inside WSL" },
          {
            name: "intel-mac",
            host: { platform: "darwin", arch: "x64" },
            message: "Apple silicon",
          },
          { name: "musl", host: { platform: "linux", arch: "x64", musl: true }, message: "glibc" },
        ];
        for (const { name, host, message } of hosts) {
          const hook = path.join(root, `${name}.mjs`);
          yield* fs.writeFileString(
            hook,
            `Object.defineProperty(process, "platform", { value: ${JSON.stringify(host.platform)} });
Object.defineProperty(process, "arch", { value: ${JSON.stringify(host.arch)} });
${"musl" in host ? "process.report.getReport = () => ({ header: {} });" : ""}
`,
          );
          const result = yield* run(process.execPath, ["--import", hook, launcher, "--version"], {
            cwd: root,
            env: {
              PATH: (yield* HostProcess.Environment).PATH,
              COCODE_HOME: path.join(root, `${name}-home`),
              COCODE_RELEASES_URL: release.feedUrl,
              COCODE_RELAY_URL: relay.url,
            },
          });
          assert.equal(result.exitCode, 1, name);
          assert.include(result.stderr, message, name);
        }
        assert.deepStrictEqual(relay.requests, []);
        assert.deepStrictEqual(release.feedAuthorizations, []);
      }),
  );

  it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "refuses a plain-http relay or release feed that is not on this machine",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.realPath(
          yield* fs.makeTempDirectoryScoped({ prefix: "cocode-npm-launcher-test-" }),
        );
        const { launcher } = yield* buildAndUnpack(root);
        for (const name of ["COCODE_RELAY_URL", "COCODE_RELEASES_URL"]) {
          const result = yield* run(process.execPath, [launcher, "--version"], {
            cwd: root,
            env: {
              PATH: (yield* HostProcess.Environment).PATH,
              COCODE_HOME: path.join(root, `${name}-home`),
              [name]: "http://cocode.example.test",
            },
          });
          assert.equal(result.exitCode, 1, name);
          assert.include(result.stderr, `${name} must be an https URL`, name);
        }
      }),
  );

  it.effect("does not publish a release whose executable cannot start", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      for (const { executable, detail } of [
        { executable: "#!/cocode-test-missing-loader\n", detail: "ENOENT" },
        {
          executable: '#!/bin/sh\necho "runtime loader failed" >&2\nexit 42\n',
          detail: "runtime loader failed",
        },
      ]) {
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "cocode-npm-validation-" });
        const { launcher } = yield* buildAndUnpack(root);
        const release = yield* serveFakeRelease(root, executable);
        const home = path.join(root, "home");
        const result = yield* run(process.execPath, [launcher, "serve"], {
          cwd: root,
          env: {
            PATH: (yield* HostProcess.Environment).PATH,
            COCODE_HOME: home,
            COCODE_ACCESS_TOKEN: ENV_TOKEN,
            COCODE_RELEASES_URL: release.feedUrl,
          },
        });
        assert.equal(result.exitCode, 1);
        assert.deepStrictEqual(yield* fs.readDirectory(path.join(home, "runtime/versions")), []);
        assert.include(result.stderr, "could not run CoCode");
        assert.include(result.stderr, detail);
        assert.deepStrictEqual(release.feedAuthorizations, [
          `Bearer ${ENV_TOKEN}`,
          `Bearer ${ENV_TOKEN}`,
        ]);
      }
    }),
  );
});
