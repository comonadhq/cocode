import { describe, expect, it } from "@effect/vitest";
import {
  ManagedRelay,
  SharedContextAccount,
  SharedContextFlow,
  SharedContextPage,
  SharedContextPanel,
  createManagedRelaySession,
  managedRelaySessionAtom,
} from "@cocode/client-runtime/relay";
import { runAtomCommand } from "@cocode/client-runtime/state/runtime";
import {
  AccountQueryResult,
  ControlReceipt,
  UserControlCommand,
} from "@cocode/contracts/sharedContext";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SecureRandom from "effect/crypto/SecureRandom";
import { Atom, AtomRegistry } from "effect/reactivity";

import { filterStatus, pageControls, rowControls, type ActiveRow } from "./screenState";

type ReadyView = Extract<SharedContextAccount.SharedContextAccountView, { readonly kind: "ready" }>;

const userToken = (sub: string) => {
  const encode = (value: unknown) =>
    btoa(JSON.stringify(value)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
  return `${encode({ alg: "ES256", typ: "JWT" })}.${encode({ sub, role: "authenticated", aud: "authenticated" })}.c2lnbmF0dXJl`;
};

const decodeResult = Schema.decodeSync(AccountQueryResult);
const overview = (reviewItems: number) =>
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
      reviewItems,
      usage: { storedBytes: 1, limitBytes: 26_214_400, state: "ok" },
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
const decodeCommand = Schema.decodeSync(UserControlCommand);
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
const applied = Schema.decodeSync(ControlReceipt)({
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
    pass: (): Effect.Effect<void, ManagedRelay.ManagedRelaySharedContextError> => {
      const current = held;
      if (failing) return Effect.fail(unreachable);
      return current === null ? Effect.void : Effect.promise(() => current.promise);
    },
  };
};

const fakeRelay = () => {
  let reviews = ["review-a", "review-b"];
  const overviewGate = gate();
  const recordsGate = gate();
  const controlGate = gate();
  const client = ManagedRelay.ManagedRelayClient.of({
    relayUrl: "https://relay.example.test",
    sharedContextQuery: ({ query }) => {
      switch (query._tag) {
        case "overview":
          return overviewGate.pass().pipe(Effect.map(() => overview(reviews.length)));
        case "records":
          return recordsGate.pass().pipe(Effect.map(() => reviewItems(reviews)));
        case "import-grants":
          return Effect.succeed(noGrants);
        default:
          return Effect.die("unused");
      }
    },
    sharedContextControl: ({ command }) =>
      controlGate.pass().pipe(
        Effect.map(() => {
          if (command._tag === "resolve-review")
            reviews = reviews.filter((id) => id !== command.reviewItem.recordId);
          return applied;
        }),
      ),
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
  return { client, overview: overviewGate, records: recordsGate, control: controlGate };
};

const openPage = Effect.gen(function* () {
  const registry = AtomRegistry.make();
  yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));
  const relay = fakeRelay();
  const manager = SharedContextAccount.createSharedContextAccountManager(
    Atom.runtime(
      Layer.mergeAll(
        Layer.succeed(ManagedRelay.ManagedRelayClient, relay.client),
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
  const unmount = registry.subscribe(manager.viewAtom, () => {}, { immediate: true });
  yield* Effect.addFinalizer(() => Effect.sync(unmount));
  const view = () => {
    const current = registry.get(manager.viewAtom);
    if (current.kind !== "ready") throw new Error(`The page is ${current.kind}`);
    return current;
  };
  const until = (done: (current: ReadyView) => boolean) =>
    AtomRegistry.toStream(registry, manager.viewAtom).pipe(
      Stream.filter((current) => current.kind === "ready" && done(current)),
      Stream.runHead,
    );
  const loaded = until((current) => !current.refreshing);
  yield* loaded;
  const flow = SharedContextFlow.createFlow({
    isCurrent: () => true,
    now: DateTime.nowUnsafe,
    control: (command) =>
      runAtomCommand(registry, manager.control, { session, command }, { reportFailure: false }),
    query: (query) =>
      runAtomCommand(registry, manager.query, { session, query }, { reportFailure: false }),
    status: () => Promise.reject(new Error("unused")),
    removeHeld: () => Promise.reject(new Error("unused")),
    enqueue: () => Promise.reject(new Error("unused")),
  });
  let active: ActiveRow | null = null;
  let running = Promise.resolve();
  const controls = () => {
    const current = view();
    const next = pageControls({
      active,
      flow: flow.getSnapshot(),
      refreshing: current.refreshing,
      run: (row) => {
        active = row;
        running = flow.run(row.intent, current.data);
      },
    });
    active = next.active;
    return next.controls;
  };
  return {
    relay,
    loaded,
    filterFailed: until((current) => !current.refreshing && current.refreshError !== null),
    filter: (filter: SharedContextPage.RecordFilter) =>
      manager.filterRecords(registry, session, SharedContextPage.RECORD_FILTERS[filter].kinds),
    flow,
    view,
    controls,
    row: (key: string) => rowControls(controls(), key),
    running: () => running,
    confirmOpenStep: () => {
      const step = flow.getSnapshot().step;
      if (step?.kind === "confirm") running = flow.run(step.confirm, view().data);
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

type Page = Effect.Success<typeof openPage>;

describe("shared context screen controls", () => {
  it.effect(
    "[control:sc-ios-row-lock] disables the flow controls of every row while one row's call runs",
    () =>
      Effect.gen(function* () {
        const page = yield* openPage;
        page.relay.control.hold();
        page.row("records:review-a").onIntent(accept("review-a"));
        const during = ["records:review-a", "records:review-b"].map((key) => shown(page.row(key)));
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
        const page = yield* openPage;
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
        const page = yield* openPage;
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
});
