import { RegistryContext } from "@effect/atom-react";
import {
  type CloudAccountState,
  cloudAccountStateAtom,
  setManagedRelaySession,
} from "@cocode/client-runtime/relay";
import { EnvironmentId } from "@cocode/contracts/baseSchemas";
import {
  RelayAccessTokenType,
  type RelayClientDeviceRecord,
  type RelayClientEnvironmentRecord,
  type RelayDpopAccessTokenResponse,
  type RelayEnvironmentStatusResponse,
  type RelayHostRequest,
} from "@cocode/contracts/relay";
import { hostKeyThumbprint } from "@cocode/shared/hostRequest";
import * as Navigation from "@react-navigation/native";
import * as Network from "expo-network";
import * as SecureStore from "expo-secure-store";
import * as Base64Url from "effect/encoding/Base64Url";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { AccessibilityInfo, Alert } from "react-native";
import { expect, it, vi } from "vite-plus/test";

const { cloud, internet } = await vi.hoisted(async () => {
  const cloud = {
    supabase: { url: "https://auth.example.test", publishableKey: "publishable-key" },
    relay: { url: "https://relay.example.test" },
  };
  const internet = { answer: (_path: string): Response | null => null };
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", async (input: string | URL) => {
    const response = internet.answer(new URL(String(input)).pathname);
    if (response === null) throw new TypeError("The network connection was lost.");
    return response;
  });
  const { default: constants } = await import("expo-constants");
  if (constants.expoConfig) constants.expoConfig.extra = cloud;
  return { cloud, internet };
});

import { rootNavigationRef } from "../../../lib/rootNavigation";
import { NativeWorkspaceTabActivityContext } from "../../../native/v5-workspace-context";
import { loadOrCreateAgentAwarenessDeviceId } from "../../../persistence/imperative";
import { appAtomRegistry } from "../../../state/atom-registry";
import { relayEnvironmentDiscovery } from "../../../state/relay";
import { cloudAccountService } from "../../cloud/cloudAccountService";
import * as PublicConfig from "../../cloud/publicConfig";
import { SupabaseAuthProvider } from "../../cloud/supabaseAuth";
import { AccountRouteScreen, accountSheetPresentedAtom } from "../../layout/account-presentation";
import { AppearancePreferencesProvider } from "../appearance/AppearancePreferencesProvider";
import { SettingsEnvironmentFilterProvider } from "../settings-environment-filter";
import { SettingsRouteScreen } from "../SettingsRouteScreen";
import { SettingsProfileRouteScreen } from "./SettingsProfileRouteScreen";
import { PHONE_REGISTRATION } from "./useProfileSources";

const USER_ID = "user-sam";
const NOW = Date.parse("2026-12-24T12:00:00.000Z");
const ACCESS_TOKEN = [
  JSON.stringify({ alg: "HS256" }),
  JSON.stringify({ sub: USER_ID, role: "authenticated", aud: "authenticated" }),
  "signature",
]
  .map((part) => Base64Url.encode(part))
  .join(".");
const STORED_SESSION = "sb-auth-auth-token";
const ENVIRONMENTS = "/v1/environments";
const HOST_REQUESTS = "/v1/client/host-requests";
const PHONES = "/v2/client/devices";
const SHARED_CONTEXT = "/v1/shared-context/queries";
const RELAY_TOKEN = "/v1/client/dpop-token";
const ACCOUNT_LISTS = [ENVIRONMENTS, HOST_REQUESTS, PHONES];

type Status = ReturnType<typeof PHONE_REGISTRATION.getStatus>;
interface Shown {
  readonly focused: boolean;
  readonly tab: { readonly active: boolean } | null;
}
const VISIBLE: Shown = { focused: true, tab: null };

function joinRequest(requestId: string, hostName: string): RelayHostRequest {
  const environmentPublicKey = "YWJj";
  return {
    requestId,
    status: "pending",
    environmentId: EnvironmentId.make(hostName),
    environmentPublicKey,
    hostKeyThumbprint: hostKeyThumbprint(environmentPublicKey) ?? "",
    managedTunnelsEnabled: true,
    reported: { hostName, platform: "linux", arch: "x64", version: "0.1.33" },
    observed: null,
    createdAt: "2026-12-24T11:56:00.000Z",
    lastSeenAt: "2026-12-24T11:59:00.000Z",
    expiresAt: "2026-12-24T12:26:00.000Z",
    decidedAt: null,
  };
}
const BUILD_07 = joinRequest("hr_aaaaaaaaaaaaaaaa", "build-07");
const BUILD_08 = joinRequest("hr_bbbbbbbbbbbbbbbb", "build-08");

const phoneRecord = (deviceId: string): RelayClientDeviceRecord => ({
  deviceId,
  label: "Sam's iPhone",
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
  updatedAt: "2026-12-21T09:00:00.000Z",
});

const STUDIO_MAC: RelayClientEnvironmentRecord = {
  environmentId: EnvironmentId.make("studio-mac"),
  label: "Old name",
  endpoint: {
    httpBaseUrl: "https://studio-mac.example.test",
    wsBaseUrl: "wss://studio-mac.example.test",
    providerKind: "cloudflare_tunnel",
  },
  linkedAt: "2026-10-02T09:00:00.000Z",
};
const STUDIO_MAC_ONLINE: RelayEnvironmentStatusResponse = {
  environmentId: STUDIO_MAC.environmentId,
  endpoint: STUDIO_MAC.endpoint,
  status: "online",
  checkedAt: "2026-12-24T11:57:00.000Z",
  descriptor: {
    environmentId: STUDIO_MAC.environmentId,
    label: "Studio Mac",
    platform: { os: "darwin", arch: "arm64" },
    serverVersion: "0.1.33",
    capabilities: { repositoryIdentity: true },
  },
};
const RELAY_ACCESS: RelayDpopAccessTokenResponse = {
  access_token: "relay-token",
  issued_token_type: RelayAccessTokenType,
  token_type: "DPoP",
  expires_in: 1_800,
  scope: "environment:status environment:connect",
};

const REFUSAL = {
  _tag: "RelayAuthInvalidError",
  code: "auth_invalid",
  reason: "invalid_bearer",
  traceId: "trace-1",
};

interface Options {
  readonly screen?: ReactNode;
  readonly configured?: false;
  readonly environments?: ReadonlyArray<RelayClientEnvironmentRecord>;
  readonly session?: "none" | "expired";
  readonly account?: CloudAccountState;
  readonly refused?: true;
  readonly requests?: ReadonlyArray<RelayHostRequest>;
  readonly shown?: Shown;
  readonly status?: Status;
}

const ACCOUNTS = {
  stored: { _tag: "Active", accountId: USER_ID },
  none: { _tag: "SignedOut" },
  expired: { _tag: "Unobserved" },
} as const satisfies Record<string, CloudAccountState>;

async function profilePage(options: Options = {}) {
  await using setup = new AsyncDisposableStack();
  await loadOrCreateAgentAwarenessDeviceId();
  vi.useFakeTimers({ now: NOW });
  setup.defer(async () => {
    appAtomRegistry.reset();
    await vi.advanceTimersByTimeAsync(10);
    vi.useRealTimers();
  });

  let reads: string[] = [];
  const unreachable = new Set<string>();
  let isRefused = options.refused ?? false;
  let requests = options.requests ?? [];
  const phones: RelayClientDeviceRecord[] = [];
  internet.answer = (path) => {
    reads.push(path);
    if (unreachable.has(path)) return null;
    if (isRefused && ACCOUNT_LISTS.includes(path)) return Response.json(REFUSAL, { status: 401 });
    const [, decidedId, verb] =
      /^\/v1\/client\/host-requests\/(\w+)\/(approve|reject)$/.exec(path) ?? [];
    if (decidedId !== undefined) {
      const status = verb === "approve" ? "approved" : "rejected";
      const decided = requests.map((request): RelayHostRequest =>
        request.requestId === decidedId ? { ...request, status } : request,
      );
      requests = decided.filter((request) => request.status !== "rejected");
      return Response.json(decided.find(({ requestId }) => requestId === decidedId));
    }
    const removedId = /^\/v1\/client\/devices\/(.+)$/.exec(path)?.[1];
    if (removedId !== undefined) {
      phones.splice(
        phones.findIndex(({ deviceId }) => deviceId === removedId),
        1,
      );
      return Response.json({ ok: true });
    }
    switch (path) {
      case ENVIRONMENTS:
        return Response.json({ environments: options.environments ?? [] });
      case `${ENVIRONMENTS}/${STUDIO_MAC.environmentId}/status`:
        return Response.json(STUDIO_MAC_ONLINE);
      case RELAY_TOKEN:
        return Response.json(RELAY_ACCESS);
      case HOST_REQUESTS:
        return Response.json({ requests });
      case PHONES:
        return Response.json({ devices: phones });
      default:
        return null;
    }
  };

  setup
    .use(vi.spyOn(PublicConfig, "hasCloudPublicConfig"))
    .mockReturnValue(options.configured ?? true);
  const isFocused = setup.use(vi.spyOn(Navigation, "useIsFocused"));
  const announce = setup.use(vi.spyOn(AccessibilityInfo, "announceForAccessibility"));
  const sendFocus = setup.use(vi.spyOn(AccessibilityInfo, "sendAccessibilityEvent"));
  const alert = setup.use(vi.spyOn(Alert, "alert"));
  const retryAccount = setup.use(vi.spyOn(cloudAccountService, "retry"));
  const register = setup.use(vi.spyOn(PHONE_REGISTRATION, "send"));
  const navigate = setup.use(vi.spyOn(rootNavigationRef, "dispatch"));
  const networkListeners = setup.use(vi.spyOn(Network, "addNetworkStateListener")).mock.calls;

  let status: Status = options.status ?? "registered";
  const statusListeners = new Set<() => void>();
  setup.use(vi.spyOn(PHONE_REGISTRATION, "getStatus")).mockImplementation(() => status);
  setup.use(vi.spyOn(PHONE_REGISTRATION, "subscribe")).mockImplementation((listener) => {
    statusListeners.add(listener);
    return () => statusListeners.delete(listener);
  });

  if (options.session !== "none") {
    await SecureStore.setItemAsync(
      STORED_SESSION,
      JSON.stringify({
        access_token: ACCESS_TOKEN,
        refresh_token: "refresh-token",
        token_type: "bearer",
        expires_in: 86_400,
        expires_at: NOW / 1_000 + (options.session === "expired" ? -60 : 86_400),
        user: { id: USER_ID, email: "sam.rivera@example.com" },
      }),
    );
    setup.defer(() => SecureStore.deleteItemAsync(STORED_SESSION));
  }

  const account = options.account ?? ACCOUNTS[options.session ?? "stored"];
  appAtomRegistry.set(cloudAccountStateAtom, account);
  const openRelaySession = (accountId: string) =>
    setManagedRelaySession(appAtomRegistry, {
      accountId,
      readClerkToken: () => Promise.resolve(ACCESS_TOKEN),
    });
  if ("accountId" in account) openRelaySession(account.accountId);
  appAtomRegistry.mount(relayEnvironmentDiscovery.stateValueAtom);
  await vi.advanceTimersByTimeAsync(10);
  reads = [];

  const host = document.createElement("div");
  const root = createRoot(host);
  setup.defer(() => act(async () => root.unmount()));
  const show = ({ focused, tab }: Shown) =>
    act(async () => {
      isFocused.mockReturnValue(focused);
      root.render(
        <RegistryContext.Provider value={appAtomRegistry}>
          <SupabaseAuthProvider
            url={cloud.supabase.url}
            publishableKey={cloud.supabase.publishableKey}
          >
            <AppearancePreferencesProvider>
              <NativeWorkspaceTabActivityContext.Provider
                value={tab === null ? null : { ...tab, isActive: () => tab.active }}
              >
                <SettingsEnvironmentFilterProvider open>
                  {options.screen ?? <SettingsProfileRouteScreen />}
                </SettingsEnvironmentFilterProvider>
              </NativeWorkspaceTabActivityContext.Provider>
            </AppearancePreferencesProvider>
          </SupabaseAuthProvider>
        </RegistryContext.Provider>,
      );
      await vi.advanceTimersByTimeAsync(10);
    });
  await show(options.shown ?? VISIBLE);

  const open = setup.move();
  return {
    show,
    phones,
    register,
    retryAccount,
    text: () => host.textContent,
    count: (path: string) => reads.filter((read) => read === path).length,
    announcements: () => announce.mock.calls.map(([text]) => text),
    focusedText: () =>
      sendFocus.mock.calls.map(([target]) => String(Reflect.get(target, "textContent"))),
    opened: () => [
      ...(appAtomRegistry.get(accountSheetPresentedAtom) ? ["sign-in sheet"] : []),
      ...navigate.mock.calls.map(([action]) => openedRoute(action)),
    ],
    leave: () => act(async () => root.unmount()),
    pass: (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms)),
    press: (label: string) =>
      act(async () => {
        const button = host.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`);
        if (button === null) throw new Error(`The page has no ${label} button.`);
        button.click();
        await vi.advanceTimersByTimeAsync(10);
      }),
    dialogs: () => alert.mock.calls.map(([title]) => title),
    answerDialog: (label: string) =>
      act(async () => {
        const buttons = alert.mock.lastCall?.[2] ?? [];
        buttons.find(({ text }) => text === label)?.onPress?.();
        await vi.advanceTimersByTimeAsync(10);
      }),
    lose: (path: string) => void unreachable.add(path),
    accept: () => {
      isRefused = false;
    },
    switchRelayAccount: (accountId: string) =>
      act(async () => {
        openRelaySession(accountId);
        await vi.advanceTimersByTimeAsync(10);
      }),
    changeStatus: (next: Status) =>
      act(async () => {
        status = next;
        for (const listener of statusListeners) listener();
        await vi.advanceTimersByTimeAsync(10);
      }),
    goOffline: () =>
      act(async () => {
        for (const [listener] of networkListeners) listener({ isConnected: false });
        await vi.advanceTimersByTimeAsync(10);
      }),
    [Symbol.asyncDispose]: () => open.disposeAsync(),
  };
}

function openedRoute(action: Parameters<typeof rootNavigationRef.dispatch>[0]) {
  const payload = typeof action === "function" ? undefined : action.payload;
  if (payload === undefined) return undefined;
  if ("routes" in payload && Array.isArray(payload.routes)) return payload.routes.at(-1)?.name;
  return "name" in payload ? payload.name : undefined;
}

const FAILED: CloudAccountState = {
  _tag: "Failed",
  accountId: USER_ID,
  step: {
    _tag: "SignIn",
    accountId: USER_ID,
    switchFromAccountId: null,
    isAccountTransition: false,
  },
};

it.each<{
  readonly state: string;
  readonly options: Options;
  readonly title: string;
  readonly signsOut: boolean;
}>([
  {
    state: "unavailable",
    options: { configured: false },
    title: "CoCode Connect is not set up",
    signsOut: false,
  },
  {
    state: "checking",
    options: { session: "expired" },
    title: "Checking your sign-in",
    signsOut: false,
  },
  {
    state: "signed-out",
    options: { session: "none" },
    title: "Sign in to CoCode Connect",
    signsOut: false,
  },
  {
    state: "preparing",
    options: { account: { _tag: "Activating", accountId: USER_ID } },
    title: "Preparing your account",
    signsOut: true,
  },
  {
    state: "not-prepared",
    options: { account: FAILED },
    title: "Could not finish signing in on this device",
    signsOut: true,
  },
  {
    state: "refused",
    options: { refused: true },
    title: "CoCode Connect did not accept this account",
    signsOut: true,
  },
  { state: "open", options: {}, title: "No environments yet", signsOut: true },
])("draws the $state state", async ({ options, title, signsOut }) => {
  await using page = await profilePage(options);
  expect(page.text()).toContain(title);
  expect(page.text()?.includes("Sign out on this device")).toBe(signsOut);
});

it("never asks for a sign-in when the sign-in service does not answer", async () => {
  await using page = await profilePage({ session: "expired" });
  await page.pass(60_000);
  expect(page.text()).toContain("CoCode cannot confirm your sign-in");
});

const SIGN_IN_PHASES = [
  {
    phase: "signed in",
    options: {},
    settleMs: 0,
    row: "Profile, sam.rivera@example.com",
    opens: "SettingsProfile",
  },
  {
    phase: "signed out",
    options: { session: "none" },
    settleMs: 0,
    row: "Profile, Sign in",
    opens: "sign-in sheet",
  },
  {
    phase: "checking",
    options: { session: "expired" },
    settleMs: 0,
    row: "Profile, Checking",
    opens: "SettingsProfile",
  },
  {
    phase: "unconfirmed",
    options: { session: "expired" },
    settleMs: 60_000,
    row: "Profile, Not confirmed",
    opens: "SettingsProfile",
  },
] as const;

it.each(SIGN_IN_PHASES)("opens $opens from the Settings row while $phase", async (phase) => {
  await using page = await profilePage({ ...phase.options, screen: <SettingsRouteScreen /> });
  await page.pass(phase.settleMs);
  await page.press(phase.row);
  expect(page.opened()).toEqual([phase.opens]);
});

it.each(SIGN_IN_PHASES)(
  "opens $opens after a settings/auth link leaves while $phase",
  async (phase) => {
    await using page = await profilePage({ ...phase.options, screen: <AccountRouteScreen /> });
    await page.pass(phase.settleMs);
    expect(page.opened()).toEqual([]);
    await page.leave();
    expect(page.opened()).toEqual([phase.opens]);
  },
);

it("runs a failed account activation again on Try again", async () => {
  await using page = await profilePage({ account: FAILED });
  await page.press("Try again");
  expect(page.retryAccount).toHaveBeenCalledOnce();
});

it("clears the refusal of every list when the relay accepts the account again", async () => {
  await using page = await profilePage({ refused: true });
  page.accept();
  await page.press("Try again");
  expect(page.text()).toContain("No environments yet");
  expect(page.text()).toContain("This device is not registered for notifications.");
  expect(page.text()).not.toContain("Relay rejected the cloud session token.");
});

it("reads nothing in a tab that nobody opened, and reads each list once when it opens", async () => {
  await using page = await profilePage({
    shown: { focused: true, tab: { active: false } },
    status: "pending",
    requests: [BUILD_07],
  });
  await page.changeStatus("registered");
  await page.pass(30_000);
  const reads = () => [ENVIRONMENTS, HOST_REQUESTS, PHONES, SHARED_CONTEXT].map(page.count);
  expect(reads()).toEqual([0, 0, 0, 0]);
  expect(page.text()).toContain("Loading your environments");

  await page.show({ focused: true, tab: { active: true } });
  expect(reads()).toEqual([1, 1, 1, 1]);
  expect(page.text()).toContain("build-07");
});

it.each<{ readonly cover: string; readonly shown: Shown }>([
  { cover: "another page", shown: { focused: false, tab: null } },
  { cover: "another iPad tab", shown: { focused: true, tab: { active: false } } },
])("keeps its rows and stops the poll while $cover covers it", async ({ shown }) => {
  await using page = await profilePage({ requests: [BUILD_07] });
  await page.pass(10_000);
  expect(page.count(HOST_REQUESTS)).toBe(2);

  await page.show(shown);
  await page.pass(60_000);
  expect(page.count(HOST_REQUESTS)).toBe(2);
  expect(page.text()).toContain("build-07");
});

it("says nothing to VoiceOver while it is covered", async () => {
  await using page = await profilePage();
  const before = page.announcements();
  await page.show({ focused: false, tab: null });
  await page.goOffline();
  await page.changeStatus("failed");
  expect(page.text()).toContain("You are offline. This is what loaded last.");
  expect(page.announcements()).toEqual(before);

  await page.show(VISIBLE);
  expect(page.announcements().slice(before.length)).toContain(
    "You are offline. This is what loaded last.",
  );
});

it("moves the VoiceOver focus to a section that stays after each Reject, with no new list", async () => {
  await using page = await profilePage({ requests: [BUILD_07, BUILD_08] });
  page.lose(HOST_REQUESTS);
  await page.press("Reject");
  expect(page.text()).toContain("Could not refresh. This list is from less than a minute ago.");
  await page.press("Reject");
  expect(page.text()).not.toContain("Machines waiting to join");
  expect(page.focusedText()).toEqual([
    expect.stringMatching(/^Machines waiting to join.*build-08/),
    expect.stringMatching(/^Registered environments/),
  ]);
});

it("tells VoiceOver that an added machine still has to connect", async () => {
  await using page = await profilePage({ requests: [BUILD_07] });
  await page.press("Add machine");
  expect(page.text()).toContain("Waiting for the machine to connect");
  expect(page.announcements()).toContain("Waiting for the machine to connect");
});

it("keeps the last check of one account when a refresh gets no answer", async () => {
  await using page = await profilePage({ environments: [STUDIO_MAC] });
  const lastCheck = "Studio MacmacOS · CoCode 0.1.33 · Linked Oct 2, 2026Online";
  expect(page.text()).toContain(lastCheck);

  page.lose(ENVIRONMENTS);
  await page.press("RefreshControl");
  expect(page.text()).toContain("Could not refresh.");
  expect(page.text()).toContain(lastCheck);

  await page.switchRelayAccount("user-alex");
  await page.switchRelayAccount(USER_ID);
  expect(page.text()).toContain("Old nameLinked Oct 2, 2026Unknown");
});

const NOT_REGISTERED = "This device is not registered for notifications.";

it("lists this phone after Register again, although its status does not change", async () => {
  await using page = await profilePage();
  expect(page.text()).toContain(NOT_REGISTERED);

  const deviceId = await loadOrCreateAgentAwarenessDeviceId();
  page.register.mockImplementation(async () => {
    page.phones.push(phoneRecord(deviceId));
    return "accepted";
  });
  await page.press("Register again");
  expect(page.text()).toMatch(/Sam's iPhone[^]*Updated Dec 21, 2026This device/);
  expect(page.text()).not.toContain(NOT_REGISTERED);
  expect(page.count(PHONES)).toBe(2);
});

it("keeps Register again and says that it failed, although the status stays registered", async () => {
  await using page = await profilePage();
  page.register.mockResolvedValue("refused");
  await page.press("Register again");
  expect(page.text()).toContain("CoCode could not register this device for notifications.");
  await page.press("Register again");
  expect(page.register).toHaveBeenCalledTimes(2);
});

it("lists this phone when its first registration ends after the list loaded", async () => {
  await using page = await profilePage({ status: "pending" });
  expect(page.text()).toContain("Registering this device for notifications");

  page.phones.push(phoneRecord(await loadOrCreateAgentAwarenessDeviceId()));
  await page.changeStatus("registered");
  expect(page.text()).toContain("Sam's iPhone");
});

it("removes another phone after a question, and offers no Remove for this phone", async () => {
  await using page = await profilePage();
  const lost = { ...phoneRecord("lost-phone"), label: "Lost iPhone" };
  page.phones.push(lost, phoneRecord(await loadOrCreateAgentAwarenessDeviceId()));
  await page.press("RefreshControl");
  const removal = "/v1/client/devices/lost-phone";

  await page.press("Remove");
  expect(page.dialogs()).toEqual([expect.stringMatching(/^Remove .*Lost iPhone/)]);
  expect(page.count(removal)).toBe(0);

  await page.answerDialog("Remove");
  expect(page.count(removal)).toBe(1);
  expect(page.text()).not.toContain("Lost iPhone");
  expect(page.text()).toContain("Sam's iPhone");
  expect(page.focusedText()).toEqual([
    expect.stringMatching(/^Phones registered for notifications/),
  ]);
});

it("turns Deregister and Remove off while it is offline", async () => {
  await using page = await profilePage({ environments: [STUDIO_MAC] });
  page.phones.push({ ...phoneRecord("lost-phone"), label: "Lost iPhone" });
  await page.press("RefreshControl");
  await page.press("Deregister");
  await page.press("Remove");
  const questions = [
    expect.stringMatching(/^Deregister .*Studio Mac/),
    expect.stringMatching(/^Remove .*Lost iPhone/),
  ];
  expect(page.dialogs()).toEqual(questions);

  await page.goOffline();
  await page.press("Deregister");
  await page.press("Remove");
  expect(page.dialogs()).toEqual(questions);
});

it("asks before it signs out, and says when the sign-out failed", async () => {
  await using page = await profilePage();
  await page.press("Sign out on this device");
  expect(page.dialogs()).toEqual(["Sign out on this device?"]);
  expect(page.count("/auth/v1/logout")).toBe(0);

  await page.answerDialog("Sign out");
  expect(page.count("/auth/v1/logout")).toBe(1);
  expect(page.text()).toContain(
    "You are still signed in. CoCode could not reach the sign-in service.",
  );
});
