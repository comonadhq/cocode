import { EnvironmentId, ServerConfig } from "@cocode/contracts";
import * as Schema from "effect/Schema";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";

const primaryId = EnvironmentId.make("primary");
const shownId = EnvironmentId.make("shown");
const state = vi.hoisted(() => ({ configs: new Map<EnvironmentId, ServerConfig>() }));

function managedConfig(environmentId: EnvironmentId) {
  return Schema.decodeSync(ServerConfig)({
    environment: {
      environmentId,
      label: "Managed",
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
    cwd: "/workspace",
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
    managedPolicy: {
      organization: "Example Corp",
      lockedSettings: [],
      limits: { clients: ["desktop", "local-browser"] },
    },
  });
}

vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  usePrimaryEnvironmentId: () => primaryId,
}));
vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  useServerConfigs: () => state.configs,
}));

import { AuthorizedClientsHeaderAction } from "./AuthorizedClientsSettings";

it.each([
  { managed: "the primary", policyOn: primaryId, locked: false },
  { managed: "the shown environment", policyOn: shownId, locked: true },
])(
  "locks Create link only by the policy of the environment the page shows, when $managed is managed",
  async ({ policyOn, locked }) => {
    state.configs = new Map([[policyOn, managedConfig(policyOn)]]);
    await using screen = await render(
      <AuthorizedClientsHeaderAction
        environmentId={shownId}
        onPairingLinkCreated={() => {}}
        clientSessions={null}
        isRevokingOtherClients={false}
        onRevokeOtherClients={() => {}}
        delegatableScopes={[]}
      />,
    );
    const createLink = screen.getByText("Create link").element();
    expect(createLink.closest("[inert]") !== null).toBe(locked);
  },
);
