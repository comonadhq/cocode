import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import { expect } from "vite-plus/test";

import { keptSegments, makeClip } from "./whats-new-clip.ts";

it("[control:sync-clip-52993-a79f39] keeps the cursor lead and chosen pause around each group of visible changes", () => {
  const scores = Array<number>(62).fill(0);
  scores[30] = 0.0001;
  expect(keptSegments(scores, 500)).toEqual([]);
  scores[61] = 1;
  expect(keptSegments(scores, 0)).toEqual([[51, 61]]);
  scores[3] = 0.0003;
  scores[15] = 0.02;
  expect(keptSegments(scores, 500)).toEqual([
    [0, 30],
    [51, 76],
  ]);
});

it.effect("refuses an existing clip, poster or GIF before processing the recording", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped();
      const recording = path.join(dir, "original.mp4");
      const poster = path.join(dir, "poster.webp");
      const gif = path.join(dir, "animation.gif");
      yield* fs.writeFileString(recording, "source");
      yield* fs.link(recording, poster);
      yield* fs.writeFileString(gif, "existing");
      for (const [output, conflict] of [
        ["original.mp4", recording],
        ["poster.mp4", poster],
        ["animation.mp4", gif],
      ] as const) {
        const error = yield* makeClip({
          recording,
          output: Option.some(path.join(dir, output)),
          holdMs: 400,
          maxBytes: 1_500_000,
          maxSeconds: 12,
          maxWidth: 1280,
          posterAt: Option.none(),
          gif: true,
        }).pipe(Effect.flip);
        expect(error).toMatchObject({ _tag: "ClipOutputExistsError", path: conflict });
      }
      expect(yield* fs.readFileString(recording)).toBe("source");
      expect(yield* fs.readFileString(gif)).toBe("existing");
      expect((yield* fs.readDirectory(dir)).toSorted()).toEqual([
        "animation.gif",
        "original.mp4",
        "poster.webp",
      ]);
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);
