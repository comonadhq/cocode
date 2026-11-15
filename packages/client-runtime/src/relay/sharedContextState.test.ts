import { describe, expect, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { Atom, AsyncResult, AtomRegistry } from "effect/reactivity";
import { TestClock } from "effect/testing";
import {
  AccountQueryEnvelope,
  AccountQueryResult,
  ControlReceipt,
  ImportGrantId,
  RecordId,
  SharedRecordKind,
  UserControlCommand,
  type AccountQuery,
  type SharedRecord,
} from "@cocode/contracts/sharedContext";
import * as ManagedRelay from "./managedRelay.ts";
import { createManagedRelaySession, managedRelaySessionAtom } from "./managedRelayState.ts";
import { describeView } from "./sharedContextPage.ts";
import { RECORD_FILTERS } from "./sharedContextPage/model.ts";
import * as RpcHttp from "../rpc/http.ts";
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
const overviewWith = (reviewItems: number, revision = 1) =>
  decodeResult({
    _tag: "overview",
    overview: {
      accountId: "account-a",
      revision,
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
      reviewItems,
      usage: { storedBytes: 1, limitBytes: 26_214_400, state: "ok" },
    },
  });
const overviewResult = overviewWith(0);
const noGrants = decodeResult({ _tag: "import-grants", grants: [], next: null });
const notFound = decodeResult({ _tag: "not-found" });
const openedRecord = Schema.decodeSync(RecordId)("review-b");
const oldCursor = Schema.decodeSync(RecordId)("old-cursor");
const oldGrantCursor = Schema.decodeSync(ImportGrantId)("old-grant-cursor");
const acceptReview = (recordId: string) =>
  Schema.decodeSync(UserControlCommand)({
    _tag: "resolve-review",
    reviewItem: { recordId, revision: 1 },
    resolution: "accept-candidate",
  });
const unreachable = new ManagedRelay.ManagedRelaySharedContextError({
  operation: "query",
  failure: "relay-unreachable",
  cause: "lost response",
});
const acceptedReview = Schema.decodeSync(ControlReceipt)({
  actor: "account-a",
  accountRevision: 2,
  outcome: { _tag: "applied", refs: [{ _tag: "record", recordId: "review-a" }] },
});
const reviewResult = (recordIds: ReadonlyArray<string>) =>
  decodeResult({
    _tag: "records",
    records: recordIds.map((recordId) => ({
      recordId,
      revision: 1,
      changedAt: 1,
      author: { _tag: "user", accountId: "account-a" },
      body: {
        _tag: "review-item",
        reason: "uncertain-conflict",
        scope: { _tag: "personal" },
        candidate: recordId,
        sources: [],
        contests: null,
      },
    })),
    next: null,
  });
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
const memoryRecord = (recordId: string): typeof SharedRecord.Encoded => ({
  recordId,
  revision: 1,
  changedAt: 1,
  author: { _tag: "user", accountId: "account-a" },
  body: {
    _tag: "memory",
    scope: { _tag: "personal" },
    claim: recordId,
    basis: "owner-input",
    evidence: [],
  },
});
const contesting = (recordId: string, contested: string | null): typeof SharedRecord.Encoded => ({
  recordId,
  revision: 1,
  changedAt: 1,
  author: { _tag: "routine", runId: "run-a", claimEpoch: 1 },
  body: {
    _tag: "review-item",
    reason: "correction-dispute",
    scope: { _tag: "personal" },
    candidate: recordId,
    sources: [],
    contests: contested === null ? null : { recordId: contested, revision: 1 },
  },
});
const recordsOf = (records: ReadonlyArray<typeof SharedRecord.Encoded>) =>
  decodeResult({ _tag: "records", records, next: null });
const encodeResult = Schema.encodeSync(AccountQueryResult);
const decodeEnvelope = Schema.decodeUnknownSync(Schema.fromJsonString(AccountQueryEnvelope));
const httpRelay = (fetchFn: typeof globalThis.fetch) =>
  Layer.build(
    ManagedRelay.layer({ relayUrl: "https://relay.example.test", clientId: "cocode-mobile" }).pipe(
      Layer.provide(
        Layer.succeed(
          ManagedRelay.ManagedRelayDpopSigner,
          ManagedRelay.ManagedRelayDpopSigner.of({
            thumbprint: Effect.succeed("client-thumbprint"),
            createProof: (input) => Effect.succeed(`proof:${input.url}`),
          }),
        ),
      ),
      Layer.provide(RpcHttp.layerRemoteHttpClient(fetchFn)),
    ),
  ).pipe(Effect.map((context) => Context.get(context, ManagedRelay.ManagedRelayClient)));
type RecordsQuery = Extract<AccountQuery, { readonly _tag: "records" }>;
type ReadyView = Extract<SharedContextAccountView, { readonly kind: "ready" }>;
const MEMORY_KINDS = ["memory", "correction"] as const satisfies ReadonlyArray<SharedRecordKind>;
const REVIEW_KINDS = RECORD_FILTERS.review.kinds;

const accountSession = () =>
  createManagedRelaySession({
    accountId: "account-a",
    readClerkToken: async () => userToken("account-a"),
  });

const accountManager = (
  relay: ManagedRelay.ManagedRelayClient["Service"],
  clock: Layer.Layer<never> = Layer.empty,
) =>
  createSharedContextAccountManager(
    Atom.runtime(
      Layer.mergeAll(
        Layer.succeed(ManagedRelay.ManagedRelayClient, relay),
        Layer.succeed(
          SecureRandom.SecureRandom,
          SecureRandom.make((size) => new Uint8Array(size)),
        ),
        clock,
      ),
    ),
  );

const holdRecords = () => {
  const queries: Array<AccountQuery["_tag"]> = [];
  const held: Array<{
    readonly query: RecordsQuery;
    readonly answer: PromiseWithResolvers<AccountQueryResult>;
    dropped: boolean;
  }> = [];
  const waiters: Array<{ readonly count: number; readonly resolve: () => void }> = [];
  const relay = client((input) => {
    queries.push(input.query._tag);
    switch (input.query._tag) {
      case "overview":
        return Effect.succeed(overviewResult);
      case "import-grants":
        return Effect.succeed(noGrants);
      case "records": {
        const request = {
          query: input.query,
          answer: Promise.withResolvers<AccountQueryResult>(),
          dropped: false,
        };
        held.push(request);
        for (const waiter of waiters) if (held.length >= waiter.count) waiter.resolve();
        return Effect.promise(() => request.answer.promise).pipe(
          Effect.onInterrupt(() =>
            Effect.sync(() => {
              request.dropped = true;
            }),
          ),
        );
      }
      default:
        return Effect.die("unused");
    }
  });
  const requested = (count: number) =>
    Effect.promise(
      () =>
        new Promise<void>((resolve) => {
          if (held.length >= count) resolve();
          else waiters.push({ count, resolve });
        }),
    );
  return { relay, queries, held, requested };
};

const shownIds = (view: ReadyView) => view.data.records.map((record) => record.recordId);
const contestedIds = (view: ReadyView) => {
  const contested = view.data.contestedRecords;
  return contested?.kind === "loaded"
    ? contested.records.map((record) => record.recordId)
    : contested?.kind;
};

const viewWhere = <View extends SharedContextAccountView>(
  registry: AtomRegistry.AtomRegistry,
  manager: SharedContextAccountManager,
  match: (view: SharedContextAccountView) => view is View,
) =>
  AtomRegistry.toStream(registry, manager.viewAtom).pipe(
    Stream.filter(match),
    Stream.runHead,
    Effect.flatMap(Effect.fromOption),
  );

const settledPage = (view: SharedContextAccountView): view is ReadyView =>
  view.kind === "ready" &&
  !view.refreshing &&
  view.lists.records.kind !== "loading" &&
  view.lists.imports.kind !== "loading";

const settledView = (registry: AtomRegistry.AtomRegistry, manager: SharedContextAccountManager) =>
  viewWhere(registry, manager, settledPage);

const settledOverview = (
  registry: AtomRegistry.AtomRegistry,
  manager: SharedContextAccountManager,
) =>
  AtomRegistry.toStream(registry, manager.currentOverviewAtom).pipe(
    Stream.filter(
      (overview) => overview !== null && AsyncResult.isSuccess(overview) && !overview.waiting,
    ),
    Stream.runHead,
  );

const failedRefresh = (registry: AtomRegistry.AtomRegistry, manager: SharedContextAccountManager) =>
  viewWhere(
    registry,
    manager,
    (view): view is ReadyView =>
      view.kind === "ready" && !view.refreshing && view.refreshError !== null,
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
        const { relay, held: requests, requested } = holdRecords();
        const manager = accountManager(relay);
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
    "[control:sc-filter-pending] keeps the loaded rows under their filter while a filter loads, drops a late answer for an older filter and sends only records queries",
    () =>
      Effect.gen(function* () {
        const registry = AtomRegistry.make();
        yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));
        const { relay, queries, held, requested } = holdRecords();
        const manager = accountManager(relay);
        const session = accountSession();
        registry.set(managedRelaySessionAtom, session);
        const shown = new Set<string>();
        const unmount = registry.subscribe(
          manager.viewAtom,
          (view) => {
            if (view.kind === "ready") for (const id of shownIds(view)) shown.add(id);
          },
          { immediate: true },
        );
        yield* Effect.addFinalizer(() => Effect.sync(unmount));
        yield* requested(1);
        held[0]?.answer.resolve(correctionsResult("loaded"));
        yield* settledView(registry, manager);
        const mounted = queries.length;

        manager.filterRecords(registry, session, MEMORY_KINDS);
        yield* requested(2);
        const busy = registry.get(manager.viewAtom);
        expect(
          busy.kind === "ready"
            ? [busy.kind, busy.refreshing, busy.recordKinds, shownIds(busy)]
            : [busy.kind],
        ).toEqual(["ready", true, SharedRecordKind.literals, ["loaded"]]);

        manager.filterRecords(registry, session, REVIEW_KINDS);
        yield* requested(3);
        const [, late, latest] = held;
        latest?.answer.resolve(reviewResult(["review-new"]));
        const ready = yield* settledView(registry, manager);
        late?.answer.resolve(correctionsResult("memory-late"));
        yield* Effect.promise(async () => late?.answer.promise);

        expect([ready.recordKinds, shownIds(ready)]).toEqual([REVIEW_KINDS, ["review-new"]]);
        expect(held.map(({ query, dropped }) => [query.kinds, dropped])).toEqual([
          [SharedRecordKind.literals, false],
          [MEMORY_KINDS, true],
          [REVIEW_KINDS, false],
        ]);
        expect([...shown]).toEqual(["loaded", "review-new"]);
        expect(queries.slice(mounted)).toEqual(["records", "records"]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "[control:sc-action-refresh] loads the lists only after the overview that a control refreshes, keeps them when that overview fails until a filter loads it again, and every shown review count equals the list length",
    () =>
      Effect.gen(function* () {
        const registry = AtomRegistry.make();
        yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));
        let reviews = ["review-a", "review-b"];
        let overview: "answer" | "hold" | "fail" = "answer";
        const overviewHeld = Promise.withResolvers<void>();
        const queries: Array<AccountQuery["_tag"]> = [];
        const overviewAnswer = () => {
          switch (overview) {
            case "answer":
              return Effect.sync(() => overviewWith(reviews.length));
            case "hold":
              return Effect.promise(() => overviewHeld.promise).pipe(
                Effect.map(() => overviewWith(reviews.length)),
              );
            case "fail":
              return Effect.fail(unreachable);
          }
        };
        const manager = accountManager(
          client(
            (input) => {
              queries.push(input.query._tag);
              switch (input.query._tag) {
                case "overview":
                  return overviewAnswer();
                case "records":
                  return Effect.succeed(reviewResult(reviews));
                case "import-grants":
                  return Effect.succeed(noGrants);
                default:
                  return Effect.succeed(notFound);
              }
            },
            (input) =>
              Effect.sync(() => {
                const { command } = input;
                if (command._tag === "resolve-review")
                  reviews = reviews.filter((id) => id !== command.reviewItem.recordId);
                return acceptedReview;
              }),
          ),
        );
        const session = accountSession();
        registry.set(managedRelaySessionAtom, session);
        const openRecordAfterEarlierQueries = () =>
          Effect.promise(() =>
            manager.query.run(registry, {
              session,
              query: { _tag: "record", recordId: openedRecord },
            }),
          );
        const pairs: Array<readonly [number, number]> = [];
        const unmount = registry.subscribe(
          manager.viewAtom,
          (view) => {
            if (view.kind === "ready" && view.lists.records.kind === "loaded")
              pairs.push([view.data.overview.reviewItems, view.data.records.length]);
          },
          { immediate: true },
        );
        yield* Effect.addFinalizer(() => Effect.sync(unmount));
        yield* settledView(registry, manager);
        const mounted = queries.length;

        overview = "hold";
        const result = yield* Effect.promise(() =>
          manager.control.run(registry, { session, command: acceptReview("review-a") }),
        );
        expect(result._tag === "Success" ? result.value.outcome : null).toEqual(
          acceptedReview.outcome,
        );
        yield* openRecordAfterEarlierQueries();
        expect(queries.slice(mounted)).toEqual(["overview", "record"]);
        overviewHeld.resolve();
        const refreshed = yield* settledView(registry, manager);
        expect([refreshed.data.overview.reviewItems, shownIds(refreshed)]).toEqual([
          1,
          ["review-b"],
        ]);
        expect(queries.slice(mounted + 2).toSorted()).toEqual(["import-grants", "records"]);

        overview = "fail";
        const failedAt = queries.length;
        yield* Effect.promise(() =>
          manager.control.run(registry, { session, command: acceptReview("review-b") }),
        );
        const failed = yield* failedRefresh(registry, manager);
        yield* openRecordAfterEarlierQueries();
        expect(queries.slice(failedAt)).toEqual(["overview", "record"]);
        expect([failed.refreshError, failed.data.overview.reviewItems, shownIds(failed)]).toEqual([
          unreachable.message,
          1,
          ["review-b"],
        ]);

        overview = "answer";
        const retriedAt = queries.length;
        manager.filterRecords(registry, session, REVIEW_KINDS);
        const busy = registry.get(manager.viewAtom);
        expect(
          busy.kind === "ready" ? [busy.refreshing, busy.recordKinds, shownIds(busy)] : [busy.kind],
        ).toEqual([true, SharedRecordKind.literals, ["review-b"]]);
        const retried = yield* settledView(registry, manager);
        expect([
          retried.refreshError,
          retried.recordKinds,
          retried.data.overview.reviewItems,
          shownIds(retried),
        ]).toEqual([null, REVIEW_KINDS, 0, []]);
        expect([queries[retriedAt], queries.slice(retriedAt + 1).toSorted()]).toEqual([
          "overview",
          ["import-grants", "records"],
        ]);
        expect(pairs.filter(([count, length]) => count !== length)).toEqual([]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "shows a failed first records read and its retry in the records list, and keeps the loaded page when a later filter fails to load",
    () =>
      Effect.gen(function* () {
        const registry = AtomRegistry.make();
        yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));
        let records: Effect.Effect<AccountQueryResult, typeof unreachable> =
          Effect.fail(unreachable);
        const relay = client((input) =>
          input.query._tag === "overview"
            ? Effect.succeed(overviewResult)
            : input.query._tag === "records"
              ? records
              : Effect.succeed(noGrants),
        );
        const manager = accountManager(relay);
        const session = accountSession();
        registry.set(managedRelaySessionAtom, session);
        const unmount = registry.mount(manager.viewAtom);
        yield* Effect.addFinalizer(() => Effect.sync(unmount));
        const failed = yield* viewWhere(
          registry,
          manager,
          (view): view is ReadyView => settledPage(view) && view.lists.records.kind === "failed",
        );
        expect([failed.lists, failed.refreshing, failed.refreshError]).toEqual([
          {
            records: { kind: "failed", message: unreachable.message },
            imports: { kind: "loaded" },
          },
          false,
          null,
        ]);

        const answer = Promise.withResolvers<AccountQueryResult>();
        records = Effect.promise(() => answer.promise);
        manager.refresh(registry);
        expect(registry.get(manager.viewAtom)).toMatchObject({
          kind: "ready",
          refreshing: true,
          lists: { records: { kind: "loading" } },
        });
        answer.resolve(correctionsResult("loaded"));
        yield* settledView(registry, manager);

        records = Effect.fail(unreachable);
        manager.filterRecords(registry, session, MEMORY_KINDS);
        const kept = yield* failedRefresh(registry, manager);
        expect([
          kept.refreshError,
          kept.recordKinds,
          kept.data.records.map((record) => record.recordId),
        ]).toEqual([unreachable.message, SharedRecordKind.literals, ["loaded"]]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "[control:sc-perf-mount-queries] mounts with three relay queries, sends one query for a records page or an imports page, never polls, and stamps a new check time when a rejected control refreshes",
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
        const manager = accountManager(relay, Layer.succeed(Clock.Clock, yield* Clock.Clock));
        const session = accountSession();
        registry.set(managedRelaySessionAtom, session);
        const unmount = registry.mount(manager.viewAtom);
        yield* Effect.addFinalizer(() => Effect.sync(unmount));
        const mounted = yield* settledView(registry, manager);
        expect(queries.toSorted()).toEqual(["import-grants", "overview", "records"]);
        expect(DateTime.toEpochMillis(mounted.checkedAt)).toBe(0);

        manager.recordsPage(registry, session, oldCursor);
        const recordsPage = yield* settledView(registry, manager);
        manager.importsPage(registry, session, oldGrantCursor);
        const importsPage = yield* settledView(registry, manager);
        expect([recordsPage.recordsAfter, importsPage.importsAfter, queries.slice(3)]).toEqual([
          "old-cursor",
          "old-grant-cursor",
          ["records", "import-grants"],
        ]);

        yield* TestClock.adjust("1 hour");
        const result = yield* Effect.promise(() =>
          manager.control.run(registry, { session, command: enabled }),
        );
        expect(result._tag === "Success" ? result.value.outcome : null).toEqual(
          staleRevision.outcome,
        );
        const refreshed = yield* settledView(registry, manager);
        expect(queries.slice(5).toSorted()).toEqual(["import-grants", "overview", "records"]);
        expect(DateTime.toEpochMillis(refreshed.checkedAt)).toBe(3_600_000);
      }).pipe(Effect.scoped),
  );

  it.effect.each([
    {
      name: "the relay answers",
      visit: "page",
      thenSettingsReviews: null,
      newSession: false,
      relay: "answers",
      first: [true, 1, 1, ["review-a"]],
      settled: [null, 2, 2, ["review-a", "review-b"]],
    },
    {
      name: "the relay fails",
      visit: "page",
      thenSettingsReviews: null,
      newSession: false,
      relay: "fails",
      first: [true, 1, 1, ["review-a"]],
      settled: [unreachable.message, 1, 1, ["review-a"]],
    },
    {
      name: "a new relay session starts",
      visit: "page",
      thenSettingsReviews: null,
      newSession: true,
      relay: "answers",
      first: "loading",
      settled: [null, 2, 2, ["review-a", "review-b"]],
    },
    {
      name: "only Settings read the overview",
      visit: "settings",
      thenSettingsReviews: null,
      newSession: false,
      relay: "answers",
      first: [true, 1, 1, "loading"],
      settled: [null, 2, 2, ["review-a", "review-b"]],
    },
    {
      name: "Settings read a newer review count after a page visit",
      visit: "page",
      thenSettingsReviews: ["review-a", "review-b"],
      newSession: false,
      relay: "answers",
      first: [true, 2, 2, "loading"],
      settled: [null, 2, 3, ["review-a", "review-b"]],
    },
    {
      name: "Settings read a newer overview with the same review count after a page visit",
      visit: "page",
      thenSettingsReviews: ["review-a"],
      newSession: false,
      relay: "answers",
      first: [true, 1, 2, ["review-a"]],
      settled: [null, 2, 3, ["review-a", "review-b"]],
    },
    {
      name: "the open page refreshes while the records read waits",
      visit: "open page",
      thenSettingsReviews: null,
      newSession: false,
      relay: "holds records",
      first: [true, 1, 1, ["review-a"]],
      settled: [null, 2, 2, "loading"],
    },
    {
      name: "the open page refreshes and the records read fails",
      visit: "open page",
      thenSettingsReviews: null,
      newSession: false,
      relay: "fails records",
      first: [true, 1, 1, ["review-a"]],
      settled: [null, 2, 2, "failed"],
    },
  ] as const)(
    "[control:sc-page-open-instant] SCP-PAGE-OPEN-INSTANT shows the newest overview of the relay session at once while it reads again when $name",
    ({ visit, thenSettingsReviews, newSession, relay, first, settled }) =>
      Effect.gen(function* () {
        const registry = AtomRegistry.make();
        yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));
        const idle = Effect.callback<void>((resume) => {
          registry.schedulerAsync.makeDispatcher().scheduleTask(() => resume(Effect.void), 0);
        });
        let reviews = ["review-a"];
        let mode: typeof relay = "answers";
        let overviewReads = 0;
        const recordsAsked = Promise.withResolvers<void>();
        const manager = accountManager(
          client((input) => {
            if (mode === "fails") return Effect.fail(unreachable);
            switch (input.query._tag) {
              case "overview":
                return Effect.succeed(overviewWith(reviews.length, ++overviewReads));
              case "records":
                if (mode === "answers") return Effect.succeed(reviewResult(reviews));
                recordsAsked.resolve();
                return mode === "holds records" ? Effect.never : Effect.fail(unreachable);
              default:
                return Effect.succeed(noGrants);
            }
          }),
        );
        const opened: Array<SharedContextAccountView> = [];
        const openPage = Effect.gen(function* () {
          const unmount = registry.subscribe(manager.viewAtom, (view) => opened.push(view), {
            immediate: true,
          });
          yield* Effect.addFinalizer(() => Effect.sync(unmount));
        });
        registry.set(managedRelaySessionAtom, accountSession());
        if (visit === "open page") yield* openPage;
        if (visit === "settings") yield* settledOverview(registry, manager);
        else yield* settledView(registry, manager);
        yield* idle;
        if (thenSettingsReviews !== null) {
          reviews = [...thenSettingsReviews];
          yield* settledOverview(registry, manager);
          yield* idle;
        }

        reviews = ["review-a", "review-b"];
        mode = relay;
        if (newSession) registry.set(managedRelaySessionAtom, accountSession());
        const shownFrom = opened.length;
        if (visit === "open page") manager.refresh(registry);
        else yield* openPage;
        const reopened: SharedContextAccountView =
          relay === "holds records"
            ? yield* Effect.promise(() => recordsAsked.promise).pipe(
                Effect.map(() => registry.get(manager.viewAtom)),
              )
            : yield* viewWhere(
                registry,
                manager,
                (view): view is Extract<SharedContextAccountView, { kind: "ready" | "failed" }> =>
                  settledPage(view) || (view.kind === "failed" && !view.retrying),
              );

        const shown = opened[shownFrom];
        const page = (view: ReadyView) => [
          view.data.overview.reviewItems,
          view.data.overview.revision,
          view.lists.records.kind === "loaded" ? shownIds(view) : view.lists.records.kind,
        ];
        expect({
          first: shown?.kind === "ready" ? [shown.refreshing, ...page(shown)] : shown?.kind,
          settled:
            reopened.kind === "ready" ? [reopened.refreshError, ...page(reopened)] : reopened.kind,
        }).toEqual({ first, settled });
      }).pipe(Effect.scoped),
  );

  it.effect(
    "[control:sc-settings-open-overview-only] SCP-PAGE-OPEN-INSTANT a Settings open reads only the overview, and a page open in that visit reads no second overview",
    () =>
      Effect.gen(function* () {
        const registry = AtomRegistry.make();
        yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));
        const idle = Effect.callback<void>((resume) => {
          registry.schedulerAsync.makeDispatcher().scheduleTask(() => resume(Effect.void), 0);
        });
        const queries: Array<AccountQuery["_tag"]> = [];
        const manager = accountManager(
          client((input) => {
            queries.push(input.query._tag);
            switch (input.query._tag) {
              case "overview":
                return Effect.succeed(overviewResult);
              case "records":
                return Effect.succeed(reviewResult(["review-a"]));
              default:
                return Effect.succeed(noGrants);
            }
          }),
        );
        registry.set(managedRelaySessionAtom, accountSession());
        const closeSettings = registry.mount(manager.currentOverviewAtom);
        yield* Effect.addFinalizer(() => Effect.sync(closeSettings));
        yield* settledOverview(registry, manager);
        yield* idle;
        const settingsOpen = [...queries];

        yield* settledView(registry, manager);

        expect({ settingsOpen, pageOpen: queries.slice(settingsOpen.length) }).toEqual({
          settingsOpen: ["overview"],
          pageOpen: ["records", "import-grants"],
        });
      }).pipe(Effect.scoped),
  );

  it.effect(
    "[control:sc-page-open-ready-from-overview] SCP-PAGE-OPEN-INSTANT opens ready from the overview that Settings read, while the records and import grants load and fail in their own lists",
    () =>
      Effect.gen(function* () {
        const registry = AtomRegistry.make();
        yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));
        type Answer = Effect.Effect<AccountQueryResult, typeof unreachable>;
        const records = Promise.withResolvers<Answer>();
        const imports = Promise.withResolvers<Answer>();
        const manager = accountManager(
          client((input) => {
            switch (input.query._tag) {
              case "overview":
                return Effect.succeed(overviewWith(1));
              case "records":
                return Effect.flatten(Effect.promise(() => records.promise));
              default:
                return Effect.flatten(Effect.promise(() => imports.promise));
            }
          }),
        );
        registry.set(managedRelaySessionAtom, accountSession());
        const closeSettings = registry.mount(manager.currentOverviewAtom);
        yield* Effect.addFinalizer(() => Effect.sync(closeSettings));
        yield* settledOverview(registry, manager);
        const shown = (view: ReadyView) => [
          describeView(view, true).kind,
          view.lists,
          view.data.overview.reviewItems,
          shownIds(view),
          view.refreshError,
        ];
        const opened: Array<SharedContextAccountView> = [];
        const unmount = registry.subscribe(manager.viewAtom, (view) => opened.push(view), {
          immediate: true,
        });
        yield* Effect.addFinalizer(() => Effect.sync(unmount));
        const [first] = opened;
        expect(first?.kind === "ready" ? shown(first) : first?.kind).toEqual([
          "ready",
          { records: { kind: "loading" }, imports: { kind: "loading" } },
          1,
          [],
          null,
        ]);

        records.resolve(Effect.succeed(reviewResult(["review-a"])));
        const listed = yield* viewWhere(
          registry,
          manager,
          (view): view is ReadyView =>
            view.kind === "ready" && view.lists.records.kind === "loaded",
        );
        imports.resolve(Effect.fail(unreachable));
        const failed = yield* viewWhere(
          registry,
          manager,
          (view): view is ReadyView =>
            view.kind === "ready" && view.lists.imports.kind === "failed",
        );

        expect({ listed: shown(listed), failed: shown(failed) }).toEqual({
          listed: [
            "ready",
            { records: { kind: "loaded" }, imports: { kind: "loading" } },
            1,
            ["review-a"],
            null,
          ],
          failed: [
            "ready",
            {
              records: { kind: "loaded" },
              imports: { kind: "failed", message: unreachable.message },
            },
            1,
            ["review-a"],
            null,
          ],
        });
      }).pipe(Effect.scoped),
  );

  it.effect(
    "[control:sc-review-current-queries] SCP-REVIEW-CURRENT loads the memories that a records page contests with one record-ids query for the distinct ids off the page",
    () =>
      Effect.gen(function* () {
        const registry = AtomRegistry.make();
        yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));
        const sent: Array<string> = [];
        let page = recordsOf([
          memoryRecord("memory-on-page"),
          contesting("review-a", "memory-off-page"),
          contesting("review-b", "memory-off-page"),
          contesting("review-c", "memory-on-page"),
          contesting("review-d", null),
        ]);
        const relay = client((input) =>
          Effect.sync(() => {
            const query = input.query;
            switch (query._tag) {
              case "overview":
                sent.push(query._tag);
                return overviewResult;
              case "import-grants":
                sent.push(query._tag);
                return noGrants;
              case "records":
                sent.push(query._tag);
                return page;
              case "record-ids":
                sent.push(`record-ids ${query.recordIds.join(" ")}`);
                return recordsOf(query.recordIds.map(memoryRecord));
              default:
                sent.push(query._tag);
                return notFound;
            }
          }),
        );
        const manager = accountManager(relay);
        const session = accountSession();
        registry.set(managedRelaySessionAtom, session);
        const unmount = registry.mount(manager.viewAtom);
        yield* Effect.addFinalizer(() => Effect.sync(unmount));
        const mounted = yield* settledView(registry, manager);
        const mountQueries = sent.splice(0);

        page = recordsOf([
          contesting("review-a", "memory-x"),
          contesting("review-c", "memory-on-page"),
          contesting("review-e", "memory-x"),
        ]);
        manager.filterRecords(registry, session, REVIEW_KINDS);
        const review = yield* settledView(registry, manager);
        const reviewQueries = sent.splice(0);

        page = recordsOf([memoryRecord("memory-y"), contesting("review-f", null)]);
        manager.filterRecords(registry, session, MEMORY_KINDS);
        const memories = yield* settledView(registry, manager);

        expect({
          mountQueries: mountQueries.toSorted(),
          reviewQueries,
          memoriesQueries: sent,
          contested: [mounted, review, memories].map(contestedIds),
        }).toEqual({
          mountQueries: ["import-grants", "overview", "record-ids memory-off-page", "records"],
          reviewQueries: ["records", "record-ids memory-x memory-on-page"],
          memoriesQueries: ["records"],
          contested: [["memory-off-page"], ["memory-x", "memory-on-page"], []],
        });
      }).pipe(Effect.scoped),
  );

  it.effect(
    "[control:sc-rollout-record-ids] SC-ROLLOUT keeps the records list when record-ids fails, with no current memory after an empty 400 from an old relay and a failed current memory after any other failure",
    () =>
      Effect.gen(function* () {
        const failed = [null, ["review-a"], "failed"];
        const rows = [
          ["old relay", () => new Response(null, { status: 400 }), [null, ["review-a"], []]],
          [
            "relay persistence failure",
            () =>
              Response.json(
                {
                  _tag: "RelayInternalError",
                  code: "internal_error",
                  reason: "persistence_failed",
                  traceId: "trace-a",
                },
                { status: 500 },
              ),
            failed,
          ],
          ["payload too large", () => new Response(null, { status: 413 }), failed],
        ] as const;
        const outcomes = [];
        for (const [name, recordIdsAnswer] of rows) {
          outcomes.push(
            yield* Effect.gen(function* () {
              const sent: Array<AccountQuery["_tag"]> = [];
              const fetchFn = ((_url, init) => {
                const { query } = decodeEnvelope(String(init?.body));
                sent.push(query._tag);
                switch (query._tag) {
                  case "overview":
                    return Promise.resolve(Response.json(encodeResult(overviewResult)));
                  case "import-grants":
                    return Promise.resolve(Response.json(encodeResult(noGrants)));
                  case "records":
                    return Promise.resolve(
                      Response.json(
                        encodeResult(recordsOf([contesting("review-a", "memory-off-page")])),
                      ),
                    );
                  default:
                    return Promise.resolve(recordIdsAnswer());
                }
              }) satisfies typeof globalThis.fetch;
              const registry = AtomRegistry.make();
              yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));
              const manager = accountManager(yield* httpRelay(fetchFn));
              const session = accountSession();
              registry.set(managedRelaySessionAtom, session);
              const unmount = registry.mount(manager.viewAtom);
              yield* Effect.addFinalizer(() => Effect.sync(unmount));
              const settled = yield* viewWhere(
                registry,
                manager,
                (view): view is Extract<SharedContextAccountView, { kind: "ready" | "failed" }> =>
                  settledPage(view) || (view.kind === "failed" && !view.retrying),
              );
              return [
                name,
                sent.toSorted(),
                settled.kind === "ready"
                  ? [settled.refreshError, shownIds(settled), contestedIds(settled)]
                  : [settled.kind, settled.message],
              ];
            }).pipe(Effect.scoped),
          );
        }
        expect(outcomes).toEqual(
          rows.map(([name, , view]) => [
            name,
            ["import-grants", "overview", "record-ids", "records"],
            view,
          ]),
        );
      }),
  );
});
