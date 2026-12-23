import type { EnvironmentId } from "@cocode/contracts/baseSchemas";
import {
  type PublishedThemeWallpaperRevision,
  ThemeWallpaperAsset,
} from "@cocode/contracts/themeWallpaper";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

export type UploadedThemeWallpaper = ThemeWallpaperAsset & { readonly kind: "uploaded" };
export type ThemeWallpaperSource =
  | UploadedThemeWallpaper
  | Readonly<{
      kind: "published";
      environmentId: EnvironmentId;
      themeId: string;
      revision: PublishedThemeWallpaperRevision;
    }>;

export const WALLPAPER_CLEANUP_PREFIX = "cocode:theme-wallpaper-cleanup:v1:";
export const WALLPAPER_CLEANUP_CHANGED_EVENT = "cocode:theme-wallpaper-cleanup-changed";
const MAX_PENDING_REMOVALS = 96;
const UPLOAD_CLEANUP_DELAY_MS = 60_000;
const parsePendingRemoval = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      asset: ThemeWallpaperAsset,
      after: Schema.Number,
    }),
  ),
);

export function wallpaperKey(source: ThemeWallpaperSource | ThemeWallpaperAsset): string {
  return "kind" in source && source.kind === "published"
    ? JSON.stringify([source.kind, source.environmentId, source.themeId, source.revision])
    : JSON.stringify(["uploaded", source.environmentId, source.id]);
}

export function readWallpaperRemovals() {
  const storage = window.localStorage;
  const pending: Array<{ readonly asset: ThemeWallpaperAsset; readonly after: number }> = [];
  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index);
    if (!key?.startsWith(WALLPAPER_CLEANUP_PREFIX)) continue;
    const entry = parsePendingRemoval(storage.getItem(key));
    if (
      Option.isSome(entry) &&
      key === WALLPAPER_CLEANUP_PREFIX + wallpaperKey(entry.value.asset)
    ) {
      pending.push(entry.value);
    }
  }
  return pending;
}

export function queueWallpaperRemovals(
  assets: ReadonlyArray<ThemeWallpaperAsset>,
  after = 0,
): void {
  if (assets.length === 0) return;
  const pending = new Set(readWallpaperRemovals().map(({ asset }) => wallpaperKey(asset)));
  for (const asset of assets) pending.add(wallpaperKey(asset));
  if (pending.size > MAX_PENDING_REMOVALS && after > 0) {
    throw new Error("Connect to the wallpaper environment to finish earlier removals.");
  }
  for (const { environmentId, id } of assets) {
    const asset = { environmentId, id };
    window.localStorage.setItem(
      WALLPAPER_CLEANUP_PREFIX + wallpaperKey(asset),
      JSON.stringify({ asset, after }),
    );
  }
  window.dispatchEvent(new Event(WALLPAPER_CLEANUP_CHANGED_EVENT));
}

export function forgetWallpaperRemoval(asset: ThemeWallpaperAsset): void {
  window.localStorage.removeItem(WALLPAPER_CLEANUP_PREFIX + wallpaperKey(asset));
}

export function queueWallpaperUploadCleanup(asset: ThemeWallpaperAsset): void {
  queueWallpaperRemovals([asset], Date.now() + UPLOAD_CLEANUP_DELAY_MS);
}
