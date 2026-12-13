import { AuthStandardClientScopes, EnvironmentId, ServerConfig } from "@cocode/contracts";
import * as Schema from "effect/Schema";
import { describe, expect, it, vi } from "vite-plus/test";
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

import { AuthorizedClientsHeaderAction, PairingClientsList } from "./AuthorizedClientsSettings";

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

describe("PairingClientsList", () => {
  const pairingLink = {
    id: "link-1",
    scopes: [...AuthStandardClientScopes],
    subject: "subject",
    createdAt: "2026-01-01T00:00:00.000Z",
    expiresAt: "2999-01-01T00:00:00.000Z",
  };

  const list = (options: { endpointUrl: string | null; shareOpen: boolean }) => (
    <PairingClientsList
      servedByEnvironment={false}
      endpointUrl={options.endpointUrl}
      endpoints={[]}
      defaultEndpointKey={null}
      isLoading={false}
      pairingLinks={[pairingLink]}
      createdPairingCredentials={new Map([[pairingLink.id, "PAIRCODE"]])}
      sharedPairingLinkId={options.shareOpen ? pairingLink.id : null}
      clientSessions={[]}
      revokingPairingLinkId={null}
      revokingClientSessionId={null}
      onRevokePairingLink={() => {}}
      onRevokeClientSession={() => {}}
      canRevoke
    />
  );

  it("[control:sync-fix-52945] confirms a copied pairing code on the button", async () => {
    using write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    await using screen = await render(list({ endpointUrl: null, shareOpen: false }));

    await screen.getByRole("button", { name: "Copy code" }).click();

    expect(screen.getByRole("button", { name: "Copied" }).elements()).toHaveLength(1);
    expect(write).toHaveBeenCalledWith("PAIRCODE");
  });

  it("[control:sync-fix-52945-url] confirms only the button whose value was copied", async () => {
    using _write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    await using screen = await render(
      list({
        endpointUrl: "http://192.168.1.5:3773",
        shareOpen: true,
      }),
    );

    await screen.getByRole("button", { name: "Copy link" }).click();

    expect(screen.getByRole("button", { name: "Copied" }).elements()).toHaveLength(1);
    await expect.element(screen.getByRole("button", { name: "Copy code only" })).toBeVisible();
  });
});
