import {
  THEME_WALLPAPER_MAX_BYTES,
  THEME_WALLPAPER_MAX_DIMENSION,
  THEME_WALLPAPER_MAX_PIXELS,
  type ThemeWallpaperMimeType,
} from "@cocode/contracts/themeWallpaper";

import {
  IMAGE_DIMENSIONS_HEADER_BYTES,
  readImageDimensions,
  type ImageDimensions,
} from "./imageDimensions.ts";

function isStaticPng(data: DataView): boolean {
  if (data.getUint32(4) !== 0x0d0a1a0a || data.getUint32(8) !== 13) return false;
  let hasImage = false;
  for (let offset = 8; offset + 12 <= data.byteLength;) {
    const length = data.getUint32(offset);
    const kind = data.getUint32(offset + 4);
    offset += length + 12;
    if (offset > data.byteLength || kind === 0x6163544c) return false;
    if (kind === 0x49444154 && length > 0) hasImage = true;
    if (kind === 0x49454e44) return hasImage && length === 0 && offset === data.byteLength;
  }
  return false;
}

function isStaticWebp(data: DataView): boolean {
  if (data.getUint32(8) !== 0x57454250 || data.getUint32(4, true) + 8 !== data.byteLength) {
    return false;
  }
  let hasImage = false;
  let offset = 12;
  while (offset + 8 <= data.byteLength) {
    const kind = data.getUint32(offset);
    const length = data.getUint32(offset + 4, true);
    if (kind === 0x414e494d || kind === 0x414e4d46) return false;
    if (
      kind === 0x56503858 &&
      (length !== 10 || offset + 18 > data.byteLength || (data.getUint8(offset + 8) & 0x02) !== 0)
    )
      return false;
    if ((kind === 0x56503820 || kind === 0x5650384c) && length > 0) hasImage = true;
    offset += 8 + length + (length % 2);
  }
  return hasImage && offset === data.byteLength;
}

export function inspectThemeWallpaper(
  bytes: Uint8Array,
): (ImageDimensions & { readonly mimeType: ThemeWallpaperMimeType }) | null {
  if (bytes.byteLength < 24 || bytes.byteLength > THEME_WALLPAPER_MAX_BYTES) return null;
  const dimensions = readImageDimensions(bytes.subarray(0, IMAGE_DIMENSIONS_HEADER_BYTES));
  if (
    dimensions === null ||
    dimensions.width > THEME_WALLPAPER_MAX_DIMENSION ||
    dimensions.height > THEME_WALLPAPER_MAX_DIMENSION ||
    dimensions.width * dimensions.height > THEME_WALLPAPER_MAX_PIXELS
  )
    return null;

  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const signature = data.getUint32(0);
  if (signature === 0x89504e47 && isStaticPng(data)) {
    return { ...dimensions, mimeType: "image/png" };
  }
  if (data.getUint16(0) === 0xffd8 && data.getUint16(bytes.byteLength - 2) === 0xffd9) {
    return { ...dimensions, mimeType: "image/jpeg" };
  }
  if (signature === 0x52494646 && isStaticWebp(data)) {
    return { ...dimensions, mimeType: "image/webp" };
  }
  return null;
}
