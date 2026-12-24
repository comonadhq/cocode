import {
  AVAILABLE_CONNECTION_STATE,
  EnvironmentRegistry,
  EnvironmentSupervisor,
  PrimaryConnectionRegistration,
  PrimaryConnectionTarget,
  type ConnectionCatalogEntry,
} from "@cocode/client-runtime/connection";
import * as ConnectionDriver from "../../../../../packages/client-runtime/src/connection/driver.ts";
import {
  AuthRelayConfigureScope,
  AuthRelayReadScope,
  AuthRelayWriteScope,
  AuthStandardClientScopes,
} from "@cocode/contracts/auth";
import { EnvironmentId } from "@cocode/contracts/baseSchemas";
import { ServerConfig } from "@cocode/contracts/server";
import { requirePresent } from "@cocode/shared/testing/requirePresent";
import { RegistryContext } from "@effect/atom-react";
import { GoTrueClient, type Session } from "@supabase/supabase-js";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { fakeDriver } from "../../../test/fakeEnvironment";
import { render } from "../../../test/render";
import { AuthProvider } from "../../auth/AuthProvider";
import { environmentCatalog } from "../../connection/catalog";
import * as ConnectionPlatform from "../../connection/platform";
import { connectionAtomRuntime } from "../../connection/runtime";
import * as Runtime from "../../lib/runtime";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { relayEnvironmentDiscovery } from "../../state/relay";
import { serverEnvironment } from "../../state/server";
import { environmentSession } from "../../state/session";
import { CloudLinkRow } from "./SavedEnvironmentRows";

const environmentId = EnvironmentId.make("managed");
const baseConfig = Schema.decodeSync(ServerConfig)({
  environment: {
    environmentId,
    label: "Managed",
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
  cwd: "/workspace/managed",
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
    lockedSettings: ["requireConnectDeviceApproval"],
  },
});

const signedInSession: Session = {
  access_token: "access-token",
  refresh_token: "refresh-token",
  expires_in: 3600,
  token_type: "bearer",
  user: {
    id: "user-1",
    email: "user@example.com",
    aud: "authenticated",
    app_metadata: {},
    user_metadata: {},
    created_at: "2026-11-01T00:00:00Z",
  },
};

function setup() {
  const stack = new DisposableStack();
  vi.stubEnv("VITE_COCODE_SUPABASE_URL", "https://supabase-saved-rows.test");
  vi.stubEnv("VITE_COCODE_SUPABASE_PUBLISHABLE_KEY", "publishable-key");
  vi.stubEnv("VITE_COCODE_RELAY_URL", "https://relay-saved-rows.test");
  stack.defer(() => void vi.unstubAllEnvs());

  stack.use(vi.spyOn(GoTrueClient.prototype, "initialize").mockResolvedValue({ error: null }));
  stack.use(vi.spyOn(GoTrueClient.prototype, "startAutoRefresh").mockResolvedValue(undefined));
  stack.use(
    vi.spyOn(GoTrueClient.prototype, "onAuthStateChange").mockImplementation((cb) => ({
      data: { subscription: { id: "sub", callback: cb, unsubscribe: () => {} } },
    })),
  );
  stack.use(
    vi.spyOn(GoTrueClient.prototype, "getSession").mockResolvedValue({
      data: { session: signedInSession },
      error: null,
    }),
  );

  const realFetch = globalThis.fetch;
  stack.use(
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = new URL(
        input instanceof Request ? input.url : String(input),
        window.location.href,
      );
      if (url.origin === window.location.origin && url.pathname === "/api/auth/session") {
        return Response.json({
          authenticated: true,
          scopes: [
            ...AuthStandardClientScopes,
            AuthRelayReadScope,
            AuthRelayWriteScope,
            AuthRelayConfigureScope,
          ],
          auth: baseConfig.auth,
          sessionMethod: "browser-session-cookie",
          expiresAt: "2099-01-01T00:00:00.000Z",
        });
      }
      if (url.origin === window.location.origin && url.pathname === "/api/connect/link-state") {
        return Response.json({
          linked: true,
          cloudUserId: "user-1",
          relayUrl: "https://relay-saved-rows.test",
          relayIssuer: "https://relay-saved-rows.test",
          managedTunnelActive: true,
          publishAgentActivity: true,
        });
      }
      return realFetch(input, init);
    }),
  );

  const target = new PrimaryConnectionTarget({
    environmentId,
    label: "Managed",
    httpBaseUrl: window.location.origin,
    wsBaseUrl: window.location.origin.replace(/^http/, "ws"),
  });
  const entry: ConnectionCatalogEntry = { target, profile: Option.none(), enabled: true };
  const driver = {
    ...fakeDriver,
    preflight: () => Effect.succeed<ConnectionDriver.RoutePreflight>("ready"),
    connect: (catalogEntry: ConnectionCatalogEntry) =>
      fakeDriver.connect(catalogEntry).pipe(
        Effect.map((lease) => ({
          ...lease,
          prepared: { ...lease.prepared, environmentId },
        })),
      ),
  };
  const layerPlatform = ConnectionPlatform.layer.pipe(Layer.provide(Runtime.layer));
  const layerRegistry = EnvironmentRegistry.layer.pipe(
    Layer.provideMerge(Layer.succeed(ConnectionDriver.ConnectionDriver, driver)),
    Layer.provideMerge(layerPlatform),
    Layer.provideMerge(Runtime.layer),
  );
  const testConnectionLayer = Layer.effectDiscard(
    Effect.gen(function* () {
      const envRegistry = yield* EnvironmentRegistry.EnvironmentRegistry;
      yield* envRegistry.start;
      yield* envRegistry.reconcilePlatform([new PrimaryConnectionRegistration({ target })]);
      yield* envRegistry.run(
        environmentId,
        Effect.flatMap(EnvironmentSupervisor.EnvironmentSupervisor, (supervisor) =>
          Stream.concat(
            Stream.fromEffect(SubscriptionRef.get(supervisor.prepared)),
            SubscriptionRef.changes(supervisor.prepared),
          ).pipe(Stream.filter(Option.isSome), Stream.runHead),
        ),
      );
    }),
  ).pipe(Layer.provideMerge(layerRegistry));

  const skip = { skipInitialRun: true } as const;
  const registry = AtomRegistry.make({
    initialValues: [
      Atom.initialValue(connectionAtomRuntime.layer, testConnectionLayer as never),
      Atom.initialValue(
        environmentCatalog.catalogAtom,
        AsyncResult.success({ isReady: true, entries: new Map([[environmentId, entry]]) }),
        skip,
      ),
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
        environmentSession.sessionStateAtom(environmentId),
        AsyncResult.success({
          authenticated: true,
          scopes: [
            ...AuthStandardClientScopes,
            AuthRelayReadScope,
            AuthRelayWriteScope,
            AuthRelayConfigureScope,
          ],
          auth: baseConfig.auth,
          sessionMethod: "browser-session-cookie",
          expiresAt: DateTime.makeUnsafe("2099-01-01T00:00:00.000Z"),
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
  stack.use(vi.spyOn(appAtomRegistry, "get").mockImplementation((atom) => registry.get(atom)));
  stack.use(
    vi.spyOn(appAtomRegistry, "refresh").mockImplementation((atom) => registry.refresh(atom)),
  );

  return { registry, [Symbol.dispose]: () => stack.dispose() };
}

it("keeps the device approval switch inert with the reason when the policy locks it", async () => {
  using fixture = setup();
  await using screen = await render(
    <RegistryContext.Provider value={fixture.registry}>
      <AuthProvider>
        <CloudLinkRow
          environmentId={environmentId}
          canReadRelay
          canManageRelay
          connectDeviceApproval={{ required: true, canManage: true }}
        />
      </AuthProvider>
    </RegistryContext.Provider>,
  );
  const approval = screen.getByRole("switch", {
    name: "Require approval for new CoCode Connect devices",
  });
  await expect.element(approval).toBeInTheDocument();
  const inert = approval.element().closest("[inert]");
  expect(inert).not.toBeNull();
  await userEvent.hover(requirePresent(inert?.parentElement));
  await expect.element(page.getByText("Managed by Example Corp.")).toBeVisible();
});
