import {
  AVAILABLE_CONNECTION_STATE,
  PrimaryConnectionTarget,
  type ConnectionCatalogEntry,
} from "@cocode/client-runtime/connection";
import { AuthAdministrativeClientScopes } from "@cocode/contracts/auth";
import { EnvironmentId, ProjectId } from "@cocode/contracts/baseSchemas";
import { COCODE_PROJECT_FILE_NAME } from "@cocode/contracts/cocodeProjectFile";
import type { DesktopBridge } from "@cocode/contracts/ipc";
import type { OrchestrationProjectShell } from "@cocode/contracts/orchestrationProject";
import { ServerConfig } from "@cocode/contracts/server";
import { type ClientSettings, DEFAULT_CLIENT_SETTINGS } from "@cocode/contracts/settings";
import { requirePresent } from "@cocode/shared/testing/requirePresent";
import { RegistryContext } from "@effect/atom-react";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

let storedClientSettings: ClientSettings = DEFAULT_CLIENT_SETTINGS;
Object.defineProperty(window, "desktopBridge", {
  configurable: true,
  writable: true,
  value: {
    getAppBranding: () => null,
    getLocalEnvironmentEnabled: () => true,
    getLocalEnvironmentBootstraps: () => [],
    getSystemLocale: () => null,
    getPreferredSystemLanguages: () => [],
    getWindowZoomFactor: () => 1,
    getClientPlatform: () => "linux",
    getClientSettings: async () => storedClientSettings,
    setClientSettings: async (next: ClientSettings) => {
      storedClientSettings = next;
    },
  } as unknown as DesktopBridge,
});

const [
  { render },
  { environmentCatalog },
  { connectionAtomRuntime },
  { ensureClientSettingsHydrated, persistClientSettingsPatch },
  { appAtomRegistry },
  { buildSidebarProjectSnapshots },
  { previewEnvironment },
  { serverEnvironment },
  { environmentSession },
  { environmentShell },
  { getProjectFileQueryAtom },
  { BrowserSettingsPanel },
  { SettingsScopeProvider },
] = await Promise.all([
  import("../../../test/render"),
  import("../../connection/catalog"),
  import("../../connection/runtime"),
  import("../../hooks/useSettings"),
  import("../../rpc/atomRegistry"),
  import("../../sidebarProjectGrouping"),
  import("../../state/preview"),
  import("../../state/server"),
  import("../../state/session"),
  import("../../state/shell"),
  import("../files/projectFilesQueryState"),
  import("./IntegrationsSettings"),
  import("./SettingsScopeContext"),
]);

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
const projectShell: OrchestrationProjectShell = {
  id: ProjectId.make("browser-project"),
  title: "Browser project",
  workspaceRoot: "/workspace/browser",
  repositoryIdentity: null,
  defaultModelSelection: null,
  scripts: [],
  createdAt: "2026-11-14T00:00:00.000Z",
  updatedAt: "2026-11-14T00:00:00.000Z",
};
const projects = [{ ...projectShell, environmentId }];

const group = requirePresent(
  buildSidebarProjectSnapshots({
    projects,
    settings: DEFAULT_CLIENT_SETTINGS,
    primaryEnvironmentId: environmentId,
    resolveEnvironmentLabel: () => "Desk",
  })[0],
);
const isInert = (element: Element) => element.closest("[inert]") !== null;

function setup(serverConfig: ServerConfig = config) {
  const stack = new DisposableStack();
  const target = new PrimaryConnectionTarget({
    environmentId,
    label: "Desk",
    httpBaseUrl: "http://localhost:12345",
    wsBaseUrl: "ws://localhost:12345/ws",
  });
  const entry: ConnectionCatalogEntry = { target, profile: Option.none(), enabled: true };
  const skip = { skipInitialRun: true } as const;
  const sessionAtom = environmentSession.sessionStateAtom(environmentId);
  const configAtom = serverEnvironment.configProjection({ environmentId, input: {} });
  const initialConfigAtom = environmentSession.initialConfigAtom(environmentId);
  const shellAtom = environmentShell.stateAtom(environmentId);
  const projectFileAtom = getProjectFileQueryAtom(
    environmentId,
    projectShell.workspaceRoot,
    COCODE_PROJECT_FILE_NAME,
  );
  const profilesAtom = previewEnvironment.listProfiles({ environmentId, input: {} });

  const registry = AtomRegistry.make({
    initialValues: [
      Atom.initialValue(connectionAtomRuntime, AsyncResult.success(Context.empty()) as never, skip),
      Atom.initialValue(
        environmentCatalog.catalogAtom,
        AsyncResult.success({ isReady: true, entries: new Map([[environmentId, entry]]) }),
        skip,
      ),
      Atom.initialValue(environmentCatalog.networkStatusAtom, AsyncResult.success("online"), skip),
      Atom.initialValue(
        environmentCatalog.stateAtom(environmentId),
        AsyncResult.success({ ...AVAILABLE_CONNECTION_STATE, desired: true, phase: "connected" }),
        skip,
      ),
      Atom.initialValue(
        configAtom,
        AsyncResult.success({
          config: serverConfig,
          latestEvent: { version: 1, type: "snapshot", config: serverConfig },
          source: "live",
        }),
        skip,
      ),
      Atom.initialValue(initialConfigAtom, AsyncResult.success(Option.some(serverConfig)), skip),
      Atom.initialValue(
        environmentSession.preparedConnectionAtom(environmentId),
        AsyncResult.success(Option.none()),
        skip,
      ),
      Atom.initialValue(
        environmentSession.transportSessionAtom(environmentId),
        AsyncResult.success(Option.none()),
        skip,
      ),
      Atom.initialValue(
        sessionAtom,
        AsyncResult.success({
          authenticated: true,
          scopes: [...AuthAdministrativeClientScopes],
          auth: serverConfig.auth,
          sessionMethod: "browser-session-cookie",
          expiresAt: DateTime.makeUnsafe("2099-01-01T00:00:00.000Z"),
        }),
        skip,
      ),
      Atom.initialValue(
        shellAtom,
        AsyncResult.success({
          status: "live",
          snapshot: Option.some({
            schemaVersion: 1,
            snapshotSequence: 1,
            projects: [projectShell],
            threads: [],
            archivedThreads: [],
          }),
          error: Option.none(),
          generation: 1,
          removedAt: new Map(),
        }),
        skip,
      ),
      Atom.initialValue(
        projectFileAtom,
        AsyncResult.success({
          exists: false,
          relativePath: COCODE_PROJECT_FILE_NAME,
          contents: "",
          truncated: false,
          byteLength: 0,
        }),
        skip,
      ),
      Atom.initialValue(profilesAtom, AsyncResult.initial(true), skip),
    ],
  });
  stack.defer(() => registry.dispose());
  stack.defer(registry.mount(sessionAtom));
  stack.defer(registry.mount(configAtom));
  stack.defer(registry.mount(initialConfigAtom));
  stack.defer(registry.mount(shellAtom));
  stack.defer(registry.mount(projectFileAtom));
  stack.defer(registry.mount(profilesAtom));
  stack.use(vi.spyOn(appAtomRegistry, "get").mockImplementation((atom) => registry.get(atom)));
  stack.use(
    vi.spyOn(appAtomRegistry, "set").mockImplementation((atom, value) => registry.set(atom, value)),
  );
  stack.use(
    vi.spyOn(appAtomRegistry, "update").mockImplementation((atom, f) => registry.update(atom, f)),
  );
  stack.use(
    vi.spyOn(appAtomRegistry, "refresh").mockImplementation((atom) => registry.refresh(atom)),
  );

  return { registry, [Symbol.dispose]: () => stack.dispose() };
}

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
    using fixture = setup();
    await ensureClientSettingsHydrated();
    await persistClientSettingsPatch(
      { browserProfiles: [{ id: "work", name: "Work", kind: "persistent" }] },
      async () => {},
    );
    await using screen = await render(
      <RegistryContext.Provider value={fixture.registry}>
        <SettingsScopeProvider search={search} onChange={() => {}}>
          <BrowserSettingsPanel />
        </SettingsScopeProvider>
      </RegistryContext.Provider>,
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
  using fixture = setup(staleConfig);
  await using screen = await render(
    <RegistryContext.Provider value={fixture.registry}>
      <SettingsScopeProvider search={{ project: group.projectKey }} onChange={() => {}}>
        <BrowserSettingsPanel />
      </SettingsScopeProvider>
    </RegistryContext.Provider>,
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
  {
    using fixture = setup(envWorkConfig);
    await using screen = await render(
      <RegistryContext.Provider value={fixture.registry}>
        <SettingsScopeProvider search={{ project: group.projectKey }} onChange={() => {}}>
          <BrowserSettingsPanel />
        </SettingsScopeProvider>
      </RegistryContext.Provider>,
      { router: "/settings/browser" },
    );

    const picker = screen.getByRole("combobox", { name: "Project browser profile" });
    await expect.element(picker).toHaveTextContent("Inherit (Work)");
  }

  const envStaleConfig: ServerConfig = {
    ...config,
    settings: { ...config.settings, projectBrowserProfileId: "deleted-env-profile" },
  };
  {
    using fixture = setup(envStaleConfig);
    await using screen = await render(
      <RegistryContext.Provider value={fixture.registry}>
        <SettingsScopeProvider search={{ project: group.projectKey }} onChange={() => {}}>
          <BrowserSettingsPanel />
        </SettingsScopeProvider>
      </RegistryContext.Provider>,
      { router: "/settings/browser" },
    );

    const picker = screen.getByRole("combobox", { name: "Project browser profile" });
    await expect.element(picker).toHaveTextContent("Inherit (Removed profile)");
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
  using fixture = setup(overriddenConfig);
  await using screen = await render(
    <RegistryContext.Provider value={fixture.registry}>
      <SettingsScopeProvider search={{ project: group.projectKey }} onChange={() => {}}>
        <BrowserSettingsPanel />
      </SettingsScopeProvider>
    </RegistryContext.Provider>,
    { router: "/settings/browser" },
  );

  await userEvent.click(
    screen.getByRole("button", {
      name: "Overridden for this project. Show where this value comes from",
    }),
  );
  await expect.element(page.getByText("Use default")).toBeVisible();
  await expect.element(page.getByText("profile-uuid-work")).not.toBeInTheDocument();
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
  using fixture = setup(remoteConfig);
  await using screen = await render(
    <RegistryContext.Provider value={fixture.registry}>
      <SettingsScopeProvider search={{ project: group.projectKey }} onChange={() => {}}>
        <BrowserSettingsPanel />
      </SettingsScopeProvider>
    </RegistryContext.Provider>,
    { router: "/settings/browser" },
  );

  await expect
    .element(
      screen.getByText(
        "The saved browser profile is no longer available. New tabs will fall back to Default until you pick another profile or reset.",
      ),
    )
    .not.toBeInTheDocument();
});
