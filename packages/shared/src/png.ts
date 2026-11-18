const PNG_SIGNATURE_HEAD = 0x89504e47;
const PNG_SIGNATURE_TAIL = 0x0d0a1a0a;
const PNG_HEADER = 0x49484452;
const PNG_IMAGE_DATA = 0x49444154;
const PNG_END = 0x49454e44;
const PNG_SIGNATURE_BYTES = 8;
const CHUNK_OVERHEAD_BYTES = 12;
const HEADER_DATA_BYTES = 13;

/** A device command can wrap its PNG in status text on the same output stream. */
export function extractPng<Buffer extends ArrayBufferLike>(
  bytes: Uint8Array<Buffer>,
): Uint8Array<Buffer> | undefined {
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const start = bytes.findIndex(
    (byte, offset) =>
      byte === 0x89 &&
      offset + PNG_SIGNATURE_BYTES <= data.byteLength &&
      data.getUint32(offset) === PNG_SIGNATURE_HEAD &&
      data.getUint32(offset + 4) === PNG_SIGNATURE_TAIL,
  );
  if (start === -1) return undefined;

  const header = start + PNG_SIGNATURE_BYTES;
  let offset = header + CHUNK_OVERHEAD_BYTES + HEADER_DATA_BYTES;
  if (
    offset > data.byteLength ||
    data.getUint32(header) !== HEADER_DATA_BYTES ||
    data.getUint32(header + 4) !== PNG_HEADER
  )
    return undefined;

  let hasImageData = false;
  while (offset + CHUNK_OVERHEAD_BYTES <= data.byteLength) {
    const length = data.getUint32(offset);
    const kind = data.getUint32(offset + 4);
    offset += length + CHUNK_OVERHEAD_BYTES;
    if (offset > data.byteLength) return undefined;
    if (kind === PNG_IMAGE_DATA && length > 0) hasImageData = true;
    if (kind === PNG_END)
      return hasImageData && length === 0 ? bytes.subarray(start, offset) : undefined;
  }
  return undefined;
}
