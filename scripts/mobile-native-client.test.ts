import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@cocode/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { resolveAdb } from "./mobile-native-client.ts";

it.layer(NodeServices.layer)("resolveAdb", (it) => {
  it.effect(
    "[control:int-device-installed-sdk] uses platform tools in the Android Studio SDK when configured paths are stale",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const home = yield* fs.makeTempDirectoryScoped({ prefix: "native-client-sdk-" });
        const adb = path.join(home, "Library", "Android", "sdk", "platform-tools", "adb");
        yield* fs.makeDirectory(path.dirname(adb), { recursive: true });
        yield* fs.makeDirectory(path.join(home, "stale", "platform-tools"), { recursive: true });
        yield* fs.writeFileString(adb, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
        const resolved = yield* resolveAdb.pipe(
          Effect.provideService(HostProcess.Platform, "darwin"),
          Effect.provideService(HostProcess.Environment, {
            HOME: home,
            ANDROID_HOME: path.join(home, "missing"),
            ANDROID_SDK_ROOT: path.join(home, "stale"),
            PATH: "",
          }),
        );
        assert.strictEqual(resolved, adb);
      }),
  );
});
