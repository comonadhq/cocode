import { describe, expect, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { Atom, AtomRegistry } from "effect/reactivity";
import { TestClock } from "effect/testing";
import { EnvironmentId, ProjectId, ThreadId } from "@cocode/contracts";
import {
  AccountQueryEnvelope,
  AccountQueryResult,
  AccountRevision,
  ContentDigest,
  ControlReceipt,
  DirectAccountControlCommand,
  IdempotencyKey,
  ImportGrantId,
  OVERVIEW_SUPPRESSION_LIMIT,
  RecordId,
  RecordRevision,
  SharedRecordKind,
  Suppression,
  SuppressionId,
  SuppressionsResult,
  UserControlCommand,
  type AccountQuery,
  type SharedRecord,
  type SuppressionsQuery,
} from "@cocode/contracts/sharedContext";
import { SharedContextStatusResult } from "@cocode/contracts/sharedContextRpc";
import * as ManagedRelay from "./managedRelay.ts";
import {
  createManagedRelaySession,
  managedRelaySessionAtom,
  setManagedRelaySession,
} from "./managedRelayState.ts";
import {
  checkKey,
  flowControlLocked,
  IDLE_BUSY_STATE,
  type CheckKey,
  type StoredSyncTime,
} from "./sharedContextAccountCache.ts";
import { describeView } from "./sharedContextPage.ts";
import { RECORD_FILTERS } from "./sharedContextPage/model.ts";
import * as RpcHttp from "../rpc/http.ts";
import {
  createSharedContextAccountManager,
  createWebStoragePendingBatchStore,
  querySharedContextAccount,
  type PendingBatchEntry,
  type PendingBatchStore,
  type SharedContextAccountManager,
  type SharedContextAccountManagerOptions,
  type SharedContextPageView,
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
  options: {
    readonly relayUrl?: string;
    readonly querySuppressions?: NonNullable<
      ManagedRelay.ManagedRelayClient["Service"]["querySuppressions"]
    >;
  } = {},
) =>
  ManagedRelay.ManagedRelayClient.of({
    relayUrl: options.relayUrl ?? "https://relay.example.test",
    sharedContextQuery: query,
    sharedContextControl: control,
    ...(options.querySuppressions === undefined
      ? {}
      : { querySuppressions: options.querySuppressions }),
    listEnvironments: () => Effect.die("unused"),
    listDevices: () => Effect.die("unused"),
    listHostRequests: () => Effect.die("unused"),
    approveHostRequest: () => Effect.die("unused"),
    rejectHostRequest: () => Effect.die("unused"),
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

const decodeDirectCommand = Schema.decodeSync(DirectAccountControlCommand);
const decodeEnvironmentId = Schema.decodeSync(EnvironmentId);
const decodeThreadId = Schema.decodeSync(ThreadId);
const enabled = Schema.decodeSync(UserControlCommand)({
  _tag: "enable-shared-context",
  limitBytes: 26_214_400,
});
const decodeReceipt = Schema.decodeSync(ControlReceipt);
const receipt = decodeReceipt({
  actor: "account-a",
  accountRevision: 1,
  outcome: { _tag: "applied", refs: [{ _tag: "controls" }] },
});
const decodeResult = Schema.decodeSync(AccountQueryResult);
const decodeRecordId = Schema.decodeSync(RecordId);
const decodeSuppression = Schema.decodeSync(Suppression);
const decodeSuppressionsResult = Schema.decodeSync(SuppressionsResult);
const decodeStatus = Schema.decodeSync(SharedContextStatusResult);
const replayedReceipt = Schema.decodeSync(ControlReceipt)({
  actor: "account-a",
  accountRevision: 2,
  outcome: { _tag: "replayed", originalRevision: 2 },
});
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
const decodeCommand = Schema.decodeSync(UserControlCommand);
const acceptReview = (recordId: string) =>
  decodeCommand({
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
type ReadyView = Extract<SharedContextPageView, { readonly kind: "ready" }>;
const MEMORY_KINDS = ["memory", "correction"] as const satisfies ReadonlyArray<SharedRecordKind>;
const REVIEW_KINDS = RECORD_FILTERS.review.kinds;

const decodeSubFromToken = (token: string): string => {
  const payload = token.split(".")[1] ?? "";
  const decoded = atob(payload.replaceAll("-", "+").replaceAll("_", "/"));
  return decoded.includes('"account-b"') ? "account-b" : "account-a";
};

const encodeDirectCmd = Schema.encodeSync(Schema.fromJsonString(DirectAccountControlCommand));
const decodeIdempotencyKey = Schema.decodeSync(IdempotencyKey);

const accountSession = () =>
  createManagedRelaySession({
    accountId: "account-a",
    readClerkToken: async () => userToken("account-a"),
  });

const accountManager = (
  relay: ManagedRelay.ManagedRelayClient["Service"],
  clock: Layer.Layer<never> = Layer.empty,
  options?: SharedContextAccountManagerOptions,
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
    options,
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

const defaultPageAtom = (manager: SharedContextAccountManager) =>
  manager.pageAtom({ records: true, imports: false, suppressions: false });

const viewWhere = <View extends SharedContextPageView>(
  registry: AtomRegistry.AtomRegistry,
  manager: SharedContextAccountManager,
  match: (view: SharedContextPageView) => view is View,
) =>
  AtomRegistry.toStream(registry, defaultPageAtom(manager)).pipe(
    Stream.filter(match),
    Stream.runHead,
    Effect.flatMap(Effect.fromOption),
  );

const settledPage = (view: SharedContextPageView): view is ReadyView =>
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
  AtomRegistry.toStream(registry, manager.accountAtom).pipe(
    Stream.filter((overview) => overview.kind === "ready" && !overview.refreshing),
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
        const first = yield* Effect.exit(
          manager.control.run(registry, { session, command: enabled }),
        );
        expect(first._tag).toBe("Failure");
        const retry = yield* Effect.exit(
          manager.control.run(registry, { session, command: enabled }),
        );
        expect(retry._tag).toBe("Success");
        const next = yield* Effect.exit(
          manager.control.run(registry, { session, command: enabled }),
        );
        expect(next._tag).toBe("Success");
        expect(keys).toHaveLength(3);
        expect(keys[0]).toBe(keys[1]);
        expect(keys[2]).not.toBe(keys[1]);
        registry.set(managedRelaySessionAtom, null);
        expect(registry.get(defaultPageAtom(manager))).toEqual({ kind: "signed-out" });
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
        const seen: Array<SharedContextPageView> = [];
        const unmount = registry.subscribe(defaultPageAtom(manager), (view) => seen.push(view), {
          immediate: true,
        });
        yield* Effect.addFinalizer(() => Effect.sync(unmount));
        yield* requested(1);
        manager.recordsPage(registry, session, oldCursor);
        yield* requested(2);
        manager.recordsPage(registry, session, null, MEMORY_KINDS);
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
          defaultPageAtom(manager),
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

        manager.recordsPage(registry, session, null, MEMORY_KINDS);
        yield* requested(2);
        const busy = registry.get(defaultPageAtom(manager));
        expect(
          busy.kind === "ready"
            ? [busy.kind, busy.refreshing, busy.recordKinds, shownIds(busy)]
            : [busy.kind],
        ).toEqual(["ready", true, SharedRecordKind.literals, ["loaded"]]);

        manager.recordsPage(registry, session, null, REVIEW_KINDS);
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
          Effect.exit(
            manager.query.run(registry, {
              session,
              query: { _tag: "record", recordId: openedRecord },
            }),
          );
        const pairs: Array<readonly [number, number]> = [];
        const unmount = registry.subscribe(
          defaultPageAtom(manager),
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
        const result = yield* Effect.exit(
          manager.control.run(registry, { session, command: acceptReview("review-a") }),
        );
        expect(result._tag === "Success" ? result.value.outcome : null).toEqual(
          acceptedReview.outcome,
        );
        yield* openRecordAfterEarlierQueries();
        // Parallel reload: both overview and records start without waiting on overview; 0 import-grants.
        expect(queries.slice(mounted).toSorted()).toEqual(["overview", "record", "records"]);
        overviewHeld.resolve();
        const refreshed = yield* settledView(registry, manager);
        expect([refreshed.data.overview.reviewItems, shownIds(refreshed)]).toEqual([
          1,
          ["review-b"],
        ]);

        overview = "fail";
        const failedAt = queries.length;
        yield* Effect.exit(
          manager.control.run(registry, { session, command: acceptReview("review-b") }),
        );
        const failed = yield* failedRefresh(registry, manager);
        yield* openRecordAfterEarlierQueries();
        expect(queries.slice(failedAt).toSorted()).toEqual(["overview", "record", "records"]);
        expect([failed.refreshError, failed.data.overview.reviewItems, shownIds(failed)]).toEqual([
          unreachable.message,
          1,
          ["review-b"],
        ]);

        overview = "answer";
        const retriedAt = queries.length;
        manager.recordsPage(registry, session, null, REVIEW_KINDS);
        const busy = registry.get(defaultPageAtom(manager));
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
        expect(queries.slice(retriedAt).toSorted()).toEqual(["overview", "records"]);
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
        const unmount = registry.mount(defaultPageAtom(manager));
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
            suppressions: { kind: "loaded" },
          },
          false,
          null,
        ]);

        const answer = Promise.withResolvers<AccountQueryResult>();
        records = Effect.promise(() => answer.promise);
        manager.refresh(registry);
        expect(registry.get(defaultPageAtom(manager))).toMatchObject({
          kind: "ready",
          refreshing: true,
          lists: { records: { kind: "loading" } },
        });
        answer.resolve(correctionsResult("loaded"));
        yield* settledView(registry, manager);

        records = Effect.fail(unreachable);
        manager.recordsPage(registry, session, null, MEMORY_KINDS);
        const kept = yield* failedRefresh(registry, manager);
        expect([
          kept.refreshError,
          kept.recordKinds,
          kept.data.records.map((record) => record.recordId),
        ]).toEqual([unreachable.message, SharedRecordKind.literals, ["loaded"]]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "[control:sc-perf-mount-queries] mounts with two relay queries (lazy import-grants), sends one query for a records page or an imports page, never polls, and refreshes only overview when a stale-revision control rejects",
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
        const unmount = registry.mount(defaultPageAtom(manager));
        yield* Effect.addFinalizer(() => Effect.sync(unmount));
        const mounted = yield* settledView(registry, manager);
        expect(queries.toSorted()).toEqual(["overview", "records"]);
        expect(DateTime.toEpochMillis(mounted.checkedAt)).toBe(0);

        manager.recordsPage(registry, session, oldCursor);
        const recordsPage = yield* settledView(registry, manager);
        const importsViewAtom = manager.pageAtom({
          records: true,
          imports: true,
          suppressions: false,
        });
        manager.importsPage(registry, session, oldGrantCursor);
        const unmountImports = registry.mount(importsViewAtom);
        yield* Effect.addFinalizer(() => Effect.sync(unmountImports));
        const importsPage = yield* AtomRegistry.toStream(registry, importsViewAtom).pipe(
          Stream.filter(settledPage),
          Stream.runHead,
          Effect.flatMap(Effect.fromOption),
        );
        expect([recordsPage.recordsAfter, importsPage.importsAfter, queries.slice(2)]).toEqual([
          "old-cursor",
          "old-grant-cursor",
          ["records", "import-grants"],
        ]);

        yield* TestClock.adjust("1 hour");
        const result = yield* Effect.exit(
          manager.control.run(registry, { session, command: enabled }),
        );
        expect(result._tag === "Success" ? result.value.outcome : null).toEqual(
          staleRevision.outcome,
        );
        const refreshed = yield* settledView(registry, manager);
        // invalidatedBy(stale-revision) refreshes only overview, keeping warm lists untouched.
        expect(queries.slice(4)).toEqual(["overview"]);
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
          Layer.succeed(Clock.Clock, yield* Clock.Clock),
        );
        const opened: Array<SharedContextPageView> = [];
        const openPage = Effect.gen(function* () {
          const unmount = registry.subscribe(
            defaultPageAtom(manager),
            (view) => opened.push(view),
            { immediate: true },
          );
          yield* Effect.addFinalizer(() => Effect.sync(unmount));
        });
        registry.set(managedRelaySessionAtom, accountSession());
        if (visit === "open page") yield* openPage;
        if (visit === "settings") yield* settledOverview(registry, manager);
        else yield* settledView(registry, manager);
        yield* idle;
        if (thenSettingsReviews !== null) {
          yield* TestClock.adjust("31 seconds");
          reviews = [...thenSettingsReviews];
          yield* settledOverview(registry, manager);
          yield* idle;
        }

        if (visit !== "open page") yield* TestClock.adjust("31 seconds");
        reviews = ["review-a", "review-b"];
        mode = relay;
        if (newSession) registry.set(managedRelaySessionAtom, accountSession());
        const shownFrom = opened.length;
        if (visit === "open page") manager.refresh(registry);
        else yield* openPage;
        const reopened: SharedContextPageView =
          relay === "holds records"
            ? yield* Effect.promise(() => recordsAsked.promise).pipe(
                Effect.andThen(
                  viewWhere(
                    registry,
                    manager,
                    (view): view is ReadyView =>
                      view.kind === "ready" && view.data.overview.revision === 2,
                  ),
                ),
              )
            : yield* viewWhere(
                registry,
                manager,
                (view): view is Extract<SharedContextPageView, { kind: "ready" | "failed" }> =>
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
    "[control:sc-settings-open-overview-only] SCP-PAGE-OPEN-INSTANT a Settings open reads only the overview, and a page open in that visit reads no second overview or eager import-grants",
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
        const closeSettings = registry.mount(manager.accountAtom);
        yield* Effect.addFinalizer(() => Effect.sync(closeSettings));
        yield* settledOverview(registry, manager);
        yield* idle;
        const settingsOpen = [...queries];

        yield* settledView(registry, manager);

        expect({ settingsOpen, pageOpen: queries.slice(settingsOpen.length) }).toEqual({
          settingsOpen: ["overview"],
          pageOpen: ["records"],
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
        const closeSettings = registry.mount(manager.accountAtom);
        yield* Effect.addFinalizer(() => Effect.sync(closeSettings));
        yield* settledOverview(registry, manager);
        const pageWithImports = manager.pageAtom({ records: true, imports: true });
        type ReadyPageView = Extract<SharedContextPageView, { readonly kind: "ready" }>;
        const shown = (view: ReadyPageView) => [
          describeView(view, true).kind,
          { records: view.lists.records, imports: view.lists.imports },
          view.data.overview.reviewItems,
          shownIds(view),
          view.refreshError,
        ];
        const opened: Array<SharedContextPageView> = [];
        const unmount = registry.subscribe(pageWithImports, (view) => opened.push(view), {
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
        const listed = yield* AtomRegistry.toStream(registry, pageWithImports).pipe(
          Stream.filter(
            (view): view is ReadyPageView =>
              view.kind === "ready" && view.lists.records.kind === "loaded",
          ),
          Stream.runHead,
          Effect.flatMap(Effect.fromOption),
        );
        imports.resolve(Effect.fail(unreachable));
        const failed = yield* AtomRegistry.toStream(registry, pageWithImports).pipe(
          Stream.filter(
            (view): view is ReadyPageView =>
              view.kind === "ready" && view.lists.imports.kind === "failed",
          ),
          Stream.runHead,
          Effect.flatMap(Effect.fromOption),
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
        const unmount = registry.mount(defaultPageAtom(manager));
        yield* Effect.addFinalizer(() => Effect.sync(unmount));
        const mounted = yield* settledView(registry, manager);
        const mountQueries = sent.splice(0);

        page = recordsOf([
          contesting("review-a", "memory-x"),
          contesting("review-c", "memory-on-page"),
          contesting("review-e", "memory-x"),
        ]);
        manager.recordsPage(registry, session, null, REVIEW_KINDS);
        const review = yield* settledView(registry, manager);
        const reviewQueries = sent.splice(0);

        page = recordsOf([memoryRecord("memory-y"), contesting("review-f", null)]);
        manager.recordsPage(registry, session, null, MEMORY_KINDS);
        const memories = yield* settledView(registry, manager);

        expect({
          mountQueries: mountQueries.toSorted(),
          reviewQueries,
          memoriesQueries: sent,
          contested: [mounted, review, memories].map(contestedIds),
        }).toEqual({
          mountQueries: ["overview", "record-ids memory-off-page", "records"],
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
              const unmount = registry.mount(defaultPageAtom(manager));
              yield* Effect.addFinalizer(() => Effect.sync(unmount));
              const settled = yield* viewWhere(
                registry,
                manager,
                (view): view is Extract<SharedContextPageView, { kind: "ready" | "failed" }> =>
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
          rows.map(([name, , view]) => [name, ["overview", "record-ids", "records"], view]),
        );
      }),
  );

  it.effect(
    "[control:sco-s1-cache-session] isolates cache, late replies, and busy releases across A -> B -> A and origin switches while keeping same-session token refresh alive",
    () =>
      Effect.gen(function* () {
        const registry = AtomRegistry.make();
        yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));

        const overviewFor = (accountId: string, revision: number) =>
          decodeResult({
            _tag: "overview",
            overview: {
              accountId,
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
              reviewItems: 0,
              usage: { storedBytes: 1, limitBytes: 26_214_400, state: "ok" },
            },
          });

        const deferred = {
          a1Overview: Promise.withResolvers<AccountQueryResult>(),
          a1Records: Promise.withResolvers<AccountQueryResult>(),
          a1Control: Promise.withResolvers<ControlReceipt>(),
          a1OverviewStarted: Promise.withResolvers<void>(),
          a1RecordsStarted: Promise.withResolvers<void>(),
          a1ControlStarted: Promise.withResolvers<void>(),
          a3Overview: Promise.withResolvers<AccountQueryResult>(),
          a3Records: Promise.withResolvers<AccountQueryResult>(),
          a3OverviewStarted: Promise.withResolvers<void>(),
        };

        let aOverviewCalls = 0;
        let aRecordsCalls = 0;
        const relayA = client(
          (input) => {
            const sub = input.userAccessToken;
            const isAccountB = sub === userToken("account-b");
            if (input.query._tag === "overview") {
              if (isAccountB) return Effect.succeed(overviewFor("account-b", 10));
              aOverviewCalls += 1;
              if (aOverviewCalls === 1) {
                deferred.a1OverviewStarted.resolve();
                return Effect.promise(() => deferred.a1Overview.promise);
              }
              if (aOverviewCalls === 2) {
                deferred.a3OverviewStarted.resolve();
                return Effect.promise(() => deferred.a3Overview.promise);
              }
              return Effect.succeed(overviewFor("account-a", 99));
            }
            if (input.query._tag === "records") {
              if (isAccountB) return Effect.succeed(correctionsResult("rec-b"));
              aRecordsCalls += 1;
              if (aRecordsCalls === 1) {
                deferred.a1RecordsStarted.resolve();
                return Effect.promise(() => deferred.a1Records.promise);
              }
              if (aRecordsCalls === 2) {
                return Effect.promise(() => deferred.a3Records.promise);
              }
              return Effect.succeed(correctionsResult("rec-a-fresh"));
            }
            return Effect.succeed(noGrants);
          },
          () => {
            deferred.a1ControlStarted.resolve();
            return Effect.promise(() => deferred.a1Control.promise);
          },
          { relayUrl: "https://relay-a.example.test" },
        );

        const relayB = client(
          (input) =>
            input.query._tag === "overview"
              ? Effect.succeed(overviewFor("account-a", 40))
              : input.query._tag === "records"
                ? Effect.succeed(correctionsResult("rec-origin-b"))
                : Effect.succeed(noGrants),
          () => Effect.succeed(receipt),
          { relayUrl: "https://relay-b.example.test" },
        );

        const activeRelayAtom = Atom.make(relayA).pipe(Atom.keepAlive);
        const testClock = yield* Clock.Clock;
        const runtime = Atom.runtime((get) =>
          Layer.mergeAll(
            Layer.succeed(ManagedRelay.ManagedRelayClient, get(activeRelayAtom)),
            Layer.succeed(
              SecureRandom.SecureRandom,
              SecureRandom.make((size) => new Uint8Array(size)),
            ),
            Layer.succeed(Clock.Clock, testClock),
          ),
        );
        const manager = createSharedContextAccountManager(runtime);
        const pageAtom = manager.pageAtom({ records: true });

        // Session A1 starts overview, records, control, and a busy row lock.
        setManagedRelaySession(registry, {
          accountId: "account-a",
          readClerkToken: async () => userToken("account-a"),
        });
        const sessionA1 = registry.get(managedRelaySessionAtom)!;
        const unmount = registry.mount(pageAtom);
        yield* Effect.addFinalizer(() => Effect.sync(unmount));

        yield* Effect.promise(() => deferred.a1OverviewStarted.promise);
        yield* Effect.promise(() => deferred.a1RecordsStarted.promise);
        const busyTokenA1 = manager.beginBusy(registry, { kind: "row", key: "row-a1" });
        expect(busyTokenA1).not.toBeNull();
        expect(registry.get(manager.busyAtom).inFlight).toEqual({ kind: "row", key: "row-a1" });

        const a1ControlFiber = yield* manager.control
          .run(registry, { session: sessionA1, command: enabled })
          .pipe(Effect.flip, Effect.forkChild);
        yield* Effect.promise(() => deferred.a1ControlStarted.promise);

        // Switch A -> B -> A.
        setManagedRelaySession(registry, {
          accountId: "account-b",
          readClerkToken: async () => userToken("account-b"),
        });
        const pageB = yield* AtomRegistry.toStream(registry, pageAtom).pipe(
          Stream.filter(
            (v): v is Extract<SharedContextPageView, { kind: "ready" }> =>
              v.kind === "ready" && v.lists.records.kind === "loaded",
          ),
          Stream.runHead,
          Effect.flatMap(Effect.fromOption),
        );
        expect(pageB.data.overview.accountId).toBe("account-b");
        expect(pageB.data.records.map((r) => r.recordId)).toEqual(["rec-b"]);
        expect(registry.get(manager.busyAtom)).toEqual(IDLE_BUSY_STATE);

        // Switch B -> A (epoch 3) and hold A3 reads across a same-session token refresh.
        setManagedRelaySession(registry, {
          accountId: "account-a",
          readClerkToken: async () => userToken("account-a"),
        });
        yield* Effect.promise(() => deferred.a3OverviewStarted.promise);
        const busyTokenA3 = manager.beginBusy(registry, { kind: "row", key: "row-a3" });
        const partitionBeforeRefresh = registry.get(manager.accountAtom);
        if (partitionBeforeRefresh.kind === "signed-out") throw new Error("expected signed-in");

        // Same-session token refresh preserves active partition, in-flight reads, and busy lock.
        setManagedRelaySession(registry, {
          accountId: "account-a",
          readClerkToken: async () => userToken("account-a"),
        });
        const partitionAfterRefresh = registry.get(manager.accountAtom);
        if (partitionAfterRefresh.kind === "signed-out") throw new Error("expected signed-in");
        expect(partitionAfterRefresh.partition).toEqual(partitionBeforeRefresh.partition);
        expect(registry.get(manager.busyAtom).inFlight).toEqual({ kind: "row", key: "row-a3" });

        // Resolve A3 first, then release old A1 replies in reverse order (control, list, overview) + old busy release.
        deferred.a3Overview.resolve(overviewFor("account-a", 30));
        deferred.a3Records.resolve(correctionsResult("rec-a3"));
        const pageA3 = yield* AtomRegistry.toStream(registry, pageAtom).pipe(
          Stream.filter(
            (v): v is Extract<SharedContextPageView, { kind: "ready" }> =>
              v.kind === "ready" &&
              v.data.overview.revision === 30 &&
              v.lists.records.kind === "loaded",
          ),
          Stream.runHead,
          Effect.flatMap(Effect.fromOption),
        );
        expect(pageA3.data.records.map((r) => r.recordId)).toEqual(["rec-a3"]);
        expect(pageA3.partition.sessionEpoch).toBeGreaterThan(pageB.partition.sessionEpoch);

        deferred.a1Control.resolve(receipt);
        deferred.a1Records.resolve(correctionsResult("rec-a1-late"));
        deferred.a1Overview.resolve(overviewFor("account-a", 1));
        manager.endBusy(registry, busyTokenA1);

        const a1ControlError = yield* Fiber.join(a1ControlFiber);
        expect(a1ControlError).toMatchObject({
          _tag: "SharedContextSessionError",
          reason: "session-changed",
        });

        const stillA3 = registry.get(pageAtom);
        if (stillA3.kind !== "ready") throw new Error("expected ready A3");
        expect(stillA3.data.overview.revision).toBe(30);
        expect(stillA3.data.records.map((r) => r.recordId)).toEqual(["rec-a3"]);
        // Old A1 busy release could NOT unlock A3's busy lock.
        expect(registry.get(manager.busyAtom).inFlight).toEqual({ kind: "row", key: "row-a3" });
        manager.endBusy(registry, busyTokenA3);
        expect(registry.get(manager.busyAtom)).toEqual(IDLE_BUSY_STATE);

        // Origin change switches to a fresh partition on relayB and ignores old origin data.
        registry.set(activeRelayAtom, relayB);
        const pageOriginB = yield* AtomRegistry.toStream(registry, pageAtom).pipe(
          Stream.filter(
            (v): v is Extract<SharedContextPageView, { kind: "ready" }> =>
              v.kind === "ready" &&
              v.partition.relayOrigin === "https://relay-b.example.test" &&
              v.lists.records.kind === "loaded",
          ),
          Stream.runHead,
          Effect.flatMap(Effect.fromOption),
        );
        expect(pageOriginB.partition.sessionEpoch).toBeGreaterThan(pageA3.partition.sessionEpoch);
        expect(pageOriginB.data.overview.revision).toBe(40);
        expect(pageOriginB.data.records.map((r) => r.recordId)).toEqual(["rec-origin-b"]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "[control:sco-s1-replay-refresh] replayed receipt invalidates all 4 families, fences pre-replay late reads, fetches zero unmounted lists, and enforces 20-key LRU eviction",
    () =>
      Effect.gen(function* () {
        const registry = AtomRegistry.make();
        yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));

        let generation = 1;
        const sent: Array<string> = [];
        let holdNextRecords = false;
        const preReplayRecords = Promise.withResolvers<AccountQueryResult>();
        const preReplayStarted = Promise.withResolvers<void>();
        let controlCalls = 0;

        const capableOverview = (rev: number) =>
          decodeResult({
            _tag: "overview",
            overview: {
              accountId: "account-a",
              revision: rev,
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
              capabilities: { summary: true, suppressionPages: true },
            },
          });

        const relay = client(
          (input) => {
            sent.push(input.query._tag);
            switch (input.query._tag) {
              case "overview":
                return Effect.succeed(capableOverview(generation));
              case "records":
                if (holdNextRecords) {
                  holdNextRecords = false;
                  preReplayStarted.resolve();
                  return Effect.promise(() => preReplayRecords.promise);
                }
                return Effect.succeed(
                  correctionsResult(
                    `gen-${generation}-${input.query.after ?? "first"}-${input.query.kinds.length}`,
                  ),
                );
              case "import-grants":
                return Effect.succeed(
                  decodeResult({
                    _tag: "import-grants",
                    grants: [
                      {
                        importGrantId: `grant-gen-${generation}`,
                        environmentId: "env-a",
                        bindingId: "bind-a",
                        previewId: "prev-a",
                        rootId: "root-a",
                        sharedProjectId: "proj-a",
                        selections: [],
                        generation,
                        state: "authorized",
                        grantedBy: "account-a",
                      },
                    ],
                    next: null,
                  }),
                );
              default:
                return Effect.succeed(notFound);
            }
          },
          () => {
            controlCalls += 1;
            if (controlCalls === 1) {
              generation = 2;
              return Effect.fail(unreachable);
            }
            return Effect.succeed(replayedReceipt);
          },
          {
            querySuppressions: () => {
              sent.push("suppressions");
              return Effect.succeed(
                decodeSuppressionsResult({
                  _tag: "suppressions",
                  suppressions: [
                    decodeSuppression({
                      suppressionId: `sup-gen-${generation}`,
                      record: { recordId: "rec-1", revision: 1 },
                      units: [],
                      claimFingerprint: "a".repeat(64),
                      state: "active",
                      changedAt: generation,
                    }),
                  ],
                  next: null,
                }),
              );
            },
          },
        );

        const manager = accountManager(relay, Layer.succeed(Clock.Clock, yield* Clock.Clock));
        const session = accountSession();
        registry.set(managedRelaySessionAtom, session);

        // Prime records (2 filters), imports, and suppressions.
        const allMounted = manager.pageAtom({
          records: true,
          imports: true,
          suppressions: true,
        });
        const stopAll = registry.mount(allMounted);
        const initial = yield* AtomRegistry.toStream(registry, allMounted).pipe(
          Stream.filter(
            (v): v is Extract<SharedContextPageView, { kind: "ready" }> =>
              v.kind === "ready" &&
              v.lists.records.kind === "loaded" &&
              v.lists.imports.kind === "loaded" &&
              v.lists.suppressions.kind === "loaded",
          ),
          Stream.runHead,
          Effect.flatMap(Effect.fromOption),
        );
        expect(initial.data.records.map((r) => r.recordId)).toEqual(["gen-1-first-7"]);
        expect(initial.data.importGrants.map((g) => g.importGrantId)).toEqual(["grant-gen-1"]);
        expect(initial.suppressions.map((s) => s.suppressionId)).toEqual(["sup-gen-1"]);

        // Prime second records filter (memories), then switch back to all.
        manager.recordsPage(registry, session, null, MEMORY_KINDS);
        yield* AtomRegistry.toStream(registry, allMounted).pipe(
          Stream.filter(
            (v): v is Extract<SharedContextPageView, { kind: "ready" }> =>
              v.kind === "ready" && v.recordKinds.length === MEMORY_KINDS.length && !v.refreshing,
          ),
          Stream.runHead,
        );
        manager.recordsPage(registry, session, null, SharedRecordKind.literals);
        // Switching back to cached fresh `all` filter hits cache with 0 queries!
        const beforeHit = sent.length;
        yield* AtomRegistry.toStream(registry, allMounted).pipe(
          Stream.filter(
            (v): v is Extract<SharedContextPageView, { kind: "ready" }> =>
              v.kind === "ready" &&
              v.recordKinds.length === SharedRecordKind.literals.length &&
              !v.refreshing,
          ),
          Stream.runHead,
        );
        expect(sent.slice(beforeHit)).toEqual([]);

        // Unmount imports & suppressions, keeping ONLY records mounted.
        stopAll();
        const recordsOnly = manager.pageAtom({
          records: true,
          imports: false,
          suppressions: false,
        });
        const stopRecordsOnly = registry.mount(recordsOnly);
        yield* Effect.addFinalizer(() => Effect.sync(stopRecordsOnly));

        // Start a pre-replay records read (page cursor) and hold it across a lost-reply + replayed retry.
        holdNextRecords = true;
        manager.recordsPage(registry, session, oldCursor);
        yield* Effect.promise(() => preReplayStarted.promise);

        sent.length = 0;
        const firstAttempt = yield* Effect.exit(
          manager.control.run(registry, { session, command: enabled }),
        );
        expect(firstAttempt._tag).toBe("Failure");
        const replayAttempt = yield* Effect.exit(
          manager.control.run(registry, { session, command: enabled }),
        );
        expect(replayAttempt._tag).toBe("Success");

        // Post-replay reload lands for mounted overview + records; ZERO requests for unmounted lists!
        const postReplay = yield* AtomRegistry.toStream(registry, recordsOnly).pipe(
          Stream.filter(
            (v): v is Extract<SharedContextPageView, { kind: "ready" }> =>
              v.kind === "ready" &&
              v.data.overview.revision === 2 &&
              !v.refreshing &&
              v.lists.records.kind === "loaded",
          ),
          Stream.runHead,
          Effect.flatMap(Effect.fromOption),
        );
        expect(postReplay.data.records.map((r) => r.recordId)).toEqual(["gen-2-old-cursor-7"]);
        expect(sent.toSorted()).toEqual(["overview", "records"]);

        // Finish pre-replay read LAST: must be rejected and NEVER overwrite post-replay state.
        preReplayRecords.resolve(correctionsResult("stale-pre-replay"));
        yield* Effect.promise(() => preReplayRecords.promise);
        const afterLate = registry.get(recordsOnly);
        if (afterLate.kind !== "ready") throw new Error("expected ready");
        expect(afterLate.data.records.map((r) => r.recordId)).toEqual(["gen-2-old-cursor-7"]);

        // Now switch to the previously primed unmounted memories filter -> MUST fetch post-replay gen-2!
        sent.length = 0;
        manager.recordsPage(registry, session, null, MEMORY_KINDS);
        const postMemories = yield* AtomRegistry.toStream(registry, recordsOnly).pipe(
          Stream.filter(
            (v): v is Extract<SharedContextPageView, { kind: "ready" }> =>
              v.kind === "ready" &&
              v.recordKinds.length === MEMORY_KINDS.length &&
              !v.refreshing &&
              v.lists.records.kind === "loaded",
          ),
          Stream.runHead,
          Effect.flatMap(Effect.fromOption),
        );
        expect(postMemories.data.records.map((r) => r.recordId)).toEqual(["gen-2-first-2"]);
        expect(sent).toEqual(["records"]);

        // Now mount imports and suppressions -> MUST fetch fresh gen-2 post-replay values!
        sent.length = 0;
        const stopRemount = registry.mount(allMounted);
        yield* Effect.addFinalizer(() => Effect.sync(stopRemount));
        const postAll = yield* AtomRegistry.toStream(registry, allMounted).pipe(
          Stream.filter(
            (v): v is Extract<SharedContextPageView, { kind: "ready" }> =>
              v.kind === "ready" &&
              !v.refreshing &&
              v.data.importGrants[0]?.importGrantId === "grant-gen-2" &&
              v.suppressions[0]?.suppressionId === "sup-gen-2",
          ),
          Stream.runHead,
          Effect.flatMap(Effect.fromOption),
        );
        expect(postAll.data.importGrants.map((g) => g.importGrantId)).toEqual(["grant-gen-2"]);
        expect(postAll.suppressions.map((s) => s.suppressionId)).toEqual(["sup-gen-2"]);
        expect(sent.toSorted()).toEqual(["import-grants", "suppressions"]);

        // Verify 20-key LRU eviction: load 22 distinct records pages, confirm oldest unmounted key evicted.
        sent.length = 0;
        for (let i = 1; i <= 22; i += 1) {
          const cursor = decodeRecordId(`lru-${i}`);
          manager.recordsPage(registry, session, cursor, SharedRecordKind.literals);
          yield* AtomRegistry.toStream(registry, recordsOnly).pipe(
            Stream.filter(
              (v): v is Extract<SharedContextPageView, { kind: "ready" }> =>
                v.kind === "ready" && v.recordsAfter === cursor && !v.refreshing,
            ),
            Stream.runHead,
          );
        }
        // Returning to a recent key (lru-10) hits cache with 0 queries; oldest evicted key (lru-1) refetches.
        sent.length = 0;
        const recentCursor = decodeRecordId("lru-10");
        manager.recordsPage(registry, session, recentCursor, SharedRecordKind.literals);
        yield* AtomRegistry.toStream(registry, recordsOnly).pipe(
          Stream.filter(
            (v): v is Extract<SharedContextPageView, { kind: "ready" }> =>
              v.kind === "ready" && v.recordsAfter === recentCursor && !v.refreshing,
          ),
          Stream.runHead,
        );
        expect(sent).toEqual([]);

        const evictedCursor = decodeRecordId("lru-1");
        manager.recordsPage(registry, session, evictedCursor, SharedRecordKind.literals);
        yield* AtomRegistry.toStream(registry, recordsOnly).pipe(
          Stream.filter(
            (v): v is Extract<SharedContextPageView, { kind: "ready" }> =>
              v.kind === "ready" && v.recordsAfter === evictedCursor && !v.refreshing,
          ),
          Stream.runHead,
        );
        expect(sent).toEqual(["records"]);

        // Real lost-reply deletion replay returns the stored deletion-accepted receipt and must invalidate imports too.
        let deletionCalls = 0;
        let grantsRevoked = false;
        const storedDeletionReceipt = decodeReceipt({
          actor: "account-a",
          accountRevision: 9,
          outcome: {
            _tag: "deletion-accepted",
            deletionId: "del-real-replay",
            state: "active-store-removed",
          },
        });
        const delRegistry = AtomRegistry.make();
        yield* Effect.addFinalizer(() => Effect.sync(() => delRegistry.dispose()));
        const delManager = accountManager(
          client(
            (input) => {
              if (input.query._tag === "overview") return Effect.succeed(overviewResult);
              if (input.query._tag === "import-grants") {
                return Effect.succeed(
                  decodeResult({
                    _tag: "import-grants",
                    grants: grantsRevoked
                      ? []
                      : [
                          {
                            importGrantId: "grant-live",
                            environmentId: "env-a",
                            bindingId: "bind-a",
                            previewId: "preview-a",
                            rootId: "root-a",
                            sharedProjectId: "project-a",
                            selections: [],
                            generation: 1,
                            state: "uploaded",
                            grantedBy: "account-a",
                          },
                        ],
                    next: null,
                  }),
                );
              }
              return Effect.succeed(correctionsResult("rec-a"));
            },
            () => {
              deletionCalls += 1;
              grantsRevoked = true;
              if (deletionCalls === 1) return Effect.fail(unreachable);
              return Effect.succeed(storedDeletionReceipt);
            },
          ),
        );
        const delSession = accountSession();
        delRegistry.set(managedRelaySessionAtom, delSession);
        const delPage = delManager.pageAtom({ records: false, imports: true });
        const stopDel = delRegistry.mount(delPage);
        yield* Effect.addFinalizer(() => Effect.sync(stopDel));
        const beforeDel = yield* AtomRegistry.toStream(delRegistry, delPage).pipe(
          Stream.filter(
            (v): v is Extract<SharedContextPageView, { kind: "ready" }> =>
              v.kind === "ready" && v.lists.imports.kind === "loaded",
          ),
          Stream.runHead,
          Effect.flatMap(Effect.fromOption),
        );
        expect(beforeDel.data.importGrants.map((g) => g.importGrantId)).toEqual(["grant-live"]);
        const deleteCommand = decodeCommand({
          _tag: "delete-scope",
          scope: { _tag: "account-archive" },
          previewDigest: "a".repeat(64),
        });
        const delFirstAttempt = yield* Effect.exit(
          delManager.control.run(delRegistry, { session: delSession, command: deleteCommand }),
        );
        expect(delFirstAttempt._tag).toBe("Failure");
        const delReplayAttempt = yield* delManager.control.run(delRegistry, {
          session: delSession,
          command: deleteCommand,
        });
        expect(delReplayAttempt.outcome._tag).toBe("deletion-accepted");
        const afterDel = yield* AtomRegistry.toStream(delRegistry, delPage).pipe(
          Stream.filter(
            (v): v is Extract<SharedContextPageView, { kind: "ready" }> =>
              v.kind === "ready" &&
              !v.refreshing &&
              v.lists.imports.kind === "loaded" &&
              v.data.importGrants.length === 0,
          ),
          Stream.runHead,
          Effect.flatMap(Effect.fromOption),
        );
        expect(afterDel.data.importGrants).toEqual([]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "[control:sco-s1-check-scope] stores checks keyed by bindingStamp across navigation, rejects stale bindings and out-of-order checks, and honors SCP-CHECK-WINS clock skew",
    () =>
      Effect.gen(function* () {
        const registry = AtomRegistry.make();
        yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));
        const manager = accountManager(
          client((input) =>
            input.query._tag === "overview"
              ? Effect.succeed(overviewResult)
              : Effect.succeed(correctionsResult("rec-a")),
          ),
          Layer.succeed(Clock.Clock, yield* Clock.Clock),
        );
        const session = accountSession();
        registry.set(managedRelaySessionAtom, session);
        const pageAtom = manager.pageAtom({ records: true });
        const unmount = registry.mount(pageAtom);
        yield* AtomRegistry.toStream(registry, pageAtom).pipe(
          Stream.filter((v) => v.kind === "ready" && !v.refreshing),
          Stream.runHead,
        );
        const account = registry.get(manager.accountAtom);
        if (account.kind !== "ready") throw new Error("expected ready");

        const envA = EnvironmentId.make("env-a");
        const statusOk = decodeStatus({
          projectId: ProjectId.make("proj-a"),
          localProjects: [],
          distillOffers: [],
          availability: {
            kind: "active",
            accountId: "account-a",
            mode: "current",
            lastSyncedRevision: 1,
          },
          link: { kind: "unlinked" },
          uploads: { pending: 0, rejected: 0, held: [] },
        });
        const keyBinding1: CheckKey = {
          kind: "environment",
          environmentId: envA,
          bindingStamp: "binding-1",
        };
        const keyBinding2: CheckKey = {
          kind: "environment",
          environmentId: envA,
          bindingStamp: "binding-2",
        };

        // Record valid check for binding-2 at 10:28.
        expect(
          manager.recordCheck(registry, {
            partition: account.partition,
            key: keyBinding2,
            activeBindingStamp: "binding-2",
            readAt: DateTime.makeUnsafe("2026-11-14T10:28:00.000Z"),
            outcome: { kind: "ok", status: statusOk },
          }),
        ).toBe(true);

        // Late check from old binding-1 at a newer timestamp is rejected against active binding-2.
        expect(
          manager.recordCheck(registry, {
            partition: account.partition,
            key: keyBinding1,
            activeBindingStamp: "binding-2",
            readAt: DateTime.makeUnsafe("2026-11-14T10:45:00.000Z"),
            outcome: { kind: "failed", message: "stale binding" },
          }),
        ).toBe(false);

        // Out-of-order older (10:27) and equal-time (10:28) checks for binding-2 are rejected.
        expect(
          manager.recordCheck(registry, {
            partition: account.partition,
            key: keyBinding2,
            activeBindingStamp: "binding-2",
            readAt: DateTime.makeUnsafe("2026-11-14T10:27:00.000Z"),
            outcome: { kind: "failed", message: "older check" },
          }),
        ).toBe(false);
        expect(
          manager.recordCheck(registry, {
            partition: account.partition,
            key: keyBinding2,
            activeBindingStamp: "binding-2",
            readAt: DateTime.makeUnsafe("2026-11-14T10:28:00.000Z"),
            outcome: { kind: "failed", message: "equal check" },
          }),
        ).toBe(false);

        // Missing-time check is rejected.
        expect(
          manager.recordCheck(registry, {
            partition: account.partition,
            key: keyBinding2,
            activeBindingStamp: "binding-2",
            readAt: null,
            outcome: { kind: "failed", message: "missing time" },
          }),
        ).toBe(false);

        // SCP-CHECK-WINS clock skew: client clock 10 minutes ahead of relay -> receivedAtOnClient = 10:36:00.
        const aheadClock: StoredSyncTime = {
          receivedAt: DateTime.makeUnsafe("2026-11-14T10:26:00.000Z"),
          asOf: DateTime.makeUnsafe("2026-11-14T10:30:00.000Z"),
          overviewLoadedAt: DateTime.makeUnsafe("2026-11-14T10:40:00.000Z"),
        };
        expect(
          manager.recordCheck(registry, {
            partition: account.partition,
            key: keyBinding2,
            activeBindingStamp: "binding-2",
            readAt: DateTime.makeUnsafe("2026-11-14T10:36:00.000Z"),
            stored: aheadClock,
            outcome: { kind: "failed", message: "equal skewed" },
          }),
        ).toBe(false);
        expect(
          manager.recordCheck(registry, {
            partition: account.partition,
            key: keyBinding2,
            activeBindingStamp: "binding-2",
            readAt: DateTime.makeUnsafe("2026-11-14T10:36:00.001Z"),
            stored: aheadClock,
            outcome: { kind: "ok", status: statusOk },
          }),
        ).toBe(true);

        // Survives navigation (unmount and remount within 10-minute idle TTL).
        unmount();
        const remount = registry.mount(pageAtom);
        yield* Effect.addFinalizer(() => Effect.sync(remount));
        const storedAfterNav = registry.get(manager.checksAtom).get(checkKey(keyBinding2));
        expect(storedAfterNav?.outcome).toEqual({ kind: "ok", status: statusOk });
        expect(DateTime.formatIso(storedAfterNav!.readAt)).toBe("2026-11-14T10:36:00.001Z");

        // Explicit refresh clears stored checks.
        manager.refresh(registry);
        expect(registry.get(manager.checksAtom).size).toBe(0);

        // Re-record and verify session change isolates checks and rejects late check from old partition.
        expect(
          manager.recordCheck(registry, {
            partition: account.partition,
            key: keyBinding2,
            readAt: DateTime.makeUnsafe("2026-11-14T10:40:00.000Z"),
            outcome: { kind: "ok", status: statusOk },
          }),
        ).toBe(true);
        registry.set(managedRelaySessionAtom, accountSession());
        expect(registry.get(manager.checksAtom).size).toBe(0);
        expect(
          manager.recordCheck(registry, {
            partition: account.partition,
            key: keyBinding2,
            readAt: DateTime.makeUnsafe("2026-11-14T10:50:00.000Z"),
            outcome: { kind: "ok", status: statusOk },
          }),
        ).toBe(false);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "[control:sco-s1-parallel-lists] starts overview and records in parallel with lazy imports, reuses warm cache, stays coherent across unchanged-count review changes, and releases row lock on failed reload",
    () =>
      Effect.gen(function* () {
        const registry = AtomRegistry.make();
        yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));

        const queries: Array<AccountQuery["_tag"]> = [];
        let overviewGate = Promise.withResolvers<AccountQueryResult>();
        let recordsGate = Promise.withResolvers<AccountQueryResult>();
        const overviewRequested = Promise.withResolvers<void>();
        const recordsRequested = Promise.withResolvers<void>();
        let gatedRecordsStarted: PromiseWithResolvers<void> | null = null;
        let mode: "cold" | "gated" | "answer" | "fail-records" = "cold";
        let currentReviews = ["review-a", "review-b"];
        let currentRevision = 1;

        const relay = client(
          (input) => {
            queries.push(input.query._tag);
            if (input.query._tag === "overview") {
              if (mode === "cold") {
                overviewRequested.resolve();
                return Effect.promise(() => overviewGate.promise);
              }
              if (mode === "gated") return Effect.promise(() => overviewGate.promise);
              return Effect.succeed(overviewWith(currentReviews.length, currentRevision));
            }
            if (input.query._tag === "records") {
              if (mode === "cold") {
                recordsRequested.resolve();
                return Effect.promise(() => recordsGate.promise);
              }
              if (mode === "gated") {
                gatedRecordsStarted?.resolve();
                return Effect.promise(() => recordsGate.promise);
              }
              if (mode === "fail-records") return Effect.fail(unreachable);
              return Effect.succeed(reviewResult(currentReviews));
            }
            return Effect.succeed(noGrants);
          },
          () => Effect.succeed(acceptedReview),
        );

        const manager = accountManager(relay, Layer.succeed(Clock.Clock, yield* Clock.Clock));
        const session = accountSession();
        registry.set(managedRelaySessionAtom, session);
        const pageAtom = manager.pageAtom({ records: true });

        // Cold mount: overview AND records start in parallel before overview resolves, 0 import-grants!
        const unmount1 = registry.mount(pageAtom);
        yield* Effect.promise(() => overviewRequested.promise);
        yield* Effect.promise(() => recordsRequested.promise);
        expect(queries.toSorted()).toEqual(["overview", "records"]);

        overviewGate.resolve(overviewWith(2, 1));
        recordsGate.resolve(reviewResult(["review-a", "review-b"]));
        const coldSettled = yield* AtomRegistry.toStream(registry, pageAtom).pipe(
          Stream.filter(
            (v): v is Extract<SharedContextPageView, { kind: "ready" }> =>
              v.kind === "ready" && !v.refreshing && v.lists.records.kind === "loaded",
          ),
          Stream.runHead,
          Effect.flatMap(Effect.fromOption),
        );
        expect(coldSettled.data.records.map((r) => r.recordId)).toEqual(["review-a", "review-b"]);

        // Warm remount within 30s reuses cache with 0 IdleTTL(0) drops and 0 relay queries.
        unmount1();
        queries.length = 0;
        const unmount2 = registry.mount(pageAtom);
        yield* Effect.addFinalizer(() => Effect.sync(unmount2));
        const warm = registry.get(pageAtom);
        expect(warm.kind).toBe("ready");
        if (warm.kind !== "ready") throw new Error("expected warm ready");
        expect([warm.refreshing, warm.data.records.map((r) => r.recordId)]).toEqual([
          false,
          ["review-a", "review-b"],
        ]);
        expect(queries).toEqual([]);

        // Delay opposite halves across a review change WITH UNCHANGED COUNTS (2 -> 2: review-a,review-b -> review-b,review-c).
        mode = "gated";
        overviewGate = Promise.withResolvers<AccountQueryResult>();
        recordsGate = Promise.withResolvers<AccountQueryResult>();
        yield* manager.control.run(registry, { session, command: acceptReview("review-a") });

        // Half A: overview lands first (rev 2, count 2) while records (wave 1) is still held -> MUST NOT show stale review-a!
        overviewGate.resolve(overviewWith(2, 2));
        const halfA = yield* AtomRegistry.toStream(registry, pageAtom).pipe(
          Stream.filter(
            (v): v is Extract<SharedContextPageView, { kind: "ready" }> =>
              v.kind === "ready" && v.data.overview.revision === 2,
          ),
          Stream.runHead,
          Effect.flatMap(Effect.fromOption),
        );
        expect(halfA.lists.records.kind).toBe("loading");
        expect(halfA.data.records).toEqual([]);
        recordsGate.resolve(reviewResult(["review-b", "review-c"]));
        const afterHalfA = yield* AtomRegistry.toStream(registry, pageAtom).pipe(
          Stream.filter(
            (v): v is Extract<SharedContextPageView, { kind: "ready" }> =>
              v.kind === "ready" && !v.refreshing && v.lists.records.kind === "loaded",
          ),
          Stream.runHead,
          Effect.flatMap(Effect.fromOption),
        );
        expect(afterHalfA.data.records.map((r) => r.recordId)).toEqual(["review-b", "review-c"]);

        // Half B: records lands first (["review-c"]) while overview (rev 3, count 1) is still held -> MUST NOT show 1 item under count 2!
        overviewGate = Promise.withResolvers<AccountQueryResult>();
        recordsGate = Promise.withResolvers<AccountQueryResult>();
        gatedRecordsStarted = Promise.withResolvers<void>();
        yield* manager.control.run(registry, { session, command: acceptReview("review-b") });
        yield* Effect.promise(() => gatedRecordsStarted.promise);
        recordsGate.resolve(reviewResult(["review-c"]));
        // Wait for records fetch to settle while overview is still held.
        yield* Effect.callback<void>((resume) => {
          registry.schedulerAsync.makeDispatcher().scheduleTask(() => resume(Effect.void), 0);
        });
        const duringHalfB = registry.get(pageAtom);
        if (duringHalfB.kind !== "ready") throw new Error("expected ready");
        expect(duringHalfB.data.overview.reviewItems).toBe(2);
        expect(duringHalfB.data.records.map((r) => r.recordId)).toEqual(["review-b", "review-c"]);
        overviewGate.resolve(overviewWith(1, 3));
        const afterHalfB = yield* AtomRegistry.toStream(registry, pageAtom).pipe(
          Stream.filter(
            (v): v is Extract<SharedContextPageView, { kind: "ready" }> =>
              v.kind === "ready" &&
              !v.refreshing &&
              v.data.overview.revision === 3 &&
              v.lists.records.kind === "loaded",
          ),
          Stream.runHead,
          Effect.flatMap(Effect.fromOption),
        );
        expect([
          afterHalfB.data.overview.reviewItems,
          afterHalfB.data.records.map((r) => r.recordId),
        ]).toEqual([1, ["review-c"]]);

        // Inject a records reload failure after an applied receipt with a row busy lock.
        mode = "fail-records";
        currentReviews = [];
        currentRevision = 4;
        const rowKey = "records:review-c";
        const token = manager.beginBusy(registry, { kind: "row", key: rowKey });
        yield* manager.control.run(registry, {
          session,
          command: acceptReview("review-c"),
          busyScope: { kind: "row", key: rowKey },
        });
        manager.endBusy(registry, token, { keepReloading: true });
        const failedReload = yield* AtomRegistry.toStream(registry, pageAtom).pipe(
          Stream.filter(
            (v): v is Extract<SharedContextPageView, { kind: "ready" }> =>
              v.kind === "ready" &&
              v.data.overview.revision === 4 &&
              v.lists.records.kind === "failed",
          ),
          Stream.runHead,
          Effect.flatMap(Effect.fromOption),
        );
        // Overview stays usable, records shows error row, and row busy lock is released!
        expect(failedReload.data.overview.reviewItems).toBe(0);
        expect(failedReload.lists.records).toEqual({
          kind: "failed",
          message: unreachable.message,
        });
        expect(flowControlLocked("initiating-row", registry.get(manager.busyAtom), rowKey)).toBe(
          false,
        );
        expect(flowControlLocked("every-flow-row", registry.get(manager.busyAtom), rowKey)).toBe(
          false,
        );

        // Retry path succeeds cleanly.
        mode = "answer";
        manager.recordsPage(registry, session, null);
        const recovered = yield* AtomRegistry.toStream(registry, pageAtom).pipe(
          Stream.filter(
            (v): v is Extract<SharedContextPageView, { kind: "ready" }> =>
              v.kind === "ready" && !v.refreshing && v.lists.records.kind === "loaded",
          ),
          Stream.runHead,
          Effect.flatMap(Effect.fromOption),
        );
        expect(recovered.data.records).toEqual([]);

        // External same-count review replacement on parallel cold reads (no local mutation advancing wave):
        // records at accountRevision 1 (["review-a"]) + overview at revision 2 (reviewItems: 1) MUST NOT pair.
        {
          const extRegistry = AtomRegistry.make();
          yield* Effect.addFinalizer(() => Effect.sync(() => extRegistry.dispose()));
          let extOverviewCalls = 0;
          let extRecordsCalls = 0;
          const extOverviewGate = Promise.withResolvers<AccountQueryResult>();
          const extRecordsGate = Promise.withResolvers<AccountQueryResult>();
          const extManager = accountManager(
            client((input) => {
              if (input.query._tag === "overview") {
                extOverviewCalls += 1;
                return extOverviewCalls === 1
                  ? Effect.promise(() => extOverviewGate.promise)
                  : Effect.succeed(overviewWith(1, 2));
              }
              if (input.query._tag === "records") {
                extRecordsCalls += 1;
                return extRecordsCalls === 1
                  ? Effect.promise(() => extRecordsGate.promise)
                  : Effect.succeed({
                      ...(reviewResult(["review-b"]) as Extract<
                        AccountQueryResult,
                        { readonly _tag: "records" }
                      >),
                      accountRevision: AccountRevision.make(2),
                    });
              }
              return Effect.succeed(notFound);
            }),
          );
          extRegistry.set(managedRelaySessionAtom, accountSession());
          const extPage = extManager.pageAtom({ records: true });
          const stopExt = extRegistry.mount(extPage);
          yield* Effect.addFinalizer(() => Effect.sync(stopExt));
          // Old records (rev 1, review-a) and new overview (rev 2, reviewItems: 1) land in the same cold wave.
          extRecordsGate.resolve({
            ...(reviewResult(["review-a"]) as Extract<
              AccountQueryResult,
              { readonly _tag: "records" }
            >),
            accountRevision: AccountRevision.make(1),
          });
          extOverviewGate.resolve(overviewWith(1, 2));
          const settled = yield* AtomRegistry.toStream(extRegistry, extPage).pipe(
            Stream.filter((v): v is Extract<SharedContextPageView, { kind: "ready" }> => {
              if (v.kind === "ready" && v.data.overview.revision === 2) {
                // Must NEVER present rev-1 review-a alongside rev-2 overview!
                expect(v.data.records.map((r) => r.recordId)).not.toContain("review-a");
              }
              return (
                v.kind === "ready" &&
                !v.refreshing &&
                v.lists.records.kind === "loaded" &&
                v.data.records.some((r) => r.recordId === "review-b")
              );
            }),
            Stream.runHead,
            Effect.flatMap(Effect.fromOption),
          );
          expect(settled.data.records.map((r) => r.recordId)).toEqual(["review-b"]);
          expect(extRecordsCalls).toBe(2);
        }
      }).pipe(Effect.scoped),
  );

  it.effect(
    "[control:sco-s1-summary-detail-state] sends summary: true, sends zero suppressions queries to old relays, and pages suppressions when supported",
    () =>
      Effect.gen(function* () {
        const suppression = (id: string, changedAt = 1) =>
          decodeSuppression({
            suppressionId: id,
            record: { recordId: `rec-${id}`, revision: 1 },
            units: [],
            claimFingerprint: "a".repeat(64),
            state: "active",
            changedAt,
          });

        // 1. Old relay (no capabilities): receives summary: true on overview and ZERO suppressions queries.
        {
          const registry = AtomRegistry.make();
          yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));
          const overviewQueries: Array<AccountQuery> = [];
          let suppressionCalls = 0;
          const legacyOverview = decodeResult({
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
              suppressions: [suppression("legacy-1"), suppression("legacy-2")],
              pendingRequests: [],
              reviewItems: 0,
              usage: { storedBytes: 1, limitBytes: 26_214_400, state: "ok" },
            },
          });
          const manager = accountManager(
            client(
              (input) => {
                if (input.query._tag === "overview") {
                  overviewQueries.push(input.query);
                  return Effect.succeed(legacyOverview);
                }
                return Effect.succeed(correctionsResult("rec-a"));
              },
              undefined,
              {
                querySuppressions: () => {
                  suppressionCalls += 1;
                  return Effect.die("old relay must never receive suppressions query");
                },
              },
            ),
          );
          const session = accountSession();
          registry.set(managedRelaySessionAtom, session);
          const withSuppressions = manager.pageAtom({ records: false, suppressions: true });
          const unmount = registry.mount(withSuppressions);
          yield* Effect.addFinalizer(() => Effect.sync(unmount));
          const settled = yield* AtomRegistry.toStream(registry, withSuppressions).pipe(
            Stream.filter(
              (v): v is Extract<SharedContextPageView, { kind: "ready" }> =>
                v.kind === "ready" && !v.refreshing && v.lists.suppressions.kind === "loaded",
            ),
            Stream.runHead,
            Effect.flatMap(Effect.fromOption),
          );
          manager.suppressionsPage(registry, session, SuppressionId.make("legacy-1"));
          expect(overviewQueries).toEqual([{ _tag: "overview", summary: true }]);
          expect(suppressionCalls).toBe(0);
          expect(settled.suppressionPagesSupported).toBe(false);
          expect(settled.suppressions.map((s) => s.suppressionId)).toEqual([
            "legacy-1",
            "legacy-2",
          ]);
          expect(settled.nextSuppressions).toBeNull();
        }

        // 2. Capable relay (capabilities.suppressionPages: true): lazy on default mount, pages when opened.
        {
          const registry = AtomRegistry.make();
          yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));
          const suppressionQueries: Array<SuppressionsQuery> = [];
          const capableOverview = decodeResult({
            _tag: "overview",
            overview: {
              accountId: "account-a",
              revision: 2,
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
              suppressions: [suppression("sup-1", 2)],
              pendingRequests: [],
              reviewItems: 0,
              usage: { storedBytes: 1, limitBytes: 26_214_400, state: "ok" },
              omitted: { deletions: 0, suppressions: 1, runInputs: 2 },
              capabilities: { summary: true, suppressionPages: true },
            },
          });
          const manager = accountManager(
            client(
              (input) =>
                input.query._tag === "overview"
                  ? Effect.succeed(capableOverview)
                  : Effect.succeed(correctionsResult("rec-a")),
              undefined,
              {
                querySuppressions: ({ query }) => {
                  suppressionQueries.push(query);
                  return Effect.succeed(
                    decodeSuppressionsResult(
                      query.after === null
                        ? {
                            _tag: "suppressions",
                            suppressions: [suppression("sup-1", 2)],
                            next: "sup-1",
                          }
                        : {
                            _tag: "suppressions",
                            suppressions: [suppression("sup-2", 1)],
                            next: null,
                          },
                    ),
                  );
                },
              },
            ),
          );
          const session = accountSession();
          registry.set(managedRelaySessionAtom, session);

          // Default pageAtom does NOT fetch suppressions.
          const defaultPage = manager.pageAtom({ records: true });
          const unmountDefault = registry.mount(defaultPage);
          yield* AtomRegistry.toStream(registry, defaultPage).pipe(
            Stream.filter(
              (v): v is Extract<SharedContextPageView, { kind: "ready" }> =>
                v.kind === "ready" && !v.refreshing && v.lists.records.kind === "loaded",
            ),
            Stream.runHead,
          );
          expect(suppressionQueries).toEqual([]);
          unmountDefault();

          // Opening suppressions view fetches page 1 and supports paging to page 2.
          const supPage = manager.pageAtom({ records: false, suppressions: true });
          const unmountSup = registry.mount(supPage);
          yield* Effect.addFinalizer(() => Effect.sync(unmountSup));
          const page1 = yield* AtomRegistry.toStream(registry, supPage).pipe(
            Stream.filter(
              (v): v is Extract<SharedContextPageView, { kind: "ready" }> =>
                v.kind === "ready" &&
                !v.refreshing &&
                v.lists.suppressions.kind === "loaded" &&
                v.nextSuppressions === "sup-1",
            ),
            Stream.runHead,
            Effect.flatMap(Effect.fromOption),
          );
          expect(page1.suppressionPagesSupported).toBe(true);
          expect(page1.suppressions.map((s) => s.suppressionId)).toEqual(["sup-1"]);
          expect(suppressionQueries).toEqual([
            { _tag: "suppressions", after: null, limit: OVERVIEW_SUPPRESSION_LIMIT },
          ]);

          manager.suppressionsPage(registry, session, SuppressionId.make("sup-1"));
          const page2 = yield* AtomRegistry.toStream(registry, supPage).pipe(
            Stream.filter(
              (v): v is Extract<SharedContextPageView, { kind: "ready" }> =>
                v.kind === "ready" &&
                !v.refreshing &&
                v.suppressionsAfter === "sup-1" &&
                v.lists.suppressions.kind === "loaded",
            ),
            Stream.runHead,
            Effect.flatMap(Effect.fromOption),
          );
          expect(page2.suppressions.map((s) => s.suppressionId)).toEqual(["sup-2"]);
          expect(page2.nextSuppressions).toBeNull();
          expect(suppressionQueries).toEqual([
            { _tag: "suppressions", after: null, limit: OVERVIEW_SUPPRESSION_LIMIT },
            {
              _tag: "suppressions",
              after: SuppressionId.make("sup-1"),
              afterChangedAt: 2,
              limit: OVERVIEW_SUPPRESSION_LIMIT,
            },
          ]);
        }

        // Case 3: Missing suppression cursor boundary (`not-found`) resets to page 1 and coherently refreshes overview + suppressions.
        {
          const registry = AtomRegistry.make();
          yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));
          let boundaryVanished = false;
          let overviewCalls = 0;
          const supCursors: Array<string | null> = [];
          const capableAt = (rev: number, firstId: string) =>
            decodeResult({
              _tag: "overview",
              overview: {
                accountId: "account-a",
                revision: rev,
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
                suppressions: [suppression(firstId, rev)],
                pendingRequests: [],
                reviewItems: 0,
                usage: { storedBytes: 1, limitBytes: 26_214_400, state: "ok" },
                omitted: { deletions: 0, suppressions: 1, runInputs: 0 },
                capabilities: { summary: true, suppressionPages: true },
              },
            });
          const manager = accountManager(
            client(
              (input) => {
                if (input.query._tag === "overview") {
                  overviewCalls += 1;
                  return Effect.succeed(
                    capableAt(
                      boundaryVanished ? 2 : 1,
                      boundaryVanished ? "sup-fresh" : "sup-vanished",
                    ),
                  );
                }
                return Effect.succeed(correctionsResult("rec-a"));
              },
              undefined,
              {
                querySuppressions: ({ query }) => {
                  supCursors.push(query.after);
                  if (boundaryVanished && query.after === "sup-vanished") {
                    return Effect.succeed({ _tag: "not-found" as const });
                  }
                  return Effect.succeed(
                    decodeSuppressionsResult({
                      _tag: "suppressions",
                      suppressions: [
                        suppression(
                          boundaryVanished ? "sup-fresh" : "sup-vanished",
                          boundaryVanished ? 2 : 1,
                        ),
                      ],
                      next: boundaryVanished ? null : "sup-vanished",
                    }),
                  );
                },
              },
            ),
          );
          const session = accountSession();
          registry.set(managedRelaySessionAtom, session);
          const supPage = manager.pageAtom({ records: false, suppressions: true });
          const unmount = registry.mount(supPage);
          yield* Effect.addFinalizer(() => Effect.sync(unmount));

          yield* AtomRegistry.toStream(registry, supPage).pipe(
            Stream.filter(
              (v): v is Extract<SharedContextPageView, { kind: "ready" }> =>
                v.kind === "ready" && !v.refreshing && v.nextSuppressions === "sup-vanished",
            ),
            Stream.runHead,
          );
          boundaryVanished = true;
          manager.suppressionsPage(registry, session, SuppressionId.make("sup-vanished"));
          const recovered = yield* AtomRegistry.toStream(registry, supPage).pipe(
            Stream.filter(
              (v): v is Extract<SharedContextPageView, { kind: "ready" }> =>
                v.kind === "ready" &&
                !v.refreshing &&
                v.data.overview.revision === 2 &&
                v.suppressionsAfter === null &&
                v.suppressions[0]?.suppressionId === "sup-fresh",
            ),
            Stream.runHead,
            Effect.flatMap(Effect.fromOption),
          );
          expect(overviewCalls).toBe(2);
          expect(recovered.data.overview.revision).toBe(2);
          expect(recovered.suppressionsAfter).toBeNull();
          expect(recovered.suppressions.map((s) => s.suppressionId)).toEqual(["sup-fresh"]);
          expect(supCursors).toEqual([null, "sup-vanished", null]);
        }

        // Case 4: Relay rollback after caching capabilities.suppressionPages refreshes overview and restores full legacy suppressions.
        {
          const registry = AtomRegistry.make();
          yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));
          let rolledBack = false;
          let overviewCalls = 0;
          let suppressionsCalls = 0;
          const manager = accountManager(
            client(
              (input) => {
                if (input.query._tag === "overview") {
                  overviewCalls += 1;
                  return Effect.succeed(
                    decodeResult({
                      _tag: "overview",
                      overview: {
                        accountId: "account-a",
                        revision: rolledBack ? 2 : 1,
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
                        suppressions: rolledBack
                          ? [suppression("sup-1", 2), suppression("sup-2", 1)]
                          : [suppression("sup-1", 2)],
                        pendingRequests: [],
                        reviewItems: 0,
                        usage: { storedBytes: 1, limitBytes: 26_214_400, state: "ok" },
                        ...(rolledBack
                          ? {}
                          : {
                              omitted: { deletions: 0, suppressions: 1, runInputs: 0 },
                              capabilities: { summary: true, suppressionPages: true },
                            }),
                      },
                    }),
                  );
                }
                return Effect.succeed(correctionsResult("rec-a"));
              },
              undefined,
              {
                querySuppressions: () => {
                  suppressionsCalls += 1;
                  return Effect.fail(
                    new ManagedRelay.ManagedRelaySharedContextError({
                      operation: "query",
                      failure: "unavailable",
                      cause: "unsupported query tag after rollback",
                    }),
                  );
                },
              },
            ),
          );
          const session = accountSession();
          registry.set(managedRelaySessionAtom, session);
          const defaultPage = manager.pageAtom({ records: false });
          const stopDefault = registry.mount(defaultPage);
          yield* AtomRegistry.toStream(registry, defaultPage).pipe(
            Stream.filter(
              (v): v is Extract<SharedContextPageView, { kind: "ready" }> =>
                v.kind === "ready" && v.suppressionPagesSupported,
            ),
            Stream.runHead,
          );
          stopDefault();

          // Relay rolls back while overview with capabilities is still cached; opening suppressions recovers cleanly.
          rolledBack = true;
          const supPage = manager.pageAtom({ records: false, suppressions: true });
          const stopSup = registry.mount(supPage);
          yield* Effect.addFinalizer(() => Effect.sync(stopSup));
          const recovered = yield* AtomRegistry.toStream(registry, supPage).pipe(
            Stream.filter(
              (v): v is Extract<SharedContextPageView, { kind: "ready" }> =>
                v.kind === "ready" &&
                !v.refreshing &&
                !v.suppressionPagesSupported &&
                v.suppressions.length === 2,
            ),
            Stream.runHead,
            Effect.flatMap(Effect.fromOption),
          );
          expect(recovered.suppressions.map((s) => s.suppressionId)).toEqual(["sup-1", "sup-2"]);
          expect(overviewCalls).toBe(2);
          expect(suppressionsCalls).toBe(1);
        }
      }).pipe(Effect.scoped),
  );

  it.effect(
    "[control:sco-s2-capture-downgrade-state] clears stale threadCaptureExclusion and renameSharedProject capabilities on relay downgrade (HTTP 400 or not-enabled receipt)",
    () =>
      Effect.gen(function* () {
        const registry = AtomRegistry.make();
        yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));
        let downgradeMode: "unavailable" | "not-enabled" = "unavailable";
        let overviewCapabilities: {
          readonly summary: true;
          readonly suppressionPages: true;
          readonly threadCaptureExclusion?: boolean;
          readonly renameSharedProject?: boolean;
        } = {
          summary: true,
          suppressionPages: true,
          threadCaptureExclusion: true,
          renameSharedProject: true,
        };

        const manager = accountManager(
          client(
            (input) => {
              if (input.query._tag === "overview") {
                return Effect.succeed(
                  decodeResult({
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
                      capabilities: overviewCapabilities,
                    },
                  }),
                );
              }
              return Effect.succeed(correctionsResult("rec-a"));
            },
            ({ command }) => {
              if (command._tag === "rename-shared-project") {
                return Effect.fail(
                  new ManagedRelay.ManagedRelaySharedContextError({
                    operation: "control",
                    failure: "unavailable",
                    cause: "HTTP 400 on pre-S2 relay",
                  }),
                );
              }
              if (command._tag === "set-thread-capture") {
                if (downgradeMode === "unavailable") {
                  return Effect.fail(
                    new ManagedRelay.ManagedRelaySharedContextError({
                      operation: "control",
                      failure: "unavailable",
                      cause: "HTTP 400 on pre-S2 relay",
                    }),
                  );
                }
                overviewCapabilities = {
                  summary: true,
                  suppressionPages: true,
                  renameSharedProject: true,
                };
                return Effect.succeed(
                  decodeReceipt({
                    actor: "account-a",
                    accountRevision: 1,
                    outcome: { _tag: "rejected", reason: "not-enabled" },
                  }),
                );
              }
              return Effect.succeed(
                decodeReceipt({
                  actor: "account-a",
                  accountRevision: 2,
                  outcome: { _tag: "applied", refs: [{ _tag: "controls" }] },
                }),
              );
            },
          ),
        );

        const session = accountSession();
        registry.set(managedRelaySessionAtom, session);
        const page = manager.pageAtom({ records: false });
        const stop = registry.mount(page);
        yield* Effect.addFinalizer(() => Effect.sync(stop));

        const initial = yield* AtomRegistry.toStream(registry, page).pipe(
          Stream.filter(
            (v): v is Extract<SharedContextPageView, { kind: "ready" }> => v.kind === "ready",
          ),
          Stream.runHead,
          Effect.flatMap(Effect.fromOption),
        );
        expect(initial.data.overview.capabilities?.threadCaptureExclusion).toBe(true);
        expect(initial.data.overview.capabilities?.renameSharedProject).toBe(true);

        // 1. Pre-S2 relay returns HTTP 400 -> failure: unavailable clears renameSharedProject immediately.
        const renameExit = yield* Effect.exit(
          manager.control.run(registry, {
            session,
            command: decodeDirectCommand({
              _tag: "rename-shared-project",
              sharedProjectId: "project-1",
              name: "New",
              expectedChangedAt: 1,
            }),
          }),
        );
        expect(renameExit._tag).toBe("Failure");
        const afterRename = registry.get(page);
        expect(
          afterRename.kind === "ready"
            ? afterRename.data.overview.capabilities?.renameSharedProject
            : null,
        ).toBe(false);

        // 2. Rolled-back S2 relay returns rejected: not-enabled -> clears threadCaptureExclusion immediately.
        downgradeMode = "not-enabled";
        const captureRes = yield* manager.control.run(registry, {
          session,
          command: decodeDirectCommand({
            _tag: "set-thread-capture",
            environmentId: decodeEnvironmentId("env-1"),
            threadId: decodeThreadId("thread-1"),
            enabled: false,
          }),
        });
        expect(captureRes.outcome).toEqual({ _tag: "rejected", reason: "not-enabled" });
        const afterCapture = registry.get(page);
        expect(
          afterCapture.kind === "ready"
            ? afterCapture.data.overview.capabilities?.threadCaptureExclusion
            : null,
        ).toBe(false);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "[control:sco-s3-reviewed-digest-state] plumbs reviewedPreviewDigest and scopes idempotency keys per reviewed digest",
    () =>
      Effect.gen(function* () {
        const digestB = ContentDigest.make("b".repeat(64));
        const digestC = ContentDigest.make("c".repeat(64));
        const sent: Array<{
          readonly idempotencyKey: string;
          readonly reviewedPreviewDigest: string | undefined;
        }> = [];
        let failFirst = true;
        const registry = AtomRegistry.make();
        yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));
        let uuidSeq = 0;
        const distinctRandom = Layer.succeed(
          SecureRandom.SecureRandom,
          SecureRandom.make((size) => new Uint8Array(size).fill(++uuidSeq)),
        );
        const manager = accountManager(
          client(
            () => Effect.succeed(overviewResult),
            (input) => {
              sent.push({
                idempotencyKey: input.idempotencyKey,
                reviewedPreviewDigest: input.reviewedPreviewDigest,
              });
              if (failFirst) {
                failFirst = false;
                return Effect.fail(
                  new ManagedRelay.ManagedRelaySharedContextError({
                    operation: "control",
                    failure: "relay-unreachable",
                    cause: "dropped reply",
                  }),
                );
              }
              return Effect.succeed(
                decodeReceipt({
                  actor: "account-a",
                  accountRevision: 2,
                  outcome:
                    input.reviewedPreviewDigest === digestC
                      ? { _tag: "deletion-accepted", deletionId: "del-c", state: "accepted" }
                      : { _tag: "rejected", reason: "stale-preview" },
                }),
              );
            },
          ),
          distinctRandom,
        );
        const session = accountSession();
        registry.set(managedRelaySessionAtom, session);
        const approveCmd = decodeDirectCommand({
          _tag: "decide-control-request",
          requestId: "req-1",
          decision: "accept",
        });

        // 1. First submit fails (lost reply); retry with same reviewedPreviewDigest B reuses the same idempotencyKey.
        const firstExit = yield* Effect.exit(
          manager.control.run(registry, {
            session,
            command: approveCmd,
            reviewedPreviewDigest: digestB,
          }),
        );
        expect(firstExit._tag).toBe("Failure");
        const staleReceipt = yield* manager.control.run(registry, {
          session,
          command: approveCmd,
          reviewedPreviewDigest: digestB,
        });
        expect(staleReceipt.outcome).toEqual({ _tag: "rejected", reason: "stale-preview" });
        expect(sent).toHaveLength(2);
        expect(sent[0]?.reviewedPreviewDigest).toBe(digestB);
        expect(sent[1]?.reviewedPreviewDigest).toBe(digestB);
        expect(sent[1]?.idempotencyKey).toBe(sent[0]?.idempotencyKey);

        // 2. Fresh review with digest C uses a distinct idempotencyKey and sends reviewedPreviewDigest C.
        const accepted = yield* manager.control.run(registry, {
          session,
          command: approveCmd,
          reviewedPreviewDigest: digestC,
        });
        expect(accepted.outcome).toEqual({
          _tag: "deletion-accepted",
          deletionId: "del-c",
          state: "accepted",
        });
        expect(sent[2]?.reviewedPreviewDigest).toBe(digestC);
        expect(sent[2]?.idempotencyKey).not.toBe(sent[1]?.idempotencyKey);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "[control:b02-batch-reconcile] preserves key and ordered payload across lost reply, restart, downgrade, conflict, and upgrade with 1 refresh wave",
    () =>
      Effect.gen(function* () {
        const storageBacking = new Map<string, string>();
        const pendingBatchStore = createWebStoragePendingBatchStore({
          getItem: (key) => storageBacking.get(key) ?? null,
          setItem: (key, value) => {
            storageBacking.set(key, value);
          },
          removeItem: (key) => {
            storageBacking.delete(key);
          },
        });
        let relayMode:
          | "drop-reply"
          | "downgrade-unavailable"
          | "downgrade-not-enabled"
          | "upgraded" = "drop-reply";
        let overviewCalls = 0;
        let recordCalls = 0;
        let currentRevision = 1;
        const committed = new Map<
          string,
          { readonly payload: string; readonly receipt: ControlReceipt }
        >();
        const sentControls: Array<{
          readonly idempotencyKey: string;
          readonly payload: string;
        }> = [];
        const batchCmd = decodeDirectCommand({
          _tag: "batch-control",
          items: [
            {
              _tag: "resolve-review",
              reviewItem: { recordId: "rev-1", revision: 1 },
              resolution: "dismiss",
            },
            {
              _tag: "resolve-review",
              reviewItem: { recordId: "rev-2", revision: 1 },
              resolution: "dismiss",
            },
          ],
        });
        const alteredBatchCmd = decodeDirectCommand({
          _tag: "batch-control",
          items: [
            {
              _tag: "resolve-review",
              reviewItem: { recordId: "rev-2", revision: 1 },
              resolution: "dismiss",
            },
            {
              _tag: "resolve-review",
              reviewItem: { recordId: "rev-1", revision: 1 },
              resolution: "dismiss",
            },
          ],
        });

        const makeRelay = () =>
          client(
            (input) => {
              if (input.query._tag === "overview") {
                overviewCalls += 1;
                return Effect.succeed(
                  decodeResult({
                    _tag: "overview",
                    overview: {
                      accountId: "account-a",
                      revision: currentRevision,
                      capabilities:
                        relayMode === "downgrade-unavailable" ||
                        relayMode === "downgrade-not-enabled"
                          ? { summary: true }
                          : { summary: true, batchControl: true },
                      controls: {
                        capturePaused: false,
                        captureChangedAt: 1,
                        routine: {
                          enabled: false,
                          schedule: { localTime: "03:00", timeZone: "Europe/London" },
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
                      usage: { storedBytes: 0, limitBytes: 26_214_400, state: "ok" },
                    },
                  }),
                );
              }
              if (input.query._tag === "records") {
                recordCalls += 1;
                return Effect.succeed(recordsOf([]));
              }
              if (input.query._tag === "forget-batch-preview") {
                if (relayMode === "downgrade-unavailable") {
                  return Effect.fail(
                    new ManagedRelay.ManagedRelaySharedContextError({
                      operation: "query",
                      failure: "unavailable",
                      cause: "HTTP 400 legacy relay",
                    }),
                  );
                }
                if (relayMode === "downgrade-not-enabled") {
                  return Effect.succeed(decodeResult({ _tag: "not-enabled" }));
                }
              }
              return Effect.succeed(noGrants);
            },
            (input) => {
              const payload = encodeDirectCmd(input.command);
              sentControls.push({ idempotencyKey: input.idempotencyKey, payload });
              if (relayMode === "drop-reply") {
                currentRevision = 2;
                committed.set(input.idempotencyKey, {
                  payload,
                  receipt: decodeReceipt({
                    actor: "account-a",
                    accountRevision: 2,
                    outcome: {
                      _tag: "batch",
                      items: [
                        { _tag: "applied", refs: [{ _tag: "record", recordId: "rev-1" }] },
                        { _tag: "applied", refs: [{ _tag: "record", recordId: "rev-2" }] },
                      ],
                    },
                  }),
                });
                return Effect.fail(
                  new ManagedRelay.ManagedRelaySharedContextError({
                    operation: "control",
                    failure: "relay-unreachable",
                    cause: "reply dropped after commit",
                  }),
                );
              }
              if (relayMode === "downgrade-unavailable") {
                return Effect.fail(
                  new ManagedRelay.ManagedRelaySharedContextError({
                    operation: "control",
                    failure: "unavailable",
                    cause: "HTTP 400 on legacy relay",
                  }),
                );
              }
              if (relayMode === "downgrade-not-enabled") {
                return Effect.succeed(
                  decodeReceipt({
                    actor: "account-a",
                    accountRevision: 1,
                    outcome: { _tag: "rejected", reason: "not-enabled" },
                  }),
                );
              }
              const existing = committed.get(input.idempotencyKey);
              if (existing !== undefined) {
                return Effect.succeed(
                  existing.payload === payload
                    ? existing.receipt
                    : decodeReceipt({
                        actor: "account-a",
                        accountRevision: currentRevision,
                        outcome: { _tag: "rejected", reason: "idempotency-conflict" },
                      }),
                );
              }
              return Effect.succeed(
                decodeReceipt({
                  actor: "account-a",
                  accountRevision: currentRevision,
                  outcome: { _tag: "applied", refs: [] },
                }),
              );
            },
          );

        let uuidSeq = 0;
        const distinctRandom = Layer.succeed(
          SecureRandom.SecureRandom,
          SecureRandom.make((size) => new Uint8Array(size).fill(++uuidSeq)),
        );

        const registry1 = AtomRegistry.make();
        yield* Effect.addFinalizer(() => Effect.sync(() => registry1.dispose()));
        const manager1 = accountManager(makeRelay(), distinctRandom, { pendingBatchStore });
        const session1 = accountSession();
        registry1.set(managedRelaySessionAtom, session1);
        const lostExit = yield* Effect.exit(
          manager1.control.run(registry1, { session: session1, command: batchCmd }),
        );
        expect(lostExit._tag).toBe("Failure");
        const preservedKey = sentControls[0]?.idempotencyKey;
        if (preservedKey === undefined) throw new Error("Expected preserved idempotency key");
        expect(registry1.get(manager1.pendingBatchesAtom)).toMatchObject([
          { idempotencyKey: preservedKey, ambiguous: true, unresolvedDowngrade: false },
        ]);

        const registry2 = AtomRegistry.make();
        yield* Effect.addFinalizer(() => Effect.sync(() => registry2.dispose()));
        const manager2 = accountManager(makeRelay(), distinctRandom, { pendingBatchStore });
        const session2 = accountSession();
        registry2.set(managedRelaySessionAtom, session2);
        const page2 = manager2.pageAtom({ records: true });
        const stop2 = registry2.mount(page2);
        yield* Effect.addFinalizer(() => Effect.sync(stop2));
        yield* AtomRegistry.toStream(registry2, page2).pipe(
          Stream.filter((v): v is ReadyView => v.kind === "ready"),
          Stream.runHead,
          Effect.flatMap(Effect.fromOption),
        );
        expect(registry2.get(manager2.pendingBatchesAtom)).toMatchObject([
          { idempotencyKey: preservedKey, ambiguous: true, unresolvedDowngrade: false },
        ]);

        relayMode = "downgrade-unavailable";
        const downgradeExit1 = yield* Effect.exit(
          manager2.control.run(registry2, { session: session2, command: batchCmd }),
        );
        expect(downgradeExit1._tag).toBe("Failure");
        const afterDowngrade1 = registry2.get(page2);
        expect(
          afterDowngrade1.kind === "ready"
            ? afterDowngrade1.data.overview.capabilities?.batchControl
            : null,
        ).toBe(false);
        expect(registry2.get(manager2.pendingBatchesAtom)).toMatchObject([
          { idempotencyKey: preservedKey, ambiguous: true, unresolvedDowngrade: true },
        ]);

        relayMode = "downgrade-not-enabled";
        const downgradeExit2 = yield* Effect.exit(
          manager2.control.run(registry2, { session: session2, command: batchCmd }),
        );
        expect(downgradeExit2._tag).toBe("Failure");
        expect(registry2.get(manager2.pendingBatchesAtom)).toMatchObject([
          { idempotencyKey: preservedKey, ambiguous: true, unresolvedDowngrade: true },
        ]);

        relayMode = "upgraded";
        const conflictReceipt = yield* manager2.control.run(registry2, {
          session: session2,
          command: alteredBatchCmd,
          idempotencyKey: decodeIdempotencyKey(preservedKey),
        });
        expect(conflictReceipt.outcome).toEqual({
          _tag: "rejected",
          reason: "idempotency-conflict",
        });
        expect(registry2.get(manager2.pendingBatchesAtom)).toMatchObject([
          { idempotencyKey: preservedKey, ambiguous: true, unresolvedDowngrade: true },
        ]);

        const overviewBefore = overviewCalls;
        const recordsBefore = recordCalls;
        const settled = yield* manager2.control.run(registry2, {
          session: session2,
          command: batchCmd,
        });
        expect(settled.outcome._tag).toBe("batch");
        expect(sentControls.at(-1)?.idempotencyKey).toBe(preservedKey);
        expect(registry2.get(manager2.pendingBatchesAtom)).toEqual([]);
        expect(storageBacking.size).toBe(0);
        yield* AtomRegistry.toStream(registry2, page2).pipe(
          Stream.filter(
            (v): v is ReadyView =>
              v.kind === "ready" && !v.refreshing && v.data.overview.revision === 2,
          ),
          Stream.runHead,
          Effect.flatMap(Effect.fromOption),
        );
        expect(overviewCalls - overviewBefore).toBe(1);
        expect(recordCalls - recordsBefore).toBe(1);

        relayMode = "downgrade-not-enabled";
        const previewRes = yield* manager2.query.run(registry2, {
          session: session2,
          query: {
            _tag: "forget-batch-preview",
            records: [{ recordId: RecordId.make("mem-1"), revision: RecordRevision.make(1) }],
          },
        });
        expect(previewRes._tag).toBe("not-enabled");
        const afterPreviewDowngrade = registry2.get(page2);
        expect(
          afterPreviewDowngrade.kind === "ready"
            ? afterPreviewDowngrade.data.overview.capabilities?.batchControl
            : null,
        ).toBe(false);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "[control:b02-batch-session] isolates pending batches and drops late replies across A -> B -> A account switches",
    () =>
      Effect.gen(function* () {
        const storageBacking = new Map<string, string>();
        const pendingBatchStore = createWebStoragePendingBatchStore({
          getItem: (key) => storageBacking.get(key) ?? null,
          setItem: (key, value) => {
            storageBacking.set(key, value);
          },
          removeItem: (key) => {
            storageBacking.delete(key);
          },
        });
        const releaseA = yield* Deferred.make<ControlReceipt>();
        const inFlightEntered = yield* Deferred.make<void>();
        let bOverviewCalls = 0;
        const sentByAccount: Array<{ readonly actor: string; readonly key: string }> = [];
        const batchCmd = decodeDirectCommand({
          _tag: "batch-control",
          items: [
            {
              _tag: "resolve-review",
              reviewItem: { recordId: "rev-a", revision: 1 },
              resolution: "dismiss",
            },
          ],
        });
        let firstCall = true;
        const relay = client(
          (input) => {
            const sub = decodeSubFromToken(input.userAccessToken);
            if (sub === "account-b" && input.query._tag === "overview") bOverviewCalls += 1;
            if (input.query._tag === "records") return Effect.succeed(recordsOf([]));
            return Effect.succeed(
              decodeResult({
                _tag: "overview",
                overview: {
                  accountId: sub,
                  revision: 1,
                  capabilities: { summary: true, batchControl: true },
                  controls: {
                    capturePaused: false,
                    captureChangedAt: 1,
                    routine: {
                      enabled: false,
                      schedule: { localTime: "03:00", timeZone: "Europe/London" },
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
                  usage: { storedBytes: 0, limitBytes: 26_214_400, state: "ok" },
                },
              }),
            );
          },
          (input) => {
            const actor = decodeSubFromToken(input.userAccessToken);
            sentByAccount.push({ actor, key: input.idempotencyKey });
            if (firstCall) {
              firstCall = false;
              return Deferred.succeed(inFlightEntered, undefined).pipe(
                Effect.flatMap(() => Deferred.await(releaseA)),
              );
            }
            return Effect.succeed(
              decodeReceipt({
                actor,
                accountRevision: 2,
                outcome: {
                  _tag: "batch",
                  items: [{ _tag: "applied", refs: [{ _tag: "record", recordId: "rev-a" }] }],
                },
              }),
            );
          },
        );

        let uuidSeq = 0;
        const distinctRandom = Layer.succeed(
          SecureRandom.SecureRandom,
          SecureRandom.make((size) => new Uint8Array(size).fill(++uuidSeq)),
        );
        const registry = AtomRegistry.make();
        yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));
        const manager = accountManager(relay, distinctRandom, { pendingBatchStore });

        const sessionA1 = createManagedRelaySession({
          accountId: "account-a",
          readClerkToken: async () => userToken("account-a"),
        });
        const sessionB = createManagedRelaySession({
          accountId: "account-b",
          readClerkToken: async () => userToken("account-b"),
        });
        const sessionA2 = createManagedRelaySession({
          accountId: "account-a",
          readClerkToken: async () => userToken("account-a"),
        });

        registry.set(managedRelaySessionAtom, sessionA1);
        const fiberA = yield* Effect.forkChild(
          Effect.exit(manager.control.run(registry, { session: sessionA1, command: batchCmd })),
        );
        yield* Deferred.await(inFlightEntered);
        const keyA = sentByAccount[0]?.key;
        if (keyA === undefined) throw new Error("Expected key for account A");

        registry.set(managedRelaySessionAtom, sessionB);
        const page = manager.pageAtom({ records: false });
        const stop = registry.mount(page);
        yield* Effect.addFinalizer(() => Effect.sync(stop));
        yield* AtomRegistry.toStream(registry, page).pipe(
          Stream.filter(
            (v): v is ReadyView => v.kind === "ready" && v.data.overview.accountId === "account-b",
          ),
          Stream.runHead,
          Effect.flatMap(Effect.fromOption),
        );
        const bCallsBeforeLateReply = bOverviewCalls;
        expect(registry.get(manager.pendingBatchesAtom)).toEqual([]);

        yield* Deferred.succeed(
          releaseA,
          decodeReceipt({
            actor: "account-a",
            accountRevision: 2,
            outcome: {
              _tag: "batch",
              items: [{ _tag: "applied", refs: [{ _tag: "record", recordId: "rev-a" }] }],
            },
          }),
        );
        const exitA = yield* Fiber.join(fiberA);
        expect(exitA._tag).toBe("Failure");
        expect(registry.get(manager.pendingBatchesAtom)).toEqual([]);
        expect(bOverviewCalls).toBe(bCallsBeforeLateReply);

        registry.set(managedRelaySessionAtom, sessionA2);
        yield* AtomRegistry.toStream(registry, page).pipe(
          Stream.filter(
            (v): v is ReadyView => v.kind === "ready" && v.data.overview.accountId === "account-a",
          ),
          Stream.runHead,
          Effect.flatMap(Effect.fromOption),
        );
        expect(registry.get(manager.pendingBatchesAtom)).toMatchObject([
          { accountId: "account-a", idempotencyKey: keyA },
        ]);
        const replayed = yield* manager.control.run(registry, {
          session: sessionA2,
          command: batchCmd,
        });
        expect(replayed.outcome._tag).toBe("batch");
        expect(sentByAccount.at(-1)).toEqual({ actor: "account-a", key: keyA });
        expect(registry.get(manager.pendingBatchesAtom)).toEqual([]);

        const hydrateEntered = yield* Deferred.make<void>();
        const releaseHydrate = yield* Deferred.make<ReadonlyArray<PendingBatchEntry>>();
        let hydrateSaveCalls = 0;
        let hydrateWireCalls = 0;
        const slowStore: PendingBatchStore = {
          load: () =>
            Deferred.succeed(hydrateEntered, undefined).pipe(
              Effect.flatMap(() => Deferred.await(releaseHydrate)),
            ),
          save: () =>
            Effect.sync(() => {
              hydrateSaveCalls += 1;
            }),
        };
        const hydrateRelay = client(
          () => Effect.succeed(recordsOf([])),
          () =>
            Effect.sync(() => {
              hydrateWireCalls += 1;
            }).pipe(
              Effect.as(
                decodeReceipt({
                  actor: "account-a",
                  accountRevision: 2,
                  outcome: {
                    _tag: "batch",
                    items: [{ _tag: "applied", refs: [{ _tag: "record", recordId: "rev-a" }] }],
                  },
                }),
              ),
            ),
        );
        const hydrateRegistry = AtomRegistry.make();
        yield* Effect.addFinalizer(() => Effect.sync(() => hydrateRegistry.dispose()));
        const hydrateManager = accountManager(hydrateRelay, distinctRandom, {
          pendingBatchStore: slowStore,
        });
        const sessionHydrateA = createManagedRelaySession({
          accountId: "account-a",
          readClerkToken: async () => userToken("account-a"),
        });
        const sessionHydrateB = createManagedRelaySession({
          accountId: "account-b",
          readClerkToken: async () => userToken("account-b"),
        });
        hydrateRegistry.set(managedRelaySessionAtom, sessionHydrateA);
        const hydrateFiber = yield* Effect.forkChild(
          Effect.exit(
            hydrateManager.control.run(hydrateRegistry, {
              session: sessionHydrateA,
              command: batchCmd,
            }),
          ),
        );
        yield* Deferred.await(hydrateEntered);
        hydrateRegistry.set(managedRelaySessionAtom, sessionHydrateB);
        yield* Deferred.succeed(releaseHydrate, []);
        const hydrateExit = yield* Fiber.join(hydrateFiber);
        expect(hydrateExit._tag).toBe("Failure");
        expect(hydrateWireCalls).toBe(0);
        expect(hydrateSaveCalls).toBe(0);
      }).pipe(Effect.scoped),
  );

  it.effect("preserves pending batches written by another tab sharing web storage", () =>
    Effect.gen(function* () {
      const storageBacking = new Map<string, string>();
      const sharedStore = createWebStoragePendingBatchStore({
        getItem: (key) => storageBacking.get(key) ?? null,
        setItem: (key, value) => {
          storageBacking.set(key, value);
        },
        removeItem: (key) => {
          storageBacking.delete(key);
        },
      });
      const batchA = decodeDirectCommand({
        _tag: "batch-control",
        items: [
          {
            _tag: "resolve-review",
            reviewItem: { recordId: "rev-tab-a", revision: 1 },
            resolution: "dismiss",
          },
        ],
      });
      const batchB = decodeDirectCommand({
        _tag: "batch-control",
        items: [
          {
            _tag: "resolve-review",
            reviewItem: { recordId: "rev-tab-b", revision: 1 },
            resolution: "dismiss",
          },
        ],
      });
      const sentKeys: Array<{
        readonly tab: string;
        readonly key: string;
        readonly payload: string;
      }> = [];
      const makeRelay = (tab: string, mode: "drop" | "apply") =>
        client(
          () => Effect.succeed(recordsOf([])),
          (input) => {
            sentKeys.push({
              tab,
              key: input.idempotencyKey,
              payload: JSON.stringify(input.command),
            });
            if (mode === "drop") {
              return Effect.fail(
                new ManagedRelay.ManagedRelaySharedContextError({
                  operation: "control",
                  failure: "relay-unreachable",
                  cause: new Error("lost reply"),
                }),
              );
            }
            return Effect.succeed(
              decodeReceipt({
                actor: "account-a",
                accountRevision: 2,
                outcome: {
                  _tag: "batch",
                  items: [{ _tag: "applied", refs: [{ _tag: "record", recordId: "rev-tab-b" }] }],
                },
              }),
            );
          },
        );

      const session = createManagedRelaySession({
        accountId: "account-a",
        readClerkToken: async () => userToken("account-a"),
      });

      const registryA = AtomRegistry.make();
      const registryB = AtomRegistry.make();
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          registryA.dispose();
          registryB.dispose();
        }),
      );

      const warmupB = decodeDirectCommand({
        _tag: "batch-control",
        items: [
          {
            _tag: "resolve-review",
            reviewItem: { recordId: "rev-tab-b-init", revision: 1 },
            resolution: "dismiss",
          },
        ],
      });
      let uuidSeq = 0;
      const distinctRandom = Layer.succeed(
        SecureRandom.SecureRandom,
        SecureRandom.make((size) => new Uint8Array(size).fill(++uuidSeq)),
      );
      const managerA = accountManager(makeRelay("A", "drop"), distinctRandom, {
        pendingBatchStore: sharedStore,
      });
      const managerB = accountManager(makeRelay("B", "apply"), distinctRandom, {
        pendingBatchStore: sharedStore,
      });
      registryA.set(managedRelaySessionAtom, session);
      registryB.set(managedRelaySessionAtom, session);

      const initB = yield* managerB.control.run(registryB, { session, command: warmupB });
      expect(initB.outcome._tag).toBe("batch");

      const exitA = yield* Effect.exit(
        managerA.control.run(registryA, { session, command: batchA }),
      );
      expect(exitA._tag).toBe("Failure");
      const keyA = sentKeys.at(-1)?.key;
      expect(keyA).toBeDefined();

      const receiptB = yield* managerB.control.run(registryB, { session, command: batchB });
      expect(receiptB.outcome._tag).toBe("batch");

      const persistedAfterB = yield* sharedStore.load("account-a", "https://relay.example.test");
      expect(persistedAfterB).toHaveLength(1);
      expect(persistedAfterB[0]?.idempotencyKey).toBe(keyA);
      expect(persistedAfterB[0]?.command).toEqual(batchA);

      const replayFromB = yield* managerB.control.run(registryB, { session, command: batchA });
      expect(replayFromB.outcome._tag).toBe("batch");
      expect(sentKeys.at(-1)?.key).toBe(keyA);
      expect(yield* sharedStore.load("account-a", "https://relay.example.test")).toEqual([]);
    }).pipe(Effect.scoped),
  );
});
