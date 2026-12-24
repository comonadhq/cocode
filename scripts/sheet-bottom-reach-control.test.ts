import { expect, it } from "vite-plus/test";

const control = new URL("../.astack/sheet-bottom-reach.check.mjs", import.meta.url).href;

it("[control:sheet-reach-in-ci] keeps the last control of each iOS sheet and form above the keyboard", async () => {
  await expect(import(control)).resolves.toMatchObject({ sheetRootPinned: true });
});
