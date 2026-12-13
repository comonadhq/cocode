import { describe, expect, it } from "vite-plus/test";

import type { GhosttyCell, GhosttySnapshot } from "./core";
import { renderGhosttySnapshot } from "./renderer";

const background = { r: 255, g: 255, b: 255 };

const blank: GhosttyCell = {
  text: "",
  wide: 0,
  foreground: { r: 0, g: 0, b: 0 },
  background,
  bold: false,
  italic: false,
  invisible: false,
  strikethrough: false,
  overline: false,
  underline: false,
  selected: false,
};

function pixelsOffBackground(context: CanvasRenderingContext2D): number {
  const { data } = context.getImageData(0, 0, context.canvas.width, context.canvas.height);
  let count = 0;
  for (let index = 0; index < data.length; index += 4) {
    if (data[index] !== 255 || data[index + 1] !== 255 || data[index + 2] !== 255) count += 1;
  }
  return count;
}

function scaledContext(scale: number): CanvasRenderingContext2D {
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(40 * scale);
  canvas.height = Math.round(60 * scale);
  const context = canvas.getContext("2d");
  if (!context) throw new Error("2D canvas unavailable");
  context.setTransform(scale, 0, 0, scale, 0, 0);
  return context;
}

const layout = {
  metrics: { width: 7.8, height: 17, baseline: 13 },
  fontSize: 13,
  fontFamily: "monospace",
  padding: 4,
  originY: 4,
};

describe.each([1.25, 2.2])("renderGhosttySnapshot at a %sx device pixel ratio", (scale) => {
  it.each([
    ["bar", 0],
    ["block", 1],
    ["underline", 2],
    ["hollow block", 3],
  ])("erases a %s cursor completely when it blinks off", (_name, cursorStyle) => {
    const context = scaledContext(scale);
    const snapshot: GhosttySnapshot = {
      cols: 3,
      rows: 3,
      foreground: { r: 0, g: 0, b: 0 },
      background,
      cursor: { r: 0, g: 0, b: 0 },
      cursorX: 2,
      cursorY: 1,
      cursorVisible: true,
      cursorBlinking: true,
      cursorStyle,
      dirtyRows: new Set(),
      rowData: [0, 1, 2].map(() => ({
        cells: [blank, blank, blank],
        text: "",
        isWrapContinuation: false,
        wrapsToNext: false,
      })),
    };
    const options = { ...layout, context, snapshot };

    renderGhosttySnapshot({ ...options, forceFull: true, cursorOn: true });
    expect(pixelsOffBackground(context)).toBeGreaterThan(0);

    renderGhosttySnapshot({ ...options, forceFull: false, cursorOn: false, previousCursorY: 1 });
    expect(pixelsOffBackground(context)).toBe(0);
  });
});

function blockCursorSnapshot(cell: GhosttyCell): GhosttySnapshot {
  return {
    cols: 1,
    rows: 1,
    foreground: blank.foreground,
    background,
    cursor: blank.foreground,
    cursorX: 0,
    cursorY: 0,
    cursorVisible: true,
    cursorBlinking: false,
    cursorStyle: 1,
    dirtyRows: new Set(),
    rowData: [{ cells: [cell], text: cell.text, isWrapContinuation: false, wrapsToNext: false }],
  };
}

it("[control:sync-fix-52146] keeps the link underline visible under the block cursor", () => {
  const context = scaledContext(1);
  const options = {
    ...layout,
    context,
    snapshot: blockCursorSnapshot(blank),
    forceFull: true,
    cursorOn: true,
  };
  const pixel = () => Array.from(context.getImageData(6, 19, 1, 1).data);
  renderGhosttySnapshot(options);
  expect(pixel()).toEqual([0, 0, 0, 255]);
  renderGhosttySnapshot({
    ...options,
    hoveredLinkRange: { start: { x: 0, y: 0 }, end: { x: 0, y: 0 } },
  });
  expect(pixel()).toEqual([255, 255, 255, 255]);
});

it("[control:sync-fix-52146-clip] confines inverted text to the cursor cell", () => {
  const context = scaledContext(1);
  const snapshot = blockCursorSnapshot({ ...blank, text: "M" });
  const options = {
    ...layout,
    context,
    snapshot,
    metrics: { ...layout.metrics, baseline: 4 },
    forceFull: false,
  };
  context.fillStyle = "black";
  context.fillRect(0, 0, 40, 4);
  const margin = () => Array.from(context.getImageData(4, 0, 8, 4).data);
  renderGhosttySnapshot({ ...options, cursorOn: false });
  const before = margin();
  renderGhosttySnapshot({ ...options, cursorOn: true });
  expect(margin()).toEqual(before);
});
