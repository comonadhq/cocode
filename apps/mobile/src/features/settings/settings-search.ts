import { SharedContextPage } from "@cocode/client-runtime/relay";
import { foldSearchQuery, rankSearchItems, scoreSearchTerms } from "@cocode/shared/paletteSearch";

import type { SettingsPageTarget } from "./components/settings-page-targets";

const SHARED_CONTEXT_SEARCH_ENTRIES = SharedContextPage.searchEntries();
const SHARED_CONTEXT_SEARCH_TERMS = [
  ...new Set([
    ...SHARED_CONTEXT_SEARCH_ENTRIES.flatMap((entry) => [entry.label, ...entry.keywords]),
    ...SharedContextPage.PAGE_VIEW_ORDER.flatMap((view) => [
      SharedContextPage.PAGE_VIEWS[view].title,
      SharedContextPage.PAGE_VIEWS[view].explainer,
    ]),
  ]),
];

/** What each page holds besides its row's label, so search finds a setting by its own name. */
const SETTINGS_SEARCH_TERMS = {
  account: ["sign in", "sign out", "login", "google", "email", "connect"],
  SettingsSharedContext: SHARED_CONTEXT_SEARCH_TERMS,
  SettingsEnvironments: [
    "servers",
    "connections",
    "pair",
    "add environment",
    "remote",
    "tailscale",
    "connect devices",
    "trusted devices",
    "device approval",
  ],
  SettingsNotifications: ["push", "alerts", "live activity", "agent activity"],
  SettingsAppearance: [
    "show usage consumed",
    "usage limits",
    "usage bars",
    "bar direction",
    "used",
    "remaining",
    "quota",
    "percent",
    "theme",
    "dark mode",
    "light mode",
    "colors",
    "font size",
    "text size",
    "code",
    "diffs",
    "terminal",
    "word break",
    "math",
    "tool calls in chat",
    "hide tool calls",
    "commands edits searches",
    "work log",
    "zen",
    "final answers only",
  ],
  SettingsThreadRows: [
    "thread list",
    "layout",
    "branch",
    "project name",
    "environment",
    "row height",
  ],
  SettingsNavigation: ["tabs", "tab order", "reorder", "hide tabs"],
  SettingsKeyboard: ["return key", "send message", "new line", "hardware keyboard"],
  SettingsVoice: [
    "microphone",
    "dictation",
    "transcription",
    "transcribe on",
    "transcription model",
    "this device",
    "environment",
    "on-device",
    "audio input",
    "preferred microphone",
    "microphone order",
    "bluetooth",
  ],
  SettingsScheduledTasks: ["automations", "schedule", "cron", "recurring", "webhook"],
  SettingsProjectOverview: [
    "project",
    "overview",
    "checkouts",
    "delete project",
    "pin",
    "pinned projects",
  ],
  SettingsOrganization: [
    "language",
    "locale",
    "translation",
    "english",
    "project grouping",
    "group projects",
    "organization",
    "sidebar",
    "working section",
    "new threads",
    "last project",
  ],
  SettingsThreads: [
    "new threads",
    "default workspace",
    "default permissions",
    "access",
    "response streaming",
    "preview browser",
    "browser access",
    "auto-settle",
    "settle",
    "snooze",
    "usage limits",
    "auto-resume",
    "thread behavior",
  ],
  SettingsFollowUp: ["follow-ups", "queue", "steer", "while the agent is running"],
  SettingsArchive: ["archive", "archived", "restore", "unarchive"],
  SettingsProviderAccounts: [
    "provider accounts",
    "codex",
    "claude",
    "cursor",
    "opencode",
    "sign in",
    "login",
    "auth",
  ],
  SettingsEnvironmentSourceControl: [
    "git",
    "pull requests",
    "co-authors",
    "agent credits",
    "default branch",
    "automatically pull",
    "clone into host folders",
    "ghq",
  ],
  SettingsWorktrees: [
    "worktree",
    "branch naming",
    "branch prefix",
    "submodules",
    "start from remote",
  ],
  SettingsLabs: [
    "experiments",
    "experimental",
    "beta",
    "boring sidebar",
    "group by project",
    "project folders",
    "linked environments",
    "link machine",
    "fast worktree checkout",
    "clone cache",
    "background compaction",
  ],
  SettingsEnvironmentMaintenance: ["updates", "provider updates", "restart", "manage environments"],
  SettingsAbout: [
    "version",
    "diagnostics",
    "client storage",
    "cache",
    "legal",
    "privacy",
    "terms",
    "open source licenses",
  ],
} satisfies Partial<Record<SettingsPageTarget | "account", readonly string[]>>;
const termsById: ReadonlyMap<string, readonly string[]> = new Map(
  Object.entries(SETTINGS_SEARCH_TERMS),
);

export interface SettingsSearchRow {
  readonly id: string;
  readonly label: string;
}

export interface SettingsSearchSection<Row extends SettingsSearchRow> {
  readonly title?: string;
  readonly rows: readonly Row[];
}

/**
 * Keeps the rows whose label, section, or page contents match `query`, in list order, and drops
 * sections left empty. Matching is the command palette's, so both searches agree.
 */
export function filterSettingsSections<
  Row extends SettingsSearchRow,
  Section extends SettingsSearchSection<Row>,
>(sections: readonly Section[], query: string): Section[] {
  const normalizedQuery = foldSearchQuery(query);
  const rows = sections.flatMap((section) =>
    section.rows.map((row) => ({ row, section: section.title })),
  );
  const matched = normalizedQuery
    ? new Set(
        rankSearchItems(rows, ({ row, section }, options) =>
          scoreSearchTerms(
            normalizedQuery,
            [row.label, ...(section ? [section] : []), ...(termsById.get(row.id) ?? [])],
            options,
          ),
        ).map(({ item }) => item.row),
      )
    : null;
  return sections.flatMap((section) => {
    const kept = matched ? section.rows.filter((row) => matched.has(row)) : section.rows;
    return kept.length ? [{ ...section, rows: kept }] : [];
  });
}

export function matchSharedContextSearchEntries(
  query: string,
): ReadonlyArray<SharedContextPage.SearchEntry> {
  const normalizedQuery = foldSearchQuery(query);
  if (!normalizedQuery) return [];
  return rankSearchItems(SHARED_CONTEXT_SEARCH_ENTRIES, (entry, options) => {
    const [sectionTitle, viewTitle] = entry.label.split(" · ", 2);
    return scoreSearchTerms(
      normalizedQuery,
      [sectionTitle ?? entry.label, ...entry.keywords, ...(viewTitle ? [viewTitle] : [])],
      options,
    );
  }).map(({ item }) => item);
}
