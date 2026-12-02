import { PrimaryConnectionTarget } from "@cocode/client-runtime/connection";
import { EnvironmentId, ProjectId, ServerConfig } from "@cocode/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@cocode/contracts/settings";
import { requirePresent } from "@cocode/shared/testing/requirePresent";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import {
  ensureClientSettingsHydrated,
  getClientSettings,
  persistClientSettingsPatch,
} from "../../hooks/useSettings";
import { buildSidebarProjectSnapshots } from "../../sidebarProjectGrouping";
import type { EnvironmentPresentation } from "../../state/environments";
import type { Project } from "../../types";

const environmentId = EnvironmentId.make("browser-settings");
const config = Schema.decodeSync(ServerConfig)({
  environment: {
    environmentId,
    label: "Desk",
    platform: { os: "linux", arch: "x64" },
    serverVersion: "1.0.0",
    orchestrationProtocolVersion: 2,
    capabilities: {},
  },
  auth: {
    policy: "loopback-browser",
    bootstrapMethods: ["one-time-token"],
    sessionMethods: ["browser-session-cookie"],
    sessionCookieName: "cocode_session",
  },
  cwd: "/workspace/browser",
  keybindingsConfigPath: "/workspace/keybindings.json",
  keybindings: [],
  issues: [],
  providers: [],
  availableEditors: [],
  observability: {
    logsDirectoryPath: "/workspace/logs",
    localTracingEnabled: false,
    otlpTracesEnabled: false,
    otlpMetricsEnabled: false,
  },
  settings: {},
});
const environments: EnvironmentPresentation[] = [
  {
    environmentId,
    label: "Desk",
    displayUrl: "http://localhost:12345",
    relayManaged: false,
    entry: {
      target: new PrimaryConnectionTarget({
        environmentId,
        label: "Desk",
        httpBaseUrl: "http://localhost:12345",
        wsBaseUrl: "ws://localhost:12345/ws",
      }),
      profile: Option.none(),
      enabled: true,
    },
    connection: { phase: "connected", error: null, traceId: null },
    refusedRouteIds: [],
    serverConfig: config,
  },
];
const projects: Project[] = [
  {
    id: ProjectId.make("browser-project"),
    environmentId,
    title: "Browser project",
    workspaceRoot: "/workspace/browser",
    repositoryIdentity: null,
    defaultModelSelection: null,
    scripts: [],
    createdAt: "2026-11-14T00:00:00.000Z",
    updatedAt: "2026-11-14T00:00:00.000Z",
  },
];

vi.mock(import("../../env"), async (original) => ({ ...(await original()), isElectron: true }));
vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  useEnvironments: () => ({
    isReady: true,
    networkStatus: "online" as const,
    environments,
    presentationById: new Map(),
  }),
  usePrimaryEnvironmentId: () => environmentId,
  usePrimaryEnvironment: () => requirePresent(environments[0]),
  readEnvironment: () => requirePresent(environments[0]),
}));
vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: () => true,
  useEnvironmentsWithScope: () => new Set([environmentId]),
}));
vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  useProjects: () => projects,
  useServerConfigs: () => new Map([[environmentId, config]]),
}));

import { BrowserSettingsPanel } from "./IntegrationsSettings";
import { SettingsScopeProvider } from "./SettingsScopeContext";

const group = requirePresent(
  buildSidebarProjectSnapshots({
    projects,
    settings: DEFAULT_CLIENT_SETTINGS,
    primaryEnvironmentId: environmentId,
    resolveEnvironmentLabel: () => "Desk",
  })[0],
);
const isInert = (element: Element) => element.closest("[inert]") !== null;

it.each([
  { scope: "a project", search: { project: group.projectKey }, readOnly: true },
  {
    scope: "a checkout",
    search: {
      project: group.projectKey,
      checkout: requirePresent(group.memberProjects[0]).physicalProjectKey,
    },
    readOnly: true,
  },
  { scope: "a device", search: { machine: environmentId }, readOnly: false },
])(
  "[control:browser-device-preferences] uses the device preference access for $scope",
  async ({ search, readOnly }) => {
    await ensureClientSettingsHydrated();
    await persistClientSettingsPatch(
      { browserProfiles: [{ id: "work", name: "Work", kind: "persistent" }] },
      async () => {},
    );
    await using screen = await render(
      <SettingsScopeProvider search={search} onChange={() => {}}>
        <BrowserSettingsPanel />
      </SettingsScopeProvider>,
      { router: "/settings/browser" },
    );

    for (const name of ["Search engine", "Open links in"]) {
      expect(isInert(screen.getByRole("combobox", { name, includeHidden: true }).element())).toBe(
        readOnly,
      );
    }
    expect(isInert(screen.getByRole("switch", { name: "Agent browser access" }).element())).toBe(
      false,
    );
    expect(
      isInert(screen.getByRole("combobox", { name: "Project browser profile" }).element()),
    ).toBe(false);
    await expect.element(screen.getByRole("button", { name: "Add profile" })).toBeEnabled();
    await userEvent.click(screen.getByRole("button", { name: "Work options" }));
    const defaultProfile = page.getByRole("menuitem", { name: "Set as default" });
    if (readOnly) await expect.element(defaultProfile).toBeDisabled();
    else await expect.element(defaultProfile).toBeEnabled();
  },
);

it("saves a typed default viewport size on Enter", async () => {
  await ensureClientSettingsHydrated();
  await persistClientSettingsPatch(
    { browserDefaultViewport: { _tag: "freeform", width: 1280, height: 800 } },
    async () => {},
  );
  await using screen = await render(
    <SettingsScopeProvider search={{}} onChange={() => {}}>
      <BrowserSettingsPanel />
    </SettingsScopeProvider>,
    { router: "/settings/browser" },
  );

  await userEvent.click(screen.getByRole("button", { name: "Advanced" }));
  const width = screen.getByRole("textbox", { name: "Default viewport width" });
  await userEvent.clear(width);
  await userEvent.type(width, "1440");
  await userEvent.keyboard("{Enter}");
  await expect.element(width).toHaveFocus();
  expect(getClientSettings().browserDefaultViewport).toEqual({
    _tag: "freeform",
    width: 1440,
    height: 800,
  });
});

it("[control:b03-web-settings-profile] warns when a saved project browser profile is missing and offers available profiles", async () => {
  await ensureClientSettingsHydrated();
  await persistClientSettingsPatch(
    {
      browserProfiles: [{ id: "work", name: "Work", kind: "persistent" }],
      browserDefaultProfileId: "default",
    },
    async () => {},
  );
  const staleConfig: ServerConfig = {
    ...config,
    settings: {
      ...config.settings,
      projectSettingsOverrides: {
        [ProjectId.make("browser-project")]: { projectBrowserProfileId: "deleted-profile" },
      },
    },
  };
  environments[0] = { ...requirePresent(environments[0]), serverConfig: staleConfig };
  try {
    await using screen = await render(
      <SettingsScopeProvider search={{ project: group.projectKey }} onChange={() => {}}>
        <BrowserSettingsPanel />
      </SettingsScopeProvider>,
      { router: "/settings/browser" },
    );

    const picker = screen.getByRole("combobox", { name: "Project browser profile" });
    await expect.element(picker).toHaveTextContent("Removed profile");
    await expect
      .element(
        screen.getByText(
          "The saved browser profile is no longer available. New tabs will fall back to Default until you pick another profile or reset.",
        ),
      )
      .toBeVisible();
    await userEvent.click(picker);
    await expect.element(page.getByRole("option", { name: "Work" })).toBeVisible();
    await expect.element(page.getByRole("option", { name: "Incognito" })).toBeVisible();
    await expect.element(page.getByRole("option", { name: "Use default (Default)" })).toBeVisible();
  } finally {
    environments[0] = { ...requirePresent(environments[0]), serverConfig: config };
  }
});

it("selects Inherit when a project inherits an environment browser profile and names stale inherited profiles", async () => {
  await ensureClientSettingsHydrated();
  await persistClientSettingsPatch(
    {
      browserProfiles: [{ id: "work", name: "Work", kind: "persistent" }],
      browserDefaultProfileId: "default",
    },
    async () => {},
  );
  const envWorkConfig: ServerConfig = {
    ...config,
    settings: { ...config.settings, projectBrowserProfileId: "work" },
  };
  environments[0] = { ...requirePresent(environments[0]), serverConfig: envWorkConfig };
  try {
    await using screen = await render(
      <SettingsScopeProvider search={{ project: group.projectKey }} onChange={() => {}}>
        <BrowserSettingsPanel />
      </SettingsScopeProvider>,
      { router: "/settings/browser" },
    );

    const picker = screen.getByRole("combobox", { name: "Project browser profile" });
    await expect.element(picker).toHaveTextContent("Inherit (Work)");
  } finally {
    environments[0] = { ...requirePresent(environments[0]), serverConfig: config };
  }

  const envStaleConfig: ServerConfig = {
    ...config,
    settings: { ...config.settings, projectBrowserProfileId: "deleted-env-profile" },
  };
  environments[0] = { ...requirePresent(environments[0]), serverConfig: envStaleConfig };
  try {
    await using screen = await render(
      <SettingsScopeProvider search={{ project: group.projectKey }} onChange={() => {}}>
        <BrowserSettingsPanel />
      </SettingsScopeProvider>,
      { router: "/settings/browser" },
    );

    const picker = screen.getByRole("combobox", { name: "Project browser profile" });
    await expect.element(picker).toHaveTextContent("Inherit (Removed profile)");
  } finally {
    environments[0] = { ...requirePresent(environments[0]), serverConfig: config };
  }
});

it("formats browser profile names instead of raw profile ids in the inheritance popover", async () => {
  await ensureClientSettingsHydrated();
  await persistClientSettingsPatch(
    {
      browserProfiles: [{ id: "profile-uuid-work", name: "Work", kind: "persistent" }],
      browserDefaultProfileId: "default",
    },
    async () => {},
  );
  const overriddenConfig: ServerConfig = {
    ...config,
    settings: {
      ...config.settings,
      projectSettingsOverrides: {
        [ProjectId.make("browser-project")]: { projectBrowserProfileId: "profile-uuid-work" },
      },
    },
  };
  environments[0] = { ...requirePresent(environments[0]), serverConfig: overriddenConfig };
  try {
    await using screen = await render(
      <SettingsScopeProvider search={{ project: group.projectKey }} onChange={() => {}}>
        <BrowserSettingsPanel />
      </SettingsScopeProvider>,
      { router: "/settings/browser" },
    );

    await userEvent.click(
      screen.getByRole("button", {
        name: "Overridden for this project. Show where this value comes from",
      }),
    );
    await expect.element(page.getByText("Use default")).toBeVisible();
    await expect.element(page.getByText("profile-uuid-work")).not.toBeInTheDocument();
  } finally {
    environments[0] = { ...requirePresent(environments[0]), serverConfig: config };
  }
});

it("suppresses stale profile warnings while a server-browser profile catalog has not loaded", async () => {
  await ensureClientSettingsHydrated();
  await persistClientSettingsPatch(
    { browserProfiles: [], browserDefaultProfileId: "default" },
    async () => {},
  );
  const remoteConfig: ServerConfig = {
    ...config,
    environment: {
      ...config.environment,
      capabilities: { ...config.environment.capabilities, serverBrowser: true },
    },
    settings: {
      ...config.settings,
      projectSettingsOverrides: {
        [ProjectId.make("browser-project")]: { projectBrowserProfileId: "remote-work" },
      },
    },
  };
  environments[0] = { ...requirePresent(environments[0]), serverConfig: remoteConfig };
  try {
    await using screen = await render(
      <SettingsScopeProvider search={{ project: group.projectKey }} onChange={() => {}}>
        <BrowserSettingsPanel />
      </SettingsScopeProvider>,
      { router: "/settings/browser" },
    );

    await expect
      .element(
        screen.getByText(
          "The saved browser profile is no longer available. New tabs will fall back to Default until you pick another profile or reset.",
        ),
      )
      .not.toBeInTheDocument();
  } finally {
    environments[0] = { ...requirePresent(environments[0]), serverConfig: config };
  }
});
