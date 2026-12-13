import * as NodeDns from "node:dns";
import type * as NodeNet from "node:net";
import * as NodeReadline from "node:readline";
import * as NodeURL from "node:url";

import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import type * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import type * as Undici from "undici";

import { spawnNative } from "../process/launchedChild.ts";
import { loadUndici, makeHttp1Dispatcher } from "../outboundHttp.ts";
import { decodeReply, type PeerNameLookupRequest } from "./peerNameLookupWorker.ts";

const SLOW_AFTER_MS = 1_000;
const SLOW_MEMORY_MS = 10 * 60_000;
const ABANDONED_AFTER_MS = 10_000;

export interface PeerNameResolver {
  readonly lookup: (
    host: string,
    options: NodeDns.LookupAllOptions,
  ) => Promise<ReadonlyArray<NodeDns.LookupAddress>>;
  readonly concurrent: number;
}

export const Resolver = Context.Reference<PeerNameResolver | undefined>(
  "cocode/peer/PeerNameLookup/Resolver",
  { defaultValue: () => undefined },
);

const WORKER_THREADS = 256;
const WINDOWS_WORKER_THREADS = 32;
export const WORKER_CONCURRENT = WORKER_THREADS / 2;

interface RunningWorker {
  readonly process: ReturnType<typeof spawnNative>;
  readonly asked: Map<
    number,
    {
      readonly resolve: (addresses: ReadonlyArray<NodeDns.LookupAddress>) => void;
      readonly reject: (error: Error) => void;
    }
  >;
}

export const makeWorkerResolver = (host: {
  readonly executable: string;
  readonly isExecutable: boolean;
  readonly environment: NodeJS.ProcessEnv;
  readonly platform: NodeJS.Platform;
  readonly idleTimeoutMs?: number;
  readonly onWorkerExit?: (pid: number | undefined) => void;
}) => {
  const workerThreads = host.platform === "win32" ? WINDOWS_WORKER_THREADS : WORKER_THREADS;
  const entry = NodeURL.fileURLToPath(
    new URL(import.meta.url.endsWith(".ts") ? "../bin.ts" : "./bin.mjs", import.meta.url),
  );
  let worker: RunningWorker | undefined;
  let cannotStart = false;
  let nextId = 0;
  let idle: Fiber.Fiber<void> | undefined;
  const cancelIdleShutdown = () => {
    idle?.interruptUnsafe();
    idle = undefined;
  };
  const stopIdleWorker = () => {
    idle = undefined;
    if (worker === undefined || worker.asked.size !== 0) return;
    const current = worker;
    worker = undefined;
    current.process.stdin?.end();
  };
  const start = (): RunningWorker => {
    const options = {
      stdio: ["pipe", "pipe", "ignore"] as const,
      windowsHide: true,
      env: {
        ...host.environment,
        ELECTRON_RUN_AS_NODE: "1",
        UV_THREADPOOL_SIZE: String(workerThreads),
      },
    };
    const started = spawnNative(
      host.executable,
      [...(host.isExecutable ? [] : [entry]), "__peer-name-lookup"],
      options,
    );
    const asked: RunningWorker["asked"] = new Map();
    const running: RunningWorker = { process: started, asked };
    const ended = () => {
      if (worker === running) {
        cancelIdleShutdown();
        worker = undefined;
      }
      const error = Object.assign(new Error("The peer name lookup worker ended."), {
        code: "EAI_AGAIN",
      });
      for (const waiting of asked.values()) waiting.reject(error);
      asked.clear();
    };
    started.on("error", () => {
      if (worker === running && started.pid === undefined) cannotStart = true;
      ended();
    });
    started.on("exit", () => {
      ended();
      host.onWorkerExit?.(started.pid);
    });
    const failed = () => {
      started.kill();
      ended();
    };
    started.stdin?.on("error", failed);
    started.stdout?.on("error", failed);
    if (started.stdout !== null) {
      NodeReadline.createInterface({ input: started.stdout }).on("line", (line) => {
        const decoded = decodeReply(line);
        if (Option.isNone(decoded)) {
          failed();
          return;
        }
        const reply = decoded.value;
        const waiting = asked.get(reply.id);
        asked.delete(reply.id);
        if (worker === running && asked.size === 0) {
          cancelIdleShutdown();
          idle = Effect.runFork(
            Effect.sleep(host.idleTimeoutMs ?? 60_000).pipe(
              Effect.andThen(
                Effect.sync(() => {
                  if (worker === running) stopIdleWorker();
                }),
              ),
            ),
          );
        }
        if ("addresses" in reply) waiting?.resolve(reply.addresses);
        else waiting?.reject(Object.assign(new Error(reply.message), { code: reply.code }));
      });
    }
    return running;
  };

  const lookup: PeerNameResolver["lookup"] = (name, options) => {
    if (cannotStart) return NodeDns.promises.lookup(name, options);
    return new Promise((resolve, reject) => {
      cancelIdleShutdown();
      const current = (worker ??= start());
      const request: PeerNameLookupRequest = { id: nextId++, host: name, options };
      current.asked.set(request.id, { resolve, reject });
      current.process.stdin?.write(`${JSON.stringify(request)}\n`);
    });
  };

  const close = () => {
    cancelIdleShutdown();
    const current = worker;
    worker = undefined;
    current?.process.kill();
  };

  return { lookup, concurrent: workerThreads / 2, close, pid: () => worker?.process.pid };
};

type Waiter = (
  error: NodeJS.ErrnoException | null,
  addresses: ReadonlyArray<NodeDns.LookupAddress>,
) => void;
interface Pending {
  readonly waiters: Array<Waiter>;
  readonly options: NodeDns.LookupAllOptions;
  askedAt: number;
  startedAt: number | undefined;
}

export const make = (resolver: PeerNameResolver, now: () => number) => {
  const limit = Math.max(1, resolver.concurrent);
  const slowLimit = Math.max(1, Math.floor(limit / 4));
  const pending = new Map<string, Pending>();
  const slowAt = new Map<string, number>();

  const start = (host: string, entry: Pending) => {
    const startedAt = now();
    entry.startedAt = startedAt;
    const settle: Waiter = (error, addresses) => {
      const settledAt = now();
      pending.delete(host);
      if (settledAt - startedAt > SLOW_AFTER_MS) slowAt.set(host, settledAt);
      else slowAt.delete(host);
      for (const waiter of entry.waiters) waiter(error, addresses);
      admit();
    };
    resolver.lookup(host, entry.options).then(
      (addresses) => settle(null, addresses),
      (error: NodeJS.ErrnoException) => settle(error, []),
    );
  };

  const admit = () => {
    const time = now();
    for (const [host, at] of slowAt) {
      if (time - at > SLOW_MEMORY_MS && !pending.has(host)) slowAt.delete(host);
    }
    let running = 0;
    let slowRunning = 0;
    const waiting: Array<[string, Pending]> = [];
    for (const [host, entry] of pending) {
      if (entry.startedAt !== undefined) {
        running += 1;
        if (slowAt.has(host) || time - entry.startedAt > SLOW_AFTER_MS) slowRunning += 1;
      } else if (time - entry.askedAt > ABANDONED_AFTER_MS) {
        pending.delete(host);
        const abandoned = Object.assign(new Error(`${host} was not looked up in time`), {
          code: "EAI_AGAIN",
        });
        for (const waiter of entry.waiters) waiter(abandoned, []);
      } else {
        waiting.push([host, entry]);
      }
    }
    for (const slow of [false, true]) {
      for (const [host, entry] of waiting) {
        if (slowAt.has(host) !== slow) continue;
        if (running >= limit || (slow && slowRunning >= slowLimit)) break;
        running += 1;
        if (slow) slowRunning += 1;
        start(host, entry);
      }
    }
  };

  const lookup: NodeNet.LookupFunction = (hostname, options, callback) => {
    const entry = pending.get(hostname) ?? {
      waiters: [],
      options: { ...options, all: true },
      askedAt: 0,
      startedAt: undefined,
    };
    pending.set(hostname, entry);
    entry.askedAt = now();
    entry.waiters.push((error, addresses) => {
      const [first] = addresses;
      if (error !== null || first === undefined) {
        return callback(error ?? Object.assign(new Error(hostname), { code: "ENOTFOUND" }), "");
      }
      return options.all === true
        ? callback(null, [...addresses])
        : callback(null, first.address, first.family);
    });
    admit();
  };

  return { lookup };
};

export const makeFetch = (
  lookup: NodeNet.LookupFunction,
  proxy?: Undici.EnvHttpProxyAgent.Options,
) => {
  const undici = loadUndici();
  const dispatcher = makeHttp1Dispatcher(undici, { connect: { lookup } }, proxy);
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    return undici.fetch(request.url, {
      dispatcher,
      method: request.method,
      headers: [...request.headers],
      signal: request.signal,
      body: request.body,
      duplex: "half",
      redirect: request.redirect,
    });
  };
  return { fetch, close: () => dispatcher.destroy() };
};
