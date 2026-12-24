export interface ImageDimensions {
  readonly width: number;
  readonly height: number;
}

/** Allows several 64 KiB JPEG metadata segments before the dimensions header. */
export const IMAGE_DIMENSIONS_HEADER_BYTES = 256 * 1024;

interface ImageHeader {
  readonly storedSize: ImageDimensions;
  readonly exifOrientation: number;
}

export function readImageHeader(bytes: Uint8Array): ImageHeader | null {
  const header = readPng(bytes) ?? upright(readGif(bytes) ?? readWebp(bytes)) ?? readJpeg(bytes);
  return header && header.storedSize.width > 0 && header.storedSize.height > 0 ? header : null;
}

export const orientationSwapsAxes = (orientation: number) => orientation >= 5;

export function readImageDimensions(bytes: Uint8Array): ImageDimensions | null {
  const header = readImageHeader(bytes);
  if (header === null) return null;
  const { width, height } = header.storedSize;
  return orientationSwapsAxes(header.exifOrientation)
    ? { width: height, height: width }
    : header.storedSize;
}

const upright = (storedSize: ImageDimensions | null): ImageHeader | null =>
  storedSize && { storedSize, exifOrientation: 1 };

const view = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

function readPng(bytes: Uint8Array): ImageHeader | null {
  if (bytes.length < 24) return null;
  if (
    bytes[0] !== 0x89 ||
    bytes[1] !== 0x50 ||
    bytes[2] !== 0x4e ||
    bytes[3] !== 0x47 ||
    bytes[12] !== 0x49 ||
    bytes[13] !== 0x48 ||
    bytes[14] !== 0x44 ||
    bytes[15] !== 0x52
  ) {
    return null;
  }
  const data = view(bytes);
  const storedSize = { width: data.getUint32(16), height: data.getUint32(20) };
  for (let offset = 8; offset + 8 <= bytes.length;) {
    const end = offset + 12 + data.getUint32(offset);
    const type = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8));
    if (end > bytes.length || type === "IDAT") break;
    if (type === "eXIf") {
      return { storedSize, exifOrientation: tiffOrientation(bytes, offset + 8, end - 4) };
    }
    offset = end;
  }
  return upright(storedSize);
}

function readGif(bytes: Uint8Array): ImageDimensions | null {
  if (bytes.length < 10) return null;
  if (bytes[0] !== 0x47 || bytes[1] !== 0x49 || bytes[2] !== 0x46 || bytes[3] !== 0x38) return null;
  const data = view(bytes);
  return { width: data.getUint16(6, true), height: data.getUint16(8, true) };
}

function readWebp(bytes: Uint8Array): ImageDimensions | null {
  if (bytes.length < 16) return null;
  if (
    bytes[0] !== 0x52 ||
    bytes[1] !== 0x49 ||
    bytes[2] !== 0x46 ||
    bytes[3] !== 0x46 ||
    bytes[8] !== 0x57 ||
    bytes[9] !== 0x45 ||
    bytes[10] !== 0x42 ||
    bytes[11] !== 0x50
  ) {
    return null;
  }
  const data = view(bytes);
  const chunk = String.fromCharCode(bytes[12]!, bytes[13]!, bytes[14]!, bytes[15]!);
  switch (chunk) {
    case "VP8 ":
      if (bytes.length < 30) return null;
      return {
        width: data.getUint16(26, true) & 0x3fff,
        height: data.getUint16(28, true) & 0x3fff,
      };
    case "VP8L": {
      if (bytes.length < 25) return null;
      const packed = data.getUint32(21, true);
      return { width: (packed & 0x3fff) + 1, height: ((packed >>> 14) & 0x3fff) + 1 };
    }
    case "VP8X":
      if (bytes.length < 30) return null;
      return {
        width: (bytes[24]! | (bytes[25]! << 8) | (bytes[26]! << 16)) + 1,
        height: (bytes[27]! | (bytes[28]! << 8) | (bytes[29]! << 16)) + 1,
      };
    default:
      return null;
  }
}

function readJpeg(bytes: Uint8Array): ImageHeader | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  const data = view(bytes);
  let offset = 2;
  let exifOrientation = 1;
  let storedSize: ImageDimensions | null = null;
  while (offset + 9 <= bytes.length) {
    if (bytes[offset] !== 0xff) break;
    const marker = bytes[offset + 1]!;
    if (marker === 0xff) {
      offset += 1;
      continue;
    }
    // Exclude arithmetic-coding and Huffman-table markers from the frame-header range.
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      const height = data.getUint16(offset + 5);
      const width = data.getUint16(offset + 7);
      storedSize ??= { width, height };
    }
    if (marker === 0xd9 || marker === 0xda) break;
    // TEM and the restart markers stand alone, with no length field.
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2;
      continue;
    }
    const length = data.getUint16(offset + 2);
    if (marker === 0xe1 && exifOrientation === 1) {
      exifOrientation = readExifOrientation(bytes, offset + 4, offset + 2 + length);
    }
    if (storedSize && exifOrientation !== 1) break;
    if (length < 2) break;
    offset += 2 + length;
  }
  return storedSize && { storedSize, exifOrientation };
}

function readExifOrientation(bytes: Uint8Array, start: number, end: number): number {
  end = Math.min(end, bytes.length);
  if (end - start < 14 || String.fromCharCode(...bytes.subarray(start, start + 4)) !== "Exif") {
    return 1;
  }
  return tiffOrientation(bytes, start + 6, end);
}

function tiffOrientation(bytes: Uint8Array, tiff: number, end: number): number {
  if (end - tiff < 8) return 1;
  const data = view(bytes);
  const littleEndian = bytes[tiff] === 0x49 && bytes[tiff + 1] === 0x49;
  if (!littleEndian && !(bytes[tiff] === 0x4d && bytes[tiff + 1] === 0x4d)) return 1;
  const ifd = tiff + data.getUint32(tiff + 4, littleEndian);
  if (ifd + 2 > end) return 1;
  const entries = data.getUint16(ifd, littleEndian);
  for (let i = 0; i < entries; i += 1) {
    const entry = ifd + 2 + i * 12;
    if (entry + 12 > end) return 1;
    if (data.getUint16(entry, littleEndian) === 0x0112) {
      const orientation = data.getUint16(entry + 8, littleEndian);
      return orientation >= 1 && orientation <= 8 ? orientation : 1;
    }
  }
  return 1;
}
