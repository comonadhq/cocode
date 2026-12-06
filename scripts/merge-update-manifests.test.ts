import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@cocode/shared/HostProcess";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import { Command } from "effect/cli";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import {
  mergePlatformUpdateManifests,
  mergeUpdateManifestsCommand,
  parsePlatformUpdateManifest,
  serializePlatformUpdateManifest,
} from "./merge-update-manifests.ts";

const runCli = Command.runWith(mergeUpdateManifestsCommand, { version: "0.0.0" });

describe("merge-update-manifests", () => {
  it("merges arm64 and x64 macOS update manifests into one multi-arch manifest", () => {
    const arm64 = parsePlatformUpdateManifest(
      "mac",
      `version: 0.0.4
files:
  - url: CoCode-0.0.4-arm64.zip
    sha512: arm64zip
    size: 125621344
  - url: CoCode-0.0.4-arm64.dmg
    sha512: arm64dmg
    size: 131754935
path: CoCode-0.0.4-arm64.zip
sha512: arm64zip
releaseDate: '2026-03-07T10:32:14.587Z'
`,
      "latest-mac.yml",
    );

    const x64 = parsePlatformUpdateManifest(
      "mac",
      `version: 0.0.4
files:
  - url: CoCode-0.0.4-x64.zip
    sha512: x64zip
    size: 132000112
  - url: CoCode-0.0.4-x64.dmg
    sha512: x64dmg
    size: 138148807
path: CoCode-0.0.4-x64.zip
sha512: x64zip
releaseDate: '2026-03-07T10:36:07.540Z'
`,
      "latest-mac-x64.yml",
    );

    const merged = mergePlatformUpdateManifests("mac", arm64, x64);

    assert.equal(merged.version, "0.0.4");
    assert.equal(merged.releaseDate, "2026-03-07T10:36:07.540Z");
    assert.deepStrictEqual(
      merged.files.map((file) => file.url),
      [
        "CoCode-0.0.4-arm64.zip",
        "CoCode-0.0.4-arm64.dmg",
        "CoCode-0.0.4-x64.zip",
        "CoCode-0.0.4-x64.dmg",
      ],
    );

    const serialized = serializePlatformUpdateManifest("mac", merged);
    assert.ok(!serialized.includes("path:"));
    assert.equal((serialized.match(/- url:/g) ?? []).length, 4);
  });

  it("rejects mismatched manifest versions", () => {
    const primary = parsePlatformUpdateManifest(
      "win",
      `version: 0.0.4
files:
  - url: CoCode-0.0.4-arm64.exe
    sha512: arm64exe
    size: 1
releaseDate: '2026-03-07T10:32:14.587Z'
`,
      "latest-win-arm64.yml",
    );

    const secondary = parsePlatformUpdateManifest(
      "win",
      `version: 0.0.5
files:
  - url: CoCode-0.0.5-x64.exe
    sha512: x64exe
    size: 1
releaseDate: '2026-03-07T10:36:07.540Z'
`,
      "latest-win-x64.yml",
    );

    assert.throws(
      () => mergePlatformUpdateManifests("win", primary, secondary),
      /different versions/,
    );
  });
});

it.effect.each([
  { case: "the planned archive", suffix: "arm64", changeBytes: false, failure: null },
  {
    case: "an unpublished architecture",
    suffix: "x64",
    changeBytes: false,
    failure: "must contain CoCode-0.0.4-arm64.zip",
  },
  {
    case: "different packaged bytes",
    suffix: "arm64",
    changeBytes: true,
    failure: "does not match the packaged bytes",
  },
])("[control:int-release-bytes] checks updater bytes for $case", (fixture) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const node = yield* HostProcess.ExecutablePath;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const root = path.resolve(import.meta.dirname, "..");
    const workflow = yield* fs.readFileString(path.join(root, ".github/workflows/release.yml"));
    const program = workflow
      .split("name: Validate macOS updater manifest")[1]
      ?.split("<<'NODE'\n")[1]
      ?.split("\n          NODE")[0];
    assert.isDefined(program);

    const assets = yield* fs.makeTempDirectoryScoped({ prefix: "cocode-release-manifest-" });
    const version = "0.0.4";
    const url = "CoCode-" + version + "-" + fixture.suffix + ".zip";
    const bytes = new TextEncoder().encode("signed package");
    const digest = yield* Effect.promise(() => crypto.subtle.digest("SHA-512", bytes));
    const sha512 = Buffer.from(digest).toString("base64");
    const manifest = serializePlatformUpdateManifest("mac", {
      version,
      releaseDate: "2026-03-07T10:32:14.587Z",
      files: [{ url, sha512, size: bytes.length }],
      extras: {},
    });
    yield* fs.writeFile(path.join(assets, url), fixture.changeBytes ? bytes.reverse() : bytes);
    yield* fs.writeFileString(path.join(assets, "latest-mac.yml"), manifest);
    const child = yield* spawner.spawn(
      ChildProcess.make(node, ["--input-type=module", "-", assets, version], {
        cwd: root,
        stdin: Stream.make(new TextEncoder().encode(program)),
        stdout: "ignore",
      }),
    );
    const [status, stderr] = yield* Effect.all(
      [child.exitCode, child.stderr.pipe(Stream.decodeText(), Stream.mkString)],
      { concurrency: "unbounded" },
    );
    if (fixture.failure === null) assert.equal(status, 0, stderr);
    else {
      assert.notEqual(status, 0);
      assert.include(stderr, fixture.failure);
    }
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
