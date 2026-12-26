import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@cocode/shared/HostProcess";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";
import * as TestConsole from "effect/testing/TestConsole";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { vi } from "vite-plus/test";
import type { ManagedUpdatesPolicy } from "@cocode/contracts/managedPolicy";

import packageJson from "../../package.json" with { type: "json" };
import * as BootService from "../cloud/bootService.ts";
import {
  pinnedRuntimePaths,
  posixLauncherScript,
  prunePinnedRuntimes,
  resolveLauncherPath,
} from "../cloud/pinnedRuntime.ts";
import { SERVICE_LAUNCHER_PROTOCOL } from "../cloud/serviceProtocol.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import { repointLauncher, resolveNewestVersion, runUpdate } from "./update.ts";

const unrelatedLsof = ProcessRunner.ProcessRunner.of({
  run: () =>
    Effect.succeed({
      stdout: "p1\nftxt\nn/usr/bin/true\n",
      stderr: "",
      code: ChildProcessSpawner.ExitCode(0),
      timedOut: false,
      stdoutTruncated: false,
      stderrTruncated: false,
      stdoutInvalidUtf8: false,
      stderrInvalidUtf8: false,
    }),
});

const emptyBootServiceLayer = (input: { readonly baseDir: string; readonly logsDir: string }) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const homeDir = yield* fs.makeTempDirectoryScoped({ prefix: "cocode-update-service-home-" });
      const runner = ProcessRunner.ProcessRunner.of({
        run: (command) =>
          command.command === "busctl"
            ? Effect.succeed({
                stdout: "",
                stderr: "",
                code: ChildProcessSpawner.ExitCode(1),
                timedOut: false,
                stdoutTruncated: false,
                stderrTruncated: false,
                stdoutInvalidUtf8: false,
                stderrInvalidUtf8: false,
              })
            : Effect.die(`unexpected boot service command: ${command.command}`),
      });
      return BootService.layer({
        baseDir: input.baseDir,
        logsDir: input.logsDir,
        cliVersion: "0.0.0",
      }).pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(ProcessRunner.ProcessRunner, runner),
            Layer.succeed(
              HttpClient.HttpClient,
              HttpClient.make(() => Effect.die("unexpected boot service http request")),
            ),
            Layer.succeed(HostProcess.Platform, "linux"),
            Layer.succeed(HostProcess.UserId, 1000),
            ConfigProvider.layer(ConfigProvider.fromEnv({ env: { HOME: homeDir } })),
          ),
        ),
      );
    }),
  );

const unusedProcessRunnerLayer = Layer.succeed(
  ProcessRunner.ProcessRunner,
  ProcessRunner.ProcessRunner.of({
    run: () => Effect.die("unexpected process run"),
  }),
);

it.effect("pages the hosted release feed until the requested channel is found", () =>
  Effect.gen(function* () {
    const pages: string[] = [];
    const httpClient = HttpClient.make((request) => {
      const url = new URL(request.url);
      assert.equal(url.origin, "https://code.comonad.co.uk");
      assert.equal(url.pathname, "/releases/index.json");
      assert.equal(request.headers.authorization, undefined);
      const page = url.searchParams.get("page") ?? "";
      pages.push(page);
      const tag_name = page === "1" ? "v1.2.4-preview.20260101.1" : "v1.2.3";
      return Effect.succeed(HttpClientResponse.fromWeb(request, Response.json([{ tag_name }])));
    });
    const version = yield* resolveNewestVersion("stable").pipe(
      Effect.provideService(HostProcess.Environment, { GH_TOKEN: "gh-token" }),
      Effect.provideService(HttpClient.HttpClient, httpClient),
    );
    assert.equal(version, "1.2.3");
    assert.deepStrictEqual(pages, ["1", "2"]);
  }),
);

it.layer(NodeServices.layer)("cocode update under a managed policy", (it) => {
  const runWithPolicy = (
    updates: ManagedUpdatesPolicy,
    input: { readonly channel?: "stable" | "nightly"; readonly requestedVersion?: string } = {},
    httpClient = HttpClient.make(() => Effect.die("unexpected release lookup")),
  ) =>
    runUpdate({
      baseDir: "/unused",
      logsDir: "/unused",
      databasePath: "/unused",
      serverRuntimeStatePath: "/unused",
      channel: input.channel,
      requestedVersion: input.requestedVersion,
      allowDowngrade: false,
      assumeYes: true,
    }).pipe(
      Effect.flip,
      Effect.provide(
        Layer.mergeAll(
          ManagedPolicy.layerTest({
            schemaVersion: 1,
            organization: "Example Corp",
            limits: { updates },
          }),
          emptyBootServiceLayer({ baseDir: "/unused", logsDir: "/unused" }),
          unusedProcessRunnerLayer,
          Layer.succeed(HttpClient.HttpClient, httpClient),
        ),
      ),
    );

  it.effect("refuses to update when updates are off", () =>
    Effect.gen(function* () {
      const error = yield* runWithPolicy({ mode: "off" });
      assert.equal(error.message, "Example Corp manages CoCode updates.");
    }),
  );
});

it.layer(NodeServices.layer)("cocode update launcher", (it) => {
  it.effect("repoints a POSIX wrapper found from the running executable", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "cocode update 'home " });
      const oldExe = path.join(root, "runtime/versions/1.0.0/cocode");
      const newExe = path.join(root, "runtime/versions/2.0.0/cocode");
      const launcher = path.join(root, "bin/cocode");
      for (const file of [oldExe, newExe, launcher]) {
        yield* fs.makeDirectory(path.dirname(file), { recursive: true });
      }
      yield* fs.writeFileString(oldExe, "");
      yield* fs.writeFileString(newExe, "");
      const script = (target: string) =>
        "#!/bin/sh\nexec '" + target.replaceAll("'", "'\\''") + '\' "$@"\n';
      yield* fs.writeFileString(launcher, script(oldExe), { mode: 0o755 });

      const repointed = yield* repointLauncher({
        launchedAs: oldExe,
        baseDir: root,
        targetEntryPath: newExe,
      }).pipe(
        Effect.provideService(HostProcess.Environment, { PATH: path.dirname(launcher) }),
        Effect.provideService(HostProcess.HomeDirectory, root),
      );
      assert.equal(Option.getOrUndefined(repointed), yield* fs.realPath(launcher));
      assert.equal(yield* fs.readFileString(launcher), script(newExe));
    }).pipe(Effect.provideService(HostProcess.Platform, "linux")),
  );

  it.effect.each([false, true])(
    "[control:sync-fix-51339] repoints a link and a generated script through an alias: %s",
    (throughAlias) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.realPath(
          yield* fs.makeTempDirectoryScoped({ prefix: "cocode-update-" }),
        );
        const oldExe = path.join(root, "runtime/versions/1.0.0/cocode");
        const newExe = path.join(root, "runtime/versions/2.0.0/cocode");
        const launcher = path.join(root, "bin/cocode");
        for (const file of [oldExe, newExe]) {
          yield* fs.makeDirectory(path.dirname(file), { recursive: true });
          yield* fs.writeFileString(file, "");
        }
        yield* fs.makeDirectory(path.dirname(launcher), { recursive: true });
        yield* fs.symlink(oldExe, launcher);
        const command = throughAlias ? path.join(root, "cocode") : launcher;
        if (throughAlias) yield* fs.symlink("bin/cocode", command);
        const script = path.join(root, "bin/cocode-script");
        yield* fs.writeFileString(script, posixLauncherScript(oldExe), { mode: 0o755 });
        yield* fs.writeFileString(path.join(root, "runtime/launchers"), `${script}\n`);

        const repointed = yield* repointLauncher({
          launchedAs: command,
          baseDir: root,
          targetEntryPath: newExe,
        }).pipe(Effect.provideService(HostProcess.Environment, { PATH: "" }));

        assert.deepStrictEqual(Option.getOrUndefined(repointed), launcher);
        if (throughAlias) assert.equal(yield* fs.readLink(command), "bin/cocode");
        for (const file of [launcher, script]) {
          assert.equal(yield* fs.readFileString(file), posixLauncherScript(newExe));
        }
        // Replaced, not written through.
        assert.equal(yield* fs.readFileString(oldExe), "");
      }).pipe(Effect.scoped, Effect.provideService(HostProcess.Platform, "linux")),
  );

  it.effect(
    "[control:sync-fix-52834] repoints legacy links through a linked home even with an absent old executable",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.realPath(
          yield* fs.makeTempDirectoryScoped({ prefix: "cocode-update-" }),
        );
        const home = path.join(root, "home");
        const alias = path.join(root, "home-link");
        const secondAlias = path.join(root, "second-home-link");
        const launcher = path.join(root, "bin/cocode");
        yield* fs.makeDirectory(home);
        yield* fs.makeDirectory(path.dirname(launcher));
        yield* fs.symlink(home, alias);
        yield* fs.symlink(home, secondAlias);
        const oldExe = path.join(home, "runtime/versions/1.0.0/cocode");
        const newExe = path.join(alias, "runtime/versions/2.0.0/cocode");
        for (const file of [oldExe, newExe]) {
          yield* fs.makeDirectory(path.dirname(file), { recursive: true });
          yield* fs.writeFileString(file, "");
        }
        for (const target of [oldExe, path.join(secondAlias, "runtime/versions/1.0.0/cocode")]) {
          if (target !== oldExe) {
            assert.equal(yield* fs.readFileString(oldExe), "");
            yield* fs.remove(oldExe);
            yield* fs.remove(launcher);
          }
          yield* fs.symlink(target, launcher);
          const repointed = yield* repointLauncher({
            launchedAs: launcher,
            baseDir: alias,
            targetEntryPath: newExe,
          });
          assert.equal(Option.getOrUndefined(repointed), launcher);
          assert.equal(yield* fs.readFileString(launcher), posixLauncherScript(newExe));
        }
      }).pipe(Effect.provideService(HostProcess.Platform, "linux")),
  );

  it.effect("[control:sync-fix-51339-win] repoints a recorded Windows launcher outside PATH", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped();
      const baseDir = path.join(root, "home");
      const runtimeDir = path.join(baseDir, "runtime");
      const launcher = path.join(root, "custom bin", "cocode.cmd");
      const launchedAs = path.join(runtimeDir, "versions", "1.0.0", "cocode.exe");
      const targetEntryPath = path.join(runtimeDir, "versions", "2.0.0", "cocode.exe");
      yield* fs.makeDirectory(runtimeDir, { recursive: true });
      yield* fs.makeDirectory(path.dirname(launcher), { recursive: true });
      yield* fs.writeFileString(launcher, `@echo off\r\n"${launchedAs}" %*`);
      yield* fs.writeFileString(path.join(runtimeDir, "launchers"), `${launcher}\r\n`);
      const onPath = path.join(root, "path bin", "cocode.cmd");
      yield* fs.makeDirectory(path.dirname(onPath), { recursive: true });
      yield* fs.writeFileString(onPath, `@echo off\r\n"${launchedAs}" %*`);
      const wrapper = path.join(root, "wrapper bin", "cocode.cmd");
      const wrapped = `@echo off\r\nset COCODE_FLAG=1\r\n"${launchedAs}" %*`;
      yield* fs.makeDirectory(path.dirname(wrapper), { recursive: true });
      yield* fs.writeFileString(wrapper, wrapped);

      const repointed = yield* repointLauncher({ launchedAs, baseDir, targetEntryPath }).pipe(
        Effect.provideService(HostProcess.Environment, {
          PATH: `${path.dirname(wrapper)};${path.dirname(onPath)}`,
        }),
      );

      assert.equal(Option.getOrUndefined(repointed), onPath);
      for (const shim of [launcher, onPath]) {
        assert.equal(yield* fs.readFileString(shim), `@echo off\r\n"${targetEntryPath}" %*`);
      }
      assert.equal(yield* fs.readFileString(wrapper), wrapped);
    }).pipe(Effect.scoped, Effect.provideService(HostProcess.Platform, "win32")),
  );

  it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "repoints a Windows launcher written through the physical path of a linked home",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
        const physicalHome = path.join(root, "physical");
        const linkedHome = path.join(root, "linked");
        const physicalVersions = path.join(physicalHome, "runtime", "versions");
        yield* fs.makeDirectory(physicalVersions, { recursive: true });
        yield* fs.symlink(physicalHome, linkedHome);
        const launchedAs = path.join(physicalVersions, "1.0.0", "cocode.exe");
        const targetEntryPath = path.join(linkedHome, "runtime", "versions", "2.0.0", "cocode.exe");
        const shim = path.join(root, "bin", "cocode.cmd");
        yield* fs.makeDirectory(path.dirname(shim), { recursive: true });
        yield* fs.writeFileString(shim, `@echo off\r\n"${launchedAs}" %*`);

        const repointed = yield* repointLauncher({
          launchedAs,
          baseDir: linkedHome,
          targetEntryPath,
        }).pipe(Effect.provideService(HostProcess.Environment, { PATH: path.dirname(shim) }));

        assert.equal(Option.getOrUndefined(repointed), shim);
        assert.equal(yield* fs.readFileString(shim), `@echo off\r\n"${targetEntryPath}" %*`);
      }).pipe(Effect.scoped, Effect.provideService(HostProcess.Platform, "win32")),
  );

  it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "repoints a Windows launcher that names the home through a link",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
        const physicalHome = path.join(root, "physical");
        const linkedHome = path.join(root, "linked");
        const physicalVersions = path.join(physicalHome, "runtime", "versions");
        yield* fs.makeDirectory(path.join(physicalVersions, "1.0.0"), { recursive: true });
        yield* fs.writeFileString(path.join(physicalVersions, "1.0.0", "cocode.exe"), "");
        yield* fs.symlink(physicalHome, linkedHome);
        const launchedAs = path.join(linkedHome, "runtime", "versions", "1.0.0", "cocode.exe");
        const targetEntryPath = path.join(physicalVersions, "2.0.0", "cocode.exe");
        const shim = path.join(root, "bin", "cocode.cmd");
        yield* fs.makeDirectory(path.dirname(shim), { recursive: true });
        yield* fs.writeFileString(shim, `@echo off\r\n"${launchedAs}" %*`);

        const repointed = yield* repointLauncher({
          launchedAs,
          baseDir: physicalHome,
          targetEntryPath,
        }).pipe(Effect.provideService(HostProcess.Environment, { PATH: path.dirname(shim) }));

        assert.equal(Option.getOrUndefined(repointed), shim);
        assert.equal(yield* fs.readFileString(shim), `@echo off\r\n"${targetEntryPath}" %*`);
      }).pipe(Effect.scoped, Effect.provideService(HostProcess.Platform, "win32")),
  );

  it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "[control:sync-fix-51339-script] finds the script that ran this executable and rewrites it, keeping aliases and arguments",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const root = yield* fs.realPath(
          yield* fs.makeTempDirectoryScoped({ prefix: "cocode-update-" }),
        );
        // A quote and a space in the home path exercise the script's quoting.
        const home = path.join(root, "it's home");
        const entry = (version: string) => path.join(home, "runtime/versions", version, "cocode");
        for (const version of ["1.0.0", "2.0.0"]) {
          yield* fs.makeDirectory(path.dirname(entry(version)), { recursive: true });
          yield* fs.writeFileString(entry(version), '#!/bin/sh\nprintf \'[%s]\\n\' "$0" "$@"\n', {
            mode: 0o755,
          });
        }
        const launcher = path.join(root, "bin/cocode");
        const alias = path.join(root, "alias/cocode");
        yield* fs.makeDirectory(path.dirname(launcher), { recursive: true });
        yield* fs.makeDirectory(path.dirname(alias), { recursive: true });
        yield* fs.writeFileString(launcher, posixLauncherScript(entry("1.0.0")), { mode: 0o755 });
        yield* fs.symlink(launcher, alias);
        const repoint = (environment: Record<string, string>) =>
          repointLauncher({
            // The script execs by absolute path, so argv0 names the executable.
            launchedAs: entry("1.0.0"),
            baseDir: home,
            targetEntryPath: entry("2.0.0"),
          }).pipe(Effect.provideService(HostProcess.Environment, environment));

        assert.equal(
          Option.getOrUndefined(yield* repoint({ PATH: path.dirname(alias) })),
          launcher,
        );
        assert.equal(yield* fs.readLink(alias), launcher);
        const args = ["two words", "it's quoted", "", "*", "$HOME"];
        assert.equal(
          yield* spawner.string(ChildProcess.make(alias, args, { cwd: root })),
          [entry("2.0.0"), ...args].map((arg) => `[${arg}]\n`).join(""),
        );

        // Like the shell, a relative PATH entry resolves from the working directory, and a
        // script nobody can execute is passed over.
        const unrunnable = path.join(root, "unrunnable/cocode");
        yield* fs.makeDirectory(path.dirname(unrunnable), { recursive: true });
        yield* fs.writeFileString(unrunnable, posixLauncherScript(entry("2.0.0")), { mode: 0o644 });
        yield* fs.writeFileString(launcher, posixLauncherScript(entry("2.0.0")), { mode: 0o755 });
        const relative = yield* repointLauncher({
          launchedAs: entry("2.0.0"),
          baseDir: home,
          targetEntryPath: entry("1.0.0"),
        }).pipe(
          Effect.provideService(HostProcess.Environment, {
            PATH: `${path.dirname(unrunnable)}:bin`,
          }),
          Effect.provideService(HostProcess.WorkingDirectory, root),
        );
        assert.equal(Option.getOrUndefined(relative), launcher);
        assert.equal(yield* fs.readFileString(unrunnable), posixLauncherScript(entry("2.0.0")));

        // An edited script is the user's own wrapper now.
        const edited = `${posixLauncherScript(entry("1.0.0"))}# mine\n`;
        yield* fs.writeFileString(launcher, edited);
        assert.isTrue(Option.isNone(yield* repoint({ PATH: path.dirname(launcher) })));
        assert.equal(yield* fs.readFileString(launcher), edited);

        const custom = path.join(root, "custom/bin/cocode");
        yield* fs.makeDirectory(path.dirname(custom), { recursive: true });
        for (const command of [launcher, custom]) {
          yield* fs.writeFileString(command, posixLauncherScript(entry("1.0.0")), { mode: 0o755 });
        }
        yield* fs.writeFileString(path.join(home, "runtime/launchers"), `${launcher}\n${custom}\n`);
        yield* repoint({ PATH: path.dirname(launcher) });
        assert.equal(yield* fs.readFileString(custom), posixLauncherScript(entry("2.0.0")));
      }).pipe(Effect.scoped, Effect.provideService(HostProcess.Platform, "linux")),
  );

  it.effect.each([
    { name: "no launcher records", recorded: undefined },
    { name: "an empty launcher record", recorded: "" },
    { name: "whole launcher records", recorded: "/opt/cocode\n" },
    { name: "Windows launcher records", recorded: "C:\\cocode.cmd\r\n" },
    { name: "an unterminated launcher record", recorded: "/opt/t" },
    { name: "a record cut short after the read", recorded: "/opt/cocode\n", cut: "/opt/t" },
  ])("keeps the runtime a repointed launcher off PATH points at with $name", ({ recorded, cut }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "cocode-update-" });
      yield* TestClock.setTime(Duration.toMillis(Duration.days(1)));
      for (const version of ["1.0.0", "2.0.0"]) {
        const directory = path.join(root, "runtime/versions", version);
        yield* fs.makeDirectory(directory, { recursive: true });
        yield* fs.writeFileString(path.join(directory, "cocode"), "");
        yield* fs.writeFileString(path.join(directory, ".install-complete"), `${version}\n`);
        yield* fs.utimes(path.join(directory, ".install-complete"), 0, 0);
      }
      if (recorded !== undefined) {
        yield* fs.writeFileString(path.join(root, "runtime/launchers"), recorded);
      }
      const launcher = path.join(root, "cocode");
      yield* fs.symlink(path.join(root, "runtime/versions/1.0.0/cocode"), launcher);

      const launchersFile = path.join(root, "runtime/launchers");
      yield* repointLauncher({
        launchedAs: launcher,
        baseDir: root,
        targetEntryPath: path.join(root, "runtime/versions/2.0.0/cocode"),
      }).pipe(
        Effect.provideService(FileSystem.FileSystem, {
          ...fs,
          readFileString: (file, encoding) =>
            fs
              .readFileString(file, encoding)
              .pipe(
                Effect.tap(() =>
                  cut === undefined || file !== launchersFile
                    ? Effect.void
                    : fs.writeFileString(file, cut, { flag: "a" }),
                ),
              ),
        }),
      );
      const removed = yield* prunePinnedRuntimes({ baseDir: root, keep: [] }).pipe(
        Effect.provideService(ProcessRunner.ProcessRunner, unrelatedLsof),
        Effect.provideService(HostProcess.Platform, "darwin"),
        Effect.provideService(HostProcess.Environment, { PATH: "" }),
        Effect.provideService(HostProcess.HomeDirectory, root),
      );

      assert.deepStrictEqual(removed, ["1.0.0"]);
      assert.equal(
        yield* fs.readFileString(launcher),
        posixLauncherScript(path.join(root, "runtime/versions/2.0.0/cocode")),
      );
    }).pipe(Effect.provideService(HostProcess.Platform, "linux")),
  );

  const launcherFixture = Effect.fnUntraced(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.realPath(
      yield* fs.makeTempDirectoryScoped({ prefix: "cocode-update-" }),
    );
    const oldExe = path.join(root, "runtime/versions/1.0.0/cocode");
    const newExe = path.join(root, "runtime/versions/2.0.0/cocode");
    const launcher = path.join(root, "cocode");
    for (const file of [oldExe, newExe]) {
      yield* fs.makeDirectory(path.dirname(file), { recursive: true });
      yield* fs.writeFileString(file, "");
    }
    yield* fs.symlink(oldExe, launcher);
    return { root, oldExe, newExe, launcher, launchersFile: path.join(root, "runtime/launchers") };
  });

  it.effect.each(["recording", "repointing"] as const)(
    "never leaves a repointed launcher unrecorded when cocode update dies while %s",
    (step) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const { root, newExe, launcher, launchersFile } = yield* launcherFixture();

        yield* repointLauncher({
          launchedAs: launcher,
          baseDir: root,
          targetEntryPath: newExe,
        }).pipe(
          Effect.provideService(FileSystem.FileSystem, {
            ...fs,
            writeFileString: (path, data, options) =>
              step === "recording" && path === launchersFile
                ? Effect.die("cocode update was killed")
                : fs.writeFileString(path, data, options),
            rename: (from, to) =>
              step === "repointing" && to === launcher
                ? Effect.die("cocode update was killed")
                : fs.rename(from, to),
          }),
          Effect.exit,
        );

        const repointed = (yield* fs.readFileString(launcher)) === posixLauncherScript(newExe);
        const recorded = (yield* fs
          .readFileString(launchersFile)
          .pipe(Effect.orElseSucceed(() => "")))
          .split("\n")
          .includes(launcher);
        assert.isFalse(repointed && !recorded);
      }).pipe(Effect.provideService(HostProcess.Platform, "linux")),
  );

  it.effect("leaves a plain copy or a foreign symlink alone", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "cocode-update-" });
      const newExe = path.join(root, "runtime/versions/2.0.0/cocode");
      const copy = path.join(root, "copy/cocode");
      const foreign = path.join(root, "foreign/cocode");
      const elsewhere = path.join(root, "elsewhere/cocode");
      const otherHome = path.join(root, "other/runtime/versions/1.0.0/cocode");
      const otherLauncher = path.join(root, "other/bin/cocode");
      for (const file of [newExe, copy, elsewhere, otherHome]) {
        yield* fs.makeDirectory(path.dirname(file), { recursive: true });
        yield* fs.writeFileString(file, "");
      }
      yield* fs.makeDirectory(path.dirname(foreign), { recursive: true });
      yield* fs.symlink(elsewhere, foreign);
      yield* fs.makeDirectory(path.dirname(otherLauncher), { recursive: true });
      yield* fs.symlink(otherHome, otherLauncher);

      for (const launchedAs of [copy, foreign, otherLauncher, undefined]) {
        const repointed = yield* repointLauncher({
          launchedAs,
          baseDir: root,
          targetEntryPath: newExe,
        });
        assert.equal(repointed._tag, "None", launchedAs ?? "undefined");
      }
      assert.equal(yield* fs.readLink(foreign), elsewhere);
      assert.equal(yield* fs.readLink(otherLauncher), otherHome);
    }).pipe(Effect.provideService(HostProcess.Platform, "linux")),
  );

  it.effect("finds the launcher a bare command name resolved to on PATH", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "cocode-update-" });
      const launcher = path.join(root, "bin/cocode");
      yield* fs.makeDirectory(path.dirname(launcher), { recursive: true });
      yield* fs.writeFileString(launcher, "", { mode: 0o755 });

      const bare = yield* resolveLauncherPath.pipe(
        Effect.provideService(HostProcess.InvokedAs, "cocode"),
        Effect.provideService(HostProcess.Environment, {
          PATH: `${path.join(root, "missing")}:${path.join(root, "bin")}`,
        }),
        Effect.provideService(HostProcess.WorkingDirectory, root),
      );
      const relative = yield* resolveLauncherPath.pipe(
        Effect.provideService(HostProcess.InvokedAs, "./bin/cocode"),
        Effect.provideService(HostProcess.Environment, { PATH: "" }),
        Effect.provideService(HostProcess.WorkingDirectory, root),
      );
      const absent = yield* resolveLauncherPath.pipe(
        Effect.provideService(HostProcess.InvokedAs, "cocode"),
        Effect.provideService(HostProcess.Environment, { PATH: path.join(root, "missing") }),
        Effect.provideService(HostProcess.WorkingDirectory, root),
      );

      assert.equal(bare, launcher);
      assert.equal(relative, launcher);
      assert.equal(absent, undefined);
    }),
  );
});

const withoutTerminals = Effect.acquireRelease(
  Effect.sync(() =>
    [process.stdin, process.stdout].map((stream) => {
      const descriptor = Object.getOwnPropertyDescriptor(stream, "isTTY");
      Object.defineProperty(stream, "isTTY", { configurable: true, value: false });
      return { stream, descriptor };
    }),
  ),
  (saved) =>
    Effect.sync(() => {
      for (const { stream, descriptor } of saved) {
        if (descriptor === undefined) Reflect.deleteProperty(stream, "isTTY");
        else Object.defineProperty(stream, "isTTY", descriptor);
      }
    }),
);

it.layer(NodeServices.layer)("cocode update with a background service", (it) => {
  it.effect("names the version a service with a pending restart still runs", () =>
    Effect.gen(function* () {
      yield* withoutTerminals;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "cocode update " });
      const version = packageJson.version;
      const runtime = pinnedRuntimePaths(path, baseDir, version, "linux");
      yield* fs.makeDirectory(runtime.versionDir, { recursive: true });
      yield* fs.writeFileString(runtime.entryPath, "");
      yield* fs.writeFileString(runtime.sentinelPath, `${version}\n`);
      const unitPath = path.join(baseDir, "cocode.service");
      const logPath = path.join(baseDir, "boot-service.log");
      const base = yield* BootService.BootService.pipe(
        Effect.provide(emptyBootServiceLayer({ baseDir, logsDir: baseDir })),
      );
      const service = Layer.succeed(
        BootService.BootService,
        BootService.BootService.of({
          ...base,
          status: Effect.succeed<BootService.BootServiceStatus>({
            supported: true,
            installed: true,
            current: false,
            installedVersion: version,
            installedBaseDir: baseDir,
            problems: ["restart-pending"],
            unitPath,
            logPath,
          }),
          install: () =>
            Effect.succeed({ program: [runtime.entryPath], baseDir, unitPath, logPath }),
        }),
      );
      yield* Effect.acquireRelease(
        Effect.sync(() => vi.spyOn(BootService, "layer").mockReturnValue(service)),
        (spy) => Effect.sync(() => spy.mockRestore()),
      );
      const runner = ProcessRunner.ProcessRunner.of({
        run: (input) =>
          input.args?.includes("__service-preflight") === true
            ? unrelatedLsof.run(input).pipe(
                Effect.map((result) => ({
                  ...result,
                  stdout: JSON.stringify({
                    status: "ready",
                    version,
                    launcherProtocol: SERVICE_LAUNCHER_PROTOCOL,
                  }),
                })),
              )
            : unrelatedLsof.run(input),
      });

      const output = yield* runUpdate({
        baseDir,
        logsDir: baseDir,
        databasePath: path.join(baseDir, "statev2.sqlite"),
        serverRuntimeStatePath: path.join(baseDir, "server-runtime.json"),
        channel: undefined,
        requestedVersion: version,
        allowDowngrade: false,
        assumeYes: false,
      }).pipe(
        Effect.andThen(TestConsole.logLines),
        Effect.map((lines) => lines.join("\n")),
        Effect.provide(
          Layer.mergeAll(
            service,
            Layer.succeed(ProcessRunner.ProcessRunner, runner),
            Layer.succeed(
              HttpClient.HttpClient,
              HttpClient.make(() => Effect.die("unexpected release lookup")),
            ),
            ManagedPolicy.layerTest(),
            Layer.fresh(TestConsole.layer),
          ),
        ),
      );

      assert.include(
        output,
        `Background service still running the version before ${version}. Run \`cocode service restart\` when you are ready to switch it to ${version}.`,
      );
      assert.include(output, `  Run '${runtime.entryPath}'`);
    }).pipe(
      Effect.provideService(HostProcess.Platform, "linux"),
      Effect.provideService(HostProcess.Environment, { PATH: "" }),
    ),
  );
});

it.layer(NodeServices.layer)("cocode update preflight", (it) => {
  it.effect.each([
    {
      version: "99.0.0",
      protocol: SERVICE_LAUNCHER_PROTOCOL,
      response: {
        status: "ready",
        version: "99.0.0",
        launcherProtocol: SERVICE_LAUNCHER_PROTOCOL,
      },
      fails: false,
    },
    {
      version: "0.0.1",
      protocol: 3,
      response: {
        status: "blocked",
        version: "0.0.1",
        reason: "This database has newer migrations than the target supports.",
      },
      fails: true,
    },
    { version: "0.0.1", protocol: 3, response: null, fails: true },
  ])(
    "[control:int-cli-update-preflight] checks $version before replacing its launcher",
    ({ version, protocol, response, fails }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "cocode-preflight-" });
        const databasePath = path.join(baseDir, "statev2.sqlite");
        const current = pinnedRuntimePaths(path, baseDir, packageJson.version, "linux");
        const target = pinnedRuntimePaths(path, baseDir, version, "linux");
        for (const runtime of [current, target]) {
          yield* fs.makeDirectory(runtime.versionDir, { recursive: true });
          yield* fs.writeFileString(runtime.entryPath, "");
        }
        yield* fs.writeFileString(target.sentinelPath, `${version}\n`);
        const launcher = path.join(baseDir, "cocode");
        yield* fs.symlink(current.entryPath, launcher);
        const calls: Array<ReadonlyArray<string>> = [];
        const runner = ProcessRunner.ProcessRunner.of({
          run: (input) =>
            unrelatedLsof.run(input).pipe(
              Effect.map((result) => {
                if (input.args?.includes("__service-preflight")) {
                  calls.push(input.args);
                  return {
                    ...result,
                    stdout: response === null ? "" : JSON.stringify(response),
                    code: ChildProcessSpawner.ExitCode(response === null ? 1 : 0),
                  };
                }
                return { ...result, stdout: `cocode v${version}\n` };
              }),
            ),
        });
        const base = yield* BootService.BootService.pipe(
          Effect.provide(emptyBootServiceLayer({ baseDir, logsDir: baseDir })),
        );
        const service = Layer.succeed(
          BootService.BootService,
          BootService.BootService.of({
            ...base,
            status: Effect.succeed<BootService.BootServiceStatus>({
              supported: true,
              installed: false,
              current: false,
              unitPath: path.join(baseDir, "cocode.service"),
              logPath: path.join(baseDir, "cocode.log"),
            }),
          }),
        );

        const result = yield* runUpdate({
          baseDir,
          logsDir: baseDir,
          databasePath,
          serverRuntimeStatePath: path.join(baseDir, "server-runtime.json"),
          channel: undefined,
          requestedVersion: version,
          allowDowngrade: true,
          assumeYes: true,
        }).pipe(
          Effect.exit,
          Effect.provide(
            Layer.mergeAll(
              service,
              Layer.succeed(ProcessRunner.ProcessRunner, runner),
              Layer.succeed(
                HttpClient.HttpClient,
                HttpClient.make(() => Effect.die("unexpected release lookup")),
              ),
              ManagedPolicy.layerTest(),
              Layer.fresh(TestConsole.layer),
            ),
          ),
          Effect.provideService(HostProcess.Platform, "linux"),
          Effect.provideService(HostProcess.IsExecutable, true),
          Effect.provideService(HostProcess.InvokedAs, launcher),
        );

        assert.deepEqual(calls, [
          [
            "__service-preflight",
            "--database-path",
            databasePath,
            "--launcher-protocol",
            String(protocol),
          ],
        ]);
        assert.equal(Exit.isFailure(result), fails);
        if (fails) {
          assert.equal(yield* fs.readLink(launcher), current.entryPath);
        } else {
          assert.equal(yield* fs.readFileString(launcher), posixLauncherScript(target.entryPath));
        }
      }),
  );
});
