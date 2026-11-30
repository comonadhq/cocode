import { RegistryContext } from "@effect/atom-react";
import {
  BearerConnectionProfile,
  BearerConnectionTarget,
  type ConnectionRoute,
} from "@cocode/client-runtime/connection";
import { Discovery, setManagedRelaySession } from "@cocode/client-runtime/relay";
import {
  AuthAccessReadScope,
  AuthAccessWriteScope,
  AuthSessionId,
  EnvironmentId,
  type AuthCreateMcpPatInput,
  type AuthCreateMcpPatResult,
  type AuthEnvironmentScope,
  type AuthMcpClient,
  type AuthMcpClientList,
} from "@cocode/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import type { RelayMcpClientEnvironmentSnapshot } from "@cocode/contracts/relay";
import type { ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

const fake = vi.hoisted(() => ({
  listsAgents: true,
  connectedOverLan: false,
  scopes: new Set<string>(),
  revoked: new Array<readonly [string, string]>(),
  created: new Array<readonly [string, unknown]>(),
  relayLabels: new Map<string, string>(),
  opened: new Array<string>(),
  appLaunchFails: false,
  nowSecond: Date.parse("2026-10-31T12:00:00.000Z"),
  mintApprovalCode: vi.fn(),
}));

function setup(input: {
  readonly listsAgents: boolean;
  readonly scopes: ReadonlyArray<AuthEnvironmentScope>;
  readonly connectedOverLan?: boolean;
  readonly mirror?: ReadonlyArray<RelayMcpClientEnvironmentSnapshot>;
  readonly relayLabels?: ReadonlyMap<string, string>;
}) {
  fake.listsAgents = input.listsAgents;
  fake.connectedOverLan = input.connectedOverLan ?? false;
  fake.scopes = new Set(input.scopes);
  fake.revoked = [];
  fake.created = [];
  fake.relayLabels = new Map(input.relayLabels);
  fake.opened = [];
  fake.appLaunchFails = false;
  fake.nowSecond = Date.parse("2026-10-31T12:00:00.000Z");
  fake.mintApprovalCode.mockReset().mockResolvedValue(
    Result.succeed({
      id: "approval-1",
      credential: "SUPERVISED-ABCDEFGHJKLM",
      access: "approval-required",
      expiresAt: DateTime.makeUnsafe("2026-10-31T12:10:00.000Z"),
    }),
  );
  const registry = AtomRegistry.make();
  if (input.mirror !== undefined) {
    setManagedRelaySession(registry, {
      accountId: "account-1",
      readClerkToken: () => Promise.resolve("supabase-token"),
    });
    registry.set(mirrorAtom, AsyncResult.success(input.mirror));
  }
  return {
    registry,
    [Symbol.dispose]: () => registry.dispose(),
  };
}

vi.mock("../../../state/environments", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../state/environments")>()),
  useEnvironments: () => ({
    isReady: true,
    environments: fake.listsAgents ? CURRENT_ENVIRONMENTS : OLD_ENVIRONMENTS,
  }),
  usePrimaryEnvironmentId: () => null,
  useRelayEnvironmentDiscovery: () => relayDiscovery(fake.relayLabels),
}));
vi.mock("../../../state/session", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../state/session")>()),
  usePreparedConnection: () =>
    fake.connectedOverLan ? Option.some({ target: DESK_LAN.target }) : Option.none(),
  useEnvironmentScope: (_environmentId: EnvironmentId | null, scope: AuthEnvironmentScope) =>
    fake.scopes.has(scope),
}));
vi.mock("../../../hooks/useNowMinute", () => ({ useNowMinute: () => "2026-10-31T12:00" }));
vi.mock("../../../hooks/useNowSecond", () => ({ useNowSecond: () => fake.nowSecond }));
vi.mock("../../../state/peerPairingCode", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../state/peerPairingCode")>()),
  mintMcpApprovalCodeOn: (...args: ReadonlyArray<unknown>) => fake.mintApprovalCode(...args),
}));
vi.mock("../../../env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../env")>()),
  isElectron: true,
}));
vi.mock("../../../localApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../localApi")>()),
  readLocalApi: () => ({
    shell: {
      openExternal: async (url: string) => {
        fake.opened.push(url);
        if (fake.appLaunchFails && url.startsWith("grokbot:")) throw new Error("App not installed");
      },
    },
  }),
}));
vi.mock("../../../state/mcpClients", () => ({
  mcpClientsMirror: () => mirrorAtom,
  mcpClientEnvironment: {
    list: () => agentsAtom,
    revoke: {
      label: "revoke outside agent",
      run: (
        registry: AtomRegistry.AtomRegistry,
        target: { readonly environmentId: EnvironmentId; readonly input: AuthSessionId },
      ) => revokeOnEnvironment(registry, target),
    },
    createToken: {
      label: "create access token",
      run: (
        _registry: AtomRegistry.AtomRegistry,
        target: { readonly environmentId: EnvironmentId; readonly input: AuthCreateMcpPatInput },
      ) => createTokenOnEnvironment(target),
    },
  },
}));
vi.mock("../useSettingsProjectGroups", () => ({ useSettingsProjectGroups: () => [] }));

import "~/index.css";
import { render } from "../../../../test/render";
import { ConfirmDialogHost } from "../../ConfirmDialogHost";
import { SettingsScopeProvider } from "../SettingsScopeContext";
import { OutsideAgentsSettings } from "./OutsideAgentsSettings";

function direct(environmentId: string, label: string, httpBaseUrl: string): ConnectionRoute {
  const id = EnvironmentId.make(environmentId);
  return {
    target: new BearerConnectionTarget({ environmentId: id, label, connectionId: httpBaseUrl }),
    profile: Option.some(
      new BearerConnectionProfile({
        connectionId: httpBaseUrl,
        environmentId: id,
        label,
        httpBaseUrl,
        wsBaseUrl: httpBaseUrl.replace(/^http/, "ws"),
      }),
    ),
  };
}

const LAPTOP = direct("laptop", "Laptop", "https://laptop.example.com/");
const DESK_PUBLIC = direct("desk", "Desk", "https://desk.example.com/");
const DESK_LAN = direct("desk", "Desk", "http://192.168.1.10:3773/");

function environments(capabilities: {
  readonly mcpClients?: boolean;
  readonly mcpHostedApproval?: boolean;
  readonly mcpApprovalCodes?: boolean;
}) {
  return [
    {
      environmentId: EnvironmentId.make("laptop"),
      label: "Laptop",
      displayUrl: "https://laptop.example.com/",
      relayManaged: false,
      entry: { ...LAPTOP, enabled: true },
      connection: { phase: "available", error: null, traceId: null },
      serverConfig: null,
    },
    {
      environmentId: EnvironmentId.make("desk"),
      label: "Desk",
      displayUrl: "https://desk.example.com/",
      relayManaged: false,
      entry: { ...DESK_PUBLIC, alternateRoutes: [DESK_LAN], enabled: true },
      connection: { phase: "connected", error: null, traceId: null },
      serverConfig: { environment: { platform: { os: "linux" }, capabilities }, settings: {} },
    },
  ];
}

const OLD_ENVIRONMENTS = environments({});
const CURRENT_ENVIRONMENTS = environments({
  mcpClients: true,
  mcpHostedApproval: true,
  mcpApprovalCodes: true,
});

function agent(
  sessionId: string,
  label: string,
  credential: AuthMcpClient["credential"],
  access: AuthMcpClient["access"],
): AuthMcpClient {
  return {
    sessionId: AuthSessionId.make(sessionId),
    label,
    credential,
    access,
    redirectHost: "127.0.0.1",
    issuedAt: DateTime.makeUnsafe("2026-10-01T00:00:00.000Z"),
    expiresAt: DateTime.makeUnsafe("2026-12-30T00:00:00.000Z"),
    lastUsedAt: null,
  };
}

function relayDiscovery(labels: ReadonlyMap<string, string>) {
  return {
    ...Discovery.EMPTY_RELAY_ENVIRONMENT_DISCOVERY_STATE,
    listed: true,
    environments: new Map(
      Array.from(labels, ([environmentId, label]) => [
        environmentId,
        {
          environment: {
            environmentId: EnvironmentId.make(environmentId),
            label,
            endpoint: {
              httpBaseUrl: `https://${environmentId}.relay.example.com/`,
              wsBaseUrl: `wss://${environmentId}.relay.example.com/`,
              providerKind: "cloudflare_tunnel" as const,
            },
            linkedAt: "2026-10-01T00:00:00.000Z",
          },
          availability: "offline" as const,
          status: Option.none(),
          error: Option.none(),
        },
      ]),
    ),
  };
}

const mirrorAtom = Atom.make(
  AsyncResult.success<ReadonlyArray<RelayMcpClientEnvironmentSnapshot>>([]),
);

function sent(
  environmentId: string,
  clients: ReadonlyArray<AuthMcpClient>,
): RelayMcpClientEnvironmentSnapshot {
  return {
    environmentId: EnvironmentId.make(environmentId),
    receivedAt: DateTime.makeUnsafe("2026-10-31T09:00:00.000Z"),
    clients,
  };
}

const agentsAtom = Atom.make(
  AsyncResult.success<AuthMcpClientList>({
    clients: [
      agent("claude-supervised", "Claude Code", "oauth", "approval-required"),
      agent("codex-token", "Codex", "personal-access-token", "read-only"),
      agent("claude-read", "Claude Code", "oauth", "read-only"),
    ],
  }),
);

function revokeOnEnvironment(
  registry: AtomRegistry.AtomRegistry,
  {
    environmentId,
    input,
  }: { readonly environmentId: EnvironmentId; readonly input: AuthSessionId },
): Effect.Effect<boolean> {
  fake.revoked.push([environmentId, input]);
  const listed = AsyncResult.getOrElse(registry.get(agentsAtom), () => ({ clients: [] }));
  registry.set(
    agentsAtom,
    AsyncResult.success({ clients: listed.clients.filter(({ sessionId }) => sessionId !== input) }),
  );
  return Effect.succeed(true);
}

const TOKEN = "cocode_pat_eyJzaWQiOiJjaS10b2tlbiJ9.c2lnbmF0dXJl";

function createTokenOnEnvironment({
  environmentId,
  input,
}: {
  readonly environmentId: EnvironmentId;
  readonly input: AuthCreateMcpPatInput;
}): Effect.Effect<AuthCreateMcpPatResult> {
  fake.created.push([environmentId, input]);
  return Effect.succeed({
    token: Redacted.make(TOKEN),
    client: agent("ci-token", input.label, "personal-access-token", input.access),
  });
}

const tokenCount = (text: string | null) => (text ?? "").split(TOKEN).length - 1;

function outsideAgentsPage(registry: AtomRegistry.AtomRegistry): ReactNode {
  return (
    <RegistryContext.Provider value={registry}>
      <ConfirmDialogHost />
      <SettingsScopeProvider search={{}} singleEnvironment onChange={() => undefined}>
        <OutsideAgentsSettings />
      </SettingsScopeProvider>
    </RegistryContext.Provider>
  );
}

it("[control:int-mcp-handoff-url] guides agents to the first connected environment and warns about its http route", async () => {
  using environment = setup({ listsAgents: false, scopes: [] });
  await using screen = await render(outsideAgentsPage(environment.registry));

  const mcpUrl = screen.getByRole("group", { name: "MCP URL" });
  await expect.element(mcpUrl).toBeVisible();
  expect(mcpUrl.element().textContent).toBe("https://desk.example.com/mcp");
  const routes = screen.getByRole("list", { name: "Routes" }).getByRole("listitem");
  await expect
    .element(routes.filter({ hasText: "http://192.168.1.10:3773/mcp" }).getByRole("alert"))
    .toHaveTextContent(
      "Plain http. Agents find the server here but cannot finish signing in. Use an https route or CoCode Connect.",
    );
  expect(
    routes.filter({ hasText: "https://desk.example.com/mcp" }).getByRole("alert").elements(),
  ).toHaveLength(0);
  await screen.getByRole("button", { name: "Open in Claude", exact: true }).click();
  const [opened] = fake.opened;
  expect(opened).toBeDefined();
  const connector = new URL(opened ?? "");
  expect(connector.origin).toBe("https://claude.ai");
  expect(connector.searchParams.get("connectorName")).toBe("CoCode");
  expect(connector.searchParams.get("connectorUrl")).toBe("https://desk.example.com/mcp");
});

it("[control:int-mcp-handoff-copy] opens ChatGPT only after copying the selected environment URL", async () => {
  using environment = setup({ listsAgents: true, scopes: [] });
  await using screen = await render(outsideAgentsPage(environment.registry));
  const completeCopy = vi.fn<() => void>();
  const copied = new Promise<void>((resolve) => completeCopy.mockImplementation(resolve));
  using clipboard = vi.spyOn(navigator.clipboard, "writeText").mockReturnValue(copied);
  await screen.getByRole("button", { name: "Copy URL and open ChatGPT" }).click();
  expect(clipboard).toHaveBeenCalledWith("https://desk.example.com/mcp");
  expect(fake.opened).toEqual([]);
  completeCopy();
  await vi.waitFor(() => expect(fake.opened).toEqual(["https://chatgpt.com/plugins"]));
});

it("uses the public route for hosted apps while this client uses a private route", async () => {
  using environment = setup({ listsAgents: true, scopes: [], connectedOverLan: true });
  await using screen = await render(outsideAgentsPage(environment.registry));
  await expect
    .element(screen.getByRole("group", { name: "MCP URL" }))
    .toHaveTextContent("http://192.168.1.10:3773/mcp");
  await screen.getByRole("button", { name: "Open in Claude", exact: true }).click();
  const connector = new URL(fake.opened[0] ?? "");
  expect(connector.searchParams.get("connectorUrl")).toBe("https://desk.example.com/mcp");
});

it("copies the Grok Bot prompt and opens its download page when the desktop app is absent", async () => {
  using environment = setup({ listsAgents: true, scopes: [] });
  await using screen = await render(outsideAgentsPage(environment.registry));
  fake.appLaunchFails = true;
  using clipboard = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
  await screen.getByRole("button", { name: "Copy message and open Grok Bot" }).click();
  const message = "Add the MCP server https://desk.example.com/mcp and connect it.";
  expect(clipboard).toHaveBeenCalledWith(message);
  await vi.waitFor(() =>
    expect(fake.opened).toEqual([
      `grokbot://app/v1/prompt?text=${encodeURIComponent(message)}`,
      "https://x.ai/bot",
    ]),
  );
});

it("[control:int-mcp-handoff-failure] keeps manual setup available when copying an app message fails", async () => {
  using environment = setup({ listsAgents: true, scopes: [] });
  await using screen = await render(outsideAgentsPage(environment.registry));
  using clipboard = vi
    .spyOn(navigator.clipboard, "writeText")
    .mockRejectedValue(new Error("Clipboard denied"));
  await screen.getByRole("button", { name: "Copy message and open Muse" }).click();
  expect(clipboard).toHaveBeenCalledWith(
    "Create a custom connector for the MCP server https://desk.example.com/mcp.",
  );
  await expect
    .element(screen.getByRole("alert").filter({ hasText: "Failed to copy" }))
    .toHaveTextContent(
      "Failed to copy Muse setup to the clipboard. Use the setup instructions below.",
    );
  await expect.element(screen.getByRole("group", { name: "Muse server URL" })).toBeVisible();
  expect(fake.opened).toEqual([]);
});

it("keeps the guide and asks for an update on an environment that cannot list its agents", async () => {
  using environment = setup({
    listsAgents: false,
    scopes: [AuthAccessReadScope, AuthAccessWriteScope],
  });
  await using screen = await render(outsideAgentsPage(environment.registry));

  await expect.element(screen.getByRole("group", { name: "MCP URL" })).toBeVisible();
  await expect
    .element(
      screen
        .getByRole("group", { name: "Desk" })
        .getByText(
          "Update CoCode on this environment. This version cannot list its outside agents.",
        ),
    )
    .toBeVisible();
  expect(screen.getByRole("button", { name: "Revoke" }).elements()).toHaveLength(0);
  await expect.element(screen.getByRole("button", { name: "Create access token" })).toBeDisabled();
});

it("revokes one sign-in and keeps the other sign-ins of that agent", async () => {
  using environment = setup({
    listsAgents: true,
    scopes: [AuthAccessReadScope, AuthAccessWriteScope],
  });
  await using screen = await render(outsideAgentsPage(environment.registry));

  const claude = screen.getByRole("list", { name: "Claude Code sign-ins" }).getByRole("listitem");
  await expect.element(claude.first()).toBeVisible();
  expect(claude.elements()).toHaveLength(2);
  await claude.filter({ hasText: "Read only" }).getByRole("button", { name: "Revoke" }).click();
  const confirm = page.getByRole("alertdialog");
  await expect
    .element(
      confirm.getByText(
        "Stops this agent from making new requests now. Threads it already started keep running.",
      ),
    )
    .toBeVisible();
  await confirm.getByRole("button", { name: "Confirm" }).click();

  await expect.element(claude.filter({ hasText: "Read only" })).not.toBeInTheDocument();
  expect(claude.elements().map((row) => row.textContent)).toEqual([
    expect.stringContaining("OAuth · Supervised"),
  ]);
  expect(
    screen.getByRole("list", { name: "Codex sign-ins" }).getByRole("listitem").elements(),
  ).toHaveLength(1);
  expect(fake.revoked).toEqual([["desk", "claude-read"]]);
});

it("lists agents but turns off Revoke, pairing codes and tokens without access:write", async () => {
  using environment = setup({ listsAgents: true, scopes: [AuthAccessReadScope] });
  await using screen = await render(outsideAgentsPage(environment.registry));

  const revoke = screen.getByRole("button", { name: "Revoke" });
  await expect.element(revoke.first()).toBeDisabled();
  expect(revoke.elements().map((button) => button.hasAttribute("disabled"))).toEqual([
    true,
    true,
    true,
  ]);
  await expect.element(screen.getByRole("button", { name: "Create pairing code" })).toBeDisabled();
  await expect.element(screen.getByRole("button", { name: "Create access token" })).toBeDisabled();
});

it("shows a notice instead of the agents without access:read", async () => {
  using environment = setup({ listsAgents: true, scopes: [] });
  await using screen = await render(outsideAgentsPage(environment.registry));

  await expect
    .element(
      screen
        .getByRole("group", { name: "Desk" })
        .getByText(
          "This session cannot see the agents on this environment. Run cocode auth session list on the host to see them.",
        ),
    )
    .toBeVisible();
  expect(screen.getByRole("list", { name: "Claude Code sign-ins" }).elements()).toHaveLength(0);
});

it("shows the agents that an unreachable linked environment sent, with As of and the revoke advice", async () => {
  using environment = setup({
    listsAgents: true,
    scopes: [AuthAccessReadScope, AuthAccessWriteScope],
    mirror: [sent("laptop", [agent("laptop-codex", "Codex", "oauth", "auto")])],
  });
  await using screen = await render(outsideAgentsPage(environment.registry));

  const laptop = screen.getByRole("group", { name: "Laptop" });
  await expect.element(laptop.getByText("As of 3h ago")).toBeVisible();
  await expect
    .element(laptop.getByText(/^This page cannot revoke/))
    .toHaveTextContent(
      "This page cannot revoke these agents. They can still act on Laptop if they reach it another way. To revoke one, open this page on a device that reaches Laptop, or run cocode auth session revoke on the host.",
    );
  const rows = laptop.getByRole("list", { name: "Codex sign-ins" }).getByRole("listitem");
  expect(rows.elements().map((row) => row.textContent)).toEqual([
    expect.stringContaining("OAuth · Auto"),
  ]);
  expect(laptop.getByRole("button", { name: "Revoke" }).elements()).toHaveLength(0);
  expect(
    screen.getByRole("group", { name: "Desk" }).getByRole("button", { name: "Revoke" }).elements(),
  ).toHaveLength(3);
});

it("shows the live agents of a reachable environment instead of the copy it sent", async () => {
  using environment = setup({
    listsAgents: true,
    scopes: [AuthAccessReadScope, AuthAccessWriteScope],
    mirror: [sent("desk", [agent("desk-old", "Old agent", "oauth", "read-only")])],
  });
  await using screen = await render(outsideAgentsPage(environment.registry));

  const desk = screen.getByRole("group", { name: "Desk" });
  await expect.element(desk.getByRole("list", { name: "Claude Code sign-ins" })).toBeVisible();
  expect(desk.getByText("Old agent").elements()).toHaveLength(0);
  expect(desk.getByText(/^As of/).elements()).toHaveLength(0);
});

it("lists the agents of a linked environment that this browser has not saved, under its relay label", async () => {
  using environment = setup({
    listsAgents: true,
    scopes: [AuthAccessReadScope, AuthAccessWriteScope],
    mirror: [
      sent("studio", [agent("studio-token", "Nightly", "personal-access-token", "read-only")]),
    ],
    relayLabels: new Map([["studio", "Studio"]]),
  });
  await using screen = await render(outsideAgentsPage(environment.registry));

  const studio = screen.getByRole("group", { name: "Studio" });
  await expect.element(studio.getByText("As of 3h ago")).toBeVisible();
  expect(
    studio
      .getByRole("list", { name: "Nightly sign-ins" })
      .getByRole("listitem")
      .elements()
      .map((row) => row.textContent),
  ).toEqual([expect.stringContaining("Access token · Read only")]);
});

it("shows a new token once, with setups that read it from COCODE_TOKEN, and forgets it on close", async () => {
  using environment = setup({
    listsAgents: true,
    scopes: [AuthAccessReadScope, AuthAccessWriteScope],
  });
  await using screen = await render(outsideAgentsPage(environment.registry));

  await screen.getByRole("button", { name: "Create access token" }).click();
  const dialog = page.getByRole("dialog");
  await userEvent.type(dialog.getByRole("textbox", { name: "Label" }), "CI");
  await expect
    .element(dialog.getByRole("spinbutton", { name: "Lifetime in days" }))
    .toHaveValue(30);
  expect(dialog.getByRole("alert").elements()).toHaveLength(0);
  await dialog.getByRole("button", { name: "Create token" }).click();

  const token = dialog.getByRole("group", { name: "Access token" });
  await expect.element(token).toBeVisible();
  expect(token.element().textContent).toBe(TOKEN);
  expect(fake.created).toEqual([["desk", { label: "CI", access: "read-only", ttlDays: 30 }]]);
  expect(dialog.getByRole("group", { name: "Claude Code commands" }).element().textContent).toBe(
    'claude mcp add --transport http cocode https://desk.example.com/mcp --header "Authorization: Bearer $COCODE_TOKEN"',
  );
  expect(tokenCount(dialog.element().textContent)).toBe(1);

  await dialog.getByRole("button", { name: "Done" }).click();
  await expect.element(dialog).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Create access token" }).click();
  await expect.element(dialog.getByRole("textbox", { name: "Label" })).toHaveValue("");
  expect(tokenCount(document.body.textContent)).toBe(0);
});

it.each([
  ["auto", "Auto"],
  ["full-access", "Full access"],
] as const)("asks to type %s before it creates a token with that access", async (access, name) => {
  using environment = setup({
    listsAgents: true,
    scopes: [AuthAccessReadScope, AuthAccessWriteScope],
  });
  await using screen = await render(outsideAgentsPage(environment.registry));

  await screen.getByRole("button", { name: "Create access token" }).click();
  const dialog = page.getByRole("dialog");
  await userEvent.type(dialog.getByRole("textbox", { name: "Label" }), "Deploy bot");
  await userEvent.click(dialog.getByRole("combobox", { name: "Access" }));
  await userEvent.click(page.getByRole("option", { name }));
  await expect
    .element(dialog.getByRole("alert"))
    .toHaveTextContent(
      "Anyone with this token can start threads that run commands without your approval.",
    );
  const create = dialog.getByRole("button", { name: "Create token" });
  const confirmation = dialog.getByRole("textbox", { name: `Type ${access} to confirm` });
  await userEvent.type(confirmation, "yes");
  await expect.element(create).toBeDisabled();
  await userEvent.clear(confirmation);
  await userEvent.type(confirmation, access);
  await create.click();

  await expect.element(dialog.getByRole("group", { name: "Access token" })).toBeVisible();
  expect(fake.created).toEqual([["desk", { label: "Deploy bot", access, ttlDays: 30 }]]);
});

it("warns that a token crosses a plain http MCP URL in clear text", async () => {
  using environment = setup({
    listsAgents: true,
    scopes: [AuthAccessReadScope, AuthAccessWriteScope],
    connectedOverLan: true,
  });
  await using screen = await render(outsideAgentsPage(environment.registry));

  await screen.getByRole("button", { name: "Create access token" }).click();
  await expect
    .element(page.getByRole("dialog").getByRole("alert"))
    .toHaveTextContent(
      "http://192.168.1.10:3773/mcp uses plain http. Anyone on that network can read the token. Use an https route or CoCode Connect if you can.",
    );
});

it("mints a level-bound approval code with countdown when the environment supports mcpApprovalCodes", async () => {
  using environment = setup({
    listsAgents: true,
    scopes: [AuthAccessReadScope, AuthAccessWriteScope],
  });
  await using screen = await render(outsideAgentsPage(environment.registry));

  await screen.getByRole("button", { name: "Create pairing code" }).click();
  const dialog = page.getByRole("dialog");
  await userEvent.click(dialog.getByRole("combobox", { name: "Access" }));
  await userEvent.click(page.getByRole("option", { name: "Supervised" }));
  await dialog.getByRole("button", { name: "Create code" }).click();

  expect(fake.mintApprovalCode).toHaveBeenCalledWith("desk", "approval-required");
  await expect
    .element(dialog.getByRole("group", { name: "Pairing code" }))
    .toHaveTextContent("SUPERVISED-ABCDEFGHJKLM");
  await expect.element(dialog.getByText("Expires 10:00 · one use")).toBeVisible();
});
