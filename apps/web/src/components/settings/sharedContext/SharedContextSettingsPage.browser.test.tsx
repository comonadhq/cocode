import {
  AVAILABLE_CONNECTION_STATE,
  PrimaryConnectionTarget,
  type ConnectionCatalogEntry,
} from "@cocode/client-runtime/connection";
import {
  ManagedRelay,
  SharedContextAccount,
  SharedContextAccountCache,
  SharedContextPage,
  createManagedRelaySession,
  managedRelaySessionAtom,
  type SharedContextFlow,
} from "@cocode/client-runtime/relay";
import type { EnvironmentProject } from "@cocode/client-runtime/state/models";
import {
  AuthFilesystemReadScope,
  AuthSettingsWriteScope,
  AuthStandardClientScopes,
} from "@cocode/contracts/auth";
import { EnvironmentId, ProjectId, ScheduledTaskId } from "@cocode/contracts/baseSchemas";
import { ServerConfig } from "@cocode/contracts/server";
import {
  AccountOverview,
  AccountQueryResult,
  ControlReceipt,
  ImportGrantId,
  SharedRecord,
  SharedRecordKind,
  type ExposureTarget,
} from "@cocode/contracts/sharedContext";
import {
  SharedContextEnvironmentError,
  SharedContextPreviewResult,
  SharedContextStatusResult,
} from "@cocode/contracts/sharedContextRpc";
import { RegistryContext } from "@effect/atom-react";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it, vi } from "vite-plus/test";
import { type Locator, page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

vi.stubEnv("VITE_COCODE_RELAY_URL", "https://relay.example.test");

const [
  { render },
  { sharedContextAccount, sharedContextLocal },
  { environmentCatalog },
  { connectionAtomRuntime },
  { runtime },
  { appAtomRegistry },
  { environmentProjects },
  { serverEnvironment },
  { environmentSession },
  { environmentShell },
  { Dialog, DialogPopup },
  { toastManager },
  { SharedContextDestinationControl },
  { SharedContextSettingsPage },
  { requestSharedContextFocus },
] = await Promise.all([
  import("../../../../test/render"),
  import("../../../cloud/sharedContextState"),
  import("../../../connection/catalog"),
  import("../../../connection/runtime"),
  import("../../../lib/runtime"),
  import("../../../rpc/atomRegistry"),
  import("../../../state/projects"),
  import("../../../state/server"),
  import("../../../state/session"),
  import("../../../state/shell"),
  import("../../ui/dialog"),
  import("../../ui/toast"),
  import("../SharedContextDestinationControl"),
  import("./SharedContextSettingsPage"),
  import("./sharedContextFocus"),
]);

type Manager = SharedContextAccount.SharedContextAccountManager;
type ControlResult = ReturnType<Manager["control"]["run"]>;
type StatusRun = (typeof sharedContextLocal)["status"]["run"];
type PreviewRun = (typeof sharedContextLocal)["preview"]["run"];
type PageView = SharedContextAccount.SharedContextPageView;
type ReadyView = Extract<PageView, { readonly kind: "ready" }>;
type OverviewInput = typeof AccountOverview.Encoded;

const TEST_PARTITION: SharedContextAccountCache.CachePartition = {
  relayOrigin: "https://relay.example.test",
  sessionEpoch: 1,
};

const decodeServerConfig = Schema.decodeSync(ServerConfig);
const realRelay = await runtime.runPromise(ManagedRelay.ManagedRelayClient);

const viewAtom = Atom.make<PageView>({ kind: "signed-out" }).pipe(Atom.keepAlive);
const busyAtom = Atom.make<SharedContextAccountCache.BusyState>(
  SharedContextAccountCache.IDLE_BUSY_STATE,
).pipe(Atom.keepAlive);
const checksAtom = Atom.make<ReadonlyMap<string, SharedContextAccountCache.CachedCheck>>(
  new Map(),
).pipe(Atom.keepAlive);
const projectsAtom = Atom.make<ReadonlyArray<EnvironmentProject>>([]).pipe(Atom.keepAlive);

const relay: {
  view: Atom.Writable<PageView>;
  busy: Atom.Writable<SharedContextAccountCache.BusyState>;
  checks: Atom.Writable<ReadonlyMap<string, SharedContextAccountCache.CachedCheck>>;
  activeBusyTokenId: number | null;
  busySeq: number;
  control: (input: Parameters<Manager["control"]["run"]>[1]) => ControlResult;
  query: (input: Parameters<Manager["query"]["run"]>[1]) => ReturnType<Manager["query"]["run"]>;
  status: (input: Parameters<StatusRun>[1]) => ReturnType<StatusRun>;
  preview: (input: Parameters<PreviewRun>[1]) => ReturnType<PreviewRun>;
  pageAtomOptions: Array<Parameters<Manager["pageAtom"]>[0]>;
} = {
  view: viewAtom,
  busy: busyAtom,
  checks: checksAtom,
  activeBusyTokenId: null,
  busySeq: 0,
  control: () => Effect.never,
  query: () => Effect.never,
  status: () => Effect.never,
  preview: () => Effect.never,
  pageAtomOptions: [],
};

vi.spyOn(realRelay, "listEnvironments").mockImplementation(() =>
  Effect.succeed({ environments: [] }),
);
vi.spyOn(environmentProjects.projectsAtom, "read").mockImplementation((get) => get(projectsAtom));

vi.spyOn(sharedContextAccount.accountAtom, "read").mockImplementation((get) => {
  const current = get(viewAtom);
  if (current.kind !== "ready") return current;
  return {
    kind: "ready",
    session: current.session,
    sessionKey: current.sessionKey,
    partition: current.partition,
    pending: current.pending,
    overview: current.data.overview,
    checkedAt: current.checkedAt,
    refreshing: current.refreshing,
    refreshError: current.refreshError,
  };
});
vi.spyOn(sharedContextAccount, "pageAtom").mockImplementation((options) => {
  relay.pageAtomOptions.push(options);
  return viewAtom;
});
vi.spyOn(sharedContextAccount.busyAtom, "read").mockImplementation((get) => get(busyAtom));
vi.spyOn(sharedContextAccount.checksAtom, "read").mockImplementation((get) => get(checksAtom));
vi.spyOn(sharedContextAccount, "revalidate").mockImplementation(() => undefined);
vi.spyOn(sharedContextAccount, "refresh").mockImplementation(() => undefined);
vi.spyOn(sharedContextAccount, "recordsPage").mockImplementation(() => undefined);
vi.spyOn(sharedContextAccount, "importsPage").mockImplementation(() => undefined);
vi.spyOn(sharedContextAccount, "suppressionsPage").mockImplementation(() => undefined);
vi.spyOn(sharedContextAccount, "beginBusy").mockImplementation((registry, scope) => {
  const current = registry.get(busyAtom);
  if (current.inFlight !== null) return null;
  const id = ++relay.busySeq;
  relay.activeBusyTokenId = id;
  registry.set(busyAtom, { ...current, inFlight: scope });
  return { id, partition: TEST_PARTITION, scope };
});
vi.spyOn(sharedContextAccount, "endBusy").mockImplementation((registry, token, options) => {
  if (token === null || relay.activeBusyTokenId !== token.id) return;
  relay.activeBusyTokenId = null;
  const current = registry.get(busyAtom);
  const nextReloading = new Set(current.reloading);
  if (token.scope.kind === "row" && options?.keepReloading !== true) {
    nextReloading.delete(token.scope.key);
  }
  registry.set(busyAtom, { inFlight: null, reloading: nextReloading });
});
vi.spyOn(sharedContextAccount, "recordCheck").mockImplementation((registry, input) => {
  if (input.readAt === null) return false;
  const current = registry.get(checksAtom);
  const key = SharedContextAccountCache.checkKey(input.key);
  const activeKey =
    input.activeBindingStamp === undefined
      ? input.key
      : { ...input.key, bindingStamp: input.activeBindingStamp };
  const accepted = SharedContextAccountCache.checkWins({
    activePartition: TEST_PARTITION,
    activeKey,
    check: {
      partition: input.partition,
      key: input.key,
      readAt: input.readAt,
      ...(input.requestSeq === undefined ? {} : { requestSeq: input.requestSeq }),
    },
    stored: input.stored ?? null,
    previous: current.get(key) ?? null,
  });
  if (!accepted) return false;
  const next = new Map(current);
  next.set(key, {
    partition: input.partition,
    key: input.key,
    readAt: input.readAt,
    ...(input.requestSeq === undefined ? {} : { requestSeq: input.requestSeq }),
    outcome: input.outcome,
  });
  registry.set(checksAtom, next);
  return true;
});
vi.spyOn(sharedContextAccount, "clearChecks").mockImplementation((registry, filter) => {
  const current = registry.get(checksAtom);
  if (filter === undefined) {
    registry.set(checksAtom, new Map());
    return;
  }
  const next = new Map<string, SharedContextAccountCache.CachedCheck>();
  for (const [k, entry] of current) {
    const matchesEnv =
      filter.environmentId === undefined || entry.key.environmentId === filter.environmentId;
    const matchesKind = filter.kind === undefined || entry.key.kind === filter.kind;
    const matchesBinding =
      filter.bindingStamp === undefined || entry.key.bindingStamp === filter.bindingStamp;
    if (!(matchesEnv && matchesKind && matchesBinding)) next.set(k, entry);
  }
  registry.set(checksAtom, next);
});
vi.spyOn(sharedContextAccount.control, "run").mockImplementation((registry, input) =>
  Effect.tap(relay.control(input), (receipt) =>
    Effect.sync(() => {
      const currentView = registry.get(viewAtom);
      if (
        input.busyScope?.kind === "row" &&
        SharedContextAccountCache.invalidatedBy(receipt).size > 0 &&
        currentView.kind === "ready" &&
        currentView.refreshing
      ) {
        const currentBusy = registry.get(busyAtom);
        const nextReloading = new Set(currentBusy.reloading);
        nextReloading.add(input.busyScope.key);
        registry.set(busyAtom, { ...currentBusy, reloading: nextReloading });
      }
    }),
  ),
);
vi.spyOn(sharedContextAccount.query, "run").mockImplementation((_registry, input) =>
  relay.query(input),
);
vi.spyOn(sharedContextLocal.status, "run").mockImplementation((_registry, input) =>
  relay.status(input),
);
vi.spyOn(sharedContextLocal.preview, "run").mockImplementation((_registry, input) =>
  relay.preview(input),
);

let activeRegistry: AtomRegistry.AtomRegistry = AtomRegistry.make();
let activeCleanup: DisposableStack | null = null;

vi.spyOn(appAtomRegistry, "get").mockImplementation((atom) => activeRegistry.get(atom));
vi.spyOn(appAtomRegistry, "set").mockImplementation((atom, value) =>
  activeRegistry.set(atom, value),
);
vi.spyOn(appAtomRegistry, "update").mockImplementation((atom, f) => activeRegistry.update(atom, f));
vi.spyOn(appAtomRegistry, "refresh").mockImplementation((atom) => activeRegistry.refresh(atom));
vi.spyOn(appAtomRegistry, "subscribe").mockImplementation((atom, listener, options) =>
  activeRegistry.subscribe(atom, listener, options),
);
vi.spyOn(appAtomRegistry, "mount").mockImplementation((atom) => activeRegistry.mount(atom));

function makeEnvironmentConfig(access: SharedContextFlow.EnvironmentAccess) {
  return decodeServerConfig({
    environment: {
      environmentId: access.environmentId,
      label: access.name,
      platform: { os: "darwin", arch: "arm64" },
      serverVersion: "1.0.0",
      orchestrationProtocolVersion: 2,
      capabilities: {},
    },
    auth: {
      policy: "loopback-browser",
      bootstrapMethods: ["one-time-token"],
      sessionMethods: ["browser-session-cookie"],
      sessionCookieName: "cocode_session",
    },
    cwd: "/work/cocode",
    keybindingsConfigPath: "/work/keybindings.json",
    keybindings: [],
    issues: [],
    providers: [],
    availableEditors: [],
    observability: {
      logsDirectoryPath: "/work/logs",
      localTracingEnabled: false,
      otlpTracesEnabled: false,
      otlpMetricsEnabled: false,
    },
    settings: {},
  });
}

function createSeededRegistry(
  environments: ReadonlyArray<SharedContextFlow.EnvironmentAccess>,
  projects: ReadonlyArray<EnvironmentProject>,
) {
  const stack = new DisposableStack();
  const skip = { skipInitialRun: true } as const;
  const entries = new Map<EnvironmentId, ConnectionCatalogEntry>();
  type RegistryInitialValue = NonNullable<
    Parameters<typeof AtomRegistry.make>[0]
  >["initialValues"] extends Iterable<infer Entry> | undefined
    ? Entry
    : never;
  const initialValues: Array<RegistryInitialValue> = [
    Atom.initialValue(connectionAtomRuntime, AsyncResult.success(Context.empty()) as never, skip),
    Atom.initialValue(environmentCatalog.networkStatusAtom, AsyncResult.success("online"), skip),
  ];
  const toMount: Array<Atom.Atom<unknown>> = [];

  for (const access of environments) {
    const target = new PrimaryConnectionTarget({
      environmentId: access.environmentId,
      label: access.name,
      httpBaseUrl: `http://${access.environmentId}.local:12345`,
      wsBaseUrl: `ws://${access.environmentId}.local:12345/ws`,
    });
    entries.set(access.environmentId, { target, profile: Option.none(), enabled: true });
    const config = makeEnvironmentConfig(access);
    const scopes = AuthStandardClientScopes.filter(
      (scope) =>
        (access.canWriteSettings || scope !== AuthSettingsWriteScope) &&
        (access.canReadFiles || scope !== AuthFilesystemReadScope),
    );
    const envProjects = projects
      .filter((project) => project.environmentId === access.environmentId)
      .map(({ environmentId: _envId, ...shell }) => ({
        ...shell,
        repositoryIdentity: shell.repositoryIdentity ?? null,
      }));
    const stateAtom = environmentCatalog.stateAtom(access.environmentId);
    const configAtom = serverEnvironment.configProjection({
      environmentId: access.environmentId,
      input: {},
    });
    const initialConfigAtom = environmentSession.initialConfigAtom(access.environmentId);
    const sessionAtom = environmentSession.sessionStateAtom(access.environmentId);
    const shellAtom = environmentShell.stateAtom(access.environmentId);

    initialValues.push(
      Atom.initialValue(
        stateAtom,
        AsyncResult.success({
          ...AVAILABLE_CONNECTION_STATE,
          desired: true,
          phase: access.connected ? "connected" : "offline",
        }),
        skip,
      ),
      Atom.initialValue(
        configAtom,
        AsyncResult.success({
          config,
          latestEvent: { version: 1, type: "snapshot", config },
          source: "live",
        }),
        skip,
      ),
      Atom.initialValue(initialConfigAtom, AsyncResult.success(Option.some(config)), skip),
      Atom.initialValue(
        environmentSession.preparedConnectionAtom(access.environmentId),
        AsyncResult.success(Option.none()),
        skip,
      ),
      Atom.initialValue(
        environmentSession.transportSessionAtom(access.environmentId),
        AsyncResult.success(Option.none()),
        skip,
      ),
      Atom.initialValue(
        sessionAtom,
        AsyncResult.success({
          authenticated: true,
          scopes: [...scopes],
          auth: config.auth,
          sessionMethod: "browser-session-cookie",
          expiresAt: DateTime.makeUnsafe("2099-01-01T00:00:00.000Z"),
        }),
        skip,
      ),
      Atom.initialValue(
        shellAtom,
        AsyncResult.success({
          status: "live",
          snapshot: Option.some({
            schemaVersion: 1,
            snapshotSequence: 1,
            projects: envProjects,
            threads: [],
            archivedThreads: [],
          }),
          error: Option.none(),
          generation: 1,
          removedAt: new Map(),
        }),
        skip,
      ),
    );
    toMount.push(stateAtom, configAtom, initialConfigAtom, sessionAtom, shellAtom);
  }

  initialValues.push(
    Atom.initialValue(
      environmentCatalog.catalogAtom,
      AsyncResult.success({ isReady: true, entries }),
      skip,
    ),
  );
  toMount.push(environmentCatalog.catalogAtom, environmentCatalog.networkStatusAtom);

  const registry = AtomRegistry.make({ initialValues });
  stack.defer(() => registry.dispose());
  for (const atom of toMount) {
    stack.defer(registry.mount(atom));
  }
  return { registry, stack };
}

const session = createManagedRelaySession({
  accountId: "account-a",
  readClerkToken: async () => null,
});
const claim = "The relay builds its HTTP app once per isolate.";
const memory = Schema.decodeSync(SharedRecord)({
  recordId: "memory-a",
  revision: 1,
  changedAt: 1,
  author: { _tag: "routine", runId: "run-a", claimEpoch: 1 },
  body: {
    _tag: "memory",
    scope: { _tag: "personal" },
    claim,
    basis: "repository-observation",
    evidence: [],
  },
});
const candidate = "Run vp run check:changed before every push.";
const suggestion = Schema.decodeSync(SharedRecord)({
  recordId: "review-a",
  revision: 1,
  changedAt: 1,
  author: { _tag: "routine", runId: "run-a", claimEpoch: 1 },
  body: {
    _tag: "review-item",
    reason: "uncertain-conflict",
    scope: { _tag: "personal" },
    candidate,
    sources: [],
    contests: null,
  },
});
const controls = {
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
} satisfies OverviewInput["controls"];
const baseOverview = {
  accountId: "account-a",
  revision: 4,
  controls,
  sharedProjects: [],
  links: [],
  environments: [],
  runs: [],
  deletions: [],
  suppressions: [],
  pendingRequests: [],
  reviewItems: 0,
  usage: { storedBytes: 6_710_886, limitBytes: 26_214_400, state: "ok" },
} satisfies OverviewInput;
const macbook = EnvironmentId.make("env-a");
const macbookAccess = {
  environmentId: macbook,
  name: "MacBook Pro",
  connected: true,
  canWriteSettings: true,
  canReadFiles: true,
} satisfies SharedContextFlow.EnvironmentAccess;
const checkout = {
  id: ProjectId.make("checkout-a"),
  environmentId: macbook,
  title: "cocode",
  workspaceRoot: "/work/cocode",
  defaultModelSelection: null,
  scripts: [],
  createdAt: "2026-11-01T00:00:00.000Z",
  updatedAt: "2026-11-01T00:00:00.000Z",
} satisfies EnvironmentProject;
const applied = Schema.decodeSync(ControlReceipt)({
  actor: "account-a",
  accountRevision: 5,
  outcome: { _tag: "applied", refs: [{ _tag: "controls" }] },
});
const forgetPreview = Schema.decodeSync(AccountQueryResult)({
  _tag: "forget-preview",
  preview: {
    record: { recordId: "memory-a", revision: 1 },
    units: [],
    collateral: [],
    digest: "a".repeat(64),
  },
});

const unexpected = new SharedContextAccount.SharedContextSessionError({
  reason: "unexpected-response",
});

const decodeAccountOverview = Schema.decodeSync(AccountOverview);
const decodeSharedRecord = Schema.decodeSync(SharedRecord);
const decodeControlReceipt = Schema.decodeSync(ControlReceipt);
const decodeQueryResult = Schema.decodeSync(AccountQueryResult);

function readyView(
  patch: { readonly overview?: Partial<OverviewInput>; readonly view?: Partial<ReadyView> } = {},
): ReadyView {
  const overview = decodeAccountOverview({ ...baseOverview, ...patch.overview });
  return {
    kind: "ready",
    session,
    sessionKey: "session-a",
    partition: TEST_PARTITION,
    pending: false,
    refreshing: false,
    refreshError: null,
    recordKinds: SharedRecordKind.literals,
    recordsAfter: null,
    importsAfter: null,
    suppressionsAfter: null,
    suppressions: overview.suppressions,
    nextSuppressions: null,
    suppressionPagesSupported: overview.capabilities?.suppressionPages === true,
    lists: {
      records: { kind: "loaded" },
      imports: { kind: "loaded" },
      suppressions: { kind: "loaded" },
    },
    checkedAt: DateTime.makeUnsafe("2026-11-07T09:30:00.000Z"),
    data: {
      overview,
      records: [memory, suggestion],
      nextRecords: null,
      contestedRecords: { kind: "loaded", records: [] },
      importGrants: [],
      nextImportGrants: null,
    },
    ...patch.view,
  };
}

function show(view: PageView) {
  if (relay.view === undefined) throw new Error("The account view mock did not load.");
  appAtomRegistry.set(relay.view, view);
  if (relay.busy !== undefined && (view.kind !== "ready" || !view.refreshing)) {
    const current = appAtomRegistry.get(relay.busy);
    if (current.reloading.size > 0) {
      appAtomRegistry.set(relay.busy, { ...current, reloading: new Set<string>() });
    }
  }
}

function setup(
  patch: Parameters<typeof readyView>[0] & {
    readonly environments?: ReadonlyArray<SharedContextFlow.EnvironmentAccess>;
    readonly projects?: ReadonlyArray<EnvironmentProject>;
  } = {},
) {
  activeCleanup?.dispose();
  const created = createSeededRegistry(patch.environments ?? [], patch.projects ?? []);
  activeRegistry = created.registry;
  activeCleanup = created.stack;
  relay.activeBusyTokenId = null;
  appAtomRegistry.set(relay.busy, SharedContextAccountCache.IDLE_BUSY_STATE);
  appAtomRegistry.set(relay.checks, new Map());
  appAtomRegistry.set(projectsAtom, patch.projects ?? []);
  show(readyView(patch));
  relay.control = () => Effect.succeed(applied);
  relay.query = () => Effect.succeed(forgetPreview);
  relay.status = () => Effect.never;
  relay.preview = () => Effect.never;
  SharedContextPage.clearFocus();
  appAtomRegistry.set(managedRelaySessionAtom, null);
  relay.pageAtomOptions = [];
}

const openView = (label: "Overview and memories" | "Sources and Day dream" | "Devices and sync") =>
  userEvent.click(
    page
      .getByRole("group", { name: "Shared context views" })
      .getByRole("button", { name: new RegExp(`^${label}`) }),
  );

const renderPage = (outerClosed?: () => void) =>
  render(
    <RegistryContext.Provider value={activeRegistry}>
      {outerClosed === undefined ? (
        <SharedContextSettingsPage />
      ) : (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) outerClosed();
          }}
        >
          <DialogPopup aria-label="Settings" showCloseButton={false}>
            <SharedContextSettingsPage />
          </DialogPopup>
        </Dialog>
      )}
    </RegistryContext.Provider>,
    { router: "/settings/shared-context" },
  );

const dialogParts = () =>
  Array.from(
    document.querySelectorAll(
      [
        '[data-slot="dialog-backdrop"]',
        '[data-slot="dialog-popup"]',
        '[data-slot="alert-dialog-backdrop"]',
        '[data-slot="alert-dialog-popup"]',
      ].join(", "),
    ),
    (element) => element.getAttribute("data-slot"),
  );
const limitDialog = () => page.getByRole("dialog", { name: "Archive limit" });
const changeLimit = () => page.getByRole("button", { name: "Change limit" });

it.each([
  {
    outcome: "Cancel",
    close: () => userEvent.click(limitDialog().getByRole("button", { name: "Cancel" })),
  },
  { outcome: "Escape", close: () => userEvent.keyboard("{Escape}") },
  {
    outcome: "success",
    close: async () => {
      await userEvent.click(limitDialog().getByRole("button", { name: "Save limit" }));
      await expect.element(limitDialog()).not.toBeInTheDocument();
    },
  },
])(
  "[control:sc-flow-no-backdrop] SCP-FLOW-1 leaves no backdrop or popup after $outcome",
  async ({ close }) => {
    setup();
    await using _screen = await renderPage();
    await userEvent.click(changeLimit());
    await expect.element(limitDialog()).toBeVisible();

    await close();

    expect(dialogParts()).toEqual([]);
  },
);

it("[control:sc-flow-failed-preview] SCP-FLOW-1 opens no dialog when the preview fails", async () => {
  setup();
  relay.query = () => Effect.fail(unexpected);
  await using _screen = await renderPage();
  await userEvent.click(page.getByRole("button", { name: `More actions: ${claim}` }));
  await userEvent.click(page.getByRole("menuitem", { name: `Forget: ${claim}` }));

  await expect.element(page.getByRole("menu")).not.toBeInTheDocument();
  expect(dialogParts()).toEqual([]);
});

it("[control:sc-flow-escape-scope] SCP-FLOW-3 Escape closes only the flow dialog, and not while it saves", async () => {
  setup();
  let finishSave = (_result: ControlResult) => {};
  relay.control = () =>
    Effect.callback((resume) => {
      finishSave = resume;
    });
  const outerClosed = vi.fn();
  await using _screen = await renderPage(outerClosed);
  await userEvent.click(changeLimit());
  await expect.element(limitDialog()).toBeVisible();

  await userEvent.click(limitDialog().getByRole("button", { name: "Save limit" }));
  await userEvent.keyboard("{Escape}");
  await expect.element(limitDialog()).toBeVisible();
  expect(outerClosed).not.toHaveBeenCalled();

  finishSave(Effect.fail(unexpected));
  await expect.element(limitDialog().getByText(unexpected.message)).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(limitDialog()).not.toBeInTheDocument();
  expect(outerClosed).not.toHaveBeenCalled();
  expect(dialogParts()).toEqual(["dialog-backdrop", "dialog-popup"]);

  await userEvent.keyboard("{Escape}");
  expect(outerClosed).toHaveBeenCalledTimes(1);
});

it.each([
  {
    opener: "the Change limit button",
    target: changeLimit,
    open: () => userEvent.click(changeLimit()),
    dialog: limitDialog,
  },
  {
    opener: "a row menu",
    target: () => page.getByRole("button", { name: `More actions: ${claim}` }),
    open: async () => {
      await userEvent.click(page.getByRole("button", { name: `More actions: ${claim}` }));
      await userEvent.click(page.getByRole("menuitem", { name: `Forget: ${claim}` }));
    },
    dialog: () => page.getByRole("alertdialog", { name: "Forget this memory?" }),
  },
])(
  "[control:sc-flow-focus-opener] SCP-FLOW-4 returns focus to $opener",
  async ({ target, open, dialog }) => {
    setup();
    await using _screen = await renderPage();
    await open();
    await expect.element(dialog()).toBeVisible();

    await userEvent.click(dialog().getByRole("button", { name: "Cancel" }));

    await expect.element(dialog()).not.toBeInTheDocument();
    await expect.element(target()).toHaveFocus();
  },
);

it("[control:sc-flow-focus-saved] SCP-FLOW-4 returns focus to a button that saved without a dialog", async () => {
  setup();
  let finishSave = (_result: ControlResult) => {};
  relay.control = () =>
    Effect.callback((resume) => {
      finishSave = resume;
    });
  await using _screen = await renderPage();
  const dismiss = page.getByRole("button", { name: `Dismiss: ${candidate}` });
  await userEvent.click(dismiss);
  await vi.waitFor(() => expect(document.activeElement).toBe(document.body));

  finishSave(Effect.succeed(applied));

  await expect.element(dismiss).toHaveFocus();
});

it("[control:sc-web-row-reload] SCP-ROW-RELOAD keeps a control busy until the reload after it lands, and a refresh alone leaves it enabled", async () => {
  setup();
  let finishSave = (_result: ControlResult) => {};
  relay.control = () =>
    Effect.callback((resume) => {
      finishSave = resume;
    });
  await using _screen = await renderPage();
  using toast = vi.spyOn(toastManager, "add");
  const dismiss = page.getByRole("button", { name: `Dismiss: ${candidate}` });
  await userEvent.click(dismiss);
  show(readyView({ view: { refreshing: true } }));

  finishSave(Effect.succeed(applied));
  await vi.waitFor(() =>
    expect(toast.mock.calls).toEqual([[{ type: "success", title: "Saved." }]]),
  );
  await expect.element(dismiss).toBeDisabled();

  show(readyView());
  await expect.element(dismiss).toHaveFocus();
  show(readyView({ view: { refreshing: true } }));
  await expect.element(dismiss).toBeEnabled();
});

it("SCP-PAGE-OPEN-INSTANT shows a busy page frame with no loading row before the first overview, and the overview at once while it refreshes", async () => {
  const loading = {
    kind: "loading",
    session,
    sessionKey: "session-a",
    partition: TEST_PARTITION,
    pending: false,
  } satisfies PageView;
  const loadingRow = SharedContextPage.describeView(loading, true).title;
  setup();
  show(loading);
  await using _screen = await renderPage();
  const summary = () => document.getElementById("shared-context")?.getAttribute("aria-busy");

  await expect
    .element(page.getByRole("heading", { name: SharedContextPage.LABELS.page, exact: true }))
    .toBeVisible();
  expect(summary()).toBe("true");
  await expect.element(page.getByRole("status")).not.toBeInTheDocument();

  show(readyView({ view: { refreshing: true } }));

  await expect.element(page.getByText(claim)).toBeVisible();
  expect(summary()).toBeNull();
  await expect.element(page.getByText(loadingRow)).not.toBeInTheDocument();
});

type PassInput = NonNullable<OverviewInput["passes"]>[number];
const dayDreamPass = (
  passId: string,
  state: PassInput["state"],
  patch: Partial<PassInput> = {},
): PassInput => ({
  passId,
  purpose: "day-dream",
  dueKey: "Europe/London:2026-11-14",
  state,
  requestedAt: "2026-11-14T02:00:00.000Z",
  total: 40,
  outcomes: { processed: 12, failed: 1, ineligible: 3, cancelled: 0 },
  batches: 3,
  joinedRequests: 0,
  ...patch,
});
const liveLease = {
  _tag: "claimed",
  environmentId: macbook,
  claimEpoch: 2,
  leaseExpiresAt: "2026-11-14T10:40:00.000Z",
} as const;
const passOverview = {
  readAt: "2026-11-14T10:30:00.000Z",
  controls: { ...controls, routine: { ...controls.routine, enabled: true } },
  sharedProjects: [{ sharedProjectId: "project-a", name: "CoCode", changedAt: 1 }],
  links: [
    {
      environmentId: macbook,
      localProjectId: checkout.id,
      sharedProjectId: "project-a",
      generation: 1,
      state: "active",
      captureEnabled: true,
      captureChangedAt: 1,
    },
  ],
  environments: [{ environmentId: macbook, state: "bound", lastSyncedRevision: 4 }],
} satisfies Partial<OverviewInput>;
const runningPass = dayDreamPass(
  "pass-run",
  { _tag: "running" },
  { openBatch: { runId: "batch-3", state: liveLease } },
);
const donePass = dayDreamPass(
  "pass-done",
  { _tag: "done" },
  {
    dueKey: "Europe/London:2026-11-13",
    outcomes: { processed: 38, failed: 0, ineligible: 2, cancelled: 0 },
    batches: 2,
  },
);
const passResult = Schema.decodeSync(AccountQueryResult)({
  _tag: "pass",
  pass: donePass,
  batches: [
    {
      runId: "batch-2",
      dueKey: "followup:pass-done:61",
      requestedAt: "2026-11-13T02:10:00.000Z",
      state: { _tag: "published", publishedAt: 60 },
      inputCount: 32,
      outcomes: { processed: 30, failed: 0, ineligible: 2, cancelled: 0 },
    },
    {
      runId: "batch-1",
      dueKey: "Europe/London:2026-11-13",
      requestedAt: "2026-11-13T02:00:00.000Z",
      state: { _tag: "published", publishedAt: 58 },
      inputCount: 8,
      outcomes: { processed: 8, failed: 0, ineligible: 0, cancelled: 0 },
    },
  ],
});
const batchResult = Schema.decodeSync(AccountQueryResult)({
  _tag: "run",
  run: {
    runId: "batch-2",
    purpose: "day-dream",
    dueKey: "followup:pass-done:61",
    state: { _tag: "published", publishedAt: 60 },
    inputCount: 3,
    joinedRequests: 0,
    passId: "pass-done",
    inputOutcomes: [
      {
        input: { sourceUnitId: "unit-large" },
        outcome: "ineligible",
        reason: "budget",
        detail: "too-large",
      },
      { input: { sourceUnitId: "unit-a" }, outcome: "processed" },
    ],
  },
});

it("SCP-PASS-ROW and SCP-PAGE-OPEN-INSTANT show the running pass and hold Run now at once, while the lists load inside their sections", async () => {
  setup({
    overview: {
      ...passOverview,
      passes: [runningPass, donePass],
      runs: [
        {
          runId: "batch-3",
          purpose: "day-dream",
          dueKey: "followup:pass-run:61",
          state: liveLease,
          inputCount: 32,
          joinedRequests: 0,
          passId: "pass-run",
        },
      ],
    },
    view: {
      lists: {
        records: { kind: "loading" },
        imports: { kind: "loading" },
        suppressions: { kind: "loaded" },
      },
    },
    environments: [macbookAccess],
    projects: [checkout],
  });
  await using _screen = await renderPage();
  await expect.element(page.getByText("Loading memories and plans…")).toBeVisible();
  await expect.element(page.getByText("Loading import approvals…")).not.toBeInTheDocument();
  await expect.element(page.getByText("Loading shared context…")).not.toBeInTheDocument();
  expect(document.getElementById("shared-context")?.getAttribute("aria-busy")).toBeNull();
  expect(document.getElementById("shared-context-day-dream")).toBeNull();

  await openView("Sources and Day dream");
  const section = document.getElementById("shared-context-day-dream");
  if (section === null) throw new Error("The day dream section did not render.");
  const dayDream = page.elementLocator(section);

  await expect.element(dayDream.getByText("Scheduled run · 14 Nov 2026")).toBeVisible();
  await expect
    .element(dayDream.getByText("12 of 40 processed, 1 failed, 3 skipped · 3 batches"))
    .toBeVisible();
  await expect.element(dayDream.getByText("Running on MacBook Pro")).toBeVisible();
  await expect.element(dayDream.getByText("Completed", { exact: true })).toBeVisible();
  await expect
    .element(dayDream.getByRole("button", { name: "Day dream is running" }))
    .toBeDisabled();
  await expect
    .element(dayDream.getByRole("button", { name: "Run now", exact: true }))
    .not.toBeInTheDocument();
  await expect.element(dayDream.getByText(/^Follow-up run/)).not.toBeInTheDocument();
  await expect.element(page.getByText("Loading import approvals…")).toBeVisible();
});

it("SCP-PASS-ROW lists the batches of a pass under Input outcomes, and a batch opens its input outcomes with the too-large skip", async () => {
  setup({ overview: { ...passOverview, passes: [donePass] }, environments: [macbookAccess] });
  const sent: Array<string> = [];
  relay.query = (input) => {
    sent.push(input.query._tag);
    return Effect.succeed(input.query._tag === "pass" ? passResult : batchResult);
  };
  await using _screen = await renderPage();
  await openView("Sources and Day dream");

  await userEvent.click(
    page.getByRole("button", { name: "Input outcomes: Scheduled run · 13 Nov 2026" }),
  );
  const batches = page.getByRole("dialog", { name: "Day dream batches" });
  await expect.element(batches.getByText("Batch 2")).toBeVisible();
  await expect.element(batches.getByText("30 processed, 2 skipped")).toBeVisible();
  await expect.element(batches.getByText("Batch 1")).toBeVisible();
  await userEvent.click(batches.getByRole("button", { name: "Input outcomes: Batch 2" }));

  const outcomes = page.getByRole("dialog", { name: "Day dream input outcomes" });
  await expect
    .element(outcomes.getByText(/Input 1: Skipped, because it is larger than 64 KB\./))
    .toBeVisible();
  expect(sent).toEqual(["pass", "run"]);
});

it("SCP-PASS-ROW names the day of a queued pass's next batch and of the due night only when it is not today", async () => {
  setup({
    overview: {
      ...passOverview,
      dueNow: {
        dueKey: "Europe/London:2026-11-14",
        dueAt: new Date(2026, 10, 14, 3, 0).toISOString(),
      },
      passes: [
        dayDreamPass(
          "pass-run",
          { _tag: "running" },
          { nextBatchAt: new Date(2026, 10, 15, 3, 0).toISOString() },
        ),
      ],
    },
    environments: [macbookAccess],
  });
  using _now = vi.spyOn(Date, "now").mockReturnValue(new Date(2026, 10, 14, 10, 30).getTime());
  await using _screen = await renderPage();
  await openView("Sources and Day dream");

  await expect
    .element(
      page.getByText(
        /^12 of 40 processed, 1 failed, 3 skipped · 3 batches · Next batch tomorrow at \d/,
      ),
    )
    .toBeVisible();
  await expect
    .element(page.getByText(/^Due at \d.* · waiting for an online environment with a ready model$/))
    .toBeVisible();
});

const checkable = {
  overview: { environments: [{ environmentId: macbook, state: "bound", lastSyncedRevision: 4 }] },
  environments: [macbookAccess],
  projects: [checkout],
} satisfies Parameters<typeof setup>[0];

it.each([
  {
    control: "Check models",
    view: "Sources and Day dream" as const,
    work: async (button: Locator) => {
      let finishCheck = (_result: ReturnType<StatusRun>) => {};
      relay.status = () =>
        Effect.callback((resume) => {
          finishCheck = resume;
        });
      await userEvent.click(button);
      await vi.waitFor(() => expect(document.activeElement).toBe(document.body));
      finishCheck(
        Effect.fail(
          new SharedContextEnvironmentError({ operation: "status", message: "Offline." }),
        ),
      );
    },
  },
  {
    control: "Refresh shared context",
    view: null,
    work: async (button: Locator) => {
      await userEvent.click(button);
      show(readyView({ ...checkable, view: { refreshing: true } }));
      await expect.element(button).toHaveAttribute("aria-busy", "true");
      show(readyView(checkable));
    },
  },
])(
  "[control:sc-flow-focus-busy] SCP-FLOW-4 keeps focus on $control after its work finishes",
  async ({ control, view, work }) => {
    setup(checkable);
    await using _screen = await renderPage();
    if (view !== null) await openView(view);
    const button = page.getByRole("button", { name: control });

    await work(button);

    await expect.element(button).toHaveAttribute("aria-busy", "false");
    await expect.element(button).toHaveFocus();
  },
);

it("marks only the pressed Check busy and checks another environment at the same time", async () => {
  const macMini = EnvironmentId.make("env-b");
  setup({
    overview: {
      environments: [
        { environmentId: macbook, state: "bound", lastSyncedRevision: 4 },
        { environmentId: macMini, state: "bound", lastSyncedRevision: 4 },
      ],
    },
    environments: [macbookAccess, { ...macbookAccess, environmentId: macMini, name: "Mac mini" }],
    projects: [checkout, { ...checkout, id: ProjectId.make("checkout-b"), environmentId: macMini }],
  });
  const asked: Array<EnvironmentId> = [];
  relay.status = (input) => {
    asked.push(input.environmentId);
    return Effect.never;
  };
  await using _screen = await renderPage();
  await openView("Devices and sync");
  const macbookCheck = page.getByRole("button", { name: "Check MacBook Pro" });
  const macMiniCheck = page.getByRole("button", { name: "Check Mac mini" });

  await userEvent.click(macbookCheck);

  await expect.element(macbookCheck).toHaveAttribute("aria-busy", "true");
  await expect.element(macMiniCheck).toHaveAttribute("aria-busy", "false");
  await userEvent.click(macMiniCheck);
  expect(asked).toEqual([macbook, macMini]);
});

const claudeHome = {
  rootId: "root-a",
  environmentId: macbook,
  kind: "claude",
  canonicalPath: "/Users/alex/.claude",
  originLabel: "Claude home",
  layout: "home",
  state: "active",
} satisfies OverviewInput["controls"]["providerRoots"][number];

it.each([
  {
    control: "Run now",
    section: "shared-context-day-dream",
    before: {
      overview: { controls: { ...controls, routine: { ...controls.routine, enabled: true } } },
    },
    after: {},
    focus: async () => {
      await openView("Sources and Day dream");
      await userEvent.click(page.getByRole("button", { name: "Run now" }));
      await userEvent.click(
        page.getByRole("dialog", { name: "Run now" }).getByRole("button", { name: "Cancel" }),
      );
    },
  },
  {
    control: "More actions: Claude home on MacBook Pro",
    section: "shared-context-imports",
    before: { overview: { controls: { ...controls, providerRoots: [claudeHome] } } },
    after: {
      overview: { controls: { ...controls, providerRoots: [{ ...claudeHome, state: "revoked" }] } },
    },
    focus: async () => {
      await openView("Sources and Day dream");
      await userEvent.click(
        page.getByRole("button", { name: "More actions: Claude home on MacBook Pro" }),
      );
      await userEvent.keyboard("{Escape}");
    },
  },
  {
    control: "First page of imports",
    section: "shared-context-imports",
    before: { view: { importsAfter: ImportGrantId.make("grant-b") } },
    after: {},
    focus: async () => {
      await openView("Sources and Day dream");
      await userEvent.click(page.getByRole("button", { name: "First page of imports" }));
    },
  },
] satisfies ReadonlyArray<{
  readonly control: string;
  readonly section: string;
  readonly before: Parameters<typeof readyView>[0];
  readonly after: Parameters<typeof readyView>[0];
  readonly focus: () => Promise<void>;
}>)(
  "[control:sc-flow-focus-section] SCP-FLOW-4 moves focus to the section when $control leaves",
  async ({ control, section, before, after, focus }) => {
    setup({ ...before, environments: [macbookAccess] });
    await using _screen = await renderPage();
    await focus();
    await expect.element(page.getByRole("button", { name: control })).toHaveFocus();

    show(readyView(after));

    await expect.element(page.getByRole("button", { name: control })).not.toBeInTheDocument();
    await vi.waitFor(() => expect(document.activeElement?.id).toBe(section));
  },
);

const memoryFile = Schema.decodeSync(SharedContextPreviewResult)({
  kind: "preview",
  previewId: "preview-a",
  rootId: "root-a",
  atRevision: 4,
  entries: [
    {
      accountId: "account-a",
      previewId: "preview-a",
      environmentId: macbook,
      bindingId: "binding-a",
      sharedProjectId: "project-a",
      generation: 1,
      artifact: {
        artifactKey: "artifact-a",
        rootId: "root-a",
        relativePath: "memory.md",
        format: "markdown-memory",
        parserVersion: "1",
        byteLength: 8,
        revision: "a".repeat(64),
      },
      fingerprint: "a".repeat(64),
      reviewedMaskedText: "Review A",
      textComplete: true,
      maskedByteLength: 8,
      nextTextOffset: null,
      masking: [],
      sourceKind: "memory",
      ranges: [{ first: 0, last: 0 }],
    },
  ],
  outcomes: [],
  coverage: "complete",
  continuation: null,
  limitations: [],
  omittedEntries: 0,
  omittedOutcomes: 0,
  responseMaxBytes: 131072,
  volume: { visitedEntries: 1, contentFilesRead: 1, contentBytesRead: 8, reviewedBytes: 8 },
});
const importable = {
  overview: {
    controls: { ...controls, providerRoots: [claudeHome] },
    sharedProjects: [{ sharedProjectId: "project-a", name: "CoCode", changedAt: 1 }],
    links: [
      {
        environmentId: macbook,
        localProjectId: checkout.id,
        sharedProjectId: "project-a",
        generation: 1,
        state: "active",
        captureEnabled: true,
        captureChangedAt: 1,
      },
    ],
  },
  environments: [macbookAccess],
  projects: [checkout],
} satisfies Parameters<typeof setup>[0];

async function openImportReview() {
  relay.preview = () => Effect.succeed(memoryFile);
  await userEvent.click(
    page.getByRole("button", { name: "Review files: Claude home on MacBook Pro" }),
  );
  const review = page.getByRole("dialog", { name: "Review import · Claude home" });
  await userEvent.click(review.getByRole("button", { name: "Build preview" }));
  await userEvent.click(review.getByRole("switch", { name: "Select memory.md" }));
  return review;
}

it("[control:sc-flow-import-busy] SCP-FLOW keeps the import review open while it approves", async () => {
  setup(importable);
  appAtomRegistry.set(managedRelaySessionAtom, session);
  await using _screen = await renderPage();
  await openView("Sources and Day dream");
  const review = await openImportReview();
  relay.control = () => Effect.never;

  await userEvent.click(review.getByRole("button", { name: "Approve selected import" }));
  await userEvent.keyboard("{Escape}");

  await expect.element(review).toBeVisible();
  await expect.element(review.getByRole("button", { name: "Close" })).toBeDisabled();
});

const nightly = {
  _tag: "scheduled-task",
  environmentId: macbook,
  scheduledTaskId: ScheduledTaskId.make("task-a"),
} satisfies ExposureTarget;
const renderTaskSharing = () =>
  render(
    <RegistryContext.Provider value={activeRegistry}>
      <SharedContextDestinationControl
        target={nightly}
        label="Nightly review"
        localProjectId={checkout.id}
        onManage={() => undefined}
      />
    </RegistryContext.Provider>,
  );
const taskSharing = () =>
  page.getByRole("switch", { name: "Sharing for “Nightly review” on MacBook Pro" });

it("[control:sc-flow-task-sharing] SCP-FLOW turns on task sharing through the flow confirm step", async () => {
  setup({ overview: checkable.overview, environments: [macbookAccess] });
  const sent: Array<Parameters<typeof relay.control>[0]> = [];
  relay.control = (input) => {
    sent.push(input);
    return Effect.succeed(applied);
  };
  await using _screen = await renderTaskSharing();

  await expect.element(page.getByText("Not shared · project not linked")).toBeVisible();
  await userEvent.click(taskSharing());
  const confirm = page.getByRole("dialog", { name: "Turn sharing on" });
  await expect
    .element(
      confirm.getByText(
        "Turn sharing on for “Nightly review” on MacBook Pro? It receives shared context only after you link its project.",
      ),
    )
    .toBeVisible();
  await userEvent.click(confirm.getByRole("button", { name: "Turn sharing on" }));

  await expect.element(confirm).not.toBeInTheDocument();
  expect(sent).toEqual([
    {
      session,
      command: { _tag: "set-exposure", target: nightly, enabled: true },
      busyScope: { kind: "row", key: expect.stringMatching(/^destination:/) },
    },
  ]);
});

it("[control:sc-flow-task-refreshing] SCP-FLOW holds the task sharing switch while the account refreshes", async () => {
  setup({
    overview: checkable.overview,
    environments: [macbookAccess],
    view: { refreshing: true },
  });
  await using _screen = await renderTaskSharing();

  await expect.element(taskSharing()).toBeDisabled();
});

it("[control:sc-perm-request-review] SCP-PERM holds Review files on an import request while its environment is not connected", async () => {
  setup({
    overview: {
      controls: { ...controls, providerRoots: [claudeHome] },
      sharedProjects: [{ sharedProjectId: "project-a", name: "CoCode", changedAt: 1 }],
      pendingRequests: [
        {
          requestId: "request-a",
          proposer: { _tag: "thread-agent", threadId: "thread-a", driver: "claudeAgent" },
          environmentId: macbook,
          command: {
            _tag: "authorize-import",
            environmentId: macbook,
            previewId: "preview-a",
            rootId: "root-a",
            sharedProjectId: "project-a",
            selections: [],
          },
          state: "pending",
          changedAt: 1,
        },
      ],
    },
    environments: [{ ...macbookAccess, connected: false }],
  });
  await using _screen = await renderPage();
  const attention = document.getElementById("shared-context-attention");
  if (attention === null) throw new Error("The attention section did not render.");

  await expect
    .element(
      page.getByRole("button", {
        name: /^Review files: .+ · Import from Claude home into CoCode$/,
      }),
    )
    .toBeDisabled();
  await expect
    .element(
      page.elementLocator(attention).getByText("Connect to MacBook Pro from this device first.", {
        exact: true,
      }),
    )
    .toBeVisible();
});

const heldStatus = Schema.decodeSync(SharedContextStatusResult)({
  projectId: checkout.id,
  localProjects: [],
  distillOffers: [],
  availability: { kind: "held", accountId: "account-a", reason: "account-switched" },
  link: { kind: "unlinked" },
  uploads: { pending: 0, rejected: 0, held: [] },
});

const loadedMemories = () => {
  const loaded = readyView();
  return {
    ...loaded,
    recordKinds: SharedContextPage.RECORD_FILTERS.memories.kinds,
    data: { ...loaded.data, records: [memory] },
  };
};

it.each([
  { outcome: "the new rows arrive", end: loadedMemories(), shown: claim, hidden: [candidate] },
  {
    outcome: "the new filter fails",
    end: readyView({ view: { refreshError: "Offline." } }),
    shown: SharedContextPage.LABELS.filterFailed,
    hidden: [claim, candidate],
  },
])(
  "[control:sc-web-filter-label] SCP-FILTER-PENDING keeps the loaded rows under their pressed filter while a new filter loads, then presses the new filter when $outcome",
  async ({ end, shown, hidden }) => {
    setup();
    await using _screen = await renderPage();
    const filters = page.getByRole("group", { name: "Memories and plans filter" });
    const all = filters.getByRole("button", { name: "All", exact: true });
    const memories = filters.getByRole("button", { name: "Memories", exact: true });

    await userEvent.click(memories);
    show(readyView({ view: { refreshing: true } }));

    await expect.element(page.getByText(candidate)).toBeVisible();
    await expect.element(all).toHaveAttribute("aria-pressed", "true");
    await expect.element(memories).toHaveAttribute("aria-pressed", "false");
    await expect.element(filters).toHaveAttribute("aria-busy", "true");

    show(end);

    await expect.element(memories).toHaveAttribute("aria-pressed", "true");
    await expect.element(all).toHaveAttribute("aria-pressed", "false");
    await expect.element(filters).toHaveAttribute("aria-busy", "false");
    await expect.element(page.getByText(shown)).toBeVisible();
    for (const text of hidden) await expect.element(page.getByText(text)).not.toBeInTheDocument();
  },
);

const fillShare = (meter: Element) => {
  const fill = meter.querySelector('[data-slot="meter-fill"]');
  return fill === null
    ? null
    : fill.getBoundingClientRect().width / meter.getBoundingClientRect().width;
};

it.each([
  {
    name: "a quarter of the limit",
    usage: { storedBytes: 6_710_886, limitBytes: 26_214_400, state: "ok" },
    text: "6.4 MB of 25 MB used",
    fill: 0.256,
  },
  {
    name: "an empty archive",
    usage: { storedBytes: 0, limitBytes: 26_214_400, state: "ok" },
    text: "0 KB of 25 MB used",
    fill: null,
  },
  {
    name: "no limit",
    usage: { storedBytes: 1_048_576, limitBytes: null, state: "ok" },
    text: "1 MB used. No archive limit is set.",
    fill: undefined,
  },
] satisfies ReadonlyArray<{
  readonly name: string;
  readonly usage: OverviewInput["usage"];
  readonly text: string;
  readonly fill: number | null | undefined;
}>)(
  "[control:sc-web-usage-text] SCP-METER states archive usage as text and draws a fill only for stored bytes: $name",
  async ({ usage, text, fill }) => {
    setup({ overview: { usage } });
    await using _screen = await renderPage();
    const meter = page.getByRole("meter", { name: "Archive usage" });

    await expect.element(page.getByText(text, { exact: true })).toBeVisible();
    if (fill === undefined) {
      await expect.element(meter).not.toBeInTheDocument();
      return;
    }
    await expect.element(meter).toHaveAttribute("aria-valuetext", text);
    const share = fillShare(meter.element());
    if (fill === null) expect(share).toBeNull();
    else expect(share).toBeCloseTo(fill, 2);
  },
);

it.each([
  {
    step: "a forget preview",
    open: async () => {
      await userEvent.click(page.getByRole("button", { name: `More actions: ${claim}` }));
      await userEvent.click(page.getByRole("menuitem", { name: `Forget: ${claim}` }));
    },
    title: "Forget this memory?",
    confirm: "Forget memory",
  },
  {
    step: "a clear held data confirm",
    open: async () => {
      await openView("Devices and sync");
      await userEvent.click(page.getByRole("button", { name: "Check MacBook Pro" }));
      await userEvent.click(page.getByRole("button", { name: "Clear held data on MacBook Pro" }));
    },
    title: "Clear held data",
    confirm: "Clear held data",
  },
])(
  "[control:sc-web-confirm-role] SCP-CONFIRM-ROLE opens $step as an alert dialog",
  async ({ open, title, confirm }) => {
    setup(checkable);
    relay.status = () => Effect.succeed(heldStatus);
    await using _screen = await renderPage();

    await open();

    const dialog = page.getByRole("alertdialog", { name: title });
    await expect.element(dialog).toBeVisible();
    await expect.element(dialog.getByRole("button", { name: confirm })).toBeEnabled();
    expect(dialogParts()).toEqual(["alert-dialog-backdrop", "alert-dialog-popup"]);
  },
);

it("[control:sc-web-check-wins] SCP-CHECK-WINS shows the relay received time on open and a later held Check on the environment row", async () => {
  setup({
    ...checkable,
    overview: {
      readAt: "2026-11-07T09:30:00.000Z",
      environments: [
        {
          environmentId: macbook,
          state: "bound",
          lastSyncedRevision: null,
          sync: { revision: 4, receivedAt: "2026-11-07T09:26:00.000Z" },
        },
      ],
    },
  });
  relay.status = () => Effect.succeed(heldStatus);
  await using _screen = await renderPage();
  await openView("Devices and sync");

  await expect
    .element(page.getByText(/^In sync with your account\. Received 4 min ago, as of .+\.$/))
    .toBeVisible();
  await userEvent.click(page.getByRole("button", { name: "Check MacBook Pro" }));

  await expect.element(page.getByText(/^Sync held\. Checked .+\.$/)).toBeVisible();
});

it("[control:sco-s2-focus-handoff-web] switches 3 views with zero URL view state, consumes focus handoff once, and discards stale or cross-session handoffs", async () => {
  setup({
    overview: {
      sharedProjects: [{ sharedProjectId: "project-a", name: "CoCode", changedAt: 1 }],
      environments: [{ environmentId: macbook, state: "bound", lastSyncedRevision: 4 }],
    },
    environments: [macbookAccess],
    projects: [checkout],
  });
  const startHref = window.location.href;

  // 1. Default view is Overview (only its 3 sections mounted); switching tabs keeps 0 URL view state.
  {
    await using _screen = await renderPage();
    expect(document.getElementById("shared-context")).not.toBeNull();
    expect(document.getElementById("shared-context-day-dream")).toBeNull();
    expect(document.getElementById("shared-context-environments")).toBeNull();

    await openView("Sources and Day dream");
    expect(document.getElementById("shared-context-day-dream")).not.toBeNull();
    expect(document.getElementById("shared-context")).toBeNull();
    expect(window.location.href).toBe(startHref);

    await openView("Devices and sync");
    expect(document.getElementById("shared-context-environments")).not.toBeNull();
    expect(document.getElementById("shared-context-day-dream")).toBeNull();
    expect(window.location.href).toBe(startHref);
  }

  // 2. Cold focus handoff opens Devices & expands folded History once without mounting records first, focuses it, and leaves 0 URL state.
  relay.pageAtomOptions = [];
  requestSharedContextFocus(
    { view: "devices", section: "history", sessionKey: "session-a" },
    appAtomRegistry,
  );
  {
    await using _screen = await renderPage();
    await vi.waitFor(() => {
      expect(document.getElementById("shared-context-history")).not.toBeNull();
      expect(document.activeElement?.id).toBe("shared-context-history");
    });
    await expect
      .element(page.getByRole("button", { name: "Delete account archive" }))
      .toBeVisible();
    expect(relay.pageAtomOptions.length).toBeGreaterThan(0);
    expect(relay.pageAtomOptions.every((options) => !options?.records)).toBe(true);
    expect(window.location.href).toBe(startHref);
  }

  // 3. Subsequent visit opens Overview cleanly (the prior handoff was consumed once).
  {
    await using _screen = await renderPage();
    expect(document.getElementById("shared-context")).not.toBeNull();
    expect(document.getElementById("shared-context-history")).toBeNull();
  }

  // 4. Cross-session handoff is discarded and never moves focus on a later visit.
  requestSharedContextFocus(
    { view: "sources", section: "projects", sessionKey: "session-other" },
    appAtomRegistry,
  );
  {
    await using _screen = await renderPage();
    expect(document.getElementById("shared-context")).not.toBeNull();
    expect(document.getElementById("shared-context-projects")).toBeNull();
  }
  expect(SharedContextPage.consumeFocus("session-other")).toBeNull();

  // 5. Superseded / cancelled handoff cleared on unmount never fires on a later visit.
  {
    await using _screen = await renderPage();
    requestSharedContextFocus(
      { view: "sources", section: "dayDream", sessionKey: "session-other" },
      appAtomRegistry,
    );
  }
  expect(SharedContextPage.consumeFocus("session-other")).toBeNull();
});

it("shows Rename for shared projects only when capabilities.renameSharedProject is supported and uses Topic vocabulary", async () => {
  const sent: Array<Parameters<typeof relay.control>[0]> = [];
  const projectOverview: Partial<OverviewInput> = {
    sharedProjects: [{ sharedProjectId: "project-a", name: "CoCode", changedAt: 1 }],
    links: [
      {
        environmentId: macbook,
        localProjectId: checkout.id,
        sharedProjectId: "project-a",
        generation: 1,
        state: "active",
        captureEnabled: true,
        captureChangedAt: 1,
      },
    ],
  };

  // Without capability: Rename is hidden.
  setup({ overview: projectOverview, environments: [macbookAccess], projects: [checkout] });
  {
    await using _screen = await renderPage();
    await openView("Sources and Day dream");
    await expect
      .element(page.getByRole("button", { name: "Rename CoCode" }))
      .not.toBeInTheDocument();
    expect(document.body.textContent).not.toContain("Workstream");
  }

  // With capability: Rename opens form dialog and dispatches rename-shared-project.
  setup({
    overview: { ...projectOverview, capabilities: { renameSharedProject: true } },
    environments: [macbookAccess],
    projects: [checkout],
  });
  relay.control = (input) => {
    sent.push(input);
    return Effect.succeed(applied);
  };
  {
    await using _screen = await renderPage();
    await openView("Sources and Day dream");
    await userEvent.click(page.getByRole("button", { name: "Rename CoCode" }));
    const dialog = page.getByRole("dialog", { name: "Rename shared project" });
    await expect.element(dialog).toBeVisible();
    await userEvent.fill(dialog.getByRole("textbox", { name: "Name" }), "CoCode Core");
    await userEvent.click(dialog.getByRole("button", { name: "Rename project" }));
    await expect.element(dialog).not.toBeInTheDocument();
    expect(sent).toEqual([
      {
        session,
        command: {
          _tag: "rename-shared-project",
          sharedProjectId: "project-a",
          name: "CoCode Core",
          expectedChangedAt: 1,
        },
        busyScope: { kind: "row", key: expect.stringMatching(/^project:/) },
      },
    ]);
  }

  // Devices and sync -> History lists excluded threads (including deleted ones) and lets users turn capture back on to free the slot.
  sent.length = 0;
  setup({
    overview: {
      ...projectOverview,
      capabilities: { threadCaptureExclusion: true },
      excludedThreads: [{ environmentId: macbook, threadId: "deleted-thread-42", excludedAt: 7 }],
    },
    environments: [macbookAccess],
    projects: [checkout],
  });
  relay.control = (input) => {
    sent.push(input);
    return Effect.succeed(applied);
  };
  {
    await using _screen = await renderPage();
    await openView("Devices and sync");
    await userEvent.click(page.getByRole("button", { name: /History/ }));
    await userEvent.click(
      page.getByRole("button", { name: /Turn capture on: Unknown thread · MacBook Pro/ }),
    );
    const confirm = page.getByRole("dialog", { name: "Turn capture on" });
    await expect.element(confirm).toBeVisible();
    await userEvent.click(confirm.getByRole("button", { name: "Turn capture on" }));
    await expect.element(confirm).not.toBeInTheDocument();
    expect(sent).toEqual([
      {
        session,
        command: {
          _tag: "set-thread-capture",
          environmentId: macbook,
          threadId: "deleted-thread-42",
          enabled: true,
        },
        busyScope: { kind: "row", key: `excluded-thread:${macbook}:deleted-thread-42` },
      },
    ]);
  }
});

it("[control:b02-batch-client-web] supports one-tap review accept, hides batch UI on legacy relays, runs batch dismiss and bulk forget preview, guards destructive requests, and keeps 0 URL state", async () => {
  const initialSearch = window.location.search;
  const initialHash = window.location.hash;
  const suggestionTwo = decodeSharedRecord({
    recordId: "review-b",
    revision: 1,
    changedAt: 1,
    author: { _tag: "routine", runId: "run-a", claimEpoch: 1 },
    body: {
      _tag: "review-item",
      reason: "uncertain-conflict",
      scope: { _tag: "personal" },
      candidate: "Prefer vp run check:changed before pushing.",
      sources: [],
      contests: null,
    },
  });
  const memoryTwo = decodeSharedRecord({
    recordId: "memory-b",
    revision: 1,
    changedAt: 1,
    author: { _tag: "routine", runId: "run-a", claimEpoch: 1 },
    body: {
      _tag: "memory",
      scope: { _tag: "personal" },
      claim: "Keep tests deterministic with Deferred.",
      basis: "repository-observation",
      evidence: [],
    },
  });
  const sent: Array<Parameters<typeof relay.control>[0]> = [];
  const queries: Array<Parameters<typeof relay.query>[0]> = [];

  setup({
    overview: { reviewItems: 1 },
    view: {
      recordKinds: ["review-item", "plan-proposal"],
      data: {
        overview: decodeAccountOverview({ ...baseOverview, reviewItems: 1 }),
        records: [suggestion],
        nextRecords: null,
        contestedRecords: { kind: "loaded", records: [] },
        importGrants: [],
        nextImportGrants: null,
      },
    },
  });
  relay.control = (input) => {
    sent.push(input);
    return Effect.succeed(applied);
  };
  {
    await using _screen = await renderPage();
    await expect.element(page.getByRole("button", { name: "Select all" })).not.toBeInTheDocument();
    await expect.element(page.getByRole("checkbox")).not.toBeInTheDocument();
    await userEvent.click(page.getByRole("button", { name: `Accept: ${candidate}` }));
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    expect(sent).toEqual([
      {
        session,
        command: {
          _tag: "resolve-review",
          reviewItem: { recordId: "review-a", revision: 1 },
          resolution: "accept-candidate",
        },
        busyScope: { kind: "row", key: "record:review-a" },
      },
    ]);
  }

  sent.length = 0;
  const capableReviewOverview: Partial<OverviewInput> = {
    capabilities: { batchControl: true },
    reviewItems: 2,
    pendingRequests: [
      {
        requestId: "req-forget",
        environmentId: macbook,
        proposer: { _tag: "routine", runId: "run-a" },
        state: "pending",
        changedAt: 2,
        command: {
          _tag: "forget-memory",
          record: { recordId: "memory-a", revision: 1 },
          previewDigest: "a".repeat(64),
        },
      },
    ],
  };
  const decodedCapableOverview = decodeAccountOverview({
    ...baseOverview,
    ...capableReviewOverview,
  });
  setup({
    overview: capableReviewOverview,
    view: {
      recordKinds: ["review-item", "plan-proposal"],
      data: {
        overview: decodedCapableOverview,
        records: [suggestion, suggestionTwo],
        nextRecords: null,
        contestedRecords: { kind: "loaded", records: [] },
        importGrants: [],
        nextImportGrants: null,
      },
    },
  });
  relay.control = (input) => {
    sent.push(input);
    return Effect.succeed(
      decodeControlReceipt({
        actor: "account-a",
        accountRevision: 6,
        outcome: {
          _tag: "batch",
          items: [
            { _tag: "applied", refs: [{ _tag: "record", recordId: "review-a" }] },
            { _tag: "rejected", reason: "stale-revision" },
          ],
        },
      }),
    );
  };
  {
    await using _screen = await renderPage();
    await userEvent.click(page.getByRole("button", { name: "Select all", exact: true }));
    const recordsToolbar = page.getByRole("region", { name: "Selected records" });
    await expect.element(recordsToolbar).toBeVisible();
    await expect.element(recordsToolbar.getByText("2 selected")).toBeVisible();
    expect(window.location.search).toBe(initialSearch);
    expect(window.location.hash).toBe(initialHash);

    await userEvent.click(recordsToolbar.getByRole("button", { name: "Dismiss", exact: true }));
    expect(sent).toHaveLength(1);
    expect(sent[0]?.command).toEqual({
      _tag: "batch-control",
      items: [
        {
          _tag: "resolve-review",
          reviewItem: { recordId: "review-a", revision: 1 },
          resolution: "dismiss",
        },
        {
          _tag: "resolve-review",
          reviewItem: { recordId: "review-b", revision: 1 },
          resolution: "dismiss",
        },
      ],
    });
    await expect.element(recordsToolbar.getByText("1 selected")).toBeVisible();

    sent.length = 0;
    await userEvent.click(page.getByRole("button", { name: "Select all requests" }));
    const requestsToolbar = page.getByRole("region", { name: "Selected requests" });
    await expect.element(requestsToolbar).toBeVisible();
    await expect
      .element(requestsToolbar.getByRole("button", { name: "Approve" }))
      .not.toBeInTheDocument();
    await expect
      .element(requestsToolbar.getByText(/Destructive requests must be reviewed one by one/))
      .toBeVisible();
    await userEvent.click(requestsToolbar.getByRole("button", { name: "Reject", exact: true }));
    expect(sent[0]?.command).toEqual({
      _tag: "batch-control",
      items: [{ _tag: "decide-control-request", requestId: "req-forget", decision: "reject" }],
    });
  }

  sent.length = 0;
  queries.length = 0;
  const batchDigest = "b".repeat(64);
  const capableMemoriesOverview = decodeAccountOverview({
    ...baseOverview,
    capabilities: { batchControl: true },
  });
  setup({
    overview: { capabilities: { batchControl: true } },
    view: {
      recordKinds: ["memory", "correction"],
      data: {
        overview: capableMemoriesOverview,
        records: [memory, memoryTwo],
        nextRecords: null,
        contestedRecords: { kind: "loaded", records: [] },
        importGrants: [],
        nextImportGrants: null,
      },
    },
  });
  relay.query = (input) => {
    queries.push(input);
    return Effect.succeed(
      decodeQueryResult({
        _tag: "forget-batch-preview",
        preview: {
          records: [
            { recordId: "memory-a", revision: 1 },
            { recordId: "memory-b", revision: 1 },
          ],
          units: [{ sourceUnitId: "unit-1" }],
          collateral: [],
          digest: batchDigest,
        },
      }),
    );
  };
  relay.control = (input) => {
    sent.push(input);
    return Effect.succeed(
      decodeControlReceipt({
        actor: "account-a",
        accountRevision: 7,
        outcome: {
          _tag: "batch",
          items: [{ _tag: "applied", refs: [{ _tag: "suppression", suppressionId: "sup-1" }] }],
        },
      }),
    );
  };
  {
    await using _screen = await renderPage();
    await userEvent.click(page.getByRole("button", { name: "Select all", exact: true }));
    const recordsToolbar = page.getByRole("region", { name: "Selected records" });
    await userEvent.click(recordsToolbar.getByRole("button", { name: "Forget", exact: true }));
    const dialog = page.getByRole("alertdialog", { name: "Forget 2 memories?" });
    await expect.element(dialog).toBeVisible();
    await expect.element(dialog.getByText(/1 evidence item/)).toBeVisible();
    await userEvent.click(dialog.getByRole("button", { name: "Forget 2 memories" }));
    await expect.element(dialog).not.toBeInTheDocument();
    expect(queries.map((entry) => entry.query)).toEqual([
      {
        _tag: "forget-batch-preview",
        records: [
          { recordId: "memory-a", revision: 1 },
          { recordId: "memory-b", revision: 1 },
        ],
      },
    ]);
    expect(sent[0]?.command).toEqual({
      _tag: "batch-control",
      items: [
        {
          _tag: "forget-memories",
          records: [
            { recordId: "memory-a", revision: 1 },
            { recordId: "memory-b", revision: 1 },
          ],
          previewDigest: batchDigest,
        },
      ],
    });
    await expect.element(recordsToolbar).not.toBeInTheDocument();
    expect(window.location.search).toBe(initialSearch);
    expect(window.location.hash).toBe(initialHash);
  }
});
