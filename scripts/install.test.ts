// oxlint-disable effecttsgo/node-builtin-import -- Drives the real shell installer against a local HTTP fixture.
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@cocode/shared/HostProcess";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as NodeHttp from "node:http";
import * as NodeCrypto from "node:crypto";

const collect = <E>(stream: Stream.Stream<Uint8Array, E>) =>
  stream.pipe(Stream.decodeText(), Stream.mkString);

const runInstall = Effect.fn("test.runInstall")(function* (releasesUrl: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* fs.makeTempDirectoryScoped();
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const child = yield* spawner.spawn(
    ChildProcess.make("sh", [path.join(import.meta.dirname, "install.sh")], {
      env: {
        PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
        HOME: home,
        COCODE_ACCESS_TOKEN: "tok",
        COCODE_RELEASES_URL: releasesUrl,
      },
      extendEnv: false,
    }),
  );
  const [stderr, exitCode] = yield* Effect.all(
    [collect(child.stderr), child.exitCode.pipe(Effect.map(Number))],
    { concurrency: "unbounded" },
  );
  return { stderr, exitCode };
}, Effect.scoped);

const listen = Effect.fn("test.listen")(function* (seen: Array<string | undefined>) {
  const server = NodeHttp.createServer((request, response) => {
    seen.push(request.headers.authorization);
    response.writeHead(404).end();
  });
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
  return address.port;
});

it.effect("refuses to send the token to a plain-http release feed off this machine", () =>
  Effect.gen(function* () {
    const result = yield* runInstall("http://example.test/releases");
    assert.equal(result.exitCode, 1);
    assert.include(result.stderr, "COCODE_RELEASES_URL must be an https URL");
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("still sends the token to a plain-http release feed on localhost", () =>
  Effect.gen(function* () {
    const seen: Array<string | undefined> = [];
    const port = yield* listen(seen);
    const result = yield* runInstall(`http://127.0.0.1:${port}/releases`);
    assert.equal(result.exitCode, 1);
    assert.notInclude(result.stderr, "must be an https URL");
    assert.equal(seen[0], "Bearer tok");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("[control:compat-posix] keeps literal executable paths and arguments", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const temporaryRoot = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
    const cwd = path.join(temporaryRoot, "cwd\n");
    const homeName = "-custom home's path\\data\n";
    const target = path.join(cwd, homeName, "runtime/versions/1.2.3");
    const launcher = path.join(temporaryRoot, "bin/cocode");
    yield* fs.makeDirectory(target, { recursive: true });
    yield* fs.writeFileString(path.join(target, ".install-complete"), "1.2.3\n");
    const executable = path.join(target, "cocode");
    yield* fs.writeFileString(executable, '#!/bin/sh\nprintf \'%s\\n\' "$0" "$@"\n');
    yield* fs.chmod(path.join(target, "cocode"), 0o755);
    const installer = yield* spawner.spawn(
      ChildProcess.make("sh", [path.join(import.meta.dirname, "install.sh")], {
        cwd,
        env: {
          PATH: (yield* HostProcess.Environment).PATH,
          HOME: temporaryRoot,
          COCODE_HOME: homeName,
          COCODE_VERSION: "1.2.3",
          COCODE_INSTALL_BIN_DIR: path.dirname(launcher),
          COCODE_ACCESS_TOKEN: "fixture-token",
          COCODE_RELEASES_URL: "http://127.0.0.1:1",
        },
        extendEnv: false,
      }),
    );
    const [stderr, exitCode] = yield* Effect.all(
      [collect(installer.stderr), installer.exitCode.pipe(Effect.map(Number))],
      { concurrency: "unbounded" },
    );
    assert.equal(exitCode, 0, stderr);
    const installed = yield* spawner.spawn(
      ChildProcess.make(launcher, ["--version", "two words"], { cwd: temporaryRoot }),
    );
    const [stdout, installedExit] = yield* Effect.all(
      [collect(installed.stdout), installed.exitCode.pipe(Effect.map(Number))],
      { concurrency: "unbounded" },
    );
    assert.equal(stdout, `${executable}\n--version\ntwo words\n`);
    assert.equal(installedExit, 0);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

/** Runs an installer for a version that is already unpacked, so only the cocode command step runs. */
const installOver = Effect.fn("test.installOver")(function* (input: {
  readonly root: string;
  readonly home: string;
  readonly binDir: string;
  readonly env?: Record<string, string>;
  readonly cwd?: string;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const target = path.join(input.home, "runtime", "versions", "1.2.3");
  yield* fs.makeDirectory(target, { recursive: true });
  yield* fs.writeFileString(path.join(target, ".install-complete"), "1.2.3\n");
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const child = yield* spawner.spawn(
    ChildProcess.make("sh", [path.join(import.meta.dirname, "install.sh")], {
      ...(input.cwd === undefined ? {} : { cwd: input.cwd }),
      env: {
        PATH: "/usr/bin:/bin",
        HOME: input.root,
        COCODE_ACCESS_TOKEN: "tok",
        COCODE_RELEASES_URL: "http://127.0.0.1:1",
        COCODE_VERSION: "1.2.3",
        COCODE_HOME: input.home,
        COCODE_INSTALL_BIN_DIR: input.binDir,
        ...input.env,
      },
      extendEnv: false,
    }),
  );
  const [stdout, stderr, exitCode] = yield* Effect.all(
    [collect(child.stdout), collect(child.stderr), child.exitCode.pipe(Effect.map(Number))],
    { concurrency: "unbounded" },
  );
  return { exitCode, output: `${stdout}${stderr}`, target };
}, Effect.scoped);

it.live("prints a command that survives quotes and spaces when another cocode runs first", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
    const otherDir = path.join(root, "other-bin");
    yield* fs.makeDirectory(otherDir);
    yield* fs.writeFileString(path.join(otherDir, "cocode"), "#!/bin/sh\n", { mode: 0o755 });
    const shadowed = yield* installOver({
      root,
      home: path.join(root, "home"),
      binDir: path.join(root, "it's bin"),
      env: { PATH: `${otherDir}:/usr/bin:/bin` },
    });
    assert.equal(shadowed.exitCode, 0, shadowed.output);
    assert.include(shadowed.output, `so run '${root}/it'\\''s bin/cocode' to use this one`);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect.skipIf(HostProcess.Platform.defaultValue() !== "linux")(
  "replaces only this home's own links and prints a PATH command",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
      const home = path.join(root, "home");
      const binDir = path.join(root, "bin");
      const link = path.join(binDir, "cocode");
      yield* fs.makeDirectory(binDir, { recursive: true });

      yield* fs.writeFileString(link, "#!/bin/sh\necho mine\n");
      const foreign = yield* installOver({ root, home, binDir });
      assert.notEqual(foreign.exitCode, 0);
      assert.include(foreign.output, `another cocode is already at ${link}`);
      assert.equal(yield* fs.readFileString(link), "#!/bin/sh\necho mine\n");
      // Not even from inside the versions folder, where `.` would resolve into it.
      const fromVersions = yield* installOver({ root, home, binDir, cwd: foreign.target });
      assert.notEqual(fromVersions.exitCode, 0);
      assert.equal(yield* fs.readFileString(link), "#!/bin/sh\necho mine\n");

      // A link that only looks like it points into versions (join() would normalize the ..).
      yield* fs.remove(link);
      yield* fs.makeDirectory(path.join(home, "other"), { recursive: true });
      yield* fs.writeFileString(path.join(home, "other/cocode"), "#!/bin/sh\n");
      yield* fs.symlink(`${home}/runtime/versions/../../other/cocode`, link);
      const climbing = yield* installOver({ root, home, binDir });
      assert.notEqual(climbing.exitCode, 0);
      assert.equal(yield* fs.readLink(link), `${home}/runtime/versions/../../other/cocode`);

      // Only `<version>/cocode` counts, not another program inside a version.
      yield* fs.remove(link);
      yield* fs.symlink(path.join(home, "runtime/versions/1.0.0/helper"), link);
      const sibling = yield* installOver({ root, home, binDir });
      assert.notEqual(sibling.exitCode, 0);
      assert.equal(yield* fs.readLink(link), path.join(home, "runtime/versions/1.0.0/helper"));

      // An upgrade over an older version's link, written through a symlinked CoCode home.
      yield* fs.remove(link);
      yield* fs.symlink(path.join(home, "runtime/versions/1.0.0/cocode"), link);
      yield* fs.symlink(home, path.join(root, "alias"));
      const upgrade = yield* installOver({
        root,
        home: path.join(root, "alias"),
        binDir,
        env: { SHELL: "/bin/zsh" },
      });
      assert.equal(upgrade.exitCode, 0, upgrade.output);
      assert.equal(
        yield* fs.readFileString(link),
        `#!/bin/sh\nexec '${path.join(upgrade.target, "cocode")}' "$@"\n`,
      );
      assert.include(
        upgrade.output,
        `printf '\\n%s\\n' 'export PATH="$PATH:$HOME/bin"' >> ~/.zshrc`,
      );

      // Containers and CI often have no SHELL; `set -u` must not stop the installer there.
      const noShell = yield* installOver({ root, home, binDir });
      assert.equal(noShell.exitCode, 0, noShell.output);
      assert.include(noShell.output, `Add ${binDir} to your PATH`);

      // Its folder on PATH with a trailing slash is still this cocode, not another one.
      const slashed = yield* installOver({
        root,
        home,
        binDir,
        env: { PATH: `${binDir}/:/usr/bin:/bin` },
      });
      assert.equal(slashed.exitCode, 0, slashed.output);
      assert.include(slashed.output, "Run cocode up to connect this computer");

      // A relative folder is made absolute, so the PATH command never follows the working directory.
      const relative = yield* installOver({
        root,
        home,
        binDir: "bin",
        cwd: root,
        env: { SHELL: "/bin/zsh" },
      });
      assert.equal(relative.exitCode, 0, relative.output);
      assert.include(relative.output, `'export PATH="$PATH:$HOME/bin"'`);

      yield* fs.remove(link);
      yield* fs.symlink(path.join(home, "bin/cocode"), link);
      const overDesktop = yield* installOver({ root, home: `${home}//`, binDir: `${binDir}/` });
      assert.equal(overDesktop.exitCode, 0, overDesktop.output);
      assert.equal(
        yield* fs.readFileString(link),
        `#!/bin/sh\nexec '${path.join(home, "runtime/versions/1.2.3/cocode")}' "$@"\n`,
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

// regression: #67749
it.live("expands a home-relative COCODE_HOME the way the server does", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
    const cwd = path.join(root, "cwd");
    const binDir = path.join(root, "bin");
    yield* fs.makeDirectory(cwd);
    const installed = yield* installOver({
      root,
      home: path.join(root, "cocode-data"),
      binDir,
      cwd,
      env: { HOME: root, COCODE_HOME: "~/cocode-data" },
    });
    assert.equal(installed.exitCode, 0, installed.output);
    assert.equal(
      yield* fs.readFileString(path.join(binDir, "cocode")),
      `#!/bin/sh\nexec '${path.join(installed.target, "cocode")}' "$@"\n`,
    );
    assert.deepEqual(yield* fs.readDirectory(cwd), []);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

// regression: #66527
it.live("keeps a desktop launcher that runs a newer build than the default channel", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
    const home = path.join(root, "home");
    const binDir = path.join(root, "bin");
    const link = path.join(binDir, "cocode");
    const desktop = `#!/bin/sh
if [ -n "$FORCE_COLOR" ] && [ -z "$NO_COLOR" ]; then printf '\\033[1mcocode\\033[0m '; else printf 'cocode '; fi
echo 'v1.2.4-nightly.20261226.1'
`;
    yield* fs.makeDirectory(binDir, { recursive: true });
    yield* fs.makeDirectory(path.join(home, "bin"), { recursive: true });
    yield* fs.writeFileString(path.join(home, "bin/cocode"), desktop, { mode: 0o755 });
    yield* fs.symlink(path.join(home, "bin/cocode"), link);
    const server = NodeHttp.createServer((request, response) => {
      if (request.url === "/releases/latest") {
        response.writeHead(200).end("1.2.3\n");
      } else {
        response.writeHead(404).end();
      }
    });
    yield* Effect.acquireRelease(
      Effect.callback<void>((resume) => {
        server.listen(0, "127.0.0.1", () => resume(Effect.void));
      }),
      () =>
        Effect.callback<void>((resume) => {
          server.closeAllConnections();
          server.close(() => resume(Effect.void));
        }),
    );
    const address = server.address();
    if (address === null || typeof address === "string") return yield* Effect.die("no TCP address");
    const baseEnv = {
      HOME: root,
      COCODE_VERSION: "",
      COCODE_RELEASES_URL: `http://127.0.0.1:${address.port}/releases`,
      FORCE_COLOR: "1",
      NO_COLOR: "",
    };
    const result = yield* installOver({ root, home, binDir, env: baseEnv });
    assert.equal(yield* fs.readFileString(link), desktop);
    assert.equal(result.exitCode, 0, result.output);
    assert.include(result.output, "it runs 1.2.4-nightly.20261226.1, newer than 1.2.3");

    const chosen = yield* installOver({
      root,
      home,
      binDir,
      env: { ...baseEnv, COCODE_CHANNEL: "stable" },
    });
    assert.equal(chosen.exitCode, 0, chosen.output);
    assert.equal(
      yield* fs.readFileString(link),
      `#!/bin/sh\nexec '${path.join(chosen.target, "cocode")}' "$@"\n`,
    );

    // A stable release is newer than its own nightlies.
    yield* fs.writeFileString(
      path.join(home, "bin/cocode"),
      "#!/bin/sh\necho 'cocode v1.2.3-nightly.20261226.1'\n",
      { mode: 0o755 },
    );
    yield* fs.remove(link);
    yield* fs.symlink(path.join(home, "bin/cocode"), link);
    const upgrade = yield* installOver({ root, home, binDir, env: baseEnv });
    assert.equal(upgrade.exitCode, 0, upgrade.output);
    assert.equal(
      yield* fs.readFileString(link),
      `#!/bin/sh\nexec '${path.join(upgrade.target, "cocode")}' "$@"\n`,
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live(
  "[control:int-install-keeps-publisher] keeps the first complete runtime when two installers publish the same version",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
      const version = "1.2.3";
      const platform = HostProcess.Platform.defaultValue();
      const arch = HostProcess.Architecture.defaultValue();
      const basename = `cocode-${version}-${platform}-${arch}`;
      const archiveName = `${basename}.tar.gz`;
      const archivePath = path.join(root, archiveName);
      const bundled = path.join(root, basename);
      const target = path.join(root, "runtime", "versions", version);
      const bin = path.join(root, "bin");
      yield* fs.makeDirectory(bundled);
      yield* fs.writeFileString(
        path.join(bundled, "cocode"),
        [
          "#!/bin/sh",
          'printf "%s\\n" "$INSTALL_FIXTURE_ID" > "$(dirname "$0")/publisher"',
          'curl -fsS "$INSTALL_FIXTURE_ORIGIN/ready/$INSTALL_FIXTURE_ID"',
        ].join("\n") + "\n",
      );
      yield* fs.chmod(path.join(bundled, "cocode"), 0o755);
      const tar = yield* spawner.spawn(
        ChildProcess.make("tar", ["-czf", archivePath, "-C", root, basename]),
      );
      assert.equal(Number(yield* tar.exitCode), 0);
      const archive = yield* fs.readFile(archivePath);
      const checksum = NodeCrypto.createHash("sha256").update(archive).digest("hex");
      const ready = new Map<string, NodeHttp.ServerResponse>();
      const server = NodeHttp.createServer((request, response) => {
        if (request.url === `/download/v${version}/SHA256SUMS`) {
          response.end(`${checksum}  ${archiveName}\n`);
        } else if (request.url === `/download/v${version}/${archiveName}`) {
          response.end(archive);
        } else if (request.url === "/ready/first" || request.url === "/ready/second") {
          ready.set(request.url, response);
          if (ready.size === 2) ready.get("/ready/first")?.end("publish");
        } else {
          response.writeHead(404).end();
        }
      });
      yield* Effect.acquireRelease(
        Effect.callback<void>((resume) => {
          server.listen(0, "127.0.0.1", () => resume(Effect.void));
        }),
        () =>
          Effect.callback<void>((resume) => {
            server.closeAllConnections();
            server.close(() => resume(Effect.void));
          }),
      );
      const address = server.address();
      if (address === null || typeof address === "string")
        return yield* Effect.die("No TCP address");
      const origin = `http://127.0.0.1:${address.port}`;
      const install = Effect.fn("test.concurrentInstall")(function* (id: string) {
        const child = yield* spawner.spawn(
          ChildProcess.make("sh", [path.join(import.meta.dirname, "install.sh")], {
            env: {
              PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
              HOME: root,
              COCODE_HOME: root,
              COCODE_VERSION: version,
              COCODE_RELEASES_URL: origin,
              COCODE_ACCESS_TOKEN: "fixture-token",
              COCODE_INSTALL_BIN_DIR: bin,
              INSTALL_FIXTURE_ID: id,
              INSTALL_FIXTURE_ORIGIN: origin,
            },
            extendEnv: false,
          }),
        );
        return yield* Effect.all([child.exitCode, collect(child.stderr)], {
          concurrency: "unbounded",
        });
      });
      const second = yield* install("second").pipe(Effect.forkScoped);
      const [firstCode, firstError] = yield* install("first");
      ready.get("/ready/second")?.end("publish");
      assert.equal(Number(firstCode), 0, firstError);
      const [secondCode, secondError] = yield* Fiber.join(second);
      assert.equal(Number(secondCode), 0, secondError);
      assert.equal(yield* fs.readFileString(path.join(target, "publisher")), "first\n");
      assert.sameMembers(yield* fs.readDirectory(target), [
        "publisher",
        "cocode",
        ".install-complete",
      ]);
      assert.equal(
        yield* fs.readFileString(path.join(bin, "cocode")),
        `#!/bin/sh\nexec '${path.join(target, "cocode")}' "$@"\n`,
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
