import { EnvironmentId } from "@cocode/contracts/baseSchemas";
import {
  type RelayHostRequest,
  type RelayClientDeviceRecord,
  type RelayClientEnvironmentRecord,
} from "@cocode/contracts/relay";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { afterEach, vi } from "vite-plus/test";

import { hostRequestNotice, hostRequestPollMs } from "./hostRequestNotice.ts";
import * as ManagedRelay from "./managedRelay.ts";
import {
  createManagedRelayQueryManager,
  createManagedRelaySession,
  ManagedRelaySessionError,
  managedRelaySessionAtom,
  setManagedRelaySession,
} from "./managedRelayState.ts";

let registry = AtomRegistry.make();

const environment = {
  environmentId: EnvironmentId.make("environment-1"),
  label: "Main environment",
  endpoint: {
    httpBaseUrl: "https://environment.example.test",
    wsBaseUrl: "wss://environment.example.test",
    providerKind: "cloudflare_tunnel",
  },
  linkedAt: "2026-06-01T00:00:00.000Z",
} satisfies RelayClientEnvironmentRecord;

const device = {
  deviceId: "device-1",
  label: "Julius iPhone",
  platform: "ios",
  iosMajorVersion: 18,
  appVersion: null,
  notifications: {
    enabled: true,
    notifyOnApproval: true,
    notifyOnInput: true,
    notifyOnCompletion: true,
    notifyOnFailure: true,
  },
  liveActivities: {
    enabled: true,
  },
  updatedAt: "2026-06-01T00:00:00.000Z",
} satisfies RelayClientDeviceRecord;

function resetRegistry() {
  registry.dispose();
  registry = AtomRegistry.make();
}

function createClient(overrides?: Partial<ManagedRelay.ManagedRelayClient["Service"]>) {
  return ManagedRelay.ManagedRelayClient.of({
    sharedContextControl: () => Effect.die("unused"),
    sharedContextQuery: () => Effect.die("unused"),
    relayUrl: "https://relay.example.test",
    listEnvironments: () => Effect.succeed({ environments: [environment] }),
    listDevices: () => Effect.succeed([device]),
    removeDevice: () => Effect.die("unused"),
    listHostRequests: () => Effect.die("unused"),
    approveHostRequest: () => Effect.die("unused"),
    rejectHostRequest: () => Effect.die("unused"),
    createEnvironmentLinkChallenge: () => Effect.die("unused"),
    linkEnvironment: () => Effect.die("unused"),
    unlinkEnvironment: () => Effect.die("unused"),
    getEnvironmentStatus: () =>
      Effect.succeed({
        environmentId: environment.environmentId,
        endpoint: environment.endpoint,
        status: "online",
        checkedAt: "2026-06-01T00:00:00.000Z",
      }),
    connectEnvironment: () => Effect.die("unused"),
    registerDevice: () => Effect.die("unused"),
    unregisterDevice: () => Effect.die("unused"),
    registerLiveActivity: () => Effect.die("unused"),
    getAgentActivitySnapshot: () => Effect.die("unused"),
    resetTokenCache: Effect.void,
    ...overrides,
  });
}

function setSession(accountId = "account-1") {
  setManagedRelaySession(registry, {
    accountId,
    readClerkToken: () => Promise.resolve("clerk-token"),
  });
}

function clerkToken(expiresAtSeconds: number): string {
  const encode = (value: unknown) =>
    btoa(JSON.stringify(value)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/u, "");
  return `${encode({ alg: "RS256" })}.${encode({ exp: expiresAtSeconds })}.c2lnbmF0dXJl`;
}

const hostRequest: RelayHostRequest = {
  requestId: "hr_1234567890abcdef",
  environmentId: environment.environmentId,
  environmentPublicKey: "YWJj",
  hostKeyThumbprint: "ungWv48Bz-pBQUDeXa4iI7ADYaOWF3qctBD_YfIAFa0",
  reported: { hostName: "studio", platform: "linux", arch: "x64", version: "1" },
  status: "pending",
  managedTunnelsEnabled: true,
  observed: null,
  createdAt: environment.linkedAt,
  lastSeenAt: environment.linkedAt,
  expiresAt: "2099-01-01T00:00:00.000Z",
  decidedAt: null,
};

describe("hostRequestNotice", () => {
  const first = hostRequest;
  const newer = {
    ...first,
    requestId: "hr_1234567890abcdef2",
    environmentId: EnvironmentId.make("environment-2"),
    hostKeyThumbprint: "mismatch",
  };

  const now = Date.parse(first.createdAt);
  const state = { mutedUntil: 0, review: null, approval: null };

  it("pins approval to the reviewed key and snapshot until withdrawn", () => {
    const reviewing = { ...state, review: first };
    const notice = hostRequestNotice(reviewing, [newer, { ...first }], now);
    expect(notice?.request).toBe(first);
    expect(notice).toMatchObject({
      kind: "review",
      code: expect.stringMatching(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/u),
    });
    expect(hostRequestPollMs(reviewing, notice, now)).toBe(10_000);
    expect(hostRequestNotice(reviewing, [newer], now)).toEqual({ kind: "toast", request: newer });
    expect(
      hostRequestNotice(reviewing, [{ ...first, environmentPublicKey: "YWJk" }], now)?.kind,
    ).toBe("toast");
    expect(hostRequestNotice({ ...state, review: newer }, [newer], now)).toMatchObject({
      kind: "review",
      code: null,
    });
  });

  it("skips a stale approval and requests filed during a mute even after it ends", () => {
    const approved = { ...state, approval: { requestId: first.requestId, at: now } };
    const next = hostRequestNotice(approved, [first, newer], now);
    expect(next).toEqual({ kind: "toast", request: newer });
    expect(hostRequestPollMs(approved, next, now)).toBe(10_000);
    expect(hostRequestPollMs(approved, next, now + 4 * 60_000)).toBe(60_000);
    expect(hostRequestNotice({ ...state, mutedUntil: now + 1 }, [first], now + 2)).toBeNull();
  });
});

describe("createManagedRelayQueryManager", () => {
  afterEach(resetRegistry);

  it.effect("deduplicates concurrent Clerk token reads and reuses the token until JWT expiry", () =>
    Effect.gen(function* () {
      const token = clerkToken(4_102_444_800);
      let resolveToken!: (value: string) => void;
      const readClerkToken = vi.fn(
        () =>
          new Promise<string>((resolve) => {
            resolveToken = resolve;
          }),
      );
      const session = createManagedRelaySession({
        accountId: "account-1",
        readClerkToken,
      });

      const readsFiber = yield* Effect.all([session.readClerkToken(), session.readClerkToken()], {
        concurrency: "unbounded",
      }).pipe(Effect.forkChild);
      yield* Effect.yieldNow;
      expect(readClerkToken).toHaveBeenCalledTimes(1);

      resolveToken(token);
      expect(yield* Fiber.join(readsFiber)).toEqual([token, token]);
      expect(yield* session.readClerkToken()).toBe(token);
      expect(readClerkToken).toHaveBeenCalledTimes(1);
    }),
  );

  it.effect("replaces a Clerk token read that has not answered after 4 seconds", () =>
    Effect.gen(function* () {
      const token = clerkToken(4_102_444_800);
      const readClerkToken = vi
        .fn<() => Promise<string | null>>()
        .mockReturnValueOnce(new Promise(() => {}))
        .mockResolvedValue(token);
      const session = createManagedRelaySession({ accountId: "account-1", readClerkToken });

      const readsFiber = yield* Effect.all([session.readClerkToken(), session.readClerkToken()], {
        concurrency: "unbounded",
      }).pipe(Effect.forkChild);
      yield* TestClock.adjust("3999 millis");
      expect(readClerkToken).toHaveBeenCalledTimes(1);

      yield* TestClock.adjust("1 millis");
      expect(yield* Fiber.join(readsFiber)).toEqual([token, token]);
      expect(readClerkToken).toHaveBeenCalledTimes(2);
    }),
  );

  it.effect("updates the token provider without replacing a same-account session", () =>
    Effect.gen(function* () {
      const firstRead = vi.fn(() => Promise.resolve<string | null>(null));
      setManagedRelaySession(registry, {
        accountId: "account-1",
        readClerkToken: firstRead,
      });
      const firstSession = registry.get(managedRelaySessionAtom);
      expect(firstSession).not.toBeNull();
      expect(yield* firstSession!.readClerkToken()).toBeNull();

      const secondRead = vi.fn(() => Promise.resolve<string | null>("refreshed-token"));
      setManagedRelaySession(registry, {
        accountId: "account-1",
        readClerkToken: secondRead,
      });

      expect(registry.get(managedRelaySessionAtom)).toBe(firstSession);
      expect(yield* firstSession!.readClerkToken()).toBe("refreshed-token");
      expect(firstRead).toHaveBeenCalledTimes(1);
      expect(secondRead).toHaveBeenCalledTimes(1);
    }),
  );
});

describe("decideHostRequest", () => {
  afterEach(resetRegistry);

  const refused = Effect.fail(
    new ManagedRelay.ManagedRelayRequestFailedError({
      action: "load machine requests",
      cause: "refused",
      status: 500,
    }),
  );
  const other = {
    ...hostRequest,
    requestId: "hr_other",
    environmentId: EnvironmentId.make("environment-2"),
  };
  const askedAgain = { ...hostRequest, requestId: "hr_asked_again" };

  it.effect("hides a machine once its rejection succeeds, until that machine asks again", () =>
    Effect.gen(function* () {
      const lists = [
        Effect.succeed([hostRequest, other]),
        Effect.succeed([hostRequest, other]),
        refused,
        Effect.succeed([askedAgain, other]),
      ].values();
      const rejections = [
        refused,
        Effect.succeed({ ...hostRequest, status: "rejected" as const }),
      ].values();
      const refreshDiscovery = vi.fn();
      const client = createClient({
        listHostRequests: () =>
          Effect.suspend(() => lists.next().value ?? Effect.die("unexpected list read")),
        rejectHostRequest: () =>
          Effect.suspend(() => rejections.next().value ?? Effect.die("unexpected rejection")),
      });
      const manager = createManagedRelayQueryManager(
        Atom.runtime(Layer.succeed(ManagedRelay.ManagedRelayClient, client)),
        { refreshDiscovery },
      );
      const list = manager.hostRequestListAtom("account-1");
      const shown = () =>
        AsyncResult.getOrElse(registry.get(list), () => []).map(({ requestId }) => requestId);
      const settle = Effect.exit(
        AtomRegistry.getResult(registry, list, { suspendOnWaiting: true }),
      );
      const reject = manager
        .decideHostRequest(registry, {
          accountId: "account-1",
          request: hostRequest,
          decision: "reject",
        })
        .pipe(Effect.provideService(ManagedRelay.ManagedRelayClient, client));
      setSession();
      yield* AtomRegistry.mount(registry, list);
      yield* settle;

      yield* Effect.flip(reject);
      yield* settle;
      expect(shown()).toEqual([hostRequest.requestId, other.requestId]);

      yield* reject;
      expect(registry.get(list).waiting).toBe(true);
      expect(shown()).toEqual([other.requestId]);

      yield* settle;
      expect(registry.get(list)._tag).toBe("Failure");
      expect(shown()).toEqual([other.requestId]);

      manager.refreshHostRequests(registry, "account-1");
      yield* settle;
      expect(shown()).toEqual([askedAgain.requestId, other.requestId]);
      expect(refreshDiscovery).not.toHaveBeenCalled();
    }),
  );
});

describe("removeDevice", () => {
  afterEach(resetRegistry);

  it.effect("hides a phone after its removal succeeds, until a later list read decides", () =>
    Effect.gen(function* () {
      const other = { ...device, deviceId: "device-2" } satisfies RelayClientDeviceRecord;
      const listed = Effect.succeed([device, other]);
      const refused = Effect.fail(
        new ManagedRelay.ManagedRelayRequestFailedError({
          action: "remove the phone",
          cause: "refused",
          status: 404,
        }),
      );
      const lists = [listed, refused, refused, listed].values();
      const removals = [refused, Effect.succeed({ ok: true })].values();
      const removed: string[] = [];
      const client = createClient({
        listDevices: () =>
          Effect.suspend(() => lists.next().value ?? Effect.die("unexpected list read")),
        removeDevice: ({ deviceId }) =>
          Effect.suspend(() => {
            removed.push(deviceId);
            return removals.next().value ?? Effect.die("unexpected removal");
          }),
      });
      const manager = createManagedRelayQueryManager(
        Atom.runtime(Layer.succeed(ManagedRelay.ManagedRelayClient, client)),
      );
      const list = manager.devicesAtom("account-1");
      const settledIds = Effect.gen(function* () {
        yield* Effect.exit(AtomRegistry.getResult(registry, list, { suspendOnWaiting: true }));
        return AsyncResult.getOrElse(registry.get(list), () => []).map(({ deviceId }) => deviceId);
      });
      const remove = manager
        .removeDevice(registry, { accountId: "account-1", deviceId: device.deviceId })
        .pipe(Effect.provideService(ManagedRelay.ManagedRelayClient, client));
      setSession();
      yield* AtomRegistry.mount(registry, list);
      expect(yield* settledIds).toEqual(["device-1", "device-2"]);

      yield* Effect.flip(remove);
      expect(yield* settledIds).toEqual(["device-1", "device-2"]);

      yield* remove;
      expect(yield* settledIds).toEqual(["device-2"]);

      manager.refreshDevices(registry, "account-1");
      expect(yield* settledIds).toEqual(["device-1", "device-2"]);
      expect(removed).toEqual(["device-1", "device-1"]);
    }),
  );
});

describe("deregisterEnvironment", () => {
  afterEach(resetRegistry);

  const other = {
    ...environment,
    environmentId: EnvironmentId.make("environment-2"),
  } satisfies RelayClientEnvironmentRecord;
  const bothRows = [environment.environmentId, other.environmentId];
  const refused = Effect.fail(
    new ManagedRelay.ManagedRelayRequestFailedError({
      action: "list relay-managed environments",
      cause: "refused",
      status: 500,
    }),
  );
  const listed = Effect.succeed({ environments: [environment, other], maxTunnels: 10 });
  const unlinked = Effect.succeed({ ok: true });

  type Client = ManagedRelay.ManagedRelayClient["Service"];

  function setup(answers: {
    readonly lists: ReadonlyArray<ReturnType<Client["listEnvironments"]>>;
    readonly unlinks?: ReadonlyArray<ReturnType<Client["unlinkEnvironment"]>>;
  }) {
    const effects: string[] = [];
    const lists = answers.lists.values();
    const unlinks = (answers.unlinks ?? []).values();
    const client = createClient({
      listEnvironments: () =>
        Effect.suspend(() => lists.next().value ?? Effect.die("unexpected list read")),
      unlinkEnvironment: ({ environmentId }) =>
        Effect.suspend(() => {
          effects.push(`unlink ${environmentId}`);
          return unlinks.next().value ?? Effect.die("unexpected unlink");
        }),
    });
    const manager = createManagedRelayQueryManager(
      Atom.runtime(Layer.succeed(ManagedRelay.ManagedRelayClient, client)),
      {
        onQueryEvent: ({ stage, phase }) => {
          if (stage === "clerk-token" && phase === "start") effects.push("list environments");
        },
        refreshDiscovery: () => effects.push("refresh discovery"),
      },
    );
    return {
      effects,
      tunnelLimit: () =>
        AsyncResult.getOrElse(registry.get(manager.environmentListAtom("account-1")), () => null)
          ?.maxTunnels,
      refresh: () => manager.refreshEnvironments(registry, "account-1"),
      deregister: (environmentId = environment.environmentId, accountId = "account-1") =>
        manager
          .deregisterEnvironment(registry, { accountId, environmentId })
          .pipe(Effect.provideService(ManagedRelay.ManagedRelayClient, client)),
      settledRows: (accountId = "account-1") => {
        const atom = manager.environmentsAtom(accountId);
        return Effect.gen(function* () {
          yield* AtomRegistry.mount(registry, atom);
          yield* Effect.exit(AtomRegistry.getResult(registry, atom, { suspendOnWaiting: true }));
          const rows = AsyncResult.getOrElse(registry.get(atom), () => []);
          return rows.map((row) => row.environmentId);
        });
      },
    };
  }

  it.effect(
    "[control:profile-deregister-failure] hides a row after its unlink succeeds, until a later list read decides",
    () =>
      Effect.gen(function* () {
        const { deregister, effects, refresh, settledRows, tunnelLimit } = setup({
          lists: [listed, refused, refused, listed, refused],
          unlinks: [refused, unlinked, unlinked],
        });
        setSession();
        expect(yield* settledRows()).toEqual(bothRows);

        expect(yield* Effect.flip(deregister())).toBeInstanceOf(
          ManagedRelay.ManagedRelayRequestFailedError,
        );
        expect(yield* settledRows()).toEqual(bothRows);

        yield* deregister();
        expect(yield* settledRows()).toEqual([other.environmentId]);
        expect(tunnelLimit()).toBe(10);

        refresh();
        expect(yield* settledRows()).toEqual(bothRows);

        yield* deregister(other.environmentId);
        expect(yield* settledRows()).toEqual([environment.environmentId]);
        expect(effects).toEqual([
          "list environments",
          "unlink environment-1",
          "list environments",
          "unlink environment-1",
          "list environments",
          "refresh discovery",
          "list environments",
          "unlink environment-2",
          "list environments",
          "refresh discovery",
        ]);
      }),
  );

  it.effect("keeps the same environment in the loaded list of another account", () =>
    Effect.gen(function* () {
      const { deregister, settledRows } = setup({
        lists: [listed, listed, refused, refused],
        unlinks: [unlinked],
      });
      setSession("account-2");
      expect(yield* settledRows("account-2")).toEqual(bothRows);

      setSession();
      expect(yield* settledRows()).toEqual(bothRows);
      yield* deregister();
      expect(yield* settledRows()).toEqual([other.environmentId]);

      setSession("account-2");
      expect(yield* settledRows("account-2")).toEqual(bothRows);
    }),
  );

  it.effect("sends nothing after the account changes", () =>
    Effect.gen(function* () {
      const { deregister, effects } = setup({ lists: [] });
      setSession();

      expect(yield* Effect.flip(deregister(undefined, "previous-account"))).toBeInstanceOf(
        ManagedRelaySessionError,
      );
      expect(effects).toEqual([]);
    }),
  );
});
