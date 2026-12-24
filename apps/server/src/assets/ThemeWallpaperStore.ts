import {
  THEME_WALLPAPER_MAX_BYTES,
  ThemeWallpaperMissing,
  ThemeWallpaperRejected,
  type ThemeWallpaperId,
} from "@cocode/contracts/themeWallpaper";
import { inspectThemeWallpaper } from "@cocode/shared/themeWallpaperImage";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../config.ts";
import { openMediaFile, readMediaFileHeader, statMediaFile } from "./MediaFile.ts";

const MAX_WALLPAPERS = 96;
const MAX_WALLPAPERS_PER_OWNER = 24;
const ASSET_FILE = /^[\da-f]{64}-[\da-f-]{36}\.image$/;
const STAGING_PREFIX = ".wallpaper-";

export const openThemeWallpaperFile = Effect.fn("ThemeWallpaperStore.openFile")(function* (
  filePath: string,
) {
  const file = yield* openMediaFile(filePath).pipe(Effect.orElseSucceed(() => null));
  if (file === null || file.info.size > THEME_WALLPAPER_MAX_BYTES || file.info.size === 0n) {
    return null;
  }
  const { dev, ino, mtimeNs, ctimeNs, size } = file.info;
  const revision = `${dev}-${ino}-${mtimeNs}-${ctimeNs}-${size}`;
  const read = Effect.gen(function* () {
    const bytes = yield* readMediaFileHeader(filePath, file, Number(size)).pipe(
      Effect.orElseSucceed(() => null),
    );
    if (bytes === null || bytes.length !== Number(size)) return null;
    const after = yield* statMediaFile(filePath, file).pipe(Effect.orElseSucceed(() => null));
    if (
      after === null ||
      after.size !== size ||
      after.mtimeNs !== mtimeNs ||
      after.ctimeNs !== ctimeNs
    ) {
      return null;
    }
    const image = inspectThemeWallpaper(bytes);
    return image === null ? null : { bytes, mimeType: image.mimeType };
  });
  return { revision, read };
});

const readThemeWallpaperFile = Effect.fn("ThemeWallpaperStore.readFile")(function* (
  filePath: string,
) {
  const file = yield* openThemeWallpaperFile(filePath);
  return file === null ? null : yield* file.read;
}, Effect.scoped);

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const digest = yield* Digest.Digest;
  const config = yield* ServerConfig.ServerConfig;
  const writes = yield* Semaphore.make(1);
  const fileStem = (subject: string) =>
    digest.digest(Digest.sha256, new TextEncoder().encode(subject)).pipe(Effect.map(Hex.encode));
  const directory = Effect.gen(function* () {
    const stateDir = yield* fs.realPath(config.stateDir);
    const directory = path.join(stateDir, ServerConfig.THEME_WALLPAPERS_DIRNAME);
    yield* fs.makeDirectory(directory, { recursive: true, mode: 0o700 });
    if ((yield* fs.realPath(directory)) !== directory) {
      return yield* new ThemeWallpaperMissing();
    }
    return directory;
  });
  const location = Effect.fn("ThemeWallpaperStore.location")(function* (
    subject: string,
    id: ThemeWallpaperId,
  ) {
    const root = yield* directory;
    const owner = yield* fileStem(subject);
    return { root, owner, filePath: path.join(root, `${owner}-${id}.image`) };
  });

  const read = Effect.fn("ThemeWallpaperStore.read")(function* (
    subject: string,
    id: ThemeWallpaperId,
  ) {
    const { filePath } = yield* location(subject, id);
    const result = yield* readThemeWallpaperFile(filePath);
    if (result === null) return yield* new ThemeWallpaperMissing();
    return result.bytes;
  });

  const put = Effect.fn("ThemeWallpaperStore.put")(
    function* (subject: string, id: ThemeWallpaperId, bytes: Uint8Array) {
      if (inspectThemeWallpaper(bytes) === null) {
        return yield* new ThemeWallpaperRejected({ reason: "invalid_image" });
      }
      const { root, owner, filePath } = yield* location(subject, id);
      if (yield* fs.exists(filePath)) {
        const existing = yield* readThemeWallpaperFile(filePath);
        if (
          existing !== null &&
          Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).equals(existing.bytes)
        )
          return;
        return yield* new ThemeWallpaperRejected({ reason: "id_in_use" });
      }
      const entries = yield* fs.readDirectory(root);
      const stored = entries.filter((name) => ASSET_FILE.test(name));
      if (
        stored.length + entries.filter((name) => name.startsWith(STAGING_PREFIX)).length >=
          MAX_WALLPAPERS ||
        stored.filter((name) => name.startsWith(`${owner}-`)).length >= MAX_WALLPAPERS_PER_OWNER
      ) {
        return yield* new ThemeWallpaperRejected({ reason: "storage_full" });
      }
      const temp = yield* fs.makeTempDirectoryScoped({ directory: root, prefix: STAGING_PREFIX });
      const candidate = path.join(temp, "image");
      yield* fs.writeFile(candidate, bytes, { mode: 0o600 });
      yield* fs.link(candidate, filePath);
    },
    Effect.scoped,
    writes.withPermits(1),
  );

  const remove = Effect.fn("ThemeWallpaperStore.remove")(function* (
    subject: string,
    id: ThemeWallpaperId,
  ) {
    const { filePath } = yield* location(subject, id);
    yield* fs.remove(filePath, { force: true });
  }, writes.withPermits(1));

  return { read, put, remove };
});

export class ThemeWallpaperStore extends Context.Service<
  ThemeWallpaperStore,
  Effect.Success<typeof make>
>()("cocode/assets/ThemeWallpaperStore") {}

export const layer = Layer.effect(ThemeWallpaperStore, make);
