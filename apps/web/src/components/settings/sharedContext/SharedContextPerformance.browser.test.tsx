import {
  AVAILABLE_CONNECTION_STATE,
  PrimaryConnectionTarget,
  type ConnectionCatalogEntry,
} from "@cocode/client-runtime/connection";
import {
  ManagedRelay,
  SharedContextAccountCache,
  createManagedRelaySession,
  managedRelaySessionAtom,
  type SharedContextFlow,
} from "@cocode/client-runtime/relay";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@cocode/client-runtime/state/models";
import {
  AuthFilesystemReadScope,
  AuthSettingsWriteScope,
  AuthStandardClientScopes,
} from "@cocode/contracts/auth";
import { EnvironmentId, ProjectId, ScheduledTaskId, ThreadId } from "@cocode/contracts/baseSchemas";
import type { FilesystemBrowseEntry, FilesystemBrowseResult } from "@cocode/contracts/filesystem";
import { ServerConfig } from "@cocode/contracts/server";
import {
  AccountOverview,
  AccountQueryResult,
  ControlReceipt,
  OVERVIEW_SUPPRESSION_LIMIT,
  SharedRecord,
  Suppression,
  SuppressionsResult,
  type AccountQuery,
  type ExposureTarget,
  type SuppressionsQuery,
} from "@cocode/contracts/sharedContext";
import { SharedContextStatusResult } from "@cocode/contracts/sharedContextRpc";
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
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

vi.stubEnv("VITE_COCODE_RELAY_URL", "https://relay.example.test");

const [
  { act, fakeTimers, render },
  { sharedContextAccount, sharedContextLocal },
  { environmentCatalog },
  { connectionAtomRuntime },
  { runtime },
  { appAtomRegistry },
  { filesystemEnvironment },
  { serverEnvironment },
  { environmentSession },
  { environmentShell },
  { environmentThreadShells },
  { SharedContextDestinationControl },
  { RecordsSection, SummarySection },
  { SharedContextSettingsPage },
] = await Promise.all([
  import("../../../../test/render"),
  import("../../../cloud/sharedContextState"),
  import("../../../connection/catalog"),
  import("../../../connection/runtime"),
  import("../../../lib/runtime"),
  import("../../../rpc/atomRegistry"),
  import("../../../state/filesystem"),
  import("../../../state/server"),
  import("../../../state/session"),
  import("../../../state/shell"),
  import("../../../state/threads"),
  import("../SharedContextDestinationControl"),
  import("./SharedContextSections"),
  import("./SharedContextSettingsPage"),
]);

type RelayClient = ManagedRelay.ManagedRelayClient["Service"];
type StatusRun = (typeof sharedContextLocal)["status"]["run"];
type RemoveHeldRun = (typeof sharedContextLocal)["removeHeld"]["run"];
type OverviewInput = typeof AccountOverview.Encoded;

interface BrowseRequest {
  readonly environmentId: EnvironmentId;
  readonly partialPath: string;
  readonly deferred: PromiseWithResolvers<FilesystemBrowseResult>;
  aborted: boolean;
}

const decodeServerConfig = Schema.decodeSync(ServerConfig);
const realRelay = await runtime.runPromise(ManagedRelay.ManagedRelayClient);

const harness: {
  sharedContextQuery: RelayClient["sharedContextQuery"];
  sharedContextControl: RelayClient["sharedContextControl"];
  querySuppressions: NonNullable<RelayClient["querySuppressions"]>;
  status: (input: Parameters<StatusRun>[1]) => ReturnType<StatusRun>;
  removeHeld: (input: Parameters<RemoveHeldRun>[1]) => ReturnType<RemoveHeldRun>;
  threadsAtom: Atom.Writable<ReadonlyArray<EnvironmentThreadShell>>;
  browseRequests: Array<BrowseRequest>;
} = {
  sharedContextQuery: () => Effect.die("unconfigured sharedContextQuery"),
  sharedContextControl: () => Effect.die("unconfigured sharedContextControl"),
  querySuppressions: () => Effect.die("unconfigured querySuppressions"),
  status: () => Effect.never,
  removeHeld: () => Effect.void,
  threadsAtom: Atom.make<ReadonlyArray<EnvironmentThreadShell>>([]).pipe(Atom.keepAlive),
  browseRequests: [],
};

const recordsSectionSpy = vi.spyOn(
  RecordsSection as unknown as { type: (...args: unknown[]) => unknown },
  "type",
);
const summarySectionSpy = vi.spyOn(
  SummarySection as unknown as { type: (...args: unknown[]) => unknown },
  "type",
);

vi.spyOn(realRelay, "sharedContextQuery").mockImplementation((input) =>
  harness.sharedContextQuery(input),
);
vi.spyOn(realRelay, "sharedContextControl").mockImplementation((input) =>
  harness.sharedContextControl(input),
);
if (realRelay.querySuppressions !== undefined) {
  vi.spyOn(realRelay, "querySuppressions").mockImplementation((input) =>
    harness.querySuppressions(input),
  );
}
vi.spyOn(realRelay, "listEnvironments").mockImplementation(() =>
  Effect.succeed({ environments: [] }),
);
vi.spyOn(sharedContextLocal.status, "run").mockImplementation((_registry, input) =>
  harness.status(input),
);
vi.spyOn(sharedContextLocal.removeHeld, "run").mockImplementation((_registry, input) =>
  harness.removeHeld(input),
);
vi.spyOn(environmentThreadShells.quietThreadShellsAtom, "read").mockImplementation((get) =>
  get(harness.threadsAtom),
);
vi.spyOn(filesystemEnvironment, "browse").mockImplementation(
  (target) =>
    Atom.make(() => {
      const request: BrowseRequest = {
        environmentId: target.environmentId,
        partialPath: target.input.partialPath,
        deferred: Promise.withResolvers<FilesystemBrowseResult>(),
        aborted: false,
      };
      harness.browseRequests.push(request);
      return Effect.promise(() => request.deferred.promise).pipe(
        Effect.onInterrupt(() =>
          Effect.sync(() => {
            request.aborted = true;
          }),
        ),
      );
    }) as unknown as ReturnType<typeof filesystemEnvironment.browse>,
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

const userToken = (sub: string) => {
  const encode = (value: unknown) =>
    btoa(JSON.stringify(value)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
  return `${encode({ alg: "ES256", typ: "JWT" })}.${encode({ sub, role: "authenticated", aud: "authenticated" })}.c2lnbmF0dXJl`;
};

const decodeResult = Schema.decodeSync(AccountQueryResult);
const decodeReceipt = Schema.decodeSync(ControlReceipt);
const decodeSuppression = Schema.decodeSync(Suppression);
const decodeSuppressionsResult = Schema.decodeSync(SuppressionsResult);
const decodeStatus = Schema.decodeSync(SharedContextStatusResult);

const macbook = EnvironmentId.make("env-a");
const macMini = EnvironmentId.make("env-b");
const checkoutId = ProjectId.make("checkout-a");
const macbookAccess: SharedContextFlow.EnvironmentAccess = {
  environmentId: macbook,
  name: "MacBook Pro",
  connected: true,
  canWriteSettings: true,
  canReadFiles: true,
};
const macMiniAccess: SharedContextFlow.EnvironmentAccess = {
  environmentId: macMini,
  name: "Mac mini",
  connected: true,
  canWriteSettings: true,
  canReadFiles: true,
};
const checkout: EnvironmentProject = {
  id: checkoutId,
  environmentId: macbook,
  title: "cocode",
  workspaceRoot: "/work/cocode",
  defaultModelSelection: null,
  scripts: [],
  createdAt: "2026-11-01T00:00:00.000Z",
  updatedAt: "2026-11-01T00:00:00.000Z",
};

const baseControls: OverviewInput["controls"] = {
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
};

const makeOverview = (patch: Partial<OverviewInput> = {}) =>
  decodeResult({
    _tag: "overview",
    overview: {
      accountId: "account-a",
      revision: 4,
      readAt: "2026-11-07T09:30:00.000Z",
      controls: baseControls,
      sharedProjects: [],
      links: [],
      environments: [{ environmentId: macbook, state: "bound", lastSyncedRevision: 4 }],
      runs: [],
      deletions: [],
      suppressions: [],
      pendingRequests: [],
      reviewItems: 0,
      usage: { storedBytes: 6_710_886, limitBytes: 26_214_400, state: "ok" },
      ...patch,
    },
  });

const reviewRecord = (recordId: string, candidateText: string): typeof SharedRecord.Encoded => ({
  recordId,
  revision: 1,
  changedAt: 1,
  author: { _tag: "routine", runId: "run-a", claimEpoch: 1 },
  body: {
    _tag: "review-item",
    reason: "uncertain-conflict",
    scope: { _tag: "personal" },
    candidate: candidateText,
    sources: [],
    contests: null,
  },
});

const memoryRecord = (recordId: string, claimText: string): typeof SharedRecord.Encoded => ({
  recordId,
  revision: 1,
  changedAt: 1,
  author: { _tag: "user", accountId: "account-a" },
  body: {
    _tag: "memory",
    scope: { _tag: "personal" },
    claim: claimText,
    basis: "owner-input",
    evidence: [],
  },
});

const makeRecords = (records: ReadonlyArray<typeof SharedRecord.Encoded>) =>
  decodeResult({ _tag: "records", records, next: null });

const makeSuppression = (id: string, recordId: string, changedAt = 1) =>
  decodeSuppression({
    suppressionId: id,
    record: { recordId, revision: 1 },
    units: [],
    claimFingerprint: "a".repeat(64),
    state: "active",
    changedAt,
  });

const unreachable = new ManagedRelay.ManagedRelaySharedContextError({
  operation: "query",
  failure: "relay-unreachable",
  cause: "network down",
});

const appliedRecordReceipt = decodeReceipt({
  actor: "account-a",
  accountRevision: 5,
  outcome: { _tag: "applied", refs: [{ _tag: "record", recordId: "review-a" }] },
});

const browseResult = (paths: ReadonlyArray<string>): FilesystemBrowseResult => ({
  parentPath: "~/",
  entries: paths.map((fullPath): FilesystemBrowseEntry => ({
    name: fullPath.split("/").at(-1) ?? fullPath,
    fullPath,
  })),
});

function setup(
  options: {
    readonly environments?: ReadonlyArray<SharedContextFlow.EnvironmentAccess>;
    readonly projects?: ReadonlyArray<EnvironmentProject>;
    readonly threads?: ReadonlyArray<EnvironmentThreadShell>;
  } = {},
) {
  activeCleanup?.dispose();
  const created = createSeededRegistry(
    options.environments ?? [macbookAccess],
    options.projects ?? [checkout],
  );
  activeRegistry = created.registry;
  activeCleanup = created.stack;
  const session = createManagedRelaySession({
    accountId: "account-a",
    readClerkToken: async () => userToken("account-a"),
  });
  appAtomRegistry.set(managedRelaySessionAtom, session);
  appAtomRegistry.set(harness.threadsAtom, options.threads ?? []);
  harness.browseRequests = [];
  recordsSectionSpy.mockClear();
  summarySectionSpy.mockClear();
  harness.status = () => Effect.never;
  harness.removeHeld = () => Effect.void;
  harness.sharedContextQuery = () => Effect.succeed(makeOverview());
  harness.sharedContextControl = () => Effect.succeed(appliedRecordReceipt);
  harness.querySuppressions = () =>
    Effect.succeed(
      decodeSuppressionsResult({ _tag: "suppressions", suppressions: [], next: null }),
    );
  return session;
}

const renderPage = () =>
  render(
    <RegistryContext.Provider value={activeRegistry}>
      <SharedContextSettingsPage />
    </RegistryContext.Provider>,
    { router: "/settings/shared-context" },
  );

const openView = (label: "Overview and memories" | "Sources and Day dream" | "Devices and sync") =>
  userEvent.click(
    page
      .getByRole("group", { name: "Shared context views" })
      .getByRole("button", { name: new RegExp(`^${label}`) }),
  );

it("[control:sco-s1-parallel-lists-web] loads overview and records in parallel without eager imports, stays coherent across delayed responses, locks only the initiating row, and releases row lock on failed reload with retry path", async () => {
  setup();
  const sent: Array<AccountQuery> = [];
  let overviewGate = Promise.withResolvers<AccountQueryResult>();
  let recordsGate = Promise.withResolvers<AccountQueryResult>();
  let mode: "cold" | "gated" | "fail-records" | "answer" = "cold";
  let currentReviews = [
    reviewRecord("review-a", "Candidate A"),
    reviewRecord("review-b", "Candidate B"),
  ];
  let currentRevision = 1;

  harness.sharedContextQuery = ({ query }) => {
    sent.push(query);
    if (query._tag === "overview") {
      if (mode === "cold" || mode === "gated") {
        return Effect.promise(() => overviewGate.promise);
      }
      return Effect.succeed(
        makeOverview({ revision: currentRevision, reviewItems: currentReviews.length }),
      );
    }
    if (query._tag === "records") {
      if (mode === "cold" || mode === "gated") {
        return Effect.promise(() => recordsGate.promise);
      }
      if (mode === "fail-records") {
        return Effect.fail(unreachable);
      }
      return Effect.succeed(makeRecords(currentReviews));
    }
    return Effect.die(`unexpected query ${query._tag}`);
  };
  const controlGates: Array<PromiseWithResolvers<typeof appliedRecordReceipt>> = [
    Promise.withResolvers<typeof appliedRecordReceipt>(),
  ];
  const sentControlCommands: Array<string> = [];
  harness.sharedContextControl = ({ command }) => {
    sentControlCommands.push(command._tag);
    const gate = controlGates.shift() ?? Promise.withResolvers<typeof appliedRecordReceipt>();
    return Effect.promise(() => gate.promise);
  };

  await using _screen = await renderPage();

  // Cold mount starts overview (summary: true) + records in parallel before overview resolves; 0 import-grants.
  await vi.waitFor(() => {
    expect(sent.map((q) => q._tag).toSorted()).toEqual(["overview", "records"]);
  });
  expect(sent.find((q) => q._tag === "overview")).toEqual({ _tag: "overview", summary: true });

  overviewGate.resolve(makeOverview({ revision: 1, reviewItems: 2 }));
  recordsGate.resolve(makeRecords(currentReviews));

  await expect.element(page.getByText("Candidate A")).toBeVisible();
  await expect.element(page.getByText("Candidate B")).toBeVisible();

  // Click Dismiss on row A: ONLY row A locks, sibling row B stays enabled!
  const dismissA = page.getByRole("button", { name: "Dismiss: Candidate A" });
  const dismissB = page.getByRole("button", { name: "Dismiss: Candidate B" });
  const gateA = controlGates[0]!;
  await userEvent.click(dismissA);
  await expect.element(dismissA).toBeDisabled();
  await expect.element(dismissB).toBeEnabled();

  // Clicking enabled row B while row A is in flight queues row B with disabled feedback instead of dropping it!
  const gateB = Promise.withResolvers<typeof appliedRecordReceipt>();
  controlGates.push(gateB);
  await userEvent.click(dismissB);
  await expect.element(dismissB).toBeDisabled();

  // Unchanged-count review change (2 -> 2): overview lands first while records is delayed.
  mode = "gated";
  overviewGate = Promise.withResolvers<AccountQueryResult>();
  recordsGate = Promise.withResolvers<AccountQueryResult>();
  currentRevision = 2;
  currentReviews = [
    reviewRecord("review-b", "Candidate B"),
    reviewRecord("review-c", "Candidate C"),
  ];
  gateA.resolve(appliedRecordReceipt);
  await vi.waitFor(() => {
    expect(sentControlCommands).toHaveLength(2);
  });
  gateB.resolve(appliedRecordReceipt);

  overviewGate.resolve(makeOverview({ revision: 2, reviewItems: 2 }));
  // Must NOT show stale Candidate A under revision 2; shows loading row until records lands.
  await expect.element(page.getByText("Loading memories and plans…")).toBeVisible();
  await expect.element(page.getByText("Candidate A")).not.toBeInTheDocument();

  recordsGate.resolve(makeRecords(currentReviews));
  await expect.element(page.getByText("Candidate B")).toBeVisible();
  await expect.element(page.getByText("Candidate C")).toBeVisible();

  // Inject a records reload failure after an applied receipt: row lock MUST release cleanly and offer Try again!
  mode = "fail-records";
  currentRevision = 3;
  currentReviews = [];
  const gateFail = Promise.withResolvers<typeof appliedRecordReceipt>();
  controlGates.push(gateFail);
  await userEvent.click(page.getByRole("button", { name: "Dismiss: Candidate B" }));
  gateFail.resolve(appliedRecordReceipt);

  await expect.element(page.getByText("Could not load memories and plans")).toBeVisible();
  expect(
    SharedContextAccountCache.flowControlLocked(
      "initiating-row",
      appAtomRegistry.get(sharedContextAccount.busyAtom),
      "record:review-b",
    ),
  ).toBe(false);
  await expect.element(page.getByRole("button", { name: "Change limit" })).toBeEnabled();

  // Retry path recovers cleanly.
  mode = "answer";
  await userEvent.click(page.getByRole("button", { name: "Try again" }));
  await expect.element(page.getByText("No shared records yet.")).toBeVisible();
});

it("[control:sco-s1-browse-target-web] debounces remote folder browse by 250ms, cancels timers on environment switch, and discards stale replies after switch or close/reopen", async () => {
  setup({ environments: [macbookAccess, macMiniAccess] });
  harness.sharedContextQuery = ({ query }) => {
    if (query._tag === "overview") {
      return Effect.succeed(
        makeOverview({
          environments: [
            { environmentId: macbook, state: "bound", lastSyncedRevision: 4 },
            { environmentId: macMini, state: "bound", lastSyncedRevision: 4 },
          ],
        }),
      );
    }
    if (query._tag === "records") return Effect.succeed(makeRecords([]));
    if (query._tag === "import-grants") {
      return Effect.succeed(decodeResult({ _tag: "import-grants", grants: [], next: null }));
    }
    return Effect.die(`unexpected ${query._tag}`);
  };

  await using _screen = await renderPage();
  await openView("Sources and Day dream");
  await expect.element(page.getByRole("button", { name: "Approve folder" })).toBeVisible();

  // Open "Approve a Claude folder" dialog before installing fake timers so Playwright clicks
  // do not pump fake setTimeout ticks inside the 250ms debounce window.
  await userEvent.click(page.getByRole("button", { name: "Approve folder" }));
  await userEvent.click(page.getByRole("menuitem", { name: "Claude folder" }));
  const dialog = page.getByRole("dialog", { name: "Approve a Claude folder" });
  await expect.element(dialog).toBeVisible();

  using _timers = fakeTimers();
  const advanceTime = (ms: number) => act(() => vi.advanceTimersByTime(ms));
  const clickDom = (element: Element) =>
    act(() => {
      if (element instanceof HTMLElement) element.click();
    });
  const selectEnv = async (
    targetDialog: ReturnType<typeof page.getByRole>,
    optionLabel: string,
  ) => {
    await clickDom(targetDialog.getByRole("combobox", { name: "Environment" }).element());
    await clickDom(page.getByRole("option", { name: optionLabel }).element());
    expect(targetDialog.getByRole("combobox", { name: "Environment" }).element()).toHaveTextContent(
      optionLabel,
    );
  };

  // Select MacBook Pro: must NOT fire before 250ms!
  await selectEnv(dialog, "MacBook Pro");
  expect(harness.browseRequests).toHaveLength(0);

  // Advance 100ms then switch environment BEFORE 250ms fires -> MacBook Pro timer cancelled!
  await advanceTime(100);
  expect(harness.browseRequests).toHaveLength(0);
  await selectEnv(dialog, "Mac mini");

  await advanceTime(249);
  expect(harness.browseRequests).toHaveLength(0);
  await advanceTime(1);
  expect(harness.browseRequests).toHaveLength(1);
  expect(harness.browseRequests[0]?.environmentId).toBe(macMini);

  // Switch environment AFTER send (Mac mini request is in-flight).
  const inFlightMini = harness.browseRequests[0]!;
  await selectEnv(dialog, "MacBook Pro");
  await advanceTime(250);
  expect(harness.browseRequests).toHaveLength(2);
  const activeMacbook = harness.browseRequests[1]!;
  expect(activeMacbook.environmentId).toBe(macbook);

  // Resolve stale Mac mini reply AFTER switching to MacBook Pro -> MUST be discarded!
  await act(async () => {
    inFlightMini.deferred.resolve(browseResult(["/mini-stale/.claude"]));
    await Promise.resolve();
  });
  expect(dialog.getByText("/mini-stale/.claude").query()).toBeNull();

  // Resolve active MacBook Pro reply -> displays cleanly!
  await act(async () => {
    activeMacbook.deferred.resolve(browseResult(["/macbook-active/.claude"]));
    await Promise.resolve();
  });
  expect(dialog.getByText("/macbook-active/.claude").element()).toBeVisible();

  // Start another request on MacBook Pro by typing, then close & reopen dialog while in-flight!
  const setInputValue = (input: HTMLInputElement, value: string) =>
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  await setInputValue(
    dialog.getByRole("textbox", { name: "Folder path" }).element() as HTMLInputElement,
    "/work/",
  );
  await advanceTime(250);
  expect(harness.browseRequests).toHaveLength(3);
  const session1InFlight = harness.browseRequests[2]!;

  // Close dialog and reopen (new openSessionId).
  await clickDom(dialog.getByRole("button", { name: "Cancel" }).element());
  expect(dialog.query()).toBeNull();

  await clickDom(page.getByRole("button", { name: "Approve folder" }).element());
  await clickDom(page.getByRole("menuitem", { name: "Claude folder" }).element());
  const reopened = page.getByRole("dialog", { name: "Approve a Claude folder" });
  expect(reopened.element()).toBeVisible();
  await selectEnv(reopened, "MacBook Pro");
  await setInputValue(
    reopened.getByRole("textbox", { name: "Folder path" }).element() as HTMLInputElement,
    "/work/",
  );
  await advanceTime(250);
  expect(harness.browseRequests).toHaveLength(4);
  const session2InFlight = harness.browseRequests[3]!;

  // Resolve session 1's stale reply AFTER reopen -> MUST be discarded even with same env & path!
  await act(async () => {
    session1InFlight.deferred.resolve(browseResult(["/work/stale-session-1"]));
    await Promise.resolve();
  });
  expect(reopened.getByText("/work/stale-session-1").query()).toBeNull();

  // Resolve session 2's active reply -> displays cleanly!
  await act(async () => {
    session2InFlight.deferred.resolve(browseResult(["/work/fresh-session-2"]));
    await Promise.resolve();
  });
  expect(reopened.getByText("/work/fresh-session-2").element()).toBeVisible();
});

it("[control:sco-s1-summary-detail-web] keeps import-grants lazy until disclosed, pages suppressions only when supported, sends zero suppressions queries to old relays, and loads run detail with too-large skip", async () => {
  // Part 1: Capable relay with omitted suppressions & omitted runInputs.
  {
    setup();
    const queries: Array<AccountQuery> = [];
    const suppressionQueries: Array<SuppressionsQuery> = [];
    const sup1 = makeSuppression("sup-1", "mem-1", 2);
    const sup2 = makeSuppression("sup-2", "mem-2", 1);

    harness.sharedContextQuery = ({ query }) => {
      queries.push(query);
      switch (query._tag) {
        case "overview":
          return Effect.succeed(
            makeOverview({
              sharedProjects: [{ sharedProjectId: "project-a", name: "CoCode", changedAt: 1 }],
              suppressions: [sup1],
              runs: [
                {
                  runId: "run-summary",
                  purpose: "day-dream",
                  dueKey: "Europe/London:2026-11-13",
                  state: { _tag: "published", publishedAt: 4 },
                  inputCount: 2,
                  joinedRequests: 0,
                },
              ],
              omitted: { deletions: 0, suppressions: 1, runInputs: 2 },
              capabilities: { summary: true, suppressionPages: true },
            }),
          );
        case "records":
          return Effect.succeed(
            makeRecords([
              memoryRecord("mem-1", "First forgotten claim"),
              memoryRecord("mem-2", "Second older forgotten claim"),
            ]),
          );
        case "import-grants":
          return Effect.succeed(
            decodeResult({
              _tag: "import-grants",
              grants: [
                {
                  importGrantId: "grant-1",
                  environmentId: macbook,
                  bindingId: "bind-1",
                  previewId: "preview-1",
                  rootId: "root-1",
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
        case "run":
          return Effect.succeed(
            decodeResult({
              _tag: "run",
              run: {
                runId: "run-summary",
                purpose: "day-dream",
                dueKey: "Europe/London:2026-11-13",
                state: { _tag: "published", publishedAt: 4 },
                inputCount: 2,
                joinedRequests: 0,
                inputOutcomes: [
                  {
                    input: { sourceUnitId: "unit-large" },
                    outcome: "ineligible",
                    reason: "budget",
                    detail: "too-large",
                  },
                  { input: { sourceUnitId: "unit-ok" }, outcome: "processed" },
                ],
              },
            }),
          );
        default:
          return Effect.succeed(decodeResult({ _tag: "not-found" }));
      }
    };
    harness.querySuppressions = ({ query }) => {
      suppressionQueries.push(query);
      return Effect.succeed(
        decodeSuppressionsResult(
          query.after === null
            ? { _tag: "suppressions", suppressions: [sup1], next: "sup-1" }
            : { _tag: "suppressions", suppressions: [sup2], next: null },
        ),
      );
    };

    await using _screen = await renderPage();
    await expect.element(page.getByText("First forgotten claim")).toBeVisible();

    // Cold open MUST send summary: true and ZERO import-grants / ZERO suppressions!
    expect(queries.map((q) => q._tag).toSorted()).toEqual(["overview", "records"]);
    expect(suppressionQueries).toEqual([]);

    // Opening the Sources and Day dream view fetches import-grants lazily!
    await openView("Sources and Day dream");
    await expect.element(page.getByText("0 selected files from MacBook Pro")).toBeVisible();
    expect(queries.filter((q) => q._tag === "import-grants")).toHaveLength(1);

    // Opening summary-mode Day dream run fetches full run outcomes including too-large skip!
    await userEvent.click(
      page.getByRole("button", { name: "Input outcomes: Scheduled run · 13 Nov 2026" }),
    );
    const runDialog = page.getByRole("dialog", { name: "Day dream input outcomes" });
    await expect
      .element(runDialog.getByText(/Input 1: Skipped, because it is larger than 64 KB\./))
      .toBeVisible();
    expect(queries.filter((q) => q._tag === "run")).toEqual([
      { _tag: "run", runId: "run-summary" },
    ]);
    await userEvent.keyboard("{Escape}");
    await expect.element(runDialog).not.toBeInTheDocument();

    // Switching to Devices and sync and opening History shows overview suppression + "Show older suppressions" control.
    await openView("Devices and sync");
    await userEvent.click(page.getByRole("button", { name: /History and deletion/ }));
    await expect
      .element(page.getByRole("button", { name: "Show older suppressions" }))
      .toBeVisible();
    expect(suppressionQueries).toEqual([]);

    await userEvent.click(page.getByRole("button", { name: "Show older suppressions" }));
    await expect
      .element(page.getByRole("button", { name: "Undo: Second older forgotten claim" }))
      .toBeVisible();
    expect(suppressionQueries).toEqual([
      {
        _tag: "suppressions",
        after: "sup-1",
        afterChangedAt: 2,
        limit: OVERVIEW_SUPPRESSION_LIMIT,
      },
    ]);

    // Paging back to First page of suppressions works cleanly.
    await userEvent.click(page.getByRole("button", { name: "First page of suppressions" }));
    await expect
      .element(page.getByRole("button", { name: "Undo: First forgotten claim" }))
      .toBeVisible();
  }

  // Part 2: Old relay without capabilities.suppressionPages -> full legacy list, ZERO suppressions queries.
  {
    setup();
    const suppressionQueries: Array<SuppressionsQuery> = [];
    const legacy1 = makeSuppression("legacy-1", "mem-1", 2);
    const legacy2 = makeSuppression("legacy-2", "mem-2", 1);

    harness.sharedContextQuery = ({ query }) => {
      if (query._tag === "overview") {
        return Effect.succeed(
          makeOverview({
            suppressions: [legacy1, legacy2],
          }),
        );
      }
      if (query._tag === "records") {
        return Effect.succeed(
          makeRecords([
            memoryRecord("mem-1", "Legacy memory 1"),
            memoryRecord("mem-2", "Legacy memory 2"),
          ]),
        );
      }
      return Effect.succeed(decodeResult({ _tag: "not-found" }));
    };
    harness.querySuppressions = ({ query }) => {
      suppressionQueries.push(query);
      return Effect.die("old relay must never receive suppressions query");
    };

    await using _screen = await renderPage();
    await expect.element(page.getByText("Legacy memory 1")).toBeVisible();
    await openView("Devices and sync");
    await userEvent.click(page.getByRole("button", { name: /History and deletion/ }));

    await expect.element(page.getByRole("button", { name: "Undo: Legacy memory 1" })).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Undo: Legacy memory 2" })).toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "Show older suppressions" }))
      .not.toBeInTheDocument();
    expect(suppressionQueries).toEqual([]);
  }
});

it("[control:sco-s1-preview-witness-web] explicitly discloses omitted.derived on page 1 of a multi-page destructive confirmation dialog", async () => {
  setup();
  const longClaim = "Long memory text ".repeat(40);
  const derivedRecords = Array.from({ length: 20 }, (_, index) =>
    memoryRecord(`rec-${String(index + 1).padStart(2, "0")}`, `${longClaim}#${index + 1}`),
  );

  harness.sharedContextQuery = ({ query }) => {
    switch (query._tag) {
      case "overview":
        return Effect.succeed(makeOverview());
      case "records":
        return Effect.succeed(makeRecords(derivedRecords));
      case "deletion-preview":
        return Effect.succeed(
          decodeResult({
            _tag: "deletion-preview",
            preview: {
              scope: { _tag: "account-archive" },
              unitCount: 10,
              derived: derivedRecords.map((record) => ({
                record: { recordId: record.recordId, revision: 1 },
                outcome: "invalidated",
              })),
              digest: "a".repeat(64),
              omitted: { derived: 3 },
            },
          }),
        );
      default:
        return Effect.succeed(decodeResult({ _tag: "not-found" }));
    }
  };

  await using _screen = await renderPage();
  await openView("Devices and sync");
  await userEvent.click(page.getByRole("button", { name: /History and deletion/ }));
  await userEvent.click(page.getByRole("button", { name: "Delete account archive" }));

  const alertDialog = page.getByRole("alertdialog", { name: "Delete this shared history?" });
  await expect.element(alertDialog).toBeVisible();
  // Text exceeds 8192 bytes so PagedText has multiple pages; omitted.derived MUST still be visible on page 1!
  await expect.element(alertDialog.getByText(/^1 \/ [2-9]/)).toBeVisible();
  await expect
    .element(
      alertDialog.getByText(
        "3 additional affected records are omitted from this preview and will also be affected.",
      ),
    )
    .toBeVisible();
});

it("SharedContextDestinationControl mounts accountAtom only with zero list queries", async () => {
  setup();
  const queries: Array<AccountQuery["_tag"]> = [];
  harness.sharedContextQuery = ({ query }) => {
    queries.push(query._tag);
    if (query._tag === "overview") return Effect.succeed(makeOverview());
    return Effect.die(`unexpected list query ${query._tag}`);
  };

  const target: ExposureTarget = {
    _tag: "scheduled-task",
    environmentId: macbook,
    scheduledTaskId: ScheduledTaskId.make("task-a"),
  };
  await using _screen = await render(
    <RegistryContext.Provider value={activeRegistry}>
      <SharedContextDestinationControl
        target={target}
        label="Nightly review"
        localProjectId={checkoutId}
        onManage={() => undefined}
      />
    </RegistryContext.Provider>,
  );

  await expect.element(page.getByText("Not shared · project not linked")).toBeVisible();
  expect(queries).toEqual(["overview"]);
});

it("[control:sco-s1-check-scope-web] persists cached checks across remounts and clears them when held data is cleared", async () => {
  setup();
  const heldStatus = decodeStatus({
    projectId: checkoutId,
    localProjects: [],
    distillOffers: [],
    availability: { kind: "held", accountId: "account-a", reason: "account-switched" },
    link: { kind: "unlinked" },
    uploads: { pending: 0, rejected: 0, held: [] },
  });
  harness.sharedContextQuery = ({ query }) =>
    query._tag === "overview" ? Effect.succeed(makeOverview()) : Effect.succeed(makeRecords([]));
  harness.status = () => Effect.succeed(heldStatus);

  {
    await using _first = await renderPage();
    await openView("Devices and sync");
    await userEvent.click(page.getByRole("button", { name: "Check MacBook Pro" }));
    await expect.element(page.getByText(/^Sync held\. Checked .+\.$/)).toBeVisible();
  }

  // Remount: cached check survives navigation without clicking Check again!
  {
    await using _second = await renderPage();
    await openView("Devices and sync");
    await expect.element(page.getByText(/^Sync held\. Checked .+\.$/)).toBeVisible();

    // Clearing held data clears cached check from checksAtom.
    await userEvent.click(page.getByRole("button", { name: "Clear held data on MacBook Pro" }));
    const confirm = page.getByRole("alertdialog", { name: "Clear held data" });
    await userEvent.click(confirm.getByRole("button", { name: "Clear held data" }));
    await expect.element(confirm).not.toBeInTheDocument();
    await expect.element(page.getByText(/^Sync held\. Checked .+\.$/)).not.toBeInTheDocument();
  }
});

it("keeps unrelated memoized page sections stable across noisy thread ticks", async () => {
  const threadA = ThreadId.make("thread-a");
  const makeShell = (title: string, updatedAt: string): EnvironmentThreadShell =>
    ({
      environmentId: macbook,
      id: threadA,
      title,
      projectId: checkoutId,
      updatedAt,
    }) as EnvironmentThreadShell;

  setup({ threads: [makeShell("Unrelated thread", "2026-11-07T09:00:00.000Z")] });
  harness.sharedContextQuery = ({ query }) =>
    query._tag === "overview"
      ? Effect.succeed(makeOverview())
      : Effect.succeed(makeRecords([memoryRecord("mem-1", "Stable memory")]));

  await using _screen = await renderPage();
  await expect.element(page.getByText("Stable memory")).toBeVisible();
  const recordsBefore = recordsSectionSpy.mock.calls.length;
  const summaryBefore = summarySectionSpy.mock.calls.length;

  // Push noisy streaming ticks on an unreferenced thread.
  await act(() => {
    appAtomRegistry.set(harness.threadsAtom, [
      makeShell("Unrelated thread", "2026-11-07T09:01:00.000Z"),
    ]);
  });
  await act(() => {
    appAtomRegistry.set(harness.threadsAtom, [
      makeShell("Renamed unrelated thread", "2026-11-07T09:02:00.000Z"),
    ]);
  });

  // Memoized sections must NOT re-render on unrelated workspace thread ticks!
  expect(recordsSectionSpy.mock.calls.length).toBe(recordsBefore);
  expect(summarySectionSpy.mock.calls.length).toBe(summaryBefore);
  await expect.element(page.getByText("Stable memory")).toBeVisible();
});
