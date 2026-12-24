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

it("keeps the full list when merging would move a rule past another rule for the same key", () => {
  const resolved = bindings.compileResolvedKeybindingsConfig([
    { key: "mod+j", command: "script.before-default.run" },
    ...bindings.DEFAULT_KEYBINDINGS,
  ]);
  expect(bindings.extractKeybindingOverrides(resolved)).toBe(resolved);
});

it.each([
  [
    { key: "mod+ü", command: "script.build.run" },
    { key: "mod+[", command: "navigation.back", when: "!terminalFocus" },
    { key: "ü", code: "BracketLeft", shiftKey: false },
  ],
  [
    { key: "mod+shift+!", command: "sidebar.toggle" },
    { key: "mod+shift+1", command: "usage.period.day", when: "usagePageOpen" },
    { key: "!", code: "Digit1", shiftKey: true },
  ],
] as const)("keeps rule order when one key press matches %j and %j", (custom, restated, press) => {
  const resolved = bindings.mergeWithDefaultKeybindings(
    bindings.compileResolvedKeybindingsConfig([custom, restated]),
  );
  expect(bindings.extractKeybindingOverrides(resolved)).toBe(resolved);
  const event = { ...press, metaKey: true, ctrlKey: false, altKey: false };
  expect(
    resolved
      .filter((rule) => bindings.matchesKeybindingShortcut(event, rule.shortcut, "MacIntel"))
      .map((rule) => rule.command),
  ).toEqual([custom.command, restated.command]);
});

it("keeps the full list when restated steer rules follow the composer send rules", () => {
  const steer = bindings.DEFAULT_KEYBINDINGS.filter(
    (rule) => rule.command === "thread.steerQueuedMessage",
  );
  const reordered = bindings.mergeWithDefaultKeybindings(
    bindings.compileResolvedKeybindingsConfig(steer),
  );
  expect(bindings.extractKeybindingOverrides(reordered)).toBe(reordered);
});
