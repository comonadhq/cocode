import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

/** Returns the step that puts back the settings and the fake commands of the server on `home`. */
export const rememberServer = Effect.fn("scenario.rememberServer")(function* (home: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const settingsPath = path.join(home, "userdata", "settings.json");
  const commands = path.join(home, "bin");
  const settings = yield* fs.readFileString(settingsPath);
  const known = yield* fs.readDirectory(commands);
  return Effect.gen(function* () {
    if ((yield* fs.readFileString(settingsPath)) !== settings) {
      yield* fs.writeFileString(settingsPath, settings);
    }
    for (const name of yield* fs.readDirectory(commands)) {
      if (!known.includes(name)) yield* fs.remove(path.join(commands, name), { recursive: true });
    }
  }).pipe(Effect.orDie);
});
