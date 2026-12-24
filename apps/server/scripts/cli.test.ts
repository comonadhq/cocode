import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

const decodePackCall = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ mode: Schema.String, target: Schema.String })),
);

it.live.each([
  { name: "implicit native ARM64", target: undefined },
  { name: "explicit ARM64", target: "linux-arm64" },
])(
  "[control:r9-linux-arm64-builder] builds the Linux executable with Node's own builder for $name",
  ({ target }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const searchPath = yield* Config.String("PATH").pipe(Config.withDefault(""));
      const temporary = yield* fs.makeTempDirectoryScoped({ prefix: "cocode-cli-target-" });
      const preload = path.join(temporary, "host.mjs");
      const compiler = path.join(temporary, "vp");
      const record = path.join(temporary, "calls.jsonl");
      yield* fs.writeFileString(
        preload,
        [
          'Object.defineProperty(process, "platform", { value: "linux" });',
          'Object.defineProperty(process, "arch", { value: "arm64" });',
        ].join("\n"),
      );
      yield* fs.writeFileString(
        compiler,
        `#!${process.execPath}\n` +
          [
            'const fs = require("node:fs");',
            'fs.appendFileSync(process.env.COCODE_PACK_PROBE, JSON.stringify({ mode: process.env.COCODE_PACK_EXE, target: process.env.COCODE_PACK_EXE_TARGET }) + "\\n");',
            'process.exit(process.env.COCODE_PACK_EXE === "bundle" ? 0 : 77);',
          ].join("\n"),
      );
      yield* fs.chmod(compiler, 0o755);
      const child = yield* spawner.spawn(
        ChildProcess.make(
          process.execPath,
          [
            "--import",
            preload,
            path.join(import.meta.dirname, "cli.ts"),
            "build-exe",
            ...(target ? ["--target", target] : []),
          ],
          {
            env: {
              PATH: `${temporary}:${searchPath}`,
              COCODE_PACK_PROBE: record,
            },
          },
        ),
      );
      const [stdout, stderr, exitCode] = yield* Effect.all(
        [
          child.stdout.pipe(Stream.decodeText(), Stream.mkString),
          child.stderr.pipe(Stream.decodeText(), Stream.mkString),
          child.exitCode,
        ],
        { concurrency: "unbounded" },
      );
      assert.equal(Number(exitCode), 1);
      assert.include(stdout + stderr, "non-zero exit code (77)");
      const calls = (yield* fs.readFileString(record))
        .trim()
        .split("\n")
        .map((line) => decodePackCall(line));
      assert.deepStrictEqual(
        calls.map((call) => call.mode),
        ["bundle", "1"],
      );
      assert.deepStrictEqual(
        calls.map((call) => call.target),
        [target ?? "", target ?? ""],
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
