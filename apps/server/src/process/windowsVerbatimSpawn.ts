// @effect-diagnostics nodeBuiltinImport:off - Effect's spawner has no windowsVerbatimArguments option.
import * as NodeChildProcess from "node:child_process";

import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

class DetachedSpawnError extends Schema.TaggedError<
  DetachedSpawnError,
  { readonly brand: unique symbol }
>()("DetachedSpawnError", { cause: Schema.Defect() }) {}

export type WindowsVerbatimSpawner = (
  command: string,
  args: ReadonlyArray<string>,
) => Effect.Effect<void, Error>;

export const awaitDetachedSpawn = (spawn: () => NodeChildProcess.ChildProcess) =>
  Effect.callback<void, DetachedSpawnError>((resume) => {
    try {
      const child = spawn();
      child.once("error", (cause) => resume(Effect.fail(new DetachedSpawnError({ cause }))));
      child.once("spawn", () => {
        child.unref();
        resume(Effect.void);
      });
    } catch (cause) {
      resume(Effect.fail(new DetachedSpawnError({ cause })));
    }
  });

const spawnDetachedVerbatim: WindowsVerbatimSpawner = (command, args) =>
  awaitDetachedSpawn(() =>
    NodeChildProcess.spawn(command, args, {
      detached: true,
      stdio: "ignore",
      windowsVerbatimArguments: true,
    }),
  );

export const WindowsVerbatimSpawn = Context.Reference<WindowsVerbatimSpawner>(
  "cocode/process/WindowsVerbatimSpawn",
  { defaultValue: () => spawnDetachedVerbatim },
);
