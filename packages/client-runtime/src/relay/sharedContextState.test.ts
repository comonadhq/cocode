import { describe, expect, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { Atom, AtomRegistry } from "effect/reactivity";
import { TestClock } from "effect/testing";
import {
  AccountQueryResult,
  ControlReceipt,
  RecordId,
  SharedRecordKind,
  UserControlCommand,
  type AccountQuery,
} from "@cocode/contracts/sharedContext";
import * as ManagedRelay from "./managedRelay.ts";
import { createManagedRelaySession, managedRelaySessionAtom } from "./managedRelayState.ts";
import {
  createSharedContextAccountManager,
  querySharedContextAccount,
  type SharedContextAccountManager,
  type SharedContextAccountView,
} from "./sharedContextState.ts";

const userToken = (sub: string, role = "authenticated", aud = "authenticated") => {
  const encode = (value: unknown) =>
    btoa(JSON.stringify(value)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
  return `${encode({ alg: "ES256", typ: "JWT" })}.${encode({ sub, role, aud })}.c2lnbmF0dXJl`;
};

const client = (
  query: ManagedRelay.ManagedRelayClient["Service"]["sharedContextQuery"],
  control: ManagedRelay.ManagedRelayClient["Service"]["sharedContextControl"] = () =>
    Effect.die("unused"),
) =>
  ManagedRelay.ManagedRelayClient.of({
    relayUrl: "https://relay.example.test",
    sharedContextQuery: query,
    sharedContextControl: control,
    listEnvironments: () => Effect.die("unused"),
    listDevices: () => Effect.die("unused"),
    createEnvironmentLinkChallenge: () => Effect.die("unused"),
    linkEnvironment: () => Effect.die("unused"),
    unlinkEnvironment: () => Effect.die("unused"),
    getEnvironmentStatus: () => Effect.die("unused"),
    connectEnvironment: () => Effect.die("unused"),
    registerDevice: () => Effect.die("unused"),
    unregisterDevice: () => Effect.die("unused"),
    registerLiveActivity: () => Effect.die("unused"),
    getAgentActivitySnapshot: () => Effect.die("unused"),
    resetTokenCache: Effect.void,
  });

const enabled = Schema.decodeSync(UserControlCommand)({
  _tag: "enable-shared-context",
  limitBytes: 26_214_400,
});
const receipt = Schema.decodeSync(ControlReceipt)({
  actor: "account-a",
  accountRevision: 1,
  outcome: { _tag: "applied", refs: [{ _tag: "controls" }] },
});
const decodeResult = Schema.decodeSync(AccountQueryResult);
const overviewResult = decodeResult({
  _tag: "overview",
  overview: {
    accountId: "account-a",
    revision: 1,
    controls: {
      capturePaused: false,
      captureChangedAt: 1,
      routine: {
        enabled: false,
        schedule: { localTime: "02:00", timeZone: "Europe/London" },
        profile: null,
        changedAt: 1,
      },
      exposures: [],
      providerRoots: [],
    },
    sharedProjects: [],
    links: [],
    environments: [],
    runs: [],
    deletions: [],
    suppressions: [],
    pendingRequests: [],
    reviewItems: 0,
    usage: { storedBytes: 1, limitBytes: 26_214_400, state: "ok" },
  },
});
const noGrants = decodeResult({ _tag: "import-grants", grants: [], next: null });
const oldCursor = Schema.decodeSync(RecordId)("old-cursor");
const staleRevision = Schema.decodeSync(ControlReceipt)({
  actor: "account-a",
  accountRevision: 2,
  outcome: { _tag: "rejected", reason: "stale-revision" },
});
const correctionsResult = (recordId: string) =>
  decodeResult({
    _tag: "records",
    records: [
      {
        recordId,
        revision: 1,
        changedAt: 1,
        author: { _tag: "user", accountId: "account-a" },
        body: {
          _tag: "correction",
          scope: { _tag: "personal" },
          statement: recordId,
          supersedes: null,
        },
      },
    ],
    next: null,
  });
type RecordsQuery = Extract<AccountQuery, { readonly _tag: "records" }>;
type ReadyView = Extract<SharedContextAccountView, { readonly kind: "ready" }>;
const MEMORY_KINDS = ["memory", "correction"] as const satisfies ReadonlyArray<SharedRecordKind>;

const accountSession = () =>
  createManagedRelaySession({
    accountId: "account-a",
    readClerkToken: async () => userToken("account-a"),
  });

const settledView = (registry: AtomRegistry.AtomRegistry, manager: SharedContextAccountManager) =>
  AtomRegistry.toStream(registry, manager.viewAtom).pipe(
    Stream.filter((view): view is ReadyView => view.kind === "ready" && !view.refreshing),
    Stream.runHead,
    Effect.flatMap(Effect.fromOption),
  );

describe("shared context account state", () => {
  it.effect(
    "[control:sc-useronly-client-token] rejects non-user credentials and mismatched subjects before account requests",
    () =>
      Effect.gen(function* () {
        const registry = AtomRegistry.make();
        yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));
        let calls = 0;
        for (const token of [
          userToken("account-a", "environment", "cocode-environment"),
          userToken("account-b"),
        ]) {
          const session = createManagedRelaySession({
            accountId: "account-a",
            readClerkToken: async () => token,
          });
          registry.set(managedRelaySessionAtom, session);
          const error = yield* querySharedContextAccount(registry, session, {
            _tag: "overview",
          }).pipe(
            Effect.provideService(
              ManagedRelay.ManagedRelayClient,
              client(() =>
                Effect.sync(() => {
                  calls += 1;
                  return { _tag: "not-enabled" };
                }),
              ),
            ),
            Effect.flip,
          );
          expect(error).toMatchObject({
            _tag: "SharedContextSessionError",
            reason: "sign-in-required",
          });
        }
        expect(calls).toBe(0);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "[control:sc-switch-token-acquisition] rechecks the account after an asynchronous token read",
    () =>
      Effect.gen(function* () {
        const registry = AtomRegistry.make();
        yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));
        const started = Promise.withResolvers<void>();
        const release = Promise.withResolvers<string>();
        let calls = 0;
        const session = createManagedRelaySession({
          accountId: "account-a",
          readClerkToken: () => {
            started.resolve();
            return release.promise;
          },
        });
        registry.set(managedRelaySessionAtom, session);
        const request = yield* querySharedContextAccount(registry, session, {
          _tag: "overview",
        }).pipe(
          Effect.provideService(
            ManagedRelay.ManagedRelayClient,
            client(() =>
              Effect.sync(() => {
                calls += 1;
                return { _tag: "not-enabled" };
              }),
            ),
          ),
          Effect.flip,
          Effect.forkChild,
        );
        yield* Effect.promise(() => started.promise);
        registry.set(managedRelaySessionAtom, null);
        release.resolve(userToken("account-a"));
        expect(yield* Fiber.join(request)).toMatchObject({
          _tag: "SharedContextSessionError",
          reason: "session-changed",
        });
        expect(calls).toBe(0);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "[control:sc-duplicate-client-retry] reuses a failed user intent and clears account state synchronously",
    () =>
      Effect.gen(function* () {
        const registry = AtomRegistry.make();
        yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));
        const keys: string[] = [];
        let random = 0;
        const secureRandom = SecureRandom.make((size) => new Uint8Array(size).fill(++random));
        const relay = client(
          () => Effect.succeed({ _tag: "not-enabled" }),
          (input) => {
            keys.push(input.idempotencyKey);
            return keys.length === 1
              ? Effect.fail(
                  new ManagedRelay.ManagedRelaySharedContextError({
                    operation: "control",
                    failure: "relay-unreachable",
                    cause: "lost response",
                  }),
                )
              : Effect.succeed(receipt);
          },
        );
        const runtime = Atom.runtime(
          Layer.mergeAll(
            Layer.succeed(ManagedRelay.ManagedRelayClient, relay),
            Layer.succeed(SecureRandom.SecureRandom, secureRandom),
          ),
        );
        const manager = createSharedContextAccountManager(runtime);
        const session = createManagedRelaySession({
          accountId: "account-a",
          readClerkToken: async () => userToken("account-a"),
        });
        registry.set(managedRelaySessionAtom, session);
        const first = yield* Effect.promise(() =>
          manager.control.run(registry, { session, command: enabled }),
        );
        expect(first._tag).toBe("Failure");
        const retry = yield* Effect.promise(() =>
          manager.control.run(registry, { session, command: enabled }),
        );
        expect(retry._tag).toBe("Success");
        const next = yield* Effect.promise(() =>
          manager.control.run(registry, { session, command: enabled }),
        );
        expect(next._tag).toBe("Success");
        expect(keys).toHaveLength(3);
        expect(keys[0]).toBe(keys[1]);
        expect(keys[2]).not.toBe(keys[1]);
        registry.set(managedRelaySessionAtom, null);
        expect(registry.get(manager.viewAtom)).toEqual({ kind: "signed-out" });
      }).pipe(Effect.scoped),
  );
  it.effect(
    "[control:sc-switch-session-fence] rejects an old response after sign-out or an account switch",
    () =>
      Effect.gen(function* () {
        const registry = AtomRegistry.make();
        yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));
        const started = Promise.withResolvers<void>();
        const release = Promise.withResolvers<void>();
        const session = createManagedRelaySession({
          accountId: "account-a",
          readClerkToken: async () => userToken("account-a"),
        });
        registry.set(managedRelaySessionAtom, session);
        const request = yield* querySharedContextAccount(registry, session, {
          _tag: "overview",
        }).pipe(
          Effect.provideService(
            ManagedRelay.ManagedRelayClient,
            client(() =>
              Effect.promise(async () => {
                started.resolve();
                await release.promise;
                return { _tag: "not-enabled" };
              }),
            ),
          ),
          Effect.flip,
          Effect.forkChild,
        );
        yield* Effect.promise(() => started.promise);
        registry.set(
          managedRelaySessionAtom,
          createManagedRelaySession({
            accountId: "account-b",
            readClerkToken: async () => userToken("account-b"),
          }),
        );
        release.resolve();
        expect(yield* Fiber.join(request)).toMatchObject({
          _tag: "SharedContextSessionError",
          reason: "session-changed",
        });
      }).pipe(Effect.scoped),
  );

  it.effect(
    "[control:sc-filter-record-fence] never shows records of an older filter under a newer one and stamps the loaded page cursor",
    () =>
      Effect.gen(function* () {
        const registry = AtomRegistry.make();
        yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));
        const requests: Array<{
          readonly query: RecordsQuery;
          readonly answer: PromiseWithResolvers<AccountQueryResult>;
        }> = [];
        const waiters: Array<{ readonly count: number; readonly resolve: () => void }> = [];
        const requested = (count: number) =>
          Effect.promise(
            () =>
              new Promise<void>((resolve) => {
                if (requests.length >= count) resolve();
                else waiters.push({ count, resolve });
              }),
          );
        const relay = client((input) => {
          switch (input.query._tag) {
            case "overview":
              return Effect.succeed(overviewResult);
            case "import-grants":
              return Effect.succeed(noGrants);
            case "records": {
              const answer = Promise.withResolvers<AccountQueryResult>();
              requests.push({ query: input.query, answer });
              for (const waiter of waiters) if (requests.length >= waiter.count) waiter.resolve();
              return Effect.promise(() => answer.promise);
            }
            default:
              return Effect.die("unused");
          }
        });
        const manager = createSharedContextAccountManager(
          Atom.runtime(
            Layer.mergeAll(
              Layer.succeed(ManagedRelay.ManagedRelayClient, relay),
              Layer.succeed(
                SecureRandom.SecureRandom,
                SecureRandom.make((size) => new Uint8Array(size)),
              ),
            ),
          ),
        );
        const session = accountSession();
        registry.set(managedRelaySessionAtom, session);
        const seen: Array<SharedContextAccountView> = [];
        const unmount = registry.subscribe(manager.viewAtom, (view) => seen.push(view), {
          immediate: true,
        });
        yield* Effect.addFinalizer(() => Effect.sync(unmount));
        yield* requested(1);
        manager.recordsPage(registry, session, oldCursor);
        yield* requested(2);
        manager.filterRecords(registry, session, MEMORY_KINDS);
        requests[0]?.answer.resolve(correctionsResult("old-filter"));
        requests[1]?.answer.resolve(correctionsResult("old-filter-page"));
        yield* requested(3);
        requests[2]?.answer.resolve(correctionsResult("new-filter"));
        const ready = yield* settledView(registry, manager);

        expect(requests.map(({ query }) => [query.kinds, query.after])).toEqual([
          [SharedRecordKind.literals, null],
          [SharedRecordKind.literals, "old-cursor"],
          [MEMORY_KINDS, null],
        ]);
        expect(ready.recordKinds).toEqual(MEMORY_KINDS);
        expect(ready.data.records.map((record) => record.recordId)).toEqual(["new-filter"]);
        const shown = seen.flatMap((view) =>
          view.kind === "ready" ? view.data.records.map((record) => record.recordId) : [],
        );
        expect([...new Set(shown)]).toEqual(["new-filter"]);

        manager.recordsPage(registry, session, oldCursor);
        yield* requested(4);
        requests[3]?.answer.resolve(correctionsResult("new-filter-page"));
        const paged = yield* settledView(registry, manager);
        expect([paged.recordKinds, paged.recordsAfter, paged.importsAfter]).toEqual([
          MEMORY_KINDS,
          "old-cursor",
          null,
        ]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "shows a retry in progress and keeps the loaded page when a later filter fails to load",
    () =>
      Effect.gen(function* () {
        const registry = AtomRegistry.make();
        yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));
        const unreachable = new ManagedRelay.ManagedRelaySharedContextError({
          operation: "query",
          failure: "relay-unreachable",
          cause: "lost response",
        });
        let records: Effect.Effect<AccountQueryResult, typeof unreachable> =
          Effect.fail(unreachable);
        const relay = client((input) =>
          input.query._tag === "overview"
            ? Effect.succeed(overviewResult)
            : input.query._tag === "records"
              ? records
              : Effect.succeed(noGrants),
        );
        const manager = createSharedContextAccountManager(
          Atom.runtime(
            Layer.mergeAll(
              Layer.succeed(ManagedRelay.ManagedRelayClient, relay),
              Layer.succeed(
                SecureRandom.SecureRandom,
                SecureRandom.make((size) => new Uint8Array(size)),
              ),
            ),
          ),
        );
        const session = accountSession();
        registry.set(managedRelaySessionAtom, session);
        const unmount = registry.mount(manager.viewAtom);
        yield* Effect.addFinalizer(() => Effect.sync(unmount));
        const viewWhere = <View extends SharedContextAccountView>(
          match: (view: SharedContextAccountView) => view is View,
        ) =>
          AtomRegistry.toStream(registry, manager.viewAtom).pipe(
            Stream.filter(match),
            Stream.runHead,
            Effect.flatMap(Effect.fromOption),
          );
        const failed = yield* viewWhere(
          (view): view is Extract<SharedContextAccountView, { kind: "failed" }> =>
            view.kind === "failed",
        );
        expect([failed.message, failed.retrying]).toEqual([unreachable.message, false]);

        const answer = Promise.withResolvers<AccountQueryResult>();
        records = Effect.promise(() => answer.promise);
        manager.refresh(registry);
        expect(registry.get(manager.viewAtom)).toMatchObject({ kind: "failed", retrying: true });
        answer.resolve(correctionsResult("loaded"));
        yield* settledView(registry, manager);

        records = Effect.fail(unreachable);
        manager.filterRecords(registry, session, MEMORY_KINDS);
        const kept = yield* viewWhere(
          (view): view is ReadyView =>
            view.kind === "ready" && !view.refreshing && view.refreshError !== null,
        );
        expect([
          kept.refreshError,
          kept.recordKinds,
          kept.data.records.map((record) => record.recordId),
        ]).toEqual([unreachable.message, SharedRecordKind.literals, ["loaded"]]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "[control:sc-perf-mount-queries] mounts with three relay queries, never polls, and stamps a new check time when a rejected control refreshes",
    () =>
      Effect.gen(function* () {
        const registry = AtomRegistry.make();
        yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));
        const queries: Array<AccountQuery["_tag"]> = [];
        const relay = client(
          (input) =>
            Effect.sync(() => {
              queries.push(input.query._tag);
              return input.query._tag === "overview"
                ? overviewResult
                : input.query._tag === "records"
                  ? correctionsResult("record-a")
                  : noGrants;
            }),
          () => Effect.succeed(staleRevision),
        );
        const manager = createSharedContextAccountManager(
          Atom.runtime(
            Layer.mergeAll(
              Layer.succeed(ManagedRelay.ManagedRelayClient, relay),
              Layer.succeed(
                SecureRandom.SecureRandom,
                SecureRandom.make((size) => new Uint8Array(size)),
              ),
              Layer.succeed(Clock.Clock, yield* Clock.Clock),
            ),
          ),
        );
        const session = accountSession();
        registry.set(managedRelaySessionAtom, session);
        const unmount = registry.mount(manager.viewAtom);
        yield* Effect.addFinalizer(() => Effect.sync(unmount));
        const mounted = yield* settledView(registry, manager);
        expect(queries.toSorted()).toEqual(["import-grants", "overview", "records"]);
        expect(DateTime.toEpochMillis(mounted.checkedAt)).toBe(0);

        yield* TestClock.adjust("1 hour");
        const result = yield* Effect.promise(() =>
          manager.control.run(registry, { session, command: enabled }),
        );
        expect(result._tag === "Success" ? result.value.outcome : null).toEqual(
          staleRevision.outcome,
        );
        const refreshed = yield* settledView(registry, manager);
        expect(queries.toSorted()).toEqual([
          "import-grants",
          "import-grants",
          "overview",
          "overview",
          "records",
          "records",
        ]);
        expect(DateTime.toEpochMillis(refreshed.checkedAt)).toBe(3_600_000);
      }).pipe(Effect.scoped),
  );
});
