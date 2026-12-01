import { assert, describe, it } from "@effect/vitest";
import * as ByteSize from "effect/ByteSize";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import { HttpClient, HttpClientResponse } from "effect/http";
import * as TestClock from "effect/testing/TestClock";
import { ChildProcessSpawner } from "effect/process";
import * as HostProcess from "@cocode/shared/HostProcess";

import {
  inspectTailscaleServeRoute,
  makeTailscaleServeOwnership,
  parseTailscaleExitNode,
  parseTailscaleServeRootHolders,
  parseTailscaleSshEnabled,
  parseTailscaleStatus,
  probeTailscaleHttpsEndpoint,
  readTailscaleSshEnabled,
  readTailscaleStatus,
  TAILSCALE_SERVE_ROUTES_FILENAME,
  TailscaleCommandExitError,
  TailscaleCommandSpawnError,
  TailscaleServeHttpsDisabledError,
  TailscaleStatusParseError,
} from "./tailscale.ts";

const encoder = new TextEncoder();

function assertCarriesNoSecret(error: object, secret: string): void {
  const seen = new WeakSet<object>();

  const walk = (value: unknown, path: string): void => {
    if (typeof value === "string") {
      assert.notInclude(value, secret, `${path} leaked stderr`);
      return;
    }
    if (typeof value !== "object" || value === null || seen.has(value)) {
      return;
    }
    seen.add(value);

    if (Array.isArray(value)) {
      value.forEach((entry, index) => walk(entry, `${path}[${String(index)}]`));
      return;
    }
    // `message` and `cause` are getters on Error subclasses, so they are not
    // own enumerable properties and Object.entries alone would skip them.
    walk((value as { message?: unknown }).message, `${path}.message`);
    walk((value as { cause?: unknown }).cause, `${path}.cause`);
    for (const [key, nested] of Object.entries(value)) {
      walk(nested, `${path}.${key}`);
    }
  };

  walk(error, "error");
}
const tailscaleStatusJson = `{"Self":{"DNSName":"desktop.tail.ts.net.","TailscaleIPs":["100.100.100.100","fd7a:115c:a1e0::1","192.168.1.20"]}}`;

function mockHandle(result: { stdout?: string; stderr?: string; code?: number }) {
  return ChildProcessSpawner.makeHandle({
    pid: ChildProcessSpawner.ProcessId(1),
    exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(result.code ?? 0)),
    isRunning: Effect.succeed(false),
    kill: () => Effect.void,
    unref: Effect.succeed(Effect.void),
    stdin: Sink.drain,
    stdout: Stream.make(encoder.encode(result.stdout ?? "")),
    stderr: Stream.make(encoder.encode(result.stderr ?? "")),
    all: Stream.empty,
    getInputFd: () => Sink.drain,
    getOutputFd: () => Stream.empty,
  });
}

// The executable name depends on the host platform (`tailscale.exe` on
// Windows), so pin it: these tests assert the posix spelling.
function layerSpawner(spawner: ChildProcessSpawner.ChildProcessSpawner["Service"]) {
  return Layer.merge(
    Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
    Layer.succeed(HostProcess.Platform, "linux"),
  );
}

function layerMockSpawner(
  handler: (
    command: string,
    args: ReadonlyArray<string>,
  ) => { stdout?: string; stderr?: string; code?: number },
) {
  return layerSpawner(
    ChildProcessSpawner.make((command) => {
      const childProcess = command as unknown as {
        readonly command: string;
        readonly args: ReadonlyArray<string>;
      };
      return Effect.succeed(mockHandle(handler(childProcess.command, childProcess.args)));
    }),
  );
}

describe("tailscale", () => {
  it.effect("does not treat a non-CoCode response on the HTTPS probe path as reachable", () =>
    Effect.gen(function* () {
      for (const [body, status] of [
        ["<!doctype html><title>Other application</title>", 200],
        [null, 204],
      ] as const) {
        const reachable = yield* probeTailscaleHttpsEndpoint({
          baseUrl: "https://desktop.example.ts.net",
          environmentId: "this-environment",
        }).pipe(
          Effect.provideService(
            HttpClient.HttpClient,
            HttpClient.make((request) =>
              Effect.succeed(HttpClientResponse.fromWeb(request, new Response(body, { status }))),
            ),
          ),
        );
        assert.isFalse(reachable, `HTTP ${status} without a CoCode descriptor`);
      }
    }),
  );

  it.effect("does not treat another CoCode server behind the Serve URL as this server", () =>
    Effect.gen(function* () {
      const answer = (environmentId: string) =>
        HttpClient.make((request) =>
          Effect.succeed(
            HttpClientResponse.fromWeb(
              request,
              Response.json({
                environmentId,
                label: "CoCode server",
                platform: { os: "linux", arch: "x64" },
                serverVersion: "0.1.9",
                capabilities: { repositoryIdentity: true },
              }),
            ),
          ),
        );
      const probe = (served: string) =>
        probeTailscaleHttpsEndpoint({
          baseUrl: "https://desktop.example.ts.net",
          environmentId: "this-environment",
        }).pipe(Effect.provideService(HttpClient.HttpClient, answer(served)));

      assert.isTrue(yield* probe("this-environment"));
      assert.isFalse(yield* probe("another-environment"));
    }),
  );

  it("finds what holds a Serve port's root", () => {
    const target = { host: "127.0.0.1", port: 3773 };
    const status = JSON.stringify({
      TCP: { "8443": { TCPForward: "127.0.0.1:22" } },
      Web: {
        "box.tailnet.ts.net:443": {
          Handlers: { "/": { Proxy: "http://127.0.0.1:3773" }, "/x": { Proxy: "9000" } },
        },
        "old.tailnet.ts.net:443": { Handlers: { "/": { Proxy: "http://[::1]:4000" } } },
        "box.tailnet.ts.net:10000": { Handlers: { "/": { Proxy: "http://127.0.0.1:4001" } } },
        "box.tailnet.ts.net:10001": { Handlers: { "/": { Proxy: "http://10.0.0.5:4002" } } },
        "box.tailnet.ts.net:10002": { Handlers: { "/": { Text: "hi" } } },
      },
      Services: {
        "svc:cocode": {
          Web: { "cocode.tailnet.ts.net:10000": { Handlers: { "/": { Proxy: "4003" } } } },
        },
      },
    });
    assert.deepEqual(parseTailscaleServeRootHolders(status, 443, target), [
      { ours: true },
      { ours: false, loopback: { host: "::1", port: 4000 } },
    ]);
    assert.deepEqual(parseTailscaleServeRootHolders(status, 10000, target), [
      { ours: false, loopback: { host: "127.0.0.1", port: 4001 } },
    ]);
    assert.deepEqual(parseTailscaleServeRootHolders(status, 10001, target), [{ ours: false }]);
    assert.deepEqual(parseTailscaleServeRootHolders(status, 10002, target), [{ ours: false }]);
    assert.deepEqual(parseTailscaleServeRootHolders(status, 8443, target), [{ ours: false }]);
    assert.deepEqual(parseTailscaleServeRootHolders("null", 443, target), []);
    assert.isUndefined(parseTailscaleServeRootHolders("not json", 443, target));
  });

  it.effect("parses status facts", () =>
    Effect.gen(function* () {
      const status = yield* parseTailscaleStatus(tailscaleStatusJson);
      assert.deepEqual(status, {
        running: null,
        magicDnsName: "desktop.tail.ts.net",
        tailnetIpv4Addresses: ["100.100.100.100"],
        httpsServeEnabled: null,
      });
    }),
  );

  it.effect("names the exit node in use", () =>
    Effect.gen(function* () {
      const inUse = yield* parseTailscaleExitNode(
        JSON.stringify({
          ExitNodeStatus: { ID: "nX", Online: true, TailscaleIPs: ["100.101.102.103/32"] },
          Peer: {
            "nodekey:a": { HostName: "laptop", DNSName: "laptop.tail.ts.net.", ExitNode: false },
            "nodekey:b": {
              HostName: "raspberrypi",
              DNSName: "home-pi.tail.ts.net.",
              ExitNode: true,
            },
          },
        }),
      );
      assert.deepEqual(inUse, { name: "home-pi", online: true });

      const unnamed = yield* parseTailscaleExitNode(`{"ExitNodeStatus":{"Online":false}}`);
      assert.deepEqual(unnamed, { name: null, online: false });

      assert.equal(yield* parseTailscaleExitNode(tailscaleStatusJson), null);
    }),
  );

  it.effect("reads the HTTPS serve capability from the status capability map", () =>
    Effect.gen(function* () {
      const enabled = yield* parseTailscaleStatus(
        `{"Self":{"CapMap":{"https":null,"funnel":null}}}`,
      );
      assert.equal(enabled.httpsServeEnabled, true);

      const disabled = yield* parseTailscaleStatus(`{"Self":{"CapMap":{"funnel":null}}}`);
      assert.equal(disabled.httpsServeEnabled, false);
    }),
  );

  it.effect("reads Tailscale SSH enablement from local prefs", () => {
    const prefsJson =
      '{\n\t"ControlURL": "https://controlplane.tailscale.com",\n\t"RunSSH": true,\n\t"WantRunning": true\n}\n';
    const layer = layerMockSpawner((command, args) => {
      assert.equal(command, "tailscale");
      assert.deepEqual(args, ["debug", "prefs"]);
      return { stdout: prefsJson };
    });

    return Effect.gen(function* () {
      assert.isTrue(yield* readTailscaleSshEnabled.pipe(Effect.provide(layer)));
      assert.isFalse(yield* parseTailscaleSshEnabled('{"RunSSH":false,"WantRunning":true}'));
      assert.isFalse(yield* parseTailscaleSshEnabled('{"RunSSH":true,"WantRunning":false}'));
      assert.isFalse(yield* parseTailscaleSshEnabled("{}"));
      const error = yield* parseTailscaleSshEnabled("{not-json").pipe(Effect.flip);
      assert.instanceOf(error, TailscaleStatusParseError);
    });
  });

  function makeMemoryFs() {
    const files = new Map<string, string>();
    const dirs = new Set<string>(["/"]);
    const normalize = (p: string) => p.replace(/\/+$/u, "") || "/";
    const fsError = (reason: "AlreadyExists" | "NotFound", method: string, path: string) =>
      PlatformError.systemError({
        _tag: reason,
        module: "FileSystem",
        method,
        pathOrDescriptor: path,
      });

    const fsLayer = FileSystem.layerNoop({
      exists: (path) => {
        const key = normalize(path);
        return Effect.succeed(files.has(key) || dirs.has(key));
      },
      makeDirectory: (path, options) => {
        const key = normalize(path);
        if (dirs.has(key)) {
          return options?.recursive
            ? Effect.void
            : Effect.fail(fsError("AlreadyExists", "makeDirectory", path));
        }
        dirs.add(key);
        return Effect.void;
      },
      readFileString: (path) => {
        const value = files.get(normalize(path));
        return value === undefined
          ? Effect.fail(fsError("NotFound", "readFileString", path))
          : Effect.succeed(value);
      },
      writeFileString: (path, data) => {
        files.set(normalize(path), data);
        return Effect.void;
      },
      rename: (oldPath, newPath) => {
        const from = normalize(oldPath);
        const to = normalize(newPath);
        const value = files.get(from);
        if (value === undefined) return Effect.fail(fsError("NotFound", "rename", oldPath));
        files.delete(from);
        files.set(to, value);
        return Effect.void;
      },
      remove: (path, options) => {
        const key = normalize(path);
        const existed = files.delete(key) || dirs.delete(key);
        return existed || options?.force
          ? Effect.void
          : Effect.fail(fsError("NotFound", "remove", path));
      },
      stat: (path) => {
        const key = normalize(path);
        if (!dirs.has(key) && !files.has(key)) {
          return Effect.fail(fsError("NotFound", "stat", path));
        }
        return Effect.succeed({
          type: dirs.has(key) ? "Directory" : "File",
          mtime: Option.none(),
          atime: Option.none(),
          birthtime: Option.none(),
          dev: 0n,
          ino: Option.none(),
          mode: 0,
          nlink: Option.none(),
          uid: Option.none(),
          gid: Option.none(),
          rdev: Option.none(),
          size: ByteSize.bytes(0),
          blksize: Option.none(),
          blocks: Option.none(),
        });
      },
    });

    return { files, dirs, layer: Layer.mergeAll(fsLayer, Path.layer, SecureRandom.layerWebCrypto) };
  }

  const statusJsonFor = (host: string) =>
    JSON.stringify({
      BackendState: "Running",
      Self: { DNSName: `${host}.`, CapMap: { https: [] } },
    });

  it.effect("turns spawn defects into typed spawn failures", () => {
    // A non-directory entry on PATH makes node's spawn throw ENOTDIR
    // synchronously. The platform spawner calls `NodeChildProcess.spawn` from
    // inside an `Effect.callback` registration, so that throw arrives as a
    // defect rather than a typed error - the shape reproduced here.
    const defect = Object.assign(new Error("spawn tailscale ENOTDIR"), { code: "ENOTDIR" });
    const layer = layerSpawner(
      ChildProcessSpawner.make(() =>
        Effect.callback<never, never>(() => {
          throw defect;
        }),
      ),
    );
    const serveDefectLayer = layerSpawner(
      ChildProcessSpawner.make((command) => {
        if (command._tag === "StandardCommand" && command.args[0] === "status") {
          return Effect.succeed(mockHandle({ stdout: statusJsonFor("host-a.tail.ts.net") }));
        }
        return Effect.callback<never, never>(() => {
          throw defect;
        });
      }),
    );

    return Effect.gen(function* () {
      const statusError = yield* readTailscaleStatus.pipe(Effect.flip, Effect.provide(layer));
      assert.instanceOf(statusError, TailscaleCommandSpawnError);
      assert.equal(statusError.subcommand, "status");
      assert.strictEqual(statusError.cause, defect);

      const mem = makeMemoryFs();
      const ownership = yield* makeTailscaleServeOwnership("/state").pipe(
        Effect.provide(Layer.merge(mem.layer, serveDefectLayer)),
      );
      const serveError = yield* ownership
        .publish({ servePort: 8443, mount: "/", localHost: "127.0.0.1", localPort: 13773 })
        .pipe(Effect.flip);
      assert.instanceOf(serveError, TailscaleCommandSpawnError);
      assert.equal(serveError.subcommand, "serve");
      assert.strictEqual(serveError.cause, defect);

      const degraded = yield* readTailscaleStatus.pipe(
        Effect.orElseSucceed(() => null),
        Effect.provide(layer),
      );
      assert.equal(degraded, null);
    });
  });

  it.effect("keeps nonzero exit diagnostics structured", () => {
    const layer = layerMockSpawner(() => ({
      code: 7,
      stderr: "not logged in tskey-auth-secret-token-value",
    }));

    return Effect.gen(function* () {
      const error = yield* readTailscaleStatus.pipe(Effect.flip, Effect.provide(layer));

      assert.instanceOf(error, TailscaleCommandExitError);
      assert.equal(error.executable, "tailscale");
      assert.equal(error.subcommand, "status");
      assert.equal(error.argumentCount, 2);
      assert.equal(error.exitCode, 7);
      assert.equal(error.stdoutLength, 0);
      assert.equal(error.stderrLength, 43);
      assert.notProperty(error, "command");
      assert.notProperty(error, "stderr");
      assert.notInclude(error.message, "tskey-auth-secret-token-value");
      assert.equal(error.message, "tailscale status exited with code 7.");
      assert.equal(error.stderrDiagnostic, "not-logged-in");
      assertCarriesNoSecret(error, "tskey-auth-secret-token-value");
    });
  });

  // regression: #34736 - a full stdout pipe blocks the child before it exits.
  it.effect("drains serve stdout so a long success summary does not time out", () =>
    Effect.gen(function* () {
      const stdoutDrained = yield* Deferred.make<void>();
      const layer = layerSpawner(
        ChildProcessSpawner.make((command) => {
          if (command._tag === "StandardCommand" && command.args[0] === "status") {
            return Effect.succeed(mockHandle({ stdout: statusJsonFor("example.ts.net") }));
          }
          if (
            command._tag === "StandardCommand" &&
            command.args[0] === "serve" &&
            command.args[1] === "status"
          ) {
            return Effect.succeed(mockHandle({ stdout: "{}" }));
          }
          return Effect.succeed(
            ChildProcessSpawner.makeHandle({
              pid: ChildProcessSpawner.ProcessId(1),
              exitCode: Deferred.await(stdoutDrained).pipe(
                Effect.as(ChildProcessSpawner.ExitCode(0)),
              ),
              isRunning: Effect.succeed(true),
              kill: () => Effect.void,
              unref: Effect.succeed(Effect.void),
              stdin: Sink.drain,
              stdout: Stream.make(encoder.encode("https://example.ts.net/\n")).pipe(
                Stream.ensuring(Deferred.succeed(stdoutDrained, undefined)),
              ),
              stderr: Stream.empty,
              all: Stream.empty,
              getInputFd: () => Sink.drain,
              getOutputFd: () => Stream.empty,
            }),
          );
        }),
      );

      const mem = makeMemoryFs();
      const ownership = yield* makeTailscaleServeOwnership("/state").pipe(
        Effect.provide(Layer.merge(mem.layer, layer)),
      );
      const fiber = yield* ownership
        .publish({ servePort: 443, mount: "/", localHost: "127.0.0.1", localPort: 3773 })
        .pipe(Effect.exit, Effect.forkChild);
      yield* TestClock.adjust("11 seconds");
      const exit = yield* Fiber.join(fiber);
      assert.isTrue(Exit.isSuccess(exit), String(exit));
    }),
  );

  // regression: #35510 - without the https capability `tailscale serve` prints an
  // enablement notice, writes no Serve config, and still exits 0.
  it.effect("fails serve when the tailnet has not enabled HTTPS", () => {
    const layer = layerMockSpawner((_command, args) => {
      if (args[0] === "status") {
        return {
          stdout:
            '{"BackendState":"Running","Self":{"DNSName":"desktop.tail.ts.net.","CapMap":{}}}',
        };
      }
      if (args[1] === "status") return { stdout: "{}\n" };
      return { stdout: "\nYou don't have permission to enable this feature.\n" };
    });

    return Effect.gen(function* () {
      const mem = makeMemoryFs();
      const ownership = yield* makeTailscaleServeOwnership("/state").pipe(
        Effect.provide(Layer.merge(mem.layer, layer)),
      );
      const error = yield* ownership
        .publish({ servePort: 443, mount: "/", localHost: "127.0.0.1", localPort: 3773 })
        .pipe(Effect.flip);
      assert.instanceOf(error, TailscaleServeHttpsDisabledError);
    });
  });

  // regression: #21609 - without forceKillAfter a timed-out probe only gets
  // SIGTERM, so a group member that ignores it outlives the call.
  it.effect("escalates timed-out probes to SIGKILL", () => {
    const killGraces: Array<number | undefined> = [];
    const layer = layerSpawner(
      ChildProcessSpawner.make((command) => {
        if (command._tag === "StandardCommand") {
          const { forceKillAfter } = command.options;
          killGraces.push(
            forceKillAfter === undefined
              ? undefined
              : Duration.toMillis(Duration.fromInputUnsafe(forceKillAfter)),
          );
          if (command.args[0] === "status") {
            return Effect.succeed(mockHandle({ stdout: statusJsonFor("host-a.tail.ts.net") }));
          }
        }
        return Effect.succeed(mockHandle({ stdout: "{}" }));
      }),
    );

    return Effect.gen(function* () {
      yield* readTailscaleStatus.pipe(Effect.provide(layer));
      yield* readTailscaleSshEnabled.pipe(Effect.provide(layer));
      const mem = makeMemoryFs();
      const ownership = yield* makeTailscaleServeOwnership("/state").pipe(
        Effect.provide(Layer.merge(mem.layer, layer)),
      );
      yield* ownership.publish({
        servePort: 443,
        mount: "/",
        localHost: "127.0.0.1",
        localPort: 45_678,
      });
      assert.deepEqual(killGraces, [500, 500, 500, 500, 500]);
    });
  });

  describe("TailscaleServeOwnership", () => {
    const serveStatusFor = (
      routes: ReadonlyArray<{
        readonly host: string;
        readonly servePort: number;
        readonly mount?: string;
        readonly proxy: string;
      }>,
    ) => {
      const web: Record<string, { Handlers: Record<string, { Proxy: string }> }> = {};
      for (const route of routes) {
        const key = `${route.host}:${route.servePort}`;
        web[key] ??= { Handlers: {} };
        web[key].Handlers[route.mount ?? "/"] = { Proxy: route.proxy };
      }
      return JSON.stringify({ Web: web });
    };

    it("matches live Serve routes by exact hostname, mount, port, and target", () => {
      const raw = serveStatusFor([
        { host: "box.tail.ts.net", servePort: 443, mount: "/", proxy: "http://127.0.0.1:3773" },
      ]);
      assert.equal(
        inspectTailscaleServeRoute(raw, {
          magicDnsName: "BOX.tail.ts.net.",
          servePort: 443,
          mount: "/",
          localHost: "127.0.0.1",
          localPort: 3773,
        }),
        "matches",
      );
      assert.equal(
        inspectTailscaleServeRoute(raw, {
          magicDnsName: "other.tail.ts.net",
          servePort: 443,
          mount: "/",
          localHost: "127.0.0.1",
          localPort: 3773,
        }),
        "absent",
      );
      assert.equal(
        inspectTailscaleServeRoute(raw, {
          magicDnsName: "box.tail.ts.net",
          servePort: 443,
          mount: "/",
          localHost: "127.0.0.1",
          localPort: 9999,
        }),
        "other",
      );
    });

    it.effect(
      "[control:s2-serve-recovery] handles borrowed manual routes, interrupted publish intent, ambiguous live matches, and confirmed sweeps",
      () =>
        Effect.gen(function* () {
          const mem = makeMemoryFs();
          const stateDir = "/state";
          const routesFile = `${stateDir}/${TAILSCALE_SERVE_ROUTES_FILENAME}`;
          const calls: Array<ReadonlyArray<string>> = [];
          let liveRoutes: Array<{
            host: string;
            servePort: number;
            mount?: string;
            proxy: string;
          }> = [{ host: "box.tail.ts.net", servePort: 443, proxy: "http://127.0.0.1:3773" }];
          let blockServeBg: {
            readonly started: Deferred.Deferred<void>;
            readonly release: Deferred.Deferred<void>;
            readonly createRouteFirst: boolean;
          } | null = null;

          const spawner = ChildProcessSpawner.make((command) => {
            const { args } = command as unknown as { readonly args: ReadonlyArray<string> };
            calls.push(args);
            if (args[0] === "status") {
              return Effect.succeed(mockHandle({ stdout: statusJsonFor("box.tail.ts.net") }));
            }
            if (args[0] === "serve" && args[1] === "status") {
              return Effect.succeed(mockHandle({ stdout: serveStatusFor(liveRoutes) }));
            }
            if (args[0] === "serve" && args[1] === "--bg") {
              const servePort = Number(args.find((a) => a.startsWith("--https="))!.slice(8));
              const proxy = args[args.length - 1]!;
              if (blockServeBg !== null) {
                const gate = blockServeBg;
                if (gate.createRouteFirst) {
                  liveRoutes = [
                    ...liveRoutes.filter((r) => r.servePort !== servePort),
                    { host: "box.tail.ts.net", servePort, proxy },
                  ];
                }
                return Effect.gen(function* () {
                  yield* Deferred.succeed(gate.started, undefined);
                  yield* Deferred.await(gate.release);
                  return mockHandle({ stdout: "" });
                });
              }
              liveRoutes = [
                ...liveRoutes.filter((r) => r.servePort !== servePort),
                { host: "box.tail.ts.net", servePort, proxy },
              ];
              return Effect.succeed(mockHandle({ stdout: "" }));
            }
            if (args[0] === "serve" && args[args.length - 1] === "off") {
              const servePort = Number(args.find((a) => a.startsWith("--https="))!.slice(8));
              liveRoutes = liveRoutes.filter((r) => r.servePort !== servePort);
              return Effect.succeed(mockHandle({ stdout: "" }));
            }
            return Effect.succeed(mockHandle({ stdout: "" }));
          });

          const env = Layer.merge(mem.layer, layerSpawner(spawner));
          const ownership = yield* makeTailscaleServeOwnership(stateDir).pipe(Effect.provide(env));

          // 1. Pre-existing identical manual route is borrowed; no provenance written and no serve --bg or off calls.
          const borrowed = yield* ownership.publish({
            servePort: 443,
            localHost: "127.0.0.1",
            localPort: 3773,
          });
          assert.equal(borrowed.kind, "borrowed");
          assert.isUndefined(mem.files.get(routesFile));
          assert.isFalse(calls.some((a) => a[1] === "--bg"));
          assert.equal(yield* ownership.release(borrowed), "held-by-other");
          assert.isFalse(calls.some((a) => a[a.length - 1] === "off"));

          // 2. Interrupt publish after writing intent before Serve creates a route -> sweep clears abandoned intent.
          liveRoutes = [];
          calls.length = 0;
          const gateBefore = {
            started: yield* Deferred.make<void>(),
            release: yield* Deferred.make<void>(),
            createRouteFirst: false,
          };
          blockServeBg = gateBefore;
          const fiber1 = yield* ownership
            .publish({ servePort: 443, localHost: "127.0.0.1", localPort: 3773 })
            .pipe(Effect.forkChild);
          yield* Deferred.await(gateBefore.started);
          assert.include(mem.files.get(routesFile) ?? "", '"state":"publishing"');
          yield* Fiber.interrupt(fiber1);
          blockServeBg = null;

          const sweepAbsent = yield* ownership.sweepRecorded;
          assert.deepEqual(sweepAbsent, {
            closed: 0,
            cleared: 1,
            retained: 0,
            skippedNoRecord: false,
          });
          assert.isUndefined(mem.files.get(routesFile));
          assert.isFalse(calls.some((a) => a[a.length - 1] === "off"));

          // 3. Interrupt publish after Serve creates a route (or manual route appears after intent) -> sweep retains record, zero off calls.
          liveRoutes = [];
          calls.length = 0;
          const gateAfter = {
            started: yield* Deferred.make<void>(),
            release: yield* Deferred.make<void>(),
            createRouteFirst: true,
          };
          blockServeBg = gateAfter;
          const fiber2 = yield* ownership
            .publish({ servePort: 443, localHost: "127.0.0.1", localPort: 3773 })
            .pipe(Effect.forkChild);
          yield* Deferred.await(gateAfter.started);
          yield* Fiber.interrupt(fiber2);
          blockServeBg = null;

          const sweepAmbiguous = yield* ownership.sweepRecorded;
          assert.deepEqual(sweepAmbiguous, {
            closed: 0,
            cleared: 0,
            retained: 1,
            skippedNoRecord: false,
          });
          assert.isDefined(mem.files.get(routesFile));
          assert.isFalse(calls.some((a) => a[a.length - 1] === "off"));

          // 4. Confirmed owned publish -> restart sweep closes it and removes the provenance file.
          mem.files.delete(routesFile);
          liveRoutes = [];
          calls.length = 0;
          const owned = yield* ownership.publish({
            servePort: 443,
            localHost: "127.0.0.1",
            localPort: 3773,
          });
          assert.equal(owned.kind, "owned");
          assert.include(mem.files.get(routesFile) ?? "", '"state":"owned"');

          const sweepOwned = yield* ownership.sweepRecorded;
          assert.deepEqual(sweepOwned, {
            closed: 1,
            cleared: 0,
            retained: 0,
            skippedNoRecord: false,
          });
          assert.deepEqual(liveRoutes, []);
          assert.isUndefined(mem.files.get(routesFile));
          assert.isTrue(calls.some((a) => a[a.length - 1] === "off"));
        }),
    );

    it.effect(
      "[control:s2-serve-concurrency] serializes writers, preserves separate ports, and rejects stale shutdown releases",
      () =>
        Effect.gen(function* () {
          const mem = makeMemoryFs();
          const stateDir = "/state-concurrent";
          const routesFile = `${stateDir}/${TAILSCALE_SERVE_ROUTES_FILENAME}`;
          const offCalls: Array<ReadonlyArray<string>> = [];
          let liveRoutes: Array<{ host: string; servePort: number; proxy: string }> = [];

          const spawner = ChildProcessSpawner.make((command) => {
            const { args } = command as unknown as { readonly args: ReadonlyArray<string> };
            if (args[0] === "status") {
              return Effect.succeed(mockHandle({ stdout: statusJsonFor("box.tail.ts.net") }));
            }
            if (args[0] === "serve" && args[1] === "status") {
              return Effect.succeed(mockHandle({ stdout: serveStatusFor(liveRoutes) }));
            }
            if (args[0] === "serve" && args[1] === "--bg") {
              const servePort = Number(args.find((a) => a.startsWith("--https="))!.slice(8));
              const proxy = args[args.length - 1]!;
              liveRoutes = [
                ...liveRoutes.filter((r) => r.servePort !== servePort),
                { host: "box.tail.ts.net", servePort, proxy },
              ];
              return Effect.succeed(mockHandle({ stdout: "" }));
            }
            if (args[0] === "serve" && args[args.length - 1] === "off") {
              offCalls.push(args);
              const servePort = Number(args.find((a) => a.startsWith("--https="))!.slice(8));
              liveRoutes = liveRoutes.filter((r) => r.servePort !== servePort);
              return Effect.succeed(mockHandle({ stdout: "" }));
            }
            return Effect.succeed(mockHandle({ stdout: "" }));
          });

          const env = Layer.merge(mem.layer, layerSpawner(spawner));
          const serverOwner = yield* makeTailscaleServeOwnership(stateDir).pipe(
            Effect.provide(env),
          );
          const cliOwner = yield* makeTailscaleServeOwnership(stateDir).pipe(Effect.provide(env));

          // Separate ports coexist cleanly.
          const lease443A = yield* serverOwner.publish({
            servePort: 443,
            localHost: "127.0.0.1",
            localPort: 3773,
          });
          const lease8443 = yield* cliOwner.publish({
            servePort: 8443,
            localHost: "127.0.0.1",
            localPort: 3774,
          });
          assert.equal(liveRoutes.length, 2);

          // Newer publisher takes over port 443 -> stale lease443A release must be rejected with zero off calls.
          const lease443B = yield* cliOwner.publish({
            servePort: 443,
            localHost: "127.0.0.1",
            localPort: 3775,
          });
          assert.equal(yield* serverOwner.release(lease443A), "stale");
          assert.equal(offCalls.length, 0);
          assert.equal(liveRoutes.find((r) => r.servePort === 443)?.proxy, "http://127.0.0.1:3775");

          // Active owner closes only its own port, leaving 8443 untouched.
          assert.equal(yield* cliOwner.release(lease443B), "closed");
          assert.equal(offCalls.length, 1);
          assert.deepEqual(
            liveRoutes.map((r) => r.servePort),
            [8443],
          );

          // External retarget of 8443 causes release to skip off and clear stale record.
          liveRoutes = [
            { host: "box.tail.ts.net", servePort: 8443, proxy: "http://127.0.0.1:9999" },
          ];
          assert.equal(yield* cliOwner.release(lease8443), "held-by-other");
          assert.equal(offCalls.length, 1);
          assert.isUndefined(mem.files.get(routesFile));

          // Contended directory lock timeout refuses publish, sweep, and release without touching routes or spawning tailscale.
          const activeLease = yield* serverOwner.publish({
            servePort: 443,
            localHost: "127.0.0.1",
            localPort: 3773,
          });
          const routesBeforeContention = mem.files.get(routesFile);
          assert.isDefined(routesBeforeContention);
          const lockDir = `${stateDir}/tailscale-serve-routes.lock`;
          mem.dirs.add(lockDir);
          const offCountBefore = offCalls.length;
          const liveBefore = [...liveRoutes];

          const publishFiber = yield* Effect.forkChild(
            cliOwner
              .publish({ servePort: 9443, localHost: "127.0.0.1", localPort: 3776 })
              .pipe(Effect.flip),
          );
          yield* TestClock.adjust(Duration.seconds(25));
          const lockTimeoutError = yield* Fiber.join(publishFiber);
          assert.instanceOf(lockTimeoutError, TailscaleStatusParseError);
          assert.equal(mem.files.get(routesFile), routesBeforeContention);
          assert.deepEqual(liveRoutes, liveBefore);
          assert.isTrue(mem.dirs.has(lockDir));

          const sweepFiber = yield* Effect.forkChild(cliOwner.sweepRecorded);
          yield* TestClock.adjust(Duration.seconds(25));
          const contendedSweep = yield* Fiber.join(sweepFiber);
          assert.deepEqual(contendedSweep, {
            closed: 0,
            cleared: 0,
            retained: 1,
            skippedNoRecord: false,
          });
          assert.equal(offCalls.length, offCountBefore);
          assert.equal(mem.files.get(routesFile), routesBeforeContention);
          assert.isTrue(mem.dirs.has(lockDir));

          const releaseFiber = yield* Effect.forkChild(serverOwner.release(activeLease));
          yield* TestClock.adjust(Duration.seconds(25));
          assert.equal(yield* Fiber.join(releaseFiber), "error");
          assert.equal(offCalls.length, offCountBefore);
          assert.equal(mem.files.get(routesFile), routesBeforeContention);
          assert.isTrue(mem.dirs.has(lockDir));
        }),
    );

    it.effect(
      "[control:s2-serve-verification] spawns zero processes without a record, blocks MagicDNS mismatch and status errors, and cleans up once host matches",
      () =>
        Effect.gen(function* () {
          const mem = makeMemoryFs();
          const stateDir = "/state-verify";
          const routesFile = `${stateDir}/${TAILSCALE_SERVE_ROUTES_FILENAME}`;
          const calls: Array<ReadonlyArray<string>> = [];
          let activeHost = "old.tail.ts.net";
          let statusError = false;
          let liveRoutes: Array<{ host: string; servePort: number; proxy: string }> = [];

          const spawner = ChildProcessSpawner.make((command) => {
            const { args } = command as unknown as { readonly args: ReadonlyArray<string> };
            calls.push(args);
            if (statusError) {
              return Effect.succeed(mockHandle({ code: 1, stderr: "permission denied" }));
            }
            if (args[0] === "status") {
              return Effect.succeed(mockHandle({ stdout: statusJsonFor(activeHost) }));
            }
            if (args[0] === "serve" && args[1] === "status") {
              return Effect.succeed(mockHandle({ stdout: serveStatusFor(liveRoutes) }));
            }
            if (args[0] === "serve" && args[1] === "--bg") {
              const servePort = Number(args.find((a) => a.startsWith("--https="))!.slice(8));
              const proxy = args[args.length - 1]!;
              liveRoutes = [
                ...liveRoutes.filter((r) => !(r.host === activeHost && r.servePort === servePort)),
                { host: activeHost, servePort, proxy },
              ];
              return Effect.succeed(mockHandle({ stdout: "" }));
            }
            if (args[0] === "serve" && args[args.length - 1] === "off") {
              const servePort = Number(args.find((a) => a.startsWith("--https="))!.slice(8));
              liveRoutes = liveRoutes.filter(
                (r) => !(r.host === activeHost && r.servePort === servePort),
              );
              return Effect.succeed(mockHandle({ stdout: "" }));
            }
            return Effect.succeed(mockHandle({ stdout: "" }));
          });

          const env = Layer.merge(mem.layer, layerSpawner(spawner));
          const ownership = yield* makeTailscaleServeOwnership(stateDir).pipe(Effect.provide(env));

          // 1. With no provenance record, sweep spawns ZERO tailscale subprocesses.
          const emptySweep = yield* ownership.sweepRecorded;
          assert.deepEqual(emptySweep, {
            closed: 0,
            cleared: 0,
            retained: 0,
            skippedNoRecord: true,
          });
          assert.deepEqual(calls, []);

          // 2. Publish on old.tail.ts.net, then rename node to new.tail.ts.net with an identical route on new.tail.ts.net.
          yield* ownership.publish({ servePort: 443, localHost: "127.0.0.1", localPort: 3773 });
          activeHost = "new.tail.ts.net";
          liveRoutes.push({
            host: "new.tail.ts.net",
            servePort: 443,
            proxy: "http://127.0.0.1:3773",
          });
          calls.length = 0;

          const mismatchSweep = yield* ownership.sweepRecorded;
          assert.deepEqual(mismatchSweep, {
            closed: 0,
            cleared: 0,
            retained: 1,
            skippedNoRecord: false,
          });
          assert.isFalse(calls.some((a) => a[a.length - 1] === "off"));
          assert.isDefined(mem.files.get(routesFile));

          // 3. Status/permission error retains the record with zero off calls.
          statusError = true;
          calls.length = 0;
          const deniedSweep = yield* ownership.sweepRecorded;
          assert.deepEqual(deniedSweep, {
            closed: 0,
            cleared: 0,
            retained: 1,
            skippedNoRecord: false,
          });
          assert.isFalse(calls.some((a) => a[a.length - 1] === "off"));

          // 4. Restore matching hostname and status -> sweep closes old.tail.ts.net route and clears record, leaving new.tail.ts.net intact.
          statusError = false;
          activeHost = "old.tail.ts.net";
          calls.length = 0;
          const restoredSweep = yield* ownership.sweepRecorded;
          assert.deepEqual(restoredSweep, {
            closed: 1,
            cleared: 0,
            retained: 0,
            skippedNoRecord: false,
          });
          assert.isUndefined(mem.files.get(routesFile));
          assert.deepEqual(
            liveRoutes.map((r) => r.host),
            ["new.tail.ts.net"],
          );
        }),
    );
  });
});
