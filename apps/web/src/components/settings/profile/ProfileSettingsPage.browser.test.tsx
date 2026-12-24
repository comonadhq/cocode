import { EnvironmentId } from "@cocode/contracts/baseSchemas";
import type {
  RelayClientDeviceRecord,
  RelayClientEnvironmentRecord,
  RelayHostRequest,
} from "@cocode/contracts/relay";
import { Discovery } from "@cocode/client-runtime/relay";
import { hostKeyThumbprint } from "@cocode/shared/hostRequest";
import { RegistryContext } from "@effect/atom-react";
import {
  type AuthChangeEvent,
  AuthRetryableFetchError,
  GoTrueAdminApi,
  GoTrueClient,
  type Session,
} from "@supabase/supabase-js";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { act, fakeTimers, render } from "../../../../test/render";
import { AuthProvider } from "../../../auth/AuthProvider";
import { ManagedRelayAuthProvider } from "../../../cloud/managedAuth";
import { sharedContextAccount } from "../../../cloud/sharedContextState";
import { environmentCatalog } from "../../../connection/catalog";
import { appAtomRegistry } from "../../../rpc/atomRegistry";
import { relayEnvironmentDiscovery } from "../../../state/relay";
import { toastManager } from "../../ui/toast";
import { ProfileSettingsPage } from "./ProfileSettingsPage";

vi.hoisted(() => vi.stubEnv("VITE_COCODE_RELAY_URL", "https://relay-profile.test"));

const READ_ENVIRONMENTS = "GET /v1/environments";
const READ_PHONES = "GET /v2/client/devices";
const READ_MACHINES = "GET /v1/client/host-requests";
const REJECT_MACHINE = "POST /v1/client/host-requests/hr_1234567890abcdef/reject";
const REMOVE_PHONE = "DELETE /v1/client/devices/phone-1";

let accountSeq = 0;

const environment = (label: string): RelayClientEnvironmentRecord => ({
  environmentId: EnvironmentId.make(label),
  label,
  endpoint: {
    httpBaseUrl: "https://host.example.test",
    wsBaseUrl: "wss://host.example.test",
    providerKind: "cloudflare_tunnel",
  },
  linkedAt: "2026-10-02T09:00:00.000Z",
});

const phone: RelayClientDeviceRecord = {
  deviceId: "phone-1",
  label: "iPhone",
  platform: "ios",
  iosMajorVersion: 27,
  appVersion: "0.1.33",
  notifications: {
    enabled: true,
    notifyOnApproval: true,
    notifyOnInput: false,
    notifyOnCompletion: false,
    notifyOnFailure: true,
  },
  liveActivities: { enabled: true },
  updatedAt: "2026-12-21T18:12:00.000Z",
};

const HOST_KEY =
  "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAGb9ECWmEzf6FQbrBZ9w7lshQhqowtrbLDFw4rXAxZuE=\n-----END PUBLIC KEY-----";

const machine: RelayHostRequest = {
  requestId: "hr_1234567890abcdef",
  status: "pending",
  environmentId: EnvironmentId.make("build-07"),
  environmentPublicKey: HOST_KEY,
  hostKeyThumbprint: hostKeyThumbprint(HOST_KEY) ?? "",
  managedTunnelsEnabled: true,
  reported: { hostName: "build-07", platform: "linux", arch: "x64", version: "0.1.33" },
  observed: null,
  createdAt: "2026-12-24T09:00:00.000Z",
  lastSeenAt: "2026-12-24T09:01:00.000Z",
  expiresAt: "2026-12-24T09:30:00.000Z",
  decidedAt: null,
};

const online = (id: string, liveName: string): Discovery.RelayDiscoveredEnvironment => {
  const record = environment(id);
  const { environmentId, endpoint } = record;
  return {
    environment: record,
    availability: "online",
    error: Option.none(),
    status: Option.some({
      environmentId,
      endpoint,
      status: "online",
      checkedAt: "2026-10-03T09:00:00.000Z",
      descriptor: {
        environmentId,
        label: liveName,
        platform: { os: "darwin", arch: "arm64" },
        serverVersion: "0.1.33",
        capabilities: { repositoryIdentity: true },
      },
    }),
  };
};

const discoveryOf = (
  ...entries: ReadonlyArray<Discovery.RelayDiscoveredEnvironment>
): Discovery.RelayEnvironmentDiscoveryState => ({
  ...Discovery.EMPTY_RELAY_ENVIRONMENT_DISCOVERY_STATE,
  environments: new Map(entries.map((entry) => [entry.environment.environmentId, entry])),
  listed: true,
});

const refusal = {
  _tag: "RelayAuthInvalidError",
  code: "auth_invalid",
  reason: "invalid_bearer",
  traceId: "trace-refused",
};

function setup(relay: {
  readonly environments: ReadonlyArray<RelayClientEnvironmentRecord>;
  readonly phones?: ReadonlyArray<RelayClientDeviceRecord>;
  readonly machines?: ReadonlyArray<RelayHostRequest>;
  readonly refused?: boolean;
  readonly failing?: ReadonlySet<string>;
  readonly network?: "online" | "offline";
}) {
  const stack = new DisposableStack();
  const accountId = `account-${++accountSeq}`;
  const session: Session = {
    access_token: `access-${accountId}`,
    refresh_token: `refresh-${accountId}`,
    expires_in: 3600,
    token_type: "bearer",
    user: {
      id: accountId,
      email: "sam.rivera@example.com",
      aud: "authenticated",
      app_metadata: {},
      user_metadata: { full_name: "Sam Rivera" },
      created_at: "2026-11-01T00:00:00Z",
    },
  };
  vi.stubEnv("VITE_COCODE_SUPABASE_URL", `https://supabase-profile-${accountSeq}.test`);
  vi.stubEnv("VITE_COCODE_SUPABASE_PUBLISHABLE_KEY", "publishable-key");
  vi.stubEnv("VITE_COCODE_RELAY_URL", "https://relay-profile.test");
  stack.defer(() => void vi.unstubAllEnvs());
  stack.use(vi.spyOn(GoTrueClient.prototype, "initialize").mockResolvedValue({ error: null }));
  stack.use(vi.spyOn(GoTrueClient.prototype, "startAutoRefresh").mockResolvedValue(undefined));
  const authListeners = new Set<(event: AuthChangeEvent, session: Session | null) => void>();
  stack.use(
    vi.spyOn(GoTrueClient.prototype, "onAuthStateChange").mockImplementation((callback) => {
      authListeners.add(callback);
      const unsubscribe = () => void authListeners.delete(callback);
      return { data: { subscription: { id: "sub", callback, unsubscribe } } };
    }),
  );
  stack.use(
    vi
      .spyOn(GoTrueClient.prototype, "getSession")
      .mockResolvedValue({ data: { session }, error: null }),
  );

  const linked = new Map(relay.environments.map((record) => [record.environmentId, record]));
  let machines = relay.machines ?? [];
  let phones = relay.phones ?? [];
  const requests: Array<string> = [];
  const answer = (request: string): Response => {
    if (relay.refused) return Response.json(refusal, { status: 401 });
    if (relay.failing?.has(request)) return Response.json({}, { status: 500 });
    switch (request) {
      case READ_ENVIRONMENTS:
        return Response.json({ environments: [...linked.values()] });
      case READ_PHONES:
        return Response.json({ devices: phones });
      case REMOVE_PHONE:
        phones = phones.filter(({ deviceId }) => deviceId !== phone.deviceId);
        return Response.json({ ok: true });
      case READ_MACHINES:
        return Response.json({ requests: machines });
      case REJECT_MACHINE:
        machines = machines.filter(({ requestId }) => requestId !== machine.requestId);
        return Response.json({ ...machine, status: "rejected" });
      default: {
        const id = /^DELETE \/v1\/client\/environment-links\/(.+)$/.exec(request)?.[1];
        const ok = id !== undefined && linked.delete(EnvironmentId.make(decodeURIComponent(id)));
        return Response.json({ ok }, { status: ok ? 200 : 500 });
      }
    }
  };
  const realFetch = globalThis.fetch;
  stack.use(
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input), location.href);
      if (url.origin === location.origin) return realFetch(input, init);
      const request = `${init?.method ?? "GET"} ${url.pathname}`;
      requests.push(request);
      return answer(request);
    }),
  );

  const skip = { skipInitialRun: true } as const;
  const registry = AtomRegistry.make({
    initialValues: [
      Atom.initialValue(
        environmentCatalog.catalogAtom,
        AsyncResult.success({ isReady: true, entries: new Map() }),
        skip,
      ),
      Atom.initialValue(
        environmentCatalog.networkStatusAtom,
        AsyncResult.success(relay.network ?? "online"),
        skip,
      ),
    ],
  });
  stack.defer(() => registry.dispose());
  let discovery = discoveryOf();
  stack.use(
    vi.spyOn(relayEnvironmentDiscovery.stateValueAtom, "read").mockImplementation(() => discovery),
  );
  stack.use(vi.spyOn(appAtomRegistry, "get").mockImplementation((atom) => registry.get(atom)));
  stack.use(
    vi.spyOn(appAtomRegistry, "set").mockImplementation((atom, value) => registry.set(atom, value)),
  );
  stack.use(
    vi.spyOn(appAtomRegistry, "refresh").mockImplementation((atom) => registry.refresh(atom)),
  );
  stack.use(
    vi
      .spyOn(sharedContextAccount.accountAtom, "read")
      .mockImplementation(() => ({ kind: "signed-out" })),
  );
  const sharedContextPage = stack.use(vi.spyOn(sharedContextAccount, "pageAtom"));
  const statusCheck = stack.use(
    vi.spyOn(relayEnvironmentDiscovery.refresh, "run").mockReturnValue(Effect.void),
  );
  stack.use(
    vi.spyOn(relayEnvironmentDiscovery.refreshAfterMutation, "run").mockReturnValue(Effect.void),
  );
  stack.use(
    vi.spyOn(environmentCatalog.removeRelayEnvironments, "run").mockReturnValue(Effect.void),
  );

  return {
    requests,
    statusCheck,
    sharedContextPage,
    showDiscovery: (next: Discovery.RelayEnvironmentDiscoveryState) =>
      act(() => {
        discovery = next;
        registry.refresh(relayEnvironmentDiscovery.stateValueAtom);
      }),
    endSession: () => authListeners.forEach((listener) => listener("SIGNED_OUT", null)),
    switchAccount: () => {
      const user = { ...session.user, id: `${accountId}-other` };
      authListeners.forEach((listener) => listener("SIGNED_IN", { ...session, user }));
    },
    open: (path = "/") =>
      render(
        <RegistryContext value={registry}>
          <AuthProvider>
            <ManagedRelayAuthProvider>
              <div className="flex h-dvh flex-col">
                <ProfileSettingsPage />
              </div>
            </ManagedRelayAuthProvider>
          </AuthProvider>
        </RegistryContext>,
        { router: path },
      ),
    [Symbol.dispose]: () => stack.dispose(),
  };
}

function documentVisibility() {
  let visibility: DocumentVisibilityState = "visible";
  const spy = vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
  return {
    show: (next: DocumentVisibilityState) =>
      act(() => {
        visibility = next;
        document.dispatchEvent(new Event("visibilitychange"));
      }),
    [Symbol.dispose]: () => spy.mockRestore(),
  };
}

async function phoneViewport(): Promise<AsyncDisposable> {
  const { innerWidth, innerHeight } = window;
  await page.viewport(375, 812);
  return { [Symbol.asyncDispose]: () => page.viewport(innerWidth, innerHeight) };
}

it("opens with one read of each list, no status check and no shared context page", async () => {
  using profile = setup({ environments: [environment("Studio Mac")], phones: [phone] });
  await using screen = await profile.open();

  await expect.element(screen.getByRole("heading", { name: "Studio Mac" })).toBeVisible();
  await expect.element(screen.getByText("Alerts: approvals, failures")).toBeVisible();
  expect(profile.requests.toSorted()).toEqual([READ_MACHINES, READ_ENVIRONMENTS, READ_PHONES]);
  expect(profile.statusCheck).not.toHaveBeenCalled();
  expect(profile.sharedContextPage).not.toHaveBeenCalled();
});

it("polls for machines only while the document is visible", async () => {
  const failing = new Set<string>();
  using profile = setup({ environments: [environment("Studio Mac")], failing });
  using visibility = documentVisibility();
  await using screen = await profile.open();
  await expect.element(screen.getByRole("heading", { name: "Studio Mac" })).toBeVisible();
  const machineReads = () => profile.requests.filter((request) => request === READ_MACHINES).length;

  await visibility.show("hidden");
  using _timers = fakeTimers();
  await visibility.show("visible");
  failing.add(READ_MACHINES);
  await act(() => vi.advanceTimersByTime(10_000));
  await vi.waitFor(() => expect(machineReads()).toBe(2));

  await visibility.show("hidden");
  await act(() => vi.advanceTimersByTime(30_000));
  await userEvent.click(screen.getByRole("button", { name: "Refresh" }));
  await vi.waitFor(() =>
    expect(profile.requests.filter((request) => request === READ_PHONES)).toHaveLength(2),
  );
  expect(machineReads()).toBe(3);
  await expect.element(screen.getByText("Machines waiting to join")).not.toBeInTheDocument();
  expect(profile.statusCheck).toHaveBeenCalledOnce();
});

it("keeps the last checks of one account while a refresh runs, and nothing for the next", async () => {
  using profile = setup({ environments: [environment("Build box"), environment("Zulu")] });
  using _signOut = vi
    .spyOn(GoTrueAdminApi.prototype, "signOut")
    .mockResolvedValue({ data: null, error: null });
  await using screen = await profile.open();
  await profile.showDiscovery(
    discoveryOf(online("Zulu", "Alpha"), online("Build box", "Build box")),
  );
  const shown = () => ({
    names: screen
      .getByRole("region", { name: "Registered environments" })
      .getByRole("heading", { level: 3 })
      .elements()
      .map((heading) => heading.textContent),
    facts: screen.getByText("macOS · CoCode 0.1.33 · Linked Oct 2, 2026").elements().length,
    checkTimes: screen.getByText(/^Checked \d+d ago$/).elements().length,
  });
  const checked = { names: ["Alpha", "Build box"], facts: 2, checkTimes: 1 };
  expect(shown()).toEqual(checked);

  await profile.showDiscovery({
    ...Discovery.EMPTY_RELAY_ENVIRONMENT_DISCOVERY_STATE,
    refreshing: true,
  });

  await expect.element(screen.getByRole("button", { name: "Refresh" })).toBeDisabled();
  expect(shown()).toEqual(checked);

  await userEvent.click(screen.getByRole("button", { name: "Sign out other devices" }));
  await userEvent.click(page.getByRole("alertdialog").getByRole("button", { name: "Sign out" }));
  const signOutResult = screen.getByText(/^Other sign-ins ended/);
  await expect.element(signOutResult).toBeVisible();

  await act(profile.switchAccount);

  await expect.element(signOutResult).not.toBeInTheDocument();
  await vi.waitFor(() =>
    expect(shown()).toEqual({ names: ["Build box", "Zulu"], facts: 0, checkTimes: 0 }),
  );
});

it("moves focus to the profile when the last waiting machine leaves, with no new list", async () => {
  const failing = new Set<string>();
  using profile = setup({
    environments: [environment("Studio Mac")],
    machines: [machine],
    failing,
  });
  await using screen = await profile.open();
  const reject = screen.getByRole("button", { name: "Reject" });
  await expect.element(reject).toHaveAccessibleDescription("build-07");

  failing.add(READ_MACHINES);
  await userEvent.click(reject);

  await expect.element(reject).not.toBeInTheDocument();
  await expect.element(screen.getByRole("region", { name: "Profile" })).toHaveFocus();
});

it("moves focus to the sign-in block after a sign-out", async () => {
  using profile = setup({ environments: [] });
  using _signOut = vi.spyOn(GoTrueClient.prototype, "signOut").mockImplementation(async () => {
    profile.endSession();
    return { error: null };
  });
  await using screen = await profile.open();

  await userEvent.click(screen.getByRole("button", { name: "Sign out on this device" }));
  await userEvent.click(page.getByRole("alertdialog").getByRole("button", { name: "Sign out" }));

  await expect.element(screen.getByText("Sign in to CoCode Connect")).toBeVisible();
  await expect.element(screen.getByRole("region", { name: "Profile" })).toHaveFocus();
});

it("says that a failed sign-out keeps the person signed in", async () => {
  using profile = setup({ environments: [] });
  using signOut = vi
    .spyOn(GoTrueClient.prototype, "signOut")
    .mockResolvedValue({ error: new AuthRetryableFetchError("Failed to fetch", 0) });
  await using screen = await profile.open();

  const button = screen.getByRole("button", { name: "Sign out on this device" });
  await userEvent.click(button);
  const dialog = page.getByRole("alertdialog", { name: "Sign out on this device?" });
  await expect.element(dialog).toBeVisible();
  expect(signOut).not.toHaveBeenCalled();
  await userEvent.click(dialog.getByRole("button", { name: "Sign out" }));

  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("You are still signed in. CoCode could not reach the sign-in service.");
  await expect.element(screen.getByRole("heading", { name: "Sam Rivera" })).toBeVisible();
  await expect.element(button).toHaveFocus();
  expect(signOut.mock.calls).toEqual([[{ scope: "local" }]]);
});

it.each([
  ["a local page", "", 0],
  ["the hosted app", "latest", 1],
])(
  "warns about command line tools only where a person approves them: %s",
  async (_page, channel, warnings) => {
    using profile = setup({ environments: [] });
    vi.stubEnv("VITE_HOSTED_APP_CHANNEL", channel);
    await using screen = await profile.open();

    await userEvent.click(screen.getByRole("button", { name: "Sign out other devices" }));
    const dialog = page.getByRole("alertdialog", { name: "Sign out other devices?" });

    await expect.element(dialog).toBeVisible();
    expect(dialog.getByText(/^Command line tools/).elements()).toHaveLength(warnings);
  },
);

it("shows a refused account once and keeps the way out", async () => {
  using profile = setup({ environments: [], refused: true });
  await using screen = await profile.open();

  await expect
    .element(screen.getByRole("heading", { name: "CoCode Connect did not accept this account" }))
    .toBeVisible();
  expect(screen.getByRole("alert").elements()).toHaveLength(1);
  await expect.element(screen.getByText("Registered environments")).not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("button", { name: "Sign out on this device" }))
    .toBeEnabled();
});

it("removes a deregistered environment and keeps focus in its section", async () => {
  using profile = setup({ environments: [environment("Build box"), environment("Studio Mac")] });
  await using screen = await profile.open();
  using notify = vi.spyOn(toastManager, "add").mockReturnValue("test");

  await userEvent.click(screen.getByRole("button", { name: "Deregister Studio Mac" }));
  await userEvent.click(page.getByRole("alertdialog").getByRole("button", { name: "Deregister" }));

  await expect.element(screen.getByRole("heading", { name: "Studio Mac" })).not.toBeInTheDocument();
  await expect.element(screen.getByRole("heading", { name: "Build box" })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Refresh" })).toHaveFocus();
  expect(profile.requests).toContain("DELETE /v1/client/environment-links/Studio%20Mac");
  expect(notify.mock.calls.map(([toast]) => [toast.type, toast.title])).toEqual([
    ["success", "Environment deregistered"],
  ]);
});

it("[control:remove-lost-phone] removes a lost phone after it says that a signed-in phone can come back", async () => {
  using profile = setup({
    environments: [],
    phones: [phone, { ...phone, deviceId: "phone-2", label: "Work iPhone" }],
  });
  await using screen = await profile.open();
  using notify = vi.spyOn(toastManager, "add").mockReturnValue("test");

  await userEvent.click(screen.getByRole("button", { name: "Remove iPhone", exact: true }));
  const dialog = page.getByRole("alertdialog");
  await expect
    .element(dialog.getByText(/^A phone that is still signed in can add itself again/))
    .toBeVisible();
  expect(profile.requests).not.toContain(REMOVE_PHONE);
  await userEvent.click(dialog.getByRole("button", { name: "Remove" }));

  await expect
    .element(screen.getByRole("heading", { name: "iPhone", exact: true }))
    .not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Remove Work iPhone" })).toHaveFocus();
  expect(profile.requests).toContain(REMOVE_PHONE);
  expect(notify.mock.calls.map(([toast]) => [toast.type, toast.title])).toEqual([
    ["success", "Phone removed"],
  ]);
});

it("turns off each change to the account lists while the device is offline", async () => {
  using profile = setup({
    environments: [environment("Studio Mac")],
    phones: [phone],
    network: "offline",
  });
  await using screen = await profile.open();

  await expect.element(screen.getByText(/^You are offline/)).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Deregister Studio Mac" }))
    .toBeDisabled();
  await expect.element(screen.getByRole("button", { name: "Remove iPhone" })).toBeDisabled();
});

it("wraps 12 long names on a phone without a sideways scroll", async () => {
  using profile = setup({
    environments: Array.from({ length: 12 }, (_, index) =>
      environment(`${index}-build-machine-with-a-long-unbroken-host-name.internal.example.test`),
    ),
  });
  await using _viewport = await phoneViewport();
  await using screen = await profile.open();
  await expect.element(screen.getByRole("heading", { name: /^11-build/ })).toBeInTheDocument();

  const scroller = screen.container.querySelector("[data-settings-page-scroll]");
  expect(scroller?.scrollWidth).toBe(scroller?.clientWidth);
  const cut = screen
    .getByRole("heading", { level: 3 })
    .elements()
    .filter((heading) => heading.scrollWidth > heading.clientWidth);
  expect(cut).toEqual([]);
});

it.each([
  ["registered-environments", "Registered environments"],
  ["registered-phones", "Phones registered for notifications"],
  ["sign-out", "Sign out"],
])("scrolls to #%s once the lists above it have loaded", async (anchor, section) => {
  using profile = setup({
    environments: Array.from({ length: 12 }, (_, index) => environment(`Machine ${index}`)),
  });
  await using _viewport = await phoneViewport();
  await using screen = await profile.open(`/#${anchor}`);

  await expect.element(screen.getByRole("heading", { name: "Machine 11" })).toBeInTheDocument();
  await expect.element(screen.getByRole("region", { name: section, exact: true })).toHaveFocus();
  await expect
    .element(screen.getByRole("heading", { name: section, exact: true }))
    .toBeInViewport();
});
