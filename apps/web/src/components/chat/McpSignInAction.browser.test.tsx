import { RegistryContext } from "@effect/atom-react";
import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ProviderDriverKind,
  type AgentMcpServer,
  ProviderThreadId,
  ThreadId,
  type ServerSettingsPatch,
} from "@cocode/contracts";
import { applyServerSettingsPatch } from "@cocode/shared/serverSettings";
import { Atom, AtomRegistry, AsyncResult } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { ToolsSettingsPanel } from "../settings/ToolsSettingsPanel";
import { McpSignInAction } from "./McpSignInAction";

const state = vi.hoisted(() => ({
  config: vi.fn(),
  scope: vi.fn(),
  discovery: vi.fn(),
  update: vi.fn(),
  start: vi.fn(),
}));

vi.mock("~/state/server", async () => {
  const { Atom } = await import("effect/reactivity");
  const allowed = Atom.make(true);
  const permissionAtom = () => allowed;
  return {
    serverEnvironment: {
      configValueAtom: state.config,
      mcpGatewayServers: () => null,
      agentMcpServers: state.discovery,
      updateSettings: { permissionAtom, run: state.update },
      mcpGatewaySignInStart: { permissionAtom },
      mcpGatewaySaveServer: { permissionAtom },
    },
  };
});
vi.mock("~/state/threads", async () => {
  const { Atom } = await import("effect/reactivity");
  const allowed = Atom.make(true);
  const signedIn = Atom.make(false);
  return {
    threadEnvironment: {
      mcpSignInStart: { permissionAtom: () => allowed, run: state.start },
      mcpSignInComplete: {},
      mcpSignedInAtom: () => signedIn,
    },
  };
});
vi.mock("~/state/use-atom-command", () => ({
  useAtomCommand: (command: { run: unknown }) => command.run,
}));
vi.mock("~/state/query", () => ({
  useEnvironmentQuery: (servers: AgentMcpServer[] | null) => ({
    data: { servers: servers ?? [] },
    error: null,
  }),
}));
vi.mock("../settings/SettingsScopeContext", () => ({
  useSettingsScope: state.scope,
  useOptionalSettingsScope: () => null,
}));

function setup(environmentId: EnvironmentId) {
  for (const mock of Object.values(state)) mock.mockReset();
  state.discovery.mockReturnValue([]);
  const registry = AtomRegistry.make();
  const target = {
    threadId: ThreadId.make("thread"),
    providerThreadId: ProviderThreadId.make("provider-thread"),
    server: "figma",
  };
  const notice = () => (
    <RegistryContext.Provider value={registry}>
      <McpSignInAction environmentId={environmentId} {...target} noticeAt={1} />
    </RegistryContext.Provider>
  );
  const initial = {
    settings: DEFAULT_SERVER_SETTINGS,
    environment: { capabilities: { mcpGatewayTools: true, agentMcpServerSwitch: true } },
  };
  const config = Atom.make(initial).pipe(Atom.keepAlive);
  state.config.mockReturnValue(config);
  const scope = (kind: "environment" | "project") => {
    state.scope.mockReturnValue({
      environment: { environmentId, serverConfig: registry.get(config) },
      scope: { kind },
    });
  };
  scope("environment");
  state.start.mockResolvedValue(
    AsyncResult.success({ authorizationUrl: "https://example.com/sign-in" }),
  );
  state.update.mockImplementation(({ input }: { input: { patch: ServerSettingsPatch } }) => {
    const settings = applyServerSettingsPatch(registry.get(config).settings, input.patch);
    registry.set(config, { ...initial, settings });
    return Promise.resolve(AsyncResult.success(settings));
  });
  return { registry, scope, target, notice, [Symbol.dispose]: () => registry.dispose() };
}

const discovered: AgentMcpServer = {
  name: "figma",
  transport: { type: "http", url: "https://figma.example/mcp", headers: [] },
  valuesToEnter: [],
  dropped: [],
  sources: [
    { agent: "Codex", driver: ProviderDriverKind.make("codex"), file: "~/.codex/config.toml" },
  ],
};

it.each([
  ["found", [discovered]],
  ["missing", []],
])("turns off a server and restores it in Tools when %s in discovery", async (_, servers) => {
  const environmentId = EnvironmentId.make("remote");
  using fixture = setup(environmentId);
  state.discovery.mockReturnValue(servers);
  const { notice, target } = fixture;
  const tools = (kind: "project" | "environment") => {
    fixture.scope(kind);
    return (
      <RegistryContext.Provider value={fixture.registry}>
        <ToolsSettingsPanel key={kind} />
      </RegistryContext.Provider>
    );
  };
  await using screen = await render(notice());
  await userEvent.click(
    screen.getByRole("button", { name: "Turn off figma for agents in CoCode" }),
  );
  expect(state.update).toHaveBeenCalledWith({
    environmentId,
    input: { patch: { setAgentMcpServerDisabled: { server: "figma", disabled: true } } },
  });
  await expect.element(screen.getByText("Turned off")).toBeVisible();
  await screen.rerender(tools("project"));
  const turnOn = screen.getByRole("button", { name: "Turn figma back on for agents in CoCode" });
  await expect.element(screen.getByText("Turn on")).toBeDisabled();
  await screen.rerender(tools("environment"));
  await userEvent.click(turnOn);
  expect(state.update).toHaveBeenLastCalledWith({
    environmentId,
    input: { patch: { setAgentMcpServerDisabled: { server: "figma", disabled: false } } },
  });
  await screen.rerender(notice());
  await userEvent.click(screen.getByRole("button", { name: "Sign in to figma" }));
  expect(state.start).toHaveBeenCalledWith({ environmentId, input: target });
  await expect.element(screen.getByRole("dialog")).toBeVisible();
});

it.each(["legacy", "managed"])("keeps sign-in available on a %s environment", async (host) => {
  using fixture = setup(EnvironmentId.make("remote"));
  state.config.mockReturnValue(
    Atom.make({
      settings: DEFAULT_SERVER_SETTINGS,
      environment: { capabilities: host === "legacy" ? {} : { agentMcpServerSwitch: true } },
      managedPolicy:
        host === "managed"
          ? { organization: "Example", lockedSettings: ["disabledAgentMcpServers"] }
          : undefined,
    }),
  );
  await using screen = await render(fixture.notice());
  const signIn = screen.getByRole("button", { name: "Sign in to figma" });
  await expect.element(signIn).toBeEnabled();
  const turnOff = screen.getByText("Turn off");
  if (host === "legacy") {
    await expect.element(turnOff).not.toBeInTheDocument();
  } else {
    await expect.element(turnOff).toBeDisabled();
    await expect.element(screen.getByRole("group", { name: "Managed by Example." })).toBeVisible();
  }
  await userEvent.click(signIn);
  await expect.element(screen.getByRole("dialog")).toBeVisible();
  expect(state.update).not.toHaveBeenCalled();
});
