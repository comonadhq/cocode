const MAC_CYRILLIC = "x-mac-cyrillic";

const FONT_CODE_PAGES = new Map([
  [0, "windows-1252"],
  [77, "macintosh"],
  [89, MAC_CYRILLIC],
  [128, "shift_jis"],
  [129, "euc-kr"],
  [134, "gbk"],
  [136, "big5"],
  [161, "windows-1253"],
  [162, "windows-1254"],
  [163, "windows-1258"],
  [177, "windows-1255"],
  [178, "windows-1256"],
  [186, "windows-1257"],
  [204, "windows-1251"],
  [222, "windows-874"],
  [238, "windows-1250"],
  [255, "ibm866"],
]);

const RTF_CODE_PAGES = new Map([
  [0, "windows-1252"],
  [866, "ibm866"],
  [874, "windows-874"],
  [932, "shift_jis"],
  [936, "gbk"],
  [949, "euc-kr"],
  [950, "big5"],
  [10000, "macintosh"],
  [10007, MAC_CYRILLIC],
  [54936, "gb18030"],
  [65001, "utf-8"],
]);

export type RtfDecoder = Pick<InstanceType<typeof TextDecoder>, "decode">;

function decoderFor(label: string | undefined): RtfDecoder | undefined {
  if (!label) return undefined;
  const decoder = new TextDecoder(label, { ignoreBOM: true });
  if (label !== MAC_CYRILLIC) return decoder;
  return {
    decode: (bytes) =>
      decoder.decode(bytes).replaceAll("Ґ", "¢").replaceAll("ґ", "∂").replaceAll("€", "¤"),
  };
}

export function rtfCodePageDecoder(value: number) {
  return decoderFor(
    RTF_CODE_PAGES.get(value) ?? (value >= 1250 && value <= 1258 ? `windows-${value}` : undefined),
  );
}

export function rtfFontDecoder(charset: number) {
  return decoderFor(FONT_CODE_PAGES.get(charset));
}
