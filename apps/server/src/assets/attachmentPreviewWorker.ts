import * as NodeModule from "node:module";
import * as NodeV8 from "node:v8";

import { orientationSwapsAxes, readImageHeader } from "@cocode/shared/imageDimensions";

import type { PreviewReply } from "./AttachmentPreview.ts";

type Photon = typeof import("@silvia-odwyer/photon-node");
type PhotonImage = import("@silvia-odwyer/photon-node").PhotonImage;

const LONG_EDGE_PIXELS = 480;
const JPEG_QUALITY = 72;
const MAX_WEBP_BYTES = 40 * 1024;
const GRAY_BETWEEN_BLACK_AND_WHITE = 117;
const MAX_SOURCE_PIXELS = 24_000_000;
const WASM_PAGE_BYTES = 64 * 1024;
const MAX_DECODER_BYTES = 512 * 1024 * 1024;

const loadPhoton = (): Photon =>
  NodeModule.createRequire(import.meta.url)("@silvia-odwyer/photon-node");

interface Pixels {
  readonly rgba: Uint8Array;
  readonly width: number;
  readonly height: number;
}

function shrink(photon: Photon, image: PhotonImage, width: number, height: number): Pixels {
  const small = photon.resize(image, width, height, photon.SamplingFilter.Triangle);
  const pixels = { rgba: small.get_raw_pixels(), width, height };
  small.free();
  return pixels;
}

function recolorTranslucent(
  rgba: Uint8Array,
  colorOf: (channel: number, alpha: number) => number,
): void {
  for (let start = 0; start < rgba.length; start += 4) {
    const alpha = rgba[start + 3] ?? 0;
    if (alpha === 255) continue;
    for (let index = start; index < start + 3; index += 1) {
      rgba[index] = Math.round(colorOf(rgba[index] ?? 0, alpha));
    }
  }
}

function encode(
  photon: Photon,
  { rgba, width, height }: Pixels,
  bytesOf: (image: PhotonImage) => Uint8Array,
): Uint8Array {
  const image = new photon.PhotonImage(rgba, width, height);
  const bytes = bytesOf(image);
  image.free();
  return bytes;
}

function turnUpright({ rgba, width, height }: Pixels, orientation: number): Pixels {
  if (orientation === 1) return { rgba, width, height };
  const swapsAxes = orientationSwapsAxes(orientation);
  const mirrorsColumns = [2, 3, 7, 8].includes(orientation);
  const mirrorsRows = [3, 4, 6, 7].includes(orientation);
  const upright = { width: swapsAxes ? height : width, height: swapsAxes ? width : height };
  const turned = new Uint8Array(rgba.length);
  for (let y = 0; y < height; y += 1) {
    const row = mirrorsRows ? height - 1 - y : y;
    for (let x = 0; x < width; x += 1) {
      const column = mirrorsColumns ? width - 1 - x : x;
      const target = swapsAxes ? column * upright.width + row : row * upright.width + column;
      const source = (y * width + x) * 4;
      turned.set(rgba.subarray(source, source + 4), target * 4);
    }
  }
  return { rgba: turned, ...upright };
}

const isOpaque = (rgba: Uint8Array) =>
  rgba.every((channel, index) => index % 4 !== 3 || channel === 255);

function makePreview(photon: Photon, source: Uint8Array): PreviewReply {
  const header = readImageHeader(source);
  if (header === null) return { _tag: "Refused", reason: "unsupported" };
  if (header.storedSize.width * header.storedSize.height > MAX_SOURCE_PIXELS) {
    return { _tag: "Refused", reason: "too-large" };
  }
  const original = photon.PhotonImage.new_from_byteslice(source);
  const [width, height] = [original.get_width(), original.get_height()];
  const scale = Math.min(1, LONG_EDGE_PIXELS / Math.max(width, height));
  const smallWidth = Math.max(1, Math.round(width * scale));
  const smallHeight = Math.max(1, Math.round(height * scale));
  let small = shrink(photon, original, smallWidth, smallHeight);
  if (isOpaque(small.rgba)) {
    original.free();
  } else {
    const rgba = original.get_raw_pixels();
    original.free();
    recolorTranslucent(rgba, (channel, alpha) => (channel * alpha) / 255);
    const premultiplied = new photon.PhotonImage(rgba, width, height);
    small = shrink(photon, premultiplied, smallWidth, smallHeight);
    premultiplied.free();
    recolorTranslucent(small.rgba, (channel, alpha) =>
      alpha === 0 ? 0 : Math.min(255, (channel * 255) / alpha),
    );
  }
  const upright = turnUpright(small, header.exifOrientation);
  const size = { width: upright.width, height: upright.height };
  if (!isOpaque(upright.rgba)) {
    const bytes = encode(photon, upright, (image) => image.get_bytes_webp());
    if (bytes.length <= MAX_WEBP_BYTES) {
      return { _tag: "Preview", ...size, mimeType: "image/webp", bytes };
    }
    recolorTranslucent(
      upright.rgba,
      (channel, alpha) => (channel * alpha + GRAY_BETWEEN_BLACK_AND_WHITE * (255 - alpha)) / 255,
    );
    for (let index = 3; index < upright.rgba.length; index += 4) upright.rgba[index] = 255;
  }
  const bytes = encode(photon, upright, (image) => image.get_bytes_jpeg(JPEG_QUALITY));
  return { _tag: "Preview", ...size, mimeType: "image/jpeg", bytes };
}

function replyTo(source: unknown): PreviewReply {
  if (!(source instanceof Uint8Array)) return { _tag: "Refused", reason: "unsupported" };
  let photon: Photon;
  try {
    photon = loadPhoton();
  } catch {
    return { _tag: "Refused", reason: "no-decoder" };
  }
  try {
    return makePreview(photon, source);
  } catch {
    return { _tag: "Refused", reason: "undecodable" };
  }
}

export function runAttachmentPreviewWorker(): void {
  if (process.send === undefined) throw new Error("The preview process requires an IPC channel.");
  const send = process.send.bind(process);
  NodeV8.setFlagsFromString(`--wasm-max-mem-pages=${MAX_DECODER_BYTES / WASM_PAGE_BYTES}`);
  process.on("message", (source: unknown) => send(replyTo(source)));
}
