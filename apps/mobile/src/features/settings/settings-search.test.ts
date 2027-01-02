import { SharedContextPage } from "@cocode/client-runtime/relay";
import { describe, expect, it } from "vite-plus/test";

import { filterSettingsSections, matchSharedContextSearchEntries } from "./settings-search";

const SECTIONS = [
  { rows: [{ id: "usage", label: "Usage" }] },
  {
    title: "Connections",
    rows: [
      { id: "SettingsProfile", label: "Profile" },
      { id: "SettingsEnvironments", label: "Environments" },
      { id: "SettingsSharedContext", label: "Shared context" },
    ],
  },
  {
    title: "Interface",
    rows: [
      { id: "SettingsAppearance", label: "Appearance" },
      { id: "SettingsFollowUp", label: "Chat" },
      { id: "SettingsKeyboard", label: "Keyboard" },
      { id: "SettingsVoice", label: "Voice" },
    ],
  },
  { title: "Preferences", rows: [{ id: "SettingsOrganization", label: "General" }] },
  {
    title: "Code",
    rows: [
      { id: "SettingsProjectOverview", label: "Projects" },
      { id: "SettingsWorktrees", label: "Worktrees" },
    ],
  },
  {
    title: "Server settings",
    rows: [
      { id: "SettingsProviderAccounts", label: "Provider accounts" },
      { id: "SettingsEnvironmentSourceControl", label: "Source control & issues" },
    ],
  },
];

function visible(query: string) {
  return filterSettingsSections(SECTIONS, query).map((section) => [
    section.title ?? null,
    section.rows.map((row) => row.label),
  ]);
}

describe("filterSettingsSections", () => {
  it.each([
    {
      query: "",
      expected: SECTIONS.map((section) => [
        section.title ?? null,
        section.rows.map((row) => row.label),
      ]),
    },
    { query: "   ", expected: visible("") },
    { query: "appear", expected: [["Interface", ["Appearance"]]] },
    { query: "KEYBOARD", expected: [["Interface", ["Keyboard"]]] },
    { query: "dark mode", expected: [["Interface", ["Appearance"]]] },
    { query: "vibration", expected: [["Interface", ["Chat"]]] },
    { query: "haptics", expected: [["Interface", ["Chat"]]] },
    { query: "opening threads", expected: [["Interface", ["Chat"]]] },
    { query: "read aloud", expected: [["Interface", ["Voice"]]] },
    { query: "microphone", expected: [["Interface", ["Voice"]]] },
    { query: "agent credits", expected: [["Server settings", ["Source control & issues"]]] },
    { query: "unarchive project", expected: [["Code", ["Projects"]]] },
    { query: "automatic updates", expected: [["Server settings", ["Provider accounts"]]] },
    { query: "status checks", expected: [["Server settings", ["Provider accounts"]]] },
    { query: "compact idle threads", expected: [["Server settings", ["Provider accounts"]]] },
    {
      query: "server settings",
      expected: [["Server settings", ["Provider accounts", "Source control & issues"]]],
    },
    {
      query: "accounts",
      expected: [["Server settings", ["Provider accounts", "Source control & issues"]]],
    },
    {
      query: "usage",
      expected: [
        [null, ["Usage"]],
        ["Interface", ["Appearance"]],
        ["Server settings", ["Provider accounts"]],
      ],
    },
    { query: "usage consumed", expected: [["Interface", ["Appearance"]]] },
    { query: "pin", expected: [["Code", ["Projects"]]] },
    { query: "pin project", expected: [["Code", ["Projects"]]] },
    { query: "pinned projects", expected: [["Code", ["Projects"]]] },
    { query: "sign out", expected: [["Connections", ["Profile"]]] },
    { query: "deregister", expected: [["Connections", ["Profile"]]] },
    {
      query: "account",
      expected: [
        ["Connections", ["Profile"]],
        ["Server settings", ["Provider accounts", "Source control & issues"]],
      ],
    },
    { query: "topic", expected: [["Connections", ["Shared context"]]] },
    { query: "day dream", expected: [["Connections", ["Shared context"]]] },
    { query: "brief delivery", expected: [["Connections", ["Shared context"]]] },
    { query: "your memory", expected: [["Connections", ["Shared context"]]] },
    { query: "suggestion", expected: [["Connections", ["Shared context"]]] },
    {
      query: "delete archive",
      expected: [
        ["Connections", ["Shared context"]],
        ["Code", ["Projects"]],
      ],
    },
    { query: "boring sidebar", expected: [["Preferences", ["General"]]] },
    { query: "fast worktree checkout", expected: [["Code", ["Worktrees"]]] },
    { query: "zzzz", expected: [] },
  ])("$query", ({ query, expected }) => {
    expect(visible(query)).toEqual(expected);
  });

  it("maps Shared context queries to section focus targets across all 3 views", () => {
    expect(matchSharedContextSearchEntries("")).toEqual([]);
    expect(matchSharedContextSearchEntries("day dream")[0]?.focus).toEqual({
      view: "sources",
      section: "dayDream",
    });
    expect(matchSharedContextSearchEntries("brief delivery")[0]?.focus).toEqual({
      view: "devices",
      section: "destinations",
    });
    expect(matchSharedContextSearchEntries("your memory")[0]?.focus).toEqual({
      view: "overview",
      section: "records",
    });
    expect(matchSharedContextSearchEntries("delete archive")[0]?.focus).toEqual({
      view: "devices",
      section: "history",
    });
    expect(matchSharedContextSearchEntries("topic").map((entry) => entry.focus)).toEqual(
      expect.arrayContaining([
        { view: "overview", section: "records" },
        { view: "sources", section: "projects" },
      ]),
    );
    // Every section in SharedContextPage.searchEntries is discoverable through SettingsSharedContext.
    for (const entry of SharedContextPage.searchEntries()) {
      expect(visible(entry.keywords[0]!)).toEqual(
        expect.arrayContaining([["Connections", expect.arrayContaining(["Shared context"])]]),
      );
    }
  });
});
