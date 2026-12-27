import {
  AVAILABLE_CONNECTION_STATE,
  PrimaryConnectionTarget,
  type ConnectionCatalogEntry,
} from "@cocode/client-runtime/connection";
import { AuthAdministrativeClientScopes } from "@cocode/contracts/auth";
import { EnvironmentId } from "@cocode/contracts/baseSchemas";
import type {
  InstalledBrowserExtension,
  StagedBrowserExtension,
} from "@cocode/contracts/browserExtension";
import type { DesktopBridge } from "@cocode/contracts/ipc";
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

import "~/index.css";

const state = {
  extensions: [] as InstalledBrowserExtension[],
  suspended: false,
  nativeMessagingEnabled: false,
  listExtensions: vi.fn(),
  stageExtension: vi.fn(),
  installExtension: vi.fn(),
  setExtensionEnabled: vi.fn(),
  setExtensionsSuspended: vi.fn(),
  setNativeMessagingEnabled: vi.fn(),
  uninstallExtension: vi.fn(),
  updateExtension: vi.fn(),
  pickExtensionSource: vi.fn(),
};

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
    getClientPlatform: () => "darwin",
    getClientSettings: async () => storedClientSettings,
    setClientSettings: async (next: ClientSettings) => {
      storedClientSettings = next;
    },
    preview: {
      listExtensions: (...args: unknown[]) => state.listExtensions(...args),
      stageExtension: (...args: unknown[]) => state.stageExtension(...args),
      installExtension: (...args: unknown[]) => state.installExtension(...args),
      setExtensionEnabled: (...args: unknown[]) => state.setExtensionEnabled(...args),
      setExtensionsSuspended: (...args: unknown[]) => state.setExtensionsSuspended(...args),
      setExtensionsNativeMessaging: (...args: unknown[]) =>
        state.setNativeMessagingEnabled(...args),
      uninstallExtension: (...args: unknown[]) => state.uninstallExtension(...args),
      updateExtension: (...args: unknown[]) => state.updateExtension(...args),
      pickExtensionSource: (...args: unknown[]) => state.pickExtensionSource(...args),
      captureScreenshot: async () => ({
        kind: "screenshot",
        dataUrl: "",
        mimeType: "image/png",
        width: 1,
        height: 1,
      }),
      recording: {
        startScreencast: async () => undefined,
      },
    },
  } as unknown as DesktopBridge,
});

const [
  { render },
  { environmentCatalog },
  { connectionAtomRuntime },
  { ensureClientSettingsHydrated },
  { appAtomRegistry },
  { serverEnvironment },
  { environmentSession },
  { environmentShell },
  { BrowserExtensionsSetting },
  { SettingsScopeProvider },
] = await Promise.all([
  import("../../../test/render"),
  import("../../connection/catalog"),
  import("../../connection/runtime"),
  import("../../hooks/useSettings"),
  import("../../rpc/atomRegistry"),
  import("../../state/server"),
  import("../../state/session"),
  import("../../state/shell"),
  import("./BrowserExtensionsSetting"),
  import("./SettingsScopeContext"),
]);

const environmentId = EnvironmentId.make("ext-settings");
const baseConfig = Schema.decodeSync(ServerConfig)({
  environment: {
    environmentId,
    label: "Desk",
    platform: { os: "darwin", arch: "arm64" },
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
  cwd: "/workspace/ext",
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

const EXT_ID = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

const STAGED_V1: StagedBrowserExtension = {
  stagingToken: "token-v1",
  extensionId: EXT_ID,
  name: "React DevTools",
  version: "1.0.0",
  description: "Inspect React trees",
  sourceKind: "chrome-web-store",
  storeId: EXT_ID,
  artifactSha256: "a".repeat(64),
  permissions: ["storage"],
  optionalPermissions: [],
  hostPermissions: ["https://localhost/*"],
  expandedPermissions: ["storage"],
  expandedHostPermissions: ["https://localhost/*"],
  requiresConfirmation: true,
};

const INSTALLED_V1: InstalledBrowserExtension = {
  extensionId: EXT_ID,
  name: "React DevTools",
  version: "1.0.0",
  description: "Inspect React trees",
  manifestVersion: 3,
  sourceKind: "chrome-web-store",
  storeId: EXT_ID,
  artifactSha256: "a".repeat(64),
  installedAt: "2026-12-02T00:00:00.000Z",
  permissions: ["storage"],
  optionalPermissions: [],
  hostPermissions: ["https://localhost/*"],
  enabled: true,
};

function setup(config: ServerConfig = baseConfig) {
  const stack = new DisposableStack();
  state.extensions = [];
  state.suspended = false;
  state.nativeMessagingEnabled = false;
  state.listExtensions.mockReset().mockImplementation(async () => ({
    extensions: [...state.extensions],
    suspended: state.suspended,
    nativeMessagingEnabled: state.nativeMessagingEnabled,
  }));
  state.setExtensionsSuspended
    .mockReset()
    .mockImplementation(async (input: { readonly suspended: boolean }) => {
      state.suspended = input.suspended;
      return {
        profileId: "default",
        suspended: state.suspended,
        nativeMessagingEnabled: state.nativeMessagingEnabled,
        extensions: [...state.extensions],
      };
    });
  state.setNativeMessagingEnabled
    .mockReset()
    .mockImplementation(async (input: { readonly enabled: boolean }) => {
      state.nativeMessagingEnabled = input.enabled;
      return {
        profileId: "default",
        suspended: state.suspended,
        nativeMessagingEnabled: state.nativeMessagingEnabled,
        extensions: [...state.extensions],
      };
    });
  state.stageExtension.mockReset().mockResolvedValue(STAGED_V1);
  state.installExtension
    .mockReset()
    .mockImplementation(async (input: { readonly stagingToken: string }) => {
      if (input.stagingToken === "token-v2") {
        const updated: InstalledBrowserExtension = {
          ...requirePresent(state.extensions[0]),
          version: "2.0.0",
          permissions: ["storage", "tabs"],
        };
        state.extensions = [updated];
        return updated;
      }
      state.extensions = [INSTALLED_V1];
      return INSTALLED_V1;
    });
  state.setExtensionEnabled
    .mockReset()
    .mockImplementation(async (input: { readonly enabled: boolean }) => {
      const updated = { ...requirePresent(state.extensions[0]), enabled: input.enabled };
      state.extensions = [updated];
      return updated;
    });
  state.updateExtension.mockReset().mockResolvedValue({
    status: "confirmation-required",
    staged: {
      ...STAGED_V1,
      stagingToken: "token-v2",
      version: "2.0.0",
      permissions: ["storage", "tabs"],
      existingVersion: "1.0.0",
      expandedPermissions: ["tabs"],
      expandedHostPermissions: [],
      requiresConfirmation: true,
    },
  });
  state.uninstallExtension.mockReset().mockImplementation(async () => {
    state.extensions = [];
  });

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
          config,
          latestEvent: { version: 1, type: "snapshot", config },
          source: "live",
        }),
        skip,
      ),
      Atom.initialValue(initialConfigAtom, AsyncResult.success(Option.some(config)), skip),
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
          auth: config.auth,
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
            projects: [],
            threads: [],
            archivedThreads: [],
          }),
          error: Option.none(),
          generation: 1,
          removedAt: new Map(),
        }),
        skip,
      ),
    ],
  });
  stack.defer(() => registry.dispose());
  stack.defer(registry.mount(sessionAtom));
  stack.defer(registry.mount(configAtom));
  stack.defer(registry.mount(initialConfigAtom));
  stack.defer(registry.mount(shellAtom));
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

it("[control:b04-web-ui] stages, confirms permissions, toggles, approves permission-expanding updates, and removes an extension", async () => {
  using fixture = setup();
  await ensureClientSettingsHydrated();
  await using screen = await render(
    <RegistryContext.Provider value={fixture.registry}>
      <SettingsScopeProvider search={{ machine: environmentId }} onChange={() => {}}>
        <BrowserExtensionsSetting />
      </SettingsScopeProvider>
    </RegistryContext.Provider>,
    { router: "/settings/browser" },
  );

  await expect.element(screen.getByText("No extensions installed in Default.")).toBeVisible();

  await userEvent.type(
    screen.getByRole("textbox", { name: "Chrome Web Store URL or ID" }),
    `https://chromewebstore.google.com/detail/react-devtools/${EXT_ID}`,
  );
  await userEvent.click(screen.getByRole("button", { name: "Review & install" }));

  await expect.element(page.getByText("Install React DevTools?")).toBeVisible();
  await expect.element(page.getByText("storage")).toBeVisible();
  await expect.element(page.getByText("https://localhost/*")).toBeVisible();

  state.installExtension.mockRejectedValueOnce(new Error("Extension confirmation expired."));
  await userEvent.click(page.getByRole("button", { name: "Install extension" }));
  await expect
    .element(page.getByRole("alertdialog").getByText("Extension confirmation expired."))
    .toBeVisible();

  await userEvent.click(page.getByRole("button", { name: "Install extension" }));
  await expect.element(screen.getByText("React DevTools")).toBeVisible();
  expect(state.installExtension).toHaveBeenCalledWith({
    environmentId,
    profileId: "default",
    stagingToken: "token-v1",
  });

  await userEvent.click(screen.getByRole("switch", { name: "Enable React DevTools" }));
  expect(state.setExtensionEnabled).toHaveBeenCalledWith({
    environmentId,
    profileId: "default",
    extensionId: EXT_ID,
    enabled: false,
  });

  await userEvent.click(screen.getByRole("button", { name: "Check updates for React DevTools" }));
  await expect.element(page.getByText("New permissions requested")).toBeVisible();
  await expect.element(page.getByText("tabs").first()).toBeVisible();
  await userEvent.click(page.getByRole("button", { name: "Approve & update" }));
  await expect.element(screen.getByText("v2.0.0")).toBeVisible();
  expect(state.installExtension).toHaveBeenLastCalledWith({
    environmentId,
    profileId: "default",
    stagingToken: "token-v2",
  });

  await userEvent.click(screen.getByRole("button", { name: "Remove React DevTools" }));
  await expect.element(screen.getByText("No extensions installed in Default.")).toBeVisible();
});

it("disables extension installation and shows the managed policy reason when denied", async () => {
  using fixture = setup({
    ...baseConfig,
    managedPolicy: {
      organization: "Example Corp",
      lockedSettings: [],
      limits: { browserExtensions: false },
    },
  });
  await ensureClientSettingsHydrated();
  await using screen = await render(
    <RegistryContext.Provider value={fixture.registry}>
      <SettingsScopeProvider search={{ machine: environmentId }} onChange={() => {}}>
        <BrowserExtensionsSetting />
      </SettingsScopeProvider>
    </RegistryContext.Provider>,
    { router: "/settings/browser" },
  );

  await expect
    .element(
      screen.getByText(
        "Example Corp's policy does not allow installing or running browser extensions.",
      ),
    )
    .toBeVisible();
  await expect
    .element(screen.getByRole("textbox", { name: "Chrome Web Store URL or ID" }))
    .toBeDisabled();
  await expect.element(screen.getByRole("button", { name: "Add CRX / ZIP" })).toBeDisabled();
  await expect.element(screen.getByRole("button", { name: "Load unpacked" })).toBeDisabled();
});

it("supports per-profile Hard Stop / Resume and opt-in Desktop Native Messaging with policy locking", async () => {
  using fixture = setup();
  state.extensions = [INSTALLED_V1];
  await ensureClientSettingsHydrated();
  await using screen = await render(
    <RegistryContext.Provider value={fixture.registry}>
      <SettingsScopeProvider search={{ machine: environmentId }} onChange={() => {}}>
        <BrowserExtensionsSetting />
      </SettingsScopeProvider>
    </RegistryContext.Provider>,
    { router: "/settings/browser" },
  );

  await expect.element(screen.getByText("React DevTools")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Hard Stop all extensions" }));
  expect(state.setExtensionsSuspended).toHaveBeenCalledWith({
    environmentId,
    profileId: "default",
    suspended: true,
  });
  await expect
    .element(screen.getByText("All extensions are Hard Stopped in Default."))
    .toBeVisible();

  await userEvent.click(screen.getByRole("button", { name: "Resume extensions" }));
  expect(state.setExtensionsSuspended).toHaveBeenLastCalledWith({
    environmentId,
    profileId: "default",
    suspended: false,
  });

  const nativeSwitch = screen.getByRole("switch", {
    name: "Enable native messaging for Default",
  });
  await userEvent.click(nativeSwitch);
  expect(state.setNativeMessagingEnabled).toHaveBeenCalledWith({
    environmentId,
    profileId: "default",
    enabled: true,
  });
});

it("locks Desktop Native Messaging when managed policy denies browserExtensionNativeMessaging", async () => {
  using fixture = setup({
    ...baseConfig,
    managedPolicy: {
      organization: "Example Corp",
      lockedSettings: [],
      limits: { browserExtensionNativeMessaging: false },
    },
  });
  await ensureClientSettingsHydrated();
  await using screen = await render(
    <RegistryContext.Provider value={fixture.registry}>
      <SettingsScopeProvider search={{ machine: environmentId }} onChange={() => {}}>
        <BrowserExtensionsSetting />
      </SettingsScopeProvider>
    </RegistryContext.Provider>,
    { router: "/settings/browser" },
  );

  await expect
    .element(screen.getByRole("switch", { name: "Enable native messaging for Default" }))
    .toBeDisabled();
});
