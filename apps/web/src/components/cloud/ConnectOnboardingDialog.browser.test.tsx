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
  AuthAccessWriteScope,
  AuthRelayConfigureScope,
  AuthRelayReadScope,
  AuthRelayWriteScope,
  AuthSettingsWriteScope,
  AuthStandardClientScopes,
} from "@cocode/contracts/auth";
import { EnvironmentId } from "@cocode/contracts/baseSchemas";
import { ManagedRelay } from "@cocode/client-runtime/relay";
import { RelayEnvironmentLinkLimitExceededError } from "@cocode/contracts/relay";
import { ServerConfig } from "@cocode/contracts/server";
import { RegistryContext } from "@effect/atom-react";
import {
  AuthRetryableFetchError,
  GoTrueClient,
  type AuthChangeEvent,
  type Session,
} from "@supabase/supabase-js";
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
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { fakeDriver } from "../../../test/fakeEnvironment";
import { act, render } from "../../../test/render";
import { AuthProvider } from "../../auth/AuthProvider";
import { CONNECT_ONBOARDING_OPT_OUT_STORAGE_KEY } from "../../cloud/connectOnboarding";
import { CloudEnvironmentLinkError } from "@cocode/client-runtime/cloud-link";
import { linkEnvironment, updateEnvironmentPreferences } from "../../cloud/linkEnvironmentAtoms";
import { environmentCatalog } from "../../connection/catalog";
import * as ConnectionPlatform from "../../connection/platform";
import { connectionAtomRuntime } from "../../connection/runtime";
import * as Runtime from "../../lib/runtime";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { relayEnvironmentDiscovery } from "../../state/relay";
import { serverEnvironment } from "../../state/server";
import { environmentSession } from "../../state/session";
import { ConnectOnboardingDialog } from "./ConnectOnboardingDialog";

type SaveOutcome = "saved" | "failed";
type AuthListener = (event: AuthChangeEvent, session: Session | null) => void;

const primaryId = EnvironmentId.make("primary");
let clientSeq = 0;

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

const tunnelLimitReached = new CloudEnvironmentLinkError({
  message: "environment-links failed",
  cause: new ManagedRelay.ManagedRelayRequestFailedError({
    action: "link relay environment",
    cause: null,
    relayError: new RelayEnvironmentLinkLimitExceededError({
      code: "environment_link_limit_exceeded",
      maxTunnels: 3,
      traceId: "trace-1",
    }),
  }),
});

const decodeServerConfig = Schema.decodeSync(ServerConfig);

function makeConfig(advertisesApproval: boolean, lockedSettings: ReadonlyArray<string>) {
  return decodeServerConfig({
    environment: {
      environmentId: primaryId,
      label: "Primary",
      platform: { os: "linux", arch: "x64" },
      serverVersion: "1.0.0",
      orchestrationProtocolVersion: 2,
      capabilities: { connectDeviceApproval: advertisesApproval },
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
    settings: { requireConnectDeviceApproval: false },
    managedPolicy: { organization: "Example Corp", lockedSettings },
  });
}

function setup(input: {
  advertisesApproval: boolean;
  saveOutcomes: Array<SaveOutcome>;
  lockedSettings?: Array<string>;
  authUnreachable?: boolean;
}) {
  const stack = new DisposableStack();
  const events: Array<string> = [];
  const outcomes = [...input.saveOutcomes];
  let currentSession: Session | null = null;
  let authListener: AuthListener | null = null;

  window.localStorage.removeItem(CONNECT_ONBOARDING_OPT_OUT_STORAGE_KEY);
  stack.defer(() => window.localStorage.removeItem(CONNECT_ONBOARDING_OPT_OUT_STORAGE_KEY));

  vi.stubEnv("VITE_COCODE_SUPABASE_URL", `https://supabase-onboarding-${++clientSeq}.test`);
  vi.stubEnv("VITE_COCODE_SUPABASE_PUBLISHABLE_KEY", "publishable-key");
  vi.stubEnv("VITE_COCODE_RELAY_URL", "https://relay-onboarding.test");
  stack.defer(() => void vi.unstubAllEnvs());

  stack.use(vi.spyOn(GoTrueClient.prototype, "initialize").mockResolvedValue({ error: null }));
  stack.use(vi.spyOn(GoTrueClient.prototype, "startAutoRefresh").mockResolvedValue(undefined));
  stack.use(
    vi.spyOn(GoTrueClient.prototype, "onAuthStateChange").mockImplementation((cb) => {
      authListener = cb;
      return { data: { subscription: { id: "sub", callback: cb, unsubscribe: () => {} } } };
    }),
  );
  stack.use(
    vi.spyOn(GoTrueClient.prototype, "getSession").mockImplementation(async () => {
      if (currentSession) return { data: { session: currentSession }, error: null };
      return input.authUnreachable
        ? {
            data: { session: null },
            error: new AuthRetryableFetchError("Failed to fetch", 0),
          }
        : { data: { session: null }, error: null };
    }),
  );

  const realFetch = globalThis.fetch;
  stack.use(
    vi.spyOn(globalThis, "fetch").mockImplementation(async (req, init) => {
      const url = new URL(req instanceof Request ? req.url : String(req), window.location.href);
      if (url.origin === window.location.origin && url.pathname === "/api/auth/session") {
        return Response.json({
          authenticated: true,
          scopes: [
            ...AuthStandardClientScopes,
            AuthRelayReadScope,
            AuthRelayWriteScope,
            AuthRelayConfigureScope,
            AuthAccessWriteScope,
            AuthSettingsWriteScope,
          ],
          auth: config.auth,
          sessionMethod: "browser-session-cookie",
          expiresAt: "2099-01-01T00:00:00.000Z",
        });
      }
      if (url.origin === window.location.origin && url.pathname === "/api/connect/link-state") {
        return Response.json({
          linked: false,
          cloudUserId: null,
          relayUrl: null,
          relayIssuer: null,
          publishAgentActivity: false,
        });
      }
      return realFetch(req, init);
    }),
  );

  const config = makeConfig(input.advertisesApproval, input.lockedSettings ?? []);
  const target = new PrimaryConnectionTarget({
    environmentId: primaryId,
    label: "Primary",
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
          prepared: { ...lease.prepared, environmentId: primaryId },
          session: {
            ...lease.session,
            initialConfig: Effect.succeed(config),
            subscribeServerConfig: () =>
              Stream.make({ version: 1 as const, type: "snapshot" as const, config }),
          },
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
        primaryId,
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
        AsyncResult.success({ isReady: true, entries: new Map([[primaryId, entry]]) }),
        skip,
      ),
      Atom.initialValue(environmentCatalog.networkStatusAtom, AsyncResult.success("online"), skip),
      Atom.initialValue(
        environmentCatalog.stateAtom(primaryId),
        AsyncResult.success({ ...AVAILABLE_CONNECTION_STATE, desired: true, phase: "connected" }),
        skip,
      ),
      Atom.initialValue(
        serverEnvironment.configProjection({ environmentId: primaryId, input: {} }),
        AsyncResult.success({
          config,
          latestEvent: { version: 1, type: "snapshot", config },
          source: "live",
        }),
        skip,
      ),
      Atom.initialValue(
        environmentSession.initialConfigAtom(primaryId),
        AsyncResult.success(Option.some(config)),
        skip,
      ),
      Atom.initialValue(
        environmentSession.sessionStateAtom(primaryId),
        AsyncResult.success({
          authenticated: true,
          scopes: [
            ...AuthStandardClientScopes,
            AuthRelayReadScope,
            AuthRelayWriteScope,
            AuthRelayConfigureScope,
            AuthAccessWriteScope,
            AuthSettingsWriteScope,
          ],
          auth: config.auth,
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

  const saveSettings = stack.use(
    vi.spyOn(serverEnvironment.updateSettings, "run").mockImplementation((_reg, req) =>
      Effect.suspend(() => {
        const outcome = outcomes.shift() ?? "failed";
        events.push(`save approval=${req.input.patch.requireConnectDeviceApproval} ${outcome}`);
        return outcome === "saved"
          ? Effect.succeed({
              ...config.settings,
              requireConnectDeviceApproval: req.input.patch.requireConnectDeviceApproval ?? false,
            })
          : Effect.fail(new Error("Save failed") as never);
      }),
    ),
  );
  let lastManagedTunnel = false;
  const link = stack.use(
    vi.spyOn(linkEnvironment, "run").mockImplementation((_reg, req) =>
      Effect.sync(() => {
        lastManagedTunnel = req.mode !== "publish_only";
        return undefined;
      }),
    ),
  );
  stack.use(
    vi.spyOn(updateEnvironmentPreferences, "run").mockImplementation((_reg, req) =>
      Effect.sync(() => {
        events.push(`publish tunnel=${lastManagedTunnel} activity=${req.publishAgentActivity}`);
        return {
          linked: true,
          cloudUserId: "user-1",
          relayUrl: "https://relay-onboarding.test",
          relayIssuer: "https://relay-onboarding.test",
          managedTunnelActive: lastManagedTunnel,
          publishAgentActivity: req.publishAgentActivity,
        };
      }),
    ),
  );
  const refreshDiscovery = stack.use(
    vi.spyOn(relayEnvironmentDiscovery.refresh, "run").mockReturnValue(Effect.void),
  );

  const emitAuthChange = (event: AuthChangeEvent, session: Session | null) =>
    act(() => authListener?.(event, session));

  return {
    events,
    link,
    saveSettings,
    refreshDiscovery,
    emitAuthChange,
    async renderAfterSignIn() {
      const screen = await render(
        <RegistryContext.Provider value={registry}>
          <AuthProvider>
            <ConnectOnboardingDialog />
          </AuthProvider>
        </RegistryContext.Provider>,
      );
      await vi.waitFor(() => expect(authListener).not.toBeNull());
      currentSession = signedInSession;
      await emitAuthChange("SIGNED_IN", signedInSession);
      return screen;
    },
    [Symbol.dispose]: () => stack.dispose(),
  };
}

describe("ConnectOnboardingDialog", () => {
  it("opens after a new sign-in, not when an unconfirmed session comes back", async () => {
    using fixture = setup({ advertisesApproval: false, saveOutcomes: [], authUnreachable: true });
    await using _screen = await fixture.renderAfterSignIn();
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();

    await fixture.emitAuthChange("SIGNED_OUT", null);
    await fixture.emitAuthChange("SIGNED_IN", signedInSession);
    await expect.element(page.getByRole("dialog")).toBeVisible();
  });

  it("[control:auth-connect-onboarding-approval] saves device approval before it publishes, and a failed save publishes nothing", async () => {
    using fixture = setup({ advertisesApproval: true, saveOutcomes: ["failed", "saved"] });
    await using _screen = await fixture.renderAfterSignIn();
    const approval = page.getByRole("switch", { name: "Require approval for new devices" });
    await expect.element(approval).not.toBeChecked();

    await userEvent.click(approval);
    await userEvent.click(page.getByRole("button", { name: "Continue" }));
    await vi.waitFor(() => expect(fixture.events).toEqual(["save approval=true failed"]));
    await expect.element(page.getByRole("button", { name: "Continue" })).toBeEnabled();

    await userEvent.click(page.getByRole("button", { name: "Continue" }));
    await vi.waitFor(() =>
      expect(fixture.events).toEqual([
        "save approval=true failed",
        "save approval=true saved",
        "publish tunnel=true activity=true",
      ]),
    );
  });

  it("keeps device approval read-only with the reason when the policy locks it", async () => {
    using fixture = setup({
      advertisesApproval: true,
      saveOutcomes: [],
      lockedSettings: ["requireConnectDeviceApproval"],
    });
    await using _screen = await fixture.renderAfterSignIn();
    const approval = page.getByRole("switch", { name: "Require approval for new devices" });
    await expect.element(approval).toBeInTheDocument();
    expect(approval.element().closest("[inert]")).not.toBeNull();
    await expect
      .element(page.getByRole("group", { name: "Managed by Example Corp." }))
      .toBeVisible();
  });

  it("offers device approval only on a host that advertises it", async () => {
    using fixture = setup({ advertisesApproval: false, saveOutcomes: [] });
    await using _screen = await fixture.renderAfterSignIn();

    await expect
      .element(page.getByRole("switch", { name: "Publish this environment" }))
      .toBeVisible();
    await expect
      .element(page.getByRole("switch", { name: "Require approval for new devices" }))
      .not.toBeInTheDocument();
  });

  it("closes before it opens the registered environments, and stays while a save runs", async () => {
    using fixture = setup({ advertisesApproval: true, saveOutcomes: [] });
    fixture.link.mockReturnValueOnce(Effect.fail(tunnelLimitReached));
    const save = Promise.withResolvers<never>();
    fixture.saveSettings.mockReturnValueOnce(Effect.promise(() => save.promise));
    await using screen = await fixture.renderAfterSignIn();
    await userEvent.click(page.getByRole("button", { name: "Continue" }));
    const manageTunnels = page.getByRole("button", { name: "Manage tunnels" });
    await expect.element(manageTunnels).toBeVisible();

    await userEvent.click(page.getByRole("switch", { name: "Require approval for new devices" }));
    await userEvent.click(page.getByRole("button", { name: "Continue" }));
    await expect.element(page.getByRole("button", { name: "Enabling…" })).toBeVisible();
    await expect.element(manageTunnels).toBeDisabled();
    await act(async () => save.reject(new Error("Save failed")));
    await expect.element(page.getByRole("button", { name: "Continue" })).toBeEnabled();

    await userEvent.click(page.getByRole("checkbox", { name: "Don't show this again" }));
    await userEvent.click(manageTunnels);
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    expect(screen.router?.state.location).toMatchObject({
      pathname: "/settings/profile",
      hash: "registered-environments",
    });
    expect(window.localStorage.getItem(CONNECT_ONBOARDING_OPT_OUT_STORAGE_KEY)).toBe(
      JSON.stringify({ optOutAccounts: ["user-1"] }),
    );
  });

  it("[control:sync-fix-51819] looks for a device published while the list is empty, and reports none only after the first list", async () => {
    using fixture = setup({ advertisesApproval: false, saveOutcomes: [] });
    const listed = Promise.withResolvers<void>();
    fixture.refreshDiscovery.mockReturnValueOnce(Effect.promise(() => listed.promise));
    await using _screen = await fixture.renderAfterSignIn();
    await userEvent.click(page.getByRole("button", { name: "Not now" }));

    const none = page.getByText(/No other environments are published to your account yet/);
    await expect.element(page.getByRole("button", { name: "Done" })).toBeVisible();
    await vi.waitFor(() => expect(fixture.refreshDiscovery).toHaveBeenCalledOnce());
    await expect.element(none).not.toBeInTheDocument();
    await act(async () => listed.resolve());
    await expect.element(none).toBeVisible();

    window.dispatchEvent(new Event("focus"));
    await vi.waitFor(() => expect(fixture.refreshDiscovery).toHaveBeenCalledTimes(2));
  });
});
