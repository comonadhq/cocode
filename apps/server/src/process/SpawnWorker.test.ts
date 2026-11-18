import * as NodeEvents from "node:events";
import * as NodeWorkerThreads from "node:worker_threads";
import { expect, it, onTestFinished, vi } from "vite-plus/test";

import { spawnPiped, SpawnWorkerPool } from "./SpawnWorker.ts";

vi.mock("node:worker_threads", { spy: true });

it("forwards an abort to the running SDK child and reports its cause once", async () => {
  const abort = new AbortController();
  const before = process.getActiveResourcesInfo().filter((name) => name === "ProcessWrap").length;
  const child = spawnPiped(
    process.execPath,
    ["-e", "process.stdout.write('ready');process.stdin.resume()"],
    {
      signal: abort.signal,
    },
  );
  const errors: Error[] = [];
  const exited = new Promise<void>((resolve) => {
    child.once("exit", () => resolve());
    child.on("error", (error: Error) => {
      errors.push(error);
      if (!child.spawned) resolve();
    });
  });
  onTestFinished(async () => {
    child.kill("SIGKILL");
    await exited;
  });

  child.stdout.setEncoding("utf8");
  expect(
    await Promise.race([
      NodeEvents.EventEmitter.once(child.stdout, "data"),
      exited.then(() => ["exited before readiness"]),
    ]),
  ).toEqual(["ready"]);
  expect(process.getActiveResourcesInfo().filter((name) => name === "ProcessWrap")).toHaveLength(
    before,
  );
  const cause = new Error("fixture stop");
  abort.abort(cause);
  await exited;
  expect(child.killed).toBe(true);
  expect(errors).toEqual([
    expect.objectContaining({ name: "AbortError", code: "ABORT_ERR", cause }),
  ]);
});

const nativeLaunchFixture = `{
  const { parentPort, workerData } = require("node:worker_threads");
  const childProcess = require("node:child_process");
  const spawn = childProcess.spawn;
  const report = (phase) => parentPort.postMessage({ type: "launch-fixture", phase });
  const compareExchange = Atomics.compareExchange;

  Atomics.compareExchange = (array, index, expected, replacement) => {
    const previous = compareExchange(array, index, expected, replacement);
    if (array === workerData.lock && previous !== 0) report("waiting");
    return previous;
  };

  childProcess.spawn = (...options) => {
    const gate = workerData.fixtureGate;
    const first = compareExchange(gate, 0, 0, 1) === 0;
    report("entered");
    if (first) {
      Atomics.wait(gate, 0, 1);
      if (Atomics.load(gate, 1) === 1) process.exit(42);
    }
    return spawn(...options);
  };
}
`;

type LaunchPhase = "entered" | "waiting";
type WorkerChild = ReturnType<SpawnWorkerPool["spawn"]>;

function launchFixtureWorker(
  NativeWorker: typeof NodeWorkerThreads.Worker,
  gate: Int32Array<SharedArrayBuffer>,
  observations: ReadonlyArray<PromiseWithResolvers<LaunchPhase>>,
) {
  let index = 0;
  return function launchFixture(source: string | URL, options?: NodeWorkerThreads.WorkerOptions) {
    if (typeof source !== "string" || options?.eval !== true) {
      throw new Error("Expected inline launcher code");
    }
    const data: unknown = options.workerData;
    const workerData = typeof data === "object" && data !== null ? data : {};
    const worker = new NativeWorker(nativeLaunchFixture + source, {
      ...options,
      workerData: { ...workerData, fixtureGate: gate },
    });
    const observation = observations[index++];
    worker.on("message", (message: unknown) => {
      if (
        typeof message === "object" &&
        message !== null &&
        "type" in message &&
        message.type === "launch-fixture" &&
        "phase" in message &&
        (message.phase === "entered" || message.phase === "waiting")
      ) {
        observation?.resolve(message.phase);
      }
    });
    return worker;
  };
}

function childStopped(child: WorkerChild) {
  return new Promise<{ code: number | null } | { error: Error }>((resolve) => {
    child.once("exit", (code: number | null) => resolve({ code }));
    child.once("error", (error: Error) => resolve({ error }));
  });
}

async function readPipe(pipe: WorkerChild["stdout"]): Promise<string> {
  if (pipe === null) throw new Error("Missing child output pipe");
  return (await pipe.setEncoding("utf8").toArray()).join("");
}

it.each(["finish", "owner exits", "waiter canceled"] as const)(
  "[control:int-native-pipe-ownership] serializes Windows launches across worker pools when the %s fixture runs",
  async (scenario) => {
    const { Worker } = await vi.importActual<typeof NodeWorkerThreads>("node:worker_threads");
    const gate = new Int32Array(new SharedArrayBuffer(2 * Int32Array.BYTES_PER_ELEMENT));
    if (scenario === "owner exits") Atomics.store(gate, 1, 1);
    const release = () => {
      Atomics.store(gate, 0, 2);
      Atomics.notify(gate, 0);
    };
    const holderEntered = Promise.withResolvers<LaunchPhase>();
    const waiterEntered = Promise.withResolvers<LaunchPhase>();
    using _worker = vi
      .spyOn(NodeWorkerThreads, "Worker")
      .mockImplementation(launchFixtureWorker(Worker, gate, [holderEntered, waiterEntered]));

    const holderPool = new SpawnWorkerPool("win32");
    const waiterPool = new SpawnWorkerPool("win32");
    const children: WorkerChild[] = [];
    const stops: Array<ReturnType<typeof childStopped>> = [];
    onTestFinished(async () => {
      release();
      for (const child of children) child.kill("SIGKILL");
      await Promise.all(stops);
      holderPool.close();
      waiterPool.close();
    });

    const holder = holderPool.spawn(
      process.execPath,
      ["-e", "process.stdout.write('ready');process.stdin.resume()"],
      {},
    );
    const holderStopped = childStopped(holder);
    children.push(holder);
    stops.push(holderStopped);
    expect(await holderEntered.promise).toBe("entered");

    const waiter = waiterPool.spawn(
      process.execPath,
      ["-e", "process.stdout.write('out');process.stderr.write('err')"],
      {},
    );
    const waiterStopped = childStopped(waiter);
    children.push(waiter);
    stops.push(waiterStopped);
    expect(await waiterEntered.promise).toBe("waiting");
    if (scenario === "waiter canceled") waiter.kill("SIGKILL");
    release();

    const [stdout, stderr, outcome] = await Promise.all([
      readPipe(waiter.stdout),
      readPipe(waiter.stderr),
      waiterStopped,
    ]);
    if (scenario === "waiter canceled") {
      expect(outcome).toMatchObject({ error: { code: "ABORT_ERR" } });
      expect([stdout, stderr, waiter.pid]).toEqual(["", "", undefined]);
    } else {
      expect([stdout, stderr, outcome]).toEqual(["out", "err", { code: 0 }]);
    }
    if (scenario === "owner exits") {
      expect(await holderStopped).toMatchObject({
        error: { message: "The process launcher thread exited." },
      });
    } else {
      if (holder.stdout === null) throw new Error("Missing holder stdout");
      holder.stdout.setEncoding("utf8");
      expect(await NodeEvents.EventEmitter.once(holder.stdout, "data")).toEqual(["ready"]);
      expect(holder.exitCode).toBeNull();
    }
  },
);
