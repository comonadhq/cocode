import { AuthStandardClientScopes, EnvironmentId, ServerConfig } from "@cocode/contracts";
import * as Schema from "effect/Schema";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";

const primaryId = EnvironmentId.make("primary");
const shownId = EnvironmentId.make("shown");
const state = vi.hoisted(() => ({
  configs: new Map<EnvironmentId, ServerConfig>(),
  createPairingCredential: vi.fn(),
}));

const decodeServerConfig = Schema.decodeSync(ServerConfig);

function managedConfig(environmentId: EnvironmentId) {
  return decodeServerConfig({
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
vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: (() => state.createPairingCredential) as never,
}));
vi.mock(import("~/state/session"), async (original) => ({
  ...(await original()),
  readEnvironmentScope: (() => true) as never,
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

it("creates the link when Enter is pressed in the client label field", async () => {
  state.configs = new Map();
  state.createPairingCredential.mockReset();
  state.createPairingCredential.mockReturnValue(new Promise(() => {}));
  await using screen = await render(
    <AuthorizedClientsHeaderAction
      environmentId={primaryId}
      onPairingLinkCreated={() => {}}
      clientSessions={null}
      isRevokingOtherClients={false}
      onRevokeOtherClients={() => {}}
      delegatableScopes={[...AuthStandardClientScopes]}
    />,
  );
  await screen.getByRole("button", { name: "Create link" }).click();
  const label = screen.getByPlaceholder("e.g. Living room iPad");
  await expect.element(label).toHaveFocus();
  await userEvent.keyboard("iPad{Enter}");

  await vi.waitFor(() => expect(state.createPairingCredential).toHaveBeenCalledTimes(1));
  expect(state.createPairingCredential).toHaveBeenCalledWith(
    expect.objectContaining({ input: expect.objectContaining({ label: "iPad" }) }),
  );
});
