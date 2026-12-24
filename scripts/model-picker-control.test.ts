import { expect, it } from "vite-plus/test";

const control = new URL("../.astack/model-picker.check.mjs", import.meta.url).href;

it("keeps half of the iOS model picker for models", async () => {
  await expect(import(control)).resolves.toMatchObject({ pinnedPanelIsCapped: true });
});
