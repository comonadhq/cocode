// oxlint-disable effecttsgo/node-builtin-import -- Exercises real POSIX directory lock semantics in temp directories without adding @effect/platform-node to @cocode/tailscale.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { assert, describe, it } from "@effect/vitest";
import * as ByteSize from "effect/ByteSize";
import * as Clock from "effect/Clock";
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
import * as Scope from "effect/Scope";
import * as PlatformError from "effect/PlatformError";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as TestClock from "effect/testing/TestClock";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as NetService from "@cocode/shared/Net";
import * as HostProcess from "@cocode/shared/HostProcess";

import {
  disableOwnedTailscaleServe,
  ensureTailscaleServe,
  inspectTailscaleServeRoute,
  manageTailscaleServe,
  TailscaleServeOwnership,
  makeTailscaleServeOwnership,
  parseTailscaleServeRootHolders,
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
    exitStatus: Effect.succeed({
      _tag: "Exited",
      code: ChildProcessSpawner.ExitCode(result.code ?? 0),
    }),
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
  it.effect("tells this server from any other HTTPS answer on the Serve URL", () =>
    Effect.gen(function* () {
      const answerJson = (environmentId: string) =>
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
      const probeWith = (client: HttpClient.HttpClient) =>
        probeTailscaleHttpsEndpoint({
          baseUrl: "https://desktop.example.ts.net",
          environmentId: "this-environment",
        }).pipe(Effect.provideService(HttpClient.HttpClient, client));

      assert.equal(yield* probeWith(answerJson("this-environment")), "matched");
      assert.equal(yield* probeWith(answerJson("another-environment")), "other-https");

      // Headers alone prove HTTPS owns the port, even when the body never arrives.
      const stalledBody = yield* Effect.forkScoped(
        probeWith(
          HttpClient.make((request) =>
            Effect.succeed(
              HttpClientResponse.fromWeb(
                request,
                new Response(new ReadableStream({ start() {} }), { status: 200 }),
              ),
            ),
          ),
        ),
      );
      yield* TestClock.adjust(Duration.seconds(3));
      assert.equal(yield* Fiber.join(stalledBody), "other-https");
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
      { ours: true, host: "box.tailnet.ts.net" },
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
        stopped: false,
        magicDnsName: "desktop.tail.ts.net",
        tailnetIpv4Addresses: ["100.100.100.100"],
        httpsServeEnabled: null,
      });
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

  const mapNodeFsError = (method: string, path: string, cause: unknown) => {
    const code = (cause as NodeJS.ErrnoException | undefined)?.code;
    const tag =
      code === "ENOENT"
        ? "NotFound"
        : code === "EEXIST" || code === "ENOTEMPTY"
          ? "AlreadyExists"
          : code === "EACCES" || code === "EPERM"
            ? "PermissionDenied"
            : "Unknown";
    return PlatformError.systemError({
      _tag: tag,
      module: "FileSystem",
      method,
      pathOrDescriptor: path,
      cause,
    });
  };

  const makeTempFs = Effect.gen(function* () {
    const root = yield* Effect.acquireRelease(
      Effect.tryPromise({
        try: () => NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "cocode-tailscale-test-")),
        catch: (cause) => mapNodeFsError("makeTempDirectory", NodeOS.tmpdir(), cause),
      }),
      (dir) =>
        Effect.tryPromise({
          try: () => NodeFSP.rm(dir, { recursive: true, force: true }),
          catch: () => undefined,
        }).pipe(Effect.ignore),
    );

    const fsLayer = FileSystem.layerNoop({
      exists: (path) =>
        Effect.tryPromise({
          try: () => NodeFSP.access(path).then(() => true),
          catch: () => false,
        }).pipe(Effect.orElseSucceed(() => false)),
      makeDirectory: (path, options) =>
        Effect.tryPromise({
          try: () => NodeFSP.mkdir(path, { recursive: options?.recursive ?? false }).then(() => {}),
          catch: (cause) => mapNodeFsError("makeDirectory", path, cause),
        }),
      readDirectory: (path) =>
        Effect.tryPromise({
          try: () => NodeFSP.readdir(path),
          catch: (cause) => mapNodeFsError("readDirectory", path, cause),
        }),
      readFileString: (path) =>
        Effect.tryPromise({
          try: () => NodeFSP.readFile(path, "utf8"),
          catch: (cause) => mapNodeFsError("readFileString", path, cause),
        }),
      writeFileString: (path, data) =>
        Effect.tryPromise({
          try: () => NodeFSP.writeFile(path, data, "utf8"),
          catch: (cause) => mapNodeFsError("writeFileString", path, cause),
        }),
      rename: (oldPath, newPath) =>
        Effect.tryPromise({
          try: () => NodeFSP.rename(oldPath, newPath),
          catch: (cause) => mapNodeFsError("rename", oldPath, cause),
        }),
      remove: (path, options) =>
        Effect.tryPromise({
          try: () =>
            NodeFSP.rm(path, {
              recursive: options?.recursive ?? false,
              force: options?.force ?? false,
            }),
          catch: (cause) => mapNodeFsError("remove", path, cause),
        }),
      stat: (path) =>
        Effect.tryPromise({
          try: async () => {
            const info = await NodeFSP.stat(path);
            return {
              type: info.isDirectory() ? ("Directory" as const) : ("File" as const),
              mtime: Option.some(info.mtime),
              atime: Option.some(info.atime),
              birthtime: Option.some(info.birthtime),
              dev: BigInt(info.dev),
              ino: Option.none(),
              mode: info.mode,
              nlink: Option.none(),
              uid: Option.none(),
              gid: Option.none(),
              rdev: Option.none(),
              size: ByteSize.bytes(info.size),
              blksize: Option.none(),
              blocks: Option.none(),
            };
          },
          catch: (cause) => mapNodeFsError("stat", path, cause),
        }),
    });

    const readText = (path: string) =>
      Effect.tryPromise({
        try: () => NodeFSP.readFile(path, "utf8"),
        catch: () => undefined,
      }).pipe(Effect.orElseSucceed(() => undefined));

    const removePath = (path: string) =>
      Effect.tryPromise({
        try: () => NodeFSP.rm(path, { recursive: true, force: true }),
        catch: () => undefined,
      }).pipe(Effect.ignore);

    const readDir = (path: string) =>
      Effect.tryPromise({
        try: () => NodeFSP.readdir(path),
        catch: () => [] as Array<string>,
      }).pipe(Effect.orElseSucceed(() => [] as Array<string>));

    return {
      root,
      readText,
      removePath,
      readDir,
      layer: Layer.mergeAll(fsLayer, Path.layer, SecureRandom.layerWebCrypto),
    };
  });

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

      const tempFs = yield* makeTempFs;
      const ownership = yield* makeTailscaleServeOwnership(tempFs.root).pipe(
        Effect.provide(Layer.merge(tempFs.layer, serveDefectLayer)),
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
    }).pipe(Effect.scoped);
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
              exitStatus: Deferred.await(stdoutDrained).pipe(
                Effect.as({ _tag: "Exited", code: ChildProcessSpawner.ExitCode(0) }),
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

      const tempFs = yield* makeTempFs;
      const ownership = yield* makeTailscaleServeOwnership(tempFs.root).pipe(
        Effect.provide(Layer.merge(tempFs.layer, layer)),
      );
      const fiber = yield* ownership
        .publish({ servePort: 443, mount: "/", localHost: "127.0.0.1", localPort: 3773 })
        .pipe(Effect.exit, Effect.forkChild);
      yield* TestClock.adjust("11 seconds");
      const exit = yield* Fiber.join(fiber);
      assert.isTrue(Exit.isSuccess(exit), String(exit));
    }).pipe(Effect.scoped),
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
      const tempFs = yield* makeTempFs;
      const ownership = yield* makeTailscaleServeOwnership(tempFs.root).pipe(
        Effect.provide(Layer.merge(tempFs.layer, layer)),
      );
      const error = yield* ownership
        .publish({ servePort: 443, mount: "/", localHost: "127.0.0.1", localPort: 3773 })
        .pipe(Effect.flip);
      assert.instanceOf(error, TailscaleServeHttpsDisabledError);
    }).pipe(Effect.scoped);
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
      const tempFs = yield* makeTempFs;
      const ownership = yield* makeTailscaleServeOwnership(tempFs.root).pipe(
        Effect.provide(Layer.merge(tempFs.layer, layer)),
      );
      yield* ownership.publish({
        servePort: 443,
        mount: "/",
        localHost: "127.0.0.1",
        localPort: 45_678,
      });
      assert.deepEqual(killGraces, [500, 500, 500, 500, 500]);
    }).pipe(Effect.scoped);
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

    it.effect(
      "[control:sync-fix-53127-serve] preserves a live Serve route and releases only the replacement",
      () =>
        Effect.gen(function* () {
          let live = true;
          const steps: string[] = [];
          const layer = Layer.mergeAll(
            layerMockSpawner(() => ({
              stdout: serveStatusFor([
                { host: "box.tail.ts.net", servePort: 8443, proxy: "http://127.0.0.1:9000" },
              ]),
            })),
            Layer.mock(NetService.NetService)({
              hasListenerOnHost: (port) => Effect.succeed(port === 9000 && live),
            }),
            Layer.mock(TailscaleServeOwnership)({
              publish: (route) =>
                Effect.sync(() => {
                  steps.push("publish " + route.localPort);
                  return {
                    ...route,
                    kind: "owned" as const,
                    ownerId: "new",
                    magicDnsName: "box.tail.ts.net",
                    mount: "/",
                  };
                }),
              release: (lease) =>
                Effect.sync(() => {
                  steps.push("release " + lease.localPort);
                  return "closed" as const;
                }),
            }),
          );
          yield* Effect.gen(function* () {
            const published = yield* manageTailscaleServe({
              localHost: "127.0.0.1",
              localPort: 3773,
              servePort: 8443,
            });
            assert.isFalse(published);
            assert.deepEqual(steps, []);
            live = false;
            yield* TestClock.adjust("30 seconds");
            assert.deepEqual(steps, ["publish 3773"]);
          }).pipe(Effect.scoped, Effect.provide(layer));
          assert.deepEqual(steps, ["publish 3773", "release 3773"]);
        }),
    );

    it.effect.each(["read", "publish", "slow", "unsupported"] as const)(
      "[control:sync-fix-51116] repairs an empty Serve port after a startup %s",
      (scenario) =>
        Effect.gen(function* () {
          let reads = 0;
          let publishes = 0;
          let releases = 0;
          const layer = Layer.mergeAll(
            layerSpawner(
              ChildProcessSpawner.make(() =>
                Effect.gen(function* () {
                  reads++;
                  if (reads === 1) {
                    if (scenario === "read") return mockHandle({ code: 1 });
                    if (scenario === "slow") yield* Effect.sleep("5 seconds");
                  }
                  return mockHandle({ stdout: "{}" });
                }),
              ),
            ),
            Layer.mock(NetService.NetService)({}),
            Layer.mock(TailscaleServeOwnership)({
              publish: (route) =>
                Effect.gen(function* () {
                  publishes++;
                  if (scenario === "publish" && publishes === 1)
                    return yield* new TailscaleStatusParseError({ cause: "temporary" });
                  if (scenario === "unsupported")
                    return yield* new TailscaleCommandExitError({
                      executable: "tailscale",
                      subcommand: "serve",
                      argumentCount: 3,
                      exitCode: 1,
                      stderrLength: 18,
                      stderrDiagnostic: "unsupported-target",
                    });
                  return {
                    ...route,
                    kind: "owned" as const,
                    ownerId: "new",
                    magicDnsName: "box.tail.ts.net",
                    mount: "/",
                  };
                }),
              release: () =>
                Effect.sync(() => {
                  releases++;
                  return "closed" as const;
                }),
            }),
          );
          yield* Effect.gen(function* () {
            const setup = yield* manageTailscaleServe({
              localHost: "127.0.0.1",
              localPort: 3773,
              servePort: 8443,
            }).pipe(Effect.forkChild);
            yield* TestClock.adjust("5 seconds");
            const published = yield* Fiber.join(setup);
            assert.equal(published, scenario === "slow");
            assert.equal(publishes, scenario === "read" ? 0 : 1);
            if (scenario !== "slow") yield* TestClock.adjust("30 seconds");
            assert.equal(publishes, scenario === "publish" ? 2 : 1);
          }).pipe(Effect.scoped, Effect.provide(layer));
          assert.equal(releases, scenario === "unsupported" ? 0 : 1);
        }),
    );

    it.effect("counts a route that already reaches this server as published", () => {
      const layer = Layer.mergeAll(
        layerMockSpawner(() => ({
          stdout: serveStatusFor([
            { host: "box.tail.ts.net", servePort: 8443, proxy: "http://127.0.0.1:3773" },
          ]),
        })),
        Layer.mock(NetService.NetService)({}),
        Layer.mock(TailscaleServeOwnership)({
          publish: () => Effect.fail(new TailscaleStatusParseError({ cause: "access denied" })),
        }),
      );
      return Effect.gen(function* () {
        assert.isTrue(
          yield* manageTailscaleServe({
            localHost: "127.0.0.1",
            localPort: 3773,
            servePort: 8443,
          }),
        );
      }).pipe(Effect.scoped, Effect.provide(layer));
    });

    it.effect("finishes macOS shutdown while Tailscale does not answer", () =>
      Effect.gen(function* () {
        const releasing = yield* Deferred.make<void>();
        const layer = Layer.mergeAll(
          layerMockSpawner(() => ({ stdout: "{}" })),
          Layer.succeed(HostProcess.Platform, "darwin"),
          Layer.mock(NetService.NetService)({}),
          Layer.mock(TailscaleServeOwnership)({
            publish: (route) =>
              Effect.succeed({
                ...route,
                kind: "owned" as const,
                ownerId: "new",
                magicDnsName: "box.tail.ts.net",
                mount: "/",
              }),
            release: () =>
              Deferred.succeed(releasing, undefined).pipe(Effect.andThen(Effect.never)),
          }),
        );
        const closing = yield* manageTailscaleServe({
          localHost: "127.0.0.1",
          localPort: 3773,
          servePort: 8443,
        }).pipe(Effect.scoped, Effect.provide(layer), Effect.forkChild);
        yield* Deferred.await(releasing);
        yield* TestClock.adjust("750 millis");
        assert.isTrue(yield* Fiber.join(closing));
      }),
    );

    const layerSpawnerOwnership = (spawnerLayer: ReturnType<typeof layerMockSpawner>) =>
      Layer.mock(TailscaleServeOwnership)({
        publish: (route) =>
          Effect.gen(function* () {
            const status = yield* readTailscaleStatus;
            yield* ensureTailscaleServe({
              localHost: route.localHost,
              localPort: route.localPort,
              servePort: route.servePort,
              status,
            });
            return {
              kind: "owned" as const,
              ownerId: "spawner-owned",
              magicDnsName: status.magicDnsName?.toLowerCase() ?? "desktop.tail.ts.net",
              servePort: route.servePort,
              mount: route.mount ?? "/",
              localHost: route.localHost,
              localPort: route.localPort,
            };
          }).pipe(Effect.provide(spawnerLayer)),
        release: (lease) =>
          Effect.gen(function* () {
            if (lease.kind === "borrowed") return "held-by-other" as const;
            const status = yield* readTailscaleStatus.pipe(Effect.orElseSucceed(() => null));
            if (status?.magicDnsName?.toLowerCase() !== lease.magicDnsName) {
              return "held-by-other" as const;
            }
            yield* disableOwnedTailscaleServe({
              servePort: lease.servePort,
              target: { host: lease.localHost, port: lease.localPort },
            });
            return "closed" as const;
          }).pipe(
            Effect.provide(spawnerLayer),
            Effect.orElseSucceed(() => "error" as const),
          ),
      });

    // regression: #64479 - another Tailscale account has no routes, which looked like an empty port.
    it.effect("manageTailscaleServe publishes only on the tailnet it was turned on for", () =>
      Effect.gen(function* () {
        let active = "home";
        let switchTo: string | null = null;
        let remembered: string | null = null;
        // Open to the internet, as a hand-run `tailscale funnel` leaves it.
        let funnel = true;
        const served = new Set<string>(["home"]);
        const spawnerLayer = layerMockSpawner((_command, args) => {
          if (args[0] === "status") {
            return { stdout: JSON.stringify({ Self: { DNSName: `desktop.${active}.ts.net.` } }) };
          }
          if (args[1] === "status") {
            const web = {
              [`desktop.${active}.ts.net:8443`]: {
                Handlers: { "/": { Proxy: "http://127.0.0.1:3773" } },
              },
            };
            const config = {
              TCP: { "8443": { HTTPS: true } },
              Web: web,
              AllowFunnel: { [`desktop.${active}.ts.net:8443`]: funnel },
            };
            return { stdout: JSON.stringify(served.has(active) ? config : {}) };
          }
          active = switchTo ?? active;
          switchTo = null;
          if (args.at(-1) === "off") served.delete(active);
          else {
            served.add(active);
            funnel = false;
          }
          return {};
        });
        const layer = Layer.mergeAll(
          spawnerLayer,
          Layer.mock(NetService.NetService, {}),
          layerSpawnerOwnership(spawnerLayer),
        );
        const start = manageTailscaleServe({
          localPort: 3773,
          servePort: 8443,
          tailnetStore: {
            read: Effect.sync(() => remembered),
            write: (tailnet) => Effect.sync(() => void (remembered = tailnet)),
            forget: Effect.sync(() => void (remembered = null)),
          },
        }).pipe(Effect.provide(layer));

        yield* Effect.gen(function* () {
          assert.isTrue(yield* start);
          assert.isFalse(funnel);
          active = "work";
          yield* TestClock.adjust("1 minute");
          assert.deepEqual([...served], ["home"]);
          active = "home";
          served.clear();
          yield* TestClock.adjust("30 seconds");
          assert.deepEqual([...served], ["home"]);
          served.clear();
          switchTo = "work";
          yield* TestClock.adjust("30 seconds");
          assert.equal(active, "work");
          assert.deepEqual([...served], []);
          // Published there by hand, so not ours to remove.
          served.add("work");
          yield* TestClock.adjust("30 seconds");
          assert.deepEqual([...served], ["work"]);
          served.clear();
          active = "home";
          yield* TestClock.adjust("30 seconds");
          active = "work";
        }).pipe(Effect.scoped);

        assert.isFalse(yield* start.pipe(Effect.scoped));
        assert.deepEqual([...served], ["home"]);
        assert.equal(remembered, "home.ts.net");
      }).pipe(Effect.scoped),
    );

    it.effect("manageTailscaleServe publishes under the new name after a machine rename", () =>
      Effect.gen(function* () {
        let machineName = "desktop.tail.ts.net";
        let routeNames = ["desktop.tail.ts.net"];
        let currentRoot: string | null = null;
        let serveBgCalls = 0;
        const spawnerLayer = layerMockSpawner((_command, args) => {
          if (args[0] === "status") {
            return { stdout: JSON.stringify({ Self: { DNSName: `${machineName}.` } }) };
          }
          if (args[1] === "status") {
            return {
              stdout:
                currentRoot === null
                  ? "{}"
                  : JSON.stringify({
                      TCP: { "8443": { HTTPS: true } },
                      Web: Object.fromEntries(
                        routeNames.map((name) => [
                          `${name}:8443`,
                          { Handlers: { "/": { Proxy: currentRoot } } },
                        ]),
                      ),
                    }),
            };
          }
          if (args.includes("--bg")) {
            serveBgCalls += 1;
            routeNames = [...new Set([...routeNames, machineName])];
            currentRoot = "http://127.0.0.1:3773";
          }
          if (args[args.length - 1] === "off") {
            currentRoot = null;
          }
          return { stdout: "" };
        });
        const layer = Layer.mergeAll(
          spawnerLayer,
          Layer.mock(NetService.NetService, {}),
          layerSpawnerOwnership(spawnerLayer),
        );
        const scope = yield* Scope.make("sequential");
        yield* manageTailscaleServe({ localPort: 3773, servePort: 8443 }).pipe(
          Scope.provide(scope),
          Effect.provide(layer),
        );
        machineName = "renamed.tail.ts.net";
        yield* TestClock.adjust(Duration.seconds(30));
        assert.deepEqual(routeNames, ["desktop.tail.ts.net", "renamed.tail.ts.net"]);

        yield* TestClock.adjust(Duration.seconds(30));
        assert.equal(serveBgCalls, 2, "a route under the current name is left alone");
        yield* Scope.close(scope, Exit.void);
      }).pipe(Effect.scoped),
    );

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
          const tempFs = yield* makeTempFs;
          const stateDir = tempFs.root;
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

          const env = Layer.merge(tempFs.layer, layerSpawner(spawner));
          const ownership = yield* makeTailscaleServeOwnership(stateDir).pipe(Effect.provide(env));

          // 1. Pre-existing identical manual route is borrowed; no provenance written and no serve --bg or off calls.
          const borrowed = yield* ownership.publish({
            servePort: 443,
            localHost: "127.0.0.1",
            localPort: 3773,
          });
          assert.equal(borrowed.kind, "borrowed");
          assert.isUndefined(yield* tempFs.readText(routesFile));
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
          assert.include((yield* tempFs.readText(routesFile)) ?? "", '"state":"publishing"');
          yield* Fiber.interrupt(fiber1);
          blockServeBg = null;

          const sweepAbsent = yield* ownership.sweepRecorded;
          assert.deepEqual(sweepAbsent, {
            closed: 0,
            cleared: 1,
            retained: 0,
            skippedNoRecord: false,
          });
          assert.isUndefined(yield* tempFs.readText(routesFile));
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
          assert.isDefined(yield* tempFs.readText(routesFile));
          assert.isFalse(calls.some((a) => a[a.length - 1] === "off"));

          // 4. Confirmed owned publish -> restart sweep closes it and removes the provenance file.
          yield* tempFs.removePath(routesFile);
          liveRoutes = [];
          calls.length = 0;
          const owned = yield* ownership.publish({
            servePort: 443,
            localHost: "127.0.0.1",
            localPort: 3773,
          });
          assert.equal(owned.kind, "owned");
          assert.include((yield* tempFs.readText(routesFile)) ?? "", '"state":"owned"');

          const sweepOwned = yield* ownership.sweepRecorded;
          assert.deepEqual(sweepOwned, {
            closed: 1,
            cleared: 0,
            retained: 0,
            skippedNoRecord: false,
          });
          assert.deepEqual(liveRoutes, []);
          assert.isUndefined(yield* tempFs.readText(routesFile));
          assert.isTrue(calls.some((a) => a[a.length - 1] === "off"));
        }).pipe(Effect.scoped),
    );

    it.effect(
      "[control:s2-serve-concurrency] serializes writers, preserves separate ports, and rejects stale shutdown releases",
      () =>
        Effect.gen(function* () {
          const tempFs = yield* makeTempFs;
          const stateDir = tempFs.root;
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

          const env = Layer.merge(tempFs.layer, layerSpawner(spawner));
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
          assert.isUndefined(yield* tempFs.readText(routesFile));

          // Live owner older than 30s is never evicted; contended publish, sweep, and release time out without mutating routes or spawning tailscale.
          const activeLease = yield* serverOwner.publish({
            servePort: 443,
            localHost: "127.0.0.1",
            localPort: 3773,
          });
          const routesBeforeContention = yield* tempFs.readText(routesFile);
          assert.isDefined(routesBeforeContention);
          const lockDir = `${stateDir}/tailscale-serve-routes.lock`;
          const liveOwnerEntry = `${process.pid}-active-sweep`;
          const baseFs = yield* FileSystem.FileSystem.pipe(Effect.provide(tempFs.layer));
          yield* baseFs.makeDirectory(lockDir);
          yield* baseFs.writeFileString(`${lockDir}/${liveOwnerEntry}`, "");
          const lockStat = yield* baseFs.stat(lockDir);
          const baseClock = yield* Clock.Clock;
          const agedFastClock = {
            ...baseClock,
            currentTimeMillis: Effect.succeed(
              Option.getOrThrow(lockStat.mtime).getTime() + 3_600_000,
            ),
            sleep: () => Effect.void,
          };
          const offCountBefore = offCalls.length;
          const liveBefore = [...liveRoutes];

          const lockTimeoutError = yield* cliOwner
            .publish({ servePort: 9443, localHost: "127.0.0.1", localPort: 3776 })
            .pipe(Effect.flip, Effect.provideService(Clock.Clock, agedFastClock));
          assert.instanceOf(lockTimeoutError, TailscaleStatusParseError);
          assert.equal(yield* tempFs.readText(routesFile), routesBeforeContention);
          assert.deepEqual(liveRoutes, liveBefore);
          assert.deepEqual(yield* tempFs.readDir(lockDir), [liveOwnerEntry]);

          const contendedSweep = yield* cliOwner.sweepRecorded.pipe(
            Effect.provideService(Clock.Clock, agedFastClock),
          );
          assert.deepEqual(contendedSweep, {
            closed: 0,
            cleared: 0,
            retained: 1,
            skippedNoRecord: false,
          });
          assert.equal(offCalls.length, offCountBefore);
          assert.equal(yield* tempFs.readText(routesFile), routesBeforeContention);
          assert.deepEqual(yield* tempFs.readDir(lockDir), [liveOwnerEntry]);

          assert.equal(
            yield* serverOwner
              .release(activeLease)
              .pipe(Effect.provideService(Clock.Clock, agedFastClock)),
            "error",
          );
          assert.equal(offCalls.length, offCountBefore);
          assert.equal(yield* tempFs.readText(routesFile), routesBeforeContention);
          assert.deepEqual(yield* tempFs.readDir(lockDir), [liveOwnerEntry]);

          // Stale lock from an exited PID is recovered without waiting on age, and never evicts a replacement lock.
          yield* baseFs.remove(`${lockDir}/${liveOwnerEntry}`);
          yield* baseFs.writeFileString(`${lockDir}/2147483647-exited-owner`, "");
          const recoveredLease = yield* cliOwner.publish({
            servePort: 9443,
            localHost: "127.0.0.1",
            localPort: 3776,
          });
          assert.equal(recoveredLease.kind, "owned");
          assert.isTrue(liveRoutes.some((r) => r.servePort === 9443));
          assert.deepEqual(yield* tempFs.readDir(lockDir), []);

          // Replacement lock preservation: if another live owner replaces a dead lock mid-recovery, contender cleanup leaves the replacement intact.
          const abandoned = "2147483647-abandoned";
          const replacement = `${process.pid}-replacement`;
          yield* baseFs.makeDirectory(lockDir);
          yield* baseFs.writeFileString(`${lockDir}/${abandoned}`, "");
          let swapped = false;
          const observedReplacement = yield* Deferred.make<void>();
          const racingFsLayer = Layer.mergeAll(
            Layer.succeed(FileSystem.FileSystem, {
              ...baseFs,
              readDirectory: (dir) =>
                baseFs.readDirectory(dir).pipe(
                  Effect.tap((entries) =>
                    Effect.gen(function* () {
                      if (dir !== lockDir) return;
                      if (swapped) {
                        assert.deepEqual(entries, [replacement]);
                        yield* Deferred.succeed(observedReplacement, undefined);
                        return;
                      }
                      swapped = true;
                      yield* baseFs.remove(lockDir, { recursive: true });
                      yield* baseFs.makeDirectory(lockDir);
                      yield* baseFs.writeFileString(`${lockDir}/${replacement}`, "");
                    }),
                  ),
                ),
            }),
            Path.layer,
            SecureRandom.layerWebCrypto,
          );
          const racingOwner = yield* makeTailscaleServeOwnership(stateDir).pipe(
            Effect.provide(Layer.merge(racingFsLayer, layerSpawner(spawner))),
          );
          const racingFiber = yield* Effect.forkChild(
            racingOwner
              .publish({ servePort: 9444, localHost: "127.0.0.1", localPort: 3777 })
              .pipe(Effect.provideService(Clock.Clock, agedFastClock)),
          );
          yield* Deferred.await(observedReplacement);
          yield* Fiber.interrupt(racingFiber);
          assert.deepEqual(yield* tempFs.readDir(lockDir), [replacement]);
        }).pipe(Effect.scoped),
    );

    it.effect(
      "[control:s2-serve-verification] spawns zero processes without a record, blocks MagicDNS mismatch and status errors, and cleans up once host matches",
      () =>
        Effect.gen(function* () {
          const tempFs = yield* makeTempFs;
          const stateDir = tempFs.root;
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

          const env = Layer.merge(tempFs.layer, layerSpawner(spawner));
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
          assert.isDefined(yield* tempFs.readText(routesFile));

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
          assert.isUndefined(yield* tempFs.readText(routesFile));
          assert.deepEqual(
            liveRoutes.map((r) => r.host),
            ["new.tail.ts.net"],
          );
        }).pipe(Effect.scoped),
    );
  });
});
