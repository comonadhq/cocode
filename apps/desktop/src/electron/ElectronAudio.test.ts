import * as HostProcess from "@cocode/shared/HostProcess";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { app } from "electron";
import { expect, vi } from "vite-plus/test";

const { getAppMetrics, kill } = vi.hoisted(() => ({ getAppMetrics: vi.fn(), kill: vi.fn() }));
vi.mock("node:process", () => ({ kill }));
vi.mock("electron", async () => {
  const { EventEmitter } = await import("node:events");
  return { app: Object.assign(new EventEmitter(), { getAppMetrics }) };
});

import { restart } from "./ElectronAudio.ts";

const audio = {
  pid: 42,
  creationTime: 71,
  type: "Utility",
  serviceName: "audio.mojom.AudioService",
};
const network = { pid: 21, type: "Utility", serviceName: "network.mojom.NetworkService" };

it.effect("shares one recovery and waits for the audio utility to exit", () =>
  Effect.gen(function* () {
    getAppMetrics.mockReset().mockReturnValue([network, audio]);
    const started = Promise.withResolvers<void>();
    kill.mockReset().mockImplementation(() => started.resolve());

    const pending = yield* Effect.forkChild(
      Effect.all([restart(), restart()], { concurrency: "unbounded" }),
    );
    yield* Effect.promise(() => started.promise);
    app.emit("child-process-gone", {}, network);
    expect(app.listenerCount("child-process-gone")).toBe(1);
    app.emit("child-process-gone", {}, audio);
    expect(yield* Fiber.join(pending)).toEqual([true, true]);
    expect(kill.mock.calls).toEqual([[audio.pid, "SIGTERM"]]);
    expect(app.listenerCount("child-process-gone")).toBe(0);
  }).pipe(Effect.provideService(HostProcess.Platform, "linux")),
);

it.effect("leaves a reused PID alone", () =>
  Effect.gen(function* () {
    getAppMetrics
      .mockReset()
      .mockReturnValueOnce([audio])
      .mockReturnValueOnce([{ ...audio, creationTime: audio.creationTime + 1 }]);
    kill.mockReset();

    expect(yield* restart()).toBe(false);
    expect(kill).not.toHaveBeenCalled();
    expect(app.listenerCount("child-process-gone")).toBe(0);
  }).pipe(Effect.provideService(HostProcess.Platform, "linux")),
);

it.effect("does not restart an audio utility off Linux", () =>
  Effect.gen(function* () {
    getAppMetrics.mockReset().mockReturnValue([audio]);
    kill.mockReset();

    expect(yield* restart()).toBe(false);
    expect(getAppMetrics).not.toHaveBeenCalled();
    expect(kill).not.toHaveBeenCalled();
  }).pipe(Effect.provideService(HostProcess.Platform, "darwin")),
);
