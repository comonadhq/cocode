import { assert, describe, it } from "@effect/vitest";
import * as NetService from "@cocode/shared/Net";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import { ChildProcessSpawner } from "effect/process";

import {
  type DevShareError,
  DevServeFailedError,
  shareDevServer,
  unshareDevServer,
} from "./dev-share.ts";

const TAILNET_STATUS = JSON.stringify({ Self: { DNSName: "host.example.ts.net." } });
const NO_HANDLER_STDERR = "error: failed to remove web serve: handler does not exist";

interface CallResult {
  readonly exitCode: number;
  readonly stderr?: string;
  readonly stdout?: string;
}

const encode = (value: string) => Stream.make(new TextEncoder().encode(value));

const serveStatusWithRoot = (proxy: string): CallResult => ({
  exitCode: 0,
  stdout: JSON.stringify({
    Web: { "host.example.ts.net:5788": { Handlers: { "/": { Proxy: proxy } } } },
  }),
});

const spawnerLayer = (input: {
  readonly off?: CallResult;
  readonly serve?: CallResult;
  readonly serveStatus?: CallResult;
  readonly liveLoopbackPorts?: ReadonlyArray<number>;
  readonly calls?: Array<ReadonlyArray<string>>;
}) =>
  Layer.merge(
    Layer.mock(NetService.NetService)({
      hasListenerOnHost: (port) => Effect.succeed(input.liveLoopbackPorts?.includes(port) ?? false),
    }),
    Layer.succeed(
      ChildProcessSpawner.ChildProcessSpawner,
      ChildProcessSpawner.make((command) => {
        const args = "args" in command ? (command.args as ReadonlyArray<string>) : [];
        input.calls?.push(args);
        const result: CallResult =
          args[0] === "serve" && args[1] === "status"
            ? (input.serveStatus ?? { exitCode: 0, stdout: "null" })
            : args[0] === "status"
              ? { exitCode: 0, stdout: TAILNET_STATUS }
              : args.includes("off")
                ? (input.off ?? { exitCode: 0 })
                : (input.serve ?? { exitCode: 0 });

        return Effect.succeed(
          ChildProcessSpawner.makeHandle({
            pid: ChildProcessSpawner.ProcessId(1),
            exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(result.exitCode)),
            isRunning: Effect.succeed(false),
            kill: () => Effect.void,
            unref: Effect.succeed(Effect.void),
            stdin: Sink.drain,
            stdout: result.stdout === undefined ? Stream.empty : encode(result.stdout),
            stderr: result.stderr ? encode(result.stderr) : Stream.empty,
            all: Stream.empty,
            getInputFd: () => Sink.drain,
            getOutputFd: () => Stream.empty,
          }),
        );
      }),
    ),
  );

describe("unshareDevServer", () => {
  // `tailscale serve … off` exits 1 when the port had no mapping, which is the
  // normal first-share case — the port is clear, so this must not be an error.
  it.effect("treats a missing handler as cleared", () =>
    Effect.gen(function* () {
      const result = yield* unshareDevServer({ webPort: 5788 }).pipe(
        Effect.provide(
          spawnerLayer({
            off: { exitCode: 1, stderr: NO_HANDLER_STDERR },
            serveStatus: serveStatusWithRoot("http://localhost:5788"),
          }),
        ),
      );
      assert.isTrue(result.cleared);
    }),
  );

  it.effect("reports a genuine removal failure as not cleared", () =>
    Effect.gen(function* () {
      const result = yield* unshareDevServer({ webPort: 5788 }).pipe(
        Effect.provide(
          spawnerLayer({
            off: { exitCode: 1, stderr: "permission denied" },
            serveStatus: serveStatusWithRoot("http://localhost:5788"),
          }),
        ),
      );
      assert.isFalse(result.cleared);
      assert.include(result.explanation, "permission denied");
      assert.equal(result.cause?._tag, "TailscaleCommandExitError");
    }),
  );

  it.effect("does not clear a root that changed targets since it was acquired", () =>
    Effect.gen(function* () {
      for (const proxy of ["http://127.0.0.1:9555", "http://localhost:5788/another-app"]) {
        const calls: Array<ReadonlyArray<string>> = [];
        yield* unshareDevServer({ webPort: 5788 }).pipe(
          Effect.provide(spawnerLayer({ serveStatus: serveStatusWithRoot(proxy), calls })),
        );
        assert.deepEqual(calls, [["serve", "status", "--json"]]);
      }
    }),
  );
});

describe("shareDevServer", () => {
  // Vite binds `localhost`, which modern Node resolves to `::1` first, so a
  // 127.0.0.1 target would proxy to a loopback nothing listens on.
  it.effect("proxies to the localhost name Vite binds, not 127.0.0.1", () =>
    Effect.gen(function* () {
      const calls: Array<ReadonlyArray<string>> = [];
      yield* shareDevServer({ webPort: 5788 }).pipe(
        Effect.provide(spawnerLayer({ off: { exitCode: 0 }, calls })),
      );

      const serveCall = calls.find((args) => args.includes("--bg"));
      assert.deepEqual(serveCall, ["serve", "--bg", "--https=5788", "http://localhost:5788"]);
    }),
  );

  it.effect("explains a recognized serve failure without quoting stderr", () =>
    Effect.gen(function* () {
      const error: DevShareError = yield* shareDevServer({ webPort: 5788 }).pipe(
        Effect.provide(
          spawnerLayer({
            off: { exitCode: 0 },
            serve: {
              exitCode: 1,
              stderr: "permission denied for tskey-auth-secret-token-value",
            },
          }),
        ),
        Effect.flip,
      );

      assert.instanceOf(error, DevServeFailedError);
      assert.equal(error.stage, "serve");
      assert.include(error.message, "permission denied");
      assert.include(error.message, "elevated privileges");
      assert.notInclude(error.message, "tskey-auth-secret-token-value");
    }),
  );

  it.effect("refuses to serve when the existing mapping could not be cleared", () =>
    Effect.gen(function* () {
      const error: DevShareError = yield* shareDevServer({ webPort: 5788 }).pipe(
        Effect.provide(
          spawnerLayer({
            off: { exitCode: 1, stderr: "permission denied" },
            serveStatus: serveStatusWithRoot("http://127.0.0.1:9555"),
          }),
        ),
        Effect.flip,
      );

      assert.instanceOf(error, DevServeFailedError);
      assert.equal(error.stage, "clear-existing");
      assert.include(error.message, "could not clear the existing mapping");
      assert.include(error.message, "permission denied");
    }),
  );

  it.effect("leaves live mappings and a live listener on a reused target alone", () =>
    Effect.gen(function* () {
      for (const target of [
        { proxy: "http://127.0.0.1:9555", listener: 9555 },
        { proxy: "http://localhost:5788", listener: 5788 },
        { proxy: "http://other.example:5788", listener: undefined },
      ]) {
        const calls: Array<ReadonlyArray<string>> = [];
        const error = yield* shareDevServer({ webPort: 5788 }).pipe(
          Effect.provide(
            spawnerLayer({
              serveStatus: serveStatusWithRoot(target.proxy),
              liveLoopbackPorts: target.listener === undefined ? [] : [target.listener],
              calls,
            }),
          ),
          Effect.flip,
        );
        assert.equal(error._tag, "DevServePortTakenError");
        assert.deepEqual(calls, [
          ["status", "--json"],
          ["serve", "status", "--json"],
        ]);
      }
    }),
  );

  it.effect("replaces a root that points to a dead loopback port", () =>
    Effect.gen(function* () {
      const calls: Array<ReadonlyArray<string>> = [];
      yield* shareDevServer({ webPort: 5788 }).pipe(
        Effect.provide(
          spawnerLayer({ serveStatus: serveStatusWithRoot("http://127.0.0.1:9555"), calls }),
        ),
      );
      assert.deepEqual(
        calls.filter((command) => command.includes("off") || command.includes("--bg")),
        [
          ["serve", "--https=5788", "--set-path=/", "off"],
          ["serve", "--bg", "--https=5788", "http://localhost:5788"],
        ],
      );
    }),
  );

  it.effect("leaves the port alone when Serve status cannot be read", () =>
    Effect.gen(function* () {
      const calls: Array<ReadonlyArray<string>> = [];
      const error = yield* shareDevServer({ webPort: 5788 }).pipe(
        Effect.provide(
          spawnerLayer({ serveStatus: { exitCode: 1, stderr: "permission denied" }, calls }),
        ),
        Effect.flip,
      );
      assert.instanceOf(error, DevServeFailedError);
      if (error._tag === "DevServeFailedError") assert.equal(error.stage, "read-existing");
      assert.deepEqual(calls, [
        ["status", "--json"],
        ["serve", "status", "--json"],
      ]);
    }),
  );
});
