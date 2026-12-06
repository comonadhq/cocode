// @effect-diagnostics nodeBuiltinImport:off
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect } from "vite-plus/test";
import { afterAll, assert, describe, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import { ChildProcessSpawner } from "effect/process";
import * as TestClock from "effect/testing/TestClock";

import {
  changedInputCategories,
  compactStepOutput,
  gitLines,
  splitTests,
  runSteps,
  type InputCategoryDigests,
  type Step,
} from "./check-changed.ts";
import { decide, readWorkspace } from "../.github/scripts/ci-changes.cjs";

describe("check:changed", () => {
  it.effect(
    "keeps weighted steps within the budget, in order, and serial steps one at a time",
    () =>
      Effect.gen(function* () {
        const startedAt: Record<string, number> = {};
        let active = 0;
        let maxActive = 0;
        let serialActive = 0;
        let maxSerial = 0;
        const step = (
          name: string,
          options: { weight?: number; serial?: boolean } = {},
        ): Step<never> => {
          const slots = Math.min(options.weight ?? 1, 3);
          return {
            name,
            ...options,
            run: Effect.gen(function* () {
              startedAt[name] = (yield* Clock.currentTimeMillis) / 1000;
              active += slots;
              maxActive = Math.max(maxActive, active);
              if (options.serial) maxSerial = Math.max(maxSerial, ++serialActive);
              yield* Effect.sleep("1 second");
              active -= slots;
              if (options.serial) serialActive--;
              return { ok: true, output: "" };
            }),
          };
        };
        const fiber = yield* runSteps(
          [
            step("light 1"),
            // Above the budget, so it holds every slot rather than never starting.
            step("heavy", { weight: 5 }),
            step("pair", { weight: 2 }),
            step("light 2"),
            step("test 1", { serial: true }),
            step("test 2", { serial: true }),
          ],
          { concurrency: 3, timeoutSeconds: 60 },
        ).pipe(Effect.forkChild);
        yield* TestClock.adjust("10 seconds");
        const results = yield* Fiber.join(fiber);

        assert.deepStrictEqual(
          results.map((result) => result.outcome),
          ["pass", "pass", "pass", "pass", "pass", "pass"],
        );
        assert.strictEqual(maxActive, 3);
        // Lighter steps queued behind the heavy one never start ahead of it.
        assert.deepStrictEqual(startedAt, {
          "light 1": 0,
          heavy: 1,
          pair: 2,
          "light 2": 2,
          "test 1": 3,
          "test 2": 4,
        });
        assert.strictEqual(maxSerial, 1);
      }),
  );

  it("runs the .github/scripts node:test files with node --test, not vitest", () => {
    assert.deepStrictEqual(
      splitTests([
        "apps/server/src/ws.test.ts",
        ".github/scripts/ci-changes.test.cjs",
        ".github\\scripts\\thread-transfer-report.test.cjs",
        "scripts/check-changed.test.ts",
      ]),
      {
        vitestTests: ["apps/server/src/ws.test.ts", "scripts/check-changed.test.ts"],
        nodeTests: [
          ".github/scripts/ci-changes.test.cjs",
          ".github\\scripts\\thread-transfer-report.test.cjs",
        ],
      },
    );
  });

  it.effect("fails instead of returning an empty file list when git exits nonzero", () => {
    const spawner = (exitCode: number) =>
      ChildProcessSpawner.make(() =>
        Effect.succeed(
          ChildProcessSpawner.makeHandle({
            pid: ChildProcessSpawner.ProcessId(1),
            exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(exitCode)),
            isRunning: Effect.succeed(false),
            kill: () => Effect.void,
            unref: Effect.succeed(Effect.void),
            stdin: Sink.drain,
            stdout: Stream.encodeText(Stream.make(exitCode === 0 ? "a.ts\nb.ts\n" : "")),
            stderr: Stream.encodeText(
              Stream.make(exitCode === 0 ? "" : "fatal: index file corrupt"),
            ),
            all: Stream.empty,
            getInputFd: () => Sink.drain,
            getOutputFd: () => Stream.empty,
          }),
        ),
      );
    return Effect.gen(function* () {
      const listed = yield* gitLines("/repo", ["ls-files"]).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner(0)),
      );
      assert.deepStrictEqual(listed, ["a.ts", "b.ts"]);
      const error = yield* gitLines("/repo", ["ls-files"]).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner(128)),
        Effect.flip,
      );
      assert.strictEqual(
        error,
        "check:changed: git ls-files exited with 128: fatal: index file corrupt",
      );
    });
  });

  it("[control:ci-desktop-launch-paths] opens the built desktop app only for startup, settlement, and sidebar changes", () => {
    const packages = readWorkspace();
    const launches = (file: string) => decide([file], packages, false).outputs.desktop_launch;
    for (const file of [
      "apps/server/src/orchestration-v2/ThreadSettlementService.ts",
      "apps/server/src/persistence/Migrations/054_ProjectionThreadsAutoSettleDisabledAt.ts",
      "apps/web/src/components/sidebar/SidebarThreadRow.tsx",
      "apps/desktop/src/backend/DesktopBackendManager.ts",
      "apps/desktop/src/electron/ElectronProtocol.ts",
      "packages/contracts/src/settings.ts",
      "scripts/fixtures/desktop-launch/statev2.sqlite",
    ]) {
      assert.isTrue(launches(file), file);
    }
    for (const file of [
      "apps/server/src/orchestration-v2/ThreadSettlementService.test.ts",
      "apps/web/src/components/chat/ChatView.tsx",
      "apps/desktop/src/updates/DesktopRemoteUpdates.ts",
      "packages/contracts/src/orchestration.ts",
    ]) {
      assert.isFalse(launches(file), file);
    }
    assert.isTrue(
      decide(["scripts/smoke-desktop-app.ts"], packages, false).outputs.build,
      "a script-only change builds the app it opens",
    );
  });

  it.each([
    { desktopLaunch: "true", status: 1 },
    { desktopLaunch: "false", status: 0 },
  ])(
    "[control:ci-launch-gate] the Check job exits $status when Build skips and desktop_launch is $desktopLaunch",
    ({ desktopLaunch, status }) => {
      const ci = NodeFS.readFileSync(
        NodePath.join(import.meta.dirname, "../.github/workflows/ci.yml"),
        "utf8",
      );
      const gate = /jq -e '([^']+)'/.exec(ci)?.[1];
      if (gate === undefined) throw new Error("the Check job runs no jq gate");
      const results = {
        changes: {
          result: "success",
          outputs: { build: "false", typecheck: "false", desktop_launch: desktopLaunch },
        },
        build: { result: "skipped" },
      };
      const run = NodeChildProcess.spawnSync("jq", ["-e", gate], {
        input: JSON.stringify(results),
        encoding: "utf8",
      });
      assert.strictEqual(run.status, status, run.stderr);
    },
  );
});

// Hooks export GIT_DIR and GIT_INDEX_FILE, and user config or the default
// ~/.config/git/ignore can ignore or sign fixture files.
// Git for Windows rejects the null device as a config path, so use an empty file.
const emptyConfigDir = NodeFS.mkdtempSync(
  NodePath.join(NodeOS.tmpdir(), "cocode-check-changed-config-"),
);
const emptyConfig = NodePath.join(emptyConfigDir, "empty.gitconfig");
NodeFS.writeFileSync(emptyConfig, "");
afterAll(() => NodeFS.rmSync(emptyConfigDir, { recursive: true, force: true }));
const fixtureConfig = {
  "core.excludesFile": emptyConfig,
  "user.name": "Fixture",
  "user.email": "fixture@example.invalid",
};
const env = {
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_"))),
  GIT_CONFIG_GLOBAL: emptyConfig,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_COUNT: String(Object.keys(fixtureConfig).length),
  ...Object.fromEntries(
    Object.entries(fixtureConfig).flatMap(([key, value], index) => [
      [`GIT_CONFIG_KEY_${index}`, key],
      [`GIT_CONFIG_VALUE_${index}`, value],
    ]),
  ),
};

const fixtureManifest = {
  type: "module",
  workspaces: { packages: ["packages/*"] },
  scripts: {
    "knip:check:files": "knip --include files",
    "knip:check:exports": "knip --exports",
    doctor: "node scripts/commit-checks.ts doctor",
    "check:install": "node scripts/commit-checks.ts install",
    "check:lockfile": "node scripts/commit-checks.ts lockfile",
  },
};

function launcherFixture() {
  const root = NodeFS.realpathSync(
    NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "cocode checks & (fixture) ")),
  );
  const write = (file: string, content: string) => {
    const path = NodePath.join(root, file);
    NodeFS.mkdirSync(NodePath.dirname(path), { recursive: true });
    NodeFS.writeFileSync(path, content);
  };
  for (const file of [
    "scripts/check-changed.ts",
    "scripts/commit-checks.ts",
    ".github/scripts/ci-changes.cjs",
  ]) {
    write(file, NodeFS.readFileSync(NodePath.join(import.meta.dirname, "..", file), "utf8"));
  }
  write(".gitignore", "node_modules/\nrecords/\n");
  write("package.json", JSON.stringify(fixtureManifest));
  write("bun.lock", "{}\n");
  write("packages/example/package.json", JSON.stringify({ name: "example" }));
  const source = "packages/example/space & (draft) %PATH% ! 研究.ts";
  write(source, "export const value = 1;\n");
  write(
    "node_modules/vite-plus/package.json",
    JSON.stringify({ type: "module", exports: { "./bin": "./cli.js" } }),
  );
  write(
    "node_modules/vite-plus/cli.js",
    `
    import { spawnSync } from 'node:child_process';
    import fs from 'node:fs';
    import path from 'node:path';
    const args = process.argv.slice(2);
    fs.writeFileSync(path.join(process.env.RECORDS, process.pid + '.json'), JSON.stringify({ args, cwd: process.cwd() }));
    const script = args[0] === 'run' ? JSON.parse(fs.readFileSync('package.json', 'utf8')).scripts?.[args[1]] : undefined;
    if (script?.startsWith('node ')) {
      const [, ...words] = script.split(' ');
      process.exit(spawnSync(process.execPath, [...words, ...args.slice(2)], { stdio: 'inherit' }).status ?? 1);
    }
    if (process.env.FORMAT_ADD_FILE && args[0] === 'fmt' && !args.includes('--check')) {
      const dest = path.join(process.cwd(), process.env.FORMAT_ADD_FILE);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, 'export const concurrent = 1;\\n');
    }
    if (process.env.FORMAT_REWRITE && args[0] === 'fmt' && !args.includes('--check')) {
      const target = args.at(-1);
      fs.writeFileSync(path.join(process.cwd(), target), fs.readFileSync(path.join(process.cwd(), target), 'utf8') + '// formatted\\n');
    }
    if (process.env.MUTATE_STEP === args[0] && process.env.MUTATE_FILE) {
      const dest = path.join(process.cwd(), process.env.MUTATE_FILE);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, 'export declare const generated: number;\\n');
    }
    if (args[0] === 'install' && process.env.INSTALL_OUTPUT) console.log(process.env.INSTALL_OUTPUT);
    if (args.includes('--lockfile-only') && process.env.LOCKFILE_REWRITE) fs.appendFileSync('bun.lock', '\\n');
    if (args[1] === 'react-doctor' && process.env.DOCTOR_REPORT) fs.writeFileSync(args[args.indexOf('--json-out') + 1], process.env.DOCTOR_REPORT);
    if (process.env.NOISY_STEP === args[0]) {
      for (let i = 1; i <= 50; i += 1) console.log('✓ ok line ' + i);
      console.log('FAIL packages/example/foo.test.ts');
      console.error('AssertionError: expected 1 to be 2');
    } else {
      console.log('fixture stdout: ' + args[0]);
      console.error('fixture stderr: ' + args[0]);
    }
    process.exit([args[0], args[1]].includes(process.env.FAIL_STEP) ? 23 : 0);
  `,
  );
  for (const name of ["effect", "@effect/platform-node", "@cocode/shared"]) {
    const dest = NodePath.join(root, "node_modules", name);
    NodeFS.mkdirSync(NodePath.dirname(dest), { recursive: true });
    NodeFS.symlinkSync(
      NodeFS.realpathSync(NodePath.join(import.meta.dirname, "node_modules", name)),
      dest,
      "junction",
    );
  }
  const git = (...args: Array<string>) =>
    NodeChildProcess.execFileSync("git", args, { cwd: root, stdio: "pipe", env });
  git("init");
  git("add", ".");
  git(
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "-c",
    "commit.gpgsign=false",
    "-c",
    "core.hooksPath=",
    "commit",
    "-m",
    "fixture",
  );
  const records = NodePath.join(root, "records");
  NodeFS.mkdirSync(records);
  return {
    root,
    source,
    write,
    run(
      failStep = "",
      extraArgs: ReadonlyArray<string> = [],
      extraEnv: Record<string, string> = {},
    ) {
      return NodeChildProcess.spawnSync(
        process.execPath,
        ["scripts/check-changed.ts", ...extraArgs, "HEAD"],
        {
          cwd: root,
          encoding: "utf8",
          env: {
            ...env,
            TEMP: NodeOS.tmpdir(),
            RECORDS: records,
            FAIL_STEP: failStep,
            ...extraEnv,
          },
        },
      );
    },
    calls: (): Array<{ args: Array<string>; cwd: string }> =>
      NodeFS.readdirSync(records).map((file) =>
        JSON.parse(NodeFS.readFileSync(NodePath.join(records, file), "utf8")),
      ),
    [Symbol.dispose]() {
      NodeFS.rmSync(root, { recursive: true, force: true });
    },
  };
}

it("[control:lint-deny-warnings] checks changed source paths through the native launcher", () => {
  using project = launcherFixture();
  project.write(project.source, "export const value = 2;\n");
  project.write(".repos/reference/index.ts", "export const reference = 1;\n");
  project.write(".repos/reference/index.test.ts", "throw new Error('read-only reference');\n");
  const result = project.run();
  expect(result.status, result.stdout + result.stderr).toBe(0);
  const calls = project.calls();
  expect(calls.find(({ args }) => args[0] === "lint")).toEqual({
    args: ["lint", "--deny-warnings", "--no-error-on-unmatched-pattern", project.source],
    cwd: project.root,
  });
  expect(calls.some(({ args }) => args[0] === "fmt" && args.includes(project.source))).toBe(true);
  expect(calls.some(({ args }) => args[0] === "run" && args.includes("typecheck"))).toBe(true);
  expect(calls.some(({ args }) => args[0] === "install")).toBe(false);
  expect(calls.some(({ args }) => args[1] === "doctor")).toBe(false);
  expect(calls.some(({ args }) => args.some((arg) => arg.startsWith(".repos/")))).toBe(false);
  expect(result.stdout).toContain("fixture stdout: lint");
  expect(result.stdout).toContain("fixture stderr: lint");
});

it.each(["install", "lint"])("reports a failing %s step with its output", (step) => {
  using project = launcherFixture();
  project.write(project.source, "export const value = 2;\n");
  project.write(
    "packages/example/package.json",
    JSON.stringify({ name: "example", version: "1.0.1" }),
  );
  const result = project.run(step);
  expect(result.status, result.stdout + result.stderr).toBe(1);
  const install = project
    .calls()
    .find(({ args }) => args[0] === "install" && !args.includes("--lockfile-only"));
  expect(install?.args, result.stdout + result.stderr).toEqual([
    "install",
    "--ignore-scripts",
    "--",
    "--verbose",
  ]);
  expect(install?.cwd).not.toBe(project.root);
  expect(result.stdout + result.stderr).toContain(`fixture stdout: ${step}`);
  expect(result.stdout + result.stderr).toContain(`fixture stderr: ${step}`);
  expect(result.stdout).toContain(`FAIL  ${step}`);
  if (step === "lint") expect(result.stdout).toContain("pass  install");
  expect(
    NodeFS.existsSync(NodePath.join(project.root, "node_modules/.cache/check-changed.json")),
  ).toBe(false);
});

it.each([
  {
    problem: "a patch that matches no installed package",
    installOutput:
      "warn: patches/left-pad@1.3.0.patch no longer applies (left-pad is no longer installed)",
    status: 1,
    report: [
      "warn: patches/left-pad@1.3.0.patch no longer applies (left-pad is no longer installed)",
      "Unused dependency patches:",
    ],
  },
  {
    problem: "an unmet peer in colored output",
    installOutput:
      '\u001b[33mwarn\u001b[0m\u001b[2m: \u001b[0m\u001b[1mincorrect peer dependency "react@17.0.2": "react-dom@18.3.1" requires "react@^18.3.1"\u001b[0m',
    status: 1,
    report: [
      'warn: incorrect peer dependency "react@17.0.2": "react-dom@18.3.1" requires "react@^18.3.1"',
      "Unmet peer dependencies:",
    ],
  },
  {
    problem: "a peer mismatch the workspace allows",
    installOutput:
      'warn: incorrect peer dependency "utf-8-validate@6.0.0": "ws@7.5.10" requires "utf-8-validate@^5.0.2"',
    status: 0,
    report: ["pass  install"],
  },
])(
  "[control:install-check-output] exits $status on $problem from the install",
  ({ installOutput, status, report }) => {
    using project = launcherFixture();
    project.write(
      "packages/example/package.json",
      JSON.stringify({ name: "example", version: "1.0.1" }),
    );
    const result = project.run("", [], { INSTALL_OUTPUT: installOutput });
    expect(result.status, result.stdout + result.stderr).toBe(status);
    for (const line of report) expect(result.stdout).toContain(line);
  },
);

it("[control:lockfile-check] fails when a lockfile-only install rewrites bun.lock", () => {
  using project = launcherFixture();
  project.write(
    "packages/example/package.json",
    JSON.stringify({ name: "example", dependencies: { "left-pad": "^1.3.0" } }),
  );
  const result = project.run("", [], { LOCKFILE_REWRITE: "1" });
  expect(result.status, result.stdout + result.stderr).toBe(1);
  expect(result.stdout).toContain("FAIL  lockfile");
  expect(result.stdout).toContain("bun.lock does not match the manifests.");
  expect(NodeFS.readFileSync(NodePath.join(project.root, "bun.lock"), "utf8")).toBe("{}\n");
});

it.each([
  {
    source: "an app dependency",
    root: { patchedDependencies: { "@pierre/words@0.2.2": "patches/@pierre__words@0.2.2.patch" } },
    app: "apps/web",
    dependencies: { "@pierre/words": "file:deps/pierre-words-0.2.2.tgz" },
    key: "@pierre/words@0.2.2",
  },
  {
    source: "a root override",
    root: {
      overrides: {
        "react-native-screens": "file:./apps/mobile/deps/react-native-screens-5.0.0.tgz",
      },
      patchedDependencies: {
        "react-native-screens@5.0.0": "patches/react-native-screens@5.0.0.patch",
      },
    },
    app: "apps/mobile",
    dependencies: { "react-native-screens": "5.0.0" },
    key: "react-native-screens@5.0.0",
  },
])(
  "[control:fork-tarball-patch] fails the install step on a patch for a fork tarball named in $source",
  ({ root, app, dependencies, key }) => {
    using project = launcherFixture();
    project.write("package.json", JSON.stringify({ ...fixtureManifest, ...root }));
    project.write(`${app}/package.json`, JSON.stringify({ dependencies }));
    const result = project.run();
    expect(result.status, result.stdout + result.stderr).toBe(1);
    expect(result.stdout).toContain("FAIL  install");
    expect(result.stdout).toContain(
      `patchedDependencies patches ${key}, which ships as a fork tarball.`,
    );
  },
);

const propCallbackInRender = {
  filePath: "src/App.tsx",
  line: 3,
  plugin: "react-doctor",
  rule: "no-prop-callback-in-render",
  severity: "error",
  message: "This prop callback runs during render.",
};

it.each([
  {
    problem: "an error",
    failStep: "react-doctor",
    project: { complete: true, diagnostics: [propCallbackInRender] },
    status: 1,
    report: [
      "FAIL  doctor",
      "apps/web/src/App.tsx:3 react-doctor/no-prop-callback-in-render This prop callback runs during render.",
    ],
  },
  {
    problem: "a warning",
    failStep: "",
    project: { complete: true, diagnostics: [{ ...propCallbackInRender, severity: "warning" }] },
    status: 0,
    report: ["pass  doctor"],
  },
  {
    problem: "a file it skipped",
    failStep: "",
    project: {
      complete: false,
      diagnostics: [],
      skippedCheckReasons: {
        "lint:partial":
          "1 file(s) failed to lint and were skipped (src/App.tsx) — first failure: oxlint batch timed out: 60s budget exceeded",
      },
    },
    status: 1,
    report: [
      "FAIL  doctor",
      "apps/web scan is incomplete:\n  lint:partial: 1 file(s) failed to lint and were skipped (src/App.tsx)",
    ],
  },
])(
  "[control:doctor-gate-report] exits $status on $problem from React Doctor",
  ({ failStep, project: scan, status, report }) => {
    using project = launcherFixture();
    project.write("apps/web/src/App.tsx", "export const App = () => null;\n");
    const doctorReport = {
      projects: [{ directory: NodePath.join(project.root, "apps/web"), ...scan }],
      error: null,
    };
    const result = project.run(failStep, [], { DOCTOR_REPORT: JSON.stringify(doctorReport) });
    expect(result.status, result.stdout + result.stderr).toBe(status);
    const doctor = project.calls().find(({ args }) => args[1] === "react-doctor");
    expect(doctor?.args.slice(0, 6)).toEqual([
      "exec",
      "react-doctor",
      "--no-score",
      "--no-supply-chain",
      "--json",
      "--json-out",
    ]);
    for (const line of report) expect(result.stdout).toContain(line);
  },
);

it("misses the cache when only the Bun install state changes", () => {
  using project = launcherFixture();
  project.write(
    "package.json",
    JSON.stringify({
      ...fixtureManifest,
      patchedDependencies: { "left-pad@1.3.0": "patches/left-pad@1.3.0.patch" },
    }),
  );
  const tag = (hash: string) =>
    NodePath.join(project.root, "node_modules/.bun/left-pad@1.3.0/node_modules/left-pad", hash);
  project.write(NodePath.relative(project.root, tag(".bun-tag-1")), "");
  expect(project.run().stdout).toContain("  cache: updated");
  expect(project.run().stdout).toContain("  cache: hit");

  NodeFS.renameSync(tag(".bun-tag-1"), tag(".bun-tag-2"));
  const repatched = project.run();
  expect(repatched.stdout, "a changed patch").toContain("  cache: updated");

  project.write("node_modules/.bun/is-number@7.0.0/node_modules/is-number/package.json", "{}");
  const reinstalled = project.run();
  expect(reinstalled.stdout, "a new store entry").toContain("  cache: updated");
});

it("extracts the first diagnostic line in compactStepOutput and handles non-diagnostic walls", () => {
  const short = "line 1\nline 2\n";
  expect(compactStepOutput(short, 10)).toBe("line 1\nline 2");

  const withAnsiDiag = [
    "stderr | passing test logged Error: expected transient",
    ...Array.from({ length: 12 }, (_, i) => `✓ pass ${i + 1}`),
    "\u001b[31mFAIL\u001b[0m packages/example/foo.test.ts",
    "AssertionError: expected true to be false",
    ...Array.from({ length: 10 }, (_, i) => `detail ${i + 1}`),
  ].join("\n");
  const focused = compactStepOutput(withAnsiDiag, 6);
  expect(focused).toContain("earlier lines omitted");
  expect(focused).toContain("FAIL");
  expect(focused).toContain("AssertionError: expected true to be false");
  expect(focused).toContain("more lines omitted; rerun without --compact for full output");

  const plain = Array.from({ length: 20 }, (_, i) => `output ${i + 1}`).join("\n");
  const split = compactStepOutput(plain, 6);
  expect(split).toContain("output 1");
  expect(split).toContain("output 20");
  expect(split).toContain("14 lines omitted");
});

it("names changed cache categories", () => {
  const base: InputCategoryDigests = {
    tracked: "a",
    untracked: "a",
    generated: "a",
    declarations: "a",
    env: "a",
    install: "a",
  };
  expect(changedInputCategories(base, { ...base, declarations: "b", generated: "b" })).toEqual([
    "generated files",
    "declarations",
  ]);
});

it("--compact omits passing step output, shows failing diagnostics, preserves exit code, and reports cache status", () => {
  using project = launcherFixture();
  project.write(project.source, "export const value = 2;\n");

  const failed = project.run("lint", ["--compact"], { NOISY_STEP: "lint" });
  expect(failed.status, failed.stdout + failed.stderr).toBe(1);
  expect(failed.stdout).not.toContain("fixture stdout: fmt");
  expect(failed.stdout).not.toContain("> vp format");
  expect(failed.stdout).toContain("> vp lint  FAIL");
  expect(failed.stdout).toContain("FAIL packages/example/foo.test.ts");
  expect(failed.stdout).toContain("AssertionError: expected 1 to be 2");
  expect(failed.stdout).toContain("earlier lines omitted");
  expect(failed.stdout).toContain("pass  format");
  expect(failed.stdout).toContain("FAIL  lint");

  const passed = project.run("", ["--compact"]);
  expect(passed.status, passed.stdout + passed.stderr).toBe(0);
  expect(passed.stdout).not.toContain("fixture stdout:");
  expect(passed.stdout).toContain("check:changed summary");
  expect(passed.stdout).toContain("  cache: updated");

  const cached = project.run("", ["--compact"]);
  expect(cached.status, cached.stdout + cached.stderr).toBe(0);
  expect(cached.stdout).toContain("Nothing changed since the last passing run.");
  expect(cached.stdout).toContain("  cache: hit");
});

it("--format formats changed files before running checks and caches the post-format state", () => {
  using project = launcherFixture();
  project.write(project.source, "export const value = 2;\n");

  const formatted = project.run("", ["--format"], { FORMAT_REWRITE: "1" });
  expect(formatted.status, formatted.stdout + formatted.stderr).toBe(0);
  const fmtCalls = project.calls().filter(({ args }) => args[0] === "fmt");
  expect(fmtCalls.map(({ args }) => args)).toContainEqual([
    "fmt",
    "--no-error-on-unmatched-pattern",
    project.source,
  ]);
  expect(fmtCalls.map(({ args }) => args)).toContainEqual([
    "fmt",
    "--check",
    "--no-error-on-unmatched-pattern",
    project.source,
  ]);
  expect(formatted.stdout).toContain("pass  format");
  expect(formatted.stdout).toContain("  cache: updated");
  expect(formatted.stdout).not.toContain("pass not cached");
  expect(NodeFS.readFileSync(NodePath.join(project.root, project.source), "utf8")).toContain(
    "// formatted",
  );

  // Subsequent run hits the cache written for the formatted file.
  const second = project.run("", ["--format"]);
  expect(second.status, second.stdout + second.stderr).toBe(0);
  expect(second.stdout).toContain("  cache: hit");
});

it("--format rebuilds the check plan after formatting so concurrent edits are checked before caching", () => {
  using project = launcherFixture();
  project.write(project.source, "export const value = 2;\n");
  const added = "packages/example/added-during-format.ts";

  const result = project.run("", ["--format", "--compact"], { FORMAT_ADD_FILE: added });
  expect(result.status, result.stdout + result.stderr).toBe(0);
  const lintCall = project.calls().find(({ args }) => args[0] === "lint");
  expect(lintCall?.args).toContain(added);
  const checkFmtCall = project
    .calls()
    .find(({ args }) => args[0] === "fmt" && args.includes("--check"));
  expect(checkFmtCall?.args).toContain(added);
});

it("reports which input category changed when files mutate during a passing run", () => {
  using project = launcherFixture();
  project.write(".gitignore", "node_modules/\nrecords/\ndist/\n");
  project.write(project.source, "export const value = 2;\n");

  const mutated = project.run("", ["--compact"], {
    MUTATE_STEP: "lint",
    MUTATE_FILE: "dist/generated.d.ts",
  });
  expect(mutated.status, mutated.stdout + mutated.stderr).toBe(0);
  expect(mutated.stdout).toContain("pass not cached: declarations changed during the run");
  expect(mutated.stdout).not.toContain("  cache: updated");
  expect(
    NodeFS.existsSync(NodePath.join(project.root, "node_modules/.cache/check-changed.json")),
  ).toBe(false);
});
