import * as NodeNet from "node:net";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, expect, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Path from "effect/Path";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as TestConsole from "effect/testing/TestConsole";
import * as Command from "effect/cli/Command";
import * as HostProcess from "@cocode/shared/HostProcess";
import * as NetService from "@cocode/shared/Net";

import packageJson from "../../package.json" with { type: "json" };
import * as BootService from "../cloud/bootService.ts";
import { posixLauncherScript } from "../cloud/pinnedRuntime.ts";
import * as ProcessRunner from "../processRunner.ts";
import {
  findOwnedLauncher,
  findRecordedLaunchers,
  spawnWindowsRemoval,
  uninstallCommand,
} from "./uninstall.ts";

const layerTest = Layer.mergeAll(NodeServices.layer, NetService.layer, FetchHttpClient.layer);

const makeSystemdProcessRunner = () =>
  ProcessRunner.ProcessRunner.of({
    run: (input) =>
      Effect.succeed({
        stdout: "",
        stderr: "",
        code: ChildProcessSpawner.ExitCode(input.command === "busctl" ? 1 : 0),
        timedOut: false,
        stdoutTruncated: false,
        stderrTruncated: false,
        stdoutInvalidUtf8: false,
        stderrInvalidUtf8: false,
      }),
  });

it.live(
  "[control:int-uninstall-spawn] runs the Windows cleanup from System32 and reports failure when its shell cannot start",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "cocode-uninstall-shell-" });
      const runtimeDir = path.join(baseDir, "runtime");
      yield* fs.makeDirectory(runtimeDir);
      const bootServiceLayer = BootService.layer({
        baseDir,
        logsDir: path.join(baseDir, "userdata", "logs"),
        cliVersion: packageJson.version,
      }).pipe(
        Layer.provide(
          Layer.mergeAll(
            ProcessRunner.layer,
            Layer.succeed(HostProcess.Platform, "win32"),
            ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} })),
          ),
        ),
      );
      const missingResult = yield* Command.runWith(uninstallCommand, {
        version: packageJson.version,
      })(["--base-dir", baseDir, "--yes"]).pipe(
        Effect.result,
        Effect.provide(bootServiceLayer),
        Effect.provideService(HostProcess.Environment, {
          ComSpec: path.join(baseDir, "missing-cmd.exe"),
          SystemRoot: String.raw`C:\Windows`,
        }),
        Effect.provideService(HostProcess.Platform, "win32"),
        Effect.provideService(HostProcess.IsExecutable, false),
        Effect.provide(
          Layer.mergeAll(
            ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} })),
            Layer.fresh(TestConsole.layer),
          ),
        ),
      );
      expect(missingResult._tag, "an unavailable cleanup shell must fail uninstall").toBe(
        "Failure",
      );

      if (HostProcess.Platform.defaultValue() === "win32") return;

      const recorded = Promise.withResolvers<{
        readonly cwd: string;
        readonly argv: ReadonlyArray<string>;
        readonly env: Record<string, string | undefined>;
      }>();
      const server = yield* Effect.acquireRelease(
        Effect.promise(
          () =>
            new Promise<{ readonly server: NodeNet.Server; readonly port: number }>(
              (resolve, reject) => {
                const s = NodeNet.createServer((socket) => {
                  let body = "";
                  socket.on("data", (chunk) => {
                    body += chunk.toString();
                  });
                  socket.on("end", () => recorded.resolve(JSON.parse(body)));
                });
                s.once("error", reject);
                s.listen(0, "127.0.0.1", () => {
                  const address = s.address();
                  if (address === null || typeof address === "string") {
                    reject(new Error("Expected TCP address"));
                    return;
                  }
                  resolve({ server: s, port: address.port });
                });
              },
            ),
        ),
        ({ server: s }) => Effect.promise(() => new Promise<void>((done) => s.close(() => done()))),
      );
      const winRoot = path.join(baseDir, "win");
      const system32Dir = `${winRoot}\\System32`;
      yield* fs.makeDirectory(system32Dir);
      const fakeComSpec = path.join(baseDir, "fake-cmd.mjs");
      yield* fs.writeFileString(
        fakeComSpec,
        [
          `#!${process.execPath}`,
          'import * as net from "node:net";',
          `const socket = net.connect(${server.port}, "127.0.0.1", () => {`,
          "  socket.end(JSON.stringify({",
          "    cwd: process.cwd(),",
          "    argv: process.argv.slice(2),",
          "    env: {",
          "      COCODE_UNINSTALL_CONHOST: process.env.COCODE_UNINSTALL_CONHOST,",
          "      COCODE_UNINSTALL_PING: process.env.COCODE_UNINSTALL_PING,",
          "      COCODE_UNINSTALL_RUNTIME: process.env.COCODE_UNINSTALL_RUNTIME,",
          "    },",
          "  }));",
          "});",
        ].join("\n"),
      );
      yield* fs.chmod(fakeComSpec, 0o755);

      const scheduledResult = yield* Command.runWith(uninstallCommand, {
        version: packageJson.version,
      })(["--base-dir", baseDir, "--yes"]).pipe(
        Effect.result,
        Effect.provide(bootServiceLayer),
        Effect.provideService(HostProcess.Environment, {
          ComSpec: fakeComSpec,
          SystemRoot: winRoot,
        }),
        Effect.provideService(HostProcess.Platform, "win32"),
        Effect.provideService(HostProcess.IsExecutable, false),
        Effect.provide(
          Layer.mergeAll(
            ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} })),
            Layer.fresh(TestConsole.layer),
          ),
        ),
      );
      expect(scheduledResult._tag).toBe("Success");
      const captured = yield* Effect.promise(() => recorded.promise);
      expect(captured.argv.at(-1)).toBe(
        '"start "" /wait "%COCODE_UNINSTALL_CONHOST%" --headless "%COCODE_UNINSTALL_PING%" -n 3 127.0.0.1 >nul & rmdir /s /q "%COCODE_UNINSTALL_RUNTIME%""',
      );
      expect(captured.cwd).toBe(yield* fs.realPath(system32Dir));
      expect(captured.env).toEqual({
        COCODE_UNINSTALL_CONHOST: `${system32Dir}\\conhost.exe`,
        COCODE_UNINSTALL_PING: `${system32Dir}\\ping.exe`,
        COCODE_UNINSTALL_RUNTIME: runtimeDir,
      });
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.layer(layerTest)("cocode uninstall command", (it) => {
  it.effect("names another home's service it leaves installed", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "cocode-uninstall-cli-test-" });
      const home = yield* fs.makeTempDirectoryScoped({ prefix: "cocode-uninstall-service-home-" });
      const unitPath = path.join(
        home,
        ".config",
        "systemd",
        "user",
        BootService.BOOT_SERVICE_UNIT_FILE,
      );
      yield* fs.makeDirectory(path.dirname(unitPath), { recursive: true });
      yield* fs.writeFileString(
        unitPath,
        BootService.renderBootServiceUnit({
          program: ["/home/me/.cocode/runtime/versions/1.0.0/cocode", "__service-launcher"],
          baseDir: "/home/me/.cocode",
          logPath: "/home/me/.cocode/userdata/logs/boot-service.log",
          unitPath,
        }),
      );
      const bootServiceLayer = BootService.layer({
        baseDir,
        logsDir: path.join(baseDir, "userdata", "logs"),
        cliVersion: packageJson.version,
      }).pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(ProcessRunner.ProcessRunner, makeSystemdProcessRunner()),
            Layer.succeed(HostProcess.Platform, "linux"),
            Layer.succeed(HostProcess.UserId, 1000),
            ConfigProvider.layer(ConfigProvider.fromEnv({ env: { HOME: home } })),
          ),
        ),
      );

      const output = yield* Command.runWith(uninstallCommand, { version: packageJson.version })([
        "--base-dir",
        baseDir,
        "--yes",
      ]).pipe(
        Effect.andThen(TestConsole.logLines),
        Effect.map((lines) => lines.join("\n")),
        Effect.provide(bootServiceLayer),
        Effect.provideService(HostProcess.Environment, {}),
        Effect.provideService(HostProcess.IsExecutable, false),
        Effect.provide(
          Layer.mergeAll(
            ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} })),
            Layer.fresh(TestConsole.layer),
          ),
        ),
      );
      assert.include(output, "--base-dir '/home/me/.cocode'");
    }),
  );

  it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "[control:sync-fix-51325] removes a pre-recording install's command when run through npx",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const home = yield* fs.makeTempDirectoryScoped({ prefix: "cocode-uninstall-cli-test-" });
        const baseDir = path.join(home, ".cocode");
        const entry = (version: string) =>
          path.join(baseDir, "runtime/versions", version, "cocode");
        const installed = entry("0.1.0");
        for (const executable of [installed, entry(packageJson.version)]) {
          yield* fs.makeDirectory(path.dirname(executable), { recursive: true });
          yield* fs.writeFileString(executable, "", { mode: 0o755 });
        }
        const binDir = path.join(home, ".local/bin");
        const launcher = path.join(binDir, "cocode");
        yield* fs.makeDirectory(binDir, { recursive: true });
        yield* fs.symlink(installed, launcher);
        const alias = path.join(home, "alias-bin/cocode");
        yield* fs.makeDirectory(path.dirname(alias), { recursive: true });
        yield* fs.symlink(launcher, alias);
        const bootServiceLayer = BootService.layer({
          baseDir,
          logsDir: path.join(baseDir, "userdata", "logs"),
          cliVersion: packageJson.version,
        }).pipe(
          Layer.provide(
            Layer.mergeAll(
              Layer.succeed(ProcessRunner.ProcessRunner, makeSystemdProcessRunner()),
              Layer.succeed(HostProcess.Platform, "linux"),
              Layer.succeed(HostProcess.UserId, 1000),
              ConfigProvider.layer(ConfigProvider.fromEnv({ env: { HOME: home } })),
            ),
          ),
        );

        yield* Command.runWith(uninstallCommand, { version: packageJson.version })([
          "--base-dir",
          baseDir,
          "--yes",
        ]).pipe(
          Effect.provide(bootServiceLayer),
          Effect.provideService(HostProcess.Environment, {
            PATH: `${path.dirname(alias)}:${binDir}`,
          }),
          Effect.provideService(HostProcess.HomeDirectory, home),
          Effect.provideService(HostProcess.IsExecutable, true),
          Effect.provideService(HostProcess.InvokedAs, entry(packageJson.version)),
          Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} }))),
        );

        assert.isFalse(yield* fs.exists(path.join(baseDir, "runtime")));
        assert.isFalse(yield* fs.exists(path.join(baseDir, "userdata")));
        for (const link of [launcher, alias]) {
          assert.isFalse(yield* fs.readLink(link).pipe(Effect.isSuccess), link);
        }
      }),
  );
});

it.layer(NodeServices.layer)("cocode uninstall launcher", (it) => {
  it.effect("claims only a launcher that points into this home's runtime tree", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      // macOS spells the temp folder /var but resolves it to /private/var.
      const root = yield* fs
        .makeTempDirectoryScoped({ prefix: "cocode-uninstall-" })
        .pipe(Effect.flatMap(fs.realPath));
      const versionsDir = path.join(root, "runtime/versions");
      const exe = path.join(versionsDir, "1.0.0/cocode");
      const otherExe = path.join(root, "other/runtime/versions/1.0.0/cocode");
      const copy = path.join(root, "copy/cocode");
      for (const file of [exe, otherExe, copy]) {
        yield* fs.makeDirectory(path.dirname(file), { recursive: true });
        yield* fs.writeFileString(file, "");
      }
      const ours = path.join(root, "bin/cocode");
      const theirs = path.join(root, "other/bin/cocode");
      yield* fs.makeDirectory(path.dirname(ours), { recursive: true });
      yield* fs.makeDirectory(path.dirname(theirs), { recursive: true });
      yield* fs.symlink(exe, ours);
      yield* fs.symlink(otherExe, theirs);

      assert.equal(yield* findOwnedLauncher({ launchedAs: ours, versionsDir }), ours);
      assert.isUndefined(yield* findOwnedLauncher({ launchedAs: theirs, versionsDir }));
      assert.isUndefined(yield* findOwnedLauncher({ launchedAs: copy, versionsDir }));
      assert.isUndefined(yield* findOwnedLauncher({ launchedAs: undefined, versionsDir }));
      // A script launcher execs by absolute path, so argv0 names the executable.
      const scriptDir = path.join(root, "script-bin");
      const script = path.join(scriptDir, "cocode");
      yield* fs.makeDirectory(scriptDir);
      yield* fs.writeFileString(script, posixLauncherScript(exe), { mode: 0o755 });
      assert.equal(
        yield* findOwnedLauncher({ launchedAs: exe, versionsDir }).pipe(
          Effect.provideService(HostProcess.Environment, { PATH: scriptDir }),
        ),
        script,
      );
      const editedScript = path.join(scriptDir, "cocode-edited");
      yield* fs.writeFileString(editedScript, `${posixLauncherScript(exe)}# mine\n`);

      // On Windows, only the shim exactly as written is ours; a user's wrapper stays.
      const shimDir = path.join(root, "win-bin");
      const shim = path.join(shimDir, "cocode.cmd");
      yield* fs.makeDirectory(shimDir);
      const windowsOwner = (contents: string) =>
        fs
          .writeFileString(shim, contents)
          .pipe(
            Effect.andThen(findOwnedLauncher({ launchedAs: exe, versionsDir })),
            Effect.provideService(HostProcess.Platform, "win32"),
            Effect.provideService(HostProcess.Environment, { PATH: shimDir }),
          );
      assert.equal(yield* windowsOwner(`@echo off\r\n"${exe}" %*`), shim);
      assert.isUndefined(yield* windowsOwner(`@echo off\r\nset FOO=1\r\n"${exe}" %*`));

      // npx can run another version than the installed one, so uninstall also reads the
      // recorded launchers: through a symlinked home, and dangling after a prune.
      const throughAlias = path.join(root, "bin/cocode-alias");
      const pruned = path.join(root, "bin/cocode-pruned");
      const scriptThroughAlias = path.join(scriptDir, "cocode-alias");
      const prunedScript = path.join(scriptDir, "cocode-pruned");
      yield* fs.symlink(root, path.join(root, "alias"));
      yield* fs.symlink(path.join(root, "alias/runtime/versions/1.0.0/cocode"), throughAlias);
      yield* fs.symlink(path.join(versionsDir, "0.9.0/cocode"), pruned);
      yield* fs.writeFileString(
        scriptThroughAlias,
        posixLauncherScript(path.join(root, "alias/runtime/versions/1.0.0/cocode")),
        { mode: 0o755 },
      );
      yield* fs.writeFileString(
        prunedScript,
        posixLauncherScript(path.join(versionsDir, "0.9.0/cocode")),
        { mode: 0o755 },
      );
      // Another program inside a version is not a launcher.
      const sibling = path.join(root, "bin/cocode-sibling");
      yield* fs.symlink(path.join(versionsDir, "1.0.0/node"), sibling);
      yield* fs.writeFileString(
        path.join(root, "runtime/launchers"),
        [
          ours,
          theirs,
          copy,
          throughAlias,
          pruned,
          sibling,
          script,
          scriptThroughAlias,
          prunedScript,
          editedScript,
          path.join(root, "missing"),
        ].join("\n") + "\n",
      );
      for (const dir of [versionsDir, path.join(root, "alias/runtime/versions")]) {
        assert.deepStrictEqual(yield* findRecordedLaunchers(dir), [
          ours,
          throughAlias,
          pruned,
          script,
          scriptThroughAlias,
          prunedScript,
        ]);
      }

      // On Windows only an unedited cocode.cmd is ours; a hand-edited wrapper belongs to the user.
      const cmd = path.join(root, "bin/cocode.cmd");
      const edited = path.join(root, "bin/edited.cmd");
      // A shim written through a junctioned home names the junction, not the real path.
      const cmdThroughAlias = path.join(root, "bin/cocode-alias.cmd");
      const aliasExe = path.join(root, "alias/runtime/versions/1.0.0/cocode");
      yield* fs.writeFileString(cmd, `@echo off\r\n"${exe}" %*`);
      yield* fs.writeFileString(edited, `@echo off\r\nset "COCODE_HOME=D:\\other"\r\n"${exe}" %*`);
      yield* fs.writeFileString(cmdThroughAlias, `@echo off\r\n"${aliasExe}" %*`);
      yield* fs.writeFileString(
        path.join(root, "runtime/launchers"),
        `${cmd}\r\n${edited}\r\n${cmdThroughAlias}\r\n`,
      );
      assert.deepStrictEqual(
        yield* findRecordedLaunchers(versionsDir).pipe(
          Effect.provideService(HostProcess.Platform, "win32"),
        ),
        [cmd, cmdThroughAlias],
      );
      assert.equal(
        yield* fs
          .writeFileString(shim, `@echo off\r\n"${aliasExe}" %*`)
          .pipe(
            Effect.andThen(findOwnedLauncher({ launchedAs: aliasExe, versionsDir })),
            Effect.provideService(HostProcess.Platform, "win32"),
            Effect.provideService(HostProcess.Environment, { PATH: shimDir }),
          ),
        shim,
      );
    }).pipe(Effect.provideService(HostProcess.Platform, "linux")),
  );
});

it.live.runIf(HostProcess.Platform.defaultValue() === "win32")(
  "cocode uninstall has cmd.exe remove the runtime directory with System32 tools, preserving spaces and literal environment-variable syntax",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "cocode-uninstall-" });
      const runtimeDir = path.join(root, "cocode home %COMSPEC% !COMSPEC! & data", "runtime");
      yield* fs.makeDirectory(path.join(runtimeDir, "versions", "1.0.0"), { recursive: true });
      yield* fs.writeFileString(path.join(runtimeDir, "versions", "1.0.0", "cocode.exe"), "");

      // The directory `cocode uninstall` is run from holds its own `ping`, which must stay unused.
      const marker = path.join(root, "ping-ran.txt");
      yield* fs.writeFileString(path.join(root, "ping.cmd"), '@echo ran>"%~dp0ping-ran.txt"\r\n');
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          const previous = process.cwd();
          process.chdir(root);
          return previous;
        }),
        (previous) => Effect.sync(() => process.chdir(previous)),
      );

      const child = spawnWindowsRemoval(yield* HostProcess.Environment, runtimeDir);
      yield* Effect.callback<void, Error>((resume) => {
        child.once("error", (error) => resume(Effect.fail(error)));
        child.once("exit", (code) =>
          resume(code === 0 ? Effect.void : Effect.die(`cmd.exe exited with ${code}`)),
        );
      });

      assert.isFalse(yield* fs.exists(runtimeDir));
      assert.isFalse(yield* fs.exists(marker));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
