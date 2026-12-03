import {
  DEFAULT_BROWSER_PROFILE_ID,
  DEFAULT_SERVER_SETTINGS,
  ProjectId,
  resolveBrowserProfiles,
  type BrowserProfile,
  type ManagedPolicySummary,
  type ServerSettingsPatch,
} from "@cocode/contracts";
import { requirePresent } from "@cocode/shared/testing/requirePresent";
import { AsyncResult } from "effect/reactivity";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const { Children, mocks } = vi.hoisted(() => ({
  Children: ({ children }: { children?: ReactNode }) => children,
  mocks: {
    branchNaming: { onChange: (_patch: ServerSettingsPatch) => {} },
    updateSettings: vi.fn(),
    alert: vi.fn(),
    targets: [] as ReturnType<typeof environment>[],
    readOnly: new Set<string>(),
    projectSelected: false,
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
  useAtomValue: () => AsyncResult.success({}),
  useAtomSet: () => () => {},
}));
vi.mock("../../state/preferences", () => ({
  mobilePreferencesAtom: {},
  saveMobilePreferences: {},
}));
vi.mock("./components/AutoSettleDaysField", () => ({ AutoSettleDaysField: () => null }));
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
vi.mock("../../state/server", () => ({ serverEnvironment: { updateSettings: {} } }));
vi.mock("../../state/preview", () => ({
  useEnvironmentBrowserProfiles: () => ({
    profiles: resolveBrowserProfiles(mocks.browserProfiles.profiles),
    fallbackProfileId: mocks.browserProfiles.fallbackProfileId,
    catalogComplete: mocks.browserProfiles.catalogComplete,
  }),
}));
vi.mock("../../state/environments", () => ({ useEnvironments: () => ({ environments: [] }) }));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: () => mocks.updateSettings,
}));
vi.mock("../threads/thread-settings-options", () => ({
  RUNTIME_MODE_CHOICES: [],
  withManagedRuntimeModeLimits: (choices: readonly unknown[]) => choices,
}));
vi.mock("../../components/ui/ScreenScrollView", () => ({ ScreenScrollView: Children }));
vi.mock("../../components/ui/AppText", () => ({ AppText: Children }));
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
vi.mock("./components/DatabaseStorageNotice", () => ({ DatabaseStorageNotice: () => null }));
vi.mock("./components/IssueTrackerSection", () => ({ IssueTrackerSection: () => null }));
vi.mock("./components/SourceControlProvidersSection", () => ({
  SourceControlProvidersSection: () => null,
}));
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
vi.mock("./components/SettingsRow", () => ({ SettingsRow: () => null }));
vi.mock("./components/BranchNamingSettings", () => ({
  BranchNamingSettings: (props: { onChange: (patch: ServerSettingsPatch) => void }) => {
    mocks.branchNaming.onChange = props.onChange;
    return null;
  },
}));
vi.mock("./settings-environment-filter", () => ({
  useSettingsEnvironmentFilter: () => ({
    selectedTargets: mocks.targets,
    projectGroups: [
      {
        key: "project",
        label: "Project",
        members: mocks.targets.map((target) => ({
          project: { environmentId: target.environmentId, id: "project" },
        })),
      },
    ],
    selectedProjectKey: mocks.projectSelected ? "project" : null,
  }),
}));

import {
  SettingsThreadsRouteScreen,
  SettingsWorktreesRouteScreen,
} from "./SettingsServerControlsRouteScreen";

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
        capabilities: { projectSettingsOverrides: true, threadAutoSettlement: true },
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
  mocks.readOnly = new Set();
  mocks.browserProfiles = {
    profiles: [],
    fallbackProfileId: DEFAULT_BROWSER_PROFILE_ID,
    catalogComplete: true,
  };
  mocks.alert.mockReset();
  mocks.updateSettings.mockReset();
  mocks.updateSettings.mockResolvedValue(AsyncResult.success(undefined));
});

afterEach(() => {
  act(() => root.unmount());
});

describe("SettingsServerControlsRouteScreen", () => {
  it("sends a draft saved during a pending write once that write settles", async () => {
    const pending = Promise.withResolvers<AsyncResult.Success<void>>();
    mocks.updateSettings.mockReturnValueOnce(pending.promise);
    act(() => root.render(<SettingsWorktreesRouteScreen />));

    act(() => mocks.branchNaming.onChange({ branchNamingMode: "custom" }));
    act(() => mocks.branchNaming.onChange({ branchNameInstructions: "Use issue IDs." }));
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

  it("holds auto-settle changes until a pending project override write settles", async () => {
    mocks.projectSelected = true;
    const pending = Promise.withResolvers<AsyncResult.Success<void>>();
    mocks.updateSettings.mockReturnValueOnce(pending.promise);
    act(() => root.render(<SettingsThreadsRouteScreen />));
    const toggle = (label: string) =>
      [...container.querySelectorAll<HTMLButtonElement>('[role="switch"]')].find(
        (button) => button.textContent === label,
      )!;

    act(() => toggle("Agent browser access").click());
    act(() => toggle("Auto-settle merged threads").click());

    // Both rewrite the whole project override, so a second write planned now would drop the first.
    expect(mocks.updateSettings).toHaveBeenCalledOnce();
    await act(async () => pending.resolve(AsyncResult.success(undefined)));
  });

  it("disables auto-settle when a selected environment cannot save settings", () => {
    const remote = environment("remote", "Remote");
    // Auto-settle rows skip a server without auto-settlement, but the page still saves to it.
    remote.serverConfig.environment.capabilities.threadAutoSettlement = false;
    mocks.targets = [environment("local", "Local"), remote];
    mocks.readOnly = new Set(["remote"]);
    act(() => root.render(<SettingsThreadsRouteScreen />));

    const autoSettle = [...container.querySelectorAll<HTMLButtonElement>('[role="switch"]')].find(
      (button) => button.textContent === "Auto-settle merged threads",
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

    expect(row("Resume after usage limits")).toEqual({
      disabled: true,
      subtitle: "Managed by Example Corp.",
    });
    expect(row("Auto-settle merged threads")).toEqual({
      disabled: true,
      subtitle: "Managed by Example Corp.",
    });
    expect(row("Snooze until limits reset").disabled).toBe(false);
    expect(row("Auto-settle inactive threads").disabled).toBe(false);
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
});
