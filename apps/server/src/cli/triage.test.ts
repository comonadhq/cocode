// @effect-diagnostics nodeBuiltinImport:off -- Exercise the CLI with isolated executable fixtures.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeStream from "node:stream";
import * as NodeURL from "node:url";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@cocode/shared/HostProcess";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import * as Effect from "effect/Effect";
import { vi, expect } from "vite-plus/test";
import { matchAgentAnswer, pickAgent, runInteractiveSession } from "./triage.ts";

vi.mock("node:child_process", { spy: true });

it.effect("[control:sync-fix-49940] cancels the owned triage agent and waits for its exit", () =>
  Effect.gen(function* () {
    const platforms: NodeJS.Platform[] = ["linux", "win32"];
    for (const platform of platforms) {
      const child = Object.assign(new NodeChildProcess.ChildProcess(), { pid: 123 });
      const signals: string[] = [];
      const tasks: string[][] = [];
      using _kill = vi.spyOn(child, "kill").mockImplementation((signal = "SIGTERM") => {
        signals.push(String(signal));
        if (signal === "SIGKILL") queueMicrotask(() => child.emit("exit", null, signal));
        return true;
      });
      using _spawn = vi.spyOn(NodeChildProcess, "spawn").mockImplementation((command, args) => {
        if (command === "agent") return child;
        const task = new NodeChildProcess.ChildProcess();
        tasks.push([command, ...(Array.isArray(args) ? args : [])]);
        queueMicrotask(() => {
          task.emit("exit", 0, null);
          child.emit("exit", null, "SIGTERM");
        });
        return task;
      });
      const session = yield* runInteractiveSession({
        command: "agent",
        args: [],
        cwd: "/workspace",
        shell: platform === "win32",
      }).pipe(
        Effect.provideService(HostProcess.Platform, platform),
        Effect.provideService(HostProcess.Environment, { SystemRoot: "C:\\Windows" }),
        Effect.forkChild({ startImmediately: true }),
      );
      const stop = yield* Effect.forkChild(Fiber.interrupt(session), { startImmediately: true });
      if (platform === "linux") {
        assert.deepEqual(signals, ["SIGTERM"]);
        yield* TestClock.adjust("3 seconds");
      }
      yield* Fiber.join(stop);
      assert.deepEqual(signals, platform === "linux" ? ["SIGTERM", "SIGKILL"] : []);
      assert.deepEqual(
        tasks,
        platform === "win32"
          ? [["C:\\Windows\\System32\\taskkill.exe", "/PID", "123", "/T", "/F"]]
          : [],
      );
    }
  }),
);

const cliPath = NodeURL.fileURLToPath(new URL("../bin.ts", import.meta.url));

async function fixture(commands: ReadonlyArray<string>) {
  const root = await NodeFSP.realpath(
    await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "cocode-triage-")),
  );
  const bin = NodePath.join(root, "bin");
  const record = NodePath.join(root, "launch.json");
  await NodeFSP.mkdir(bin);
  const script = NodePath.join(root, "agent.cjs");
  await NodeFSP.writeFile(
    script,
    `require("node:fs").writeFileSync(process.env.TRIAGE_TEST_RECORD, JSON.stringify({ command: process.argv[2], args: process.argv.slice(3), cwd: process.cwd() }));`,
  );
  for (const command of commands) {
    const windows = HostProcess.Platform.defaultValue() === "win32";
    const executable = NodePath.join(bin, windows ? `${command}.cmd` : command);
    const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
    await NodeFSP.writeFile(
      executable,
      windows
        ? `@"${process.execPath}" "${script}" ${command} %*\r\n`
        : `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(script)} ${quote(command)} "$@"\n`,
      { mode: 0o755 },
    );
  }
  return {
    root,
    record,
    run: (args: ReadonlyArray<string>) =>
      new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
        const child = NodeChildProcess.spawn(
          process.execPath,
          [cliPath, "triage", "--base-dir", NodePath.join(root, "home with spaces"), ...args],
          {
            env: {
              ...process.env,
              PATH: bin,
              TRIAGE_TEST_RECORD: record,
            },
            stdio: ["ignore", "pipe", "pipe"],
          },
        );
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (data) => (stdout += String(data)));
        child.stderr.on("data", (data) => (stderr += String(data)));
        child.once("error", reject);
        child.once("close", (code) => resolve({ code, stdout, stderr }));
      }),
    async [Symbol.asyncDispose]() {
      await NodeFSP.rm(root, { recursive: true, force: true });
    },
  };
}

it.live.each([
  { commands: ["agy", "codex"], agent: "antigravity", command: "agy", model: "test-model" },
  { commands: ["agy"], agent: undefined, command: "agy", model: undefined },
  { commands: ["agy", "codex"], agent: "codex", command: "codex", model: "test-model" },
  { commands: ["agy", "codex", "claude"], agent: "claude", command: "claude", model: undefined },
])(
  "launches $command with the triage prompt (agent=$agent, model=$model)",
  ({ commands, agent, command, model }) =>
    Effect.promise(async () => {
      await using setup = await fixture(commands);
      const result = await setup.run([
        ...(agent === undefined ? [] : ["--agent", agent]),
        ...(model === undefined ? [] : ["--model", model]),
      ]);
      expect(result.code, result.stdout + result.stderr).toBe(0);
      const launch = JSON.parse(await NodeFSP.readFile(setup.record, "utf8")) as {
        command: string;
        args: string[];
        cwd: string;
      };
      expect(launch.command).toBe(command);
      expect(launch.args.slice(0, -1)).toEqual([
        ...(model === undefined ? [] : ["--model", model]),
        ...(command === "agy" ? ["--prompt-interactive"] : []),
      ]);
      expect(launch.args.at(-1)).toContain(NodePath.join(launch.cwd, "triage-playbook.md"));
      expect(
        await NodeFSP.readFile(NodePath.join(launch.cwd, "triage-playbook.md"), "utf8"),
      ).toContain("context.md");
    }),
);

it.each([
  { answer: "2", picked: "codex" },
  { answer: " 1 ", picked: "claude" },
  { answer: "CLAUDE", picked: "claude" },
  { answer: "1.5", picked: undefined },
  { answer: "1x", picked: undefined },
  { answer: "2codex", picked: undefined },
  { answer: "3", picked: undefined },
])("the agent picker reads $answer as $picked", ({ answer, picked }) => {
  expect(matchAgentAnswer([{ id: "claude" }, { id: "codex" }], answer)?.id).toBe(picked);
});

it.effect.each([
  { label: "Ctrl+C", key: "\x03" },
  { label: "Ctrl+D", key: "\x04" },
  { label: "an invalid choice and Ctrl+C", key: "9\r\x03" },
  { label: "an invalid choice and Ctrl+D", key: "9\r\x04" },
])("returns undefined when the agent picker is cancelled with $label", ({ key }) =>
  Effect.gen(function* () {
    const input = new NodeStream.PassThrough();
    const output = Object.assign(new NodeStream.PassThrough(), { isTTY: true });
    output.once("data", () => input.write(key));

    const picked = yield* pickAgent(
      [
        { id: "claude", label: "Claude Code" },
        { id: "codex", label: "Codex" },
      ],
      input,
      output,
    );

    assert.isUndefined(picked);
  }),
);
