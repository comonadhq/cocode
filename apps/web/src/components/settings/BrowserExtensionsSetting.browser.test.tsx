import { PrimaryConnectionTarget } from "@cocode/client-runtime/connection";
import {
  EnvironmentId,
  ServerConfig,
  type InstalledBrowserExtension,
  type StagedBrowserExtension,
} from "@cocode/contracts";
import { requirePresent } from "@cocode/shared/testing/requirePresent";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { ensureClientSettingsHydrated } from "../../hooks/useSettings";
import type { EnvironmentPresentation } from "../../state/environments";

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

const state = {
  config: baseConfig,
  extensions: [] as InstalledBrowserExtension[],
  listExtensions: vi.fn(),
  stageExtension: vi.fn(),
  installExtension: vi.fn(),
  setExtensionEnabled: vi.fn(),
  uninstallExtension: vi.fn(),
  updateExtension: vi.fn(),
  pickExtensionSource: vi.fn(),
};

const makeEnvironment = (): EnvironmentPresentation => ({
  environmentId,
  label: "Desk",
  displayUrl: "http://localhost:12345",
  relayManaged: false,
  pinned: false,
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
  serverConfig: state.config,
});

vi.mock(import("../../env"), async (original) => ({ ...(await original()), isElectron: true }));
vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  useEnvironments: () => ({
    isReady: true,
    networkStatus: "online" as const,
    environments: [makeEnvironment()],
    presentationById: new Map(),
  }),
  usePrimaryEnvironmentId: () => environmentId,
  usePrimaryEnvironment: () => makeEnvironment(),
  readEnvironment: () => makeEnvironment(),
}));
vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: () => true,
  useEnvironmentsWithScope: () => new Set([environmentId]),
}));
vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  useProjects: () => [],
  useServerConfigs: () => new Map([[environmentId, state.config]]),
}));
vi.mock(import("../preview/previewBridge"), () => ({
  previewBridge: {
    listExtensions: (...args: unknown[]) => state.listExtensions(...args),
    stageExtension: (...args: unknown[]) => state.stageExtension(...args),
    installExtension: (...args: unknown[]) => state.installExtension(...args),
    setExtensionEnabled: (...args: unknown[]) => state.setExtensionEnabled(...args),
    uninstallExtension: (...args: unknown[]) => state.uninstallExtension(...args),
    updateExtension: (...args: unknown[]) => state.updateExtension(...args),
    pickExtensionSource: (...args: unknown[]) => state.pickExtensionSource(...args),
  } as never,
}));

import { BrowserExtensionsSetting } from "./BrowserExtensionsSetting";
import { SettingsScopeProvider } from "./SettingsScopeContext";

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
  state.config = config;
  state.extensions = [];
  state.listExtensions.mockReset().mockImplementation(async () => ({
    extensions: [...state.extensions],
  }));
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
}

it("[control:b04-web-ui] stages, confirms permissions, toggles, approves permission-expanding updates, and removes an extension", async () => {
  setup();
  await ensureClientSettingsHydrated();
  await using screen = await render(
    <SettingsScopeProvider search={{ machine: environmentId }} onChange={() => {}}>
      <BrowserExtensionsSetting />
    </SettingsScopeProvider>,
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
  setup({
    ...baseConfig,
    managedPolicy: {
      organization: "Example Corp",
      lockedSettings: [],
      limits: { browserExtensions: false },
    },
  });
  await ensureClientSettingsHydrated();
  await using screen = await render(
    <SettingsScopeProvider search={{ machine: environmentId }} onChange={() => {}}>
      <BrowserExtensionsSetting />
    </SettingsScopeProvider>,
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
