#!/usr/bin/env node
// Placeholder CoCode marks for the existing brand-asset paths. No Icon Composer required.

import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeZlib from "node:zlib";
import {
  BRAND_FONTS,
  BRAND_LOGOS,
  BRAND_MARK_COLORS,
  BRAND_NAME,
  renderBrandThemeCss,
} from "../packages/shared/src/brand.ts";

const repoRoot = NodePath.join(NodeURL.fileURLToPath(new URL(".", import.meta.url)), "..");

function rgba(hex) {
  const value = hex.replace("#", "");
  return [
    Number.parseInt(value.slice(0, 2), 16),
    Number.parseInt(value.slice(2, 4), 16),
    Number.parseInt(value.slice(4, 6), 16),
    255,
  ];
}

const VARIANTS = Object.fromEntries(
  Object.entries(BRAND_MARK_COLORS).map(([name, color]) => [
    name,
    { bg: rgba(color.background), fg: rgba(color.foreground) },
  ]),
);

function crc32(buffer) {
  let crc = ~0;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return ~crc >>> 0;
}

function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type), data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([length, body, checksum]);
}

function encodePng(width, height, rgba) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const row = y * (width * 4 + 1);
    raw[row] = 0;
    rgba.copy(raw, row + 1, y * width * 4, (y + 1) * width * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", NodeZlib.deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function inRoundRect(x, y, size, radius) {
  const left = radius;
  const right = size - radius;
  if (x >= left && x <= right) return y >= 0 && y < size;
  if (y >= left && y <= right) return x >= 0 && x < size;
  const cx = x < left ? left : right;
  const cy = y < left ? left : right;
  const dx = x - cx;
  const dy = y - cy;
  return dx * dx + dy * dy <= radius * radius;
}

function renderIcon(size, palette, mode) {
  const rgba = Buffer.alloc(size * size * 4);
  const radius = size * 0.22;
  const cx = size / 2;
  const cy = size / 2;
  const outer = size * (mode === "mark" ? 0.3 : 0.26);
  const inner = outer * 0.58;
  const gap = 1.05;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const sampleX = x + 0.5;
      const sampleY = y + 0.5;
      const offset = (y * size + x) * 4;
      const onTile = mode === "mark" || inRoundRect(sampleX, sampleY, size, radius);
      const dx = sampleX - cx;
      const dy = sampleY - cy;
      const distance = Math.hypot(dx, dy);
      const angle = Math.atan2(dy, dx);
      const onLetter = distance >= inner && distance <= outer && !(angle > -gap && angle < gap);
      const color = onLetter ? palette.fg : onTile && mode !== "mark" ? palette.bg : [0, 0, 0, 0];
      rgba[offset] = color[0];
      rgba[offset + 1] = color[1];
      rgba[offset + 2] = color[2];
      rgba[offset + 3] = color[3];
    }
  }
  return encodePng(size, size, rgba);
}

function encodeIco(images) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = 6 + images.length * 16;
  const entries = [];
  for (const image of images) {
    const entry = Buffer.alloc(16);
    entry[0] = image.size >= 256 ? 0 : image.size;
    entry[1] = image.size >= 256 ? 0 : image.size;
    entry.writeUInt16LE(1, 4);
    entry.writeUInt16LE(32, 6);
    entry.writeUInt32LE(image.png.length, 8);
    entry.writeUInt32LE(offset, 12);
    entries.push(entry);
    offset += image.png.length;
  }
  return Buffer.concat([header, ...entries, ...images.map((image) => image.png)]);
}

function write(relativePath, contents) {
  const target = NodePath.join(repoRoot, relativePath);
  NodeFS.mkdirSync(NodePath.dirname(target), { recursive: true });
  NodeFS.writeFileSync(target, contents);
}

const OUTPUTS = {
  production: {
    ios: "assets/prod/black-ios-1024.png",
    mac: "assets/prod/black-macos-1024.png",
    universal: "assets/prod/black-universal-1024.png",
    appleTouch: "assets/prod/t3-black-web-apple-touch-180.png",
    favicon16: "assets/prod/t3-black-web-favicon-16x16.png",
    favicon32: "assets/prod/t3-black-web-favicon-32x32.png",
    faviconIco: "assets/prod/t3-black-web-favicon.ico",
    windowsIco: "assets/prod/t3-black-windows.ico",
  },
  nightly: {
    ios: "assets/nightly/nightly-ios-1024.png",
    mac: "assets/nightly/nightly-macos-1024.png",
    universal: "assets/nightly/nightly-universal-1024.png",
    appleTouch: "assets/nightly/nightly-web-apple-touch-180.png",
    favicon16: "assets/nightly/nightly-web-favicon-16x16.png",
    favicon32: "assets/nightly/nightly-web-favicon-32x32.png",
    faviconIco: "assets/nightly/nightly-web-favicon.ico",
    windowsIco: "assets/nightly/nightly-windows.ico",
  },
  development: {
    ios: "assets/dev/blueprint-ios-1024.png",
    mac: "assets/dev/blueprint-macos-1024.png",
    universal: "assets/dev/blueprint-universal-1024.png",
    appleTouch: "assets/dev/blueprint-web-apple-touch-180.png",
    favicon16: "assets/dev/blueprint-web-favicon-16x16.png",
    favicon32: "assets/dev/blueprint-web-favicon-32x32.png",
    faviconIco: "assets/dev/blueprint-web-favicon.ico",
    windowsIco: "assets/dev/blueprint-windows.ico",
  },
};

const WINDOWS_SIZES = [16, 24, 32, 48, 64, 128, 256];

for (const [name, palette] of Object.entries(VARIANTS)) {
  const paths = OUTPUTS[name];
  write(paths.ios, renderIcon(1024, palette, "tile"));
  write(paths.mac, renderIcon(1024, palette, "tile"));
  write(paths.universal, renderIcon(1024, palette, "tile"));
  write(paths.appleTouch, renderIcon(180, palette, "tile"));
  const favicon16 = renderIcon(16, palette, "tile");
  const favicon32 = renderIcon(32, palette, "tile");
  write(paths.favicon16, favicon16);
  write(paths.favicon32, favicon32);
  write(
    paths.faviconIco,
    encodeIco([
      { size: 16, png: favicon16 },
      { size: 32, png: favicon32 },
    ]),
  );
  write(
    paths.windowsIco,
    encodeIco(WINDOWS_SIZES.map((size) => ({ size, png: renderIcon(size, palette, "tile") }))),
  );
}

const dev = VARIANTS.development;
write("apps/web/public/favicon-16x16.png", renderIcon(16, dev, "tile"));
write("apps/web/public/favicon-32x32.png", renderIcon(32, dev, "tile"));
write("apps/web/public/apple-touch-icon.png", renderIcon(180, dev, "tile"));
write(
  "apps/web/public/favicon.ico",
  encodeIco([
    { size: 16, png: renderIcon(16, dev, "tile") },
    { size: 32, png: renderIcon(32, dev, "tile") },
  ]),
);

const foreground = { bg: [0, 0, 0, 0], fg: [255, 255, 255, 255] };
write("apps/mobile/assets/android-icon-foreground.png", renderIcon(432, foreground, "mark"));
write("apps/mobile/assets/android-icon-mark.png", renderIcon(432, foreground, "mark"));
write("apps/mobile/assets/android-notification-icon.png", renderIcon(96, foreground, "mark"));
write(
  "apps/mobile/assets/android-icon-background-dev.png",
  renderIcon(432, VARIANTS.development, "tile"),
);
write(
  "apps/mobile/assets/android-icon-background-nightly.png",
  renderIcon(432, VARIANTS.nightly, "tile"),
);
write(
  "apps/mobile/assets/android-splash-icon-dev.png",
  renderIcon(1152, VARIANTS.development, "tile"),
);
write(
  "apps/mobile/assets/android-splash-icon-nightly.png",
  renderIcon(1152, VARIANTS.nightly, "tile"),
);
write(
  "apps/mobile/assets/android-splash-icon-prod.png",
  renderIcon(1152, VARIANTS.production, "tile"),
);

const markColor = BRAND_MARK_COLORS.production;
const fontFamily = BRAND_FONTS.sans.replaceAll('"', "&quot;");
const monogram = BRAND_NAME.slice(0, 1);
const wordmark = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="280" height="64" viewBox="0 0 280 64" fill="none">
  <rect width="64" height="64" rx="14" fill="${markColor.background}"/>
  <text x="32" y="44" text-anchor="middle" font-family="${fontFamily}" font-size="36" font-weight="700" fill="${markColor.foreground}">${monogram}</text>
  <text x="80" y="44" font-family="${fontFamily}" font-size="36" font-weight="700" fill="${markColor.background}">${BRAND_NAME}</text>
</svg>
`;
const mark = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128" fill="none">
  <rect width="128" height="128" rx="28" fill="${markColor.background}"/>
  <text x="64" y="86" text-anchor="middle" font-family="${fontFamily}" font-size="78" font-weight="700" fill="${markColor.foreground}">${monogram}</text>
</svg>
`;
const widgetMark = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="111" height="74" viewBox="0 0 111 74" fill="none">
  <text x="55" y="58" text-anchor="middle" font-family="${fontFamily}" font-size="64" font-weight="700" fill="currentColor">${monogram}</text>
</svg>
`;
write(BRAND_LOGOS.wordmark, wordmark);
write(BRAND_LOGOS.mark, mark);
write("apps/web/src/brand-theme.css", renderBrandThemeCss());
write("assets/prod/logo.svg", mark);
for (const iconText of [
  "assets/prod/app-icon.icon/Assets/text.svg",
  "assets/nightly/app-icon.icon/Assets/text.svg",
  "assets/dev/app-icon.icon/Assets/text.svg",
]) {
  write(iconText, mark);
}
write("apps/mobile/assets/widget/T3Mark.svg", widgetMark);

console.log("Wrote CoCode placeholder brand assets.");
