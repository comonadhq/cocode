// @effect-diagnostics-next-line nodeBuiltinImport:off -- replace the native access with a stalled fixture.
import * as NodeFSP from "node:fs/promises";

import * as HostProcess from "@cocode/shared/HostProcess";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { vi } from "vite-plus/test";

import * as ProcessRunner from "../processRunner.ts";
import * as NonBlockingSpawner from "./NonBlockingSpawner.ts";
import * as EnvTrampoline from "@cocode/shared/envTrampoline";

vi.mock("node:fs/promises", { spy: true });
vi.mock("@cocode/shared/envTrampoline", { spy: true });

const linux = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.provideService(effect, HostProcess.Platform, "linux");

const platform = NonBlockingSpawner.layer.pipe(Layer.provideMerge(NodeServices.layer));
const processRunner = ProcessRunner.layer.pipe(Layer.provide(platform));

const text = <E>(stream: Stream.Stream<Uint8Array, E>) =>
  stream.pipe(Stream.decodeText(), Stream.mkString);

describe("Process launch", () => {
  it.live.each(["linux", "win32"] as const)(
    "keeps %s worker child stdio off the caller thread and preserves PID and cwd",
    (host) =>
      Effect.gen(function* () {
        using _env = vi.spyOn(EnvTrampoline, "supportsEnvChdir").mockResolvedValue(false);
        yield* Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const cwd = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
          const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
          const before = process
            .getActiveResourcesInfo()
            .filter((name) => name === "ProcessWrap").length;
          const child = yield* spawner.spawn(
            ChildProcess.make(
              process.execPath,
              [
                "-e",
                `
          const fs = require('node:fs');
          fs.writeSync(3, 'ready');
          const input = fs.readFileSync(0, 'utf8');
          fs.writeSync(1, JSON.stringify([process.pid, process.cwd(), input, process.argv[1]]));
          fs.writeSync(2, 'diagnostic');
        `,
                "entry $HOME ' literal",
              ],
              { cwd, additionalFds: { fd3: { type: "output" } } },
            ),
          );
          expect(yield* child.getOutputFd(3).pipe(Stream.take(1), text)).toBe("ready");
          expect(
            process.getActiveResourcesInfo().filter((name) => name === "ProcessWrap"),
          ).toHaveLength(before);
          yield* Stream.make("input").pipe(Stream.encodeText, Stream.run(child.stdin));
          const [stdout, stderr, code] = yield* Effect.all([
            text(child.stdout),
            text(child.stderr),
            child.exitCode,
          ]);
          expect(JSON.parse(stdout)).toEqual([child.pid, cwd, "input", "entry $HOME ' literal"]);
          expect(stderr).toBe("diagnostic");
          expect(code).toBe(0);
        }).pipe(
          Effect.scoped,
          Effect.provide(platform),
          Effect.provideService(HostProcess.Platform, host),
        );
      }),
  );

  it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "[control:int-native-cwd-isolation] times out stalled cwd checks without starting canceled work or holding unrelated launches",
    () =>
      Effect.gen(function* () {
        using _env = vi.spyOn(EnvTrampoline, "supportsEnvChdir").mockResolvedValue(true);
        const stalled = yield* Deferred.make<void>();
        const release: Array<() => void> = [];
        const original = NodeFSP.access;
        const mounted = "/cocode-synthetic-stalled-dir";
        let entered = 0;
        using _access = vi.spyOn(NodeFSP, "access").mockImplementation((path, mode) => {
          if (path !== mounted) return original(path, mode);
          entered++;
          Deferred.doneUnsafe(stalled, Effect.void);
          return new Promise<void>((resolve) => release.push(resolve));
        });
        yield* Effect.gen(function* () {
          const runner = yield* ProcessRunner.ProcessRunner;
          const onSpawn = vi.fn();
          const input = { command: "/bin/true", args: [], cwd: mounted, onSpawn, timeout: 1_000 };
          const first = yield* runner.run(input).pipe(Effect.flip, Effect.forkChild);
          const firstMilestone = yield* Effect.raceFirst(
            Deferred.await(stalled).pipe(Effect.as("checked")),
            Fiber.join(first).pipe(Effect.as("finished first")),
          );
          expect(firstMilestone).toBe("checked");
          const second = yield* runner.run(input).pipe(Effect.flip, Effect.forkChild);
          expect(
            (yield* runner.run({ command: "/bin/echo", args: ["other project"] })).stdout,
          ).toBe("other project\n");
          yield* TestClock.adjust("1 second");
          expect((yield* Fiber.join(first))._tag).toBe("ProcessTimeoutError");
          expect((yield* Fiber.join(second))._tag).toBe("ProcessTimeoutError");
          expect(onSpawn).toHaveBeenCalledTimes(0);
          for (const finish of release) finish();
          expect(entered).toBe(1);
        }).pipe(Effect.provide(processRunner), linux);
      }),
  );
});
