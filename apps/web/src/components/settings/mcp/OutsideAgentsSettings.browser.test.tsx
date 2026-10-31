import { RegistryContext } from "@effect/atom-react";
import {
  BearerConnectionProfile,
  BearerConnectionTarget,
  type ConnectionRoute,
} from "@cocode/client-runtime/connection";
import { Discovery } from "@cocode/client-runtime/relay";
import type { AtomCommandResult } from "@cocode/client-runtime/state/runtime";
import {
  AuthAccessReadScope,
  AuthAccessWriteScope,
  AuthSessionId,
  EnvironmentId,
  type AuthEnvironmentScope,
  type AuthMcpClient,
  type AuthMcpClientList,
} from "@cocode/contracts";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import type { ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

const fake = vi.hoisted(() => ({
  listsAgents: true,
  scopes: new Set<string>(),
  revoked: new Array<readonly [string, string]>(),
}));

function setup(input: {
  readonly listsAgents: boolean;
  readonly scopes: ReadonlyArray<AuthEnvironmentScope>;
}) {
  fake.listsAgents = input.listsAgents;
  fake.scopes = new Set(input.scopes);
  fake.revoked = [];
  const registry = AtomRegistry.make();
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
  useRelayEnvironmentDiscovery: () => Discovery.EMPTY_RELAY_ENVIRONMENT_DISCOVERY_STATE,
}));
vi.mock("../../../state/session", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../state/session")>()),
  usePreparedConnection: () => Option.none(),
  useEnvironmentScope: (_environmentId: EnvironmentId | null, scope: AuthEnvironmentScope) =>
    fake.scopes.has(scope),
}));
vi.mock("../../../state/mcpClients", () => ({
  mcpClientEnvironment: {
    list: () => agentsAtom,
    revoke: {
      label: "revoke outside agent",
      run: (
        registry: AtomRegistry.AtomRegistry,
        target: { readonly environmentId: EnvironmentId; readonly input: AuthSessionId },
      ) => revokeOnEnvironment(registry, target),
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

function environments(capabilities: { readonly mcpClients?: boolean }) {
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
const CURRENT_ENVIRONMENTS = environments({ mcpClients: true });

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
): Promise<AtomCommandResult<boolean, never>> {
  fake.revoked.push([environmentId, input]);
  const listed = AsyncResult.getOrElse(registry.get(agentsAtom), () => ({ clients: [] }));
  registry.set(
    agentsAtom,
    AsyncResult.success({ clients: listed.clients.filter(({ sessionId }) => sessionId !== input) }),
  );
  return Promise.resolve(AsyncResult.success(true));
}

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

it("guides agents to the first connected environment and warns about its http route", async () => {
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
});

it("keeps the guide and asks for an update on an environment that cannot list its agents", async () => {
  using environment = setup({
    listsAgents: false,
    scopes: [AuthAccessReadScope, AuthAccessWriteScope],
  });
  await using screen = await render(outsideAgentsPage(environment.registry));

  await expect.element(screen.getByRole("group", { name: "MCP URL" })).toBeVisible();
  await expect.element(screen.getByText("Update CoCode on this environment")).toBeVisible();
  expect(screen.getByRole("button", { name: "Revoke" }).elements()).toHaveLength(0);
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

it("lists agents but turns off Revoke and pairing codes without access:write", async () => {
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
});

it("shows a notice instead of the agents without access:read", async () => {
  using environment = setup({ listsAgents: true, scopes: [] });
  await using screen = await render(outsideAgentsPage(environment.registry));

  await expect
    .element(screen.getByText("This session cannot see the agents on this environment."))
    .toBeVisible();
  expect(screen.getByRole("list", { name: "Claude Code sign-ins" }).elements()).toHaveLength(0);
});
