// @effect-diagnostics nodeBuiltinImport:off - Serves a fake release feed over real HTTP to install.sh.
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import * as NodeHttp from "node:http";

const collect = <E>(stream: Stream.Stream<Uint8Array, E>) =>
  stream.pipe(Stream.decodeText(), Stream.mkString);

const runInstall = Effect.fn("test.runInstall")(function* (releasesUrl: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* fs.makeTempDirectoryScoped();
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const child = yield* spawner.spawn(
    ChildProcess.make("sh", [path.join(import.meta.dirname, "install.sh")], {
      env: {
        PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
        HOME: home,
        COCODE_ACCESS_TOKEN: "tok",
        COCODE_RELEASES_URL: releasesUrl,
      },
      extendEnv: false,
    }),
  );
  const [stderr, exitCode] = yield* Effect.all(
    [collect(child.stderr), child.exitCode.pipe(Effect.map(Number))],
    { concurrency: "unbounded" },
  );
  return { stderr, exitCode };
}, Effect.scoped);

const listen = Effect.fn("test.listen")(function* (seen: Array<string | undefined>) {
  const server = NodeHttp.createServer((request, response) => {
    seen.push(request.headers.authorization);
    response.writeHead(404).end();
  });
  yield* Effect.acquireRelease(
    Effect.callback<void>((resume) => {
      server.listen(0, "127.0.0.1", () => resume(Effect.void));
    }),
    () =>
      Effect.callback<void>((resume) => {
        server.close(() => resume(Effect.void));
      }),
  );
  const address = server.address();
  if (address === null || typeof address === "string") return yield* Effect.die("no TCP address");
  return address.port;
});

it.effect("refuses to send the token to a plain-http release feed off this machine", () =>
  Effect.gen(function* () {
    const result = yield* runInstall("http://example.test/releases");
    assert.equal(result.exitCode, 1);
    assert.include(result.stderr, "COCODE_RELEASES_URL must be an https URL");
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("still sends the token to a plain-http release feed on localhost", () =>
  Effect.gen(function* () {
    const seen: Array<string | undefined> = [];
    const port = yield* listen(seen);
    const result = yield* runInstall(`http://127.0.0.1:${port}/releases`);
    assert.equal(result.exitCode, 1);
    assert.notInclude(result.stderr, "must be an https URL");
    assert.equal(seen[0], "Bearer tok");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
