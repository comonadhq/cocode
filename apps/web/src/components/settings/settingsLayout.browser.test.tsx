import {
  AVAILABLE_CONNECTION_STATE,
  PrimaryConnectionTarget,
  type ConnectionCatalogEntry,
} from "@cocode/client-runtime/connection";
import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId } from "@cocode/contracts/baseSchemas";
import type { ManagedPolicySummary } from "@cocode/contracts/managedPolicy";
import { ServerConfig } from "@cocode/contracts/server";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { environmentCatalog } from "../../connection/catalog";
import { serverEnvironment } from "../../state/server";
import { environmentSession } from "../../state/session";
import { SettingsRow } from "./settingsLayout";

const primaryId = EnvironmentId.make("primary");
const baseConfig = Schema.decodeSync(ServerConfig)({
  environment: {
    environmentId: primaryId,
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
  settings: {},
});

const primaryEntry: ConnectionCatalogEntry = {
  target: new PrimaryConnectionTarget({
    environmentId: primaryId,
    label: "Primary",
    httpBaseUrl: "http://localhost:12345",
    wsBaseUrl: "ws://localhost:12345/ws",
  }),
  profile: Option.none(),
  enabled: true,
};

function createRegistry(lockedSettings: ReadonlyArray<string> | null) {
  const policy: ManagedPolicySummary | undefined =
    lockedSettings === null ? undefined : { organization: "Example Corp", lockedSettings };
  const config: ServerConfig | null =
    policy === undefined ? null : { ...baseConfig, managedPolicy: policy };
  const skip = { skipInitialRun: true } as const;
  const registry = AtomRegistry.make({
    initialValues: [
      Atom.initialValue(
        environmentCatalog.catalogAtom,
        AsyncResult.success({ isReady: true, entries: new Map([[primaryId, primaryEntry]]) }),
        skip,
      ),
      Atom.initialValue(
        environmentCatalog.stateAtom(primaryId),
        AsyncResult.success({ ...AVAILABLE_CONNECTION_STATE, desired: true, phase: "connected" }),
        skip,
      ),
      Atom.initialValue(
        serverEnvironment.configProjection({ environmentId: primaryId, input: {} }),
        config === null
          ? AsyncResult.initial()
          : AsyncResult.success({
              config,
              latestEvent: { version: 1, type: "snapshot", config },
              source: "live",
            }),
        skip,
      ),
      Atom.initialValue(
        environmentSession.initialConfigAtom(primaryId),
        AsyncResult.success(Option.fromNullishOr(config)),
        skip,
      ),
      Atom.initialValue(
        environmentSession.sessionStateAtom(primaryId),
        AsyncResult.initial(),
        skip,
      ),
    ],
  });
  return { registry, [Symbol.dispose]: () => registry.dispose() };
}

it("[control:policy-web-locked-setting] shows a setting the policy locks inert with the reason and no reset", async () => {
  using fixture = createRegistry(["storageCleanup.browserArtifactsAfterDays"]);
  await using screen = await render(
    <RegistryContext.Provider value={fixture.registry}>
      <SettingsRow
        title="Delete old browser artifacts"
        managedPaths={["storageCleanup.browserArtifactsAfterDays"]}
        resetAction={<button type="button">Reset</button>}
        control={<button type="button">Change</button>}
      />
    </RegistryContext.Provider>,
  );
  expect(screen.getByText("Change").element().closest("[inert]")).not.toBeNull();
  await expect.element(screen.getByText("Reset")).not.toBeInTheDocument();
  await userEvent.keyboard("{Tab}");
  await expect.element(page.getByText("Managed by Example Corp.")).toBeVisible();
});

it("leaves an unmanaged control usable", async () => {
  using fixture = createRegistry(null);
  await using screen = await render(
    <RegistryContext.Provider value={fixture.registry}>
      <SettingsRow
        title="Delete old browser artifacts"
        managedPaths={["storageCleanup.browserArtifactsAfterDays"]}
        resetAction={<button type="button">Reset</button>}
        control={<button type="button">Change</button>}
      />
    </RegistryContext.Provider>,
  );
  await expect.element(screen.getByRole("button", { name: "Change" })).toBeEnabled();
  await expect.element(screen.getByRole("button", { name: "Reset" })).toBeVisible();
});
