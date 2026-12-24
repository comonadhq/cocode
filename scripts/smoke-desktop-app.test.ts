import * as NodeURL from "node:url";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

it.live(
  "[control:sync-fix-52512] reports the spawn error first even if smoke artifacts cannot be saved",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "cocode-smoke-error-" });
      const probe = path.join(root, "probe.mjs");
      yield* fs.writeFileString(
        probe,
        `
    import cp from "node:child_process";
    import { syncBuiltinESMExports } from "node:module";
    cp.spawn=()=>{
      const child=new cp.ChildProcess();
      child.kill=()=>{throw new Error("No child to stop")};
      queueMicrotask(()=>child.emit("error",new Error("Missing app")));
      return child;
    };
    syncBuiltinESMExports();
  `,
      );
      const child = yield* spawner.spawn(
        ChildProcess.make(
          process.execPath,
          [
            "--import",
            NodeURL.pathToFileURL(probe).href,
            path.join(import.meta.dirname, "smoke-desktop-app.ts"),
            "--executable",
            path.join(root, "missing-app"),
            "--artifacts-dir",
            probe,
          ],
          { cwd: root, env: { HOME: root, TMPDIR: root } },
        ),
      );
      const stderr = yield* child.stderr.pipe(
        Stream.decodeText(),
        Stream.runFold(
          () => "",
          (acc, text) => acc + text,
        ),
      );
      assert.equal(yield* child.exitCode, 1);
      assert.include(
        stderr,
        "Desktop launch check failed while launching the app.\nMissing app\nCould not save smoke check artifacts.",
      );
      assert.notInclude(stderr, "No child to stop");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
