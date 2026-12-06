import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { Argument, Command } from "effect/cli";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { readWorkspace } from "../.github/scripts/ci-changes.cjs";

interface GateResult {
  readonly ok: boolean;
  readonly output: string;
}

const ANSI_ESCAPE = /\u001b\[[0-9;]*m/g;
export const Dependencies = Schema.Record(Schema.String, Schema.String);
const decodeRootPackageJson = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      overrides: Schema.optionalKey(Dependencies),
      patchedDependencies: Schema.optionalKey(Dependencies),
    }),
  ),
);
const decodeAppPackageJson = Schema.decodeEffect(
  Schema.fromJsonString(Schema.Struct({ dependencies: Schema.optionalKey(Dependencies) })),
);
const decodeDoctorReport = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      projects: Schema.Array(
        Schema.Struct({
          directory: Schema.String,
          complete: Schema.Boolean,
          skippedCheckReasons: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
          diagnostics: Schema.Array(
            Schema.Struct({
              filePath: Schema.String,
              line: Schema.Number,
              plugin: Schema.String,
              rule: Schema.String,
              severity: Schema.Literals(["error", "warning"]),
              message: Schema.String,
            }),
          ),
        }),
      ),
      error: Schema.NullOr(Schema.Struct({ message: Schema.String })),
    }),
  ),
);

interface PackageVersion {
  readonly name: string;
  readonly version: string;
}

export const splitPackage = (spec: string): PackageVersion => {
  const at = spec.lastIndexOf("@");
  return at > 0
    ? { name: spec.slice(0, at), version: spec.slice(at + 1) }
    : { name: spec, version: "" };
};

const ALLOWED_PEER_MISMATCHES: ReadonlyArray<
  (peer: PackageVersion, dependent: PackageVersion) => boolean
> = [
  (peer) => peer.name === "typescript" || peer.name === "vite",
  // The react-native-screens fork is a 5.x prerelease, outside the ">= 4.0.0" peer range.
  (peer, dependent) =>
    peer.name === "react-native-screens" && dependent.name === "@react-navigation/native-stack",
  // ws 7 uses only isValidUTF8 from utf-8-validate, and version 6 keeps it.
  (peer, dependent) =>
    peer.name === "utf-8-validate" &&
    peer.version.startsWith("6.") &&
    dependent.name === "ws" &&
    dependent.version.startsWith("7."),
];

const UNUSED_PATCH = /^warn: \S+ no longer applies \(.+\)$/;
const UNMET_PEER = /^warn: incorrect peer dependency "([^"]+)": "([^"]+)" requires "[^"]+"$/;

const installProblems = (output: string) => {
  const lines = output.split(/\r?\n/).map((line) => line.replace(ANSI_ESCAPE, "").trim());
  return {
    unusedPatches: lines.filter((line) => UNUSED_PATCH.test(line)),
    unmetPeers: lines.filter((line) => {
      const match = UNMET_PEER.exec(line);
      if (match === null) return false;
      const [, peer = "", dependent = ""] = match;
      return !ALLOWED_PEER_MISMATCHES.some((allowed) =>
        allowed(splitPackage(peer), splitPackage(dependent)),
      );
    }),
  };
};

const FORK_TARBALL = /^file:(\.\/apps\/[^/]+\/)?deps\//;

const forkTarballPatches = (
  patchedDependencies: Readonly<Record<string, string>>,
  specs: ReadonlyArray<Readonly<Record<string, string>>>,
) => {
  const forks = new Set(
    specs.flatMap((dependencies) =>
      Object.entries(dependencies).flatMap(([name, spec]) =>
        FORK_TARBALL.test(spec) ? [name] : [],
      ),
    ),
  );
  return Object.keys(patchedDependencies).filter((key) => forks.has(splitPackage(key).name));
};

const lastLines = (output: string, count: number) =>
  output.trimEnd().split(/\r?\n/).slice(-count).join("\n");

const repoRoot = Effect.gen(function* () {
  const path = yield* Path.Path;
  return yield* path.fromFileUrl(new URL("..", import.meta.url));
});

const vp = Effect.fn("commitChecks.vp")(function* (args: ReadonlyArray<string>, cwd: string) {
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const vpBin = yield* path.fromFileUrl(new URL(import.meta.resolve("vite-plus/bin")));
  const handle = yield* spawner.spawn(
    ChildProcess.make(process.execPath, [vpBin, ...args], {
      cwd,
      extendEnv: true,
      forceKillAfter: "5 seconds",
    }),
  );
  const [output, exitCode] = yield* Effect.all(
    [Stream.mkString(Stream.decodeText(handle.all)), handle.exitCode],
    { concurrency: 2 },
  );
  return { ok: exitCode === 0, output };
});

const stageInstallInputs = Effect.fnUntraced(function* (
  root: string,
  prefix: string,
  extras: ReadonlyArray<string>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const inRoot = (file: string) => path.join(root, file);
  const temp = yield* fs.makeTempDirectoryScoped({ prefix });
  const copy = Effect.fnUntraced(function* (relative: string) {
    const dest = path.join(temp, relative);
    yield* fs.makeDirectory(path.dirname(dest), { recursive: true });
    yield* fs.copy(inRoot(relative), dest);
  });
  yield* copy("package.json");
  for (const pkg of readWorkspace()) yield* copy(`${pkg.dir}/package.json`);
  const modulesDir = "apps/mobile/modules";
  if (yield* fs.exists(inRoot(modulesDir))) {
    for (const entry of yield* fs.readDirectory(inRoot(modulesDir))) {
      const manifest = `${modulesDir}/${entry}/package.json`;
      if (yield* fs.exists(inRoot(manifest))) yield* copy(manifest);
    }
  }
  for (const extra of ["bunfig.toml", "apps/mobile/deps", "apps/web/deps", "patches", ...extras]) {
    if (yield* fs.exists(inRoot(extra))) yield* copy(extra);
  }
  return temp;
});

// Bun reports an unmet peer only while it links a fresh resolution, and only with --verbose.
const checkInstall = Effect.fn("commitChecks.install")(function* (root: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { overrides = {}, patchedDependencies = {} } = yield* fs
    .readFileString(path.join(root, "package.json"))
    .pipe(Effect.flatMap(decodeRootPackageJson));
  const appDependencies: Array<Readonly<Record<string, string>>> = [];
  for (const app of ["apps/mobile", "apps/web"]) {
    const manifest = path.join(root, app, "package.json");
    if (!(yield* fs.exists(manifest))) continue;
    const { dependencies = {} } = yield* fs
      .readFileString(manifest)
      .pipe(Effect.flatMap(decodeAppPackageJson));
    appDependencies.push(dependencies);
  }
  const section = (found: ReadonlyArray<string>, advice: string) =>
    found.length > 0 ? [...found, advice] : [];
  const forkReport = section(
    forkTarballPatches(patchedDependencies, [overrides, ...appDependencies]).map(
      (key) => `patchedDependencies patches ${key}, which ships as a fork tarball.`,
    ),
    "Change the fork and replace its tarball instead (deps/README.md beside it).",
  );

  const temp = yield* stageInstallInputs(root, "cocode-install-check-", []);
  const result = yield* vp(["install", "--ignore-scripts", "--", "--verbose"], temp);
  if (!result.ok) {
    return { ok: false, output: [lastLines(result.output, 40), ...forkReport].join("\n") };
  }
  const { unusedPatches, unmetPeers } = installProblems(result.output);
  const report = [
    ...forkReport,
    ...section(
      unusedPatches,
      "Unused dependency patches: remove each from patchedDependencies in package.json and " +
        "from patches/, update it to the version the install resolves, " +
        "or pin the dependency that pulls it in to the patched version.",
    ),
    ...section(
      unmetPeers,
      "Unmet peer dependencies: align the versions, " +
        "or allow the pair in ALLOWED_PEER_MISMATCHES in scripts/commit-checks.ts.",
    ),
  ];
  return { ok: report.length === 0, output: report.join("\n") };
}, Effect.scoped);

// A frozen Bun install accepts a manifest edit that bun.lock already resolves.
const checkLockfile = Effect.fn("commitChecks.lockfile")(function* (root: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const temp = yield* stageInstallInputs(root, "cocode-lockfile-check-", ["bun.lock"]);
  const result = yield* vp(["install", "--lockfile-only", "--ignore-scripts"], temp);
  if (!result.ok) return { ok: false, output: lastLines(result.output, 40) };
  const [committed, resolved] = yield* Effect.all([
    fs.readFileString(path.join(root, "bun.lock")),
    fs.readFileString(path.join(temp, "bun.lock")),
  ]);
  return committed === resolved
    ? { ok: true, output: "" }
    : {
        ok: false,
        output: "bun.lock does not match the manifests. Run bun install and commit bun.lock.",
      };
}, Effect.scoped);

// With --json, React Doctor prints no text report, so the gate lists the errors.
const checkDoctor = Effect.fn("commitChecks.doctor")(function* (
  root: string,
  paths: ReadonlyArray<string>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const temp = yield* fs.makeTempDirectoryScoped({ prefix: "cocode-doctor-" });
  const reportPath = path.join(temp, "report.json");
  const result = yield* vp(
    [
      "exec",
      "react-doctor",
      "--no-score",
      "--no-supply-chain",
      "--json",
      "--json-out",
      reportPath,
      ...paths,
    ],
    root,
  );
  return yield* fs.readFileString(reportPath).pipe(
    Effect.flatMap(decodeDoctorReport),
    Effect.map((report) => {
      const errors = report.projects.flatMap(({ directory, diagnostics }) =>
        diagnostics
          .filter((diagnostic) => diagnostic.severity === "error")
          .map(({ filePath, line, plugin, rule, message }) => {
            const file = path.relative(root, path.resolve(directory, filePath));
            return `${file}:${line} ${plugin}/${rule} ${message}`;
          }),
      );
      const incomplete = report.projects.flatMap(
        ({ directory, complete, skippedCheckReasons = {} }) =>
          complete
            ? []
            : [
                `${path.relative(root, directory)} scan is incomplete:`,
                ...Object.entries(skippedCheckReasons).map(
                  ([check, reason]) => `  ${check}: ${reason}`,
                ),
              ],
      );
      const failure = report.error === null ? [] : [`React Doctor failed: ${report.error.message}`];
      const findings = [...failure, ...errors, ...incomplete];
      const ok = result.ok && findings.length === 0;
      return {
        ok,
        output: ok || findings.length > 0 ? findings.join("\n") : lastLines(result.output, 40),
      };
    }),
    Effect.catch((error) =>
      Effect.succeed({ ok: false, output: `${lastLines(result.output, 40)}\n${error.message}` }),
    ),
  );
}, Effect.scoped);

const runGate = Effect.fn("commitChecks.run")(function* <E extends { readonly message: string }, R>(
  gate: (root: string) => Effect.Effect<GateResult, E, R>,
) {
  const result = yield* repoRoot.pipe(
    Effect.flatMap(gate),
    Effect.catch((error) => Effect.succeed({ ok: false, output: error.message })),
  );
  if (result.output.length > 0) {
    yield* result.ok ? Console.log(result.output) : Console.error(result.output);
  }
  // exitCode, not a failed exit: runMain calls process.exit() on failure, which can cut off
  // piped output on macOS.
  if (!result.ok) process.exitCode = 1;
});

const commitChecksCommand = Command.make("commit-checks").pipe(
  Command.withDescription("Checks that the pre-commit hook, check:changed and CI share."),
  Command.withSubcommands([
    Command.make(
      "doctor",
      {
        paths: Argument.String("path").pipe(
          Argument.withDescription("Files to scan. With none, it scans each configured project."),
          Argument.variadic(),
        ),
      },
      ({ paths }) => runGate((root) => checkDoctor(root, paths)),
    ).pipe(
      Command.withDescription("Fail on a React Doctor error or on a scan that skipped a check."),
    ),
    Command.make("install", {}, () => runGate(checkInstall)).pipe(
      Command.withDescription(
        "Fail a fresh install on an unused patch, an unmet peer, or a patch on a fork tarball.",
      ),
    ),
    Command.make("lockfile", {}, () => runGate(checkLockfile)).pipe(
      Command.withDescription("Fail when a lockfile-only install changes bun.lock."),
    ),
  ]),
);

if (import.meta.main) {
  Command.run(commitChecksCommand, { version: "0.0.0" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}
