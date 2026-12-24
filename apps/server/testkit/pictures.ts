import * as NodeModule from "node:module";
import * as NodeZlib from "node:zlib";

const photon: typeof import("@silvia-odwyer/photon-node") = NodeModule.createRequire(
  import.meta.url,
)("@silvia-odwyer/photon-node");

const COLORS = {
  red: [220, 30, 30, 255],
  green: [30, 200, 30, 255],
  blue: [30, 30, 220, 255],
  white: [255, 255, 255, 255],
  glass: [30, 30, 220, 90],
  clear: [0, 0, 0, 0],
  gray: [117, 117, 117, 255],
} as const;
type Color = keyof typeof COLORS;

export const picture = (
  width: number,
  height: number,
  colorAt: (x: number, y: number) => Color,
) => {
  const pixels = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) pixels.set(COLORS[colorAt(x, y)], (y * width + x) * 4);
  }
  return new photon.PhotonImage(pixels, width, height);
};

const pngChunk = (type: string, data: Uint8Array) => {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const chunk = Buffer.alloc(body.length + 8);
  chunk.writeUInt32BE(data.length, 0);
  body.copy(chunk, 4);
  chunk.writeUInt32BE(NodeZlib.crc32(body), body.length + 4);
  return chunk;
};

export const blackOneBitPng = (width: number, height: number) => {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.writeUInt8(1, 8);
  const rows = Buffer.alloc((1 + Math.ceil(width / 8)) * height);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", NodeZlib.deflateSync(rows)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
};

export const plainPicture = (width: number, height: number, color: Color) =>
  picture(width, height, () => color).get_bytes();

/** The color of the test palette that is nearest to one pixel. */
export function pictureColorAt(bytes: Uint8Array, x: number, y: number): string | undefined {
  const image = photon.PhotonImage.new_from_byteslice(bytes);
  const start = (y * image.get_width() + x) * 4;
  const pixel = image.get_raw_pixels().subarray(start, start + 4);
  const distance = (color: ReadonlyArray<number>) =>
    color.reduce((total, channel, index) => total + Math.abs(channel - (pixel[index] ?? 0)), 0);
  return Object.entries(COLORS)
    .map(([name, color]) => ({ name, distance: distance(color) }))
    .sort((left, right) => left.distance - right.distance)[0]?.name;
}

export function visibleColors(bytes: Uint8Array): ReadonlyArray<string> {
  const pixels = photon.PhotonImage.new_from_byteslice(bytes).get_raw_pixels();
  const colors = new Set<string>();
  for (let start = 0; start < pixels.length; start += 4) {
    if (pixels[start + 3] !== 0) colors.add(pixels.subarray(start, start + 3).join());
  }
  return [...colors];
}
