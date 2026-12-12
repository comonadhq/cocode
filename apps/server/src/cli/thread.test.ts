// @effect-diagnostics nodeBuiltinImport:off -- Junction fixtures work without symlink privileges on Windows.
import * as NodeFSP from "node:fs/promises";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { AuthSessionId, ProjectId, RunId, ThreadId } from "@cocode/contracts";
import * as HostProcess from "@cocode/shared/HostProcess";
import * as NetService from "@cocode/shared/Net";
import * as ConfigProvider from "effect/ConfigProvider";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import * as TestClock from "effect/testing/TestClock";
import * as TestConsole from "effect/testing/TestConsole";
import { Command } from "effect/cli";
import { vi } from "vite-plus/test";

import * as McpBridge from "../mcp/AcpMcpStdioBridge.ts";
import {
  makePersistedServerRuntimeState,
  persistServerRuntimeState,
} from "../serverRuntimeState.ts";
import {
  launchModelSelection,
  readLatestMessages,
  resolveProject,
  threadCommand,
  type ThreadTools,
  titleFromMessage,
  waitForRun,
} from "./thread.ts";

vi.mock("../auth/EnvironmentAuth.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../auth/EnvironmentAuth.ts")>();
  return {
    ...actual,
    layerRuntime: Layer.mock(actual.EnvironmentAuth)({
      revokeSession: () => Effect.succeed(true),
    }),
  };
});

vi.mock("../auth/McpClients.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../auth/McpClients.ts")>();
  return {
    ...actual,
    layer: Layer.mock(actual.McpClients)({
      issueCliSession: () =>
        Effect.map(DateTime.now, (expiresAt) => ({
          sessionId: AuthSessionId.make("test-session"),
          token: "synthetic-token",
          issuedAt: expiresAt,
          expiresAt,
        })),
    }),
  };
});

const threadId = ThreadId.make("thread-1");
const runId = RunId.make("run-1");

const cliLayer = Layer.mergeAll(
  NodeServices.layer,
  NodeCrypto.layer,
  NetService.layer,
  ConfigProvider.layer(ConfigProvider.fromEnv({ env: { COCODE_PORT: "3773" } })),
);

const cliBaseDir = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "cocode-thread-" });
  yield* persistServerRuntimeState({
    path: path.join(baseDir, "userdata", "server-runtime.json"),
    state: yield* makePersistedServerRuntimeState({
      config: { host: "127.0.0.1", devUrl: undefined },
      port: 3_773,
    }),
  });
  return baseDir;
});

const decodeJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const runThread = Command.runWith(threadCommand, { version: "0.0.0" });

it.effect(
  "[control:sync-cli-configure] configure reads without writing and reports the saved selection after a change",
  () =>
    Effect.gen(function* () {
      const baseDir = yield* cliBaseDir;
      const args = ["configure", threadId, "--base-dir", baseDir];
      const calls: Array<unknown> = [];
      const current = { instanceId: "codex", model: "gpt-5.4" };
      const saved = {
        instanceId: "codex",
        model: "gpt-6.3-astra",
        options: [{ id: "reasoningEffort", value: "high" }],
      };
      let changed = false;
      using _session = vi.spyOn(McpBridge, "mcpToolSession").mockReturnValue(
        Effect.succeed({
          call: (tool, input) => {
            if (tool !== "cocode_thread_configure") return Effect.die(`unexpected ${tool} call`);
            calls.push(input);
            if (input.modelSelection !== undefined) {
              changed = true;
              return Effect.succeed({ structuredContent: { sequence: 3 } });
            }
            return Effect.succeed({
              structuredContent: {
                threadId,
                modelSelection: changed ? saved : current,
                runtimeMode: "auto",
                interactionMode: "default",
              },
            });
          },
        }),
      );
      yield* runThread([...args, "--json"]);
      const output = (yield* TestConsole.logLines).at(-1);
      assert.deepStrictEqual(decodeJson(output), current);
      yield* runThread([
        ...args,
        "--provider",
        "codex",
        "--model",
        "gpt-6.3-astra",
        "--option",
        "reasoningEffort=high",
      ]);
      assert.deepStrictEqual(calls, [
        { threadId },
        { threadId, modelSelection: saved },
        { threadId },
      ]);
      assert.strictEqual(
        (yield* TestConsole.logLines).at(-1),
        "codex/gpt-6.3-astra  reasoningEffort=high",
      );
    }).pipe(Effect.scoped, Effect.provide(cliLayer)),
);

it.effect(
  "[control:sync-cli-input] list shows pending input across pages and still leaves out subagents",
  () =>
    Effect.gen(function* () {
      const baseDir = yield* cliBaseDir;
      const projectId = ProjectId.make("project-1");
      const item = (id: string) => ({
        threadId: id,
        projectId,
        title: id,
        createdBy: "user",
        creationSource: "web",
        status: "idle",
        latestRunId: null,
        providerInstanceId: "codex",
        model: "test",
        runtimeMode: "full-access",
        interactionMode: "default",
        linkedPullRequest: null,
        settled: false,
        settledAt: null,
        snoozed: false,
        snoozedUntil: null,
        parentThreadId: null,
        relationshipToParent: null,
        itemCount: 0,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      });
      const root = item("root");
      const delegated = {
        ...item("delegated"),
        status: "running",
        latestRunId: runId,
        waitingForInput: true,
        delegatedFrom: { environmentId: "env-1", threadId: "remote", title: "Remote" },
      };
      const older = { ...item("older"), status: "running", latestRunId: runId };
      const background = { ...item("background"), status: "waiting", waitingForInput: false };
      const subagent = {
        ...item("child"),
        parentThreadId: "root",
        relationshipToParent: "subagent",
      };
      using _session = vi.spyOn(McpBridge, "mcpToolSession").mockReturnValue(
        Effect.succeed({
          call: (tool, args) => {
            if (tool === "cocode_project_list")
              return Effect.succeed({
                structuredContent: {
                  projects: [{ id: projectId, title: "Project", workspaceRoot: baseDir }],
                  nextCursor: null,
                },
              });
            if (tool === "cocode_thread_list") {
              const all = args.includeSubagents
                ? [root, subagent, delegated, older, background]
                : [root];
              const cursor = Number(args.cursor);
              return Effect.succeed({
                structuredContent: {
                  projectId,
                  currentThreadId: null,
                  threads: all.slice(cursor, cursor + 2),
                  nextCursor: cursor + 2 < all.length ? cursor + 2 : null,
                  total: all.length,
                },
              });
            }
            if (tool === "cocode_thread_read" && args.threadId === older.threadId) {
              return Effect.succeed({
                structuredContent: { thread: { pendingRequestCount: 1 } },
              });
            }
            return Effect.die(`unexpected ${tool} call`);
          },
        }),
      );
      const args = ["list", "--project", projectId, "--base-dir", baseDir];
      yield* runThread(args);
      assert.deepStrictEqual(yield* TestConsole.logLines, [
        "root  idle         root",
        "delegated  needs input  delegated",
        "older  needs input  older",
        "background  waiting      background",
      ]);
      yield* runThread([...args, "--json"]);
      assert.deepStrictEqual(decodeJson((yield* TestConsole.logLines).at(-1)), [
        root,
        delegated,
        { ...older, waitingForInput: true },
        background,
      ]);
    }).pipe(Effect.scoped, Effect.provide(cliLayer)),
);

const question = {
  id: "color",
  header: "Color",
  question: "Which color?",
  options: [{ label: "Blue", description: "Use blue ink.", value: "blue-1" }],
  allowCustomAnswer: false,
};

const answerArgs = (baseDir: string, requestId: string, value: string) => [
  "answer",
  threadId,
  value,
  "--request",
  requestId,
  "--question",
  "color",
  "--base-dir",
  baseDir,
];

it.effect(
  "questions keeps identical prompts under their own request IDs and handles an empty list",
  () =>
    Effect.gen(function* () {
      const baseDir = yield* cliBaseDir;
      const requestIds = ["request-1", "request-2"];
      using _session = vi.spyOn(McpBridge, "mcpToolSession").mockReturnValue(
        Effect.succeed({
          call: (tool, args) => {
            if (tool !== "cocode_pending_request" || args.threadId !== threadId) {
              return Effect.die(`unexpected ${tool} call`);
            }
            if (args.action === "list")
              return Effect.succeed({ structuredContent: { requestIds } });
            if (args.action !== "read") return Effect.die("unexpected write");
            return Effect.succeed({
              structuredContent: { requestId: args.requestId, questions: [question] },
            });
          },
        }),
      );
      const args = ["questions", threadId, "--base-dir", baseDir, "--json"];
      yield* runThread(args);
      assert.deepStrictEqual(decodeJson((yield* TestConsole.logLines).at(-1)), [
        { requestId: "request-1", questions: [question] },
        { requestId: "request-2", questions: [question] },
      ]);
      requestIds.length = 0;
      yield* runThread(args);
      assert.deepStrictEqual(decodeJson((yield* TestConsole.logLines).at(-1)), []);
    }).pipe(Effect.scoped, Effect.provide(cliLayer)),
);

it.effect(
  "[control:sync-cli-answer] send queues a message and only answer responds to the named question",
  () =>
    Effect.gen(function* () {
      const baseDir = yield* cliBaseDir;
      const requestId = "request-2";
      const calls: Array<{ tool: string; args: unknown }> = [];
      using _session = vi.spyOn(McpBridge, "mcpToolSession").mockReturnValue(
        Effect.succeed({
          call: (tool, args) => {
            calls.push({ tool, args });
            if (tool === "cocode_thread_send") {
              return Effect.succeed({
                structuredContent: {
                  threadId,
                  messageId: "msg",
                  runId,
                  status: "queued",
                  delivery: "queued",
                },
              });
            }
            if (tool !== "cocode_pending_request") return Effect.die(`unexpected ${tool} call`);
            return Effect.succeed({
              structuredContent:
                args.action === "read" ? { requestId, questions: [question] } : { sequence: 7 },
            });
          },
        }),
      );
      yield* runThread(["send", threadId, "blue-1", "--base-dir", baseDir]);
      assert.strictEqual((yield* TestConsole.logLines).at(-1), "Queued.");
      yield* runThread([...answerArgs(baseDir, requestId, "blue-1"), "--json"]);
      assert.deepStrictEqual(calls, [
        { tool: "cocode_thread_send", args: { threadId, message: "blue-1", mode: "queue" } },
        { tool: "cocode_pending_request", args: { action: "read", threadId, requestId } },
        {
          tool: "cocode_pending_request",
          args: { action: "respond", threadId, requestId, answers: { color: "blue-1" } },
        },
      ]);
      assert.deepStrictEqual(decodeJson((yield* TestConsole.logLines).at(-1)), {
        threadId,
        requestId,
        questionId: "color",
        delivery: "answered",
      });
    }).pipe(Effect.scoped, Effect.provide(cliLayer)),
);

it.effect(
  "answer refuses other requests, other questions and ambiguous choices before writing",
  () =>
    Effect.gen(function* () {
      const baseDir = yield* cliBaseDir;
      const requestId = "request-1";
      const size = { ...question, id: "size" };
      for (const [request, answer, expected] of [
        [{ requestId: "other", questions: [question] }, "blue-1", "ThreadToolFailedError"],
        [{ requestId, questions: [size] }, "blue-1", "ThreadUsageError"],
        [{ requestId, questions: [question, size] }, "blue-1", "ThreadUsageError"],
        [{ requestId, questions: [question] }, "Blue", "ThreadUsageError"],
        [
          { requestId, questions: [{ ...question, multiSelect: true }] },
          "blue-1",
          "ThreadUsageError",
        ],
      ] as const) {
        using _session = vi.spyOn(McpBridge, "mcpToolSession").mockReturnValue(
          Effect.succeed({
            call: (tool, args) =>
              tool === "cocode_pending_request" && args.action === "read"
                ? Effect.succeed({ structuredContent: request })
                : Effect.die(`unexpected ${tool} ${args.action}`),
          }),
        );
        const error = yield* Effect.flip(runThread(answerArgs(baseDir, requestId, answer)));
        assert.strictEqual(error._tag, expected);
      }
    }).pipe(Effect.scoped, Effect.provide(cliLayer)),
);

it.effect("answer never retries an approval ID or an answer cancelled during submission", () =>
  Effect.gen(function* () {
    const baseDir = yield* cliBaseDir;
    for (const [requestId, refused, reason, actions] of [
      ["approval", "read", "The pending user-input request was not found.", ["read"]],
      [
        "request-1",
        "respond",
        "The user-input request is no longer pending (cancelled).",
        ["read", "respond"],
      ],
    ] as const) {
      const attempts: Array<unknown> = [];
      using _session = vi.spyOn(McpBridge, "mcpToolSession").mockReturnValue(
        Effect.succeed({
          call: (tool, args) => {
            if (tool !== "cocode_pending_request" || args.requestId !== requestId) {
              return Effect.die(`unexpected ${tool} call`);
            }
            attempts.push(args.action);
            return Effect.succeed(
              args.action === refused
                ? { isError: true, content: [{ type: "text", text: reason }] }
                : { structuredContent: { requestId, questions: [question] } },
            );
          },
        }),
      );
      const error = yield* Effect.flip(runThread(answerArgs(baseDir, requestId, "blue-1")));
      assert.strictEqual(error.message, reason);
      assert.deepStrictEqual(attempts, [...actions]);
    }
  }).pipe(Effect.scoped, Effect.provide(cliLayer)),
);

it.effect(
  "start resolves project ids and registered aliases through absolute, relative, and home-relative paths",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs
        .makeTempDirectoryScoped({ prefix: "cocode-thread-project-path-" })
        .pipe(Effect.flatMap((directory) => fs.realPath(directory)));
      const home = path.join(root, "home");
      const cwd = path.join(root, "current");
      const workspaceRoot = path.join(home, "My Project");
      const aliasRoot = path.join(home, "My Project Alias");
      const nestedRoot = path.join(workspaceRoot, "nested");
      const linkedModels = path.join(workspaceRoot, "src", "models");
      const outsideDir = path.join(root, "outside");
      const baseDir = path.join(root, "state");
      yield* fs.makeDirectory(nestedRoot, { recursive: true });
      yield* fs.makeDirectory(linkedModels, { recursive: true });
      yield* fs.makeDirectory(outsideDir);
      yield* fs.makeDirectory(cwd);
      yield* Effect.promise(() => NodeFSP.symlink(workspaceRoot, aliasRoot, "junction"));
      yield* Effect.promise(() =>
        NodeFSP.symlink(linkedModels, path.join(cwd, "models"), "junction"),
      );
      yield* Effect.promise(() =>
        NodeFSP.symlink(outsideDir, path.join(cwd, "outside"), "junction"),
      );
      const projects = [
        { id: ProjectId.make("current-project"), title: "Current", workspaceRoot: cwd },
        { id: ProjectId.make("home-project"), title: "Home", workspaceRoot: home },
        { id: ProjectId.make("intended-project"), title: "Intended", workspaceRoot },
        { id: ProjectId.make("alias-project"), title: "Alias", workspaceRoot: aliasRoot },
        { id: ProjectId.make("nested-project"), title: "Nested", workspaceRoot: nestedRoot },
        {
          id: ProjectId.make("absent-project"),
          title: "Absent",
          workspaceRoot: path.join(aliasRoot, "absent"),
        },
        {
          id: ProjectId.make("physical-absent-project"),
          title: "Physical absent",
          workspaceRoot: path.join(workspaceRoot, "absent"),
        },
        {
          id: ProjectId.make("outside-absent-project"),
          title: "Outside absent",
          workspaceRoot: path.join(cwd, "outside", "absent"),
        },
        { id: ProjectId.make("~/literal-id"), title: "Exact id", workspaceRoot: cwd },
      ];
      yield* persistServerRuntimeState({
        path: path.join(baseDir, "userdata", "server-runtime.json"),
        state: yield* makePersistedServerRuntimeState({
          config: { host: "127.0.0.1", devUrl: undefined },
          port: 3_773,
        }),
      });
      using _session = vi.spyOn(McpBridge, "mcpToolSession").mockReturnValue(
        Effect.succeed({
          call: (tool, args) => {
            switch (tool) {
              case "cocode_project_list":
                return Effect.succeed({ structuredContent: { projects, nextCursor: null } });
              case "cocode_thread_launch":
                return Effect.succeed({
                  structuredContent: { threadId, projectId: args.projectId, runId: null },
                });
              default:
                return Effect.die(`unexpected ${tool} call`);
            }
          },
        }),
      );

      for (const [identifier, expectedProjectId] of [
        ["intended-project", "intended-project"],
        ["~/literal-id", "~/literal-id"],
        [workspaceRoot, "intended-project"],
        [path.relative(cwd, workspaceRoot), "intended-project"],
        [aliasRoot, "alias-project"],
        [path.join(aliasRoot, "nested"), "nested-project"],
        [path.join(aliasRoot, "nested", "not-created", "plan.ts"), "nested-project"],
        [path.join(aliasRoot, "not-created", "plan.ts"), "alias-project"],
        [path.join(aliasRoot, "absent", "plan.ts"), "absent-project"],
        [path.join(aliasRoot, "absent"), "absent-project"],
        [path.join(workspaceRoot, "absent", "plan.ts"), "physical-absent-project"],
        [path.join(cwd, "outside", "absent", "new.ts"), "outside-absent-project"],
        [path.join(cwd, "models", "new.ts"), "intended-project"],
        [".", "current-project"],
        ["~/My Project", "intended-project"],
        ["~", "home-project"],
        ["~/My Project/nested", "nested-project"],
        ["~/My Project/missing", "intended-project"],
      ] as const) {
        yield* Command.runWith(threadCommand, { version: "0.0.0" })([
          "start",
          identifier,
          "Inspect this project",
          "--json",
          "--base-dir",
          baseDir,
        ]).pipe(
          Effect.provideService(HostProcess.HomeDirectory, home),
          Effect.provideService(HostProcess.WorkingDirectory, cwd),
        );
        assert.strictEqual(
          (yield* TestConsole.logLines).at(-1),
          JSON.stringify({ threadId, projectId: expectedProjectId, runId: null }),
          identifier,
        );
      }

      const outsideError = yield* Command.runWith(threadCommand, { version: "0.0.0" })([
        "start",
        path.join(cwd, "outside", "new.ts"),
        "Inspect this project",
        "--json",
        "--base-dir",
        baseDir,
      ]).pipe(
        Effect.provideService(HostProcess.HomeDirectory, home),
        Effect.provideService(HostProcess.WorkingDirectory, cwd),
        Effect.flip,
      );
      assert.strictEqual(outsideError._tag, "ThreadProjectNotFoundError");
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(
          NodeServices.layer,
          NodeCrypto.layer,
          NetService.layer,
          ConfigProvider.layer(ConfigProvider.fromEnv({ env: { COCODE_PORT: "3773" } })),
        ),
      ),
    ),
);

/** Answers each tool call with the next scripted response for that tool. */
const scriptedTools = (script: Record<string, Array<unknown>>) => {
  const calls: Array<{ readonly tool: string; readonly args: unknown }> = [];
  const call = ((tool: string, args: unknown) => {
    calls.push({ tool, args });
    const next = script[tool]?.shift();
    return next === undefined ? Effect.die(`unscripted ${tool} call`) : Effect.succeed(next);
  }) as ThreadTools["call"];
  return { tools: { call } satisfies ThreadTools, calls };
};

it.effect("--wait follows the sent run to its continuation's terminal status", () =>
  Effect.gen(function* () {
    const continuation = RunId.make("run-2");
    const { tools, calls } = scriptedTools({
      cocode_thread_wait: [
        { threadId, runId, status: "running", timedOut: true },
        { threadId, runId: continuation, status: "failed", timedOut: false },
      ],
      cocode_thread_read: [{ thread: { pendingRequestCount: 0 } }],
    });

    const outcome = yield* waitForRun(tools, threadId, runId);

    assert.deepStrictEqual(outcome, { type: "ended", runId: continuation, status: "failed" });
    assert.deepStrictEqual(
      calls.filter((entry) => entry.tool === "cocode_thread_wait").map((entry) => entry.args),
      [
        { threadId, runId, timeoutMs: 15_000 },
        { threadId, runId, timeoutMs: 15_000 },
      ],
    );
  }),
);

const laterRunReads = (
  laterRun: RunId,
  items: ReadonlyArray<{ readonly runId: RunId; readonly type: string }>,
) => [
  {
    recentRuns: [
      { runId, ordinal: 1 },
      { runId: laterRun, ordinal: 2 },
    ],
  },
  { thread: {}, items, nextPosition: null, hasMore: false },
];

it.effect("--wait lasts until background work the agent waits on wakes it and that run ends", () =>
  Effect.gen(function* () {
    const wakeRun = RunId.make("run-2");
    const { tools, calls } = scriptedTools({
      cocode_thread_wait: [
        { threadId, runId, status: "completed", timedOut: false },
        {
          threadId,
          runId,
          status: "completed",
          timedOut: false,
          resultRun: { runId: wakeRun, status: "completed" },
          // The wake run submits the result the first run owes, which the server stores there.
          output: { head: "abc" },
        },
      ],
      cocode_thread_read: laterRunReads(wakeRun, []),
    });

    const outcome = yield* waitForRun(tools, threadId, runId, true);

    assert.deepStrictEqual(
      calls.filter((entry) => entry.tool === "cocode_thread_wait").map((entry) => entry.args),
      [
        { threadId, runId, timeoutMs: 15_000 },
        { threadId, runId, timeoutMs: 15_000, untilDelegatedWorkSettled: true },
      ],
    );
    assert.deepStrictEqual(outcome, {
      type: "ended",
      runId: wakeRun,
      status: "completed",
      output: { head: "abc" },
    });
  }),
);

it.effect(
  "--wait waits out the moment between background work ending and its wake run starting",
  () =>
    Effect.gen(function* () {
      const wakeRun = RunId.make("run-2");
      const ownOnly = { recentRuns: [{ runId, ordinal: 1, status: "completed" }] };
      const withWake = (status: string) => [
        {
          recentRuns: [
            { runId, ordinal: 1, status: "completed" },
            { runId: wakeRun, ordinal: 2, status },
          ],
        },
        { thread: {}, items: [], nextPosition: null, hasMore: false },
      ];
      const { tools } = scriptedTools({
        cocode_thread_wait: [
          { threadId, runId, status: "completed", timedOut: false },
          { threadId, runId, status: "completed", timedOut: true },
          {
            threadId,
            runId,
            status: "completed",
            timedOut: false,
            resultRun: { runId, status: "completed" },
          },
          {
            threadId,
            runId,
            status: "completed",
            timedOut: false,
            resultRun: { runId: wakeRun, status: "completed" },
          },
        ],
        cocode_thread_read: [
          ownOnly,
          { thread: { pendingRequestCount: 0 } },
          ownOnly,
          ...withWake("running"),
          ...withWake("completed"),
        ],
      });

      const fiber = yield* Effect.forkChild(waitForRun(tools, threadId, runId, true));
      yield* TestClock.adjust("500 millis");

      assert.deepStrictEqual(yield* Fiber.join(fiber), {
        type: "ended",
        runId: wakeRun,
        status: "completed",
      });
    }),
);

it.effect("--wait stops when the thread waits for an answer instead of polling forever", () =>
  Effect.gen(function* () {
    const { tools } = scriptedTools({
      cocode_thread_wait: [
        { threadId, runId, status: "queued", timedOut: true },
        { threadId, runId, status: "queued", timedOut: true },
      ],
      cocode_thread_read: [{ thread: { pendingRequestCount: 1 } }],
    });

    assert.deepStrictEqual(yield* waitForRun(tools, threadId, runId), { type: "needs_input" });
  }),
);

it.effect("start sends each --option as a typed model option", () =>
  Effect.gen(function* () {
    const selection = yield* launchModelSelection({
      provider: Option.some("codex"),
      model: Option.some("gpt-6.1-sol"),
      option: ["reasoningEffort=high", " fastMode = false ", "note=a=b"],
    });

    assert.deepStrictEqual(selection, {
      instanceId: "codex",
      model: "gpt-6.1-sol",
      options: [
        { id: "reasoningEffort", value: "high" },
        { id: "fastMode", value: false },
        { id: "note", value: "a=b" },
      ],
    });
  }),
);

/** Serves cocode_thread_read pages the way the server does: positions count every item, and a cursorless read is the newest page. */
const timelineTools = (types: ReadonlyArray<string>) => {
  const items = types.map((type, position) => ({ position, itemId: `item-${position}`, type }));
  const served: Array<number> = [];
  const call = ((_tool: string, input: unknown) => {
    const args = input as { readonly afterPosition?: number; readonly limit: number };
    const isMessage = (item: (typeof items)[number]) =>
      ["user_message", "assistant_message", "proposed_plan"].includes(item.type);
    if (args.afterPosition === undefined) {
      const page = items.filter(isMessage).slice(-args.limit);
      served.push(page.length);
      return Effect.succeed({
        thread: { itemCount: items.length },
        items: page,
        nextPosition: null,
        hasMore: false,
      });
    }
    // Scanning one match past the page keeps reads of huge fixtures linear.
    const matching: typeof items = [];
    for (let position = args.afterPosition + 1; position < items.length; position++) {
      const item = items[position]!;
      if (isMessage(item)) {
        matching.push(item);
        if (matching.length > args.limit) break;
      }
    }
    const page = matching.slice(0, args.limit);
    served.push(page.length);
    return Effect.succeed({
      thread: { itemCount: items.length },
      items: page,
      nextPosition: page.at(-1)?.position ?? null,
      hasMore: matching.length > page.length,
    });
  }) as ThreadTools["call"];
  const latest = (count: number) =>
    items
      .filter((item) => item.type === "user_message" || item.type === "assistant_message")
      .slice(-count)
      .map((item) => item.itemId);
  return { tools: { call } satisfies ThreadTools, served, latest };
};

const tail = (tools: number) => [...Array<string>(tools).fill("tool_call"), "assistant_message"];

it.effect("show reads the end of a long thread, not its whole history", () =>
  Effect.gen(function* () {
    const { tools, served, latest } = timelineTools([
      ...Array.from({ length: 1000 }, (_, index) =>
        index % 2 === 0 ? "user_message" : "assistant_message",
      ),
      ...Array.from({ length: 10 }, () => tail(30)).flat(),
      "proposed_plan",
    ]);

    const { messages } = yield* readLatestMessages(tools, threadId, 10);

    assert.deepStrictEqual(
      messages.map((item) => item.itemId),
      latest(10),
    );
    assert.isBelow(
      served.reduce((sum, count) => sum + count, 0),
      100,
    );
  }),
);

it.effect("show widens back to the first item when the thread has fewer messages", () =>
  Effect.gen(function* () {
    const { tools, latest } = timelineTools([
      "user_message",
      ...Array.from({ length: 4 }, () => tail(150)).flat(),
    ]);

    const { messages } = yield* readLatestMessages(tools, threadId, 10);

    assert.deepStrictEqual(
      messages.map((item) => item.itemId),
      latest(10),
    );
    assert.lengthOf(messages, 5);
  }),
);

it("titles from a long first line without cutting a combining mark off its letter", () => {
  const title = titleFromMessage(`${"a".repeat(78)}कि and the rest of a long first line`);
  assert.strictEqual(title, `${"a".repeat(78)}…`);
  const decomposed = titleFromMessage(`${"a".repeat(78)}e\u0301 and the rest of a long first line`);
  assert.strictEqual(decomposed, `${"a".repeat(78)}…`);
});

const git = Effect.fn("test.git")(function* (cwd: string, args: ReadonlyArray<string>) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const exitCode = yield* spawner.exitCode(ChildProcess.make("git", args, { cwd }));
  assert.strictEqual(Number(exitCode), 0, `git ${args.join(" ")}`);
});

const commitAll = (cwd: string) =>
  Effect.andThen(
    git(cwd, ["add", "."]),
    git(cwd, [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.test",
      "commit",
      "--quiet",
      "-m",
      "initial",
    ]),
  );

it.live("resolves a path inside a git worktree of the project's repository to that project", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "cocode-thread-worktree-" });
    const repo = path.join(root, "sample");
    const worktree = path.join(root, "worktrees", "sample", "cocode-8ff64c24");
    const feature = path.join(root, "wt", "feature");
    const featureWorktree = path.join(root, "worktrees", "feature", "cocode-1a2b3c4d");
    yield* fileSystem.makeDirectory(path.join(repo, "pkg"), { recursive: true });
    yield* fileSystem.writeFileString(path.join(repo, "pkg", "index.ts"), "export {};\n");
    yield* git(repo, ["init", "--quiet", "-b", "main"]);
    yield* commitAll(repo);
    yield* git(repo, ["worktree", "add", "--quiet", "-b", "cocode/8ff64c24", worktree]);
    yield* git(repo, ["worktree", "add", "--quiet", "-b", "feature", feature]);
    yield* git(feature, ["worktree", "add", "--quiet", "-b", "cocode/1a2b3c4d", featureWorktree]);

    const project = (id: string, workspaceRoot: string) => ({
      id: ProjectId.make(id),
      title: path.basename(workspaceRoot),
      workspaceRoot,
    });
    const sample = project("project-sample", repo);
    const featureProject = project("project-feature", feature);
    const resolveFrom = (
      projects: ReadonlyArray<ReturnType<typeof project>>,
      workingDirectory: string,
      identifier = ".",
    ) =>
      resolveProject(
        scriptedTools({ cocode_project_list: [{ projects, nextCursor: null }] }).tools,
        identifier,
      ).pipe(Effect.provideService(HostProcess.WorkingDirectory, workingDirectory));

    assert.deepStrictEqual(yield* resolveFrom([sample], worktree), sample);
    assert.deepStrictEqual(yield* resolveFrom([sample], path.join(worktree, "pkg")), sample);
    assert.deepStrictEqual(yield* resolveFrom([sample], worktree, "pkg/index.ts"), sample);
    const worktreeAlias = path.join(root, "worktree-alias");
    yield* Effect.promise(() => NodeFSP.symlink(worktree, worktreeAlias, "junction"));
    assert.deepStrictEqual(
      yield* resolveFrom([sample], worktreeAlias, "pkg/not-created/yet.ts"),
      sample,
    );
    assert.deepStrictEqual(yield* resolveFrom([featureProject], featureWorktree), featureProject);
    const ambiguous = yield* Effect.flip(resolveFrom([sample, featureProject], featureWorktree));
    assert.strictEqual(ambiguous._tag, "ThreadUsageError");
    assert.include(ambiguous.message, "sample (project-sample)");
    assert.include(ambiguous.message, "feature (project-feature)");

    const aliasRoot = path.join(root, "sample-alias");
    yield* Effect.promise(() => NodeFSP.symlink(repo, aliasRoot, "junction"));
    const alias = project("project-alias", aliasRoot);
    const nested = project("project-nested", path.join(repo, "pkg"));
    assert.deepStrictEqual(
      yield* resolveFrom([sample, alias, nested], path.join(worktree, "pkg")),
      nested,
    );
    const aliased = yield* Effect.flip(resolveFrom([sample, alias], worktree));
    assert.strictEqual(aliased._tag, "ThreadUsageError");
    assert.include(aliased.message, "sample (project-sample)");
    assert.include(aliased.message, "sample-alias (project-alias)");

    // A moved checkout stays listed as prunable, even once its old path exists again.
    yield* fileSystem.rename(feature, path.join(root, "moved-feature"));
    yield* fileSystem.makeDirectory(feature);
    assert.deepStrictEqual(yield* resolveFrom([sample, featureProject], featureWorktree), sample);

    // An inherited relative GIT_DIR resolves against Git's cwd, where no repository is.
    vi.stubEnv("GIT_DIR", ".git");
    yield* Effect.addFinalizer(() => Effect.sync(() => vi.unstubAllEnvs()));
    assert.deepStrictEqual(yield* resolveFrom([sample], path.join(worktree, "pkg")), sample);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
