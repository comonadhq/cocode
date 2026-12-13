import { expect, it, vi } from "vite-plus/test";
import { deckText } from "./slide-text";

vi.mock("@betteroffice/pptx", () => ({
  inspectPresentation: () => ({
    slides: [{ shapes: [] }],
    charts: [
      { chart: { title: "תקציב", series: [{ name: "المبيعات", categories: ["北京"] }] } },
      {
        chart: {
          font: { name: "한글" },
          series: [{ categoryFormula: "かな!A1", valueFormula: "한글!B1" }],
        },
      },
    ],
  }),
}));

it("[control:sync-fix-53799] selects fallback fonts for chart labels and ignores workbook references", () => {
  const text = deckText(new Uint8Array(), { widthEmu: 1, heightEmu: 1, slides: [] });
  expect(text.scripts).toEqual(["hebrew", "arabic", "cjk-sc"]);
});
