import { describe, expect, it } from "vite-plus/test";

import { filterCommandPaletteItems, type CommandPaletteItem } from "./commandPaletteItems";

const NOW = Date.UTC(2026, 9, 23);

function item(
  key: string,
  title: string,
  kind: CommandPaletteItem["kind"],
  searchTerms: string[] = [],
): CommandPaletteItem {
  return {
    key,
    title,
    kind,
    searchTerms,
    ...(kind === "thread" ? { threadSearch: { title, activityAt: NOW } } : {}),
    run: () => {},
  };
}

const items = [
  item("new", "New thread in…", "action", ["project", "create"]),
  item("settings", "Open settings", "action", ["preferences"]),
  item("project", "Mobile app", "project", ["/workspaces/mobile", "new thread"]),
  item("siva:one", "Keyboard shortcuts", "thread"),
  item("mac:one", "Mobile app layout", "thread"),
];
const keys = (results: ReadonlyArray<{ readonly key: string }>) =>
  results.map((entry) => entry.key);

describe("filterCommandPaletteItems", () => {
  it("ranks like the web palette, whole words first, with every token required", () => {
    // A thread active today outranks a project that matches as well, but not
    // one whose whole name was typed.
    expect(keys(filterCommandPaletteItems(items, "mobile", [], NOW))).toEqual([
      "mac:one",
      "project",
    ]);
    expect(keys(filterCommandPaletteItems(items, " MOBILE app ", [], NOW))).toEqual([
      "project",
      "mac:one",
    ]);
    expect(keys(filterCommandPaletteItems(items, "keyboard short", [], NOW))).toEqual(["siva:one"]);
  });
  it("[control:sync-fix-50269-mobile] promotes current phrases once and respects action search", () => {
    const choices = [
      item("action", "New build", "action"),
      item("partial", "New build notes", "thread"),
      item("phrase", "New build notes", "thread"),
      item("words", "Summary", "thread"),
    ];
    const messages = ["phrase", "words"];
    const matches = new Map([
      ["phrase", { quality: 1.25 }],
      ["words", { quality: 1 }],
    ]);
    expect(
      filterCommandPaletteItems(choices, "new build", messages, NOW, matches).map((row) => [
        row.key,
        !!row.fromMessages,
      ]),
    ).toEqual([
      ["action", false],
      ["phrase", true],
      ["partial", false],
      ["words", true],
    ]);
    expect(keys(filterCommandPaletteItems(choices, ">new build", messages, NOW, matches))).toEqual([
      "action",
    ]);
    expect(keys(filterCommandPaletteItems(choices, "new build", messages, NOW))).toEqual([
      "action",
      "partial",
      "phrase",
      "words",
    ]);
  });
  it("[control:sync-fix-51406-mobile] keeps the open thread below an exact message phrase", () => {
    const choices = [
      { ...item("open", "New build", "thread"), secondary: true },
      item("phrase", "Summary", "thread"),
    ];
    expect(
      keys(
        filterCommandPaletteItems(
          choices,
          "new build",
          ["phrase"],
          NOW,
          new Map([["phrase", { quality: 1.25 }]]),
        ),
      ),
    ).toEqual(["phrase", "open"]);
  });
});
