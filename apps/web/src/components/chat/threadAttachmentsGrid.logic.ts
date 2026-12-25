import type { AttachmentGridRow } from "@cocode/client-runtime/state/threadAttachmentTiles";

export const attachmentGridRowIndex = (rows: ReadonlyArray<AttachmentGridRow>, index: number) =>
  rows.findIndex(
    (row) => row.kind === "tiles" && index >= row.start && index < row.start + row.length,
  );

export function neighborKey(
  before: ReadonlyArray<string>,
  after: ReadonlyArray<string>,
  key: string | null,
): string | null {
  if (before.length === 0) return after[0] ?? null;
  const left = new Set(after);
  if (key === null || left.has(key)) return key;
  const at = before.indexOf(key);
  return (
    before.slice(at + 1).find((other) => left.has(other)) ??
    before.slice(0, at).findLast((other) => left.has(other)) ??
    null
  );
}

export function movedTileIndex(
  rows: ReadonlyArray<AttachmentGridRow>,
  index: number,
  key: string,
): number | null {
  const tileRows = rows.filter((row) => row.kind === "tiles");
  const lastRow = tileRows.at(-1);
  if (lastRow === undefined) return null;
  const last = lastRow.start + lastRow.length - 1;
  const at = attachmentGridRowIndex(tileRows, index);
  const column = index - (tileRows[at]?.start ?? 0);
  const inRow = (row: (typeof tileRows)[number] | undefined) =>
    row === undefined ? index : row.start + Math.min(column, row.length - 1);
  switch (key) {
    case "ArrowLeft":
      return Math.max(0, index - 1);
    case "ArrowRight":
      return Math.min(last, index + 1);
    case "ArrowUp":
      return inRow(tileRows[at - 1]);
    case "ArrowDown":
      return inRow(tileRows[at + 1]);
    case "Home":
      return 0;
    case "End":
      return last;
    default:
      return null;
  }
}
