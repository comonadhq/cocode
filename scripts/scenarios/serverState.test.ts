import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import { rememberServer } from "./serverState.ts";

it.effect("[control:r9-scenario-clean-end] puts back the settings and the fake commands", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const home = yield* fs.makeTempDirectoryScoped();
    const settings = `${home}/userdata/settings.json`;
    yield* fs.makeDirectory(`${home}/userdata`);
    yield* fs.makeDirectory(`${home}/bin`);
    yield* fs.writeFileString(settings, "before");
    yield* fs.writeFileString(`${home}/bin/cursor`, "shared");

    const restore = yield* rememberServer(home);
    yield* fs.writeFileString(settings, "after");
    yield* fs.writeFileString(`${home}/bin/glab`, "fake");
    yield* restore;

    expect(yield* fs.readFileString(settings)).toBe("before");
    expect(yield* fs.readDirectory(`${home}/bin`)).toEqual(["cursor"]);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
