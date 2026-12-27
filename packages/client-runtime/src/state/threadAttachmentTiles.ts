import { MessageId } from "@cocode/contracts/baseSchemas";
import type { ThreadAttachmentEntry } from "@cocode/contracts/threadAttachments";

export type AttachmentViewMode = "grid" | "list";

export interface TileText {
  readonly name: string;
  readonly maker: string;
  readonly time: string;
}

const lineOf = ({ name, maker, time }: TileText) => JSON.stringify([name, maker, time]);

export function distinctTileTexts(
  tiles: ReadonlyArray<TileText & { readonly timeWithSeconds: string }>,
): ReadonlyArray<TileText> {
  const count = new Map<string, number>();
  for (const tile of tiles) count.set(lineOf(tile), (count.get(lineOf(tile)) ?? 0) + 1);
  const seen = new Map<string, number>();
  return tiles.map((tile) => {
    const { name, maker } = tile;
    const time = (count.get(lineOf(tile)) ?? 0) > 1 ? tile.timeWithSeconds : tile.time;
    const line = lineOf({ name, maker, time });
    const place = (seen.get(line) ?? 0) + 1;
    seen.set(line, place);
    return { name: place > 1 ? `${name} (${place})` : name, maker, time };
  });
}

export type AttachmentGridRow =
  | { readonly kind: "day"; readonly key: string; readonly day: string }
  | {
      readonly kind: "tiles";
      readonly key: string;
      readonly day: string;
      readonly start: number;
      readonly length: number;
    };

export function attachmentGridRows(
  days: ReadonlyArray<string>,
  columns: number,
): ReadonlyArray<AttachmentGridRow> {
  const rows: AttachmentGridRow[] = [];
  for (let start = 0; start < days.length;) {
    const day = days[start] ?? "";
    let end = start;
    while (end < days.length && days[end] === day) end += 1;
    rows.push({ kind: "day", key: `day:${start}`, day });
    for (let first = start; first < end; first += columns) {
      const length = Math.min(columns, end - first);
      rows.push({ kind: "tiles", key: `tiles:${first}`, day, start: first, length });
    }
    start = end;
  }
  return rows;
}

const TALLEST_WHOLE_PICTURE = 3;

export const showsWholePicture = (
  size: { readonly width: number; readonly height: number } | undefined,
) =>
  size !== undefined &&
  size.height > size.width &&
  size.height < size.width * TALLEST_WHOLE_PICTURE;

const MIME_BADGE_OVERRIDES: Readonly<Record<string, string>> = {
  "application/pdf": "PDF",
  "application/json": "JSON",
  "application/zip": "ZIP",
  "application/x-zip-compressed": "ZIP",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "DOCX",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "XLSX",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "PPTX",
  "text/csv": "CSV",
  "text/markdown": "MD",
  "text/html": "HTML",
  "text/plain": "TXT",
  "image/jpeg": "JPG",
  "image/svg+xml": "SVG",
  "video/quicktime": "MOV",
};

const EXTENSION_PATTERN = /\.([a-z0-9]{1,5})$/i;

export function attachmentTypeBadge(
  entry: Pick<ThreadAttachmentEntry, "kind" | "name" | "mimeType">,
): string {
  if (entry.kind === "page") return "HTML";
  const extMatch = EXTENSION_PATTERN.exec(entry.name.trim());
  if (extMatch?.[1]) {
    const ext = extMatch[1].toUpperCase();
    return ext === "JPEG" ? "JPG" : ext;
  }
  const normalizedMime = entry.mimeType?.split(";", 1)[0]?.trim().toLowerCase();
  if (normalizedMime) {
    const override = MIME_BADGE_OVERRIDES[normalizedMime];
    if (override) return override;
    const subtype = normalizedMime.split("/")[1];
    if (subtype && /^[a-z0-9]{1,5}$/i.test(subtype)) {
      return subtype.toUpperCase();
    }
  }
  switch (entry.kind) {
    case "video":
      return "VIDEO";
    case "image":
      return "IMG";
    case "file":
      return "FILE";
  }
}

export function formatImageDimensions(
  size: { readonly width: number; readonly height: number } | null | undefined,
): string | null {
  return size && size.width > 0 && size.height > 0 ? `${size.width}×${size.height}` : null;
}

export function attachmentRecordJumpId(record: ThreadAttachmentEntry["record"]): MessageId {
  return record._tag === "message" ? record.messageId : MessageId.make(String(record.itemId));
}
