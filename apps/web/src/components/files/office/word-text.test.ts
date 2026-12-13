import type { TextRunPrimitive } from "@betteroffice/docx/layout/render";
import { expect, it } from "vite-plus/test";
import { pageText } from "./word-text";

it("[control:sync-fix-52688] reads a text box in logical order on its own line", () => {
  const run = (
    blockKey: string,
    text: string,
    logicalOrder: number,
    x: number,
  ): TextRunPrimitive => ({
    kind: "text",
    text,
    blockKey,
    logicalOrder,
    lineIndex: 0,
    x,
    baselineY: 20,
    width: 10,
    font: "12px sans-serif",
    color: "black",
  });
  const spans = pageText(
    {
      pageIndex: 0,
      width: 100,
      height: 100,
      primitives: [run("body", "Body", 0, 0), run("box", "B", 1, 60), run("box", "A", 0, 40)],
    },
    { width: (text) => text.length, ascent: 0.8, descent: 0.2 },
  );
  expect(spans.map(({ text, after }) => [text, after])).toEqual([
    ["Body", "br"],
    ["A", "tab"],
    ["B", "br"],
  ]);
});
