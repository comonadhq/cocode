import { expect, it } from "vite-plus/test";

import { formSheetDetents } from "./sheet-surface";

it("[control:ios-model-sheet] gives the Duo model picker one stop near full height", () => {
  expect(formSheetDetents("ios", 620 / (669 - 34))).toEqual([1]);
  expect(formSheetDetents("ios", 620 / (678 - 34))).toEqual([1]);
  expect(formSheetDetents("ios", 0.9)).toEqual([0.9, 1]);
  expect(formSheetDetents("ios", 0.8)).toEqual([0.8, 1]);
  expect(formSheetDetents("android", 0.91, 0.95)).toEqual([0.91, 0.95]);
});
