import {
  AVAILABLE_CONNECTION_STATE,
  PrimaryConnectionTarget,
  type ConnectionCatalogEntry,
} from "@cocode/client-runtime/connection";
import type { AgentMcpServer } from "@cocode/contracts/agentTools";
import { AuthAdministrativeClientScopes } from "@cocode/contracts/auth";
import {
  EnvironmentId,
  ProjectId,
  ProviderThreadId,
  ThreadId,
} from "@cocode/contracts/baseSchemas";
import { COCODE_PROJECT_FILE_NAME } from "@cocode/contracts/cocodeProjectFile";
import type { ManagedPolicySummary } from "@cocode/contracts/managedPolicy";
import type { OrchestrationProjectShell } from "@cocode/contracts/orchestrationProject";
import { ProviderDriverKind } from "@cocode/contracts/providerInstance";
import { ServerConfig } from "@cocode/contracts/server";
import { type ServerSettingsPatch, DEFAULT_CLIENT_SETTINGS } from "@cocode/contracts/settings";
import { applyServerSettingsPatch } from "@cocode/shared/serverSettings";
import { requirePresent } from "@cocode/shared/testing/requirePresent";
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

import "~/index.css";
import { render } from "../../../test/render";
import { environmentCatalog } from "../../connection/catalog";
import { connectionAtomRuntime } from "../../connection/runtime";
import { ensureClientSettingsHydrated } from "../../hooks/useSettings";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { buildSidebarProjectSnapshots } from "../../sidebarProjectGrouping";
import { serverEnvironment } from "../../state/server";
import { environmentSession } from "../../state/session";
import { environmentShell } from "../../state/shell";
import { threadEnvironment } from "../../state/threads";
import { getProjectFileQueryAtom } from "../files/projectFilesQueryState";
import { SettingsScopeProvider } from "../settings/SettingsScopeContext";
import { ToolsSettingsPanel } from "../settings/ToolsSettingsPanel";
import { McpSignInAction } from "./McpSignInAction";

const decodeServerConfig = Schema.decodeSync(ServerConfig);

function makeConfig(
  environmentId: EnvironmentId,
  options?: {
    readonly capabilities?: Record<string, unknown>;
    readonly managedPolicy?: ManagedPolicySummary;
  },
) {
  return decodeServerConfig({
    environment: {
      environmentId,
      label: "Remote",
      platform: { os: "linux", arch: "x64" },
      serverVersion: "1.0.0",
      orchestrationProtocolVersion: 2,
      capabilities: options?.capabilities ?? {
        mcpGatewayTools: true,
        agentMcpServerUpdates: true,
      },
    },
    auth: {
      policy: "loopback-browser",
      bootstrapMethods: ["one-time-token"],
      sessionMethods: ["browser-session-cookie"],
      sessionCookieName: "cocode_session",
    },
    cwd: "/workspace/mcp",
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
    ...(options?.managedPolicy ? { managedPolicy: options.managedPolicy } : {}),
  });
}

function setup(
  environmentId: EnvironmentId,
  options?: {
    readonly servers?: ReadonlyArray<AgentMcpServer>;
    readonly config?: ServerConfig;
  },
) {
  const stack = new DisposableStack();
  const initialConfig = options?.config ?? makeConfig(environmentId);
  const projectShell: OrchestrationProjectShell = {
    id: ProjectId.make("mcp-project"),
    title: "MCP project",
    workspaceRoot: "/workspace/mcp",
    repositoryIdentity: null,
    defaultModelSelection: null,
    scripts: [],
    createdAt: "2026-11-14T00:00:00.000Z",
    updatedAt: "2026-11-14T00:00:00.000Z",
  };
  const group = requirePresent(
    buildSidebarProjectSnapshots({
      projects: [{ ...projectShell, environmentId }],
      settings: DEFAULT_CLIENT_SETTINGS,
      primaryEnvironmentId: environmentId,
      resolveEnvironmentLabel: () => "Remote",
    })[0],
  );
  const target = {
    threadId: ThreadId.make("thread"),
    providerThreadId: ProviderThreadId.make("provider-thread"),
    server: "figma",
  };

  const configAtom = Atom.make<ServerConfig | null>(initialConfig).pipe(Atom.keepAlive);
  const settingsAtom = Atom.map(configAtom, (current) => current?.settings ?? null);
  stack.use(vi.spyOn(serverEnvironment, "configValueAtom").mockReturnValue(configAtom));
  stack.use(vi.spyOn(serverEnvironment, "settingsValueAtom").mockReturnValue(settingsAtom));

  const connectionTarget = new PrimaryConnectionTarget({
    environmentId,
    label: "Remote",
    httpBaseUrl: "http://localhost:12345",
    wsBaseUrl: "ws://localhost:12345/ws",
  });
  const entry: ConnectionCatalogEntry = {
    target: connectionTarget,
    profile: Option.none(),
    enabled: true,
  };
  const skip = { skipInitialRun: true } as const;
  const sessionAtom = environmentSession.sessionStateAtom(environmentId);
  const configProjectionAtom = serverEnvironment.configProjection({ environmentId, input: {} });
  const initialConfigAtom = environmentSession.initialConfigAtom(environmentId);
  const shellAtom = environmentShell.stateAtom(environmentId);
  const gatewayAtom = serverEnvironment.mcpGatewayServers({ environmentId, input: {} });
  const agentServersAtom = serverEnvironment.agentMcpServers({ environmentId, input: {} });
  const projectFileAtom = getProjectFileQueryAtom(
    environmentId,
    projectShell.workspaceRoot,
    COCODE_PROJECT_FILE_NAME,
  );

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
        configProjectionAtom,
        AsyncResult.success({
          config: initialConfig,
          latestEvent: { version: 1, type: "snapshot", config: initialConfig },
          source: "live",
        }),
        skip,
      ),
      Atom.initialValue(initialConfigAtom, AsyncResult.success(Option.some(initialConfig)), skip),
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
          auth: initialConfig.auth,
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
            projects: [projectShell],
            threads: [],
            archivedThreads: [],
          }),
          error: Option.none(),
          generation: 1,
          removedAt: new Map(),
        }),
        skip,
      ),
      Atom.initialValue(gatewayAtom, AsyncResult.success({ enabled: true, servers: [] }), skip),
      Atom.initialValue(
        agentServersAtom,
        AsyncResult.success({ servers: [...(options?.servers ?? [])] }),
        skip,
      ),
      Atom.initialValue(
        projectFileAtom,
        AsyncResult.success({
          exists: false,
          relativePath: COCODE_PROJECT_FILE_NAME,
          contents: "",
          truncated: false,
          byteLength: 0,
        }),
        skip,
      ),
    ],
  });
  stack.defer(() => registry.dispose());
  stack.defer(registry.mount(environmentCatalog.catalogAtom));
  stack.defer(registry.mount(environmentCatalog.networkStatusAtom));
  stack.defer(registry.mount(environmentCatalog.stateAtom(environmentId)));
  stack.defer(registry.mount(sessionAtom));
  stack.defer(registry.mount(configProjectionAtom));
  stack.defer(registry.mount(initialConfigAtom));
  stack.defer(registry.mount(shellAtom));
  stack.defer(registry.mount(gatewayAtom));
  stack.defer(registry.mount(agentServersAtom));
  stack.defer(registry.mount(projectFileAtom));
  stack.use(vi.spyOn(appAtomRegistry, "get").mockImplementation((atom) => registry.get(atom)));
  stack.use(
    vi.spyOn(appAtomRegistry, "set").mockImplementation((atom, value) => registry.set(atom, value)),
  );
  stack.use(
    vi.spyOn(appAtomRegistry, "update").mockImplementation((atom, f) => registry.update(atom, f)),
  );

  const updates: Array<{
    readonly environmentId: EnvironmentId;
    readonly input: { readonly patch: ServerSettingsPatch };
  }> = [];
  const update = stack.use(
    vi.spyOn(serverEnvironment.updateSettings, "run").mockImplementation((_reg, req) =>
      Effect.sync(() => {
        updates.push(req);
        const current = requirePresent(registry.get(configAtom));
        const settings = applyServerSettingsPatch(current.settings, req.input.patch);
        registry.set(configAtom, { ...current, settings });
        return settings;
      }),
    ),
  );
  const starts: Array<{ readonly environmentId: EnvironmentId; readonly input: unknown }> = [];
  const start = stack.use(
    vi.spyOn(threadEnvironment.mcpSignInStart, "run").mockImplementation((_reg, req) =>
      Effect.sync(() => {
        starts.push(req);
        return { authorizationUrl: "https://example.com/sign-in", signedInAt: null };
      }),
    ),
  );

  const notice = () => (
    <RegistryContext.Provider value={registry}>
      <McpSignInAction environmentId={environmentId} {...target} noticeAt={1} />
    </RegistryContext.Provider>
  );
  const tools = (kind: "project" | "environment") => (
    <RegistryContext.Provider value={registry}>
      <SettingsScopeProvider
        key={kind}
        singleEnvironment
        search={kind === "project" ? { project: group.projectKey } : { machine: environmentId }}
        onChange={() => {}}
      >
        <ToolsSettingsPanel key={kind} />
      </SettingsScopeProvider>
    </RegistryContext.Provider>
  );

  return {
    registry,
    target,
    notice,
    tools,
    update,
    updates,
    start,
    starts,
    [Symbol.dispose]: () => stack.dispose(),
  };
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
  using fixture = setup(environmentId, { servers });
  await ensureClientSettingsHydrated();
  const { notice, tools, target } = fixture;
  await using screen = await render(notice());
  await userEvent.click(
    screen.getByRole("button", { name: "Turn off figma for agents in CoCode" }),
  );
  expect(fixture.updates[0]).toEqual({
    environmentId,
    input: { patch: { setAgentMcpServerOff: { name: "figma", off: true } } },
  });
  await expect.element(screen.getByText("Turned off")).toBeVisible();
  await screen.rerender(tools("project"));
  const turnOn = screen.getByRole("button", { name: "Turn figma back on for agents in CoCode" });
  await expect.element(screen.getByText("Turn on")).toBeDisabled();
  await screen.rerender(tools("environment"));
  await userEvent.click(turnOn);
  expect(fixture.updates.at(-1)).toEqual({
    environmentId,
    input: { patch: { setAgentMcpServerOff: { name: "figma", off: false } } },
  });
  await screen.rerender(notice());
  await userEvent.click(screen.getByRole("button", { name: "Sign in to figma" }));
  expect(fixture.starts[0]).toEqual({ environmentId, input: target });
  await expect.element(screen.getByRole("dialog")).toBeVisible();
});

it.each(["legacy", "managed"])("keeps sign-in available on a %s environment", async (host) => {
  const environmentId = EnvironmentId.make("remote");
  using fixture = setup(environmentId, {
    config: makeConfig(environmentId, {
      capabilities: host === "legacy" ? {} : { agentMcpServerUpdates: true },
      ...(host === "managed"
        ? {
            managedPolicy: {
              organization: "Example",
              lockedSettings: ["disabledAgentMcpServers"],
            },
          }
        : {}),
    }),
  });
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
  expect(fixture.update).not.toHaveBeenCalled();
});
