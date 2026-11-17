import * as Schema from "effect/Schema";

import { EnvironmentId } from "./baseSchemas.ts";

export const THEME_WALLPAPER_MAX_BYTES = 4 * 1024 * 1024;
export const THEME_WALLPAPER_MAX_DIMENSION = 4096;
export const THEME_WALLPAPER_MAX_PIXELS = 12 * 1024 * 1024;

export const ThemeWallpaperId = Schema.String.check(
  Schema.isPattern(/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/),
);
export type ThemeWallpaperId = typeof ThemeWallpaperId.Type;

export const ThemeWallpaperAsset = Schema.Struct({
  environmentId: EnvironmentId,
  id: ThemeWallpaperId,
});
export type ThemeWallpaperAsset = typeof ThemeWallpaperAsset.Type;

export const PublishedThemeWallpaperRevision = Schema.String.check(
  Schema.isPattern(/^[0-9a-z-]{1,160}$/),
);
export type PublishedThemeWallpaperRevision = typeof PublishedThemeWallpaperRevision.Type;

export const ThemeWallpaperMimeType = Schema.Literals(["image/png", "image/jpeg", "image/webp"]);
export type ThemeWallpaperMimeType = typeof ThemeWallpaperMimeType.Type;

export class ThemeWallpaperRejected extends Schema.TaggedError<ThemeWallpaperRejected>()(
  "ThemeWallpaperRejected",
  { reason: Schema.Literals(["invalid_image", "id_in_use", "storage_full", "busy"]) },
  { httpApiStatus: 400 },
) {
  override get message(): string {
    switch (this.reason) {
      case "invalid_image":
        return "Choose a static PNG, JPEG, or WebP within the wallpaper size limits.";
      case "id_in_use":
        return "This wallpaper changed. Choose the image again.";
      case "storage_full":
        return "Remove a saved wallpaper to free up space on this environment.";
      case "busy":
        return "The environment is handling other wallpaper requests. Try again.";
    }
  }
}

export class ThemeWallpaperMissing extends Schema.TaggedError<ThemeWallpaperMissing>()(
  "ThemeWallpaperMissing",
  {},
  { httpApiStatus: 404 },
) {
  override get message(): string {
    return "This wallpaper is no longer available.";
  }
}
