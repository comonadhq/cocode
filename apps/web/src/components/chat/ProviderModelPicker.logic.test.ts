import { ProviderDriverKind } from "@cocode/contracts";
import { expect, it } from "vite-plus/test";
import { canAddProviderFromPicker } from "./ProviderModelPicker.logic";

it("[control:sync-welcome-51065] requires the destination grant and at least one permitted provider to add an account", () => {
  const codex = [ProviderDriverKind.make("codex")];
  expect(canAddProviderFromPicker(false, undefined)).toBe(false);
  expect(canAddProviderFromPicker(false, codex)).toBe(false);
  expect(canAddProviderFromPicker(true, [])).toBe(false);
  expect(canAddProviderFromPicker(true, codex)).toBe(true);
  expect(canAddProviderFromPicker(true, undefined)).toBe(true);
});
