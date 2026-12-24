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
