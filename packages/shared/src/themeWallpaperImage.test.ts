import { describe, expect, it } from "vite-plus/test";

import { THEME_WALLPAPER_MAX_BYTES } from "@cocode/contracts/themeWallpaper";
import { inspectThemeWallpaper } from "./themeWallpaperImage.ts";

const PNG = new Uint8Array(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jY9kAAAAASUVORK5CYII=",
    "base64",
  ),
);

describe("theme wallpaper image", () => {
  it("identifies a complete static image and rejects partial or unsupported files", () => {
    expect(inspectThemeWallpaper(PNG)).toEqual({ width: 1, height: 1, mimeType: "image/png" });
    expect(inspectThemeWallpaper(PNG.slice(0, -12))).toBeNull();
    expect(inspectThemeWallpaper(new TextEncoder().encode("<svg/>"))).toBeNull();
  });

  it("bounds the file length and the decoded image dimensions", () => {
    const overSizedImage = PNG.slice();
    new DataView(overSizedImage.buffer).setUint32(16, 5000);
    expect(inspectThemeWallpaper(overSizedImage)).toBeNull();
    expect(inspectThemeWallpaper(new Uint8Array(THEME_WALLPAPER_MAX_BYTES + 1))).toBeNull();
  });
});
