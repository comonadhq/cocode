import { describe, expect, it } from "vite-plus/test";

import { selectionAt, selectionKeyReducer } from "@betteroffice/xlsx/headless";

import {
  contains,
  extendSelection,
  hiddenSpan,
  lastCell,
  parseSpans,
  selectCell,
} from "./sheet-cells";

describe("selectCell", () => {
  it("resolves the merged cell reached after stepping off hidden rows or columns", () => {
    const c5e5 = { top: 4, bottom: 4, left: 2, right: 4 };
    const rows3to4 = { rows: [{ start: 2, end: 3 }], columns: [] };
    expect(selectCell({ row: 2, col: 3 }, [c5e5], rows3to4)).toEqual(
      selectionAt({ row: 4, col: 2 }),
    );
    expect(
      selectCell({ row: 2, col: 3 }, [{ top: 2, bottom: 3, left: 3, right: 4 }, c5e5], rows3to4),
    ).toEqual(selectionAt({ row: 4, col: 2 }));
    expect(
      selectCell(
        { row: lastCell.row, col: 3 },
        [{ top: lastCell.row - 3, bottom: lastCell.row - 2, left: 2, right: 4 }],
        { rows: [{ start: lastCell.row - 1, end: lastCell.row }], columns: [] },
      ),
    ).toEqual(selectionAt({ row: lastCell.row - 3, col: 2 }));
  });
});

describe("extendSelection", () => {
  it("[control:sync-fix-53112] keeps a drag or Shift+click inside one merged cell as that cell, and an arrow key leaves it", () => {
    const b1 = selectionAt({ row: 0, col: 1 });
    const b1d1 = [{ top: 0, left: 1, bottom: 0, right: 3 }];
    const dragged = extendSelection(b1, { row: 0, col: 2 }, b1d1);
    expect(dragged).toEqual(b1);
    const pressLeft = (shiftKey: boolean) =>
      selectionKeyReducer(
        dragged,
        { key: "ArrowLeft", shiftKey, ctrlKey: false, metaKey: false },
        { rows: lastCell.row + 1, cols: lastCell.col + 1, rowsPerPage: 10 },
        undefined,
        undefined,
        { mergeAt: (row, col) => b1d1.find((merge) => contains(merge, { row, col })) ?? null },
      );
    const a1 = { row: 0, col: 0 };
    expect(pressLeft(false)).toEqual({ type: "move", selection: selectionAt(a1) });
    expect(pressLeft(true)).toEqual({
      type: "move",
      selection: { anchor: { row: 0, col: 1 }, focus: a1 },
    });
    expect(extendSelection(b1, { row: 0, col: 4 }, b1d1)).toEqual({
      anchor: { row: 0, col: 1 },
      focus: { row: 0, col: 4 },
    });
  });
});

describe("hiddenSpan", () => {
  it("finds the hidden run holding a row, however the export orders or splits it", () => {
    const spans = parseSpans(["20", "10:12", "2:8", "3:4", "9", "bad"], "rows");
    expect(spans).toEqual([
      { start: 1, end: 11 },
      { start: 19, end: 19 },
    ]);
    expect([0, 1, 11, 12, 18, 19, 20].map((row) => hiddenSpan(row, spans)?.start)).toEqual([
      undefined,
      1,
      1,
      undefined,
      undefined,
      19,
      undefined,
    ]);
  });
});
