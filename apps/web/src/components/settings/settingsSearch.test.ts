import { requirePresent } from "@cocode/shared/testing/requirePresent";
import { foldSearchQuery, scoreSearchTerms } from "@cocode/shared/paletteSearch";
import { describe, expect, it } from "vite-plus/test";
import { makeProviderSettingsSchema } from "@cocode/contracts/settings";
import { SourceControlProviderKind } from "@cocode/contracts/sourceControl";
import { SharedContextPage } from "@cocode/client-runtime/relay";
import { UNKNOWN_SOURCE_CONTROL_CLIENT } from "@cocode/client-runtime/source-control-clients";
import * as Schema from "effect/Schema";
import { mSource, type Msg } from "gt-react";

import {
  filterAvailableSettingsSearchItems,
  getSettingsSearchTargetScope,
  isSettingsSearchScopeAvailable,
  movedSettingsPath,
  searchSettings,
  SETTINGS_NAV_LABELS,
  SETTINGS_SECTION_LABELS,
  settingsNavGroups,
  sourceControlHostSearchItems,
  sourceControlHostSettingsSearchId,
  type SettingsSearchItem,
} from "./settingsSearch";
import { SETTINGS_DEVICE_ONLY_PATHS } from "./SettingsScopeSentence";
import { SECTION_IDS } from "./sharedContext/SharedContextSections";

const ITEMS: ReadonlyArray<SettingsSearchItem> = [
  {
    id: "word-wrap",
    title: "Word wrap",
    to: "/settings/general",
    searchTerms: ["long lines in code previews"],
  },
  {
    id: "network-access",
    title: "Network access",
    to: "/settings/access",
    searchTerms: ["remote pairing backend"],
  },
  {
    id: "providers",
    title: "Providers",
    to: "/settings/providers",
    searchTerms: ["claude codex agents"],
  },
  {
    id: "provider-updates",
    title: "Update checks",
    to: "/settings/general",
  },
  {
    id: "automatic-updates",
    title: "Automatic updates",
    to: "/settings/general",
  },
];

describe("searchSettings", () => {
  it("[control:sync-fix-53332] finds settings under their section headings", () => {
    const ids = (query: string) => searchSettings(query).map((item) => item.id);
    expect(ids("creation")).toEqual(
      expect.arrayContaining([
        "storage-worktrees-location",
        "worktree-submodules",
        "start-from-origin",
      ]),
    );
    expect(ids("confirmations")).toEqual(
      expect.arrayContaining([
        "unpin-confirmation",
        "archive-confirmation",
        "delete-confirmation",
        "terminal-close-confirmation",
      ]),
    );
    expect(ids("new projects")).toEqual(
      expect.arrayContaining(["add-project-starts-in", "ghq-clone-layout"]),
    );
    expect(ids("commits & pull requests")).toEqual(
      expect.arrayContaining([
        "source-control-writing-style",
        "follow-change-request-templates",
        "source-control-writer-model",
        "review-guides",
      ]),
    );
    expect(ids("resource timeline")).toContain("diagnostics");
    expect(ids("browsing")).toContain("browser-profiles");
    expect(ids("branches")).toContain("worktree-branch-naming");
    expect(ids("follow-ups")).toContain("follow-up-behavior");
    expect(ids("opening threads")).toEqual(["open-threads-at-last-user-message"]);
  });

  it("[control:sync-fix-53398] finds worktree cleanup settings by their exact displayed titles in the palette", () => {
    for (const title of [
      "Automatic worktree cleanup",
      "Delete merged worktrees",
      "Delete inactive worktrees",
      "Delete settled worktrees",
      "Delete unchanged worktrees",
    ]) {
      const [setting] = searchSettings(title);
      expect(setting?.id).toBe("storage-worktrees");
      expect(
        scoreSearchTerms(foldSearchQuery(`"${title}"`), [
          setting ? mSource(setting.title) : "",
          ...(setting?.searchTerms ?? []).map((term) => mSource(term)),
        ])?.strong,
      ).toBe(true);
    }
  });

  it("matches titles, sections, and remembered setting details", () => {
    expect(searchSettings("word", ITEMS).map((item) => item.id)).toEqual(["word-wrap"]);
    expect(searchSettings("network", ITEMS).map((item) => item.id)).toEqual(["network-access"]);
    expect(searchSettings("sharing", ITEMS).map((item) => item.id)).toEqual(["network-access"]);
    expect(searchSettings("claude", ITEMS).map((item) => item.id)).toEqual(["providers"]);
    expect(searchSettings("long lines", ITEMS).map((item) => item.id)).toEqual(["word-wrap"]);
    expect(searchSettings("usage consumed")[0]).toMatchObject({
      id: "usage-limits-show-used",
      to: "/settings/general",
    });
    const spanish = (message: string | Msg) =>
      message === "Word wrap" ? "Ajuste de línea" : mSource(message);
    expect(searchSettings("ajuste", ITEMS, spanish).map((item) => item.id)).toEqual(["word-wrap"]);
    const sourceControlItems: ReadonlyArray<SettingsSearchItem> = [
      { id: "commit-style", title: "Commit style", to: "/settings/source-control" },
    ];
    for (const [section, nav] of [
      ["Versionshantering och ärenden", "Versioner och ärenden"],
      ["Page title", "Navigation: localized suffix"],
    ] as const) {
      const translate = (message: string | Msg) =>
        message === SETTINGS_NAV_LABELS["/settings/source-control"]
          ? nav
          : message === SETTINGS_SECTION_LABELS["/settings/source-control"]
            ? section
            : mSource(message);
      for (const query of [section, nav]) {
        expect(
          searchSettings(query, sourceControlItems, translate).map((item) => item.id),
          query,
        ).toEqual(["commit-style"]);
      }
    }
    for (const query of ["fallback", "fallback agent", "fallback model"]) {
      expect(searchSettings(query)[0]).toMatchObject({
        id: "fallback-model",
        to: "/settings/threads",
        scope: "environment-defaults",
      });
    }
  });

  it("finds settings by the section heading they sit under", () => {
    const ids = (query: string) => searchSettings(query).map((item) => item.id);
    expect(ids("creation")).toEqual(
      expect.arrayContaining([
        "storage-worktrees-location",
        "worktree-submodules",
        "start-from-origin",
      ]),
    );
    expect(ids("confirmations")).toEqual(
      expect.arrayContaining(["unpin-confirmation", "terminal-close-confirmation"]),
    );
    expect(ids("display")).toEqual(
      expect.arrayContaining(["usage-limits-show-used", "language", "time-format"]),
    );
    expect(ids("updates")).toEqual(
      expect.arrayContaining(["provider-update-checks", "continue-threads-after-server-update"]),
    );
    const german = (message: string | Msg) =>
      mSource(message) === "Background activity" ? "Hintergrundaktivität" : mSource(message);
    for (const query of ["Background activity", "Hintergrundaktivität"]) {
      expect(searchSettings(query, undefined, german).map((item) => item.id)).toEqual([
        "background-activity",
        "keep-awake-while-agents-work",
        "git-fetch-interval",
      ]);
    }
    expect(ids("microphone shortcut")).toContain("dictation-shortcut-mode");
    expect(ids("recognition")).toEqual(
      expect.arrayContaining([
        "speech-translate-to-english",
        "speech-silence-filtering",
        "remove-filler-words",
        "speech-streaming",
        "speech-hardware",
      ]),
    );
    expect(ids("opening threads")).toEqual(["open-threads-at-last-user-message"]);
    expect(ids("checkouts")).toContain("project-overview");
    expect(ids("browsing")).toEqual(
      expect.arrayContaining([
        "browser-profiles",
        "browser-default-profile",
        "browser-link-target",
        "browser-auto-show-floating-preview",
        "browser-search-engine",
        "browser-default-viewport",
        "browser-default-zoom",
        "browser-default-appearance",
      ]),
    );
  });

  it("shows the Secrets page in nav and search only when an environment enables secret providers", () => {
    const availability = {
      hasCloudPublicConfig: false,
      hasEnvironment: true,
      hasProviderSettingsEnvironment: true,
      canManageLocalBackend: false,
      isWslSettingsRowVisible: false,
      hasThreadAutoSettlement: false,
    };
    for (const enabled of [false, true]) {
      const navPaths = new Set(settingsNavGroups(enabled).flatMap((group) => group.paths));
      const searchPaths = searchSettings(
        "1password",
        filterAvailableSettingsSearchItems({
          ...availability,
          hasSecretProvidersEnvironment: enabled,
        }),
      ).map((item) => item.to);
      expect(navPaths.has("/settings/secrets")).toBe(enabled);
      expect(searchPaths.includes("/settings/secrets")).toBe(enabled);
    }
  });

  it("lists Profile first under Connections, as a page that needs no environment", () => {
    for (const hasSecretProviders of [false, true]) {
      const connections = settingsNavGroups(hasSecretProviders).find((group) =>
        group.paths.includes("/settings/connections"),
      );
      expect(connections?.paths.slice(0, 2)).toEqual([
        "/settings/profile",
        "/settings/connections",
      ]);
    }
    expect(SETTINGS_DEVICE_ONLY_PATHS.has("/settings/profile")).toBe(true);
  });

  it("finds the Profile sections by the words people type, and only the page without CoCode Connect", () => {
    for (const [query, id] of [
      ["profile", "profile"],
      ["my account", "profile"],
      ["sign in", "profile"],
      ["signin", "profile"],
      ["manage tunnels", "registered-environments"],
      ["unregister", "registered-environments"],
      ["mobile clients", "registered-phones"],
      ["log out", "sign-out"],
      ["signout", "sign-out"],
    ] as const) {
      expect(searchSettings(query)[0], query).toMatchObject({ id, to: "/settings/profile" });
      expect(getSettingsSearchTargetScope(id)?.scope, query).toBeNull();
    }
    const withoutConnect = filterAvailableSettingsSearchItems({
      hasCloudPublicConfig: false,
      hasEnvironment: false,
      hasProviderSettingsEnvironment: false,
      canManageLocalBackend: false,
      isWslSettingsRowVisible: false,
      hasThreadAutoSettlement: false,
    });
    expect(
      withoutConnect.filter((item) => item.to === "/settings/profile").map((item) => item.id),
    ).toEqual(["profile"]);
  });

  it("matches query words across fields and ranks the strongest result first", () => {
    expect(searchSettings("pairing remote", ITEMS).map((item) => item.id)).toEqual([
      "network-access",
    ]);
    expect(
      searchSettings("remote pairing")
        .slice(0, 2)
        .map((item) => item.id),
    ).toEqual(["network-access", "connections-environment"]);
  });

  it("hides settings whose controls are unavailable", () => {
    const available = filterAvailableSettingsSearchItems({
      hasCloudPublicConfig: false,
      hasEnvironment: false,
      hasProviderSettingsEnvironment: false,
      canManageLocalBackend: false,
      isWslSettingsRowVisible: false,
      hasThreadAutoSettlement: false,
    });

    const gatedIds = new Set<string>([
      "follow-change-request-templates",
      "git-fetch-interval",
      "network-access",
      "publish-agent-activity",
      "provider-health-check-interval",
      "source-control-writer-model",
      "review-guide-model",
      "review-guide-instructions",
      "source-control-writing-style",
      "cocode-connect",
      "hold-webhooks-while-offline",
      "tailscale-https",
      "wsl-backend",
      "auto-settle-inactive-threads",
      "auto-settle-merged-threads",
      "days-before-auto-settle",
      "linked-environments",
      "fold-background-updates",
    ]);
    expect(available.map((item) => item.id).filter((id) => gatedIds.has(id))).toEqual([]);
  });

  it("finds keybinding commands by label, command id, and default key", () => {
    expect(searchSettings("toggle sidebar")[0]?.id).toBe("keybinding-sidebar.toggle");
    expect(searchSettings("sidebar.toggle")[0]?.id).toBe("keybinding-sidebar.toggle");
    expect(searchSettings("mod+b")[0]?.id).toBe("keybinding-sidebar.toggle");
    expect(searchSettings("copy link")[0]).toMatchObject({
      id: "keybinding-thread.copyReference",
      to: "/settings/keybindings",
    });
  });
});

describe("settings search targets", () => {
  it("[control:sync-fix-52702] targets the environment identification row only on channels that show it", () => {
    const results = (hasEnvironmentIdentification: boolean) => {
      const availability = {
        hasCloudPublicConfig: false,
        hasEnvironment: true,
        hasProviderSettingsEnvironment: true,
        canManageLocalBackend: false,
        isWslSettingsRowVisible: false,
        hasThreadAutoSettlement: false,
        hasEnvironmentIdentification,
      };
      return searchSettings(
        "Environment identification",
        filterAvailableSettingsSearchItems(availability),
      ).map((item) => [item.to, item.targetId ?? item.id]);
    };
    expect(results(true)).toEqual([["/settings/appearance", "environment-identification"]]);
    expect(results(false)).toEqual([]);
  });

  it("[control:sync-fix-50152] opens Labs defaults for all environments and keeps fast checkout specific to a machine", () => {
    const availability = {
      hasCloudPublicConfig: true,
      hasEnvironment: true,
      hasProviderSettingsEnvironment: true,
      canManageLocalBackend: true,
      isWslSettingsRowVisible: true,
      hasThreadAutoSettlement: true,
      hasBackgroundCompactionEnvironment: true,
      hasFastWorktreeCheckoutEnvironment: true,
    };
    const labs = filterAvailableSettingsSearchItems(availability).filter(
      (item) => item.to === "/settings/labs",
    );
    const targets = labs.map((item) => ({
      id: item.id,
      scope: requirePresent(getSettingsSearchTargetScope(item.targetId ?? item.id)).scope,
    }));
    expect(
      targets
        .filter(({ scope }) => !isSettingsSearchScopeAvailable(scope, "all"))
        .map(({ id }) => id),
    ).toEqual([]);
    expect(
      isSettingsSearchScopeAvailable(
        requirePresent(getSettingsSearchTargetScope("worktree-fast-checkout")).scope,
        "all",
      ),
    ).toBe(false);
    expect(
      targets
        .filter(({ scope }) => isSettingsSearchScopeAvailable(scope, "project"))
        .map(({ id }) => id),
    ).toEqual(["broadcast-mode", "thread-popout-windows", "keep-running-in-tray"]);
    expect(targets.every(({ scope }) => isSettingsSearchScopeAvailable(scope, "environment"))).toBe(
      true,
    );
    const oldHost = filterAvailableSettingsSearchItems({
      ...availability,
      hasBackgroundCompactionEnvironment: false,
      hasFastWorktreeCheckoutEnvironment: false,
    });
    expect(
      oldHost.filter(
        ({ id }) => id === "worktree-fast-checkout" || id === "background-compaction-beta",
      ),
    ).toEqual([]);
  });

  it("keeps environment-wide settings out of project scopes", () => {
    const updates = getSettingsSearchTargetScope("provider-update-checks")!;
    expect(updates.scope).toBe("environment-defaults");
    expect(isSettingsSearchScopeAvailable(updates.scope, "environment")).toBe(true);
    expect(isSettingsSearchScopeAvailable(updates.scope, "all")).toBe(true);
    expect(isSettingsSearchScopeAvailable(updates.scope, "project")).toBe(false);
    const fallback = getSettingsSearchTargetScope("fallback-model")!;
    expect(fallback.scope).toBe("environment-defaults");
    expect(isSettingsSearchScopeAvailable(fallback.scope, "environment")).toBe(true);
    expect(isSettingsSearchScopeAvailable(fallback.scope, "all")).toBe(true);
    expect(isSettingsSearchScopeAvailable(fallback.scope, "project")).toBe(false);
    for (const id of ["response-streaming", "speech-project-dictionary", "project-actions"]) {
      expect(getSettingsSearchTargetScope(id)?.scope).toBe("project-defaults");
    }
    for (const scope of ["all", "environment", "project"] as const) {
      expect(isSettingsSearchScopeAvailable("project-defaults", scope)).toBe(true);
    }
    for (const id of ["tool-call-visibility"]) {
      expect(getSettingsSearchTargetScope(id)!.scope).toBeNull();
    }
  });

  it("[control:sc-entry-search-any-scope] SCP-ENTRY-2 and SCP-ENTRY-3 open the shared context page from search under any scope", () => {
    const result = searchSettings("day dream")[0];
    expect({ to: result?.to, hash: result?.targetId }).toEqual({
      to: "/settings/shared-context",
      hash: SECTION_IDS.dayDream,
    });
    expect(getSettingsSearchTargetScope(SECTION_IDS.summary)).toEqual({
      title: "Shared context",
      scope: null,
    });
    expect(getSettingsSearchTargetScope(SECTION_IDS.dayDream)).toEqual({
      title: "Day dream · Sources and Day dream",
      scope: null,
    });
    expect(movedSettingsPath("/settings/shared-context", SECTION_IDS.summary)).toBeNull();

    const cloudItems = filterAvailableSettingsSearchItems({
      hasCloudPublicConfig: true,
      hasEnvironment: false,
      hasProviderSettingsEnvironment: false,
      canManageLocalBackend: false,
      isWslSettingsRowVisible: false,
      hasThreadAutoSettlement: false,
    });
    expect(cloudItems.find((item) => item.id === "shared-context")).toMatchObject({
      to: "/settings/shared-context",
      targetId: SECTION_IDS.summary,
    });
    const entries = SharedContextPage.searchEntries();
    expect(entries).toHaveLength(9);
    for (const entry of entries) {
      expect(
        cloudItems.find((item) => item.id === `shared-context:${entry.focus.section}`),
      ).toMatchObject({
        title: entry.label,
        to: "/settings/shared-context",
        targetId: SECTION_IDS[entry.focus.section],
        cloudOnly: true,
      });
    }
    const localOnlyItems = filterAvailableSettingsSearchItems({
      hasCloudPublicConfig: false,
      hasEnvironment: false,
      hasProviderSettingsEnvironment: false,
      canManageLocalBackend: false,
      isWslSettingsRowVisible: false,
      hasThreadAutoSettlement: false,
    });
    expect(localOnlyItems.find((item) => item.id === "shared-context")).toMatchObject({
      to: "/settings/shared-context",
      targetId: SECTION_IDS.summary,
    });
    expect(localOnlyItems.some((item) => item.id.startsWith("shared-context:"))).toBe(false);
  });
});

describe("source control host search items", () => {
  const definition = {
    ...UNKNOWN_SOURCE_CONTROL_CLIENT,
    kind: SourceControlProviderKind.make("example"),
    label: "Example",
    searchKeywords: ["sample"],
    settings: makeProviderSettingsSchema({ apiToken: Schema.String }),
  };

  it("lists a host by its label, its keywords, and its settings fields", () => {
    const items = sourceControlHostSearchItems([UNKNOWN_SOURCE_CONTROL_CLIENT, definition]);
    expect(items.map((item) => mSource(item.title))).toEqual(["Example credentials"]);
    expect(searchSettings("sample apitoken", items).map((item) => item.id)).toEqual([
      sourceControlHostSettingsSearchId("example"),
    ]);
  });

  it("lists a host with credentials by its accounts, token and CLI", () => {
    const items = sourceControlHostSearchItems([
      {
        ...definition,
        credentials: {
          cliName: "ex",
          cliLabel: "Example CLI",
          loginCommand: "ex login",
          tokenEnvVar: "EX_TOKEN",
          tokenAccess: "access",
          newTokenUrl: (host) => `https://${host}/tokens`,
        },
      },
    ]);
    expect(items.map((item) => mSource(item.title))).toEqual(["Example accounts and token"]);
    expect(searchSettings("ex switch accounts", items)).toHaveLength(1);
  });
});

describe("movedSettingsPath", () => {
  it("[control:sc-entry-old-links] sends old links to the page their row moved to", () => {
    expect(movedSettingsPath("/settings/general", "text-generation-model")).toBe(
      "/settings/threads",
    );
    expect(movedSettingsPath("/settings/connections", "authorized-clients")).toBe(
      "/settings/access",
    );
    expect(movedSettingsPath("/settings/source-control", "worktree-branch-naming")).toBe(
      "/settings/worktrees",
    );
    expect(movedSettingsPath("/settings/appearance", "diff-color-scheme")).toBe("/settings/diffs");
    expect(movedSettingsPath("/settings/connections", "network-access")).toBe("/settings/access");
    expect(movedSettingsPath("/settings/storage", "storage-worktrees")).toBe("/settings/worktrees");
    expect(movedSettingsPath("/settings/storage", "")).toBe("/settings/maintenance");
    expect(movedSettingsPath("/settings/integrations", "devices")).toBe("/settings/devices");
    expect(movedSettingsPath("/settings/beta", "")).toBe("/settings/labs");
    expect(movedSettingsPath("/settings/connections", "shared-context")).toBe(
      "/settings/shared-context",
    );
  });

  it("leaves current pages alone", () => {
    expect(movedSettingsPath("/settings/general", "time-format")).toBeNull();
    expect(movedSettingsPath("/settings/projects", "project-defaults")).toBeNull();
    expect(movedSettingsPath("/settings/connections", "remote-environments")).toBeNull();
    expect(movedSettingsPath("/settings/connections", "")).toBeNull();
    expect(movedSettingsPath("/settings/appearance", "theme")).toBeNull();
  });

  it("follows settings that left Labs and lists its hidden one only while shown", () => {
    expect(movedSettingsPath("/settings/labs", "boring-sidebar")).toBe("/settings/general");
    expect(movedSettingsPath("/settings/labs", "worktree-fast-checkout")).toBe(
      "/settings/worktrees",
    );
    expect(movedSettingsPath("/settings/labs", "")).toBeNull();
    expect(movedSettingsPath("/settings/labs", "guest-links")).toBeNull();

    const found = (hiddenSettingsVisible: boolean) =>
      searchSettings(
        "fold background updates",
        filterAvailableSettingsSearchItems({
          hasCloudPublicConfig: false,
          hasEnvironment: false,
          hasProviderSettingsEnvironment: false,
          canManageLocalBackend: false,
          isWslSettingsRowVisible: false,
          hasThreadAutoSettlement: false,
          hiddenSettingsVisible,
        }),
      ).map((item) => item.id);
    expect(found(false)).toEqual([]);
    expect(found(true)).toEqual(["fold-background-updates"]);
  });

  it("[control:sync-writing-50172] opens commit and pull request writing targets from project and checkout scopes", () => {
    for (const id of ["source-control-writing-style", "follow-change-request-templates"]) {
      const scope = getSettingsSearchTargetScope(id)?.scope;
      if (!scope) throw new Error(id);
      expect(isSettingsSearchScopeAvailable(scope, "project")).toBe(true);
      expect(isSettingsSearchScopeAvailable(scope, "checkout")).toBe(true);
    }
  });
});
