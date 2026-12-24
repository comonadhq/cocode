import { describe, expect, it, vi } from "@effect/vitest";
import {
  ManagedRelay,
  SharedContextAccount,
  SharedContextAccountCache,
  SharedContextBatch,
  SharedContextPage,
  SharedContextPanel,
  createManagedRelaySession,
  managedRelaySessionAtom,
} from "@cocode/client-runtime/relay";
import { EnvironmentId, ProjectId, ThreadId } from "@cocode/contracts/baseSchemas";
import {
  AccountQueryResult,
  BATCH_CONTROL_ITEM_LIMIT,
  ControlReceipt,
  ControlRequestId,
  DayDreamRunId,
  IdempotencyKey,
  OVERVIEW_SUPPRESSION_LIMIT,
  RecordId,
  RecordRevision,
  Suppression,
  SuppressionId,
  SuppressionsResult,
  UserControlCommand,
  type AccountQuery,
  type SuppressionsQuery,
} from "@cocode/contracts/sharedContext";
import { SharedContextStatusResult } from "@cocode/contracts/sharedContextRpc";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { createEnvironmentSetAtomFamily } from "./environmentAtoms";
import { createFolderBrowseController, FOLDER_BROWSE_DEBOUNCE_MS } from "./folderBrowse";
import {
  buildSharedContextSections,
  buildSuppressionPaging,
  buildSuppressionRows,
  consumeSharedContextFocus,
  createMobileFlowRunner,
  createSharedContextPageBuilder,
  createSharedContextSectionCache,
  environmentBindingStamp,
  extractPreviewOmittedNotice,
  filterStatus,
  INITIAL_FOCUS_HANDOFF_STATE,
  MOBILE_LOCK_POLICY,
  mobileRecordSwipe,
  mobileRequestSwipe,
  overviewOnlyAccountData,
  pageControls,
  projectCachedChecks,
  requestSharedContextFocus,
  rowControls,
  sharedContextSessionKey,
  storedSyncTimeForEnvironment,
  subscribeSharedContextFocus,
} from "./screenState";

type ReadyPageView = Extract<
  SharedContextAccount.SharedContextPageView,
  { readonly kind: "ready" }
>;

const userToken = (sub: string) => {
  const encode = (value: unknown) =>
    btoa(JSON.stringify(value)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
  return `${encode({ alg: "ES256", typ: "JWT" })}.${encode({ sub, role: "authenticated", aud: "authenticated" })}.c2lnbmF0dXJl`;
};

const decodeResult = Schema.decodeSync(AccountQueryResult);
const decodeSuppressionsResult = Schema.decodeSync(SuppressionsResult);
const decodeSuppression = Schema.decodeSync(Suppression);
const decodeStatus = Schema.decodeSync(SharedContextStatusResult);
const decodeCommand = Schema.decodeSync(UserControlCommand);
const decodeReceipt = Schema.decodeSync(ControlReceipt);

const makeOverview = (
  reviewItemsCount: number,
  extra: Record<string, unknown> = {},
): AccountQueryResult =>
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
      reviewItems: reviewItemsCount,
      usage: { storedBytes: 1, limitBytes: 26_214_400, state: "ok" },
      ...extra,
    },
  });

const reviewItems = (recordIds: ReadonlyArray<string>) =>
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

const noGrants = decodeResult({ _tag: "import-grants", grants: [], next: null });

const accept = (recordId: string, confirmation?: string) =>
  SharedContextPanel.control(
    "Accept",
    decodeCommand({
      _tag: "resolve-review",
      reviewItem: { recordId, revision: 1 },
      resolution: "accept-candidate",
    }),
    confirmation,
  );

const applied = decodeReceipt({
  actor: "account-a",
  accountRevision: 2,
  outcome: { _tag: "applied", refs: [{ _tag: "record", recordId: "review-a" }] },
});

const unreachable = new ManagedRelay.ManagedRelaySharedContextError({
  operation: "query",
  failure: "relay-unreachable",
  cause: "lost response",
});

const gate = () => {
  let held: PromiseWithResolvers<void> | null = null;
  let failing = false;
  return {
    hold: () => {
      held = Promise.withResolvers<void>();
    },
    release: () => {
      held?.resolve();
      held = null;
    },
    fail: () => {
      failing = true;
    },
    recover: () => {
      failing = false;
    },
    pass: (): Effect.Effect<void, ManagedRelay.ManagedRelaySharedContextError> => {
      const current = held;
      if (failing) return Effect.fail(unreachable);
      return current === null ? Effect.void : Effect.promise(() => current.promise);
    },
  };
};

const fakeRelay = (options?: {
  readonly onQuery?: (
    query: AccountQuery,
  ) => Effect.Effect<AccountQueryResult, ManagedRelay.ManagedRelaySharedContextError> | null;
  readonly onControl?: ManagedRelay.ManagedRelayClient["Service"]["sharedContextControl"];
  readonly querySuppressions?: NonNullable<
    ManagedRelay.ManagedRelayClient["Service"]["querySuppressions"]
  >;
  readonly overviewExtra?: Record<string, unknown>;
}) => {
  let reviews = ["review-a", "review-b"];
  let revision = 1;
  const queries: Array<AccountQuery> = [];
  const overviewGate = gate();
  const recordsGate = gate();
  const controlGate = gate();
  const client = ManagedRelay.ManagedRelayClient.of({
    relayUrl: "https://relay.example.test",
    sharedContextQuery: ({ query }) => {
      queries.push(query);
      const custom = options?.onQuery?.(query);
      if (custom !== null && custom !== undefined) return custom;
      switch (query._tag) {
        case "overview":
          return overviewGate
            .pass()
            .pipe(
              Effect.map(() =>
                makeOverview(reviews.length, { revision, ...options?.overviewExtra }),
              ),
            );
        case "records":
          return recordsGate.pass().pipe(Effect.map(() => reviewItems(reviews)));
        case "import-grants":
          return Effect.succeed(noGrants);
        default:
          return Effect.die(`unused query: ${query._tag}`);
      }
    },
    ...(options?.querySuppressions === undefined
      ? {}
      : { querySuppressions: options.querySuppressions }),
    sharedContextControl: (input) =>
      options?.onControl !== undefined
        ? options.onControl(input)
        : controlGate.pass().pipe(
            Effect.map(() => {
              const command = input.command;
              if (command._tag === "resolve-review") {
                reviews = reviews.filter((id) => id !== command.reviewItem.recordId);
                revision += 1;
              }
              return applied;
            }),
          ),
    listEnvironments: () => Effect.die("unused"),
    listDevices: () => Effect.die("unused"),
    removeDevice: () => Effect.die("unused"),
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
  return {
    client,
    queries,
    overview: overviewGate,
    records: recordsGate,
    control: controlGate,
    setReviews: (next: ReadonlyArray<string>, nextRevision: number) => {
      reviews = [...next];
      revision = nextRevision;
    },
  };
};

const openPage = (
  options?: Parameters<typeof fakeRelay>[0] & {
    readonly pageOptions?: SharedContextAccount.PageMountOptions;
  },
) =>
  Effect.gen(function* () {
    const registry = AtomRegistry.make();
    yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));
    const relay = fakeRelay(options);
    const manager = SharedContextAccount.createSharedContextAccountManager(
      Atom.runtime(
        Layer.mergeAll(
          Layer.succeed(ManagedRelay.ManagedRelayClient, relay.client),
          Layer.succeed(Clock.Clock, yield* Clock.Clock),
          Layer.succeed(
            SecureRandom.SecureRandom,
            SecureRandom.make((size) => new Uint8Array(size)),
          ),
        ),
      ),
    );
    const session = createManagedRelaySession({
      accountId: "account-a",
      readClerkToken: async () => userToken("account-a"),
    });
    registry.set(managedRelaySessionAtom, session);
    const activePageAtom = manager.pageAtom(
      options?.pageOptions ?? { records: true, imports: false, suppressions: false },
    );
    const unmount = registry.subscribe(activePageAtom, () => {}, { immediate: true });
    yield* Effect.addFinalizer(() => Effect.sync(unmount));
    const view = (): ReadyPageView => {
      const current = registry.get(activePageAtom);
      if (current.kind !== "ready") throw new Error(`The page is ${current.kind}`);
      return current;
    };
    const until = (done: (current: ReadyPageView) => boolean) =>
      AtomRegistry.toStream(registry, activePageAtom).pipe(
        Stream.filter(
          (current): current is ReadyPageView => current.kind === "ready" && done(current),
        ),
        Stream.runHead,
        Effect.flatMap(Effect.fromOption),
      );
    const loaded = until(
      (current) => !current.refreshing && current.lists.records.kind === "loaded",
    );
    yield* loaded;
    const runner = createMobileFlowRunner({
      registry,
      manager,
      session,
      now: DateTime.nowUnsafe,
      status: () => Promise.reject(new Error("unused")),
      removeHeld: () => Promise.reject(new Error("unused")),
      enqueue: () => Promise.reject(new Error("unused")),
    });
    let running = Promise.resolve();
    const controls = () => {
      const current = view();
      const next = pageControls({
        active: runner.getActiveRow(),
        busy: registry.get(manager.busyAtom),
        flow: runner.flow.getSnapshot(),
        run: (row) => {
          running = runner.runRow(row.row, row.intent, current.data);
        },
      });
      return next.controls;
    };
    return {
      registry,
      manager,
      session,
      relay,
      activePageAtom,
      until,
      loaded,
      filterFailed: until((current) => !current.refreshing && current.refreshError !== null),
      filter: (filter: SharedContextPage.RecordFilter) =>
        manager.recordsPage(
          registry,
          session,
          null,
          SharedContextPage.RECORD_FILTERS[filter].kinds,
        ),
      runner,
      flow: runner.flow,
      view,
      controls,
      row: (key: string) => rowControls(controls(), key),
      running: () => running,
      confirmOpenStep: () => {
        const step = runner.flow.getSnapshot().step;
        if (step?.kind === "confirm") running = runner.runSheetIntent(step.confirm, view().data);
      },
      refresh: () => manager.refresh(registry),
    };
  });

const shown = ({ busy, disabled }: { readonly busy: boolean; readonly disabled: boolean }) => ({
  busy,
  disabled,
});

const pageContext: SharedContextPage.PageContext = {
  environments: [],
  projects: [],
  destination: () => null,
  checks: new Map(),
  checkTimes: {
    overviewLoadedAt: DateTime.makeUnsafe("2026-11-14T10:00:00.000Z"),
    checkedAt: new Map(),
  },
  failed: new Map(),
  formatTime: DateTime.formatIso,
};

type Page = Effect.Success<ReturnType<typeof openPage>>;

describe("shared context screen controls", () => {
  it.effect(
    "[control:sc-ios-row-lock] disables the flow controls of every row while one row's call runs",
    () =>
      Effect.gen(function* () {
        expect(MOBILE_LOCK_POLICY).toBe("every-flow-row");
        const page = yield* openPage();
        page.relay.control.hold();
        page.row("records:review-a").onIntent(accept("review-a"));
        const during = ["records:review-a", "records:review-b"].map((key) => shown(page.row(key)));
        const busyDuring = page.registry.get(page.manager.busyAtom);
        expect(
          SharedContextAccountCache.flowControlLocked(
            "every-flow-row",
            busyDuring,
            "records:review-a",
          ),
        ).toBe(true);
        expect(
          SharedContextAccountCache.flowControlLocked(
            "every-flow-row",
            busyDuring,
            "records:review-b",
          ),
        ).toBe(true);
        page.relay.control.release();
        yield* Effect.promise(page.running);
        yield* page.loaded;
        expect({ during, after: shown(page.row("records:review-b")) }).toEqual({
          during: [
            { busy: true, disabled: true },
            { busy: false, disabled: true },
          ],
          after: { busy: false, disabled: false },
        });
      }).pipe(Effect.scoped),
  );

  it.effect.each([
    { name: "a direct control", confirmation: undefined },
    { name: "a control confirmed in its sheet", confirmation: "Accept this review item?" },
  ])(
    "[control:sc-ios-row-reload] keeps the acting row busy until the reload after $name lands",
    ({ confirmation }) =>
      Effect.gen(function* () {
        const page = yield* openPage();
        page.relay.overview.hold();
        page.row("records:review-a").onIntent(accept("review-a", confirmation));
        yield* Effect.promise(page.running);
        const first = shown(page.row("records:review-a"));
        page.confirmOpenStep();
        yield* Effect.promise(page.running);
        const reloading = {
          flowPending: page.flow.getSnapshot().pending,
          refreshing: page.view().refreshing,
          acting: shown(page.row("records:review-a")),
          other: shown(page.row("records:review-b")),
        };
        page.relay.overview.release();
        yield* page.loaded;
        const reloaded = page.controls().busyRow;
        page.relay.overview.hold();
        page.refresh();
        const laterRefresh = {
          refreshing: page.view().refreshing,
          busyRow: page.controls().busyRow,
        };
        page.relay.overview.release();
        expect({ first, reloading, reloaded, laterRefresh }).toEqual({
          first: { busy: true, disabled: true },
          reloading: {
            flowPending: false,
            refreshing: true,
            acting: { busy: true, disabled: true },
            other: { busy: false, disabled: false },
          },
          reloaded: null,
          laterRefresh: { refreshing: true, busyRow: null },
        });
      }).pipe(Effect.scoped),
  );

  it.effect.each([
    {
      name: "while the other filter loads",
      choose: (page: Page) =>
        Effect.sync(() => {
          page.relay.records.hold();
          page.filter("review");
        }),
      status: "loading",
    },
    {
      name: "after the other filter fails",
      choose: (page: Page) =>
        Effect.gen(function* () {
          page.relay.records.fail();
          page.filter("review");
          yield* page.filterFailed;
        }),
      status: "failed",
    },
  ])(
    "[control:sc-ios-filter-label] keeps the loaded rows under the filter they loaded with $name",
    ({ choose, status }) =>
      Effect.gen(function* () {
        const page = yield* openPage();
        yield* choose(page);
        const view = page.view();
        const records = SharedContextPage.buildPage(
          view.data,
          pageContext,
          SharedContextPage.loadedFilter(view.recordKinds),
          view,
        ).records;
        const result = filterStatus(
          records.filter,
          "review",
          SharedContextPage.refreshFailure(view, DateTime.formatIso),
        );
        page.relay.records.release();
        expect({
          filter: records.filter,
          rows: records.rows.map((row) => row.key),
          status: result.kind,
        }).toEqual({ filter: "all", rows: ["review-a", "review-b"], status });
      }).pipe(Effect.scoped),
  );

  it.effect(
    "[control:sco-s1-parallel-lists-mobile] keeps counts and lists coherent, releases row lock when post-control reload fails, and recovers via list retry",
    () =>
      Effect.gen(function* () {
        const page = yield* openPage();
        // Cold mount sent only overview + records, zero import-grants.
        expect(page.relay.queries.map((q) => q._tag).toSorted()).toEqual(["overview", "records"]);

        // Delay records reload after control while overview lands with updated count -> no stale rows shown.
        page.relay.records.hold();
        page.row("records:review-a").onIntent(accept("review-a"));
        yield* Effect.promise(page.running);
        const halfLanded = yield* page.until((current) => current.data.overview.revision === 2);
        expect(halfLanded.lists.records.kind).toBe("loading");
        expect(halfLanded.data.records).toEqual([]);
        expect(shown(page.row("records:review-a"))).toEqual({ busy: true, disabled: true });

        page.relay.records.release();
        const coherent = yield* page.loaded;
        expect(coherent.data.overview.reviewItems).toBe(1);
        expect(coherent.data.records.map((r) => r.recordId)).toEqual(["review-b"]);
        expect(shown(page.row("records:review-a"))).toEqual({ busy: false, disabled: false });

        // Fail records reload after control -> row lock MUST release and error row offers retry.
        page.relay.records.fail();
        page.row("records:review-b").onIntent(accept("review-b"));
        yield* Effect.promise(page.running);
        const failedReload = yield* page.until(
          (current) =>
            current.data.overview.revision === 3 && current.lists.records.kind === "failed",
        );
        expect(failedReload.data.overview.reviewItems).toBe(0);
        expect(shown(page.row("records:review-b"))).toEqual({ busy: false, disabled: false });
        expect(
          SharedContextAccountCache.flowControlLocked(
            MOBILE_LOCK_POLICY,
            page.registry.get(page.manager.busyAtom),
            "records:review-b",
          ),
        ).toBe(false);

        // Retry path reloads records cleanly without losing overview.
        page.relay.records.recover();
        page.manager.recordsPage(page.registry, page.session, null, failedReload.recordKinds);
        const recovered = yield* page.loaded;
        expect(recovered.data.records).toEqual([]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "[control:sco-s1-check-scope-mobile] persists checks in checksAtom across remounts, scopes by bindingStamp, honors checkWins, and clears on clearChecks",
    () =>
      Effect.gen(function* () {
        const envA = EnvironmentId.make("env-a");
        const page = yield* openPage({
          overviewExtra: {
            readAt: "2026-11-14T10:30:00.000Z",
            environments: [
              {
                environmentId: envA,
                state: "bound",
                lastSyncedRevision: 1,
                sync: { revision: 1, receivedAt: "2026-11-14T10:26:00.000Z" },
              },
            ],
          },
        });
        const view = page.view();
        const linkedAt = new Map([[envA, "2026-11-14T09:00:00.000Z"]]);
        const stamp1 = environmentBindingStamp(view.data.overview, envA, linkedAt.get(envA));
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

        const stored = storedSyncTimeForEnvironment(
          view.data.overview,
          DateTime.makeUnsafe("2026-11-14T10:40:00.000Z"),
          envA,
        );
        expect(stored).not.toBeNull();

        // Check at 10:36:00.000Z loses to skewed stored sync (10:26 + 10m = 10:36:00.000Z).
        expect(
          page.manager.recordCheck(page.registry, {
            partition: view.partition,
            key: { kind: "environment", environmentId: envA, bindingStamp: stamp1 },
            activeBindingStamp: stamp1,
            readAt: DateTime.makeUnsafe("2026-11-14T10:36:00.000Z"),
            stored,
            outcome: { kind: "ok", status: statusOk },
          }),
        ).toBe(false);

        // Check at 10:36:00.001Z wins and persists.
        expect(
          page.manager.recordCheck(page.registry, {
            partition: view.partition,
            key: { kind: "environment", environmentId: envA, bindingStamp: stamp1 },
            activeBindingStamp: stamp1,
            readAt: DateTime.makeUnsafe("2026-11-14T10:36:00.001Z"),
            stored,
            outcome: { kind: "ok", status: statusOk },
          }),
        ).toBe(true);

        const projected = projectCachedChecks({
          partition: view.partition,
          checks: page.registry.get(page.manager.checksAtom),
          overview: view.data.overview,
          linkedAtByEnvironment: linkedAt,
        });
        expect(projected.statuses.get(envA)).toEqual(statusOk);
        expect(projected.checkedAt.get(envA)).toEqual(
          DateTime.makeUnsafe("2026-11-14T10:36:00.001Z"),
        );

        // Relinking changes bindingStamp so old check no longer projects.
        const relinkedAt = new Map([[envA, "2026-11-14T11:00:00.000Z"]]);
        const projectedAfterRelink = projectCachedChecks({
          partition: view.partition,
          checks: page.registry.get(page.manager.checksAtom),
          overview: view.data.overview,
          linkedAtByEnvironment: relinkedAt,
        });
        expect(projectedAfterRelink.statuses.size).toBe(0);

        // Runner checkEnvironments writes into checksAtom and survives remount, and removeHeld clears it.
        const checkRunner = createMobileFlowRunner({
          registry: page.registry,
          manager: page.manager,
          session: page.session,
          now: () => DateTime.makeUnsafe("2026-11-14T10:45:00.000Z"),
          status: async () => AsyncResult.success(statusOk),
          removeHeld: async () => AsyncResult.success(undefined),
          enqueue: () => Promise.reject(new Error("unused")),
        });
        yield* Effect.promise(() =>
          checkRunner.checkEnvironments(
            "models",
            [
              {
                environmentId: envA,
                name: "Mac",
                projectId: ProjectId.make("proj-a"),
                accountId: view.data.overview.accountId,
              },
            ],
            {
              partition: view.partition,
              overview: view.data.overview,
              overviewLoadedAt: DateTime.makeUnsafe("2026-11-14T10:40:00.000Z"),
              linkedAtByEnvironment: relinkedAt,
            },
          ),
        );
        const projectedFromRunner = projectCachedChecks({
          partition: view.partition,
          checks: page.registry.get(page.manager.checksAtom),
          overview: view.data.overview,
          linkedAtByEnvironment: relinkedAt,
        });
        expect(projectedFromRunner.statuses.get(envA)).toEqual(statusOk);

        // Live getLinkedAtByEnvironment changing mid-Check discards a delayed Check for the old binding.
        let liveLinkedAt = new Map([[envA, "2026-11-14T12:00:00.000Z"]]);
        const delayedCheck =
          Promise.withResolvers<AsyncResult.Success<SharedContextStatusResult>>();
        let clockIso = "2026-11-14T12:05:00.000Z";
        const raceRunner = createMobileFlowRunner({
          registry: page.registry,
          manager: page.manager,
          session: page.session,
          now: () => DateTime.makeUnsafe(clockIso),
          status: () => delayedCheck.promise,
          removeHeld: async () => AsyncResult.success(undefined),
          enqueue: () => Promise.reject(new Error("unused")),
        });
        const checkTarget = {
          environmentId: envA,
          name: "Mac",
          projectId: ProjectId.make("proj-a"),
          accountId: view.data.overview.accountId,
        };
        const stalePromise = raceRunner.checkEnvironments("environment", [checkTarget], {
          partition: view.partition,
          overview: view.data.overview,
          overviewLoadedAt: DateTime.makeUnsafe("2026-11-14T12:01:00.000Z"),
          linkedAtByEnvironment: liveLinkedAt,
          getLinkedAtByEnvironment: () => liveLinkedAt,
        });
        liveLinkedAt = new Map([[envA, "2026-11-14T12:04:00.000Z"]]);
        clockIso = "2026-11-14T12:06:00.000Z";
        delayedCheck.resolve(AsyncResult.success(statusOk));
        yield* Effect.promise(() => stalePromise);
        expect(
          projectCachedChecks({
            partition: view.partition,
            checks: page.registry.get(page.manager.checksAtom),
            overview: view.data.overview,
            linkedAtByEnvironment: liveLinkedAt,
          }).statuses.size,
        ).toBe(0);

        // Clearing held data removes stored checks for that environment.
        yield* Effect.promise(() =>
          checkRunner.runRow(
            `environments:${envA}`,
            {
              kind: "clear-held",
              label: "Clear held data",
              environmentId: envA,
              name: "Mac",
              accountId: view.data.overview.accountId,
              reason: "unlinked",
              confirmed: true,
            },
            view.data,
          ),
        );
        expect(page.registry.get(page.manager.checksAtom).size).toBe(0);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "[control:sco-s1-summary-detail-mobile] gates import-grants behind disclosure, gates suppression paging by capability with 0 queries on old relays, and fetches full run outcomes on demand",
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

        // 1. Old relay (no capabilities): 0 suppressions queries, full legacy list, no load-more control.
        {
          let suppressionCalls = 0;
          const legacy = yield* openPage({
            overviewExtra: {
              suppressions: [suppression("legacy-1", 2), suppression("legacy-2", 1)],
            },
            querySuppressions: () => {
              suppressionCalls += 1;
              return Effect.die("old relay must never receive suppressions queries");
            },
          });
          const view = legacy.view();
          expect(view.suppressionPagesSupported).toBe(false);
          expect(legacy.relay.queries.some((q) => q._tag === "import-grants")).toBe(false);
          const page = SharedContextPage.buildPage(view.data, pageContext, "all", view);
          const sections = buildSharedContextSections({
            page,
            requestedFilter: "all",
            filterFailure: null,
            loadingText: "Refreshing…",
            pageLoading: false,
            choosingDestinations: false,
            importsOpen: false,
            historyOpen: true,
            suppressionsOpen: false,
            suppressionPagesSupported: view.suppressionPagesSupported,
            suppressions: view.suppressions,
            suppressionsAfter: view.suppressionsAfter,
            nextSuppressions: view.nextSuppressions,
            suppressionsListState: view.lists.suppressions,
            omittedSuppressions: view.data.overview.omitted?.suppressions ?? 0,
            records: view.data.records,
            checkingModels: false,
          });
          const historySection = sections.find((s) => s.key === "history")!;
          expect(
            historySection.data.filter((item) => item.kind === "history-suppression"),
          ).toHaveLength(2);
          expect(
            historySection.data.some((item) => item.kind === "history-show-older-suppressions"),
          ).toBe(false);
          expect(suppressionCalls).toBe(0);
        }

        // 2. Capable relay: lazy import-grants + capability-gated suppression paging + summary run detail fetch.
        {
          const suppressionQueries: Array<SuppressionsQuery> = [];
          const runId = DayDreamRunId.make("run-summary-1");
          const capable = yield* openPage({
            overviewExtra: {
              suppressions: [suppression("sup-1", 2)],
              omitted: { deletions: 0, suppressions: 1, runInputs: 1 },
              capabilities: { summary: true, suppressionPages: true },
              runs: [
                {
                  runId,
                  purpose: "day-dream",
                  dueKey: "manual:1",
                  state: { _tag: "published", publishedAt: 2 },
                  inputCount: 1,
                  joinedRequests: 0,
                },
              ],
            },
            onQuery: (query) => {
              if (query._tag === "run" && query.runId === runId) {
                return Effect.succeed(
                  decodeResult({
                    _tag: "run",
                    run: {
                      runId,
                      purpose: "day-dream",
                      dueKey: "manual:1",
                      state: { _tag: "published", publishedAt: 2 },
                      inputCount: 1,
                      joinedRequests: 0,
                      inputOutcomes: [
                        {
                          input: { sourceUnitId: "unit-big" },
                          outcome: "ineligible",
                          reason: "budget",
                          detail: "too-large",
                        },
                      ],
                    },
                  }),
                );
              }
              return null;
            },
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
                    : { _tag: "suppressions", suppressions: [suppression("sup-2", 1)], next: null },
                ),
              );
            },
          });

          // Default mount: zero import-grants and zero suppressions queries.
          expect(capable.relay.queries.some((q) => q._tag === "import-grants")).toBe(false);
          expect(suppressionQueries).toEqual([]);

          const initialView = capable.view();
          const initialPage = SharedContextPage.buildPage(
            initialView.data,
            pageContext,
            "all",
            initialView,
          );
          const collapsedSections = buildSharedContextSections({
            page: initialPage,
            requestedFilter: "all",
            filterFailure: null,
            loadingText: "Refreshing…",
            pageLoading: false,
            choosingDestinations: false,
            importsOpen: false,
            historyOpen: true,
            suppressionsOpen: false,
            suppressionPagesSupported: initialView.suppressionPagesSupported,
            suppressions: initialView.suppressions,
            suppressionsAfter: initialView.suppressionsAfter,
            nextSuppressions: initialView.nextSuppressions,
            suppressionsListState: initialView.lists.suppressions,
            omittedSuppressions: initialView.data.overview.omitted?.suppressions ?? 0,
            records: initialView.data.records,
            checkingModels: false,
          });
          // Imports disclosure starts collapsed (no grants rendered yet).
          const importsCollapsed = collapsedSections.find((s) => s.key === "imports")!;
          expect(importsCollapsed.data.some((item) => item.kind === "imports-disclosure")).toBe(
            true,
          );
          expect(importsCollapsed.data.some((item) => item.kind === "import-grant")).toBe(false);
          // History shows "Show older suppressions" control.
          const historyCollapsed = collapsedSections.find((s) => s.key === "history")!;
          expect(
            historyCollapsed.data.some((item) => item.kind === "history-show-older-suppressions"),
          ).toBe(true);

          // Expanding imports mounts imports: true and sends import-grants query.
          const withImportsAtom = capable.manager.pageAtom({
            records: true,
            imports: true,
            suppressions: false,
          });
          const unmountImports = capable.registry.mount(withImportsAtom);
          yield* Effect.addFinalizer(() => Effect.sync(unmountImports));
          yield* AtomRegistry.toStream(capable.registry, withImportsAtom).pipe(
            Stream.filter(
              (v) => v.kind === "ready" && !v.refreshing && v.lists.imports.kind === "loaded",
            ),
            Stream.runHead,
          );
          expect(capable.relay.queries.some((q) => q._tag === "import-grants")).toBe(true);

          // Expanding suppressions mounts suppressions: true and pages to older Undo.
          const withSuppressionsAtom = capable.manager.pageAtom({
            records: true,
            imports: true,
            suppressions: true,
          });
          const unmountSup = capable.registry.mount(withSuppressionsAtom);
          yield* Effect.addFinalizer(() => Effect.sync(unmountSup));
          const supPage1 = yield* AtomRegistry.toStream(
            capable.registry,
            withSuppressionsAtom,
          ).pipe(
            Stream.filter(
              (v): v is ReadyPageView =>
                v.kind === "ready" &&
                !v.refreshing &&
                v.lists.suppressions.kind === "loaded" &&
                v.nextSuppressions === "sup-1",
            ),
            Stream.runHead,
            Effect.flatMap(Effect.fromOption),
          );
          expect(
            buildSuppressionPaging(supPage1.suppressionsAfter, supPage1.nextSuppressions)?.next
              ?.after,
          ).toBe("sup-1");

          capable.manager.suppressionsPage(
            capable.registry,
            capable.session,
            SuppressionId.make("sup-1"),
          );
          const supPage2 = yield* AtomRegistry.toStream(
            capable.registry,
            withSuppressionsAtom,
          ).pipe(
            Stream.filter(
              (v): v is ReadyPageView =>
                v.kind === "ready" &&
                !v.refreshing &&
                v.suppressionsAfter === "sup-1" &&
                v.lists.suppressions.kind === "loaded",
            ),
            Stream.runHead,
            Effect.flatMap(Effect.fromOption),
          );
          const olderRows = buildSuppressionRows(supPage2.suppressions, supPage2.data.records);
          expect(olderRows).toHaveLength(1);
          expect(olderRows[0]?.key).toBe("sup-2");
          expect(olderRows[0]?.undo?.intent.kind).toBe("control");
          expect(suppressionQueries).toEqual([
            { _tag: "suppressions", after: null, limit: OVERVIEW_SUPPRESSION_LIMIT },
            {
              _tag: "suppressions",
              after: SuppressionId.make("sup-1"),
              afterChangedAt: 2,
              limit: OVERVIEW_SUPPRESSION_LIMIT,
            },
          ]);

          // Opening Day dream run details fetches full outcomes including too-large detail.
          const runRow = initialPage.dayDream.runs[0]!;
          yield* Effect.promise(() =>
            capable.runner.runRow(
              `day-dream:run:${runRow.key}`,
              runRow.outcomes.intent,
              initialView.data,
            ),
          );
          const step = capable.flow.getSnapshot().step;
          expect(step?.kind).toBe("review");
          if (step?.kind === "review") {
            expect(step.text).toContain("because it is larger than 64 KB");
          }
        }
      }).pipe(Effect.scoped),
  );

  it.effect(
    "[control:sco-s1-preview-witness-mobile] explicitly discloses preview.omitted.derived even across multi-page preview text",
    () =>
      Effect.gen(function* () {
        const longClaim = "M".repeat(9_000);
        const page = yield* openPage({
          onQuery: (query) => {
            if (query._tag === "deletion-preview") {
              return Effect.succeed(
                decodeResult({
                  _tag: "deletion-preview",
                  preview: {
                    scope: { _tag: "account-archive" },
                    unitCount: 4,
                    derived: [
                      { record: { recordId: "rec-long", revision: 1 }, outcome: "invalidated" },
                    ],
                    digest: "b".repeat(64),
                    omitted: { derived: 3 },
                  },
                }),
              );
            }
            if (query._tag === "record-ids") {
              return Effect.succeed(
                decodeResult({
                  _tag: "records",
                  records: [
                    {
                      recordId: "rec-long",
                      revision: 1,
                      changedAt: 1,
                      author: { _tag: "user", accountId: "account-a" },
                      body: {
                        _tag: "memory",
                        scope: { _tag: "personal" },
                        claim: longClaim,
                        basis: "owner-input",
                        evidence: [],
                      },
                    },
                  ],
                  next: null,
                }),
              );
            }
            return null;
          },
        });
        const view = page.view();
        yield* Effect.promise(() =>
          page.runner.runRow(
            "history:delete-archive",
            { kind: "delete", label: "Delete account archive", scope: { _tag: "account-archive" } },
            view.data,
          ),
        );
        const step = page.flow.getSnapshot().step;
        expect(step?.kind).toBe("review");
        if (step?.kind !== "review") throw new Error("expected review step");
        expect(SharedContextPanel.reviewTextPages(step.text).length).toBeGreaterThan(1);
        const extracted = extractPreviewOmittedNotice(step.text);
        expect(extracted.omittedNotice).toBe(
          "3 additional affected records are omitted from this preview and will also be affected.",
        );
        expect(extracted.body).not.toContain(extracted.omittedNotice!);
      }).pipe(Effect.scoped),
  );
});

describe("[control:sco-s1-browse-target-mobile] debounced target-fenced remote folder browse", () => {
  const envA = EnvironmentId.make("env-a");
  const envB = EnvironmentId.make("env-b");

  it("debounces by 250 ms and cancels env A when switching to env B before 250 ms", async () => {
    vi.useFakeTimers();
    try {
      const sent: Array<{ readonly environmentId: EnvironmentId; readonly partialPath: string }> =
        [];
      const controller = createFolderBrowseController(async ({ environmentId, partialPath }) => {
        sent.push({ environmentId, partialPath });
        return {
          ok: true,
          entries: [{ name: "repo", fullPath: `/${environmentId}/repo`, isGitRepo: true }],
        };
      });

      controller.open();
      controller.update(envA, "~/");
      vi.advanceTimersByTime(100);
      controller.update(envA, "~/work");
      vi.advanceTimersByTime(FOLDER_BROWSE_DEBOUNCE_MS - 1);
      expect(sent).toEqual([]);

      // Switch to envB before 250 ms elapses -> envA timer cancelled, never sent.
      controller.update(envB, "~/work");
      vi.advanceTimersByTime(FOLDER_BROWSE_DEBOUNCE_MS - 1);
      expect(sent).toEqual([]);

      vi.advanceTimersByTime(1);
      await Promise.resolve();
      expect(sent).toEqual([{ environmentId: envB, partialPath: "~/work" }]);
      expect(controller.getSnapshot().entries.map((entry) => entry.fullPath)).toEqual([
        "/env-b/repo",
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("drops stale replies after switching environments post-send and after dismiss/reopen", async () => {
    vi.useFakeTimers();
    try {
      const inflight: Array<{
        readonly environmentId: EnvironmentId;
        readonly partialPath: string;
        readonly signal: AbortSignal;
        readonly resolve: (value: {
          readonly ok: true;
          readonly entries: ReadonlyArray<{
            readonly name: string;
            readonly fullPath: string;
            readonly isGitRepo: boolean;
          }>;
        }) => void;
      }> = [];
      const controller = createFolderBrowseController(
        ({ environmentId, partialPath, signal }) =>
          new Promise((resolve) => {
            inflight.push({ environmentId, partialPath, signal, resolve });
          }),
      );

      controller.open();
      controller.update(envA, "~/a");
      vi.advanceTimersByTime(FOLDER_BROWSE_DEBOUNCE_MS);
      expect(inflight).toHaveLength(1);
      const firstRequest = inflight[0]!;

      // Switch to envB after envA RPC is already in flight.
      controller.update(envB, "~/a");
      expect(firstRequest.signal.aborted).toBe(true);

      // Even if envA's reply arrives late ignoring abort, it MUST be dropped.
      firstRequest.resolve({
        ok: true,
        entries: [{ name: "secret-a", fullPath: "/env-a/secret-a", isGitRepo: false }],
      });
      await Promise.resolve();
      expect(controller.getSnapshot().entries).toEqual([]);

      // envB sends after 250 ms.
      vi.advanceTimersByTime(FOLDER_BROWSE_DEBOUNCE_MS);
      expect(inflight).toHaveLength(2);
      const secondRequest = inflight[1]!;

      // Dismiss and reopen before envB replies -> session fence drops envB's stale reply too.
      controller.dismiss();
      expect(secondRequest.signal.aborted).toBe(true);
      controller.open();
      controller.update(envB, "~/a");
      secondRequest.resolve({
        ok: true,
        entries: [{ name: "stale-b", fullPath: "/env-b/stale-b", isGitRepo: false }],
      });
      await Promise.resolve();
      expect(controller.getSnapshot().entries).toEqual([]);

      // Dismiss before 250 ms cancels pending timer cleanly.
      controller.dismiss();
      vi.advanceTimersByTime(FOLDER_BROWSE_DEBOUNCE_MS);
      expect(inflight).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("mobile performance helpers and parity invariants", () => {
  it("uses scalar EnvironmentSetKey in Atom.family so equivalent unsorted/cloned arrays share one atom", () => {
    const envA = EnvironmentId.make("env-a");
    const envB = EnvironmentId.make("env-b");
    let builds = 0;
    const family = createEnvironmentSetAtomFamily((ids) => {
      builds += 1;
      return Atom.make(ids);
    });

    const first = family([envB, envA]);
    const second = family([envA, envB]);
    const third = family([envA, envB, envA]);
    const empty1 = family([]);
    const empty2 = family([]);

    expect(second).toBe(first);
    expect(third).toBe(first);
    expect(empty2).toBe(empty1);
    expect(builds).toBe(2);
  });

  it("memoizes Page across unrelated workspace thread ticks using createPageCache + threadIndex", () => {
    const envA = EnvironmentId.make("env-a");
    const projA = ProjectId.make("proj-a");
    const threadA = ThreadId.make("thread-a");
    const builder = createSharedContextPageBuilder();
    const overview = makeOverview(0);
    if (overview._tag !== "overview") throw new Error("expected overview");
    const data = overviewOnlyAccountData(overview.overview);
    const lists: SharedContextPage.PageLists = {
      recordsAfter: null,
      importsAfter: null,
      lists: { records: { kind: "loaded" }, imports: { kind: "loaded" } },
    };
    const common = {
      data,
      environments: [
        {
          environmentId: envA,
          name: "Mac",
          connected: true,
          canWriteSettings: true,
          canReadFiles: true,
        },
      ],
      projects: [{ environmentId: envA, localProjectId: projA, name: "cocode", path: "/repo" }],
      scheduledTasks: [],
      checks: new Map(),
      checkTimes: {
        overviewLoadedAt: DateTime.makeUnsafe("2026-11-14T10:00:00.000Z"),
        checkedAt: new Map(),
      },
      failed: new Map(),
      formatTime: DateTime.formatIso,
      filter: "all" as const,
      lists,
    };

    const page1 = builder.build({
      ...common,
      threads: [{ environmentId: envA, id: threadA, title: "Fix", projectId: projA }],
    });
    const page2 = builder.build({
      ...common,
      threads: [{ environmentId: envA, id: threadA, title: "Fix", projectId: projA }],
    });

    expect(page2).toBe(page1);

    const sectionCache = createSharedContextSectionCache();
    const sectionArgs = {
      page: page1,
      requestedFilter: "all" as const,
      filterFailure: null,
      loadingText: "Refreshing…",
      pageLoading: false,
      choosingDestinations: false,
      importsOpen: false,
      historyOpen: false,
      suppressionsOpen: false,
      suppressionPagesSupported: false,
      suppressions: [],
      suppressionsAfter: null,
      nextSuppressions: null,
      suppressionsListState: { kind: "loaded" as const },
      omittedSuppressions: 0,
      records: [],
      checkingModels: false,
    };
    const sections1 = sectionCache.build(sectionArgs);
    const sections2 = sectionCache.build({ ...sectionArgs, page: page2 });
    expect(sections2).toBe(sections1);
  });

  it.effect(
    "accountAtom issues overview-only queries with zero records, import-grants, or suppressions queries",
    () =>
      Effect.gen(function* () {
        const registry = AtomRegistry.make();
        yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));
        const relay = fakeRelay();
        const manager = SharedContextAccount.createSharedContextAccountManager(
          Atom.runtime(
            Layer.mergeAll(
              Layer.succeed(ManagedRelay.ManagedRelayClient, relay.client),
              Layer.succeed(Clock.Clock, yield* Clock.Clock),
              Layer.succeed(
                SecureRandom.SecureRandom,
                SecureRandom.make((size) => new Uint8Array(size)),
              ),
            ),
          ),
        );
        const session = createManagedRelaySession({
          accountId: "account-a",
          readClerkToken: async () => userToken("account-a"),
        });
        registry.set(managedRelaySessionAtom, session);
        const unmount = registry.mount(manager.accountAtom);
        yield* Effect.addFinalizer(() => Effect.sync(unmount));
        yield* AtomRegistry.toStream(registry, manager.accountAtom).pipe(
          Stream.filter((v) => v.kind === "ready" && !v.refreshing),
          Stream.runHead,
        );
        expect(relay.queries.map((q) => q._tag)).toEqual(["overview"]);
      }).pipe(Effect.scoped),
  );

  it("has zero deprecated W2 shims or useSharedContextEnvironments([]) anywhere in apps/mobile/src", () => {
    const mobileSrcRoot = NodePath.resolve(
      NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
      "../../..",
    );
    const files: Array<string> = [];
    const walk = (dir: string) => {
      for (const entry of NodeFS.readdirSync(dir, { withFileTypes: true })) {
        const full = NodePath.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (
          /\.(ts|tsx)$/.test(entry.name) &&
          !entry.name.endsWith(".test.ts") &&
          !entry.name.endsWith(".test.tsx")
        ) {
          files.push(full);
        }
      }
    };
    walk(mobileSrcRoot);

    const violations: Array<string> = [];
    for (const file of files) {
      const source = NodeFS.readFileSync(file, "utf8");
      const rel = NodePath.relative(mobileSrcRoot, file);
      if (/\buseSharedContextEnvironments\(\s*\[\s*\]\s*\)/.test(source)) {
        violations.push(`${rel}: useSharedContextEnvironments([])`);
      }
      if (/sharedContextAccount\.(viewAtom|currentOverviewAtom|filterRecords)\b/.test(source)) {
        violations.push(`${rel}: deprecated sharedContextAccount shim`);
      }
      if (/\bcurrentOverviewAtom\b/.test(source)) {
        violations.push(`${rel}: currentOverviewAtom`);
      }
      if (/\bfilterRecords\b/.test(source)) {
        violations.push(`${rel}: filterRecords`);
      }
      if (/\bviewAtom\b/.test(source)) {
        violations.push(`${rel}: viewAtom`);
      }
    }
    expect(violations).toEqual([]);

    // In-context controls, palette, and global flow host MUST read accountAtom ONLY (never pageAtom or viewAtom).
    const overviewOnlyFiles = [
      "features/settings/SharedContextDestinationControl.tsx",
      "features/settings/sharedContext/SharedContextThreadSection.tsx",
      "features/settings/sharedContext/SharedContextProjectSection.tsx",
      "features/settings/sharedContext/SharedContextEnvironmentSection.tsx",
      "features/settings/sharedContext/SharedContextGlobalFlowHost.tsx",
      "features/keyboard/CommandPalette.tsx",
    ];
    for (const rel of overviewOnlyFiles) {
      const source = NodeFS.readFileSync(NodePath.join(mobileSrcRoot, rel), "utf8");
      expect(source, rel).toContain("sharedContextAccount.accountAtom");
      expect(source, rel).not.toContain("pageAtom");
      expect(source, rel).not.toContain("viewAtom");
    }

    // SettingsSharedContextRouteScreen must use SectionList, 3-view SegmentedControl (role="tab"),
    // focus handoff, revalidate on focus, and zero route-param view state (ADR 0007).
    const routeScreen = NodeFS.readFileSync(
      NodePath.join(mobileSrcRoot, "features/settings/SettingsSharedContextRouteScreen.tsx"),
      "utf8",
    );
    expect(routeScreen).toContain("SectionList");
    expect(routeScreen).toContain("SegmentedControl");
    expect(routeScreen).toContain('role="tab"');
    expect(routeScreen).toContain("SharedContextPage.consumeFocus");
    expect(routeScreen).toContain("sharedContextAccount.revalidate");
    expect(routeScreen).not.toContain("useRoute");
    expect(routeScreen).not.toContain("route.params");

    // Zero work-scope "Task" copy in sharedContext/ (Scheduled task remains intact).
    const sharedContextDir = NodePath.join(mobileSrcRoot, "features/settings/sharedContext");
    for (const entry of NodeFS.readdirSync(sharedContextDir, { withFileTypes: true })) {
      if (
        !entry.isFile() ||
        !/\.(ts|tsx)$/.test(entry.name) ||
        entry.name.endsWith(".test.ts") ||
        entry.name.endsWith(".test.tsx")
      ) {
        continue;
      }
      const source = NodeFS.readFileSync(NodePath.join(sharedContextDir, entry.name), "utf8");
      expect(source, entry.name).not.toMatch(/["'`][^"'`]*\bTask:[^"'`]*["'`]/);
      expect(source, entry.name).not.toMatch(/["'`]\s*(?:Choose|Clear)\s+task\b/i);
    }
  });

  it("[control:sco-s2-focus-handoff-mobile] filters 3 views strictly, enforces one-shot/superseded/cancelled/session-scoped focus handoff, and gates project rename by capability", () => {
    const envA = EnvironmentId.make("env-a");
    const projA = ProjectId.make("proj-a");
    const builder = createSharedContextPageBuilder();
    const sectionCache = createSharedContextSectionCache();
    const lists: SharedContextPage.PageLists = {
      recordsAfter: null,
      importsAfter: null,
      lists: { records: { kind: "loaded" }, imports: { kind: "loaded" } },
    };
    const overviewWithRename = makeOverview(0, {
      capabilities: { summary: true, suppressionPages: true, renameSharedProject: true },
      sharedProjects: [{ sharedProjectId: "sp-1", name: "CoCode", revision: 2, changedAt: 2 }],
    });
    if (overviewWithRename._tag !== "overview") throw new Error("expected overview");
    const baseBuilderInput = {
      data: overviewOnlyAccountData(overviewWithRename.overview),
      environments: [
        {
          environmentId: envA,
          name: "Mac",
          connected: true,
          canWriteSettings: true,
          canReadFiles: true,
        },
      ],
      projects: [{ environmentId: envA, localProjectId: projA, name: "cocode", path: "/repo" }],
      threads: [],
      scheduledTasks: [],
      checks: new Map(),
      checkTimes: {
        overviewLoadedAt: DateTime.makeUnsafe("2026-11-30T10:00:00.000Z"),
        checkedAt: new Map(),
      },
      failed: new Map(),
      formatTime: DateTime.formatIso,
      filter: "all" as const,
      lists,
    };
    const baseSectionArgs = {
      requestedFilter: "all" as const,
      filterFailure: null,
      loadingText: "Refreshing…",
      pageLoading: false,
      choosingDestinations: false,
      importsOpen: false,
      historyOpen: false,
      suppressionsOpen: false,
      suppressionPagesSupported: true,
      suppressions: [],
      suppressionsAfter: null,
      nextSuppressions: null,
      suppressionsListState: { kind: "loaded" as const },
      omittedSuppressions: 0,
      records: [],
      checkingModels: false,
    };

    const overviewModel = builder.buildView({ ...baseBuilderInput, view: "overview" });
    const overviewSections = sectionCache.build({ ...baseSectionArgs, body: overviewModel.body });
    expect(overviewSections.map((section) => section.key)).toEqual([
      "summary",
      "attention",
      "records",
    ]);
    expect(overviewSections.map((section) => section.isFirst)).toEqual([true, false, false]);
    expect(overviewModel.tabs.map((tab) => tab.title)).toEqual([
      "Overview and memories",
      "Sources and Day dream",
      "Devices and sync",
    ]);

    const sourcesModel = builder.buildView({ ...baseBuilderInput, view: "sources" });
    const sourcesSections = sectionCache.build({ ...baseSectionArgs, body: sourcesModel.body });
    expect(sourcesSections.map((section) => section.key)).toEqual([
      "projects",
      "imports",
      "dayDream",
    ]);
    expect(sourcesSections.map((section) => section.isFirst)).toEqual([true, false, false]);
    const projectItem = sourcesSections[0]?.data.find((item) => item.kind === "project-row");
    expect(
      projectItem?.kind === "project-row" ? projectItem.project.rename?.intent.label : null,
    ).toBe("Rename project");

    const devicesModel = builder.buildView({ ...baseBuilderInput, view: "devices" });
    const devicesSections = sectionCache.build({ ...baseSectionArgs, body: devicesModel.body });
    expect(devicesSections.map((section) => section.key)).toEqual([
      "environments",
      "destinations",
      "history",
    ]);
    expect(devicesSections.map((section) => section.isFirst)).toEqual([true, false, false]);

    // Memoization holds across repeat buildView calls for the active view.
    const devicesModelAgain = builder.buildView({ ...baseBuilderInput, view: "devices" });
    expect(devicesModelAgain).toBe(devicesModel);
    expect(sectionCache.build({ ...baseSectionArgs, body: devicesModelAgain.body })).toBe(
      devicesSections,
    );

    // Focus handoff: superseded, cancelled, cross-session, one-shot, and live subscriber notification.
    const sessionA = createManagedRelaySession({
      accountId: "account-a",
      readClerkToken: async () => null,
    });
    const sessionB = createManagedRelaySession({
      accountId: "account-b",
      readClerkToken: async () => null,
    });
    const keyA = sharedContextSessionKey(sessionA);
    const keyB = sharedContextSessionKey(sessionB);
    expect(keyA).not.toBeNull();
    expect(keyB).not.toBe(keyA);

    SharedContextPage.clearFocus();
    let notified = 0;
    const unsubscribe = subscribeSharedContextFocus(() => {
      notified += 1;
    });
    requestSharedContextFocus({ view: "sources", section: "projects", sessionKey: keyA });
    requestSharedContextFocus({ view: "devices", section: "history", sessionKey: keyA });
    expect(notified).toBe(2);
    unsubscribe();

    // Cross-account consumption discards stale focus for keyA.
    expect(consumeSharedContextFocus(INITIAL_FOCUS_HANDOFF_STATE, keyB)).toBe(
      INITIAL_FOCUS_HANDOFF_STATE,
    );
    expect(consumeSharedContextFocus(INITIAL_FOCUS_HANDOFF_STATE, keyA)).toBe(
      INITIAL_FOCUS_HANDOFF_STATE,
    );

    // Cancelled focus clears cleanly.
    requestSharedContextFocus({ view: "sources", section: "dayDream", sessionKey: keyA });
    SharedContextPage.clearFocus();
    expect(consumeSharedContextFocus(INITIAL_FOCUS_HANDOFF_STATE, keyA)).toBe(
      INITIAL_FOCUS_HANDOFF_STATE,
    );

    // Matching session consumes once, then subsequent consumes are no-ops.
    requestSharedContextFocus({ view: "sources", section: "dayDream", sessionKey: keyA });
    const consumed = consumeSharedContextFocus(INITIAL_FOCUS_HANDOFF_STATE, keyA);
    expect(consumed).toEqual({
      activeView: "sources",
      pendingSection: "dayDream",
      focusSequence: 1,
    });
    expect(consumeSharedContextFocus(consumed, keyA)).toBe(consumed);
  });

  it.effect(
    "[control:sco-s2-focus-handoff-mobile-lazy] mounts lazy list queries strictly per active 3-view tab",
    () =>
      Effect.gen(function* () {
        let suppressionCalls = 0;
        const page = yield* openPage({
          overviewExtra: {
            capabilities: { summary: true, suppressionPages: true },
            omitted: { deletions: 0, suppressions: 1, runInputs: 0 },
          },
          pageOptions: { records: true, imports: false, suppressions: false },
          querySuppressions: () => {
            suppressionCalls += 1;
            return Effect.succeed(
              decodeSuppressionsResult({ _tag: "suppressions", suppressions: [], next: null }),
            );
          },
        });

        // Overview tab: records only (0 import-grants, 0 suppressions).
        expect(page.relay.queries.map((q) => q._tag).toSorted()).toEqual(["overview", "records"]);
        expect(suppressionCalls).toBe(0);

        // Switching to Sources tab mounts imports: true lazily (0 suppressions).
        const sourcesAtom = page.manager.pageAtom({
          records: false,
          imports: true,
          suppressions: false,
        });
        const unmountSources = page.registry.mount(sourcesAtom);
        yield* Effect.addFinalizer(() => Effect.sync(unmountSources));
        yield* AtomRegistry.toStream(page.registry, sourcesAtom).pipe(
          Stream.filter(
            (v) => v.kind === "ready" && !v.refreshing && v.lists.imports.kind === "loaded",
          ),
          Stream.runHead,
        );
        expect(page.relay.queries.some((q) => q._tag === "import-grants")).toBe(true);
        expect(suppressionCalls).toBe(0);

        // Switching to Devices tab with suppressions closed issues 0 suppressions queries.
        const devicesClosedAtom = page.manager.pageAtom({
          records: false,
          imports: false,
          suppressions: false,
        });
        const unmountDevicesClosed = page.registry.mount(devicesClosedAtom);
        yield* Effect.addFinalizer(() => Effect.sync(unmountDevicesClosed));
        expect(suppressionCalls).toBe(0);

        // Opening "Show older suppressions" mounts suppressions: true and queries suppressions.
        const devicesOpenAtom = page.manager.pageAtom({
          records: false,
          imports: false,
          suppressions: true,
        });
        const unmountDevicesOpen = page.registry.mount(devicesOpenAtom);
        yield* Effect.addFinalizer(() => Effect.sync(unmountDevicesOpen));
        yield* AtomRegistry.toStream(page.registry, devicesOpenAtom).pipe(
          Stream.filter(
            (v) => v.kind === "ready" && !v.refreshing && v.lists.suppressions.kind === "loaded",
          ),
          Stream.runHead,
        );
        expect(suppressionCalls).toBe(1);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "[control:b02-batch-mobile] maps right swipe to modal-free accept, left swipe to dismiss/reject, keeps Keep current on row buttons, scopes Select all to loaded rows, and enforces MOBILE_LOCK_POLICY = every-flow-row",
    () =>
      Effect.gen(function* () {
        expect(MOBILE_LOCK_POLICY).toBe("every-flow-row");

        const receipts: Array<ControlReceipt> = [];
        const page = yield* openPage({
          overviewExtra: {
            capabilities: { summary: true, batchControl: true },
            reviewItems: 1,
            pendingRequests: [
              {
                requestId: "req-direct",
                environmentId: "env-a",
                proposer: { _tag: "routine", runId: "run-1" },
                state: "pending",
                changedAt: 2,
                command: { _tag: "set-storage-limit", limitBytes: 10_000_000 },
              },
              {
                requestId: "req-destructive",
                environmentId: "env-a",
                proposer: { _tag: "routine", runId: "run-1" },
                state: "pending",
                changedAt: 2,
                command: {
                  _tag: "delete-scope",
                  scope: { _tag: "account-archive" },
                  previewDigest: "a".repeat(64),
                },
              },
            ],
          },
          onQuery: (query) =>
            query._tag === "records"
              ? Effect.succeed(
                  decodeResult({
                    _tag: "records",
                    records: [
                      {
                        recordId: "rev-contested",
                        revision: 1,
                        changedAt: 1,
                        author: { _tag: "routine", runId: "run-1", claimEpoch: 1 },
                        body: {
                          _tag: "review-item",
                          reason: "correction-dispute",
                          scope: { _tag: "personal" },
                          candidate: "Use vp run check:changed",
                          sources: [],
                          contests: { recordId: "mem-1", revision: 1 },
                        },
                      },
                      {
                        recordId: "mem-1",
                        revision: 1,
                        changedAt: 1,
                        author: { _tag: "routine", runId: "run-1", claimEpoch: 1 },
                        body: {
                          _tag: "memory",
                          scope: { _tag: "personal" },
                          claim: "Existing memory",
                          basis: "owner-input",
                          evidence: [],
                        },
                      },
                    ],
                    next: null,
                  }),
                )
              : null,
          onControl: (input) =>
            Effect.succeed(
              decodeReceipt({
                actor: "account-a",
                accountRevision: 2,
                outcome:
                  input.command._tag === "batch-control"
                    ? {
                        _tag: "batch",
                        items: input.command.items.map(() => ({
                          _tag: "applied" as const,
                          refs: [{ _tag: "record" as const, recordId: "rev-contested" }],
                        })),
                      }
                    : { _tag: "applied", refs: [{ _tag: "record", recordId: "rev-contested" }] },
              }),
            ),
        });

        const view = page.view();
        const builder = createSharedContextPageBuilder();
        const model = builder.buildView({
          view: "overview",
          data: view.data,
          environments: [],
          projects: [],
          threads: [],
          scheduledTasks: [],
          checks: new Map(),
          checkTimes: { overviewLoadedAt: view.checkedAt, checkedAt: new Map() },
          failed: new Map(),
          formatTime: () => "10:00",
          filter: "review",
          lists: view,
        });
        if (model.body.view !== "overview") throw new Error("Expected overview body");

        const reviewRow = model.body.records.rows[0];
        if (reviewRow === undefined) throw new Error("Expected review row");

        const activeSwipe = mobileRecordSwipe(reviewRow, false, false);
        expect(activeSwipe?.accept.intent).toMatchObject({
          kind: "control",
          command: { _tag: "resolve-review", resolution: "accept-candidate" },
        });
        expect(
          activeSwipe?.accept.intent.kind === "control"
            ? activeSwipe.accept.intent.confirmation
            : "unexpected",
        ).toBeUndefined();
        expect(activeSwipe?.dismiss.intent).toMatchObject({
          kind: "control",
          command: { _tag: "resolve-review", resolution: "dismiss" },
        });
        expect(reviewRow.decisions.map((d) => d.intent.label)).toEqual([
          "Accept",
          "Keep current",
          "Dismiss",
        ]);
        expect(mobileRecordSwipe(reviewRow, true, false)).toBeNull();
        expect(mobileRecordSwipe(reviewRow, false, true)).toBeNull();

        const directReq = model.body.attention.requests.find((r) => r.key === "req-direct");
        const destructiveReq = model.body.attention.requests.find(
          (r) => r.key === "req-destructive",
        );
        if (directReq === undefined || destructiveReq === undefined) {
          throw new Error("Expected both request rows");
        }
        expect(mobileRequestSwipe(directReq, false, false)?.approve?.intent).toMatchObject({
          kind: "control",
          command: { _tag: "decide-control-request", requestId: "req-direct", decision: "accept" },
        });
        expect(mobileRequestSwipe(destructiveReq, false, false)?.approve).toBeNull();
        expect(mobileRequestSwipe(destructiveReq, false, false)?.reject.intent).toMatchObject({
          kind: "control",
          command: {
            _tag: "decide-control-request",
            requestId: "req-destructive",
            decision: "reject",
          },
        });

        const selectableRecords = SharedContextBatch.selectableRecordIds(view.data, "review");
        const selectedRecords = SharedContextBatch.selectAllLoaded(selectableRecords);
        expect(selectedRecords.size).toBe(1);
        expect(selectedRecords.size).toBeLessThanOrEqual(BATCH_CONTROL_ITEM_LIMIT);
        const recordActions = SharedContextBatch.recordBatchActions(view.data, selectedRecords);
        const downgradedPending: SharedContextAccount.PendingBatchEntry = {
          accountId: "account-a",
          relayOrigin: "https://relay.example.com",
          idempotencyKey: IdempotencyKey.make("batch-downgraded-1"),
          payloadKey: "payload-1",
          command: {
            _tag: "batch-control",
            items: [
              {
                _tag: "resolve-review",
                reviewItem: {
                  recordId: RecordId.make("rev-contested"),
                  revision: RecordRevision.make(1),
                },
                resolution: "dismiss",
              },
            ],
          },
          ambiguous: true,
          unresolvedDowngrade: true,
        };
        const sectionBase = {
          body: model.body,
          requestedFilter: "review" as const,
          filterFailure: null,
          loadingText: "Refreshing…",
          pageLoading: false,
          choosingDestinations: false,
          importsOpen: false,
          historyOpen: false,
          suppressionsOpen: false,
          suppressionPagesSupported: false,
          suppressions: [],
          suppressionsAfter: null,
          nextSuppressions: null,
          suppressionsListState: { kind: "loaded" as const },
          omittedSuppressions: 0,
          records: view.data.records,
          checkingModels: false,
          pendingBatches: [downgradedPending],
          attentionBatch: {
            selecting: true,
            selectableCount: 2,
            selectedCount: 2,
            actions: SharedContextBatch.requestBatchActions(
              view.data,
              new Set([
                ControlRequestId.make("req-direct"),
                ControlRequestId.make("req-destructive"),
              ]),
            ).actions,
            note: SharedContextBatch.requestBatchActions(
              view.data,
              new Set([
                ControlRequestId.make("req-direct"),
                ControlRequestId.make("req-destructive"),
              ]),
            ).destructiveNote,
          },
          recordsBatch: {
            selecting: true,
            selectableCount: selectableRecords.length,
            selectedCount: selectedRecords.size,
            actions: recordActions,
          },
        };
        const sections = buildSharedContextSections({ ...sectionBase, batchEnabled: true });
        const recordsSection = sections.find((section) => section.key === "records");
        expect(recordsSection?.data.some((item) => item.kind === "records-batch-bar")).toBe(true);
        const upgradedPendingItem = recordsSection?.data.find(
          (item) => item.kind === "pending-batch",
        );
        expect(upgradedPendingItem?.kind === "pending-batch" && upgradedPendingItem.canRetry).toBe(
          true,
        );
        const downgradedSections = buildSharedContextSections({
          ...sectionBase,
          batchEnabled: false,
        });
        const downgradedPendingItem = downgradedSections
          .find((section) => section.key === "records")
          ?.data.find((item) => item.kind === "pending-batch");
        expect(
          downgradedPendingItem?.kind === "pending-batch" && downgradedPendingItem.canRetry,
        ).toBe(false);
        const attentionSection = sections.find((section) => section.key === "attention");
        expect(attentionSection?.data.some((item) => item.kind === "attention-batch-bar")).toBe(
          true,
        );

        const lockedBusy: SharedContextAccountCache.BusyState = {
          inFlight: { kind: "row", key: "records:batch" },
          reloading: new Set(),
        };
        const { controls } = pageControls({
          active: null,
          busy: lockedBusy,
          flow: { pending: false, step: null },
          run: () => undefined,
        });
        expect(rowControls(controls, "records:rev-contested").disabled).toBe(true);
        expect(rowControls(controls, "attention:batch").disabled).toBe(true);

        const runner = createMobileFlowRunner({
          registry: page.registry,
          manager: page.manager,
          session: page.session,
          now: DateTime.nowUnsafe,
          status: () => Promise.reject(new Error("unused")),
          removeHeld: () => Promise.reject(new Error("unused")),
          enqueue: () => Promise.reject(new Error("unused")),
          onReceipt: (_cmd, receipt) => {
            receipts.push(receipt);
          },
        });
        const dismissAction = recordActions.find((action) => action.key === "dismiss");
        if (dismissAction === undefined) throw new Error("Expected dismiss batch action");
        yield* Effect.promise(() =>
          runner.runRow("records:batch", dismissAction.intent, view.data),
        );
        expect(receipts).toHaveLength(1);
        expect(receipts[0]?.outcome._tag).toBe("batch");
        if (dismissAction.intent.kind === "control" && receipts[0] !== undefined) {
          expect([
            ...SharedContextBatch.reconcileSelectionAfterReceipt(
              new Set([RecordId.make("rev-contested")]),
              dismissAction.itemKeys,
              dismissAction.intent.command,
              receipts[0],
            ),
          ]).toEqual([]);
        }
      }).pipe(Effect.scoped),
  );
});
