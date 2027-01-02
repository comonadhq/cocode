import { ProjectId } from "@cocode/contracts/baseSchemas";
import type { InstalledBrowserExtension } from "@cocode/contracts/browserExtension";
import {
  DEFAULT_BROWSER_PROFILE_ID,
  resolveBrowserProfiles,
  type BrowserProfile,
} from "@cocode/contracts/browserProfile";
import type { ManagedPolicySummary } from "@cocode/contracts/managedPolicy";
import { ProviderInstanceId } from "@cocode/contracts/providerInstance";
import { DEFAULT_SERVER_SETTINGS } from "@cocode/contracts/settings";
import { requirePresent } from "@cocode/shared/testing/requirePresent";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { Alert } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type { WorktreeTexts } from "./useWorktreeTexts";

const { Children, mocks } = vi.hoisted(() => ({
  Children: ({ children }: { children?: ReactNode }) => children,
  mocks: {
    worktree: { texts: null as WorktreeTexts | null },
    selects: new Map<string, (id: string) => void>(),
    updateSettings: vi.fn(),
    stageExtension: vi.fn(),
    installExtension: vi.fn(),
    setExtensionEnabled: vi.fn(),
    setExtensionsSuspended: vi.fn(),
    uninstallExtension: vi.fn(),
    updateExtension: vi.fn(),
    refreshExtensions: vi.fn(),
    extensions: [] as InstalledBrowserExtension[],
    alert: vi.fn<typeof Alert.alert>(),

    targets: [] as ReturnType<typeof environment>[],
    readOnly: new Set<string>(),
    projectSelected: false,
    projectIds: ["project"] as string[],
    browserProfiles: {
      profiles: [] as ReadonlyArray<BrowserProfile>,
      fallbackProfileId: "default",
      catalogComplete: true,
    },
  },
}));

vi.mock("react-native", () => ({
  View: Children,
  Alert: { alert: mocks.alert },
  Pressable: ({
    children,
    disabled,
    onPress,
    accessibilityLabel,
  }: {
    children?: ReactNode;
    disabled?: boolean;
    onPress: () => void;
    accessibilityLabel?: string;
  }) => (
    <button disabled={disabled} onClick={onPress} aria-label={accessibilityLabel}>
      {children}
    </button>
  ),
}));
vi.mock("@effect/atom-react", () => ({
  useAtomValue: (atom: unknown) => (typeof atom === "boolean" ? atom : AsyncResult.success({})),
  useAtomSet: () => () => {},
}));
vi.mock("../../state/preferences", () => ({
  mobilePreferencesAtom: {},
  saveMobilePreferences: {},
}));
vi.mock("./components/AutoSettleDaysField", () => ({ AutoSettleDaysField: () => null }));
vi.mock("./components/IssueTrackerList", () => ({ IssueTrackerList: () => null }));
vi.mock("./components/SourceControlAccounts", () => ({ ProjectAccountSection: () => null }));
vi.mock("./components/VersionControlSection", () => ({ VersionControlSection: () => null }));
vi.mock("./components/SourceControlProviderList", () => ({
  SourceControlProviderList: () => null,
}));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("@react-navigation/native", () => ({ useNavigation: () => ({}) }));
vi.mock("../../state/session", () => ({
  readEnvironmentScope: () => true,
  useEnvironmentsWithScope: () =>
    new Set(
      mocks.targets
        .map((target) => target.environmentId)
        .filter((environmentId) => !mocks.readOnly.has(environmentId)),
    ),
}));
vi.mock("../../state/server", () => ({
  serverEnvironment: { updateSettings: {}, settingsValueAtom: () => null },
}));
vi.mock("../../state/atom-registry", () => ({ appAtomRegistry: { get: () => null } }));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: () => ({
    data: { extensions: mocks.extensions },
    error: null,
    refresh: mocks.refreshExtensions,
  }),
}));
vi.mock("../../state/preview", () => ({
  previewEnvironment: {
    listExtensions: (args: unknown) => args,
    stageExtension: "stageExtension",
    installExtension: "installExtension",
    setExtensionEnabled: "setExtensionEnabled",
    setExtensionsSuspended: {
      name: "setExtensionsSuspended",
      permissionAtom: (environmentId: string) => !mocks.readOnly.has(environmentId),
    },
    uninstallExtension: "uninstallExtension",
    updateExtension: "updateExtension",
  },
  useEnvironmentBrowserProfiles: () => ({
    profiles: resolveBrowserProfiles(mocks.browserProfiles.profiles),
    fallbackProfileId: mocks.browserProfiles.fallbackProfileId,
    catalogComplete: mocks.browserProfiles.catalogComplete,
  }),
}));
vi.mock("../../state/environments", () => ({
  useEnvironments: () => ({ environments: mocks.targets }),
}));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (command: unknown) => {
    if (command === "stageExtension") return mocks.stageExtension;
    if (command === "installExtension") return mocks.installExtension;
    if (command === "setExtensionEnabled") return mocks.setExtensionEnabled;
    if (
      typeof command === "object" &&
      command !== null &&
      "name" in command &&
      command.name === "setExtensionsSuspended"
    ) {
      return mocks.setExtensionsSuspended;
    }
    if (command === "uninstallExtension") return mocks.uninstallExtension;
    if (command === "updateExtension") return mocks.updateExtension;
    return mocks.updateSettings;
  },
}));
vi.mock("../threads/thread-settings-options", () => ({
  RUNTIME_MODE_CHOICES: [],
  withManagedRuntimeModeLimits: (choices: readonly unknown[]) => choices,
}));
vi.mock("../../components/ui/ScreenScrollView", () => ({ ScreenScrollView: Children }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: Children,
  AppTextInput: ({
    value,
    onChangeText,
    editable,
    accessibilityLabel,
    placeholder,
  }: {
    value?: string;
    onChangeText?: (text: string) => void;
    editable?: boolean;
    accessibilityLabel?: string;
    placeholder?: string;
  }) => (
    <input
      aria-label={accessibilityLabel}
      placeholder={placeholder}
      disabled={editable === false}
      value={value ?? ""}
      onChange={(event) => onChangeText?.(event.target.value)}
    />
  ),
}));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/Notice", () => ({ Notice: () => null }));
vi.mock("../../components/ui/Button", () => ({
  Button: ({
    label,
    disabled,
    onPress,
  }: {
    label: string;
    disabled?: boolean;
    onPress: () => void;
  }) => (
    <button disabled={disabled} onClick={onPress}>
      {label}
    </button>
  ),
}));
vi.mock("./components/SettingsScreen", () => ({ SettingsScreen: Children }));
vi.mock("./components/SettingsEnvironmentFilterHeader", () => ({
  useSettingsEnvironmentMenu: () => ({
    title: "Filter",
    icon: "line.3.horizontal.decrease.circle",
    items: [],
  }),
}));
vi.mock("./components/SourceControlWritingSections", () => ({
  SourceControlWritingSections: () => null,
}));
vi.mock("./components/SettingSwitch", () => ({ SettingSwitch: () => null }));
vi.mock("./InstructionsSheet", () => ({ InstructionsSheet: () => null }));
vi.mock("./components/DatabaseStorageNotice", () => ({ DatabaseStorageNotice: () => null }));
vi.mock("./components/SettingsSection", () => ({
  SettingsSection: ({
    title,
    footer,
    children,
  }: {
    title?: string;
    footer?: string;
    children?: ReactNode;
  }) => (
    <section aria-label={title}>
      {children}
      {footer ? <p>{footer}</p> : null}
    </section>
  ),
}));
vi.mock("../../components/ui/ListChoiceRow", () => ({
  ListChoiceRow: ({
    label,
    description,
    selected,
    disabled,
    onPress,
  }: {
    label: string;
    description?: string;
    selected?: boolean;
    disabled?: boolean;
    onPress: () => void;
  }) => (
    <button
      role="radio"
      aria-checked={Boolean(selected)}
      aria-description={description}
      disabled={disabled}
      onClick={onPress}
    >
      {label}
    </button>
  ),
}));
vi.mock("./components/SettingsSwitchRow", () => ({
  SettingsSwitchRow: ({
    label,
    subtitle,
    value,
    disabled,
    onValueChange,
  }: {
    label: string;
    subtitle?: string;
    value: boolean | null;
    disabled?: boolean;
    onValueChange: (value: boolean) => void;
  }) => (
    <button
      role="switch"
      aria-checked={value ?? "mixed"}
      aria-description={subtitle}
      disabled={disabled}
      onClick={() => onValueChange(!value)}
    >
      {label}
    </button>
  ),
}));
vi.mock("../../components/ui/ScopedSwitchRow", () => ({
  ScopedSwitchRow: (props: {
    label: string;
    description?: string;
    state: { disabled: boolean; note?: string | null };
  }) => (
    <button
      role="switch"
      aria-description={props.state.note ?? props.description}
      disabled={props.state.disabled}
    >
      {props.label}
    </button>
  ),
}));
vi.mock("./ModelSetting", () => ({ ModelSettingRow: () => null }));
vi.mock("./TextSetting", () => ({ TextSettingRow: () => null, TextSettingSheet: () => null }));
vi.mock("./WorktreeSettings", () => ({
  BRANCH_NAMING_CHOICES: [{ mode: "custom", label: "Custom", description: "" }],
  BranchNamesSection: (props: { children: ReactNode; texts: WorktreeTexts }) => {
    mocks.worktree.texts = props.texts;
    return props.children;
  },
  WorktreeCleanupSection: () => null,
  WorktreeLocationRow: () => null,
}));
vi.mock("./components/SettingsSelectRow", () => ({
  SettingsSelectRow: (props: { label: string; onSelect: (id: string) => void }) => {
    mocks.selects.set(props.label, props.onSelect);
    return null;
  },
}));
vi.mock("./components/SettingsRow", () => ({ SettingsRow: () => null }));
vi.mock("./settings-environment-filter", () => ({
  useSettingsEnvironmentFilter: () => ({
    selectedTargets: mocks.targets,
    projectGroups: [
      {
        key: "project",
        label: "Project",
        members: mocks.targets.flatMap(({ environmentId }) =>
          mocks.projectIds.map((id) => ({
            project: { environmentId, id, workspaceRoot: `/work/${id}` },
          })),
        ),
      },
    ],
    selectedProjectKey: mocks.projectSelected ? "project" : null,
  }),
}));

import {
  SettingsThreadsRouteScreen,
  SettingsWorktreesRouteScreen,
} from "./SettingsServerControlsRouteScreen";
import { SettingsLabsRouteScreen } from "./ThreadSettingsSections";

function environment(environmentId: string, label: string, managedPolicy?: ManagedPolicySummary) {
  return {
    environmentId,
    label,
    connection: { phase: "connected" },
    serverConfig: {
      settings: {
        ...DEFAULT_SERVER_SETTINGS,
        defaultAutoPull: false,
        sidebarAutoSettleOnMerge: false,
      },
      environment: {
        capabilities: {
          projectSettingsOverrides: true,
          threadAutoSettlement: true,
          serverBrowserExtensions: false,
        },
      },
      managedPolicy,
    },
  };
}

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  root = createRoot(container);
  mocks.targets = [environment("local", "Local")];
  mocks.projectSelected = false;
  mocks.projectIds = ["project"];
  mocks.readOnly = new Set();
  mocks.browserProfiles = {
    profiles: [],
    fallbackProfileId: DEFAULT_BROWSER_PROFILE_ID,
    catalogComplete: true,
  };
  mocks.alert.mockReset();
  mocks.updateSettings.mockReset();
  mocks.updateSettings.mockResolvedValue(AsyncResult.success(undefined));
  mocks.stageExtension.mockReset();
  mocks.installExtension.mockReset();
  mocks.setExtensionEnabled.mockReset();
  mocks.setExtensionsSuspended.mockReset();
  mocks.uninstallExtension.mockReset();
  mocks.updateExtension.mockReset();
  mocks.refreshExtensions.mockReset();
  mocks.extensions = [];
});

afterEach(() => {
  act(() => root.unmount());
});

describe("SettingsServerControlsRouteScreen", () => {
  it("shows one alert at a time when two machines silently drop a Labs change", async () => {
    mocks.targets = [environment("local", "Local"), environment("remote", "Remote")];
    mocks.updateSettings.mockResolvedValue(AsyncResult.success(DEFAULT_SERVER_SETTINGS));
    act(() => root.render(<SettingsLabsRouteScreen />));

    const switches = [...container.querySelectorAll<HTMLButtonElement>('[role="switch"]')];
    await act(async () => {
      for (const { label, environmentId } of mocks.targets) {
        switches.find((button) => button.textContent === label)!.click();
        expect(mocks.updateSettings).toHaveBeenLastCalledWith({
          environmentId,
          input: { patch: { backgroundCompactionEnabled: true } },
        });
      }
    });

    for (const [index, { label }] of mocks.targets.entries()) {
      expect(mocks.alert).toHaveBeenCalledTimes(index + 1);
      const [, message, buttons] = mocks.alert.mock.lastCall!;
      expect(message).toContain(`${label}: This environment does not support`);
      await act(async () => buttons?.[0]?.onPress?.());
    }
  });

  it("sends text saved during a pending write once that write settles", async () => {
    const pending = Promise.withResolvers<AsyncResult.Success<void>>();
    mocks.updateSettings.mockReturnValueOnce(pending.promise);
    act(() => root.render(<SettingsWorktreesRouteScreen />));

    await act(async () => mocks.selects.get("Naming")!("custom"));
    act(() => mocks.worktree.texts!.field("branchNameInstructions").setText("Use issue IDs."));
    act(() => mocks.worktree.texts!.save());
    expect(mocks.updateSettings).toHaveBeenCalledOnce();

    await act(async () => pending.resolve(AsyncResult.success(undefined)));

    expect(mocks.updateSettings).toHaveBeenCalledTimes(2);
    expect(mocks.updateSettings).toHaveBeenLastCalledWith({
      environmentId: "local",
      input: {
        patch: { branchNamingMode: "custom", branchNameInstructions: "Use issue IDs." },
      },
    });
  });

  // regression: #18381 branch naming text saves when you leave the screen
  it("saves everything typed in one patch when the screen closes", async () => {
    act(() => root.render(<SettingsWorktreesRouteScreen />));
    act(() => mocks.worktree.texts!.field("branchNamePrefix").setText("feat/"));
    act(() => mocks.worktree.texts!.field("branchNameInstructions").setText("New rules."));
    await act(async () => root.unmount());
    root = createRoot(container);

    expect(mocks.updateSettings).toHaveBeenCalledExactlyOnceWith({
      environmentId: "local",
      input: { patch: { branchNamePrefix: "feat/", branchNameInstructions: "New rules." } },
    });
  });

  it("disables auto-settle when a selected environment cannot save settings", () => {
    const remote = environment("remote", "Remote");
    // Auto-settle rows skip a server without auto-settlement, but the page still saves to it.
    remote.serverConfig.environment.capabilities.threadAutoSettlement = false;
    mocks.targets = [environment("local", "Local"), remote];
    mocks.readOnly = new Set(["remote"]);
    act(() => root.render(<SettingsThreadsRouteScreen />));

    const autoSettle = [...container.querySelectorAll<HTMLButtonElement>('[role="switch"]')].find(
      (button) => button.textContent === "Merged threads",
    )!;
    expect(autoSettle.disabled).toBe(true);
  });

  it("makes each usage-limit and auto-settle row that a selected environment locks read-only", () => {
    const managed = environment("managed", "Managed", {
      organization: "Example Corp",
      lockedSettings: ["autoResumeLimitedThreads", "sidebarAutoSettleOnMerge"],
    });
    managed.serverConfig.settings.sidebarAutoSettleOnMerge = true;
    mocks.targets = [environment("local", "Local"), managed];
    act(() => root.render(<SettingsThreadsRouteScreen />));
    const button = (label: string) =>
      [...container.querySelectorAll<HTMLButtonElement>("button")].find(
        (candidate) => candidate.textContent === label,
      );
    const row = (label: string) => ({
      disabled: button(label)?.disabled,
      subtitle: button(label)?.getAttribute("aria-description"),
    });

    expect(row("Resume threads")).toEqual({
      disabled: true,
      subtitle: "Managed by Example Corp.",
    });
    expect(row("Merged threads")).toEqual({
      disabled: true,
      subtitle: "Managed by Example Corp.",
    });
    expect(row("Snooze threads").disabled).toBe(false);
    expect(row("Inactive threads").disabled).toBe(false);
    expect(button("Apply auto-settle defaults")?.disabled).toBe(true);
  });

  it("[control:b03-mobile-settings-profile] selects, clears, and warns on stale project browser profiles", async () => {
    mocks.projectSelected = true;
    mocks.browserProfiles = {
      profiles: [{ id: "work", name: "Work", kind: "persistent" }],
      fallbackProfileId: DEFAULT_BROWSER_PROFILE_ID,
      catalogComplete: true,
    };
    const target = environment("local", "Local");
    target.serverConfig.settings.projectSettingsOverrides = {
      [ProjectId.make("project")]: { projectBrowserProfileId: "removed-profile" },
    };
    mocks.targets = [target];
    mocks.updateSettings.mockResolvedValue(AsyncResult.success(undefined));

    act(() => root.render(<SettingsThreadsRouteScreen />));

    const section = requirePresent(
      container.querySelector('section[aria-label="Project browser profile"]'),
    );
    expect(section.textContent).toContain(
      "The saved browser profile is no longer available. New tabs will fall back to Default until you pick another profile or reset.",
    );
    const radio = (label: string) =>
      requirePresent(
        [...section.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find(
          (button) => button.textContent === label,
        ),
      );
    expect(radio("Removed profile").getAttribute("aria-checked")).toBe("true");

    await act(async () => radio("Work").click());
    expect(mocks.updateSettings).toHaveBeenLastCalledWith({
      environmentId: "local",
      input: {
        patch: {
          projectSettingsOverrides: {
            project: { projectBrowserProfileId: "work" },
          },
        },
      },
    });

    await act(async () => radio("Use default (Default)").click());
    expect(mocks.updateSettings).toHaveBeenLastCalledWith({
      environmentId: "local",
      input: {
        patch: {
          projectSettingsOverrides: {
            project: {},
          },
        },
      },
    });
  });

  it("keeps a single checked radio when a project inherits a stale environment browser profile and suppresses stale warnings when incomplete", () => {
    mocks.projectSelected = true;
    mocks.browserProfiles = {
      profiles: [{ id: "work", name: "Work", kind: "persistent" }],
      fallbackProfileId: DEFAULT_BROWSER_PROFILE_ID,
      catalogComplete: true,
    };
    const target = environment("local", "Local");
    target.serverConfig.settings.projectBrowserProfileId = "removed-env-profile";
    mocks.targets = [target];

    act(() => root.render(<SettingsThreadsRouteScreen />));

    const section = requirePresent(
      container.querySelector('section[aria-label="Project browser profile"]'),
    );
    const checked = [
      ...section.querySelectorAll<HTMLButtonElement>('[role="radio"][aria-checked="true"]'),
    ];
    expect(checked.map((button) => button.textContent)).toEqual(["Inherit (Removed profile)"]);
    expect(section.textContent).toContain(
      "The environment's saved browser profile is no longer available. Pick a project override here or reset it at environment scope.",
    );

    mocks.browserProfiles = {
      profiles: [],
      fallbackProfileId: DEFAULT_BROWSER_PROFILE_ID,
      catalogComplete: false,
    };
    act(() => root.render(<SettingsThreadsRouteScreen key="incomplete" />));
    const incompleteSection = requirePresent(
      container.querySelector('section[aria-label="Project browser profile"]'),
    );
    expect(incompleteSection.textContent).not.toContain("no longer available");
  });

  it("[control:b04-mobile-ui] manages server browser extensions and enforces browserExtensions policy denial", async () => {
    const extId = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const target = environment("local", "Local");
    target.serverConfig.environment.capabilities.serverBrowserExtensions = true;
    mocks.targets = [target];
    mocks.extensions = [
      {
        extensionId: extId,
        name: "Server Helper",
        version: "1.0.0",
        manifestVersion: 3,
        sourceKind: "chrome-web-store",
        storeId: extId,
        artifactSha256: "a".repeat(64),
        installedAt: "2026-12-02T00:00:00.000Z",
        permissions: ["storage"],
        optionalPermissions: [],
        hostPermissions: [],
        enabled: true,
      },
    ];
    mocks.setExtensionEnabled.mockResolvedValue(AsyncResult.success(mocks.extensions[0]));

    act(() => root.render(<SettingsThreadsRouteScreen />));

    const section = requirePresent(
      container.querySelector('section[aria-label="Browser extensions"]'),
    );
    const toggle = requirePresent(
      [...section.querySelectorAll<HTMLButtonElement>('[role="switch"]')].find(
        (button) => button.textContent === "Server Helper",
      ),
    );
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    await act(async () => toggle.click());
    expect(mocks.setExtensionEnabled).toHaveBeenCalledWith({
      environmentId: "local",
      input: { profileId: DEFAULT_BROWSER_PROFILE_ID, extensionId: extId, enabled: false },
    });

    const denied = environment("local", "Local", {
      organization: "Example Corp",
      lockedSettings: [],
      limits: { browserExtensions: false },
    });
    denied.serverConfig.environment.capabilities.serverBrowserExtensions = true;
    mocks.targets = [denied];

    act(() => root.render(<SettingsThreadsRouteScreen key="denied" />));
    const deniedSection = requirePresent(
      container.querySelector('section[aria-label="Browser extensions"]'),
    );
    expect(deniedSection.textContent).toContain(
      "Example Corp's policy does not allow installing or running browser extensions.",
    );
    const deniedToggle = requirePresent(
      [...deniedSection.querySelectorAll<HTMLButtonElement>('[role="switch"]')].find(
        (button) => button.textContent === "Server Helper",
      ),
    );
    expect(deniedToggle.disabled).toBe(true);

    mocks.readOnly = new Set(["local"]);
    act(() => root.render(<SettingsThreadsRouteScreen key="no-read" />));
    expect(container.querySelector('section[aria-label="Browser extensions"]')).toBeNull();
  });

  it("distinguishes approvals for the same tool in two checkouts on one environment", async () => {
    mocks.projectIds = ["project", "second-checkout"];
    const remote = environment("remote", "Remote");
    const approval = {
      projectId: ProjectId.make("project"),
      instanceId: ProviderInstanceId.make("codex"),
      server: "cocode-direct",
      tool: "delegate_task",
    } as const;
    const second = { ...approval, projectId: ProjectId.make("second-checkout") };
    remote.serverConfig.settings.codexMcpToolApprovals = [approval, second];
    mocks.targets = [environment("local", "Local"), remote];
    act(() => root.render(<SettingsThreadsRouteScreen />));

    const header = requirePresent(
      container.querySelector<HTMLButtonElement>(
        'button[aria-label="CoCode tools, 2 always allowed"]',
      ),
    );
    expect(container.textContent).not.toContain("delegate_task");
    act(() => header.click());
    const revoke = requirePresent(
      container.querySelector<HTMLButtonElement>(
        'button[aria-label="Revoke approval for delegate_task · /work/second-checkout · Codex · Remote"]',
      ),
    );
    await act(async () => revoke.click());

    expect(mocks.updateSettings).toHaveBeenCalledExactlyOnceWith({
      environmentId: "remote",
      input: { patch: { revokeCodexMcpToolApprovals: [second] } },
    });
  });

  it("resets only visible approvals in one write per environment", async () => {
    mocks.projectIds = ["project", "second-checkout"];
    const local = environment("local", "Local");
    const remote = environment("remote", "Remote");
    const delegate = {
      projectId: ProjectId.make("project"),
      instanceId: ProviderInstanceId.make("codex"),
      server: "cocode-direct",
      tool: "delegate_task",
    } as const;
    const schedule = { ...delegate, server: "cocode", tool: "schedule_task" } as const;
    local.serverConfig.settings.codexMcpToolApprovals = [
      delegate,
      schedule,
      { ...delegate, projectId: ProjectId.make("another-project") },
    ];
    remote.serverConfig.settings.codexMcpToolApprovals = [schedule];
    mocks.targets = [local, remote];
    mocks.projectSelected = true;
    act(() => root.render(<SettingsThreadsRouteScreen />));

    const header = requirePresent(
      container.querySelector<HTMLButtonElement>(
        'button[aria-label="CoCode tools, 3 always allowed"]',
      ),
    );
    act(() => header.click());
    const reset = requirePresent(
      container.querySelector<HTMLButtonElement>('button[aria-label="Reset all"]'),
    );
    await act(async () => reset.click());
    expect(mocks.updateSettings).toHaveBeenCalledTimes(2);
    expect(mocks.updateSettings).toHaveBeenCalledWith({
      environmentId: "local",
      input: { patch: { revokeCodexMcpToolApprovals: [delegate, schedule] } },
    });
    expect(mocks.updateSettings).toHaveBeenCalledWith({
      environmentId: "remote",
      input: { patch: { revokeCodexMcpToolApprovals: [schedule] } },
    });
  });
});
