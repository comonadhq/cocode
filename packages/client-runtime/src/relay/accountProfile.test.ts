import { EnvironmentId } from "@cocode/contracts/baseSchemas";
import {
  RelayAuthInvalidError,
  type RelayClientDeviceRecord,
  type RelayClientEnvironmentRecord,
  type RelayEnvironmentStatusResponse,
  type RelayHostRequest,
} from "@cocode/contracts/relay";
import { mSource } from "gt-i18n";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { describe, expect, it } from "vite-plus/test";

import { ConnectionTransientError } from "../connection/model.ts";
import {
  accountIdentity,
  createLastChecksAtom,
  describeProfile,
  type ProfileSources,
  signInPhase,
} from "./accountProfile.ts";
import {
  checkedText,
  deregisterText,
  environmentFacts,
  joinCommand,
  linkText,
  otherDevicesDoneText,
  phoneAlerts,
  phonesFooter,
  phoneSystem,
  phoneUpdated,
  presenceNote,
  presenceTone,
  presenceWord,
  requestFacts,
  signOutFailedText,
  signOutText,
} from "./accountProfileText.ts";
import type { CloudAccountState } from "./cloudAccountService.ts";
import {
  EMPTY_RELAY_ENVIRONMENT_DISCOVERY_STATE,
  type RelayDiscoveredEnvironment,
  type RelayEnvironmentDiscoveryState,
} from "./discovery.ts";
import * as ManagedRelay from "./managedRelay.ts";
import { setManagedRelaySession } from "./managedRelayState.ts";

const NOW = Date.parse("2026-12-24T12:00:00.000Z");
const minutesAgo = (minutes: number) =>
  DateTime.formatIso(DateTime.makeUnsafe(NOW - minutes * 60_000));

const user = {
  id: "user-sam",
  email: "sam.rivera@example.com",
  user_metadata: { full_name: "Sam Rivera" },
  identities: [{ provider: "google" }],
};
const auth = { isLoaded: true, authConfirmed: true, user };
const signedOut = { ...auth, user: null };

const tunnel = (name: string, id = name): RelayClientEnvironmentRecord => ({
  environmentId: EnvironmentId.make(id),
  label: name,
  endpoint: {
    httpBaseUrl: `https://${id}.example.test`,
    wsBaseUrl: `wss://${id}.example.test`,
    providerKind: "cloudflare_tunnel",
  },
  linkedAt: "2026-10-02T09:00:00.000Z",
});
const activityOnly = (name: string): RelayClientEnvironmentRecord => {
  const record = tunnel(name);
  return { ...record, endpoint: { ...record.endpoint, providerKind: "manual" } };
};

const answered = (
  environment: RelayClientEnvironmentRecord,
  status: Partial<RelayEnvironmentStatusResponse> & { readonly status: "online" | "offline" },
): RelayDiscoveredEnvironment => ({
  environment,
  availability: status.status,
  status: Option.some({
    environmentId: environment.environmentId,
    endpoint: environment.endpoint,
    checkedAt: minutesAgo(3),
    ...status,
  }),
  error: Option.none(),
});
const checking = (environment: RelayClientEnvironmentRecord): RelayDiscoveredEnvironment => ({
  environment,
  availability: "checking",
  status: Option.none(),
  error: Option.none(),
});
const checkFailed = (environment: RelayClientEnvironmentRecord): RelayDiscoveredEnvironment => ({
  ...checking(environment),
  availability: "error",
  error: Option.some(
    new ConnectionTransientError({
      reason: "timeout",
      detail: "The status check timed out.",
      traceId: "trace-check",
    }),
  ),
});
const discovery = (
  entries: ReadonlyArray<RelayDiscoveredEnvironment>,
  refreshing = false,
): RelayEnvironmentDiscoveryState => ({
  ...EMPTY_RELAY_ENVIRONMENT_DISCOVERY_STATE,
  environments: new Map(entries.map((entry) => [entry.environment.environmentId, entry])),
  listed: true,
  refreshing,
});

function checksAfter(
  steps: ReadonlyArray<readonly [accountId: string, state: RelayEnvironmentDiscoveryState]>,
): RelayEnvironmentDiscoveryState {
  const registry = AtomRegistry.make();
  const current = Atom.make(EMPTY_RELAY_ENVIRONMENT_DISCOVERY_STATE);
  const checks = createLastChecksAtom(current);
  registry.mount(checks);
  for (const [accountId, state] of steps) {
    setManagedRelaySession(registry, { accountId, readClerkToken: () => Promise.resolve(null) });
    registry.set(current, state);
  }
  return registry.get(checks);
}

const phone = (
  name: string,
  notifications: Partial<RelayClientDeviceRecord["notifications"]> = {},
): RelayClientDeviceRecord => ({
  deviceId: name,
  label: name,
  platform: "ios",
  iosMajorVersion: 27,
  appVersion: "0.1.33",
  notifications: {
    enabled: true,
    notifyOnApproval: false,
    notifyOnInput: false,
    notifyOnCompletion: false,
    notifyOnFailure: false,
    ...notifications,
  },
  liveActivities: { enabled: true },
  updatedAt: "2026-11-12T10:00:00.000Z",
});

const hostRequest: RelayHostRequest = {
  requestId: "hr_1234567890abcdef",
  environmentId: EnvironmentId.make("build-07"),
  environmentPublicKey: "YWJj",
  hostKeyThumbprint: "thumbprint",
  reported: { hostName: "build-07", platform: "linux", arch: "x64", version: "0.1.33" },
  status: "pending",
  managedTunnelsEnabled: true,
  observed: null,
  createdAt: minutesAgo(4),
  lastSeenAt: minutesAgo(1),
  expiresAt: minutesAgo(-30),
  decidedAt: null,
};

const loaded = <Row>(...rows: ReadonlyArray<Row>) => AsyncResult.success(rows, { timestamp: NOW });
const refreshFailed = <Row>(rows: ReadonlyArray<Row>, waiting: boolean) =>
  AsyncResult.fail(outage, { previousSuccess: Option.some(loaded(...rows)), waiting });
const refusal = new ManagedRelay.ManagedRelayRequestFailedError({
  action: "list relay-managed environments",
  cause: "refused",
  traceId: "trace-refused",
  relayError: new RelayAuthInvalidError({
    code: "auth_invalid",
    reason: "invalid_bearer",
    traceId: "trace-refused",
  }),
});
const outage = new ManagedRelay.ManagedRelayRequestFailedError({
  action: "load machine requests",
  cause: "outage",
  status: 500,
  traceId: "trace-outage",
});

const sources: ProfileSources = {
  availability: "available",
  auth,
  account: { _tag: "Active", accountId: user.id },
  relayAccountId: user.id,
  requests: loaded(),
  environments: loaded(),
  phones: loaded(),
  discovery: discovery([]),
  connectedHere: new Set(),
  deviceOffline: false,
  sharedContext: "signed-out",
  thisPhone: null,
};

const describeWith = (overrides: Partial<ProfileSources>) =>
  describeProfile({ ...sources, ...overrides });
const connectWith = (overrides: Partial<ProfileSources>) => {
  const view = describeWith(overrides);
  return view.kind === "signed-in" ? view.connect : view;
};
const openWith = (overrides: Partial<ProfileSources>) => {
  const connect = connectWith(overrides);
  if (connect.kind !== "open") throw new Error(`The page is ${connect.kind}`);
  return connect;
};
const environmentRows = (overrides: Partial<ProfileSources>) => {
  const { environments } = openWith(overrides);
  if (environments.kind !== "loaded") throw new Error(`The list is ${environments.kind}`);
  return environments.rows;
};
const words = (overrides: Partial<ProfileSources>) =>
  environmentRows(overrides).map((row) => `${row.name}: ${presenceWord(row.presence, mSource)}`);
const thisPhoneWith = (
  status: "unknown" | "pending" | "registered" | "failed",
  phones: ProfileSources["phones"],
) => openWith({ phones, thisPhone: { deviceId: "Mine", status } }).thisPhone;

const studio = tunnel("Studio Mac");
const laptop = tunnel("Travel laptop");
const buildBox = activityOnly("Build box");
const descriptor = {
  environmentId: studio.environmentId,
  label: "Studio Mac (live)",
  platform: { os: "darwin", arch: "arm64", machine: "mac-studio" },
  serverVersion: "0.1.33",
  capabilities: { repositoryIdentity: true },
} satisfies RelayEnvironmentStatusResponse["descriptor"];

describe("describeProfile", () => {
  it.each<readonly [name: string, actual: () => unknown, expected: unknown]>([
    [
      "names the address where sign-in cannot run, before it reads the sign-in",
      () => describeWith({ availability: "origin-not-supported", auth: signedOut }),
      { kind: "unavailable", reason: "origin-not-supported" },
    ],
    [
      "checks until the sign-in is loaded",
      () => describeWith({ auth: { ...signedOut, isLoaded: false } }),
      { kind: "checking" },
    ],
    [
      "does not call an unconfirmed session signed out",
      () => describeWith({ auth: { ...signedOut, authConfirmed: false } }),
      { kind: "unconfirmed" },
    ],
    ["shows a confirmed sign-out", () => describeWith({ auth: signedOut }), { kind: "signed-out" }],
    [
      "keeps a stored session that is not confirmed",
      () => signInPhase({ ...auth, authConfirmed: false }),
      "signed-in",
    ],
    [
      "ends the wait when the activation fails",
      () =>
        connectWith({
          account: {
            _tag: "Failed",
            accountId: user.id,
            step: {
              _tag: "SignIn",
              accountId: user.id,
              switchFromAccountId: null,
              isAccountTransition: true,
            },
            wasActive: false,
          },
          relayAccountId: null,
        }),
      { kind: "not-prepared" },
    ],
    [
      "shows one refusal in place of the lists",
      () =>
        connectWith({ environments: AsyncResult.fail(refusal), phones: AsyncResult.fail(refusal) }),
      { kind: "refused", traceId: "trace-refused" },
    ],
    [
      "keeps rows, their time and the failure until a retry answers, and says offline only once",
      () =>
        [{}, { waiting: true }, { deviceOffline: true }].map(({ waiting = false, ...device }) => {
          const { environments } = openWith({
            ...device,
            environments: refreshFailed([studio], waiting),
          });
          if (environments.kind !== "loaded") return environments.kind;
          const { rows, loadedAt, refresh } = environments;
          return [rows.length, loadedAt, refresh.kind, "retrying" in refresh && refresh.retrying];
        }),
      [
        [1, NOW, "failed", false],
        [1, NOW, "failed", true],
        [1, NOW, "idle", false],
      ],
    ],
    [
      "keeps a failure of the join requests in its own section",
      () => {
        const { requests, environments, phones } = openWith({
          requests: AsyncResult.fail(outage),
          environments: loaded(studio),
        });
        return [
          requests.kind === "failed" && [requests.failure.traceId, requests.retrying],
          environments.kind,
          phones.kind,
        ];
      },
      [["trace-outage", false], "loaded", "loaded"],
    ],
    [
      "separates a first load, a retry and a refresh",
      () => {
        const { requests, environments, phones } = openWith({
          requests: AsyncResult.success([hostRequest], { waiting: true, timestamp: NOW }),
          environments: AsyncResult.initial(true),
          phones: AsyncResult.fail(outage, { waiting: true }),
        });
        return [requests, environments, phones.kind === "failed" && phones.retrying];
      },
      [
        { kind: "loaded", rows: [hostRequest], loadedAt: NOW, refresh: { kind: "running" } },
        { kind: "loading" },
        true,
      ],
    ],
    [
      "says Activity only while discovery holds an error for that link",
      () =>
        words({ environments: loaded(buildBox), discovery: discovery([checkFailed(buildBox)]) }),
      ["Build box: Activity only"],
    ],
    [
      "puts a live connection before an offline check",
      () =>
        words({
          environments: loaded(studio, buildBox),
          discovery: discovery([answered(studio, { status: "offline" })]),
          connectedHere: new Set([studio.environmentId, buildBox.environmentId]),
        }),
      ["Build box: Connected", "Studio Mac: Connected"],
    ],
    [
      "says Checking only while a check runs",
      () =>
        [true, false].map((refreshing) =>
          words({
            environments: loaded(studio, laptop),
            discovery: discovery([checking(studio)], refreshing),
          }),
        ),
      [
        ["Studio Mac: Checking", "Travel laptop: Checking"],
        ["Studio Mac: Unknown", "Travel laptop: Unknown"],
      ],
    ],
    [
      "keeps the last check until a new one answers",
      () => {
        const last = discovery([
          answered(studio, { status: "online", descriptor }),
          answered(laptop, { status: "offline" }),
        ]);
        return [
          { ...EMPTY_RELAY_ENVIRONMENT_DISCOVERY_STATE, refreshing: true },
          { ...EMPTY_RELAY_ENVIRONMENT_DISCOVERY_STATE, offline: true },
          discovery([checking(studio), checking(laptop)], true),
          discovery([checkFailed(studio), checking(laptop)], true),
          discovery([answered(studio, { status: "offline" })]),
        ].map((current) =>
          words({
            environments: loaded(studio, laptop),
            discovery: checksAfter([
              [user.id, last],
              [user.id, current],
            ]),
          }),
        );
      },
      [
        ["Studio Mac (live): Online", "Travel laptop: Offline"],
        ["Studio Mac (live): Online", "Travel laptop: Offline"],
        ["Studio Mac (live): Online", "Travel laptop: Offline"],
        ["Studio Mac (live): Unknown", "Travel laptop: Offline"],
        ["Studio Mac: Offline", "Travel laptop: Unknown"],
      ],
    ],
    [
      "forgets the last checks of an account when another one opens",
      () => {
        const last = discovery([answered(studio, { status: "online" })]);
        const empty = EMPTY_RELAY_ENVIRONMENT_DISCOVERY_STATE;
        const refreshing = { ...empty, refreshing: true };
        return [
          checksAfter([
            [user.id, last],
            ["user-alex", refreshing],
          ]),
          checksAfter([
            [user.id, last],
            ["user-alex", empty],
            [user.id, refreshing],
          ]),
        ].map((checks) => words({ environments: loaded(studio), discovery: checks }));
      },
      [["Studio Mac: Checking"], ["Studio Mac: Checking"]],
    ],
    [
      "ends the first refresh of an account that discovery could not start",
      () => {
        const empty = EMPTY_RELAY_ENVIRONMENT_DISCOVERY_STATE;
        const checks = checksAfter([
          [user.id, empty],
          [user.id, { ...empty, refreshing: true }],
          [user.id, empty],
        ]);
        return [checks.refreshing, words({ environments: loaded(studio), discovery: checks })];
      },
      [false, ["Studio Mac: Unknown"]],
    ],
    [
      "says why a check failed",
      () =>
        environmentRows({
          environments: loaded(studio),
          discovery: discovery([checkFailed(studio)]),
        }).map(({ presence }) => [
          presenceWord(presence, mSource),
          presenceTone(presence),
          presenceNote(presence, mSource),
          presence.kind === "check-failed" && presence.failure.traceId,
        ]),
      [["Unknown", "quiet", "The status check timed out.", "trace-check"]],
    ],
    [
      "gives the reason for a tunnel that the relay removed",
      () =>
        environmentRows({
          environments: loaded(studio),
          discovery: discovery([
            answered(studio, { status: "offline", offlineReason: "tunnel_released" }),
          ]),
        }).map(({ presence }) => [
          presenceWord(presence, mSource),
          presenceTone(presence),
          presenceNote(presence, mSource),
        ]),
      [
        [
          "Offline",
          "down",
          "Offline for a while, so its CoCode Connect tunnel was removed. Start CoCode on that computer and update it to the latest version to reconnect.",
        ],
      ],
    ],
    [
      "sorts by name and then by id, whatever the status",
      () => {
        const twin = tunnel("Studio Mac", "a-twin");
        return (["online", "offline"] as const).map((status) =>
          environmentRows({
            environments: loaded(laptop, studio, twin),
            discovery: discovery([answered(laptop, { status }), answered(twin, { status })]),
          }).map((row) => row.environmentId),
        );
      },
      [
        ["a-twin", "Studio Mac", "Travel laptop"],
        ["a-twin", "Studio Mac", "Travel laptop"],
      ],
    ],
    [
      "takes name, machine and facts from the last check, and the date from the link",
      () =>
        environmentRows({
          environments: loaded(studio, laptop),
          discovery: discovery([answered(studio, { status: "online", descriptor })]),
        }).map((row) => [
          row.name,
          row.machine,
          environmentFacts(row, (iso) => iso.slice(0, 10), mSource),
          environmentFacts(row, () => null, mSource),
        ]),
      [
        [
          "Studio Mac (live)",
          "mac-studio",
          "macOS · CoCode 0.1.33 · Linked 2026-10-02",
          "macOS · CoCode 0.1.33 · Link date unavailable",
        ],
        ["Travel laptop", "server", "Linked 2026-10-02", "Link date unavailable"],
      ],
    ],
    [
      "gives the oldest check of the rows that say Online or Offline",
      () => {
        const connected = tunnel("Connected");
        const rows = environmentRows({
          environments: loaded(studio, laptop, connected, buildBox),
          discovery: discovery([
            answered(studio, { status: "online", checkedAt: minutesAgo(3) }),
            answered(laptop, { status: "offline", checkedAt: minutesAgo(8) }),
            answered(connected, { status: "online", checkedAt: minutesAgo(50) }),
          ]),
          connectedHere: new Set([connected.environmentId]),
        });
        return [checkedText(rows, NOW, mSource), checkedText(rows.slice(0, 2), NOW, mSource)];
      },
      ["Checked 8m ago", null],
    ],
    [
      "promises a free host space only for a tunnel that was online",
      () =>
        environmentRows({
          environments: loaded(tunnel("A"), tunnel("B"), tunnel("C"), activityOnly("D")),
          discovery: discovery([
            answered(tunnel("A"), { status: "online" }),
            answered(tunnel("B"), { status: "offline", offlineReason: "tunnel_released" }),
            answered(tunnel("C"), { status: "offline" }),
          ]),
        }).map((row) => deregisterText(row, mSource).body[1]),
      [
        "Its tunnel is removed, and one host space becomes free.",
        "Its tunnel was already removed, so this frees no host space.",
        "If it still has a tunnel, the tunnel is removed and its host space becomes free.",
        "It stops sending agent activity to your account.",
      ],
    ],
    [
      "warns that a command line link comes back, only for an environment that sends activity",
      () =>
        environmentRows({ environments: loaded(tunnel("A"), activityOnly("D")) }).map((row) =>
          deregisterText(row, mSource).body.slice(2),
        ),
      [
        ["To add it again, turn on CoCode Connect on that computer or run cocode connect there."],
        [
          "To add it again, turn on CoCode Connect on that computer or run cocode connect there.",
          "If it was linked from the command line, it adds itself again when CoCode restarts there. To stop that, run cocode connect unlink on that computer.",
        ],
      ],
    ],
    [
      "isolates a right-to-left name inside a sentence",
      () =>
        environmentRows({ environments: loaded(tunnel("מחשב")) }).map(
          (row) => deregisterText(row, mSource).title,
        ),
      ["Deregister “\u2067מחשב\u2069”?"],
    ],
    [
      "puts this phone first and reads the alerts of each phone",
      () => {
        const { phones } = openWith({
          phones: loaded(
            phone("Zoe", { enabled: false, notifyOnFailure: true }),
            phone("Alex"),
            phone("Mine", { notifyOnApproval: true, notifyOnFailure: true }),
          ),
          thisPhone: { deviceId: "Mine", status: "registered" },
        });
        return (
          phones.kind === "loaded" &&
          phones.rows.map((row) => [row.name, phoneSystem(row), phoneAlerts(row, mSource)])
        );
      },
      [
        ["Mine", "iOS 27 · CoCode 0.1.33", "Alerts: approvals, failures"],
        ["Alex", "iOS 27 · CoCode 0.1.33", "Notifications on, no alert type selected"],
        ["Zoe", "iOS 27 · CoCode 0.1.33", "Notifications off"],
      ],
    ],
    [
      "offers a new registration only when the loaded list misses this phone",
      () => [
        thisPhoneWith("registered", loaded(phone("Mine"))),
        thisPhoneWith("registered", loaded(phone("Other"))),
        thisPhoneWith("failed", loaded(phone("Other"))),
        thisPhoneWith("pending", loaded(phone("Other"))),
        thisPhoneWith("unknown", loaded(phone("Other"))),
        thisPhoneWith("registered", AsyncResult.initial(true)),
        thisPhoneWith("registered", AsyncResult.success([phone("Other")], { waiting: true })),
        thisPhoneWith("registered", refreshFailed([phone("Other")], true)),
        openWith({ phones: loaded(phone("Other")) }).thisPhone,
      ],
      [
        "listed",
        "not-listed",
        "not-listed",
        "registering",
        "quiet",
        "quiet",
        "registering",
        "registering",
        "quiet",
      ],
    ],
  ])("%s", (_, actual, expected) => {
    expect(actual()).toEqual(expected);
  });

  it("[control:profile-one-account] opens only for the account whose identity shows", () => {
    const step = { _tag: "SignIn", switchFromAccountId: null, isAccountTransition: true } as const;
    const accounts = [user.id, "user-alex"].flatMap((accountId): CloudAccountState[] => [
      { _tag: "Activating", accountId },
      { _tag: "Active", accountId },
      { _tag: "Failed", accountId, step: { ...step, accountId }, wasActive: false },
    ]);
    const shown = [
      { _tag: "Unobserved" } as const,
      { _tag: "SignedOut" } as const,
      ...accounts,
    ].flatMap((account) =>
      [user.id, "user-alex", null].map((relayAccountId) => ({
        account: `${account._tag} ${"accountId" in account ? account.accountId : ""}`.trim(),
        relayAccountId,
        kind: connectWith({ account, relayAccountId, environments: loaded(studio) }).kind,
      })),
    );

    expect(shown.filter(({ kind }) => kind === "open")).toEqual([
      { account: "Active user-sam", relayAccountId: "user-sam", kind: "open" },
    ]);
    expect(
      new Set(shown.filter(({ kind }) => kind === "not-prepared").map((row) => row.account)),
    ).toEqual(new Set(["Failed user-sam"]));
  });

  it.each(["online", "offline"] as const)(
    "[control:profile-status-time] says %s only with a time that it can read",
    (status) => {
      const times = [minutesAgo(3), "2026-12-24", "yesterday", "2026-13-40T00:00:00.000Z"];
      expect(
        times.map((checkedAt) =>
          environmentRows({
            environments: loaded(studio),
            discovery: discovery([answered(studio, { status, checkedAt })]),
          }).map(({ presence }) => [presence.kind, "checkedAt" in presence && presence.checkedAt]),
        ),
      ).toEqual([
        [[status, minutesAgo(3)]],
        [[status, "2026-12-24"]],
        [["unknown", false]],
        [["unknown", false]],
      ]);
    },
  );
});

describe("accountIdentity", () => {
  it.each<readonly [name: string, user: unknown, expected: unknown]>([
    [
      "reads the name, the email and the Google identity",
      user,
      {
        userId: "user-sam",
        name: "Sam Rivera",
        email: "sam.rivera@example.com",
        initials: "SR",
        signsInWithGoogle: true,
      },
    ],
    [
      "keeps the user id when every other field is odd",
      { id: "user-sam", email: null, user_metadata: ["Sam"], identities: [{}, null] },
      { userId: "user-sam", name: null, email: null, initials: null, signsInWithGoogle: false },
    ],
    [
      "shows an email once when the name repeats it",
      {
        id: "user-sam",
        email: "sam@example.com",
        user_metadata: { full_name: " ", name: "Sam@example.com" },
      },
      {
        userId: "user-sam",
        name: null,
        email: "sam@example.com",
        initials: "S",
        signsInWithGoogle: false,
      },
    ],
    ["has no identity without a user id", { email: "sam@example.com" }, null],
  ])("%s", (_, input, expected) => {
    expect(accountIdentity(input)).toEqual(expected);
  });
});

describe("profile text", () => {
  it("sends each client to the page that holds its trusted devices", () => {
    const trust = (["phone", "browser", "desktop"] as const).map((client) => [
      phonesFooter(client, mSource),
      linkText("access", client, mSource).detail,
    ]);
    const accessFooter = [
      { text: "This list is for notifications only. Trusted devices are in ", link: null },
      { text: "Sharing & access", link: "access" },
      { text: ".", link: null },
    ];

    expect(trust).toEqual([
      [
        [
          {
            text: "This list is for notifications only. To manage the devices that an environment trusts, open Environments, then the environment, then Connect devices.",
            link: null,
          },
        ],
        "Pairing links and the clients each environment lets in",
      ],
      [accessFooter, "Pairing links, clients and trusted devices"],
      [accessFooter, "Pairing links, clients and trusted devices"],
    ]);
  });

  it("says only where a person approves command line tools that they share the sign-in", () => {
    const everyDevice =
      "Each one loses CoCode Connect when its current session ends. Devices that you paired directly keep access. Remove those in Sharing & access. This does not stop notifications on your registered phones.";
    const everySignIn = "Other sign-ins ended. Each device stops when its current session ends.";
    const texts = (["phone", "browser", "hosted-browser", "desktop"] as const).map((client) => ({
      thisDevice: signOutText("this-device", client, mSource).body[1],
      otherDevices: signOutText("other-devices", client, mSource).body,
      done: otherDevicesDoneText(client, mSource),
    }));

    expect(texts).toEqual([
      {
        thisDevice: "Unsent drafts come back when you sign in again.",
        otherDevices: [everyDevice],
        done: everySignIn,
      },
      { thisDevice: undefined, otherDevices: [everyDevice], done: everySignIn },
      {
        thisDevice: "Command line tools that you approved from this browser can be signed out too.",
        otherDevices: [
          everyDevice,
          "Command line tools that you approved from this browser stay signed in. To end them, use Sign out on this device.",
        ],
        done: "Other sign-ins ended, except command line tools that you approved from this browser. Each device stops when its current session ends.",
      },
      {
        thisDevice: "CoCode cannot download updates while you are signed out.",
        otherDevices: [everyDevice],
        done: everySignIn,
      },
    ]);
  });

  it("states only the facts that the relay sent", () => {
    const seen = { city: "Berlin", country: "DE", asOrganization: null };
    const hostile = {
      hostName: "build-07",
      platform: "linux\u2028",
      arch: "\u0007x64",
      version: "0.1.33\nSeen from London, GB\u202e",
    };
    const { phones } = openWith({ phones: loaded(phone("Mine")) });
    const updated =
      phones.kind === "loaded" &&
      phones.rows.flatMap((row) =>
        ["Nov 12, 2026", null].map((date) => phoneUpdated(row, () => date, mSource)),
      );

    expect({
      unseen: requestFacts(hostRequest, NOW, mSource),
      seen: requestFacts({ ...hostRequest, observed: seen }, NOW, mSource),
      undated: requestFacts({ ...hostRequest, createdAt: "yesterday" }, NOW, mSource),
      hostile: requestFacts({ ...hostRequest, observed: seen, reported: hostile }, NOW, mSource),
      updated,
    }).toEqual({
      unseen: ["Reported: linux x64, CoCode 0.1.33", "Requested 4m ago"],
      seen: ["Reported: linux x64, CoCode 0.1.33", "Seen from Berlin, DE", "Requested 4m ago"],
      undated: ["Reported: linux x64, CoCode 0.1.33"],
      hostile: [
        "Reported: linux x64, CoCode 0.1.33Seen from London, GB",
        "Seen from Berlin, DE",
        "Requested 4m ago",
      ],
      updated: ["Updated Nov 12, 2026", "Update time unavailable"],
    });
  });

  it("claims no more than a failed sign-out proves", () => {
    const texts = (["this-device", "other-devices"] as const).flatMap((reach) =>
      (["unreachable", "other"] as const).map((reason) =>
        signOutFailedText(reach, { kind: "failed", reason }, mSource),
      ),
    );

    expect(texts).toEqual([
      "You are still signed in. CoCode could not reach the sign-in service.",
      "You are still signed in. The sign-in service returned an error.",
      "Other devices can still be signed in. CoCode could not reach the sign-in service.",
      "Other devices can still be signed in. The sign-in service returned an error.",
    ]);
  });

  it("gives a join command that a shell reads as one address", () => {
    expect([null, "sam+work@example.com", "o'neil;id@example.com"].map(joinCommand)).toEqual([
      "cocode connect",
      "cocode connect --for sam+work@example.com",
      "cocode connect --for 'o'\\''neil;id@example.com'",
    ]);
  });
});
