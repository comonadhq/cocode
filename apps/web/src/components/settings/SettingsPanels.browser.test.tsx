import {
  AVAILABLE_CONNECTION_STATE,
  PrimaryConnectionTarget,
  type ConnectionCatalogEntry,
} from "@cocode/client-runtime/connection";
import { AuthSettingsWriteScope, AuthStandardClientScopes } from "@cocode/contracts/auth";
import { EnvironmentId } from "@cocode/contracts/baseSchemas";
import { ServerConfig } from "@cocode/contracts/server";
import {
  type ServerSettingsPatch,
  DEFAULT_CLIENT_SETTINGS,
  DEFAULT_UNIFIED_SETTINGS,
} from "@cocode/contracts/settings";
import { RegistryContext } from "@effect/atom-react";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { environmentCatalog } from "../../connection/catalog";
import { connectionAtomRuntime } from "../../connection/runtime";
import { __setClientSettingsForTests } from "../../hooks/useSettings";
import { ensureLocalApi } from "../../localApi";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { serverEnvironment } from "../../state/server";
import { environmentSession } from "../../state/session";
import { environmentShell } from "../../state/shell";
import { SettingsScopeProvider } from "./SettingsScopeContext";
import { ThreadsSettingsPanel, useSettingsRestore } from "./SettingsPanels";

const environmentId = EnvironmentId.make("primary");
const baseConfig = Schema.decodeSync(ServerConfig)({
  environment: {
    environmentId,
    label: "Primary",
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
  cwd: "/workspace/primary",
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
  settings: {
    enableAgentBrowserAccess: false,
    defaultThreadEnvMode: "worktree",
  },
  managedPolicy: {
    organization: "Example Corp",
    lockedSettings: ["enableAgentBrowserAccess"],
  },
});

function setup() {
  const stack = new DisposableStack();
  __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);

  const target = new PrimaryConnectionTarget({
    environmentId,
    label: "Primary",
    httpBaseUrl: "http://localhost:12345",
    wsBaseUrl: "ws://localhost:12345/ws",
  });
  const entry: ConnectionCatalogEntry = { target, profile: Option.none(), enabled: true };
  const skip = { skipInitialRun: true } as const;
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
        serverEnvironment.configProjection({ environmentId, input: {} }),
        AsyncResult.success({
          config: baseConfig,
          latestEvent: { version: 1, type: "snapshot", config: baseConfig },
          source: "live",
        }),
        skip,
      ),
      Atom.initialValue(
        environmentSession.initialConfigAtom(environmentId),
        AsyncResult.success(Option.some(baseConfig)),
        skip,
      ),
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
        environmentSession.sessionStateAtom(environmentId),
        AsyncResult.success({
          authenticated: true,
          scopes: [...AuthStandardClientScopes, AuthSettingsWriteScope],
          auth: baseConfig.auth,
          sessionMethod: "browser-session-cookie",
          expiresAt: DateTime.makeUnsafe("2099-01-01T00:00:00.000Z"),
        }),
        skip,
      ),
      Atom.initialValue(
        environmentShell.stateAtom(environmentId),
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
  stack.defer(registry.mount(environmentSession.sessionStateAtom(environmentId)));
  stack.use(vi.spyOn(appAtomRegistry, "get").mockImplementation((atom) => registry.get(atom)));
  stack.use(
    vi.spyOn(appAtomRegistry, "update").mockImplementation((atom, f) => registry.update(atom, f)),
  );

  const confirm = stack.use(vi.spyOn(ensureLocalApi().dialogs, "confirm").mockResolvedValue(true));
  const patches: Array<ServerSettingsPatch> = [];
  const update = stack.use(
    vi.spyOn(serverEnvironment.updateSettings, "run").mockImplementation((_reg, req) =>
      Effect.sync(() => {
        patches.push(req.input.patch);
        return baseConfig.settings;
      }),
    ),
  );

  return { registry, confirm, update, patches, [Symbol.dispose]: () => stack.dispose() };
}

function RestoreDefaults() {
  const { restoreDefaults } = useSettingsRestore();
  return (
    <button type="button" onClick={() => void restoreDefaults()}>
      Restore
    </button>
  );
}

it("restores only the settings the policy leaves open", async () => {
  using fixture = setup();
  await using screen = await render(
    <RegistryContext.Provider value={fixture.registry}>
      <SettingsScopeProvider search={{}} onChange={() => {}}>
        <RestoreDefaults />
      </SettingsScopeProvider>
    </RegistryContext.Provider>,
  );
  await userEvent.click(screen.getByRole("button", { name: "Restore" }));
  await vi.waitFor(() => expect(fixture.update).toHaveBeenCalledTimes(1));
  expect(fixture.confirm.mock.calls[0]?.[0]).toBe(
    "Restore default settings?\nThis will reset: New thread mode.",
  );
  const patch = fixture.patches[0];
  expect(patch).not.toHaveProperty("enableAgentBrowserAccess");
  expect(patch).toHaveProperty(
    "defaultThreadEnvMode",
    DEFAULT_UNIFIED_SETTINGS.defaultThreadEnvMode,
  );
});

it("[control:sync-fix-50397] keeps the auto-settle draft open through IME Enter and Escape", async () => {
  using fixture = setup();
  const dismiss = vi.fn();
  await using screen = await render(
    <RegistryContext.Provider value={fixture.registry}>
      <SettingsScopeProvider search={{}} onChange={() => {}}>
        <div
          onKeyDown={(event) => {
            if (event.key === "Escape") dismiss();
          }}
        >
          <ThreadsSettingsPanel />
        </div>
      </SettingsScopeProvider>
    </RegistryContext.Provider>,
  );
  const days = screen.getByLabelText("Days of inactivity before auto-settle");
  await days.fill("14");
  await expect.element(days).toHaveFocus();
  await expect.element(days).toHaveValue(14);
  for (const modifier of [{ keyCode: 229 }, { isComposing: true }]) {
    for (const key of ["Enter", "Escape"]) {
      days
        .element()
        .dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, ...modifier }));
    }
  }
  expect(fixture.update).not.toHaveBeenCalled();
  expect(dismiss).not.toHaveBeenCalled();
  await expect.element(days).toHaveValue(14);
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(fixture.patches).toEqual([{ sidebarAutoSettleAfterDays: 14 }]));
});
