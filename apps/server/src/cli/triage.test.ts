// oxlint-disable effecttsgo/node-builtin-import -- Exercise the CLI with isolated executable fixtures.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeStream from "node:stream";
import * as NodeURL from "node:url";
import { assert, it } from "@effect/vitest";
import { TRIAGE_PROMPT_FILE_NAME } from "@cocode/contracts/server";
import * as HostProcess from "@cocode/shared/HostProcess";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as TestClock from "effect/testing/TestClock";
import * as Effect from "effect/Effect";
import { expect } from "vite-plus/test";
import { hostShellWord } from "./invocation.ts";
import { matchAgentAnswer, pickAgent, runInteractiveSession } from "./triage.ts";

it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
  "[control:sync-fix-49940] cancels the owned triage agent and waits for its exit",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const root = yield* Effect.acquireRelease(
          Effect.promise(async () =>
            NodeFSP.realpath(
              await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "cocode-triage-cancel-")),
            ),
          ),
          (dir) => Effect.promise(() => NodeFSP.rm(dir, { recursive: true, force: true })),
        );
        const events = yield* Queue.unbounded<string>();
        const server = yield* Effect.acquireRelease(
          Effect.promise(
            () =>
              new Promise<{ readonly server: NodeNet.Server; readonly port: number }>(
                (resolve, reject) => {
                  const s = NodeNet.createServer((socket) => {
                    let buffer = "";
                    socket.on("data", (chunk) => {
                      buffer += chunk.toString();
                      const lines = buffer.split("\n");
                      buffer = lines.pop() ?? "";
                      for (const line of lines) {
                        if (line.length > 0) Queue.offerUnsafe(events, line);
                      }
                    });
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
          ({ server: s }) =>
            Effect.promise(() => new Promise<void>((done) => s.close(() => done()))),
        );

        const agentPath = NodePath.join(root, "agent.mjs");
        yield* Effect.promise(async () => {
          await NodeFSP.writeFile(
            agentPath,
            [
              `#!${process.execPath}`,
              'import * as net from "node:net";',
              `const socket = net.connect(${server.port}, "127.0.0.1", () => {`,
              "  socket.write(`ready:${process.pid}\\n`);",
              "});",
              'process.on("SIGTERM", () => {',
              '  socket.write("SIGTERM\\n");',
              "});",
              "setInterval(() => {}, 60_000);",
            ].join("\n"),
            { mode: 0o755 },
          );
          const taskkillPath = NodePath.join(root, "win\\System32\\taskkill.exe");
          await NodeFSP.writeFile(
            taskkillPath,
            [
              `#!${process.execPath}`,
              'const net = require("node:net");',
              "const args = process.argv.slice(2);",
              `const socket = net.connect(${server.port}, "127.0.0.1", () => {`,
              "  socket.end(`taskkill:${JSON.stringify(args)}\\n`, () => {",
              '    const pidIndex = args.indexOf("/PID");',
              '    if (pidIndex >= 0) process.kill(Number(args[pidIndex + 1]), "SIGKILL");',
              "    process.exit(0);",
              "  });",
              "});",
            ].join("\n"),
            { mode: 0o755 },
          );
        });

        const platforms: NodeJS.Platform[] = ["linux", "win32"];
        for (const platform of platforms) {
          const session = yield* runInteractiveSession({
            command: agentPath,
            args: [],
            cwd: root,
            shell: false,
          }).pipe(
            Effect.provideService(HostProcess.Platform, platform),
            Effect.provideService(HostProcess.Environment, {
              SystemRoot: NodePath.join(root, "win"),
            }),
            Effect.forkChild({ startImmediately: true }),
          );
          const readyLine = yield* Queue.take(events);
          assert.isTrue(readyLine.startsWith("ready:"));
          const childPid = readyLine.slice("ready:".length);
          const stop = yield* Effect.forkChild(Fiber.interrupt(session), {
            startImmediately: true,
          });
          if (platform === "linux") {
            assert.equal(yield* Queue.take(events), "SIGTERM");
            yield* TestClock.adjust("3 seconds");
          } else {
            const taskkillLine = yield* Queue.take(events);
            assert.equal(
              taskkillLine,
              `taskkill:${JSON.stringify(["/PID", childPid, "/T", "/F"])}`,
            );
          }
          yield* Fiber.join(stop);
        }
      }),
    ),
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

it.live(
  "requires an explicit choice when Codex and Antigravity are installed without a terminal",
  () =>
    Effect.promise(async () => {
      await using setup = await fixture(["agy", "codex"]);
      const result = await setup.run(["--model", "test model"]);
      const output = result.stdout + result.stderr;
      expect(result.code).toBe(1);
      const rerun = (agent: string) =>
        [
          "triage",
          "--base-dir",
          NodePath.join(setup.root, "home with spaces"),
          "--agent",
          agent,
          "--model",
          "test model",
        ]
          .map((word, index) =>
            index === 0 ? word : hostShellWord(HostProcess.Platform.defaultValue(), word),
          )
          .join(" ");
      expect(output).toContain(rerun("antigravity"));
      expect(output).toContain(rerun("codex"));
      expect(output).not.toContain("--agent claude");
      expect(output).toContain(TRIAGE_PROMPT_FILE_NAME);
      expect(output).not.toContain("Starting");
      expect(output).not.toContain("ERROR (");
      await expect(NodeFSP.stat(setup.record)).rejects.toMatchObject({ code: "ENOENT" });
    }),
);
