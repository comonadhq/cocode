#!/usr/bin/env node
// Rasterise the Comonad mark (white on black) into the existing brand-asset paths.

import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeZlib from "node:zlib";
import {
  BRAND_LOGOS,
  BRAND_MARK_COLORS,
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

// 32-grid mark and the optically adjusted 16px favicon. Centres sit left of the
// chord so the major arc opens to the right.
const GEOM_32 = geometry(23, 9, 23, 23, 10, 4, 18.5, 16, 3);
const GEOM_16 = geometry(11.5, 4.5, 11.5, 11.5, 5, 2.25, 9.25, 8, 1.75);

function geometry(x0, y0, x1, y1, radius, stroke, dotX, dotY, dotR) {
  const midY = (y0 + y1) / 2;
  const halfChord = (y1 - y0) / 2;
  return {
    view: x0 > 16 ? 32 : 16,
    cx: x0 - Math.sqrt(radius * radius - halfChord * halfChord),
    cy: midY,
    r: radius,
    stroke,
    gap: Math.atan2(halfChord, Math.sqrt(radius * radius - halfChord * halfChord)),
    caps: [
      [x0, y0],
      [x1, y1],
    ],
    dot: [dotX, dotY, dotR],
  };
}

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

function encodePng(width, height, pixels) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const row = y * (width * 4 + 1);
    raw[row] = 0;
    pixels.copy(raw, row + 1, y * width * 4, (y + 1) * width * 4);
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

function onMark(geom, x, y) {
  const dx = x - geom.cx;
  const dy = y - geom.cy;
  const dist = Math.hypot(dx, dy);
  const half = geom.stroke / 2;
  if (dist >= geom.r - half && dist <= geom.r + half && Math.abs(Math.atan2(dy, dx)) > geom.gap) {
    return true;
  }
  for (const [px, py] of geom.caps) {
    const ex = x - px;
    const ey = y - py;
    if (ex * ex + ey * ey <= half * half) return true;
  }
  const [dotX, dotY, dotR] = geom.dot;
  const fx = x - dotX;
  const fy = y - dotY;
  return fx * fx + fy * fy <= dotR * dotR;
}

const rendered = new Map();

function renderIcon(size, palette, mode) {
  const key = `${size}:${mode}:${palette.bg.join(",")}:${palette.fg.join(",")}`;
  const cached = rendered.get(key);
  if (cached) return cached;

  const pixels = Buffer.alloc(size * size * 4);
  if (mode === "solid") {
    for (let i = 0; i < size * size; i += 1) {
      const offset = i * 4;
      pixels[offset] = palette.bg[0];
      pixels[offset + 1] = palette.bg[1];
      pixels[offset + 2] = palette.bg[2];
      pixels[offset + 3] = 255;
    }
    const png = encodePng(size, size, pixels);
    rendered.set(key, png);
    return png;
  }

  const geom = size <= 16 ? GEOM_16 : GEOM_32;
  // Foreground layers sit inside the adaptive-icon safe zone. Tiles fill the viewBox.
  const fit = mode === "mark" ? 0.78 : 1;
  const scale = (size * fit) / geom.view;
  const origin = (size - geom.view * scale) / 2;
  const radius = size * 0.22;
  const samples = size >= 256 ? 2 : 4;
  const sampleCount = samples * samples;

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let cover = 0;
      let plate = 0;
      for (let sy = 0; sy < samples; sy += 1) {
        for (let sx = 0; sx < samples; sx += 1) {
          const px = x + (sx + 0.5) / samples;
          const py = y + (sy + 0.5) / samples;
          if (onMark(geom, (px - origin) / scale, (py - origin) / scale)) cover += 1;
          if (mode === "tile" && inRoundRect(px, py, size, radius)) plate += 1;
        }
      }
      const fgA = cover / sampleCount;
      const bgA = mode === "tile" ? plate / sampleCount : 0;
      const alpha = fgA + bgA * (1 - fgA);
      const offset = (y * size + x) * 4;
      if (alpha <= 0) continue;
      const mix = fgA / alpha;
      pixels[offset] = Math.round(palette.fg[0] * mix + palette.bg[0] * (1 - mix));
      pixels[offset + 1] = Math.round(palette.fg[1] * mix + palette.bg[1] * (1 - mix));
      pixels[offset + 2] = Math.round(palette.fg[2] * mix + palette.bg[2] * (1 - mix));
      pixels[offset + 3] = Math.round(alpha * 255);
    }
  }

  const png = encodePng(size, size, pixels);
  rendered.set(key, png);
  return png;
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

function assertSourceMarks() {
  const mark = NodeFS.readFileSync(NodePath.join(repoRoot, BRAND_LOGOS.mark), "utf8");
  const mark16 = NodeFS.readFileSync(NodePath.join(repoRoot, BRAND_LOGOS.mark16), "utf8");
  if (!mark.includes("M23 9A10 10 0 1 0 23 23") || !mark.includes('cx="18.5"')) {
    throw new Error(`${BRAND_LOGOS.mark} is not the Comonad 32-grid mark`);
  }
  if (!mark16.includes("M11.5 4.5A5 5 0 1 0 11.5 11.5") || !mark16.includes('cx="9.25"')) {
    throw new Error(`${BRAND_LOGOS.mark16} is not the Comonad 16px mark`);
  }
}

const OUTPUTS = {
  production: {
    ios: "assets/prod/black-ios-1024.png",
    mac: "assets/prod/black-macos-1024.png",
    universal: "assets/prod/black-universal-1024.png",
    appleTouch: "assets/prod/cocode-black-web-apple-touch-180.png",
    webIcon192: "assets/prod/cocode-black-web-icon-192x192.png",
    webIcon512: "assets/prod/cocode-black-web-icon-512x512.png",
    favicon16: "assets/prod/cocode-black-web-favicon-16x16.png",
    favicon32: "assets/prod/cocode-black-web-favicon-32x32.png",
    faviconIco: "assets/prod/cocode-black-web-favicon.ico",
    windowsIco: "assets/prod/cocode-black-windows.ico",
  },
  nightly: {
    ios: "assets/nightly/nightly-ios-1024.png",
    mac: "assets/nightly/nightly-macos-1024.png",
    universal: "assets/nightly/nightly-universal-1024.png",
    appleTouch: "assets/nightly/nightly-web-apple-touch-180.png",
    webIcon192: "assets/nightly/nightly-web-icon-192x192.png",
    webIcon512: "assets/nightly/nightly-web-icon-512x512.png",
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
    webIcon192: "assets/dev/blueprint-web-icon-192x192.png",
    webIcon512: "assets/dev/blueprint-web-icon-512x512.png",
    favicon16: "assets/dev/blueprint-web-favicon-16x16.png",
    favicon32: "assets/dev/blueprint-web-favicon-32x32.png",
    faviconIco: "assets/dev/blueprint-web-favicon.ico",
    windowsIco: "assets/dev/blueprint-windows.ico",
  },
};

const WINDOWS_SIZES = [16, 24, 32, 48, 64, 128, 256];

assertSourceMarks();

for (const [name, palette] of Object.entries(VARIANTS)) {
  const paths = OUTPUTS[name];
  const tile1024 = renderIcon(1024, palette, "tile");
  write(paths.ios, tile1024);
  write(paths.mac, tile1024);
  write(paths.universal, tile1024);
  write(paths.appleTouch, renderIcon(180, palette, "tile"));
  write(paths.webIcon192, renderIcon(192, palette, "tile"));
  write(paths.webIcon512, renderIcon(512, palette, "tile"));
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
write("apps/web/public/icon-192x192.png", renderIcon(192, dev, "tile"));
write("apps/web/public/icon-512x512.png", renderIcon(512, dev, "tile"));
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
  renderIcon(432, VARIANTS.development, "solid"),
);
write(
  "apps/mobile/assets/android-icon-background-nightly.png",
  renderIcon(432, VARIANTS.nightly, "solid"),
);
write("apps/mobile/assets/android-splash-icon-dev.png", renderIcon(1152, foreground, "mark"));
write("apps/mobile/assets/android-splash-icon-nightly.png", renderIcon(1152, foreground, "mark"));
write("apps/mobile/assets/android-splash-icon-prod.png", renderIcon(1152, foreground, "mark"));

const iconMark = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128" fill="none">
  <g transform="scale(4)">
    <path d="M23 9A10 10 0 1 0 23 23" stroke="#fff" stroke-width="4" stroke-linecap="round"/>
    <circle cx="18.5" cy="16" r="3" fill="#fff"/>
  </g>
</svg>
`;
const widgetMark = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="48" height="32" viewBox="0 0 48 32" fill="none">
  <g transform="translate(8 0)">
    <path d="M23 9A10 10 0 1 0 23 23" stroke="currentColor" stroke-width="4" stroke-linecap="round"/>
    <circle cx="18.5" cy="16" r="3" fill="currentColor"/>
  </g>
</svg>
`;

write(
  "apps/web/src/brand-theme.css",
  renderBrandThemeCss().replace(/#([0-9A-Fa-f]{3,8})\b/g, (hex) => hex.toLowerCase()),
);
write("assets/prod/logo.svg", NodeFS.readFileSync(NodePath.join(repoRoot, BRAND_LOGOS.mark)));
for (const iconText of [
  "assets/prod/app-icon.icon/Assets/text.svg",
  "assets/nightly/app-icon.icon/Assets/text.svg",
  "assets/dev/app-icon.icon/Assets/text.svg",
]) {
  write(iconText, iconMark);
}
write("apps/mobile/assets/widget/CoCodeMark.svg", widgetMark);

for (const iconJson of [
  "assets/prod/app-icon.icon/icon.json",
  "assets/nightly/app-icon.icon/icon.json",
  "assets/dev/app-icon.icon/icon.json",
]) {
  const icon = JSON.parse(NodeFS.readFileSync(NodePath.join(repoRoot, iconJson), "utf8"));
  let changed = false;
  for (const group of icon.groups ?? []) {
    if (group.shadow) {
      delete group.shadow;
      changed = true;
    }
    if (group.translucency && (group.translucency.enabled || group.translucency.value !== 0)) {
      group.translucency.enabled = false;
      group.translucency.value = 0;
      changed = true;
    }
  }
  if (changed) write(iconJson, `${JSON.stringify(icon, null, 2)}\n`);
}

console.log("Wrote Comonad brand assets.");
