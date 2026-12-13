import { deriveProviderInstanceConfigMap } from "../provider/ProviderInstanceRegistryHydration.ts";
import { requirePresent } from "@cocode/shared/testing/requirePresent";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  DEFAULT_MAX_TERMINAL_BUFFER_BYTES,
  DEFAULT_TERMINAL_ID,
  TERMINAL_BRACKETED_PASTE_START,
  TERMINAL_BRACKETED_PASTE_END,
  type TerminalWriteInput,
  ProjectId,
  ThreadId,
  TerminalCwdNotFoundError,
  TerminalAttachStreamEvent,
  type TerminalEvent,
  type TerminalOpenInput,
  ProviderDriverKind,
  ProviderInstanceId,
  retainedTerminalHistory,
  terminalSequenceEnd,
  terminalSequenceStateAfter,
  TerminalProviderInstanceNotFoundError,
} from "@cocode/contracts";
import * as HostProcess from "@cocode/shared/HostProcess";
import { SpawnExecutableResolution } from "@cocode/shared/shell";
import * as NodePtyAdapter from "./NodePtyAdapter.ts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PlatformError from "effect/PlatformError";
import * as Path from "effect/Path";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Ref from "effect/Ref";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SynchronizedRef from "effect/SynchronizedRef";
import * as TestClock from "effect/testing/TestClock";
import * as Tracer from "effect/Tracer";
import { expect, vi } from "vite-plus/test";

import * as ServerConfig from "../config.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as TerminalManager from "./Manager.ts";
import * as GitManager from "../git/GitManager.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as VcsDriverRegistry from "../vcs/VcsDriverRegistry.ts";
import * as GitWorkflowService from "../git/GitWorkflowService.ts";
import { makePrepareTerminalLaunch } from "../workspace/restoreMissingWorktree.ts";
import { layerNoTaskFolders } from "../orchestration-v2/ProviderTurnStartService.testkit.ts";
import { withWorkspaceLease } from "../workspace/workspaceLease.ts";
import { terminalOutputStream } from "./OutputProtocol.ts";
import * as PtyAdapter from "@cocode/shared/PtyAdapter";

vi.mock("effect/SynchronizedRef", async (importOriginal) => {
  const original = await importOriginal<typeof SynchronizedRef>();
  return { ...original, make: vi.fn(original.make) };
});

// The server omits DOM types, which include TypeScript's WebAssembly declarations.

const POWERSHELL_ARGS = [
  "-NoLogo",
  "-NoExit",
  "-Command",
  "[Console]::OutputEncoding = $OutputEncoding = [System.Text.UTF8Encoding]::new()",
];
const encodeUnknownJson = Schema.encodeUnknownSync(Schema.fromJsonString(Schema.Unknown));

class FakePtyProcess implements PtyAdapter.PtyProcess {
  readonly writes: Array<string | Buffer> = [];
  readonly resizeCalls: Array<{ cols: number; rows: number }> = [];
  readonly killSignals: Array<string | undefined> = [];
  readonly pid: number;
  writeFailure: unknown | undefined;
  resizeFailure: unknown | undefined;
  outputOnDetach: string | undefined;
  private readonly dataListeners = new Set<(data: string) => void>();
  private readonly exitListeners = new Set<(event: PtyAdapter.PtyExitEvent) => void>();
  killed = false;
  exitOnSubscribe: PtyAdapter.PtyExitEvent | undefined;
  onKill: ((signal?: string) => void) | undefined;

  constructor(pid: number) {
    this.pid = pid;
  }

  write(data: string | Buffer): void {
    if (this.writeFailure !== undefined) {
      throw this.writeFailure;
    }
    this.writes.push(data);
  }

  resize(cols: number, rows: number): void {
    if (this.resizeFailure !== undefined) {
      throw this.resizeFailure;
    }
    this.resizeCalls.push({ cols, rows });
  }

  kill(signal?: string): void {
    this.killed = true;
    this.killSignals.push(signal);
    this.onKill?.(signal);
  }

  onData(callback: (data: string) => void): () => void {
    this.dataListeners.add(callback);
    return () => {
      if (this.outputOnDetach !== undefined) callback(this.outputOnDetach);
      this.dataListeners.delete(callback);
    };
  }

  onExit(callback: (event: PtyAdapter.PtyExitEvent) => void): () => void {
    if (this.exitOnSubscribe) callback(this.exitOnSubscribe);
    this.exitListeners.add(callback);
    return () => {
      this.exitListeners.delete(callback);
    };
  }

  emitData(data: string): void {
    for (const listener of this.dataListeners) {
      listener(data);
    }
  }

  get exitListenerCount(): number {
    return this.exitListeners.size;
  }

  emitExit(event: PtyAdapter.PtyExitEvent): void {
    for (const listener of this.exitListeners) {
      listener(event);
    }
  }
}

class FakePtyAdapter {
  readonly spawnInputs: PtyAdapter.PtySpawnInput[] = [];
  readonly processes: FakePtyProcess[] = [];
  readonly spawnFailures: Error[] = [];
  private readonly mode: "sync" | "async";
  private nextPid = 9000;
  exitOnSubscribe: PtyAdapter.PtyExitEvent | undefined;

  constructor(mode: "sync" | "async" = "sync") {
    this.mode = mode;
  }

  spawn(
    input: PtyAdapter.PtySpawnInput,
  ): Effect.Effect<PtyAdapter.PtyProcess, PtyAdapter.PtySpawnError> {
    this.spawnInputs.push(input);
    const failure = this.spawnFailures.shift();
    if (failure) {
      return Effect.fail(
        new PtyAdapter.PtySpawnError({
          adapter: "fake",
          shell: input.shell,
          cause: failure,
        }),
      );
    }
    const process = new FakePtyProcess(this.nextPid++);
    process.exitOnSubscribe = this.exitOnSubscribe;
    this.processes.push(process);
    if (this.mode === "async") {
      return Effect.tryPromise({
        try: async () => process,
        catch: (cause) =>
          new PtyAdapter.PtySpawnError({
            adapter: "fake",
            shell: input.shell,
            cause,
          }),
      });
    }
    return Effect.succeed(process);
  }
}

// Publishes 9 MiB of output, past a stream's 8 MiB budget, while nothing pulls.
const publishPastOutputBudget = (
  manager: TerminalManager.TerminalManager["Service"],
  process: FakePtyProcess,
) =>
  Effect.gen(function* () {
    const published = yield* Deferred.make<void>();
    const unsubscribe = yield* manager.subscribe((event) =>
      event.type === "output" && event.data === "last\n"
        ? Deferred.succeed(published, undefined).pipe(Effect.asVoid)
        : Effect.void,
    );
    for (let index = 0; index < 9; index++) process.emitData("x".repeat(1024 * 1024));
    process.emitData("last\n");
    yield* Deferred.await(published);
    unsubscribe();
  });

// Holds the next spawn, and with it the thread lock, until `release` succeeds.
class GatedPtyAdapter extends FakePtyAdapter {
  gate: {
    readonly spawning: Deferred.Deferred<void>;
    readonly release: Deferred.Deferred<void>;
  } | null = null;

  override spawn(
    input: PtyAdapter.PtySpawnInput,
  ): Effect.Effect<PtyAdapter.PtyProcess, PtyAdapter.PtySpawnError> {
    const gate = this.gate;
    this.gate = null;
    if (!gate) return super.spawn(input);
    return Deferred.succeed(gate.spawning, undefined).pipe(
      Effect.andThen(Deferred.await(gate.release)),
      Effect.andThen(super.spawn(input)),
    );
  }
}

function openInput(overrides: Partial<TerminalOpenInput> = {}): TerminalOpenInput {
  return {
    threadId: "thread-1",
    terminalId: DEFAULT_TERMINAL_ID,
    cwd: process.cwd(),
    cols: 100,
    rows: 24,
    ...overrides,
  };
}

const historyLogPath = (logsDir: string, threadId = "thread-1") =>
  Effect.service(Path.Path).pipe(
    Effect.map(({ join }) => join(logsDir, `terminal_${Base64Url.encode(threadId)}.log`)),
  );

interface CreateManagerOptions {
  shellResolver?: () => string;
  env?: NodeJS.ProcessEnv;
  subprocessInspector?: (terminalPid: number) => Effect.Effect<{
    readonly hasRunningSubprocess: boolean;
    readonly childCommand: string | null;
    readonly processIds: ReadonlyArray<number>;
  }>;
  processTable?: Effect.Effect<
    ReadonlyArray<{ readonly pid: number; readonly ppid: number; readonly name: string }>,
    never
  > | null;
  foregroundProcessGroup?: (terminalPid: number) => Effect.Effect<number | null>;
  subprocessPollIntervalMs?: number;
  processKillGraceMs?: number;
  registerTerminalProcesses?: Parameters<
    typeof TerminalManager.makeWithOptions
  >[0]["registerTerminalProcesses"];
  maxRetainedInactiveSessions?: number;
  historyByteLimit?: number;
  ptyAdapter?: FakePtyAdapter;
  resolveProviderInstanceEnvironment?: Parameters<
    typeof TerminalManager.makeWithOptions
  >[0]["resolveProviderInstanceEnvironment"];
  managedBinaryCacheDir?: string;
  managedBinaryToolsDir?: string;
}

interface ManagerFixture {
  readonly baseDir: string;
  readonly logsDir: string;
  readonly ptyAdapter: FakePtyAdapter;
  readonly manager: TerminalManager.TerminalManager["Service"];
  readonly getEvents: Effect.Effect<ReadonlyArray<TerminalEvent>>;
}

const createManager = (
  historyLineLimit = 5,
  options: CreateManagerOptions = {},
): Effect.Effect<
  ManagerFixture,
  PlatformError.PlatformError,
  FileSystem.FileSystem | Path.Path | Scope.Scope | ProcessRunner.ProcessRunner
> =>
  Effect.flatMap(Effect.service(FileSystem.FileSystem), (fs) =>
    Effect.gen(function* () {
      const { join } = yield* Path.Path;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "cocode-terminal-" });
      const logsDir = join(baseDir, "userdata", "logs", "terminals");
      const ptyAdapter = options.ptyAdapter ?? new FakePtyAdapter();

      const manager = yield* TerminalManager.makeWithOptions({
        logsDir,
        historyLineLimit,
        ptyAdapter,
        ...(options.historyByteLimit !== undefined
          ? { historyByteLimit: options.historyByteLimit }
          : {}),
        ...(options.shellResolver !== undefined ? { shellResolver: options.shellResolver } : {}),
        ...(options.env !== undefined ? { env: options.env } : {}),
        ...(options.subprocessInspector !== undefined
          ? { subprocessInspector: options.subprocessInspector }
          : {}),
        ...(options.processTable === null
          ? {}
          : { processTable: options.processTable ?? Effect.succeed([]) }),
        // Fixture pids are not real processes; default to a shell idle at its prompt.
        foregroundProcessGroup: options.foregroundProcessGroup ?? ((pid) => Effect.succeed(pid)),
        ...(options.subprocessPollIntervalMs !== undefined
          ? { subprocessPollIntervalMs: options.subprocessPollIntervalMs }
          : {}),
        processKillGraceMs: options.processKillGraceMs ?? 1,
        ...(options.registerTerminalProcesses !== undefined
          ? { registerTerminalProcesses: options.registerTerminalProcesses }
          : {}),
        ...(options.maxRetainedInactiveSessions !== undefined
          ? { maxRetainedInactiveSessions: options.maxRetainedInactiveSessions }
          : {}),
        ...(options.resolveProviderInstanceEnvironment !== undefined
          ? { resolveProviderInstanceEnvironment: options.resolveProviderInstanceEnvironment }
          : {}),
        ...(options.managedBinaryCacheDir === undefined
          ? {}
          : {
              managedBinaryCacheDir: options.managedBinaryCacheDir,
              managedBinaryToolsDir: options.managedBinaryToolsDir,
            }),
      }).pipe(Effect.provideService(SpawnExecutableResolution, (command) => command));
      const eventsRef = yield* Ref.make<ReadonlyArray<TerminalEvent>>([]);
      const unsubscribe = yield* manager.subscribe((event) =>
        Ref.update(eventsRef, (events) => [...events, event]),
      );
      yield* Effect.addFinalizer(() => Effect.sync(unsubscribe));

      return {
        baseDir,
        logsDir,
        join,
        ptyAdapter,
        manager,
        getEvents: Ref.get(eventsRef),
      };
    }),
  );

const layerWithHostPlatform = (platform: NodeJS.Platform) =>
  Layer.succeed(HostProcess.Platform, platform);

function retainedHistory(text: string, maxLines: number, maxBytes = Infinity): string {
  const terminated = text.endsWith("\n");
  const lines = text.split("\n");
  if (terminated) lines.pop();
  const retained = lines.slice(Math.max(0, lines.length - maxLines)).join("\n");
  const capped = terminated ? `${retained}\n` : retained;
  const points = Array.from(capped);
  let start = points.length;
  let bytes = 0;
  while (start > 0) {
    const next = Buffer.byteLength(points[start - 1]!);
    if (bytes + next > maxBytes) break;
    bytes += next;
    start -= 1;
  }
  const kept = points.slice(start).join("");
  if (maxLines <= 0 || maxBytes <= 0) return kept;
  // A cut inside a control sequence drops the rest of that sequence too.
  const state = terminalSequenceStateAfter(0, text, 0, text.length - kept.length);
  return kept.slice(terminalSequenceEnd(state, kept));
}

it("preserves line and byte limits across arbitrary chunks, Unicode, ANSI sequences, and clear", () => {
  let randomSeed = 0x20260904;
  const fragments = [
    "",
    "a",
    "\n",
    "\n\n",
    "\r",
    "\r\n",
    "café",
    "名",
    "🚀",
    "\u001b[31m",
    "\u001b[0m",
    "\u001b]8;;url\u0007",
    "\u001b]0;",
    "\u001bP",
    "\u0007",
    "\u001b\\",
    "\ud83d",
    "\ude80",
  ];
  const nextFragment = () => {
    randomSeed = (Math.imul(randomSeed, 1_664_525) + 1_013_904_223) >>> 0;
    return fragments[randomSeed % fragments.length]!;
  };

  for (const maxBytes of [0, 3, 8, 64, Infinity]) {
    for (const maxLines of [0, 1, 3, 5, 5_000]) {
      let full = "before\ninitial\n";
      let expected = retainedHistory(full, maxLines, maxBytes);
      const history = new TerminalManager.BoundedTerminalHistory(
        maxLines,
        "before\ninitial\n",
        maxBytes,
      );
      expect(history.value()).toBe(expected);

      for (let step = 0; step < 300; step += 1) {
        if (step % 73 === 0) {
          history.clear();
          full = "";
          expect(history.value()).toBe("");
        }
        const chunk = nextFragment() + nextFragment();
        history.append(chunk);
        full += chunk;
        expected = retainedHistory(full, maxLines, maxBytes);
        expect(history.value()).toBe(expected);
      }
    }
  }
});

it("[control:sync-fix-50648-controls] omits executed controls from a split terminal query", () => {
  const queries: string[] = [];
  const first = TerminalManager.sanitizeTerminalHistoryChunk("", "a\x1b[6", queries);
  expect(queries).toEqual([]);
  expect(
    TerminalManager.sanitizeTerminalHistoryChunk(first.pendingControlSequence, "\nnb", queries),
  ).toEqual({
    visibleText: "\nb",
    pendingControlSequence: "",
  });
  expect(queries).toEqual(["\x1b[6n"]);
});

it("stops holding a control sequence that outgrows its limit", () => {
  const limit = DEFAULT_MAX_TERMINAL_BUFFER_BYTES;
  // No final byte for a CSI and no terminator for a string.
  const filler = "0123456789 123\r\n".repeat(64);
  const fed = filler.repeat(Math.ceil(limit / filler.length) + 2);
  // The terminal runs the line breaks inside a CSI while it waits for the final byte.
  const lineBreaks = fed.replaceAll(/[^\r\n]/g, "");
  for (const { name, open, end, history } of [
    { name: "OSC, BEL", open: ["\u001b]0;"], end: ["\u0007"], history: "\u001b\\" },
    {
      name: "OSC, split ST",
      open: ["\u001b]0;"],
      end: ["\u001b", "\\\u001b[31m"],
      history: "\u001b\\\u001b[31m",
    },
    // The last UTF-8 byte of U+20805 is 0x85, NEL, which ends the DCS and replays as ESC E.
    {
      name: "DCS, split code point",
      open: ["\u001bPstuck"],
      end: ["\ud842", "\udc05"],
      history: "\u001b\\\u001bE",
    },
    // The dropped CSI's ESC ended the title, so history ends it too. Its final byte would have
    // made it a query that the replay answers.
    {
      name: "CSI after a title its ESC cuts short",
      open: ["\u001b]0;title", "\u001b["],
      end: ["\n6n"],
      history: `\u001b]0;title\u001b\\${lineBreaks}\n`,
    },
    {
      name: "CSI, ESC",
      open: ["\u001b["],
      end: ["\n\u001b[31m"],
      history: `\u001b\\${lineBreaks}\n\u001b[31m`,
    },
  ]) {
    let held = "";
    let visible = "";
    const feed = (data: string) => {
      const sanitized = TerminalManager.sanitizeTerminalHistoryChunk(held, data);
      held = sanitized.pendingControlSequence;
      visible += sanitized.visibleText;
    };

    feed("before\n");
    for (const data of open) feed(data);
    for (let offset = 0; offset < fed.length; offset += filler.length) {
      feed(fed.slice(offset, offset + filler.length));
    }
    expect(held.length, name).toBeLessThanOrEqual(3);

    for (const data of end) feed(data);
    feed("after\n");
    expect(held, name).toBe("");
    expect(visible, name).toBe(`before\n${history}after\n`);
  }

  // Held text of exactly the limit stays held, and a sequence that ends in the chunk where it
  // passes the limit is kept whole.
  for (const atLimit of ["\u001b]".padEnd(limit, "0"), "\u001b[".padEnd(limit, "0")]) {
    expect(TerminalManager.sanitizeTerminalHistoryChunk("", atLimit)).toEqual({
      visibleText: "",
      pendingControlSequence: atLimit,
    });
    const ended = `${atLimit}0${atLimit[1] === "]" ? "\u0007" : "m"}`;
    expect(TerminalManager.sanitizeTerminalHistoryChunk("", ended)).toEqual({
      visibleText: ended,
      pendingControlSequence: "",
    });
  }

  // An escape sequence keeps its first four intermediates, the only ones libghostty reads.
  const escape = '\u001b!"#$';
  expect(TerminalManager.sanitizeTerminalHistoryChunk(escape, "%&")).toEqual({
    visibleText: "",
    pendingControlSequence: escape,
  });
  expect(TerminalManager.sanitizeTerminalHistoryChunk(escape, "%&B")).toEqual({
    visibleText: `${escape}%&B`,
    pendingControlSequence: "",
  });

  // A completed escape sequence stays when another ESC follows it at once.
  for (const kept of ["OLD\u001bc\u001b[31mNEW", "abc\u001b7\u001b[2;5HB\u001b8Z"]) {
    expect(TerminalManager.sanitizeTerminalHistoryChunk("", kept)).toEqual({
      visibleText: kept,
      pendingControlSequence: "",
    });
  }
});

it.layer(
  Layer.mergeAll(
    NodeServices.layer,
    NodeCrypto.layer,
    ProcessRunner.layer.pipe(Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  ),
  { excludeTestServices: true },
)("TerminalManager", (it) => {
  it.effect.each([
    { method: "open", location: "managed" },
    { method: "attach", location: "managed" },
    { method: "open", location: "subdirectory" },
    { method: "open", location: "unmanaged" },
    { method: "open", location: "no-worktree" },
  ] as const)(
    "recovers $method with a $location cwd without a cleanup gap",
    ({ method, location }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const { manager, ptyAdapter, baseDir } = yield* createManager();
        const worktreesDir = path.join(baseDir, "worktrees");
        const worktreePath =
          location === "unmanaged"
            ? path.join(baseDir, "missing")
            : path.join(worktreesDir, "project", "feature");
        const cwd = location === "subdirectory" ? path.join(worktreePath, "src") : worktreePath;
        const cleanupQueued = yield* Deferred.make<Fiber.Fiber<void>>();
        let creations = 0;
        const prepareLaunch = yield* makePrepareTerminalLaunch(() =>
          Effect.succeed({
            id: ThreadId.make("thread-1"),
            projectId: ProjectId.make("project-1"),
            worktreePath: location === "no-worktree" ? null : worktreePath,
            branch: "feature",
          }),
        ).pipe(
          Effect.provide(
            Layer.mergeAll(
              Layer.mock(ServerConfig.ServerConfig)({
                worktreesDir,
              } as ServerConfig.ServerConfig["Service"]),
              ServerSettings.layerTest(),
              Layer.mock(ProjectService.ProjectService)({
                getById: () => Effect.succeedSome({ workspaceRoot: baseDir } as never),
              }),
              layerNoTaskFolders,
              Layer.mock(GitWorkflowService.GitWorkflowService)({
                pruneWorktrees: () => Effect.void,
                listLocalBranchNames: () => Effect.succeed(["feature"]),
                createWorktree: () =>
                  Effect.gen(function* () {
                    creations++;
                    yield* fs.makeDirectory(cwd, { recursive: true }).pipe(Effect.orDie);
                    const cleanup = yield* withWorkspaceLease(
                      worktreePath,
                      Effect.sync(() => {
                        assert.equal(ptyAdapter.spawnInputs.length, 1);
                      }),
                    ).pipe(Effect.forkChild({ startImmediately: true }));
                    yield* Deferred.succeed(cleanupQueued, cleanup);
                    return {} as never;
                  }),
              }),
            ),
          ),
        );
        const input = openInput({
          cwd,
          worktreePath: location === "subdirectory" ? null : worktreePath,
        });
        const launch = prepareLaunch(input).pipe(
          Effect.flatMap(({ input, recover }) =>
            (method === "attach"
              ? manager.attachStream(input, () => Effect.void).pipe(Effect.asVoid)
              : manager.open(input).pipe(Effect.asVoid)
            ).pipe(Effect.provideService(TerminalManager.TerminalCwdRecovery, recover)),
          ),
        );
        if (location === "unmanaged" || location === "no-worktree") {
          const error = yield* launch.pipe(Effect.flip);
          assert.deepEqual(error, new TerminalCwdNotFoundError({ cwd }));
          assert.equal(creations, 0);
          assert.equal(ptyAdapter.spawnInputs.length, 0);
          return;
        }
        yield* launch;
        yield* Fiber.join(yield* Deferred.await(cleanupQueued));
        assert.equal(creations, 1);
        assert.equal(ptyAdapter.spawnInputs.length, 1);
        assert.isTrue(yield* fs.exists(cwd));
      }),
  );

  it.effect(
    "[control:sync-fix-51096] starts opening a terminal during a Git action in the same checkout",
    () =>
      Effect.gen(function* () {
        const { manager, baseDir } = yield* createManager();
        const fs = yield* FileSystem.FileSystem;
        const cwd = yield* fs.realPath(baseDir);
        const started = yield* Deferred.make<void>();
        const driver = yield* GitVcsDriver.makeVcsDriver.pipe(
          Effect.provide(Layer.mock(VcsProcess.VcsProcess)({})),
        );
        const observedAt = yield* DateTime.now;
        const workflow = yield* GitWorkflowService.make.pipe(
          Effect.provide(
            Layer.mergeAll(
              Layer.mock(VcsDriverRegistry.VcsDriverRegistry)({
                resolve: () =>
                  Effect.succeed({
                    kind: "git",
                    driver,
                    repository: {
                      kind: "git",
                      rootPath: cwd,
                      metadataPath: null,
                      freshness: { source: "live-local", observedAt, expiresAt: Option.none() },
                    },
                  }),
              }),
              Layer.mock(GitVcsDriver.GitVcsDriver)({}),
              Layer.mock(GitManager.GitManager)({
                runStackedAction: () =>
                  Deferred.succeed(started, undefined).pipe(Effect.andThen(Effect.never)),
              }),
            ),
          ),
        );
        const action = yield* workflow
          .runStackedAction({ actionId: "action-1", cwd, action: "commit_push" })
          .pipe(Effect.forkChild);
        yield* Deferred.await(started);
        using stat = vi.spyOn(fs, "stat");
        const terminal = yield* manager
          .open(openInput({ cwd }))
          .pipe(Effect.forkChild({ startImmediately: true }));
        const checkedDuringGit = stat.mock.calls.some(([file]) => file === cwd);
        yield* Fiber.interrupt(action);
        const opened = yield* Fiber.join(terminal);

        expect(opened.status).toBe("running");
        expect(checkedDuringGit).toBe(true);
      }),
  );

  it.effect("spawns lazily and reuses running terminal per thread", () =>
    Effect.gen(function* () {
      const { manager, ptyAdapter } = yield* createManager();
      const [first, second] = yield* Effect.all(
        [manager.open(openInput()), manager.open(openInput())],
        { concurrency: "unbounded" },
      );
      const third = yield* manager.open(openInput());

      assert.equal(first.threadId, "thread-1");
      assert.equal(first.terminalId, DEFAULT_TERMINAL_ID);
      assert.equal(second.threadId, "thread-1");
      assert.equal(third.threadId, "thread-1");
      expect(ptyAdapter.spawnInputs).toHaveLength(1);
    }),
  );

  it.effect("keeps attach streams live when a terminal id is closed and reopened", () =>
    Effect.gen(function* () {
      const { manager, ptyAdapter } = yield* createManager();
      const attachEvents = yield* Ref.make<ReadonlyArray<TerminalAttachStreamEvent>>([]);
      const unsubscribe = yield* manager.attachStream(openInput(), (event) =>
        Ref.update(attachEvents, (events) => [...events, event]),
      );
      yield* Effect.addFinalizer(() => Effect.sync(unsubscribe));

      yield* manager.close({
        threadId: "thread-1",
        terminalId: DEFAULT_TERMINAL_ID,
        deleteHistory: true,
      });
      yield* manager.open(openInput());

      const events = yield* Ref.get(attachEvents);
      expect(events.map((event) => event.type)).toEqual(["snapshot", "closed", "snapshot"]);
      expect(
        events.filter((event) => event.type === "snapshot").map((event) => event.snapshot.status),
      ).toEqual(["running", "running"]);
      expect(ptyAdapter.spawnInputs).toHaveLength(2);
    }),
  );

  // Which client owns the shared PTY size is left open by the issue, so this only asserts
  // that every attached renderer is told the grid the PTY actually has.
  it.effect("tells every attached stream the shared PTY size when attaches disagree", () =>
    Effect.gen(function* () {
      const { manager, ptyAdapter } = yield* createManager();
      const wideEvents: TerminalAttachStreamEvent[] = [];
      const narrowEvents: TerminalAttachStreamEvent[] = [];
      const stopWide = yield* manager.attachStream(openInput({ cols: 130, rows: 15 }), (event) =>
        Effect.sync(() => {
          wideEvents.push(event);
        }),
      );
      yield* Effect.addFinalizer(() => Effect.sync(stopWide));
      const stopNarrow = yield* manager.attachStream(openInput({ cols: 54, rows: 15 }), (event) =>
        Effect.sync(() => {
          narrowEvents.push(event);
        }),
      );
      yield* Effect.addFinalizer(() => Effect.sync(stopNarrow));

      const spawned = ptyAdapter.spawnInputs[0]!;
      const ptySize = ptyAdapter.processes[0]!.resizeCalls.at(-1) ?? {
        cols: spawned.cols,
        rows: spawned.rows,
      };
      const lastReportedSize = (events: ReadonlyArray<TerminalAttachStreamEvent>) => {
        for (const event of events.toReversed()) {
          const source: Record<string, unknown> =
            event.type === "snapshot" ? event.snapshot : event;
          if (typeof source.cols === "number" && typeof source.rows === "number") {
            return { cols: source.cols, rows: source.rows };
          }
        }
        return null;
      };

      expect({
        wide: lastReportedSize(wideEvents),
        narrow: lastReportedSize(narrowEvents),
      }).toEqual({ wide: ptySize, narrow: ptySize });
    }),
  );

  it.effect("gives the PTY back to the remaining viewer when the narrowest one detaches", () =>
    Effect.gen(function* () {
      const { manager, ptyAdapter } = yield* createManager();
      const restored = yield* Deferred.make<void>();
      const stopWide = yield* manager.attachStream(
        openInput({ cols: 130, rows: 15 }),
        (event) =>
          event.type === "activity" && event.cols === 130 && event.rows === 15
            ? Deferred.succeed(restored, undefined).pipe(Effect.asVoid)
            : Effect.void,
        undefined,
        "wide",
      );
      yield* Effect.addFinalizer(() => Effect.sync(stopWide));
      const stopNarrow = yield* manager.attachStream(
        openInput({ cols: 54, rows: 15 }),
        () => Effect.void,
        undefined,
        "narrow",
      );
      const process = ptyAdapter.processes[0]!;

      yield* manager.resize(
        { threadId: "thread-1", terminalId: DEFAULT_TERMINAL_ID, cols: 80, rows: 12 },
        "narrow",
      );
      // A resize from a client with no attached stream cannot override attached viewers.
      yield* manager.resize({
        threadId: "thread-1",
        terminalId: DEFAULT_TERMINAL_ID,
        cols: 200,
        rows: 50,
      });
      expect(process.resizeCalls.at(-1)).toEqual({ cols: 80, rows: 12 });

      stopNarrow();
      yield* Deferred.await(restored);
      expect(process.resizeCalls.at(-1)).toEqual({ cols: 130, rows: 15 });
    }),
  );

  // Every attached renderer answers the same query; a second DECRQM answer breaks Vim's input.
  it.effect("lets one attached viewer answer terminal queries on a shared PTY", () =>
    Effect.gen(function* () {
      const { manager, ptyAdapter } = yield* createManager();
      const attach = (terminalId: string, viewerId: string) =>
        manager.attachStream(openInput({ terminalId }), () => Effect.void, undefined, viewerId);
      const stopFirst = yield* attach(DEFAULT_TERMINAL_ID, "first");
      const stopSecond = yield* attach(DEFAULT_TERMINAL_ID, "second");
      const stopOther = yield* attach("other", "second");
      yield* Effect.addFinalizer(() => Effect.sync(() => (stopSecond(), stopOther())));
      const [shared, other] = ptyAdapter.processes;
      const modeReply = "\x1b[?12;2$y";
      const write = (terminalId: string, viewerId: string, data: string, reply?: boolean) =>
        manager.write(
          { threadId: "thread-1", terminalId, data, ...(reply ? { reply } : {}) },
          viewerId,
        );

      yield* write(DEFAULT_TERMINAL_ID, "first", modeReply, true);
      yield* write(DEFAULT_TERMINAL_ID, "second", modeReply, true);
      yield* write(DEFAULT_TERMINAL_ID, "second", "iHELLO");
      yield* write("other", "second", modeReply, true);
      expect(requirePresent(shared).writes).toEqual([modeReply, "iHELLO"]);
      expect(requirePresent(other).writes).toEqual([modeReply]);

      stopFirst();
      yield* write(DEFAULT_TERMINAL_ID, "first", modeReply, true);
      yield* write(DEFAULT_TERMINAL_ID, "second", modeReply, true);
      yield* write(DEFAULT_TERMINAL_ID, "first", modeReply, true);
      expect(requirePresent(shared).writes).toEqual([modeReply, "iHELLO", modeReply]);
    }),
  );

  it.effect(
    "[control:sync-fix-50648] resends only unanswered queries after a stalled stream receives its snapshot",
    () =>
      Effect.gen(function* () {
        const { manager, ptyAdapter } = yield* createManager();
        const input = openInput();
        const mobile = yield* Stream.toPull(manager.attachOutputStream(input, "mobile"));
        const web = yield* Stream.toPull(
          manager.attachOutputStream({ ...input, maxHistoryBytes: 1024 }, "web"),
        );
        yield* mobile;
        yield* web;
        const process = requirePresent(ptyAdapter.processes[0]);
        const answered = "\x1b]11;?\x1b\\";
        process.emitData(answered);
        expect(yield* mobile).toMatchObject([{ type: "output", data: answered }]);
        yield* manager.write(
          {
            threadId: input.threadId,
            terminalId: input.terminalId,
            data: "\x1b]11;rgb:0/0/0\x1b\\",
          },
          "mobile",
        );
        const missed = "\x1b[6n\x1b]10;?\x07";
        process.emitData(missed);
        yield* publishPastOutputBudget(manager, process);
        expect(yield* web).toMatchObject([{ type: "snapshot" }, { type: "output", data: missed }]);
        process.emitData("done");
        expect(yield* web).toMatchObject([{ type: "output", data: "done" }]);
      }),
  );

  it.effect(
    "[control:sync-fix-50648-detach] excludes queries from before attachment and from an earlier process",
    () =>
      Effect.gen(function* () {
        const { manager, ptyAdapter } = yield* createManager();
        const input = openInput();
        yield* manager.open(input);
        const process = requirePresent(ptyAdapter.processes[0]);
        const query = "\x1b[6n";
        const observed = yield* Deferred.make<void>();
        const stop = yield* manager.subscribe((event) =>
          event.type === "output" && event.data === query
            ? Deferred.succeed(observed, undefined).pipe(Effect.asVoid)
            : Effect.void,
        );
        process.emitData(query);
        yield* Deferred.await(observed).pipe(Effect.ensuring(Effect.sync(stop)));
        const web = yield* Stream.toPull(
          manager.attachOutputStream({ ...input, maxHistoryBytes: 1024 }, "web"),
        );
        expect(yield* web).toMatchObject([{ type: "snapshot" }]);
        yield* publishPastOutputBudget(manager, process);
        expect(yield* web).toMatchObject([{ type: "snapshot" }]);
        process.emitData(query);
        yield* publishPastOutputBudget(manager, process);
        yield* manager.close(input);
        yield* manager.open(input);
        const replacement = requirePresent(ptyAdapter.processes[1]);
        for (let index = 0; index < 16; index++) replacement.emitData("ready");
        replacement.emitData(query);
        yield* publishPastOutputBudget(manager, replacement);
        expect(yield* web).toMatchObject([
          { type: "snapshot", snapshot: { pid: replacement.pid } },
        ]);
      }),
  );

  it.effect("moves query replies off a viewer that falls behind until it catches up", () =>
    Effect.gen(function* () {
      const { manager, ptyAdapter } = yield* createManager();
      const input = openInput();
      const stalled = yield* Stream.toPull(manager.attachOutputStream(input, "stalled"));
      yield* stalled;
      const process = requirePresent(ptyAdapter.processes[0]);
      const write = (viewerId: string, data: string) =>
        manager.write(
          { threadId: "thread-1", terminalId: DEFAULT_TERMINAL_ID, data, reply: true },
          viewerId,
        );

      yield* publishPastOutputBudget(manager, process);
      yield* write("stalled", "\x1b[1;1R");
      yield* stalled;
      yield* write("stalled", "\x1b[2;1R");
      const stopLive = yield* manager.attachStream(input, () => Effect.void, undefined, "live");
      yield* Effect.addFinalizer(() => Effect.sync(stopLive));
      yield* write("live", "\x1b[2;2R");

      yield* publishPastOutputBudget(manager, process);
      yield* write("stalled", "\x1b[3;1R");
      yield* write("live", "\x1b[3;2R");
      yield* stalled;
      yield* write("stalled", "\x1b[4;1R");
      expect(process.writes).toEqual(["\x1b[2;1R", "\x1b[3;2R"]);
    }),
  );

  it.effect("keeps query replies with a viewer when one of its output streams ends", () =>
    Effect.gen(function* () {
      const { manager, ptyAdapter } = yield* createManager();
      const input = openInput();
      const stopOther = yield* manager.attachStream(input, () => Effect.void, undefined, "other");
      yield* Effect.addFinalizer(() => Effect.sync(stopOther));
      const kept = yield* Stream.toPull(manager.attachOutputStream(input, "owner"));
      yield* kept;
      const write = (viewerId: string, data: string) =>
        manager.write(
          { threadId: "thread-1", terminalId: DEFAULT_TERMINAL_ID, data, reply: true },
          viewerId,
        );

      yield* write("owner", "\x1b[1;1R");
      yield* Stream.runHead(manager.attachOutputStream(input, "owner"));
      yield* write("other", "\x1b[2;2R");
      yield* write("owner", "\x1b[2;1R");
      expect(requirePresent(ptyAdapter.processes[0]).writes).toEqual(["\x1b[1;1R", "\x1b[2;1R"]);
    }),
  );

  it.effect.each(["complete", "abort", "timeout", "close"] as const)(
    "releases pending terminal input after paste %s",
    (interruption) =>
      Effect.gen(function* () {
        const { manager, ptyAdapter } = yield* createManager();
        yield* manager.open(openInput());
        const target = { threadId: "thread-1", terminalId: DEFAULT_TERMINAL_ID };
        const process = ptyAdapter.processes[0]!;
        process.onKill = () => process.emitExit({ exitCode: 0, signal: 0 });
        const endPrefix = TERMINAL_BRACKETED_PASTE_END.slice(0, -1);
        const endSuffix = TERMINAL_BRACKETED_PASTE_END.slice(-1);
        const begin = TERMINAL_BRACKETED_PASTE_START + "partial";
        const writePaste = (data: string, bracketedPaste: TerminalWriteInput["bracketedPaste"]) =>
          manager.write({ ...target, data, ...(bracketedPaste && { bracketedPaste }) }, "paste");
        yield* writePaste(begin, "start");
        const pending = yield* manager
          .write({ ...target, data: "next" }, "typing")
          .pipe(Effect.forkScoped({ startImmediately: true }));
        expect(process.writes).toEqual([begin]);

        if (interruption === "complete") {
          const badEnd = yield* writePaste("incomplete end", "end").pipe(Effect.flip);
          expect(badEnd._tag).toBe("TerminalWriteError");
          expect(process.writes).toEqual([begin]);
          yield* writePaste(endPrefix, "continue");
          yield* writePaste(endSuffix, "end");
        } else if (interruption === "abort") {
          yield* writePaste(TERMINAL_BRACKETED_PASTE_END, "abort");
        } else if (interruption === "timeout") {
          yield* TestClock.adjust("15 seconds");
        } else {
          yield* manager.close(target);
          yield* manager.open(openInput());
          const reopened = ptyAdapter.processes[1]!;
          reopened.onKill = () => reopened.emitExit({ exitCode: 0, signal: 0 });
          expect(reopened.writes).toEqual([]);
        }
        if (interruption === "close") {
          const error = yield* Fiber.join(pending).pipe(Effect.flip);
          expect(error._tag).toBe("TerminalNotRunningError");
          expect(process.writes).toEqual([begin]);
          expect(ptyAdapter.processes[1]!.writes).toEqual([]);
        } else {
          yield* Fiber.join(pending);
          expect(process.writes).toEqual(
            interruption === "complete"
              ? [begin, endPrefix, endSuffix, "next"]
              : [begin, TERMINAL_BRACKETED_PASTE_END, "next"],
          );
        }
        const lateEnd = yield* writePaste(TERMINAL_BRACKETED_PASTE_END, "end").pipe(Effect.exit);
        expect(Exit.isFailure(lateEnd)).toBe(true);
      }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect.each(["end", "abort", "timeout"] as const)(
    "releases input after a plain split write ends by %s without adding a bracket",
    (finish) =>
      Effect.gen(function* () {
        const { manager, ptyAdapter } = yield* createManager();
        yield* manager.open(openInput());
        const target = { threadId: "thread-1", terminalId: DEFAULT_TERMINAL_ID };
        const process = ptyAdapter.processes[0]!;
        process.onKill = () => process.emitExit({ exitCode: 0, signal: 0 });
        yield* manager.write({ ...target, data: "first", plainWrite: "start" }, "paste");
        const pending = yield* manager
          .write({ ...target, data: "typing" }, "other")
          .pipe(Effect.forkScoped({ startImmediately: true }));
        expect(process.writes).toEqual(["first"]);
        if (finish === "timeout") {
          yield* TestClock.adjust("15 seconds");
        } else {
          yield* manager.write(
            { ...target, data: finish === "end" ? "last" : "", plainWrite: finish },
            "paste",
          );
        }
        yield* Fiber.join(pending);
        expect(process.writes).toEqual(
          finish === "end" ? ["first", "last", "typing"] : ["first", "typing"],
        );
      }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect("resumed attaches after close never respawn until the terminal is reopened", () =>
    Effect.gen(function* () {
      const { manager, ptyAdapter } = yield* createManager();
      yield* manager.open(openInput());
      yield* manager.close({ threadId: "thread-1", terminalId: DEFAULT_TERMINAL_ID });

      const attachEvents = yield* Ref.make<ReadonlyArray<TerminalAttachStreamEvent>>([]);
      const unsubscribe = yield* manager.attachStream(
        { ...openInput(), restartIfNotRunning: true, resume: true },
        (event) => Ref.update(attachEvents, (events) => [...events, event]),
      );
      yield* Effect.addFinalizer(() => Effect.sync(unsubscribe));
      expect((yield* Ref.get(attachEvents)).map((event) => event.type)).toEqual(["closed"]);
      expect(ptyAdapter.spawnInputs).toHaveLength(1);

      yield* manager.open(openInput());
      const events = yield* Ref.get(attachEvents);
      expect(events.map((event) => event.type)).toEqual(["closed", "snapshot"]);
      expect(ptyAdapter.spawnInputs).toHaveLength(2);
    }),
  );

  it.effect("resumed attaches leave exited and evicted terminals stopped", () =>
    Effect.gen(function* () {
      const { manager, ptyAdapter } = yield* createManager(5, {
        maxRetainedInactiveSessions: 1,
      });
      const exited = yield* Deferred.make<void>();
      const unsubscribeEvents = yield* manager.subscribe((event) =>
        event.type === "exited"
          ? Deferred.succeed(exited, undefined).pipe(Effect.asVoid)
          : Effect.void,
      );
      yield* Effect.addFinalizer(() => Effect.sync(unsubscribeEvents));
      yield* manager.open(openInput());
      ptyAdapter.processes[0]?.emitExit({ exitCode: 0, signal: 0 });
      yield* Deferred.await(exited);

      const attachEvents = yield* Ref.make<ReadonlyArray<TerminalAttachStreamEvent>>([]);
      const unsubscribe = yield* manager.attachStream(
        { ...openInput(), restartIfNotRunning: true, resume: true },
        (event) => Ref.update(attachEvents, (events) => [...events, event]),
      );
      yield* Effect.addFinalizer(() => Effect.sync(unsubscribe));
      expect(yield* Ref.get(attachEvents)).toEqual([
        { type: "snapshot", snapshot: expect.objectContaining({ status: "exited" }) },
      ]);
      expect(ptyAdapter.spawnInputs).toHaveLength(1);

      // A failed startup adds a second inactive session before the next resumed attach.
      ptyAdapter.spawnFailures.push(new Error("forkpty(3) failed."));
      expect((yield* manager.open(openInput({ threadId: "thread-2" }))).status).toBe("error");
      const unsubscribeEvicted = yield* manager.attachStream(
        { ...openInput(), restartIfNotRunning: true, resume: true },
        (event) => Ref.update(attachEvents, (events) => [...events, event]),
      );
      yield* Effect.addFinalizer(() => Effect.sync(unsubscribeEvicted));
      expect((yield* Ref.get(attachEvents)).map((event) => event.type)).toEqual([
        "snapshot",
        "closed",
      ]);
      expect(ptyAdapter.spawnInputs).toHaveLength(2);
    }),
  );

  it.effect("resumed attaches recreate terminals this server has never seen", () =>
    Effect.gen(function* () {
      const { manager, ptyAdapter } = yield* createManager();
      const attachEvents = yield* Ref.make<ReadonlyArray<TerminalAttachStreamEvent>>([]);
      const unsubscribe = yield* manager.attachStream({ ...openInput(), resume: true }, (event) =>
        Ref.update(attachEvents, (events) => [...events, event]),
      );
      yield* Effect.addFinalizer(() => Effect.sync(unsubscribe));
      expect(yield* Ref.get(attachEvents)).toEqual([
        { type: "snapshot", snapshot: expect.objectContaining({ status: "running" }) },
      ]);
      expect(ptyAdapter.spawnInputs).toHaveLength(1);
    }),
  );

  const readFileString = (filePath: string) =>
    Effect.flatMap(Effect.service(FileSystem.FileSystem), (fs) => fs.readFileString(filePath));

  it.effect("rejects conditional paste chunks when the process has gone", () =>
    Effect.gen(function* () {
      const { manager, ptyAdapter } = yield* createManager();
      const input = openInput();
      const original = yield* manager.open(input);
      if (original.pid === null) throw new Error("Expected a running terminal");
      expect(original.supportsConditionalWrites).toBe(true);
      const pasteChunk = {
        threadId: input.threadId,
        terminalId: original.terminalId,
        data: "\x1b[200~paste",
        expectedPid: original.pid,
      };
      yield* manager.write(pasteChunk);
      yield* manager.close({ threadId: input.threadId, terminalId: original.terminalId });
      expect(yield* manager.write(pasteChunk).pipe(Effect.flip)).toMatchObject({
        _tag: "TerminalProcessChangedError",
      });
      yield* manager.open(input);
      expect(yield* manager.write(pasteChunk).pipe(Effect.flip)).toMatchObject({
        _tag: "TerminalProcessChangedError",
      });
      yield* manager.write({
        threadId: input.threadId,
        terminalId: original.terminalId,
        data: "after",
      });
      expect(ptyAdapter.processes.map(({ writes }) => writes)).toEqual([
        [pasteChunk.data],
        ["after"],
      ]);
    }),
  );

  it.effect("supports multiple terminals per thread independently", () =>
    Effect.gen(function* () {
      const { manager, ptyAdapter } = yield* createManager();
      yield* manager.open(openInput({ terminalId: "default" }));
      yield* manager.open(openInput({ terminalId: "term-2" }));

      const first = ptyAdapter.processes[0];
      const second = ptyAdapter.processes[1];
      expect(first).toBeDefined();
      expect(second).toBeDefined();
      if (!first || !second) return;

      yield* manager.write({ threadId: "thread-1", terminalId: "default", data: "pwd\n" });
      yield* manager.write({ threadId: "thread-1", terminalId: "term-2", data: "ls\n" });
      yield* manager.write({
        threadId: "thread-1",
        terminalId: "term-2",
        data: "\x1b[M \x80(",
        binary: true,
      });

      expect(first.writes).toEqual(["pwd\n"]);
      expect(second.writes).toEqual(["ls\n", Buffer.from([0x1b, 0x5b, 0x4d, 0x20, 0x80, 0x28])]);
      expect(ptyAdapter.spawnInputs).toHaveLength(2);
    }),
  );

  it.effect(
    "closes idle shells and opted-in actions on settlement without stopping other commands",
    () =>
      Effect.gen(function* () {
        const { manager, ptyAdapter } = yield* createManager(5, {
          processTable: Effect.succeed([
            { pid: 9000, ppid: 1, name: "zsh" },
            { pid: 100, ppid: 9000, name: "zsh" },
            { pid: 9001, ppid: 1, name: "zsh" },
            { pid: 200, ppid: 9001, name: "node" },
            { pid: 9002, ppid: 1, name: "zsh" },
            { pid: 300, ppid: 9002, name: "zsh" },
            { pid: 301, ppid: 300, name: "sleep" },
            { pid: 9003, ppid: 1, name: "zsh" },
            { pid: 9004, ppid: 1, name: "zsh" },
            { pid: 400, ppid: 9004, name: "node" },
          ]),
        }).pipe(Effect.provide(layerWithHostPlatform("linux")));
        yield* manager.open(openInput({ terminalId: "idle" }));
        yield* manager.open(openInput({ terminalId: "dev-server" }));
        yield* manager.open(openInput({ terminalId: "subshell" }));
        yield* manager.open(openInput({ threadId: "thread-2", stopOnSettle: true }));
        yield* manager.open(openInput({ terminalId: "managed-dev", stopOnSettle: true }));

        yield* manager.closeIdle({ threadId: "thread-1" });

        expect(ptyAdapter.processes.map((process) => process.killed)).toEqual([
          true,
          false,
          false,
          false,
          false,
        ]);
        yield* manager.open(openInput({ terminalId: "managed-dev", stopOnSettle: false }));
        yield* manager.closeOnSettle({ threadId: "thread-1" });
        expect(ptyAdapter.processes[4]?.killed).toBe(false);
        yield* manager.open(openInput({ terminalId: "managed-dev", stopOnSettle: true }));
        yield* manager.closeOnSettle({ threadId: "thread-1" });
        expect(ptyAdapter.processes.map((process) => process.killed)).toEqual([
          true,
          false,
          false,
          false,
          true,
        ]);
      }),
  );

  it.effect("reports whether any terminal session for a thread has an active subprocess", () =>
    Effect.gen(function* () {
      const { manager } = yield* createManager(5, {
        processTable: Effect.succeed([
          { pid: 9000, ppid: 1, name: "zsh" },
          { pid: 100, ppid: 9000, name: "zsh" },
          { pid: 9001, ppid: 1, name: "zsh" },
          { pid: 200, ppid: 9001, name: "node" },
          { pid: 9002, ppid: 1, name: "zsh" },
          { pid: 300, ppid: 9002, name: "node" },
        ]),
      }).pipe(Effect.provide(layerWithHostPlatform("linux")));
      yield* manager.open(openInput({ terminalId: "idle", threadId: "thread-idle" }));
      yield* manager.open(openInput({ terminalId: "dev-server", threadId: "thread-active" }));
      yield* manager.open(
        openInput({ terminalId: "managed-dev", threadId: "thread-managed", stopOnSettle: true }),
      );

      expect(yield* manager.hasActiveSubprocess({ threadId: "thread-none" })).toBe(false);
      expect(yield* manager.hasActiveSubprocess({ threadId: "thread-managed" })).toBe(false);
      expect(yield* manager.hasActiveSubprocess({ threadId: "thread-idle" })).toBe(false);
      expect(yield* manager.hasActiveSubprocess({ threadId: "thread-active" })).toBe(true);
    }),
  );

  it.effect.each([
    ["linux", ["SIGHUP", "SIGTERM"]],
    ["win32", ["SIGTERM"]],
  ] as const)("closing a %s terminal hangs up the shell's jobs", ([platform, signals]) =>
    Effect.gen(function* () {
      const { manager, ptyAdapter } = yield* createManager(5).pipe(
        Effect.provide(layerWithHostPlatform(platform)),
      );
      yield* manager.open(openInput());
      const shell = ptyAdapter.processes[0]!;
      const terminated = yield* Deferred.make<void>();
      shell.onKill = (signal) => {
        if (signal === "SIGTERM") Deferred.doneUnsafe(terminated, Effect.void);
      };

      yield* manager.close({ threadId: "thread-1" });
      yield* Deferred.await(terminated);

      expect(shell.killSignals).toEqual(signals);
      shell.emitExit({ exitCode: 0, signal: 0 });
    }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect.each([
    { label: "idle prompt", platform: "linux", foregroundProcessGroup: 9000, killed: true },
    { label: "foreground job", platform: "linux", foregroundProcessGroup: 100, killed: false },
    {
      label: "unknown foreground group",
      platform: "linux",
      foregroundProcessGroup: null,
      killed: false,
    },
    { label: "idle prompt", platform: "darwin", foregroundProcessGroup: 9000, killed: true },
    { label: "foreground job", platform: "darwin", foregroundProcessGroup: 100, killed: false },
  ] as const)(
    "settles a shell with a childless shell-named child by its foreground group: $label ($platform)",
    ({ platform, foregroundProcessGroup, killed }) =>
      Effect.gen(function* () {
        const { manager, ptyAdapter } = yield* createManager(5, {
          shellResolver: () => "/bin/bash",
          processTable: Effect.succeed([
            { pid: 9000, ppid: 1, name: "bash" },
            { pid: 100, ppid: 9000, name: "bash" },
          ]),
          foregroundProcessGroup: () => Effect.succeed(foregroundProcessGroup),
        }).pipe(Effect.provide(layerWithHostPlatform(platform)));
        yield* manager.open(openInput());

        yield* manager.closeOnSettle({ threadId: "thread-1" });

        expect(ptyAdapter.processes[0]?.killed).toBe(killed);
      }),
  );

  it.effect(
    "[control:sync-shell-state-50597] keeps a nested PowerShell running when its thread settles",
    () =>
      Effect.gen(function* () {
        const { manager } = yield* createManager(5, {
          shellResolver: () => "powershell.exe",
          processTable: Effect.succeed([
            { pid: 9000, ppid: 1, name: "powershell.exe" },
            { pid: 100, ppid: 9000, name: "powershell.exe" },
          ]),
        }).pipe(Effect.provide(layerWithHostPlatform("win32")));
        const input = openInput();
        yield* manager.open(input);

        yield* manager.closeOnSettle({ threadId: input.threadId });

        expect((yield* manager.listMetadata).map((terminal) => terminal.status)).toEqual([
          "running",
        ]);
      }),
  );

  it.effect("[control:sync-fix-49935-terminal] wakes for the shell", () =>
    Effect.gen(function* () {
      const shell = { pid: 9000, ppid: 1, name: "zsh" };
      let table = [shell, { pid: 200, ppid: 9000, name: "node" }];
      let queries = 0;
      const { manager, ptyAdapter, getEvents } = yield* createManager(5, {
        subprocessPollIntervalMs: 1_000,
        processKillGraceMs: 0,
        processTable: Effect.sync(() => {
          queries += 1;
          return table;
        }),
      }).pipe(Effect.provide(layerWithHostPlatform("linux")));
      const activity = Effect.map(getEvents, (events) =>
        events.flatMap((event) =>
          event.type === "activity" ? [event.hasRunningSubprocess ? event.label : null] : [],
        ),
      );
      const clock = yield* TestClock.testClockWith(Effect.succeed);
      yield* TestClock.adjust("10 seconds");
      const idle = clock.stateUnsafe().sleeps.length;
      yield* manager.open(openInput());

      yield* TestClock.adjust("10 minutes");
      expect(yield* activity).toEqual(["node"]);
      expect(queries).toBeGreaterThanOrEqual(115);
      expect(queries).toBeLessThanOrEqual(125);

      table = [...table, { pid: 201, ppid: 200, name: "esbuild" }];
      ptyAdapter.processes[0]!.emitData("rebuilt\r\n");
      queries = 0;
      yield* TestClock.adjust("1 second");
      expect(queries).toBe(1);

      yield* TestClock.adjust("1 minute");
      table = [shell];
      yield* TestClock.adjust("5 seconds");
      expect(yield* activity).toEqual(["node", null]);
      yield* manager.close({ threadId: "thread-1" });
      yield* TestClock.adjust("10 seconds");
      expect([idle, clock.stateUnsafe().sleeps.length]).toEqual([0, 0]);
    }).pipe(Effect.provide(TestClock.layer())),
  );

  // Answers process-table queries after `queryDuration`, honoring the caller's
  // timeout the way ProcessRunner's `timedOutResult` mode does.
  const slowProcessTable = (
    platform: "linux" | "win32",
    queryDuration: Duration.Input,
    queries: Array<{ start: number; end?: number }>,
    started: ReadonlyArray<Deferred.Deferred<void>>,
  ): ProcessRunner.ProcessRunner["Service"] => ({
    run: (input) =>
      Effect.gen(function* () {
        const query: { start: number; end?: number } = { start: yield* Clock.currentTimeMillis };
        queries.push(query);
        const deferred = started[queries.length - 1];
        if (deferred) yield* Deferred.succeed(deferred, undefined);
        const completed = yield* Effect.sleep(queryDuration).pipe(
          Effect.timeoutOption(input.timeout ?? "1 hour"),
        );
        query.end = yield* Clock.currentTimeMillis;
        return {
          stdout: Option.isNone(completed)
            ? ""
            : platform === "win32"
              ? "100|9000|node.exe\n"
              : "  100  9000 node\n",
          stderr: "",
          code: Option.isSome(completed) ? ChildProcessSpawner.ExitCode(0) : null,
          timedOut: Option.isNone(completed),
          stdoutTruncated: false,
          stderrTruncated: false,
          stdoutInvalidUtf8: false,
          stderrInvalidUtf8: false,
        };
      }),
  });

  it.effect("[control:sync-fix-52714] ignores a real child of a fixture terminal pid", () =>
    Effect.gen(function* () {
      const runner = ProcessRunner.ProcessRunner.of({
        run: () =>
          Effect.succeed({
            stdout: "  100  9000 node\n",
            stderr: "",
            code: ChildProcessSpawner.ExitCode(0),
            timedOut: false,
            stdoutTruncated: false,
            stderrTruncated: false,
            stdoutInvalidUtf8: false,
            stderrInvalidUtf8: false,
          }),
      });
      const { manager, ptyAdapter } = yield* createManager(5, { processKillGraceMs: 0 }).pipe(
        Effect.provideService(ProcessRunner.ProcessRunner, runner),
        Effect.provide(layerWithHostPlatform("linux")),
      );
      yield* manager.open(openInput());
      yield* manager.closeIdle({ threadId: "thread-1" });
      expect(requirePresent(ptyAdapter.processes[0]).killed).toBe(true);
    }),
  );

  const createFallbackManager = (
    platform: "linux" | "win32",
    runner: ProcessRunner.ProcessRunner["Service"],
  ) =>
    createManager(5, {
      processTable: null,
      subprocessPollIntervalMs: 1_000,
      processKillGraceMs: 0,
    }).pipe(
      Effect.provideService(ProcessRunner.ProcessRunner, runner),
      Effect.provide(layerWithHostPlatform(platform)),
    );

  it.effect.each([
    ["linux", 1_000],
    ["win32", 1_500],
  ] as const)(
    "bounds closeIdle's %s query so other operations on the thread still run",
    ([platform, budgetMs]) =>
      Effect.gen(function* () {
        const started = yield* Deferred.make<void>();
        const queries: Array<{ start: number; end?: number }> = [];
        const { manager, ptyAdapter } = yield* createFallbackManager(
          platform,
          slowProcessTable(platform, "1 day", queries, [started]),
        );
        yield* manager.open(openInput());

        const closing = yield* manager
          .closeIdle({ threadId: "thread-1" })
          .pipe(Effect.forkChild({ startImmediately: true }));
        yield* Deferred.await(started);
        const resizing = yield* manager
          .resize({ threadId: "thread-1", terminalId: DEFAULT_TERMINAL_ID, cols: 80, rows: 30 })
          .pipe(Effect.forkChild({ startImmediately: true }));
        yield* TestClock.adjust(Duration.millis(budgetMs));

        expect(closing.pollUnsafe()).toBeDefined();
        expect(resizing.pollUnsafe()).toBeDefined();
        expect(queries[0]!.end! - queries[0]!.start).toBe(budgetMs);
        expect(ptyAdapter.processes[0]!.resizeCalls).toEqual([{ cols: 80, rows: 30 }]);
        expect(ptyAdapter.processes[0]!.killed).toBe(false);
        yield* manager.close({ threadId: "thread-1" });
      }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect("keeps terminal output and bounded history without tracing every chunk", () =>
    Effect.gen(function* () {
      const spanNames: Array<string> = [];
      const tracer = Tracer.make({
        span(options) {
          spanNames.push(options.name);
          return new Tracer.NativeSpan(options);
        },
      });
      yield* Effect.gen(function* () {
        const { manager, ptyAdapter, getEvents, logsDir } = yield* createManager(5, {
          processKillGraceMs: 0,
        });
        const outputs = yield* Queue.unbounded<string>();
        const unsubscribe = yield* manager.subscribe((event) =>
          event.type === "output"
            ? Queue.offer(outputs, event.data).pipe(Effect.asVoid)
            : Effect.void,
        );
        yield* Effect.addFinalizer(() => Effect.sync(unsubscribe));
        yield* manager.open(openInput());
        const process = requirePresent(ptyAdapter.processes[0]);
        const chunks = Array.from({ length: 50 }, (_, index) => `line ${index}\n`);
        const spanStart = spanNames.length;
        for (const data of chunks) {
          process.emitData(data);
          expect(yield* Queue.take(outputs)).toBe(data);
        }
        const outputSpans = spanNames.slice(spanStart);
        const output = (yield* getEvents)
          .filter((event) => event.type === "output")
          .map((event) => event.data);
        expect(output).toEqual(chunks);
        yield* manager.close({ threadId: "thread-1" });
        expect(yield* readFileString(yield* historyLogPath(logsDir))).toBe(
          chunks.slice(-5).join(""),
        );
        expect(spanNames).toContain("terminal.openLocked");
        expect(
          outputSpans.filter(
            (name) => name === "terminal.queuePersist" || name === "terminal.drainProcessEvents",
          ),
        ).toEqual([]);
      }).pipe(Effect.provideService(Tracer.Tracer, tracer));
    }),
  );

  it.effect("caps incrementally appended history without losing partial or empty lines", () =>
    Effect.gen(function* () {
      const { manager, ptyAdapter } = yield* createManager(3);
      yield* manager.open(openInput());
      const process = ptyAdapter.processes[0];
      expect(process).toBeDefined();
      if (!process) return;

      process.emitData("line1\n");
      process.emitData("\n");
      process.emitData("line3");
      process.emitData("-continued\nline4");
      yield* manager.close({ threadId: "thread-1" });

      const reopened = yield* manager.open(openInput());
      expect(reopened.history).toBe("\nline3-continued\nline4");
    }),
  );

  it.effect("bounds persisted and attached history without truncating live output", () =>
    Effect.gen(function* () {
      const { manager, ptyAdapter, logsDir } = yield* createManager(5, { historyByteLimit: 10 });
      const attachEvents = yield* Ref.make<ReadonlyArray<TerminalAttachStreamEvent>>([]);
      const unsubscribe = yield* manager.attachStream(openInput(), (event) =>
        Ref.update(attachEvents, (events) => [...events, event]),
      );
      yield* Effect.addFinalizer(() => Effect.sync(unsubscribe));
      const writes = ["a".repeat(32), "😀\rEND"];
      const process = ptyAdapter.processes[0]!;
      for (const text of writes) process.emitData(text);
      yield* manager.close({ threadId: "thread-1" });
      expect(yield* readFileString(yield* historyLogPath(logsDir))).toBe("aa😀\rEND");

      const reopened = yield* manager.open(openInput());
      const events = yield* Ref.get(attachEvents);
      expect(events.filter((event) => event.type === "output").map((event) => event.data)).toEqual(
        writes,
      );
      const snapshot = events.filter((event) => event.type === "snapshot").at(-1)?.snapshot;
      expect(snapshot?.history).toBe("aa😀\rEND");
      expect(snapshot?.sequence).toBe(reopened.sequence);
    }),
  );

  it.effect("[control:sync-tear-close] orders the final output before terminal closure", () =>
    Effect.gen(function* () {
      const { manager, ptyAdapter } = yield* createManager();
      const events: Array<readonly [string, number]> = [];
      const unsubscribe = yield* manager.subscribe((event) =>
        Effect.sync(() => {
          if (event.type === "output" || event.type === "closed")
            events.push([event.type, requirePresent(event.sequence)]);
        }),
      );
      yield* Effect.addFinalizer(() => Effect.sync(unsubscribe));
      const snapshot = yield* manager.open(openInput());
      const process = requirePresent(ptyAdapter.processes[0]);
      process.onKill = () => process.emitExit({ exitCode: 0, signal: 0 });
      process.outputOnDetach = "last words";
      yield* manager.close({ threadId: "thread-1" });
      expect(events).toEqual([
        ["output", requirePresent(snapshot.sequence) + 1],
        ["closed", requirePresent(snapshot.sequence) + 2],
      ]);
    }),
  );

  it.effect("closes a terminal while another terminal's history is still debouncing", () =>
    Effect.gen(function* () {
      const { manager, ptyAdapter, logsDir } = yield* createManager();
      const outputSeen = new Map([
        ["thread-1", yield* Deferred.make<void>()],
        ["thread-2", yield* Deferred.make<void>()],
      ]);
      const unsubscribe = yield* manager.subscribe((event) => {
        const seen = event.type === "output" ? outputSeen.get(event.threadId) : undefined;
        return seen ? Deferred.succeed(seen, undefined).pipe(Effect.asVoid) : Effect.void;
      });
      yield* Effect.addFinalizer(() => Effect.sync(unsubscribe));
      yield* manager.open(openInput({ threadId: "thread-2" }));
      yield* manager.open(openInput());
      const [busy, closing] = ptyAdapter.processes;
      for (const process of [requirePresent(busy), requirePresent(closing)]) {
        process.onKill = () => process.emitExit({ exitCode: 0, signal: 0 });
      }

      requirePresent(busy).emitData("busy output");
      yield* Deferred.await(requirePresent(outputSeen.get("thread-2")));
      requirePresent(closing).emitData("last words");
      yield* Deferred.await(requirePresent(outputSeen.get("thread-1")));
      yield* manager.close({ threadId: "thread-1" });

      expect(yield* readFileString(yield* historyLogPath(logsDir))).toBe("last words");
    }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect("clears a terminal that keeps printing while its history is saved", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      let printWhileSaving = Effect.void;
      const printing = FileSystem.FileSystem.of({
        ...fs,
        writeFileString: (filePath, data, options) =>
          printWhileSaving.pipe(Effect.andThen(fs.writeFileString(filePath, data, options))),
      });
      const { manager, ptyAdapter, getEvents } = yield* createManager().pipe(
        Effect.provideService(FileSystem.FileSystem, printing),
      );
      yield* manager.open(openInput());
      const process = ptyAdapter.processes[0]!;
      // Each save sees fresh output, so the history worker never goes idle.
      printWhileSaving = Effect.gen(function* () {
        const printed = yield* Deferred.make<void>();
        const unsubscribe = yield* manager.subscribe((event) =>
          event.type === "output" ? Deferred.succeed(printed, undefined) : Effect.void,
        );
        process.emitData("tick\n");
        yield* Deferred.await(printed);
        unsubscribe();
      });

      yield* manager.clear({ threadId: "thread-1", terminalId: DEFAULT_TERMINAL_ID });

      expect((yield* getEvents).map((event) => event.type)).toContain("cleared");
    }),
  );

  it.effect("persists small terminal updates without rewriting the retained history", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const writes = yield* Queue.unbounded<number>();
      const maxBytes = 64 * 1024;
      const { manager, ptyAdapter, logsDir } = yield* createManager(5_000, {
        historyByteLimit: maxBytes,
      }).pipe(
        Effect.provideService(FileSystem.FileSystem, {
          ...fs,
          writeFileString: (path, data, options) =>
            fs
              .writeFileString(path, data, options)
              .pipe(
                Effect.tap(() =>
                  data.length > 0 ? Queue.offer(writes, Buffer.byteLength(data)) : Effect.void,
                ),
              ),
        }),
      );
      yield* manager.open(openInput());
      const process = ptyAdapter.processes[0]!;
      process.emitData("a".repeat(maxBytes));
      let written = yield* Queue.take(writes);
      for (let index = 0; index < 16; index += 1) {
        process.emitData("b".repeat(1024));
        written += yield* Queue.take(writes);
      }
      expect(written).toBeLessThan(maxBytes * 2);
      const expected = "a".repeat(maxBytes - 16 * 1024) + "b".repeat(16 * 1024);
      const persisted = yield* fs.readFileString(yield* historyLogPath(logsDir));
      expect(Buffer.byteLength(persisted)).toBe(maxBytes + 16 * 1024);
      for (const failure of [undefined, "write", "rename"] as const) {
        let failed = false;
        const fail = () => {
          failed = true;
          return Effect.fail(
            PlatformError.systemError({
              _tag: "Unknown",
              module: "FileSystem",
              method: failure === "write" ? "writeFileString" : "rename",
              cause: { code: "ENOSPC" },
            }),
          );
        };
        const recovered = yield* createManager(5_000, { historyByteLimit: maxBytes }).pipe(
          Effect.provideService(FileSystem.FileSystem, {
            ...fs,
            writeFileString: (file, data, options) =>
              failure === "write" && !failed && data === expected
                ? fs.writeFileString(file, "partial", options).pipe(Effect.andThen(fail))
                : fs.writeFileString(file, data, options),
            rename: (from, to) => (failure === "rename" && !failed ? fail() : fs.rename(from, to)),
          }),
        );
        const recoveredPath = yield* historyLogPath(recovered.logsDir);
        yield* fs.makeDirectory(recovered.logsDir, { recursive: true });
        yield* fs.writeFileString(recoveredPath, persisted);
        const snapshot = yield* recovered.manager.open(openInput());
        expect(snapshot.status).toBe("running");
        expect(snapshot.history).toBe(expected);
        expect(failed).toBe(failure !== undefined);
        expect(yield* fs.readFileString(recoveredPath)).toBe(
          failure === undefined ? expected : persisted,
        );
        expect(yield* fs.readDirectory(recovered.logsDir)).toHaveLength(1);
      }
      yield* manager.close({ threadId: "thread-1" });
      expect((yield* manager.open(openInput())).history).toBe(expected);
      expect(yield* fs.readFileString(yield* historyLogPath(logsDir))).toBe(expected);
    }),
  );

  it.effect("releases delivered output while the process queue stays busy", () =>
    Effect.gen(function* () {
      // Observe retained payloads, since delivery and bounded history alone cannot detect a leak.
      let readState: Effect.Effect<unknown> = Effect.void;
      const makeRef = vi.mocked(SynchronizedRef.make).getMockImplementation()!;
      using _capture = vi.spyOn(SynchronizedRef, "make").mockImplementation(<A>(value: A) =>
        makeRef(value).pipe(
          Effect.tap((ref) =>
            Effect.sync(() => {
              if (typeof value === "object" && value !== null && "sessions" in value) {
                readState = SynchronizedRef.get(ref);
              }
            }),
          ),
        ),
      );
      const { manager, ptyAdapter } = yield* createManager(5, { historyByteLimit: 1024 });
      yield* manager.open(openInput());
      const process = ptyAdapter.processes[0]!;
      const entered = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const measured = yield* Deferred.make<void>();
      const finish = yield* Deferred.make<void>();
      const drained = yield* Deferred.make<void>();
      yield* Effect.addFinalizer(() => Deferred.succeed(finish, undefined));
      yield* Effect.addFinalizer(() => Deferred.succeed(release, undefined));
      const chunkBytes = 64 * 1024;
      const chunkCount = 256;
      let delivered = 0;
      const unsubscribe = yield* manager.subscribe((event) =>
        Effect.gen(function* () {
          if (event.type !== "output") return;
          delivered += 1;
          expect(event.data).toBe(
            delivered === 1
              ? "start"
              : (delivered === 2
                  ? "queued-a"
                  : delivered === 3
                    ? "queued-b"
                    : `${delivered - 3}`
                ).padEnd(chunkBytes, "x"),
          );
          if (delivered === 1) {
            yield* Deferred.succeed(entered, undefined);
            yield* Deferred.await(release);
          }
          if (delivered === chunkCount) {
            yield* Deferred.succeed(measured, undefined);
            yield* Deferred.await(finish);
          } else if (delivered < chunkCount) {
            process.emitData(`${delivered}`.padEnd(chunkBytes, "x"));
          } else if (delivered === chunkCount + 2) {
            yield* Deferred.succeed(drained, undefined);
          }
        }),
      );
      yield* Effect.addFinalizer(() => Effect.sync(unsubscribe));
      process.emitData("start");
      yield* Deferred.await(entered);
      process.emitData("queued-a".padEnd(chunkBytes, "x"));
      process.emitData("queued-b".padEnd(chunkBytes, "x"));
      yield* Deferred.succeed(release, undefined);
      yield* Deferred.await(measured);

      const state = (yield* readState) as {
        sessions: ReadonlyMap<
          string,
          { pendingProcessEvents: ReadonlyArray<{ data?: string } | undefined> }
        >;
      };
      const retained = [...state.sessions.values()].flatMap(
        (session) => session.pendingProcessEvents,
      );
      const retainedBytes = retained.reduce(
        (bytes, event) => bytes + (event?.data?.length ?? 0),
        0,
      );
      expect(delivered).toBe(chunkCount);
      expect(retainedBytes).toBeLessThanOrEqual(2 * chunkBytes);
      expect(retained.length).toBeLessThanOrEqual(4);
      yield* Deferred.succeed(finish, undefined);
      yield* Deferred.await(drained);
    }),
  );

  it.effect("strips replayable CSI, DCS and OSC traffic while preserving setters", () =>
    Effect.gen(function* () {
      const { manager, ptyAdapter } = yield* createManager();
      yield* manager.open(openInput());
      const process = ptyAdapter.processes[0];
      expect(process).toBeDefined();
      if (!process) return;

      process.emitData("prompt ");
      process.emitData("\u001b[?2026$p\u001b[?2026;2$y\u001b[>q\u001b[?u\u001b[?31u");
      process.emitData("\u001b[=c\u001b[=0c\u001bZ");
      process.emitData("\u001bP$q m\u001b\\\u001bP1$r0m\u001b\\");
      process.emitData("\u001bP+q544e\u001b\\\u001bP1+r544e=1b\u001b\\");
      // BEL is DCS payload, not a terminator: only ST ends the string.
      process.emitData("\u001bP$qm\u0007hidden\u001b\\\u001bP+q544e\u0007hidden\u001b\\");
      process.emitData('\u001b[!p\u001b["p\u001b[4 q\u001b[u');
      process.emitData("\u001b]11;rgb:44/55/66\u0007\u001b]12;rgb:A/BC/def\u001b\\");
      process.emitData("\u001b]11;rgb:ffff/ffff/ffff\u0007\u001b]10;rgb:1/2/3\n;?\u0007");
      // Ghostty sets a colour beside a query, skips an LF, an empty field and a last index with no
      // colour in an OSC, and runs an OSC that CAN ends or that the next ESC cuts short.
      process.emitData("\u001b]4;1;red;2;?\u0007\u001b]0;t\u001b]\n4;1;?;;2;?;3\u0018\u001b]4;3;?");
      process.emitData("\u001b]0;x\u001b\u001b[?2026$p");
      // A long setter split across chunks is kept whole.
      process.emitData(`\u001b[${"0".repeat(5000)}`);
      process.emitData("31mX");
      process.emitData("done\n");

      yield* manager.close({ threadId: "thread-1" });

      const reopened = yield* manager.open(openInput());
      expect(
        reopened.history.startsWith(
          'prompt \u001b[!p\u001b["p\u001b[4 q\u001b[u' +
            "\u001b]11;rgb:44/55/66\u0007\u001b]12;rgb:A/BC/def\u001b\\" +
            "\u001b]4;1;red;2;?\u0007\u001b]0;t\u001b\\\u001b]4;3;?\u001b]0;x\u001b" +
            `\u001b[${"0".repeat(5000)}31mXdone\n`,
        ),
      ).toBe(true);
    }),
  );

  // Ghostty aborts a CSI at a non-ASCII code point and prints it and what follows.
  it.effect("keeps a CSI interrupted by non-ASCII text in history", () =>
    Effect.gen(function* () {
      const { manager, ptyAdapter } = yield* createManager();
      yield* manager.open(openInput());
      requirePresent(ptyAdapter.processes[0]).emitData("A\u001b[界nB");
      yield* manager.close({ threadId: "thread-1" });

      const reopened = yield* manager.open(openInput());
      expect(reopened.history.split("\u001b[?1049h")[0]).toBe("A\u001b[界nB");
    }),
  );

  it.effect("handles CSI and DCS query sequences split across output chunks", () =>
    Effect.gen(function* () {
      const { manager, ptyAdapter } = yield* createManager();
      yield* manager.open(openInput());
      const process = ptyAdapter.processes[0];
      expect(process).toBeDefined();
      if (!process) return;

      process.emitData("before ");
      process.emitData("\u001b[?2026$");
      process.emitData("pafter ");
      process.emitData("\u001bP$q ");
      process.emitData("m\u001b");
      process.emitData("\\after ");
      process.emitData("\u001b[?3");
      process.emitData("1uafter ");
      process.emitData("\u001bP+q544e");
      process.emitData("\u001b\\after\n");

      yield* manager.close({ threadId: "thread-1" });

      const reopened = yield* manager.open(openInput());
      assert.equal(reopened.history, "before after after after after\n");
    }),
  );

  it.effect("preserves large chunked OSC 52 and DCS strings across reopen", () =>
    Effect.gen(function* () {
      const { manager, ptyAdapter, logsDir } = yield* createManager();
      yield* manager.open(openInput());
      const process = ptyAdapter.processes[0]!;
      const outputSeen = yield* Deferred.make<void>();
      const unsubscribe = yield* manager.subscribe((event) =>
        event.type === "output" && event.data === "done\n"
          ? Deferred.succeed(outputSeen, undefined).pipe(Effect.asVoid)
          : Effect.void,
      );
      yield* Effect.addFinalizer(() => Effect.sync(unsubscribe));
      const sequences = [
        { prefix: `\u001b]52;c;${"YWJj".repeat(16_384)}\u001b`, terminator: "\\" },
        { prefix: `\u001bPq${"?".repeat(65_536)}`, terminator: "\u001b\\" },
      ];
      const stripped = "\u001b]11;?\u0007\u001bP$q m\u001b\\";
      const preserved = "\u001b[31m\u001b]52;c;YWJj\u0007";
      const expected =
        sequences.map(({ prefix, terminator }) => prefix + terminator + preserved).join("") +
        "done\n";

      // Counts reads of strings larger than one emitted chunk, so rescanning the
      // pending prefix on every chunk shows up as quadratic work.
      const charCodeAt = String.prototype.charCodeAt;
      let largeStringReads = 0;
      yield* Effect.gen(function* () {
        // eslint-disable-next-line no-extend-native -- Count reads without retaining millions of spy call records.
        String.prototype.charCodeAt = function (this: string, index: number) {
          if (this.length > 4_096) largeStringReads += 1;
          return charCodeAt.call(this, index);
        };
        for (const { prefix, terminator } of sequences) {
          for (let offset = 0; offset < prefix.length; offset += 4_096) {
            process.emitData(prefix.slice(offset, offset + 4_096));
          }
          process.emitData(terminator + stripped + preserved);
        }
        process.emitData("done\n");
        yield* Deferred.await(outputSeen);
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            // eslint-disable-next-line no-extend-native -- Restore the counting hook even when the test fails.
            String.prototype.charCodeAt = charCodeAt;
          }),
        ),
      );
      yield* manager.close({ threadId: "thread-1" });

      expect(largeStringReads).toBeLessThan(2 * expected.length);
      expect(yield* readFileString(yield* historyLogPath(logsDir))).toBe(expected);
      expect((yield* manager.open(openInput())).history.startsWith(expected)).toBe(true);
    }),
  );

  it.effect.each([
    {
      label: "subagent",
      threadId:
        "thread:provider:claudeAgent:native-thread:provider-thread%3Aprovider%3AclaudeAgent%3Anative-thread%3Apending%253Arun%253Athread%253A9175fb53-52d7-4d4d-9be7-25a76cf84b91%253Aordinal%253A7%3Aad899ae84c7a131b0",
    },
    // Also too long for the legacy `<sanitized id>.log` lookup.
    { label: "300-character", threadId: "x".repeat(300) },
  ])("persists history for a $label thread id too long to encode into a filename", ({ threadId }) =>
    Effect.gen(function* () {
      const terminalId = "t".repeat(128);
      const { manager, ptyAdapter, logsDir } = yield* createManager();
      const fs = yield* FileSystem.FileSystem;
      yield* manager.open(openInput({ threadId }));
      yield* manager.open(openInput({ threadId, terminalId }));
      ptyAdapter.processes[0]!.emitData("default\n");
      ptyAdapter.processes[1]!.emitData("long\n");
      yield* manager.close({ threadId });

      expect((yield* manager.open(openInput({ threadId }))).history).toBe("default\n");
      expect((yield* manager.open(openInput({ threadId, terminalId }))).history).toBe("long\n");

      yield* manager.close({ threadId, deleteHistory: true });
      expect(yield* fs.readDirectory(logsDir)).toEqual([]);
    }),
  );

  it.effect("keeps a startup failure in the snapshot every later attachment receives", () =>
    Effect.gen(function* () {
      const { manager, ptyAdapter } = yield* createManager();
      ptyAdapter.spawnFailures.push(new Error("forkpty(3) failed."));
      const startupFailure = {
        type: "snapshot",
        snapshot: {
          status: "error",
          error: expect.stringContaining("Failed to spawn PTY process"),
        },
      };
      const record = (events: TerminalAttachStreamEvent[]) => (event: TerminalAttachStreamEvent) =>
        Effect.sync(() => events.push(event));

      const creating: TerminalAttachStreamEvent[] = [];
      (yield* manager.attachStream(openInput(), record(creating)))();
      const resumed: TerminalAttachStreamEvent[] = [];
      (yield* manager.attachStream({ ...openInput(), resume: true }, record(resumed)))();
      const observed: TerminalAttachStreamEvent[] = [];
      (yield* manager.observeStream(
        { threadId: "thread-1", terminalId: DEFAULT_TERMINAL_ID },
        record(observed),
      ))();
      expect([creating, resumed, observed]).toMatchObject([
        [startupFailure],
        [startupFailure],
        [startupFailure],
      ]);

      const restarted = yield* manager.open(openInput());
      expect(restarted.status).toBe("running");
      expect(restarted).not.toHaveProperty("error");
    }),
  );

  it.effect("retries with fallback shells when preferred shell spawn fails", () =>
    Effect.gen(function* () {
      const platform = yield* HostProcess.Platform;
      const missingShell =
        platform === "win32" ? "C:\\definitely\\missing-shell.exe" : "/definitely/missing-shell -l";
      const { manager, ptyAdapter } = yield* createManager(5, {
        shellResolver: () => missingShell,
      });
      ptyAdapter.spawnFailures.push(new Error("posix_spawnp failed."));

      const snapshot = yield* manager.open(openInput());

      assert.equal(snapshot.status, "running");
      expect(ptyAdapter.spawnInputs.length).toBeGreaterThanOrEqual(2);
      expect(ptyAdapter.spawnInputs[0]?.shell).toBe(
        platform === "win32" ? missingShell : "/definitely/missing-shell",
      );

      if (platform === "win32") {
        expect(
          ptyAdapter.spawnInputs.some(
            (input) =>
              input.shell === "pwsh.exe" ||
              input.shell === "powershell.exe" ||
              input.shell === "cmd.exe",
          ),
        ).toBe(true);
      } else {
        expect(
          ptyAdapter.spawnInputs
            .slice(1)
            .some((input) => input.shell !== "/definitely/missing-shell"),
        ).toBe(true);
      }
    }),
  );

  it.effect.each([
    { platform: "win32", shell: String.raw`C:\Program Files\Git\bin\bash.exe` },
    { platform: "linux", shell: "/opt/custom shell/bin/bash" },
  ] as const)("prefers the configured terminal shell on $platform: $shell", ({ platform, shell }) =>
    Effect.gen(function* () {
      const { manager, ptyAdapter } = yield* createManager(5, {
        env: { COCODE_TERMINAL_SHELL: ` ${shell} `, SHELL: "/bin/zsh" },
      }).pipe(Effect.provide(layerWithHostPlatform(platform)));

      yield* manager.open(openInput());

      expect(ptyAdapter.spawnInputs[0]?.shell).toBe(shell);
    }),
  );

  // POSIX exec failures are asynchronous in node-pty; ConPTY has a separate readiness protocol.
  it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "resolves configured shells and falls back from invalid paths with the real PTY adapter",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "cocode-real-shell-" });
        const nonExecutable = path.join(baseDir, "not-executable");
        yield* fs.writeFileString(nonExecutable, "#!/bin/sh\nexit 0\n");
        yield* fs.chmod(nonExecutable, 0o644);
        const ptyAdapter = yield* PtyAdapter.PtyAdapter.pipe(Effect.provide(NodePtyAdapter.layer));
        const toolsDir = path.join(baseDir, "tools");
        const customShell = path.join(toolsDir, "custom-shell");
        yield* fs.makeDirectory(toolsDir);
        yield* fs.writeFileString(customShell, "#!/bin/sh\nexec /bin/sh\n");
        yield* fs.chmod(customShell, 0o755);
        const spacedDir = path.join(baseDir, "shells ");
        const spacedShell = path.join(spacedDir, "custom-shell");
        yield* fs.makeDirectory(spacedDir);
        yield* fs.writeFileString(spacedShell, "#!/bin/sh\nexec /bin/sh\n");
        yield* fs.chmod(spacedShell, 0o755);
        for (const { shell, searchPath, cwd, expectedShell } of [
          { shell: path.join(baseDir, "missing"), searchPath: "/bin", expectedShell: "/bin/sh" },
          { shell: nonExecutable, searchPath: "/bin", expectedShell: "/bin/sh" },
          { shell: "custom-shell", searchPath: "./tools", expectedShell: customShell },
          { shell: "custom-shell", searchPath: toolsDir, expectedShell: customShell },
          { shell: "custom-shell", searchPath: '"./tools"', expectedShell: customShell },
          { shell: "custom-shell", searchPath: ":/bin", cwd: toolsDir, expectedShell: customShell },
          { shell: "custom-shell", searchPath: `${spacedDir}:/bin`, expectedShell: spacedShell },
        ] satisfies ReadonlyArray<{
          shell: string;
          searchPath: string;
          cwd?: string;
          expectedShell: string;
        }>) {
          const spawnedShells: string[] = [];
          const manager = yield* TerminalManager.makeWithOptions({
            logsDir: path.join(baseDir, "logs"),
            ptyAdapter: {
              spawn: (input) => {
                spawnedShells.push(input.shell);
                return ptyAdapter.spawn(input);
              },
            },
            shellResolver: () => "/bin/sh",
            env: { ...process.env, COCODE_TERMINAL_SHELL: shell, PATH: searchPath },
          });
          const snapshot = yield* manager.open(openInput({ cwd: cwd ?? baseDir }));
          expect(spawnedShells).toEqual([expectedShell]);
          expect(snapshot.status).toBe("running");
          yield* manager.close({ threadId: "thread-1" });
        }
      }),
  );

  it.effect("preserves Windows Path casing when appending managed ACP binaries", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const cacheDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "cocode-terminal-acp-path-",
      });
      const installBin = path.join(
        cacheDir,
        "tools",
        "example-agent",
        "1.2.3",
        "windows-x86_64",
        "bin",
      );
      yield* fileSystem.makeDirectory(installBin, { recursive: true });
      yield* fileSystem.makeDirectory(path.join(cacheDir, "acp-registry"), { recursive: true });
      yield* fileSystem.writeFileString(
        path.join(cacheDir, "acp-registry", "registry.json"),
        encodeUnknownJson({
          version: "1.0.0",
          agents: [
            {
              id: "example-agent",
              name: "Example Agent",
              version: "1.2.3",
              description: "ACP Registry test agent",
              distribution: {
                binary: {
                  "windows-x86_64": {
                    archive: "https://registry.test/example-agent.zip",
                    cmd: "bin/example-agent.exe",
                  },
                },
              },
            },
          ],
        }),
      );
      const { manager, ptyAdapter } = yield* createManager(5, {
        managedBinaryCacheDir: cacheDir,
        managedBinaryToolsDir: path.join(cacheDir, "tools"),
        env: {
          ComSpec: "C:\\Windows\\System32\\cmd.exe",
          Path: "C:\\Windows\\System32",
          SystemRoot: "C:\\Windows",
        },
      }).pipe(
        Effect.provide(
          Layer.merge(
            layerWithHostPlatform("win32"),
            Layer.succeed(HostProcess.Architecture, "x64"),
          ),
        ),
      );

      yield* manager.open(openInput());

      const spawnEnv = ptyAdapter.spawnInputs[0]?.env;
      expect(spawnEnv?.PATH).toBeUndefined();
      expect(spawnEnv?.Path).toBe(`C:\\Windows\\System32;${installBin}`);
    }),
  );

  it.effect("falls back to built-in PowerShell by absolute path on Windows", () =>
    Effect.gen(function* () {
      const ptyAdapter = new FakePtyAdapter();
      const { manager } = yield* createManager(5, {
        ptyAdapter,
        env: {
          COCODE_TERMINAL_SHELL: "C:\\missing\\custom-shell.exe",
          ComSpec: "C:\\Windows\\System32\\cmd.exe",
          PATH: "C:\\Windows\\System32",
          SystemRoot: "C:\\Windows",
        },
      }).pipe(Effect.provide(layerWithHostPlatform("win32")));
      ptyAdapter.spawnFailures.push(
        new Error("spawn custom-shell.exe ENOENT"),
        new Error("spawn pwsh.exe ENOENT"),
      );

      yield* manager.open(openInput());

      expect(ptyAdapter.spawnInputs.map((input) => input.shell)).toEqual([
        "C:\\missing\\custom-shell.exe",
        "pwsh.exe",
        "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
      ]);
      expect(ptyAdapter.spawnInputs[1]?.args).toEqual(POWERSHELL_ARGS);
      expect(ptyAdapter.spawnInputs[2]?.args).toEqual(POWERSHELL_ARGS);
    }),
  );

  it.effect("filters app runtime env variables from terminal sessions", () =>
    Effect.gen(function* () {
      const { manager, ptyAdapter } = yield* createManager(5, {
        env: {
          PORT: "5173",
          COCODE_PORT: "3773",
          COCODE_THREAD_ID: "server-thread",
          VITE_DEV_SERVER_URL: "http://localhost:5173",
          TEST_TERMINAL_KEEP: "keep-me",
          TMUX: "/tmp/tmux-1000/default,1234,0",
          TMUX_PANE: "%3",
          ZELLIJ_SESSION_NAME: "work",
          ZELLIJ_CONFIG_DIR: "/home/user/.config/zellij",
        },
      });
      yield* manager.open(openInput());
      yield* manager.open(
        openInput({
          terminalId: "explicit",
          env: { TMUX_PANE: "%9", COCODE_THREAD_ID: "client-thread" },
        }),
      );
      const spawnInput = ptyAdapter.spawnInputs[0];
      expect(spawnInput).toBeDefined();
      if (!spawnInput) return;

      expect(spawnInput.env.PORT).toBeUndefined();
      expect(spawnInput.env.COCODE_PORT).toBeUndefined();
      expect(spawnInput.env.COCODE_THREAD_ID).toBe("thread-1");
      expect(ptyAdapter.spawnInputs[1]?.env.COCODE_THREAD_ID).toBe("thread-1");
      expect(spawnInput.env.VITE_DEV_SERVER_URL).toBeUndefined();
      expect(spawnInput.env.TEST_TERMINAL_KEEP).toBe("keep-me");
      expect(spawnInput.env.TMUX).toBeUndefined();
      expect(spawnInput.env.TMUX_PANE).toBeUndefined();
      expect(spawnInput.env.ZELLIJ_SESSION_NAME).toBeUndefined();
      expect(spawnInput.env.ZELLIJ_CONFIG_DIR).toBe("/home/user/.config/zellij");
      expect(ptyAdapter.spawnInputs[1]?.env.TMUX_PANE).toBe("%9");
    }),
  );

  it.effect(
    "[control:sync-shell-state-52317] gives terminal shells a UTF-8 character locale when the server has none",
    () =>
      Effect.gen(function* () {
        const { manager, ptyAdapter } = yield* createManager(5, {
          env: { PATH: "/usr/bin:/bin", TEST_TERMINAL_KEEP: "keep-me" },
        });
        yield* manager.open(openInput());
        const env = ptyAdapter.spawnInputs[0]?.env;
        const characterLocale = env?.LC_ALL || env?.LC_CTYPE || env?.LANG;
        expect(characterLocale).toBe("en_US.UTF-8");
      }).pipe(Effect.provide(layerWithHostPlatform("darwin"))),
  );

  it.effect("strips AppImage runtime env from terminal sessions", () =>
    Effect.gen(function* () {
      const appDir = "/tmp/.mount_CoCodeabc123";
      const { manager, ptyAdapter } = yield* createManager(5, {
        env: {
          APPIMAGE: "/home/user/CoCode.AppImage",
          APPDIR: appDir,
          ARGV0: "/home/user/CoCode.AppImage",
          OWD: "/home/user/project",
          PATH: `${appDir}/usr/bin:${appDir}:/usr/local/bin:/usr/bin:/bin`,
          LD_LIBRARY_PATH: `${appDir}/usr/lib:/home/user/.local/lib`,
          XDG_DATA_DIRS: `${appDir}/usr/share:/usr/local/share:/usr/share`,
          GSETTINGS_SCHEMA_DIR: `${appDir}/usr/share/glib-2.0/schemas`,
          TEST_TERMINAL_KEEP: "keep-me",
        },
      });
      yield* manager.open(openInput());
      const spawnInput = ptyAdapter.spawnInputs[0];
      expect(spawnInput).toBeDefined();
      if (!spawnInput) return;

      expect(spawnInput.env.APPIMAGE).toBeUndefined();
      expect(spawnInput.env.APPDIR).toBeUndefined();
      expect(spawnInput.env.ARGV0).toBeUndefined();
      expect(spawnInput.env.OWD).toBeUndefined();
      expect(spawnInput.env.PATH).toBe("/usr/local/bin:/usr/bin:/bin");
      expect(spawnInput.env.LD_LIBRARY_PATH).toBe("/home/user/.local/lib");
      expect(spawnInput.env.XDG_DATA_DIRS).toBe("/usr/local/share:/usr/share");
      expect(spawnInput.env.GSETTINGS_SCHEMA_DIR).toBeUndefined();
      expect(spawnInput.env.TEST_TERMINAL_KEEP).toBe("keep-me");
    }),
  );

  it.effect("resolves a provider instance environment before spawning", () =>
    Effect.gen(function* () {
      const providerInstanceId = ProviderInstanceId.make("codex_work");
      const { manager, ptyAdapter } = yield* createManager(5, {
        env: { COCODE_SECRET: "server-only" },
        resolveProviderInstanceEnvironment: (requestedId, env) =>
          Effect.succeed({
            ...env,
            PROVIDER_SECRET: requestedId === providerInstanceId ? "secret-value" : "wrong",
            CODEX_HOME: "/accounts/codex-work",
          }),
      });

      const snapshot = yield* manager.open(
        openInput({ providerInstanceId, env: { CLIENT_FLAG: "1" } }),
      );

      expect(ptyAdapter.spawnInputs[0]?.env.PROVIDER_SECRET).toBe("secret-value");
      expect(ptyAdapter.spawnInputs[0]?.env.CODEX_HOME).toBe("/accounts/codex-work");
      expect(ptyAdapter.spawnInputs[0]?.env.CLIENT_FLAG).toBe("1");
      expect(ptyAdapter.spawnInputs[0]?.env.COCODE_SECRET).toBeUndefined();
      expect(snapshot).not.toHaveProperty("env");
      expect(snapshot).not.toHaveProperty("providerInstanceId");
    }),
  );

  it.effect("fails closed when a provider instance is missing", () =>
    Effect.gen(function* () {
      const providerInstanceId = ProviderInstanceId.make("deleted_instance");
      const { manager, ptyAdapter } = yield* createManager(5, {
        resolveProviderInstanceEnvironment: (requestedId) =>
          Effect.fail(
            new TerminalProviderInstanceNotFoundError({
              providerInstanceId: ProviderInstanceId.make(requestedId),
            }),
          ),
      });

      const error = yield* manager.open(openInput({ providerInstanceId })).pipe(Effect.flip);

      assert.deepStrictEqual(
        error,
        new TerminalProviderInstanceNotFoundError({ providerInstanceId }),
      );
      expect(ptyAdapter.spawnInputs).toHaveLength(0);
    }),
  );

  it.effect.each([
    {
      name: "Codex home",
      driver: "codex",
      variable: "CODEX_HOME",
      config: { homePath: "/configured/codex" },
      expectedHome: "/configured/codex",
    },
    {
      name: "Codex shadow home",
      driver: "codex",
      variable: "CODEX_HOME",
      config: { homePath: "/configured/codex", shadowHomePath: "/configured/codex-shadow" },
      expectedHome: "/configured/codex-shadow",
    },
    {
      name: "Claude home",
      driver: "claudeAgent",
      variable: "CLAUDE_CONFIG_DIR",
      config: { homePath: "/configured/claude" },
      expectedHome: "/configured/claude",
    },
  ])("prefers $name over the instance environment", ({ driver, variable, config, expectedHome }) =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const serverSettings = yield* ServerSettings.ServerSettingsService;
      const environment = yield* TerminalManager.resolveProviderInstanceTerminalEnvironment({
        deriveProviderInstanceConfigMap,
        serverSettings,
        path,
        rawProviderInstanceId: "configured_home",
        env: undefined,
      });

      expect(environment[variable]).toBe(path.resolve(expectedHome));
    }).pipe(
      Effect.provide(
        ServerSettings.layerTest({
          providerInstances: {
            [ProviderInstanceId.make("configured_home")]: {
              driver: ProviderDriverKind.make(driver),
              environment: [{ name: variable, value: "~/.environment-account", sensitive: false }],
              config,
            },
          },
        }),
      ),
    ),
  );

  it.effect("restarts a running terminal when the resolved provider environment changes", () =>
    Effect.gen(function* () {
      const providerInstanceId = ProviderInstanceId.make("codex_work");
      let providerSecret = "first-secret";
      const { manager, ptyAdapter } = yield* createManager(5, {
        resolveProviderInstanceEnvironment: () =>
          Effect.succeed({ PROVIDER_SECRET: providerSecret }),
      });

      yield* manager.open(openInput({ providerInstanceId }));
      providerSecret = "second-secret";
      yield* manager.open(openInput({ providerInstanceId }));

      expect(ptyAdapter.processes[0]?.killed).toBe(true);
      expect(ptyAdapter.spawnInputs).toHaveLength(2);
      expect(ptyAdapter.spawnInputs[1]?.env.PROVIDER_SECRET).toBe("second-secret");
    }),
  );

  it.effect("force-kills a closed terminal that ignores SIGTERM when the manager shuts down", () =>
    Effect.gen(function* () {
      const scope = yield* Scope.make();
      const { manager, ptyAdapter } = yield* createManager(5, {
        processKillGraceMs: 1_000,
      }).pipe(Effect.provideService(Scope.Scope, scope));
      yield* manager.open(openInput());
      const process = ptyAdapter.processes[0]!;
      const sigterm = yield* Deferred.make<void>();
      process.onKill = (signal) => {
        if (signal === "SIGTERM") Deferred.doneUnsafe(sigterm, Effect.void);
      };
      yield* manager.close({ threadId: "thread-1" });
      yield* Deferred.await(sigterm);

      const shutdown = yield* Scope.close(scope, Exit.void).pipe(Effect.forkChild);
      yield* TestClock.adjust("1 second");
      yield* Fiber.join(shutdown);

      const platform = yield* HostProcess.Platform;
      expect(process.killSignals).toEqual(
        platform === "win32" ? ["SIGTERM", "SIGKILL"] : ["SIGHUP", "SIGTERM", "SIGKILL"],
      );
      expect(process.exitListenerCount).toBe(0);
    }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect("attaches to a running provider terminal without resolving the provider again", () =>
    Effect.gen(function* () {
      const providerInstanceId = ProviderInstanceId.make("codex_work");
      let providerAvailable = true;
      const { manager, ptyAdapter } = yield* createManager(5, {
        resolveProviderInstanceEnvironment: (requestedId) =>
          providerAvailable
            ? Effect.succeed({ PROVIDER_SECRET: "secret-value" })
            : Effect.fail(
                new TerminalProviderInstanceNotFoundError({
                  providerInstanceId: ProviderInstanceId.make(requestedId),
                }),
              ),
      });
      yield* manager.open(openInput({ providerInstanceId }));
      providerAvailable = false;
      const events: TerminalAttachStreamEvent[] = [];

      const unsubscribe = yield* manager.attachStream(
        { ...openInput({ providerInstanceId }), restartIfNotRunning: true },
        (event) => Effect.sync(() => events.push(event)),
      );
      unsubscribe();

      expect(events[0]?.type).toBe("snapshot");
      expect(ptyAdapter.spawnInputs).toHaveLength(1);
      expect(ptyAdapter.processes[0]?.killed).toBe(false);
    }),
  );

  it.effect("starts bash as a login shell on macOS and Windows", () =>
    Effect.gen(function* () {
      for (const [platform, shell, args] of [
        ["darwin", "/bin/bash", ["-l"]],
        ["darwin", "/opt/homebrew/bin/bash", ["-l"]],
        ["linux", "/bin/bash", undefined],
        ["win32", "C:\\Program Files\\Git\\bin\\bash.exe", ["--login", "-i"]],
        ["win32", "C:/Program Files/Git/bin/bash.exe", ["--login", "-i"]],
        ["darwin", "/bin/zsh", ["-o", "nopromptsp"]],
        ["linux", "/bin/zsh", ["-o", "nopromptsp"]],
        ["linux", "/opt/team\\zsh", undefined],
        ["win32", "pwsh.exe", POWERSHELL_ARGS],
      ] as const) {
        const { manager, ptyAdapter } = yield* createManager(5, {
          shellResolver: () => shell,
        }).pipe(Effect.provide(layerWithHostPlatform(platform)));
        yield* manager.open(openInput());
        expect.soft(ptyAdapter.spawnInputs[0]?.args, `${platform} ${shell}`).toEqual(args);
      }
    }),
  );

  it.effect("finishes shell startup when its creating attachment is cancelled", () =>
    Effect.gen(function* () {
      const ptyAdapter = new GatedPtyAdapter();
      const { manager } = yield* createManager(5, { ptyAdapter });
      const input = openInput();
      const gate = {
        spawning: yield* Deferred.make<void>(),
        release: yield* Deferred.make<void>(),
      };
      ptyAdapter.gate = gate;
      const consumer = yield* Stream.runDrain(
        terminalOutputStream(
          (listener, registerCleanup) => manager.attachStream(input, listener, registerCleanup),
          (listener, registerCleanup) => manager.resyncStream(input, listener, registerCleanup),
        ),
      ).pipe(Effect.forkChild({ startImmediately: true }));
      yield* Deferred.await(gate.spawning);
      const cancelled = yield* Fiber.interrupt(consumer).pipe(
        Effect.forkChild({ startImmediately: true }),
      );
      yield* Deferred.succeed(gate.release, undefined);
      yield* Fiber.join(cancelled);

      const snapshots: TerminalAttachStreamEvent[] = [];
      const stop = yield* manager.attachStream(input, (event) =>
        Effect.sync(() => {
          snapshots.push(event);
        }),
      );
      stop();
      expect(snapshots).toMatchObject([
        { type: "snapshot", snapshot: { status: "running", pid: ptyAdapter.processes[0]?.pid } },
      ]);
      expect(ptyAdapter.processes).toHaveLength(1);
    }),
  );

  it.effect("resyncs bounded history and follows close/reopen across a stalled stream", () =>
    Effect.gen(function* () {
      const ptyAdapter = new GatedPtyAdapter();
      const historyByteLimit = 64 * 1024;
      const { manager } = yield* createManager(5, { ptyAdapter, historyByteLimit });
      const input = openInput();
      const pull = yield* Stream.toPull(
        terminalOutputStream(
          (listener, registerCleanup) => manager.attachStream(input, listener, registerCleanup),
          (listener, registerCleanup) => manager.resyncStream(input, listener, registerCleanup),
        ),
      );
      expect(yield* pull).toMatchObject([{ type: "snapshot", snapshot: { history: "" } }]);
      const process = ptyAdapter.processes[0]!;
      yield* publishPastOutputBudget(manager, process);

      const resumed = yield* pull;
      expect(resumed).toHaveLength(1);
      expect(resumed[0]?.type).toBe("snapshot");
      if (resumed[0]?.type !== "snapshot") throw new Error("Expected a recovery snapshot");
      expect(Buffer.byteLength(resumed[0].snapshot.history)).toBeLessThanOrEqual(historyByteLimit);
      expect(resumed[0].snapshot.history.endsWith("last\n")).toBe(true);
      process.emitData("after recovery\n");
      expect(yield* pull).toMatchObject([{ type: "output", data: "after recovery\n" }]);
      expect(ptyAdapter.spawnInputs).toHaveLength(1);

      yield* publishPastOutputBudget(manager, process);
      yield* manager.close(input);
      expect(yield* pull).toEqual([
        { type: "closed", threadId: input.threadId, terminalId: input.terminalId },
      ]);
      expect(ptyAdapter.spawnInputs).toHaveLength(1);
      yield* manager.open(input);
      expect(yield* pull).toMatchObject([
        { type: "snapshot", snapshot: { status: "running", pid: ptyAdapter.processes[1]!.pid } },
      ]);
      const reopenedProcess = ptyAdapter.processes[1]!;
      reopenedProcess.emitData("after reopen\n");
      expect(yield* pull).toMatchObject([{ type: "output", data: "after reopen\n" }]);

      yield* publishPastOutputBudget(manager, reopenedProcess);
      // Queue close/reopen ahead of recovery while another spawn owns the thread lock.
      const gate = {
        spawning: yield* Deferred.make<void>(),
        release: yield* Deferred.make<void>(),
      };
      ptyAdapter.gate = gate;
      const holder = yield* manager
        .open(openInput({ terminalId: "other" }))
        .pipe(Effect.forkChild({ startImmediately: true }));
      yield* Deferred.await(gate.spawning);
      const closed = yield* manager.close(input).pipe(Effect.forkChild({ startImmediately: true }));
      const reopened = yield* manager
        .open(input)
        .pipe(Effect.forkChild({ startImmediately: true }));
      const recovery = yield* pull.pipe(Effect.forkChild({ startImmediately: true }));
      reopenedProcess.emitData("old session\n");
      yield* Deferred.succeed(gate.release, undefined);
      yield* Fiber.join(holder);
      yield* Fiber.join(closed);
      yield* Fiber.join(reopened);

      const batch = yield* Fiber.join(recovery);
      expect(batch).toHaveLength(1);
      expect(batch[0]).toMatchObject({
        type: "snapshot",
        snapshot: { status: "running", pid: ptyAdapter.processes.at(-1)!.pid },
      });
      ptyAdapter.processes.at(-1)!.emitData("new session only\n");
      expect(yield* pull).toMatchObject([{ type: "output", data: "new session only\n" }]);
      expect(ptyAdapter.spawnInputs).toHaveLength(4);
    }),
  );

  it.effect("sends bounded attach streams only the history the client retains", () =>
    Effect.gen(function* () {
      const { manager, ptyAdapter } = yield* createManager();
      const maxHistoryBytes = 9;
      yield* manager.open(openInput());
      const process = ptyAdapter.processes[0]!;
      const published = yield* Deferred.make<void>();
      const unsubscribe = yield* manager.subscribe((event) =>
        event.type === "output" && event.data === "yz\n"
          ? Deferred.succeed(published, undefined).pipe(Effect.asVoid)
          : Effect.void,
      );
      process.emitData("aaaa\nx名😀");
      process.emitData("yz\n");
      yield* Deferred.await(published);
      unsubscribe();

      const full = yield* Stream.toPull(manager.attachOutputStream(openInput(), "full"));
      const bounded = yield* Stream.toPull(
        manager.attachOutputStream({ ...openInput(), maxHistoryBytes }, "bounded"),
      );
      const expectRetained = Effect.fnUntraced(function* () {
        const [fullEvents, boundedEvents] = [yield* full, yield* bounded];
        const fullSnapshot = fullEvents.at(-1);
        if (fullSnapshot?.type !== "snapshot") throw new Error("Expected a full snapshot");
        expect(boundedEvents.at(-1)).toEqual({
          ...fullSnapshot,
          snapshot: {
            ...fullSnapshot.snapshot,
            history: retainedTerminalHistory(fullSnapshot.snapshot.history, maxHistoryBytes),
          },
        });
        return fullSnapshot.snapshot.history;
      });

      expect(yield* expectRetained()).toBe("aaaa\nx名😀yz\n");
      expect(retainedTerminalHistory("aaaa\nx名😀yz\n", maxHistoryBytes)).toBe("😀yz\n");
      process.emitData("after\n");
      expect(yield* full).toEqual(yield* bounded);

      yield* publishPastOutputBudget(manager, process);
      expect(yield* expectRetained()).toMatch(/last\n$/);

      process.emitExit({ exitCode: 0, signal: 0 });
      expect(yield* full).toEqual(yield* bounded);
      yield* manager.attachStream({ ...openInput(), restartIfNotRunning: true }, () => Effect.void);
      yield* expectRetained();
    }),
  );

  it.effect("observes terminal history and live output without changing the process", () =>
    Effect.gen(function* () {
      const { manager, ptyAdapter } = yield* createManager();
      const opened = yield* manager.open(openInput({ env: { OBSERVER_TEST: "original" } }));
      const process = requirePresent(ptyAdapter.processes[0]);
      const historyReceived = yield* Deferred.make<void>();
      const unsubscribeHistory = yield* manager.subscribe((event) =>
        event.type === "output"
          ? Deferred.succeed(historyReceived, undefined).pipe(Effect.asVoid)
          : Effect.void,
      );
      process.emitData("existing history\n");
      yield* Deferred.await(historyReceived);
      unsubscribeHistory();

      const observed = yield* Ref.make<ReadonlyArray<TerminalAttachStreamEvent>>([]);
      const liveReceived = yield* Deferred.make<void>();
      const unsubscribe = yield* manager.observeStream(
        { threadId: opened.threadId, terminalId: opened.terminalId, maxHistoryBytes: 8 },
        (event) =>
          Ref.update(observed, (events) => [...events, event]).pipe(
            Effect.andThen(
              event.type === "output"
                ? Deferred.succeed(liveReceived, undefined).pipe(Effect.asVoid)
                : Effect.void,
            ),
          ),
      );
      yield* Effect.addFinalizer(() => Effect.sync(unsubscribe));
      process.emitData("live output\n");
      yield* Deferred.await(liveReceived);

      expect(yield* Ref.get(observed)).toMatchObject([
        {
          type: "snapshot",
          snapshot: {
            cwd: opened.cwd,
            worktreePath: opened.worktreePath,
            pid: opened.pid,
            history: "history\n",
          },
        },
        { type: "output", data: "live output\n" },
      ]);
      expect(ptyAdapter.spawnInputs).toHaveLength(1);
      expect(ptyAdapter.spawnInputs[0]?.env.OBSERVER_TEST).toBe("original");
      expect(process.resizeCalls).toEqual([]);
      expect(process.writes).toEqual([]);
      expect(process.killSignals).toEqual([]);
    }),
  );

  it.effect("observes exited terminals without restarting and rejects missing sessions", () =>
    Effect.gen(function* () {
      const { manager, ptyAdapter } = yield* createManager();
      const missingEvents: TerminalAttachStreamEvent[] = [];
      const missing = yield* manager
        .observeStream({ threadId: "thread-1", terminalId: DEFAULT_TERMINAL_ID }, (event) =>
          Effect.sync(() => {
            missingEvents.push(event);
          }),
        )
        .pipe(Effect.flip);
      expect(missing._tag).toBe("TerminalSessionLookupError");
      expect(ptyAdapter.spawnInputs).toEqual([]);

      yield* manager.open(openInput());
      const process = requirePresent(ptyAdapter.processes[0]);
      const exited = yield* Deferred.make<void>();
      const unsubscribeExit = yield* manager.subscribe((event) =>
        event.type === "exited"
          ? Deferred.succeed(exited, undefined).pipe(Effect.asVoid)
          : Effect.void,
      );
      process.emitExit({ exitCode: 7, signal: 0 });
      yield* Deferred.await(exited);
      unsubscribeExit();

      const events: TerminalAttachStreamEvent[] = [];
      const unsubscribe = yield* manager.observeStream(
        { threadId: "thread-1", terminalId: DEFAULT_TERMINAL_ID },
        (event) =>
          Effect.sync(() => {
            events.push(event);
          }),
      );
      unsubscribe();
      expect(events).toMatchObject([
        { type: "snapshot", snapshot: { status: "exited", exitCode: 7, pid: null } },
      ]);
      expect(ptyAdapter.spawnInputs).toHaveLength(1);
      expect(process.resizeCalls).toEqual([]);
      expect(process.writes).toEqual([]);
      expect(process.killSignals).toEqual([]);
      expect(missingEvents).toEqual([]);
    }),
  );

  it.effect(
    "[control:sync-fix-48490-terminal] resumes one terminal and preserves pending query replay",
    () =>
      Effect.gen(function* () {
        const { manager, ptyAdapter } = yield* createManager();
        const input = {
          ...openInput({ terminalId: "term-resume" }),
          supportsIncrementalHistory: true,
        };
        yield* manager.open(input);
        const process = requirePresent(ptyAdapter.processes[0]);
        const emit = Effect.fn("ManagerTest.emit")(function* (data: string) {
          const seen = yield* Deferred.make<number>();
          const stop = yield* manager.subscribe((event) =>
            event.type === "output" && event.data === data
              ? Deferred.succeed(seen, requirePresent(event.sequence)).pipe(Effect.asVoid)
              : Effect.void,
          );
          process.emitData(data);
          return yield* Deferred.await(seen).pipe(Effect.ensuring(Effect.sync(stop)));
        });
        const read = Effect.fn("ManagerTest.attach")(function* (
          options: {
            sessionGeneration?: string;
            afterSequence?: number;
            maxHistoryBytes?: number;
          } = {},
          observe = false,
        ) {
          const events: TerminalAttachStreamEvent[] = [];
          const accept = (event: TerminalAttachStreamEvent) =>
            Effect.sync(() => {
              events.push(event);
            });
          const stop = yield* observe
            ? manager.observeStream({ ...input, ...options }, accept)
            : manager.attachStream({ ...input, ...options }, accept);
          stop();
          const event = events[0];
          if (event?.type !== "snapshot") throw new Error("Missing snapshot");
          return event.snapshot;
        });
        const before = "a".repeat(65536);
        const tail = "b".repeat(320);
        const afterSequence = yield* emit(before);
        const full = yield* read();
        expect(full.history).toBe(before);
        const sessionGeneration = requirePresent(full.sessionGeneration);
        const cursor = { sessionGeneration, afterSequence };
        expect(yield* read(cursor)).toMatchObject({ incremental: true, history: "" });
        const through = yield* emit(tail);
        for (const observe of [false, true]) {
          const next = yield* read(cursor, observe);
          expect(next).toMatchObject({
            incremental: true,
            sequence: through,
            history: tail,
            terminalId: input.terminalId,
          });
        }
        expect((yield* read()).history).toBe(before + tail);
        for (const bad of [
          { ...cursor, afterSequence: through + 1 },
          { ...cursor, sessionGeneration: "other" },
          { sessionGeneration },
          { afterSequence },
        ]) {
          const fallback = yield* read(bad);
          expect(fallback.incremental).toBeUndefined();
          expect(fallback.history).toBe(before + tail);
        }
        expect((yield* read({ ...cursor, maxHistoryBytes: 100 })).history).toBe(tail.slice(-100));
        const query = "\x1b[6n";
        yield* emit(query);
        const pull = yield* Stream.toPull(
          manager.attachOutputStream({ ...input, ...cursor }, "web"),
        );
        expect(yield* pull).toMatchObject([
          { type: "snapshot", snapshot: { history: tail, incremental: true } },
          { type: "output", data: query },
        ]);
        yield* manager.write(
          {
            threadId: input.threadId,
            terminalId: input.terminalId,
            reply: true,
            data: "\x1b[1;1R",
          },
          "web",
        );
        expect(process.writes).toEqual(["\x1b[1;1R"]);
        const again = yield* Stream.toPull(
          manager.attachOutputStream({ ...input, ...cursor }, "second"),
        );
        expect(yield* again).toMatchObject([{ type: "snapshot", snapshot: { history: tail } }]);
        const mid = yield* emit("\x1b[3");
        expect((yield* read(cursor)).incremental).toBeUndefined();
        yield* emit("1mred");
        expect((yield* read({ ...cursor, afterSequence: mid })).incremental).toBeUndefined();
        yield* manager.clear(input);
        const replacement = yield* read(cursor);
        expect(replacement.sessionGeneration).not.toBe(sessionGeneration);
        expect(replacement.incremental).toBeUndefined();
        expect(replacement.history).toBe("");
        yield* manager.open({ ...input, terminalId: "other" });
        expect(ptyAdapter.processes).toHaveLength(2);
        const other = yield* Stream.toPull(
          manager.attachOutputStream({ ...input, ...cursor, terminalId: "other" }, "other"),
        );
        expect(yield* other).toMatchObject([
          { type: "snapshot", snapshot: { terminalId: "other", history: "" } },
        ]);
      }),
  );

  it.effect(
    "[control:sync-fix-48490-legacy] keeps old clients on full snapshots without cursor fields",
    () =>
      Effect.gen(function* () {
        const { manager } = yield* createManager();
        const input = openInput({ terminalId: "term-legacy" });
        const opened = yield* manager.open(input);
        const events: TerminalAttachStreamEvent[] = [];
        const stop = yield* manager.attachStream(
          { ...input, supportsSnapshotSequenceState: true },
          (event) =>
            Effect.sync(() => {
              events.push(event);
            }),
        );
        stop();
        expect(events).toEqual([{ type: "snapshot", snapshot: opened }]);
        expect(opened).not.toHaveProperty("sessionGeneration");
        expect(opened).not.toHaveProperty("incremental");
      }),
  );
});
