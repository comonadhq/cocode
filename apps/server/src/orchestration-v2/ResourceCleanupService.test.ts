import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import { makeAttachmentCleanup } from "./ResourceCleanupService.ts";

const layerTest = Layer.provideMerge(
  ServerConfig.layerTest(process.cwd(), { prefix: "cocode-resource-cleanup-" }),
  NodeServices.layer,
);

it.effect("one file that cannot go does not keep the other files, and a retry removes it", () =>
  Effect.gen(function* () {
    const cleanupAttachments = yield* makeAttachmentCleanup;
    const config = yield* ServerConfig.ServerConfig;
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const ids = [1, 2].map((digit) => `thread-00000000-0000-4000-8000-00000000000${digit}`);
    const screenshot = "browser-screenshot-orders-1-abcdef12.png";
    const [stuck, stored, saved] = [
      ...ids.map((id) => path.join(config.attachmentsDir, `${id}.png`)),
      path.join(config.browserArtifactsDir, screenshot),
    ];
    if (stuck === undefined || stored === undefined || saved === undefined) return assert.fail();
    yield* fileSystem.makeDirectory(path.join(stuck, "blocker"), { recursive: true });
    yield* fileSystem.makeDirectory(config.browserArtifactsDir, { recursive: true });
    yield* fileSystem.writeFileString(stored, "bytes");
    yield* fileSystem.writeFileString(saved, "bytes");
    const onDisk = Effect.forEach([stuck, stored, saved], (file) => fileSystem.exists(file));

    const failure = yield* cleanupAttachments(ids, [screenshot]).pipe(Effect.flip);
    assert.equal(failure.attachmentId, ids[0]);
    assert.deepEqual(yield* onDisk, [true, false, false]);

    yield* fileSystem.remove(path.join(stuck, "blocker"));
    yield* cleanupAttachments(ids, [screenshot]);
    assert.deepEqual(yield* onDisk, [false, false, false]);
  }).pipe(Effect.provide(layerTest)),
);
