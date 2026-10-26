import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  LEGACY_ELECTRON_PROFILE_ALPHA_DIRECTORY,
  LEGACY_ELECTRON_PROFILE_DIRECTORY,
  LEGACY_ELECTRON_PROFILE_V2_DIRECTORY,
} from "@cocode/shared/legacyNames";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { resolveUserDataPath } from "./DesktopUserData.ts";

it.effect.each([
  LEGACY_ELECTRON_PROFILE_V2_DIRECTORY,
  LEGACY_ELECTRON_PROFILE_DIRECTORY,
  LEGACY_ELECTRON_PROFILE_ALPHA_DIRECTORY,
] as const)(
  "preserves Windows credential keys from %s without copying browser databases",
  (sourceName) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "cocode-v2-profile-" });
      const source = path.join(directory, sourceName);
      const destination = path.join(directory, "cocode");
      const state = '{"os_crypt":{"encrypted_key":"test-encrypted-key"}}';
      yield* fs.makeDirectory(path.join(directory, LEGACY_ELECTRON_PROFILE_ALPHA_DIRECTORY), {
        recursive: true,
      });
      yield* fs.makeDirectory(path.join(source, "IndexedDB"), { recursive: true });
      yield* fs.writeFileString(path.join(source, "Local State"), state);
      yield* fs.writeFileString(path.join(source, "IndexedDB", "LOCK"), "V1 owns this database");
      yield* resolveUserDataPath({
        appDataDirectory: directory,
        isDevelopment: false,
        platform: "win32",
      });
      assert.equal(yield* fs.readFileString(path.join(destination, "Local State")), state);
      assert.equal(yield* fs.readFileString(path.join(source, "Local State")), state);
      assert.isFalse(yield* fs.exists(path.join(destination, "IndexedDB")));
      yield* fs.writeFileString(path.join(destination, "Local State"), "existing V2 state");
      yield* resolveUserDataPath({
        appDataDirectory: directory,
        isDevelopment: false,
        platform: "win32",
      });
      assert.equal(
        yield* fs.readFileString(path.join(destination, "Local State")),
        "existing V2 state",
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("prefers the previous v2 Windows key over older profiles", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "cocode-v2-profile-" });
    const current = '{"os_crypt":{"encrypted_key":"current-profile"}}';
    const older = '{"os_crypt":{"encrypted_key":"older-profile"}}';
    yield* fs.makeDirectory(path.join(directory, LEGACY_ELECTRON_PROFILE_V2_DIRECTORY), {
      recursive: true,
    });
    yield* fs.makeDirectory(path.join(directory, LEGACY_ELECTRON_PROFILE_DIRECTORY), {
      recursive: true,
    });
    yield* fs.writeFileString(
      path.join(directory, LEGACY_ELECTRON_PROFILE_V2_DIRECTORY, "Local State"),
      current,
    );
    yield* fs.writeFileString(
      path.join(directory, LEGACY_ELECTRON_PROFILE_DIRECTORY, "Local State"),
      older,
    );
    yield* resolveUserDataPath({
      appDataDirectory: directory,
      isDevelopment: false,
      platform: "win32",
    });
    assert.equal(yield* fs.readFileString(path.join(directory, "cocode", "Local State")), current);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
