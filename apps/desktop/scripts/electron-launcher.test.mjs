import * as NodeEvents from "node:events";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeVM from "node:vm";

import { assert, it } from "vite-plus/test";

// Supply inert imports so the real startup runs without launching Electron or signalling processes.
async function runDevElectronStartup({
  desktopDir = "/repo/apps/desktop",
  spawnSync,
  spawn,
  ...context
}) {
  const source = NodeFS.readFileSync(new URL("./dev-electron.mjs", import.meta.url), "utf8");
  await NodeVM.runInNewContext(
    `(async () => { ${source.replace(/^import\s[\s\S]*?;\n/gm, "")} })()`,
    {
      NodeChildProcess: {
        execFileSync: () => undefined,
        spawnSync: spawnSync ?? (() => undefined),
        spawn: spawn ?? (() => new NodeEvents.EventEmitter()),
      },
      NodeFS: { watch: () => ({ close: () => undefined }) },
      NodeOS: { platform: () => "linux" },
      NodePath,
      desktopDir,
      resolveDevProtocolClient: () => null,
      resolveElectronLaunchCommand: (args) => ({ electronPath: "electron", args }),
      waitForResources: async () => undefined,
      URL,
      ...makeFakeClock(),
      process: {
        env: { VITE_DEV_SERVER_URL: "http://localhost:1234" },
        execPath: "node",
        ppid: 1,
        once: () => undefined,
      },
      ...context,
    },
  );
}

function makeFakeClock() {
  let now = 0;
  let timers = [];
  const schedule = (callback, delay, repeat) => {
    const timer = { callback, due: now + (delay ?? 0), repeat: repeat ? (delay ?? 0) : null };
    timer.handle = { unref: () => timer.handle, ref: () => timer.handle };
    timers.push(timer);
    return timer.handle;
  };
  const clear = (handle) => {
    timers = timers.filter((timer) => timer.handle !== handle);
  };
  const flushMicrotasks = async () => {
    for (let index = 0; index < 50; index += 1) await Promise.resolve();
  };
  return {
    setTimeout: (callback, delay) => schedule(callback, delay, false),
    setInterval: (callback, delay) => schedule(callback, delay, true),
    clearTimeout: clear,
    clearInterval: clear,
    async advance(ms) {
      const end = now + ms;
      for (;;) {
        await flushMicrotasks();
        const next = timers
          .filter((timer) => timer.due <= end)
          .toSorted((a, b) => a.due - b.due)[0];
        if (!next) break;
        now = next.due;
        if (next.repeat === null) clear(next.handle);
        else next.due = now + Math.max(next.repeat, 1);
        next.callback();
      }
      now = end;
      await flushMicrotasks();
    },
  };
}
it("[control:sync-fix-53920] supervises only its own app and stops after three quick exits until a rebuild", async () => {
  const launches = [];
  const commands = [];
  let rebuild;
  const signals = [];
  const clock = makeFakeClock();
  await runDevElectronStartup({
    ...clock,
    spawnSync: (command, args) => commands.push([command, ...args]),
    spawn: (_path, args) => {
      const app = new NodeEvents.EventEmitter();
      app.pid = 100 + launches.length;
      app.exitCode = null;
      app.signalCode = null;
      app.kill = (signal) => {
        signals.push([app.pid, signal]);
        if (signal === "SIGKILL") {
          app.signalCode = signal;
          app.emit("exit", null, signal);
        }
      };
      launches.push({ app, args });
      return app;
    },
    NodeFS: {
      watch: (_path, _options, callback) => {
        rebuild ??= callback;
        return { close: () => {} };
      },
    },
  });
  assert.deepEqual(commands, []);
  assert.include(launches[0].args, "--cocode-dev-supervised");
  launches[0].app.emit("error", new Error("failed"));
  launches[0].app.emit("exit", 1, null);
  await clock.advance(999);
  assert.lengthOf(launches, 1);
  await clock.advance(1);
  assert.lengthOf(launches, 2);
  launches[1].app.emit("exit", 1, null);
  await clock.advance(1999);
  assert.lengthOf(launches, 2);
  await clock.advance(1);
  assert.lengthOf(launches, 3);
  launches[2].app.emit("exit", 1, null);
  await clock.advance(10000);
  assert.lengthOf(launches, 3);
  rebuild("change", "main.cjs");
  await clock.advance(120);
  assert.lengthOf(launches, 4);
  launches[3].app.emit("exit", 75, null);
  await clock.advance(120);
  assert.lengthOf(launches, 5);
  rebuild("change", "main.cjs");
  await clock.advance(120);
  assert.deepEqual(signals, [[104, "SIGTERM"]]);
  await clock.advance(1500);
  assert.deepEqual(signals, [
    [104, "SIGTERM"],
    [104, "SIGKILL"],
  ]);
  assert.deepEqual(commands, [
    ["pkill", "-TERM", "-P", "104"],
    ["pkill", "-KILL", "-P", "104"],
  ]);
  assert.lengthOf(launches, 6);
  launches[5].app.emit("exit", 0, null);
  await clock.advance(10000);
  assert.lengthOf(launches, 6);
});
