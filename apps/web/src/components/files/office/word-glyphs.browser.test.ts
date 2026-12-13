import type { GlyphRunPrimitive } from "@betteroffice/docx/layout/render";
import { requirePresent } from "@cocode/shared/testing/requirePresent";
import { expect, it } from "vite-plus/test";
import { withWholeMissingGlyphs } from "./word-glyphs";

it("[control:sync-fix-52101] keeps joined emoji and Indic conjuncts intact across fallback fonts", () => {
  const measure = requirePresent(new OffscreenCanvas(1, 1).getContext("2d"));
  const run = (text: string, docStart: number, id: number, y = 10): GlyphRunPrimitive => ({
    kind: "glyphRun",
    text,
    docStart,
    docEnd: docStart + text.length,
    fontId: id,
    color: "black",
    size: 12,
    glyphs: [{ id, x: docStart * 12, y, cluster: 0, advance: 12 }],
  });
  const page = withWholeMissingGlyphs(
    {
      pageIndex: 0,
      width: 200,
      height: 100,
      primitives: [
        run("🏃", 0, 0),
        run("\u200d", 2, 1),
        run("♀", 3, 2),
        run("\ufe0f", 4, 1),
        run("!", 5, 1),
        run("क्", 6, 0, 30),
        run("\u200d", 8, 1, 30),
        run("ष", 9, 0, 30),
        run("\ufe0f", 10, 1, 50),
      ],
    },
    measure,
  );
  expect(page.primitives.map((p) => (p.kind === "glyphRun" ? p.text : null))).toEqual([
    "🏃‍♀️",
    "!",
    "क्‍ष",
    "\ufe0f",
  ]);
});
