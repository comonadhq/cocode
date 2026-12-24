import * as NodeModule from "node:module";

const photon: typeof import("@silvia-odwyer/photon-node") = NodeModule.createRequire(
  import.meta.url,
)("@silvia-odwyer/photon-node");

const COLORS = {
  red: [220, 30, 30, 255],
  green: [30, 200, 30, 255],
  blue: [30, 30, 220, 255],
  white: [255, 255, 255, 255],
  glass: [30, 30, 220, 90],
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
