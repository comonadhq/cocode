import {
  AVAILABLE_CONNECTION_STATE,
  PrimaryConnectionTarget,
  type ConnectionCatalogEntry,
} from "@cocode/client-runtime/connection";
import { AuthAdministrativeClientScopes } from "@cocode/contracts/auth";
import { EnvironmentId } from "@cocode/contracts/baseSchemas";
import type { DesktopBridge } from "@cocode/contracts/ipc";
import { ServerConfig } from "@cocode/contracts/server";
import { type ClientSettings, DEFAULT_CLIENT_SETTINGS } from "@cocode/contracts/settings";
import { RegistryContext } from "@effect/atom-react";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it, vi } from "vite-plus/test";

const readiness: boolean[] = [];
let storedClientSettings: ClientSettings = {
  ...DEFAULT_CLIENT_SETTINGS,
  onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
};

Object.defineProperty(window, "desktopBridge", {
  configurable: true,
  writable: true,
  value: {
    getAppBranding: () => null,
    getLocalEnvironmentEnabled: () => false,
    getLocalEnvironmentBootstraps: () => [],
    getSystemLocale: () => null,
    getPreferredSystemLanguages: () => [],
    getWindowZoomFactor: () => 1,
    getClientPlatform: () => "darwin",
    getClientSettings: async () => storedClientSettings,
    setClientSettings: async (next: ClientSettings) => {
      storedClientSettings = next;
    },
    onMenuAction: () => () => undefined,
    onTrackpadScrollBegin: () => () => undefined,
    onTrackpadScrollEnd: () => () => undefined,
    onNotificationBadgeClear: () => () => undefined,
    onWindowFullscreenStateChange: () => () => undefined,
    onSshPasswordPrompt: () => () => undefined,
    appActivation: {
      onRequest: () => () => undefined,
      setReady: async (ready: boolean) => {
        readiness.push(ready);
      },
      complete: async () => undefined,
    },
  } as unknown as DesktopBridge,
});

const [
  { act, render },
  { AuthProvider },
  { environmentCatalog },
  { connectionAtomRuntime },
  { appAtomRegistry },
  { Route },
  { relayEnvironmentDiscovery },
  { serverEnvironment },
  { environmentSession },
  { environmentShell },
] = await Promise.all([
  import("../../../test/render"),
  import("../../auth/AuthProvider"),
  import("../../connection/catalog"),
  import("../../connection/runtime"),
  import("../../rpc/atomRegistry"),
  import("../../routes/__root"),
  import("../../state/relay"),
  import("../../state/server"),
  import("../../state/session"),
  import("../../state/shell"),
]);

const environmentId = EnvironmentId.make("local-activation");
const config = Schema.decodeSync(ServerConfig)({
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
  cwd: "/workspace/desk",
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

function setup() {
  const stack = new DisposableStack();
  readiness.length = 0;

  const target = new PrimaryConnectionTarget({
    environmentId,
    label: "Desk",
    httpBaseUrl: "http://localhost:12345",
    wsBaseUrl: "ws://localhost:12345/ws",
  });
  const entry: ConnectionCatalogEntry = { target, profile: Option.none(), enabled: true };
  const skip = { skipInitialRun: true } as const;
  const sessionAtom = environmentSession.sessionStateAtom(environmentId);
  const configAtom = serverEnvironment.configProjection({ environmentId, input: {} });
  const initialConfigAtom = environmentSession.initialConfigAtom(environmentId);
  const shellAtom = environmentShell.stateAtom(environmentId);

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
        configAtom,
        AsyncResult.success({
          config,
          latestEvent: { version: 1, type: "snapshot", config },
          source: "live",
        }),
        skip,
      ),
      Atom.initialValue(initialConfigAtom, AsyncResult.success(Option.some(config)), skip),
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
          auth: config.auth,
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
      Atom.initialValue(
        relayEnvironmentDiscovery.stateAtom,
        AsyncResult.success({
          environments: new Map(),
          listed: true,
          refreshing: false,
          offline: false,
          error: Option.none(),
        }),
        skip,
      ),
    ],
  });
  stack.defer(() => registry.dispose());
  stack.defer(registry.mount(sessionAtom));
  stack.defer(registry.mount(configAtom));
  stack.defer(registry.mount(initialConfigAtom));
  stack.defer(registry.mount(shellAtom));
  stack.use(vi.spyOn(appAtomRegistry, "get").mockImplementation((atom) => registry.get(atom)));
  stack.use(
    vi.spyOn(appAtomRegistry, "set").mockImplementation((atom, value) => registry.set(atom, value)),
  );
  stack.use(
    vi.spyOn(appAtomRegistry, "update").mockImplementation((atom, f) => registry.update(atom, f)),
  );
  stack.use(
    vi.spyOn(appAtomRegistry, "refresh").mockImplementation((atom) => registry.refresh(atom)),
  );

  return { registry, [Symbol.dispose]: () => stack.dispose() };
}

it("[control:sync-fix-51816] keeps desktop activation ready while leaving Welcome", async () => {
  const Root = Route.options.component;
  if (!Root) throw new Error("Missing root route");
  using fixture = setup();
  using _route = vi
    .spyOn(Route, "useRouteContext")
    .mockReturnValue({ authGateState: { status: "hosted-static" } });
  await using screen = await render(
    <RegistryContext.Provider value={fixture.registry}>
      <AuthProvider>
        <Root />
      </AuthProvider>
    </RegistryContext.Provider>,
    { router: "/welcome" },
  );
  const router = screen.router;
  if (!router) throw new Error("Missing test router");
  await vi.waitFor(() => expect(readiness).toEqual([true]));
  await act(() => router.navigate({ to: "/" }));
  expect(router.state.location.pathname).toBe("/");
  expect(readiness).toEqual([true]);
  await screen.unmount();
  expect(readiness).toEqual([true, false]);
});
