// @effect-diagnostics nodeBuiltinImport:off -- relay native child handles and pipes between Node threads.
import * as NodeEvents from "node:events";
import type * as NodeChildProcess from "node:child_process";
import * as NodeStream from "node:stream";
import * as NodeWorkerThreads from "node:worker_threads";
import type { SpawnedChildProcess } from "@effect/platform-node-shared/NodeChildProcessSpawner";

const MAX_WORKERS = 4;
const MAX_IDLE_WORKERS = 1;

// Windows can inherit another thread's stdio handles during CreateProcess.
const windowsSpawnLock = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));

type ToWorker =
  | {
      readonly type: "spawn";
      readonly id: number;
      readonly command: string;
      readonly args: ReadonlyArray<string>;
      readonly options: Omit<NodeChildProcess.SpawnOptions, "signal">;
      readonly canceled: Int32Array<SharedArrayBuffer>;
    }
  | { readonly type: "write"; readonly id: number; readonly fd: number; readonly data: Uint8Array }
  | { readonly type: "end"; readonly id: number; readonly fd: number }
  | { readonly type: "flow"; readonly id: number; readonly fd: number; readonly paused: boolean }
  | { readonly type: "destroy"; readonly id: number; readonly fd: number }
  | { readonly type: "kill"; readonly id: number; readonly signal: NodeJS.Signals | number };

interface SerializedError {
  readonly message: string;
  readonly [key: string]: unknown;
}

type FromWorker =
  | { readonly type: "spawn"; readonly id: number; readonly pid: number | undefined }
  | { readonly type: "error"; readonly id: number; readonly error: SerializedError }
  | { readonly type: "data"; readonly id: number; readonly fd: number; readonly data: Uint8Array }
  | {
      readonly type: "written";
      readonly id: number;
      readonly fd: number;
      readonly error?: SerializedError;
    }
  | { readonly type: "eof"; readonly id: number; readonly fd: number }
  | { readonly type: "finished"; readonly id: number; readonly fd: number }
  | {
      readonly type: "stream-error";
      readonly id: number;
      readonly fd: number;
      readonly error: SerializedError;
    }
  | {
      readonly type: "exit";
      readonly id: number;
      readonly code: number | null;
      readonly signal: NodeJS.Signals | null;
    }
  | { readonly type: "close"; readonly id: number };

// Inline source also runs from a single-executable build.
const workerSource = `
const { parentPort, threadId, workerData } = require("node:worker_threads");
const { spawn } = require("node:child_process");
const lock = workerData?.lock;
const withLaunchLock = (launch) => {
  if (lock === undefined) return launch();
  for (let owner; (owner = Atomics.compareExchange(lock, 0, 0, threadId)) !== 0;) {
    Atomics.wait(lock, 0, owner);
  }
  try {
    return launch();
  } finally {
    Atomics.store(lock, 0, 0);
    Atomics.notify(lock, 0, 1);
  }
};
const children = new Map();
const post = (message, transfer) => parentPort.postMessage(message, transfer);
const serialize = (error) => {
  const out = { message: String(error && error.message) };
  for (const key of ["code", "errno", "syscall", "path", "spawnargs"]) {
    if (error && error[key] !== undefined) out[key] = error[key];
  }
  return out;
};
parentPort.on("message", (request) => {
  const { id } = request;
  if (request.type === "spawn") {
    let child;
    try {
      if (Atomics.load(request.canceled, 0) === 0) {
        child = withLaunchLock(() => {
          if (Atomics.load(request.canceled, 0) === 0) return spawn(request.command, request.args, request.options);
        });
      }
    } catch (error) {
      post({ type: "error", id, error: serialize(error) });
      return;
    }
    if (child === undefined) {
      post({ type: "error", id, error: { message: "Process launch canceled", code: "ABORT_ERR" } });
      return;
    }
    children.set(id, child);
    child.on("spawn", () => {
      if (Atomics.load(request.canceled, 0) !== 0) {
        if (request.options.detached && child.pid !== undefined && process.platform !== "win32") {
          try { process.kill(-child.pid, "SIGKILL"); } catch {}
        } else {
          child.kill("SIGKILL");
        }
      }
      post({ type: "spawn", id, pid: child.pid });
    });
    child.on("error", (error) => post({ type: "error", id, error: serialize(error) }));
    child.on("exit", (code, signal) => post({ type: "exit", id, code, signal }));
    child.on("close", () => {
      children.delete(id);
      post({ type: "close", id });
    });
    child.stdio?.forEach((stream, fd) => {
      if (!stream) return;
      stream.on("error", (error) => post({ type: "stream-error", id, fd, error: serialize(error) }));
      if (fd === 0) return;
      stream.on("data", (chunk) => {
        const data = new Uint8Array(chunk);
        post({ type: "data", id, fd, data }, [data.buffer]);
      });
      stream.on("end", () => post({ type: "eof", id, fd }));
    });
    return;
  }
  const child = children.get(id);
  if (child === undefined) {
    if (request.type === "write") post({ type: "written", id, fd: request.fd, error: { message: "write after exit", code: "EPIPE" } });
    if (request.type === "end") post({ type: "finished", id, fd: request.fd });
    return;
  }
  const stream = child.stdio?.[request.fd];
  switch (request.type) {
    case "write":
      if (!stream || stream.destroyed) {
        post({ type: "written", id, fd: request.fd, error: { message: "write after end", code: "EPIPE" } });
        return;
      }
      try {
        stream.write(request.data, (error) => post({ type: "written", id, fd: request.fd, error: error ? serialize(error) : undefined }));
      } catch (error) {
        post({ type: "written", id, fd: request.fd, error: serialize(error) });
      }
      return;
    case "end":
      if (!stream || stream.destroyed || stream.writableFinished) post({ type: "finished", id, fd: request.fd });
      else stream.end(() => post({ type: "finished", id, fd: request.fd }));
      return;
    case "flow":
      if (request.paused) stream?.pause();
      else stream?.resume();
      return;
    case "destroy":
      stream?.destroy();
      return;
    case "kill":
      try {
        child.kill(request.signal);
      } catch (error) {
        post({ type: "error", id, error: serialize(error) });
      }
      return;
  }
});
`;

const toError = (serialized: SerializedError) =>
  Object.assign(new Error(serialized.message), serialized);

const toBuffer = (data: Uint8Array) => Buffer.from(data.buffer, data.byteOffset, data.byteLength);

class WorkerChild extends NodeEvents.EventEmitter implements SpawnedChildProcess {
  pid: number | undefined;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  stdin: NodeStream.Writable | null = null;
  stdout: NodeStream.Readable | null = null;
  stderr: NodeStream.Readable | null = null;
  readonly stdio: Array<NodeStream.Readable | NodeStream.Writable | null | undefined> = [];
  referenced = true;
  spawned = false;
  exited = false;
  killed = false;
  abortReported = false;
  readonly canceled = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
  readonly #writes = new Map<number, Array<(error?: Error | null) => void>>();
  readonly #finals = new Map<number, (error?: Error | null) => void>();
  readonly #paused = new Set<number>();

  readonly worker: SpawnWorker;
  readonly id: number;
  readonly detached: boolean;

  constructor(worker: SpawnWorker, id: number, stdio: ReadonlyArray<unknown>, detached: boolean) {
    super();
    this.worker = worker;
    this.id = id;
    this.detached = detached;
    stdio.forEach((option, fd) => {
      if (option !== "pipe" && option !== "overlapped") return;
      const stream = this.#relay(fd);
      this.stdio[fd] = stream;
      stream.on("error", () => {});
      if (fd === 0 && "write" in stream) this.stdin = stream;
      if (fd === 1 && "read" in stream) this.stdout = stream;
      if (fd === 2 && "read" in stream) this.stderr = stream;
    });
  }

  #relay(fd: number): NodeStream.Readable | NodeStream.Writable {
    const read = () => {
      if (this.#paused.delete(fd))
        this.worker.post({ type: "flow", id: this.id, fd, paused: false });
    };
    const write = (
      chunk: Buffer,
      _encoding: BufferEncoding,
      callback: (error?: Error | null) => void,
    ) => {
      if (this.worker.closed) {
        callback(Object.assign(new Error("write EPIPE"), { code: "EPIPE" }));
        return;
      }
      const pending = this.#writes.get(fd) ?? [];
      pending.push(callback);
      this.#writes.set(fd, pending);
      const data = new Uint8Array(chunk);
      this.worker.post({ type: "write", id: this.id, fd, data }, [data.buffer]);
    };
    const final = (callback: (error?: Error | null) => void) => {
      this.#finals.set(fd, callback);
      this.worker.post({ type: "end", id: this.id, fd });
    };
    const destroy = (error: Error | null, callback: (error?: Error | null) => void) => {
      if (!this.exited) this.worker.post({ type: "destroy", id: this.id, fd });
      callback(error);
    };
    if (fd === 0) return new NodeStream.Writable({ write, final, destroy });
    if (fd <= 2) return new NodeStream.Readable({ read, destroy });
    return new NodeStream.Duplex({ read, write, final, destroy, allowHalfOpen: true });
  }

  onData(fd: number, data: Uint8Array): void {
    const stream = this.stdio[fd];
    if (!stream || !("push" in stream) || stream.destroyed) return;
    if (!stream.push(toBuffer(data)) && !this.#paused.has(fd)) {
      this.#paused.add(fd);
      this.worker.post({ type: "flow", id: this.id, fd, paused: true });
    }
  }

  onEof(fd: number): void {
    const stream = this.stdio[fd];
    if (stream && "push" in stream) stream.push(null);
  }

  onFinished(fd: number): void {
    const callback = this.#finals.get(fd);
    this.#finals.delete(fd);
    callback?.();
  }

  onWritten(fd: number, error: SerializedError | undefined): void {
    const pending = this.#writes.get(fd);
    const callback = pending?.shift();
    if (pending?.length === 0) this.#writes.delete(fd);
    callback?.(error === undefined ? null : toError(error));
  }

  onStreamError(fd: number, error: SerializedError): void {
    this.stdio[fd]?.destroy(toError(error));
  }

  kill(signal: NodeJS.Signals | number = "SIGTERM"): boolean {
    if (this.exited) return false;
    this.killed = true;
    if (!this.spawned) {
      Atomics.store(this.canceled, 0, 1);
      this.unref();
      signal = "SIGKILL";
    }
    this.worker.post({ type: "kill", id: this.id, signal });
    return true;
  }

  abort(cause: unknown, signal: NodeJS.Signals | number | undefined): void {
    if (!this.kill(signal)) return;
    this.abortReported = true;
    this.emit(
      "error",
      Object.assign(new Error("The operation was aborted", { cause }), {
        name: "AbortError",
        code: "ABORT_ERR",
      }),
    );
  }

  ref(): void {
    this.referenced = true;
    this.worker.syncRef();
  }

  unref(): void {
    this.referenced = false;
    this.worker.syncRef();
  }

  exit(code: number | null, signal: NodeJS.Signals | null): void {
    if (this.exited) return;
    this.exited = true;
    this.exitCode = code;
    this.signalCode = signal;
    this.stdin?.destroy();
    this.emit("exit", code, signal);
  }

  abandon(): void {
    const failure = toError({ message: "Process pipe closed", code: "EPIPE" });
    for (const pending of this.#writes.values()) for (const callback of pending) callback(failure);
    this.#writes.clear();
    for (const callback of this.#finals.values()) callback(failure);
    this.#finals.clear();
    for (const stream of this.stdio) {
      if (stream && "push" in stream && !stream.destroyed && !stream.readableEnded)
        stream.push(null);
      else if (stream && !("push" in stream)) stream.destroy();
    }
  }
}

class SpawnWorker {
  readonly worker: NodeWorkerThreads.Worker;
  readonly children = new Map<number, WorkerChild>();
  readonly pool: SpawnWorkerPool;
  readonly #threadId: number;
  launching = 0;
  closed = false;

  constructor(pool: SpawnWorkerPool) {
    this.pool = pool;
    this.worker = new NodeWorkerThreads.Worker(workerSource, {
      eval: true,
      execArgv: [],
      workerData: pool.platform === "win32" ? { lock: windowsSpawnLock } : undefined,
    });
    this.#threadId = this.worker.threadId;
    this.worker.on("message", (message: FromWorker) => this.onMessage(message));
    this.worker.on("error", (error) => this.fail(error));
    this.worker.on("exit", () => this.fail(new Error("The process launcher thread exited.")));
    this.worker.unref();
  }

  post(message: ToWorker, transfer?: ReadonlyArray<ArrayBuffer>): void {
    if (!this.closed) this.worker.postMessage(message, transfer);
  }

  spawn(
    id: number,
    command: string,
    args: ReadonlyArray<string>,
    options: NodeChildProcess.SpawnOptions,
  ): WorkerChild {
    const { signal, ...launchOptions } = options;
    const io = launchOptions.stdio;
    const stdio =
      typeof io === "string" || io === undefined ? [io ?? "pipe", io ?? "pipe", io ?? "pipe"] : io;
    const child = new WorkerChild(this, id, stdio, launchOptions.detached === true);
    if (signal !== undefined) {
      const abort = () => child.abort(signal.reason, launchOptions.killSignal);
      if (signal.aborted) {
        Atomics.store(child.canceled, 0, 1);
        queueMicrotask(abort);
      } else {
        const listener = NodeEvents.EventEmitter.addAbortListener(signal, abort);
        const release = () => listener[Symbol.dispose]();
        child.once("error", release);
        child.once("exit", release);
      }
    }
    this.children.set(id, child);
    this.launching++;
    this.syncRef();
    this.post({
      type: "spawn",
      id,
      command,
      args: [...args],
      options: { ...launchOptions, stdio, env: launchOptions.env ?? { ...process.env } },
      canceled: child.canceled,
    });
    return child;
  }

  syncRef(): void {
    if (this.closed) return;
    const referenced = [...this.children.values()].some((child) => child.referenced);
    if (referenced) this.worker.ref();
    else this.worker.unref();
  }

  onMessage(message: FromWorker): void {
    const child = this.children.get(message.id);
    if (child === undefined) return;
    switch (message.type) {
      case "spawn":
        this.launching--;
        child.spawned = true;
        child.pid = message.pid;
        child.emit("spawn");
        break;
      case "error":
        if (!child.spawned) {
          this.launching--;
          child.exited = true;
          child.abandon();
          this.release(child);
        }
        if (!child.abortReported) child.emit("error", toError(message.error));
        break;
      case "data":
        child.onData(message.fd, message.data);
        break;
      case "written":
        child.onWritten(message.fd, message.error);
        break;
      case "eof":
        child.onEof(message.fd);
        break;
      case "finished":
        child.onFinished(message.fd);
        break;
      case "stream-error":
        child.onStreamError(message.fd, message.error);
        break;
      case "exit":
        child.exit(message.code, message.signal);
        break;
      case "close":
        child.abandon();
        child.emit("close", child.exitCode, child.signalCode);
        this.release(child);
        break;
      default: {
        const unexpected: never = message;
        return unexpected;
      }
    }
  }

  release(child: WorkerChild): void {
    this.children.delete(child.id);
    this.syncRef();
    this.pool.release(this);
  }

  fail(error: Error): void {
    if (this.closed) return;
    this.close();
    for (const child of this.children.values()) {
      if (child.exited) {
        child.abandon();
        continue;
      }
      if (!child.spawned) {
        child.exited = true;
        child.abandon();
        if (!child.abortReported) child.emit("error", error);
        continue;
      }
      const finish = () => {
        child.exit(null, "SIGKILL");
        child.abandon();
      };
      if (child.pid === undefined) finish();
      else this.pool.killLostChild(child.pid, child.detached, finish);
    }
    this.children.clear();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.pool.workers.delete(this);
    void this.worker.terminate().then(() => {
      if (this.pool.platform !== "win32") return;
      Atomics.compareExchange(windowsSpawnLock, 0, this.#threadId, 0);
      Atomics.notify(windowsSpawnLock, 0);
    });
  }
}

export class SpawnWorkerPool {
  readonly workers = new Set<SpawnWorker>();
  readonly platform: "linux" | "win32";
  #nextId = 0;
  #closed = false;

  constructor(platform: "linux" | "win32") {
    this.platform = platform;
  }

  readonly spawn = (
    command: string,
    args: ReadonlyArray<string>,
    options: NodeChildProcess.SpawnOptions,
  ) => {
    const workers = [...this.workers].sort(
      (left, right) => left.launching - right.launching || left.children.size - right.children.size,
    );
    const best = workers[0];
    const worker =
      best === undefined || (best.children.size > 0 && workers.length < MAX_WORKERS)
        ? this.#add()
        : best;
    return worker.spawn(++this.#nextId, command, args, options);
  };

  readonly killWindowsTree = (pid: number, done: (error: Error | null) => void): void => {
    let settled = false;
    const finish = (error: Error | null) => {
      if (settled) return;
      settled = true;
      done(error);
    };
    this.spawn("taskkill", ["/pid", String(pid), "/T", "/F"], {
      stdio: "ignore",
      windowsHide: true,
    })
      .once("error", finish)
      .once("exit", (code) =>
        finish(code === 0 ? null : new Error(`taskkill exited with code ${code}`)),
      );
  };

  killLostChild(pid: number, detached: boolean, done: () => void): void {
    const kill = (target: number) => {
      try {
        process.kill(target, "SIGKILL");
      } catch {}
    };
    if (this.platform === "win32") {
      this.killWindowsTree(pid, (error) => {
        if (error !== null) kill(pid);
        done();
      });
      return;
    }
    kill(detached ? -pid : pid);
    done();
  }

  #add(): SpawnWorker {
    const worker = new SpawnWorker(this);
    this.workers.add(worker);
    return worker;
  }

  release(worker: SpawnWorker): void {
    if (worker.children.size > 0 || worker.launching > 0) return;
    if (this.#closed) {
      worker.close();
      return;
    }
    const idle = [...this.workers].filter(
      (candidate) => candidate.children.size === 0 && candidate.launching === 0,
    );
    if (idle.length > MAX_IDLE_WORKERS) worker.close();
  }

  close(): void {
    this.#closed = true;
    for (const worker of this.workers) this.release(worker);
  }
}

let windowsPool: SpawnWorkerPool | undefined;

export function spawnPiped(
  command: string,
  args: ReadonlyArray<string>,
  options: Omit<NodeChildProcess.SpawnOptions, "stdio">,
) {
  const child = (windowsPool ??= new SpawnWorkerPool("win32")).spawn(command, args, {
    ...options,
    stdio: "pipe",
  });
  const { stdin, stdout, stderr } = child;
  if (stdin === null || stdout === null || stderr === null) {
    throw new Error("The launcher did not allocate the requested stdio pipes");
  }
  return Object.assign(child, { stdin, stdout, stderr });
}
