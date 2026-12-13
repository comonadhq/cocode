import { it, expect } from "vite-plus/test";
import * as bindings from "./keybindings.ts";

it("[control:sync-fix-48486-order] preserves command order and missing shortcuts", () => {
  const defaults = bindings.DEFAULT_RESOLVED_KEYBINDINGS;
  expect(bindings.extractKeybindingOverrides(defaults)).toEqual([]);
  const saved = bindings.compileResolvedKeybindingsConfig([
    { key: "mod+n", command: "chat.newLocal" },
  ]);
  const edited = bindings.mergeWithDefaultKeybindings(saved);
  expect(bindings.extractKeybindingOverrides(edited)).toEqual(saved);
  const deleted = defaults.slice(1);
  expect(bindings.extractKeybindingOverrides(deleted)).toBe(deleted);
  const reversed = defaults.toReversed();
  expect(bindings.extractKeybindingOverrides(reversed)).toBe(reversed);
});
