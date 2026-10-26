import * as NodeServices from "@effect/platform-node/NodeServices";
import { it, describe, expect } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import { LEGACY_PROJECT_FILE_NAME } from "@cocode/shared/legacyIdentity";

import * as CoCodeProjectFileLoader from "./CoCodeProjectFileLoader.ts";

const layerTest = Layer.empty.pipe(
  Layer.provideMerge(CoCodeProjectFileLoader.layer),
  Layer.provideMerge(NodeServices.layer),
);

const makeTempDir = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  return yield* fileSystem.makeTempDirectoryScoped({
    prefix: "cocode-project-file-",
  });
});

const writeProjectFile = Effect.fn("writeProjectFile")(function* (cwd: string, contents: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fileSystem.writeFileString(path.join(cwd, "cocode.json"), contents).pipe(Effect.orDie);
});

it.layer(layerTest)("CoCodeProjectFileLoader", (it) => {
  describe("load", () => {
    it.effect("reads a legacy cocode.json when cocode.json is absent", () =>
      Effect.gen(function* () {
        const loader = yield* CoCodeProjectFileLoader.CoCodeProjectFileLoader;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        yield* fileSystem
          .writeFileString(path.join(cwd, LEGACY_PROJECT_FILE_NAME), "{}\n")
          .pipe(Effect.orDie);

        const loaded = yield* loader.load(cwd);

        expect(Option.isSome(loaded)).toBe(true);
      }),
    );

    it.effect("returns none for malformed JSON without failing", () =>
      Effect.gen(function* () {
        const loader = yield* CoCodeProjectFileLoader.CoCodeProjectFileLoader;
        const cwd = yield* makeTempDir;
        yield* writeProjectFile(cwd, "{ not json");

        const loaded = yield* loader.load(cwd);

        expect(Option.isNone(loaded)).toBe(true);
      }),
    );
  });
});
