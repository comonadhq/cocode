import { DESKTOP_UPDATE_IN_PROGRESS_TTL_MS } from "@cocode/contracts";
import { writeFileStringAtomically } from "@cocode/shared/atomicWrite";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const UpdateMarker = Schema.fromJsonString(
  Schema.Struct({ startedAt: Schema.Number, expiresAt: Schema.Number }),
);
const encodeUpdateMarker = Schema.encodeEffect(UpdateMarker);

export const publish = Effect.fn("DesktopUpdateMarker.publish")(function* (markerFile: string) {
  const fs = yield* FileSystem.FileSystem;
  const startedAt = yield* Clock.currentTimeMillis;
  const contents = yield* encodeUpdateMarker({
    startedAt,
    expiresAt: startedAt + DESKTOP_UPDATE_IN_PROGRESS_TTL_MS,
  });
  yield* writeFileStringAtomically({ filePath: markerFile, contents });
  return fs.readFileString(markerFile).pipe(
    Effect.flatMap((current) =>
      current === contents ? fs.remove(markerFile, { force: true }) : Effect.void,
    ),
    Effect.ignore({ log: true }),
  );
});

export class DesktopUpdateMarker extends Context.Service<
  DesktopUpdateMarker,
  {
    readonly remainingWait: (markerFile: string) => Effect.Effect<Option.Option<number>>;
  }
>()("cocode/desktopUpdate/DesktopUpdateMarker") {}

const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;

  const remainingWait: DesktopUpdateMarker["Service"]["remainingWait"] = Effect.fn(
    "DesktopUpdateMarker.remainingWait",
  )(function* (markerFile) {
    const marker = yield* fileSystem
      .readFileString(markerFile)
      .pipe(Effect.flatMap(Schema.decodeUnknownEffect(UpdateMarker)), Effect.option);
    const now = yield* Clock.currentTimeMillis;
    if (Option.isSome(marker)) {
      const { startedAt, expiresAt } = marker.value;
      if (
        Number.isFinite(startedAt) &&
        Number.isFinite(expiresAt) &&
        startedAt <= now &&
        expiresAt > now &&
        expiresAt > startedAt
      ) {
        return Option.some(Math.min(expiresAt - now, DESKTOP_UPDATE_IN_PROGRESS_TTL_MS));
      }
    }
    return Option.none();
  });

  return DesktopUpdateMarker.of({ remainingWait });
});

export const layer = Layer.effect(DesktopUpdateMarker, make);
