import {
  AVAILABLE_CONNECTION_STATE,
  PrimaryConnectionTarget,
  type ConnectionCatalogEntry,
} from "@cocode/client-runtime/connection";
import {
  ManagedRelay,
  SharedContextPage,
  createManagedRelaySession,
  managedRelaySessionAtom,
  type SharedContextFlow,
} from "@cocode/client-runtime/relay";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@cocode/client-runtime/state/models";
import type { AtomCommandResult } from "@cocode/client-runtime/state/runtime";
import {
  AuthFilesystemReadScope,
  AuthSettingsWriteScope,
  AuthStandardClientScopes,
} from "@cocode/contracts/auth";
import {
  EnvironmentId,
  ProjectId,
  MessageId,
  RunId,
  ThreadId,
} from "@cocode/contracts/baseSchemas";
import { ServerConfig } from "@cocode/contracts/server";
import {
  AccountId,
  AccountOverview,
  AccountQueryResult,
  ControlReceipt,
  SharedProjectId,
  type AccountQuery,
  type DirectAccountControlCommand,
} from "@cocode/contracts/sharedContext";
import {
  SharedContextEnvironmentError,
  SharedContextLocalDeletionResult,
  SharedContextStatusResult,
} from "@cocode/contracts/sharedContextRpc";
import { RegistryContext } from "@effect/atom-react";
import * as Cause from "effect/Cause";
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
  {
    applyLocalDeletionNoticeToConfirmMessage,
    queryLocalDeletionDisclosure,
    showLocalDeletionToast,
  },
  { sharedContextAccount, sharedContextLocal },
  { environmentCatalog },
  { connectionAtomRuntime },
  { runtime },
  { appAtomRegistry },
  { serverEnvironment },
  { environmentSession },
  { environmentShell },
  { environmentThreadShells },
  { useCommandPaletteSharedContextItems },
  { toastManager },
  { AssistantMemoryButton },
  { SharedContextActionHost },
  { SharedContextEnvironmentSummary },
  { SharedContextProjectSection },
  { SharedContextThreadControls },
  { clearSharedContextAction },
  { currentSharedContextSessionKey },
] = await Promise.all([
  import("../../../../test/render"),
  import("../../../cloud/localDeletionDisclosure"),
  import("../../../cloud/sharedContextState"),
  import("../../../connection/catalog"),
  import("../../../connection/runtime"),
  import("../../../lib/runtime"),
  import("../../../rpc/atomRegistry"),
  import("../../../state/server"),
  import("../../../state/session"),
  import("../../../state/shell"),
  import("../../../state/threads"),
  import("../../CommandPaletteSharedContextItems"),
  import("../../ui/toast"),
  import("../../chat/AssistantMemoryButton"),
  import("./SharedContextActionHost"),
  import("./SharedContextEnvironmentSummary"),
  import("./SharedContextProjectSection"),
  import("./SharedContextThreadControls"),
  import("./sharedContextActionState"),
  import("./sharedContextFocus"),
]);
import type { SidebarProjectGroupMember } from "../../../sidebarProjectGrouping";

type RelayClient = ManagedRelay.ManagedRelayClient["Service"];
type StatusRun = (typeof sharedContextLocal)["status"]["run"];
type RemoveHeldRun = (typeof sharedContextLocal)["removeHeld"]["run"];
type OverviewInput = typeof AccountOverview.Encoded;

const decodeServerConfig = Schema.decodeSync(ServerConfig);
const realRelay = await runtime.runPromise(ManagedRelay.ManagedRelayClient);

const harness: {
  sharedContextQuery: RelayClient["sharedContextQuery"];
  sharedContextControl: RelayClient["sharedContextControl"];
  status: (input: Parameters<StatusRun>[1]) => ReturnType<StatusRun>;
  removeHeld: (input: Parameters<RemoveHeldRun>[1]) => ReturnType<RemoveHeldRun>;
  threadShellAtom: Atom.Writable<EnvironmentThreadShell | null>;
  pageAtomCalls: number;
} = {
  sharedContextQuery: () => Effect.die("unconfigured sharedContextQuery"),
  sharedContextControl: () => Effect.die("unconfigured sharedContextControl"),
  status: () => Effect.never,
  removeHeld: () => Effect.void,
  threadShellAtom: Atom.make<EnvironmentThreadShell | null>(null).pipe(Atom.keepAlive),
  pageAtomCalls: 0,
};

const originalPageAtom = sharedContextAccount.pageAtom.bind(sharedContextAccount);
vi.spyOn(realRelay, "sharedContextQuery").mockImplementation((input) =>
  harness.sharedContextQuery(input),
);
vi.spyOn(realRelay, "sharedContextControl").mockImplementation((input) =>
  harness.sharedContextControl(input),
);
if (realRelay.querySuppressions !== undefined) {
  vi.spyOn(realRelay, "querySuppressions").mockImplementation(() =>
    Effect.die("in-context controls must never query suppressions"),
  );
}
vi.spyOn(realRelay, "listEnvironments").mockImplementation(() =>
  Effect.succeed({ environments: [] }),
);
vi.spyOn(sharedContextAccount, "pageAtom").mockImplementation((options) => {
  harness.pageAtomCalls += 1;
  return originalPageAtom(options);
});
vi.spyOn(sharedContextLocal.status, "run").mockImplementation((_registry, input) =>
  harness.status(input),
);
vi.spyOn(sharedContextLocal.removeHeld, "run").mockImplementation((_registry, input) =>
  harness.removeHeld(input),
);
vi.spyOn(environmentThreadShells, "quietThreadShellAtom").mockImplementation(
  () => harness.threadShellAtom,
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
const decodeStatus = Schema.decodeSync(SharedContextStatusResult);
const decodeLocalDeletion = Schema.decodeSync(SharedContextLocalDeletionResult);

const macbook = EnvironmentId.make("env-a");
const checkoutId = ProjectId.make("checkout-a");
const threadA = ThreadId.make("thread-a");
const accountA = AccountId.make("account-a");
const accountB = AccountId.make("account-b");

const macbookAccess: SharedContextFlow.EnvironmentAccess = {
  environmentId: macbook,
  name: "MacBook Pro",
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

const memberCheckout: SidebarProjectGroupMember = {
  ...checkout,
  physicalProjectKey: `${macbook}:${checkoutId}`,
  environmentLabel: "MacBook Pro",
};

const baseControls: OverviewInput["controls"] = {
  capturePaused: false,
  captureChangedAt: 1,
  routine: {
    enabled: true,
    schedule: { localTime: "03:00", timeZone: "Europe/London" },
    profile: null,
    changedAt: 1,
  },
  exposures: [],
  providerRoots: [],
};

const linkedOverview = (patch: Partial<OverviewInput> = {}) =>
  decodeResult({
    _tag: "overview",
    overview: {
      accountId: "account-a",
      revision: 4,
      readAt: "2026-11-07T09:30:00.000Z",
      controls: baseControls,
      sharedProjects: [{ sharedProjectId: "project-a", name: "CoCode", changedAt: 1 }],
      links: [
        {
          environmentId: macbook,
          localProjectId: checkoutId,
          sharedProjectId: "project-a",
          generation: 1,
          state: "active",
          captureEnabled: true,
          captureChangedAt: 1,
        },
      ],
      environments: [
        {
          environmentId: macbook,
          state: "bound",
          bindingId: "binding-a",
          lastSyncedRevision: 4,
          sync: { revision: 4, receivedAt: "2026-11-07T09:26:00.000Z" },
        },
      ],
      runs: [],
      deletions: [],
      suppressions: [],
      pendingRequests: [],
      reviewItems: 0,
      usage: { storedBytes: 1_048_576, limitBytes: 26_214_400, state: "ok" },
      capabilities: {
        summary: true,
        suppressionPages: true,
        renameSharedProject: true,
        threadCaptureExclusion: true,
      },
      excludedThreads: [],
      ...patch,
    },
  });

const makeThreadShell = (guestShareExpiresAt: string | null | undefined): EnvironmentThreadShell =>
  ({
    id: threadA,
    environmentId: macbook,
    projectId: checkoutId,
    title: "Guest thread",
    guestShareExpiresAt,
  }) as EnvironmentThreadShell;

const appliedReceipt = decodeReceipt({
  actor: "account-a",
  accountRevision: 5,
  outcome: { _tag: "applied", refs: [{ _tag: "controls" }] },
});

const clickDom = (element: Element) =>
  act(() => {
    if (element instanceof HTMLElement) element.click();
  });

function setup(
  options: {
    readonly accountId?: string;
    readonly guestShareExpiresAt?: string | null | undefined;
    readonly overview?: Partial<OverviewInput>;
  } = {},
) {
  activeCleanup?.dispose();
  const created = createSeededRegistry([macbookAccess], [checkout]);
  activeRegistry = created.registry;
  activeCleanup = created.stack;
  SharedContextPage.clearFocus();
  clearSharedContextAction(undefined, appAtomRegistry);
  harness.pageAtomCalls = 0;
  const accountId = options.accountId ?? "account-a";
  const session = createManagedRelaySession({
    accountId,
    readClerkToken: async () => userToken(accountId),
  });
  appAtomRegistry.set(managedRelaySessionAtom, session);
  appAtomRegistry.set(harness.threadShellAtom, makeThreadShell(options.guestShareExpiresAt));
  harness.status = () => Effect.never;
  harness.removeHeld = () => Effect.void;
  harness.sharedContextQuery = ({ query }) => {
    if (query._tag === "overview") return Effect.succeed(linkedOverview(options.overview));
    return Effect.die(`unexpected non-overview query ${query._tag}`);
  };
  harness.sharedContextControl = () => Effect.succeed(appliedReceipt);
  return session;
}

it("[control:sco-s2-guest-expiry-web] flips guest notice and default delivery at exact expiry, renewal, revocation, visibilitychange resume, legacy undefined, and supports owner opt-in", async () => {
  const startMs = Date.parse("2026-11-10T12:00:00.000Z");
  const expiresAt = new Date(startMs + 60_000).toISOString();
  const renewedAt = new Date(startMs + 180_000).toISOString();

  const queries: Array<AccountQuery["_tag"]> = [];
  const sentCommands: Array<DirectAccountControlCommand> = [];
  let overviewPatch: Partial<OverviewInput> = {};

  using _timers = fakeTimers({ now: startMs });
  setup({ guestShareExpiresAt: expiresAt });
  harness.sharedContextQuery = ({ query }) => {
    queries.push(query._tag);
    if (query._tag === "overview") return Effect.succeed(linkedOverview(overviewPatch));
    return Effect.die(`unexpected list query ${query._tag}`);
  };
  harness.sharedContextControl = ({ command }) => {
    sentCommands.push(command);
    if (command._tag === "set-exposure") {
      overviewPatch = {
        revision: 5,
        controls: {
          ...baseControls,
          exposures: [{ target: command.target, enabled: command.enabled, changedAt: 2 }],
        },
      };
    }
    return Effect.succeed(appliedReceipt);
  };

  await using _screen = await render(
    <RegistryContext.Provider value={activeRegistry}>
      <SharedContextThreadControls
        environmentId={macbook}
        threadId={threadA}
        projectId={checkoutId}
      />
    </RegistryContext.Provider>,
  );

  // Active guest share: guest notice visible, default brief delivery OFF, overview-only (0 list queries).
  const deliverySwitch = page.getByRole("switch", { name: "Brief delivery for this thread" });
  await expect.element(deliverySwitch).toBeVisible();
  expect(deliverySwitch.element()).toHaveAttribute("aria-checked", "false");
  expect(page.getByText(SharedContextPage.THREAD_CAPTURE_COPY.guest).element()).toBeVisible();
  expect(queries).toEqual(["overview"]);
  expect(harness.pageAtomCalls).toBe(0);

  // Just before exact expiry: still active.
  await act(() => vi.advanceTimersByTime(59_999));
  expect(deliverySwitch.element()).toHaveAttribute("aria-checked", "false");
  expect(page.getByText(SharedContextPage.THREAD_CAPTURE_COPY.guest).element()).toBeVisible();

  // At exact expiry: guest notice clears and default brief delivery flips ON!
  await act(() => vi.advanceTimersByTime(1));
  expect(deliverySwitch.element()).toHaveAttribute("aria-checked", "true");
  expect(page.getByText(SharedContextPage.THREAD_CAPTURE_COPY.guest).query()).toBeNull();

  // Renew guest share: flips back to active immediately.
  await act(() => appAtomRegistry.set(harness.threadShellAtom, makeThreadShell(renewedAt)));
  expect(deliverySwitch.element()).toHaveAttribute("aria-checked", "false");
  expect(page.getByText(SharedContextPage.THREAD_CAPTURE_COPY.guest).element()).toBeVisible();

  // Foreground resume (visibilitychange after wall clock jumped past expiry without timers firing).
  vi.setSystemTime(Date.parse(renewedAt) + 1_000);
  await act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
  expect(deliverySwitch.element()).toHaveAttribute("aria-checked", "true");
  expect(page.getByText(SharedContextPage.THREAD_CAPTURE_COPY.guest).query()).toBeNull();

  // Renew again, then revoke (guestShareExpiresAt: null): flips immediately to inactive.
  const activeAgain = new Date(Date.parse(renewedAt) + 60_000).toISOString();
  await act(() => appAtomRegistry.set(harness.threadShellAtom, makeThreadShell(activeAgain)));
  expect(deliverySwitch.element()).toHaveAttribute("aria-checked", "false");
  await act(() => appAtomRegistry.set(harness.threadShellAtom, makeThreadShell(null)));
  expect(deliverySwitch.element()).toHaveAttribute("aria-checked", "true");
  expect(page.getByText(SharedContextPage.THREAD_CAPTURE_COPY.guest).query()).toBeNull();

  // Legacy shell (guestShareExpiresAt: undefined): unknown state fabricates NO guest notice.
  await act(() => appAtomRegistry.set(harness.threadShellAtom, makeThreadShell(undefined)));
  expect(page.getByText(SharedContextPage.THREAD_CAPTURE_COPY.guest).query()).toBeNull();

  // Positive owner opt-in while guest share is active sends set-exposure(enabled: true) after confirm.
  await act(() => appAtomRegistry.set(harness.threadShellAtom, makeThreadShell(activeAgain)));
  expect(deliverySwitch.element()).toHaveAttribute("aria-checked", "false");
  await clickDom(deliverySwitch.element());
  const confirmDialog = page.getByRole("dialog", { name: "Turn brief delivery on" });
  expect(confirmDialog.element()).toBeVisible();
  await clickDom(confirmDialog.getByRole("button", { name: "Turn brief delivery on" }).element());
  await vi.waitFor(() => {
    expect(sentCommands).toEqual([
      {
        _tag: "set-exposure",
        target: { _tag: "thread", environmentId: macbook, threadId: threadA },
        enabled: true,
      },
    ]);
  });
});

it("[control:sco-s2-inherited-capture-web] [control:sco-s2-capture-confirmation-web] separates brief delivery from capture, verifies local capture confirmation, and hides capture toggle on old relays", async () => {
  const sentCommands: Array<DirectAccountControlCommand> = [];
  const statusCalls: Array<Parameters<StatusRun>[1]> = [];
  let statusGate = Promise.withResolvers<SharedContextStatusResult>();
  let currentOverview: Partial<OverviewInput> = {
    excludedThreads: [],
  };

  setup({ guestShareExpiresAt: null });
  harness.sharedContextQuery = ({ query }) => {
    if (query._tag === "overview") return Effect.succeed(linkedOverview(currentOverview));
    return Effect.die(`unexpected list query ${query._tag}`);
  };
  harness.sharedContextControl = ({ command }) => {
    sentCommands.push(command);
    if (command._tag === "set-thread-capture" && !command.enabled) {
      currentOverview = {
        revision: 5,
        excludedThreads: [{ environmentId: macbook, threadId: threadA, excludedAt: 5 }],
      };
    }
    return Effect.succeed(appliedReceipt);
  };
  harness.status = (input) => {
    statusCalls.push(input);
    return Effect.promise(() => statusGate.promise);
  };

  // Part 1: Capable relay — delivery & capture are independent, exclusion waits for confirmed local status.
  {
    await using _screen = await render(
      <RegistryContext.Provider value={activeRegistry}>
        <SharedContextThreadControls
          environmentId={macbook}
          threadId={threadA}
          projectId={checkoutId}
        />
      </RegistryContext.Provider>,
    );

    const delivery = page.getByRole("switch", { name: "Brief delivery for this thread" });
    const capture = page.getByRole("switch", {
      name: SharedContextPage.THREAD_CAPTURE_COPY.toggle,
    });
    await expect.element(delivery).toHaveAttribute("aria-checked", "true");
    await expect.element(capture).toHaveAttribute("aria-checked", "true");

    // Turn off thread capture without touching brief delivery.
    await userEvent.click(capture);
    await vi.waitFor(() => {
      expect(sentCommands).toEqual([
        {
          _tag: "set-thread-capture",
          environmentId: macbook,
          threadId: threadA,
          enabled: false,
        },
      ]);
    });

    // Brief delivery stays ON while capture flips OFF and shows unconfirmed copy until environment confirms!
    await expect.element(delivery).toHaveAttribute("aria-checked", "true");
    await expect.element(capture).toHaveAttribute("aria-checked", "false");
    await expect
      .element(page.getByText(SharedContextPage.THREAD_CAPTURE_COPY.unconfirmed))
      .toBeVisible();
    await vi.waitFor(() => {
      expect(statusCalls).toEqual([
        {
          environmentId: macbook,
          input: { projectId: checkoutId, accountId: accountA, threadId: threadA },
        },
      ]);
    });

    // Stale appliedAt (< excludedAt) or mismatched bindingId keeps unconfirmed copy!
    statusGate.resolve(
      decodeStatus({
        projectId: checkoutId,
        localProjects: [],
        distillOffers: [],
        availability: {
          kind: "active",
          accountId: "account-a",
          mode: "current",
          lastSyncedRevision: 4,
        },
        link: { kind: "unlinked" },
        uploads: { pending: 0, rejected: 0, held: [] },
        threadCapture: {
          threadId: threadA,
          excluded: true,
          appliedAt: 5,
          bindingId: "binding-old",
        },
      }),
    );
    await expect
      .element(page.getByText(SharedContextPage.THREAD_CAPTURE_COPY.unconfirmed))
      .toBeVisible();

    // Confirmed status (matching account + bindingId + threadId + excluded + appliedAt >= excludedAt) switches to confirmed copy!
    statusGate = Promise.withResolvers<SharedContextStatusResult>();
    currentOverview = {
      revision: 6,
      excludedThreads: [{ environmentId: macbook, threadId: threadA, excludedAt: 5 }],
    };
    sharedContextAccount.refresh(appAtomRegistry);
    await vi.waitFor(() => expect(statusCalls).toHaveLength(2));
    statusGate.resolve(
      decodeStatus({
        projectId: checkoutId,
        localProjects: [],
        distillOffers: [],
        availability: {
          kind: "active",
          accountId: "account-a",
          mode: "current",
          lastSyncedRevision: 6,
        },
        link: { kind: "unlinked" },
        uploads: { pending: 0, rejected: 0, held: [] },
        threadCapture: { threadId: threadA, excluded: true, appliedAt: 5, bindingId: "binding-a" },
      }),
    );
    await expect.element(page.getByText(SharedContextPage.THREAD_CAPTURE_COPY.off)).toBeVisible();
    await expect
      .element(page.getByText(SharedContextPage.THREAD_CAPTURE_COPY.unconfirmed))
      .not.toBeInTheDocument();
  }

  // Part 2: Flag rollback (capability omitted while exclusion stays enforced) shows Capture off and hides toggle.
  setup({
    guestShareExpiresAt: null,
    overview: {
      capabilities: { summary: true, suppressionPages: true },
      excludedThreads: [{ environmentId: macbook, threadId: threadA, excludedAt: 5 }],
    },
  });
  harness.status = () =>
    Effect.succeed(
      decodeStatus({
        projectId: checkoutId,
        localProjects: [],
        distillOffers: [],
        availability: {
          kind: "active",
          accountId: "account-a",
          mode: "current",
          lastSyncedRevision: 6,
        },
        link: { kind: "unlinked" },
        uploads: { pending: 0, rejected: 0, held: [] },
        threadCapture: { threadId: threadA, excluded: true, appliedAt: 5, bindingId: "binding-a" },
      }),
    );
  {
    await using _screen = await render(
      <RegistryContext.Provider value={activeRegistry}>
        <SharedContextThreadControls
          environmentId={macbook}
          threadId={threadA}
          projectId={checkoutId}
        />
      </RegistryContext.Provider>,
    );
    await expect.element(page.getByText("Capture off for this thread")).toBeVisible();
    await expect
      .element(page.getByRole("switch", { name: SharedContextPage.THREAD_CAPTURE_COPY.toggle }))
      .not.toBeInTheDocument();
  }

  // Part 3: Old relay without capabilities.threadCaptureExclusion hides the capture switch.
  setup({
    guestShareExpiresAt: null,
    overview: { capabilities: { summary: true, suppressionPages: true } },
  });
  {
    await using _screen = await render(
      <RegistryContext.Provider value={activeRegistry}>
        <SharedContextThreadControls
          environmentId={macbook}
          threadId={threadA}
          projectId={checkoutId}
        />
      </RegistryContext.Provider>,
    );
    await expect
      .element(page.getByRole("switch", { name: "Brief delivery for this thread" }))
      .toBeVisible();
    await expect
      .element(page.getByRole("switch", { name: SharedContextPage.THREAD_CAPTURE_COPY.toggle }))
      .not.toBeInTheDocument();
    expect(harness.pageAtomCalls).toBe(0);
  }
});

it("[control:sco-s2-localdelete-unknown-web] [control:sco-s2-localdelete-target-web] falls back cleanly on RPC failure/unverified/cross-account replies, omits disclosure on verified zero, and opens fresh preview without mutating on Cancel", async () => {
  const threadTarget: SharedContextPage.LocalDeletionTarget = {
    kind: "thread",
    environmentId: macbook,
    threadId: threadA,
  };
  const sessionA = setup();

  // 1. RPC failure/denial -> neutral disclosure, never throws or blocks deletion.
  const failed = await queryLocalDeletionDisclosure({
    target: threadTarget,
    run: async () =>
      AsyncResult.failure(
        Cause.fail(
          new SharedContextEnvironmentError({ operation: "localDeletion", message: "Denied" }),
        ),
      ),
    registry: appAtomRegistry,
  });
  expect(failed.notice).toEqual({
    kind: "neutral",
    text: "Shared history can stay in your account archive. Manage it under Devices and sync, History.",
  });

  // 2. Unverified zero answer -> neutral disclosure (SCO-S2-LOCALDELETE-UNKNOWN).
  const unverified = await queryLocalDeletionDisclosure({
    target: threadTarget,
    run: async () =>
      AsyncResult.success(
        decodeLocalDeletion({ kind: "no-shared-history", verified: false, accountId: "account-a" }),
      ),
    registry: appAtomRegistry,
  });
  expect(unverified.notice.kind).toBe("neutral");

  // 3. Verified zero answer for active account -> omits disclosure completely.
  const verifiedNone = await queryLocalDeletionDisclosure({
    target: threadTarget,
    run: async () =>
      AsyncResult.success(
        decodeLocalDeletion({ kind: "no-shared-history", verified: true, accountId: "account-a" }),
      ),
    registry: appAtomRegistry,
  });
  expect(verifiedNone.notice).toEqual({ kind: "none" });
  expect(
    applyLocalDeletionNoticeToConfirmMessage(
      "Remove project?\nLocal deletion does not remove shared history. Manage any shared copy in Settings > Shared context.",
      verifiedNone.notice,
    ),
  ).toBe("Remove project?");

  // 4. Stale / cross-account reply after session switch mid-flight -> ignored, falls back to neutral (SCO-S2-LOCALDELETE-TARGET).
  const gate =
    Promise.withResolvers<AtomCommandResult<SharedContextLocalDeletionResult, unknown>>();
  const inFlight = queryLocalDeletionDisclosure({
    target: threadTarget,
    run: () => gate.promise,
    registry: appAtomRegistry,
  });
  const sessionB = createManagedRelaySession({
    accountId: accountB,
    readClerkToken: async () => userToken(accountB),
  });
  appAtomRegistry.set(managedRelaySessionAtom, sessionB);
  gate.resolve(
    AsyncResult.success(
      decodeLocalDeletion({
        kind: "shared-history-retained",
        deletionControl: "account-controls",
        accountId: "account-a",
        projects: [{ sharedProjectId: SharedProjectId.make("project-a"), sourceUnits: 1 }],
      }),
    ),
  );
  const crossAccount = await inFlight;
  expect(crossAccount.notice.kind).toBe("neutral");

  // 5. Retained-history follow-up opens a fresh deletion-preview via SharedContextActionHost,
  //    mounts overview-only accountAtom (0 list queries), and Cancel writes 0 relay mutations!
  appAtomRegistry.set(managedRelaySessionAtom, sessionA);
  const queries: Array<AccountQuery["_tag"]> = [];
  const controls: Array<DirectAccountControlCommand> = [];
  harness.sharedContextQuery = ({ query }) => {
    queries.push(query._tag);
    if (query._tag === "overview") return Effect.succeed(linkedOverview());
    if (query._tag === "deletion-preview") {
      return Effect.succeed(
        decodeResult({
          _tag: "deletion-preview",
          preview: {
            scope: {
              _tag: "thread-history",
              environmentId: macbook,
              threadId: threadA,
              throughUnit: null,
            },
            unitCount: 2,
            derived: [],
            digest: "b".repeat(64),
          },
        }),
      );
    }
    return Effect.die(`unexpected query ${query._tag}`);
  };
  harness.sharedContextControl = ({ command }) => {
    controls.push(command);
    return Effect.succeed(appliedReceipt);
  };

  const retained = await queryLocalDeletionDisclosure({
    target: threadTarget,
    run: async () =>
      AsyncResult.success(
        decodeLocalDeletion({
          kind: "shared-history-retained",
          deletionControl: "account-controls",
          accountId: "account-a",
          projects: [],
        }),
      ),
    registry: appAtomRegistry,
  });
  expect(retained.notice.kind).toBe("retained");

  let toastActionClick: (() => void) | undefined;
  using toastSpy = vi.spyOn(toastManager, "add").mockImplementation((options) => {
    toastActionClick = options.actionProps?.onClick as (() => void) | undefined;
    return "toast-id";
  });

  await using _screen = await render(
    <RegistryContext.Provider value={activeRegistry}>
      <SharedContextActionHost />
    </RegistryContext.Provider>,
  );

  showLocalDeletionToast({
    title: "Thread deleted locally",
    disclosure: retained,
    registry: appAtomRegistry,
  });
  expect(toastSpy).toHaveBeenCalledOnce();
  expect(toastActionClick).toBeTypeOf("function");

  await act(() => {
    toastActionClick?.();
  });

  const confirm = page.getByRole("alertdialog", { name: "Delete this shared history?" });
  await expect.element(confirm).toBeVisible();
  expect(queries).toEqual(["overview", "deletion-preview"]);
  expect(harness.pageAtomCalls).toBe(0);

  await userEvent.click(confirm.getByRole("button", { name: "Cancel" }));
  await expect.element(confirm).not.toBeInTheDocument();
  expect(controls).toEqual([]);

  // 6. Navigating away from Shared context clears any pending focus handoff (P1 #8 / SCO-S2-FOCUS-HANDOFF).
  const activeSessionKey = currentSharedContextSessionKey(appAtomRegistry);
  expect(activeSessionKey).not.toBeNull();
  SharedContextPage.requestFocus({
    view: "devices",
    section: "history",
    sessionKey: activeSessionKey!,
  });
  expect(SharedContextPage.peekFocus(activeSessionKey)).not.toBeNull();
  await act(() => _screen.router!.navigate({ to: "/settings/general" }));
  expect(SharedContextPage.peekFocus(activeSessionKey)).toBeNull();
});

it("renders compact Project Settings, Environment Connections, and Command Palette controls using accountAtom only", async () => {
  const queries: Array<AccountQuery["_tag"]> = [];
  setup();
  harness.sharedContextQuery = ({ query }) => {
    queries.push(query._tag);
    if (query._tag === "overview") return Effect.succeed(linkedOverview());
    return Effect.die(`unexpected list query ${query._tag}`);
  };
  const heldStatus = decodeStatus({
    projectId: checkoutId,
    localProjects: [],
    distillOffers: [],
    availability: { kind: "held", accountId: "account-a", reason: "account-switched" },
    link: { kind: "unlinked" },
    uploads: { pending: 0, rejected: 0, held: [] },
  });
  harness.status = () => Effect.succeed(heldStatus);

  function PaletteProbe() {
    const items = useCommandPaletteSharedContextItems();
    return (
      <div data-testid="palette-probe">
        {items.map((item) => (
          <button key={item.value} type="button" onClick={() => void item.run()}>
            {item.title}
          </button>
        ))}
      </div>
    );
  }

  await using screen = await render(
    <RegistryContext.Provider value={activeRegistry}>
      <SharedContextActionHost />
      <SharedContextProjectSection members={[memberCheckout]} />
      <SharedContextEnvironmentSummary
        environmentId={macbook}
        environmentName="MacBook Pro"
        connected
      />
      <PaletteProbe />
    </RegistryContext.Provider>,
  );

  // Project section shows status, capture toggle, topic chooser, rename, and unlink.
  await expect.element(page.getByText("Capture on")).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Rename CoCode" })).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Choose topic for cocode on MacBook Pro" }))
    .toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Unlink cocode on MacBook Pro" }))
    .toBeVisible();

  // Environment summary shows sync status, checks environment, and exposes Clear held local data.
  await expect.element(page.getByText("In sync")).toBeVisible();
  await userEvent.click(page.getByRole("button", { name: "Check MacBook Pro" }));
  await expect
    .element(page.getByRole("button", { name: "Clear held local data on MacBook Pro" }))
    .toBeVisible();

  // Command palette exposes 3 views + quick commands; clicking a view hands off focus without URL view state.
  const openDevices = screen.getByRole("button", { name: /Devices and sync/ });
  await expect.element(openDevices).toBeVisible();
  await expect.element(screen.getByRole("button", { name: /Add memory/ })).toBeVisible();
  const activeSessionKey = currentSharedContextSessionKey(appAtomRegistry);
  expect(activeSessionKey).not.toBeNull();
  await userEvent.click(openDevices);
  expect(SharedContextPage.consumeFocus(activeSessionKey)).toEqual({
    view: "devices",
    section: "environments",
    sessionKey: activeSessionKey,
  });

  // Palette command selected while another flow holds the shared busy lock waits for release instead of stalling permanently.
  const externalToken = sharedContextAccount.beginBusy(appAtomRegistry, {
    kind: "row",
    key: "other:in-flight",
  });
  expect(externalToken).not.toBeNull();
  await userEvent.click(screen.getByRole("button", { name: /Add memory/ }));
  expect(page.getByRole("dialog", { name: "Add a memory" }).query()).toBeNull();
  await act(() => {
    sharedContextAccount.endBusy(appAtomRegistry, externalToken!, { keepReloading: false });
  });
  const addMemoryDialog = page.getByRole("dialog", { name: "Add a memory" });
  await expect.element(addMemoryDialog).toBeVisible();
  await userEvent.click(addMemoryDialog.getByRole("button", { name: "Cancel" }));
  await expect.element(addMemoryDialog).not.toBeInTheDocument();

  // Zero list queries and zero pageAtom mounts across ALL in-context surfaces!
  expect(queries).toEqual(["overview"]);
  expect(harness.pageAtomCalls).toBe(0);
});

it("reads the last confirmed project memory only when requested and clears it on account change", async () => {
  setup({ guestShareExpiresAt: null });
  const runId = RunId.make("turn-a");
  appAtomRegistry.set(harness.threadShellAtom, {
    ...makeThreadShell(null),
    latestRun: {
      runId,
      status: "completed",
      requestedAt: null,
      startedAt: null,
      completedAt: null,
      assistantMessageId: null,
    },
  });
  const calls: Array<Parameters<StatusRun>[1]> = [];
  harness.status = (input) => {
    calls.push(input);
    return Effect.succeed(
      decodeStatus({
        projectId: checkoutId,
        localProjects: [],
        distillOffers: [],
        availability: {
          kind: "active",
          accountId: accountA,
          mode: "current",
          lastSyncedRevision: 4,
        },
        link: { kind: "linked", sharedProjectId: "project-a", captureEnabled: false },
        uploads: { pending: 0, rejected: 0, held: [] },
        projectMemoryDelivery: {
          kind: "sent",
          threadId: threadA,
          runId,
          memories: [{ ref: { recordId: "r", revision: 1 }, statement: "Use vp for the relay." }],
        },
      }),
    );
  };
  await using _screen = await render(
    <RegistryContext.Provider value={activeRegistry}>
      <SharedContextThreadControls
        environmentId={macbook}
        threadId={threadA}
        projectId={checkoutId}
      />
    </RegistryContext.Provider>,
  );
  await expect
    .element(page.getByRole("switch", { name: "Brief delivery for this thread" }))
    .toBeVisible();
  expect(calls).toEqual([]);
  await userEvent.click(page.getByRole("button", { name: "Check memories sent" }));
  await expect.element(page.getByText("1 memory sent")).toBeVisible();
  await expect.element(page.getByText("Use vp for the relay.")).toBeVisible();
  expect(calls).toEqual([
    {
      environmentId: macbook,
      input: { accountId: accountA, projectId: checkoutId, threadId: threadA, memoryRunId: runId },
    },
  ]);
  await act(() => appAtomRegistry.set(managedRelaySessionAtom, null));
  await expect.element(page.getByText("Use vp for the relay.")).not.toBeInTheDocument();
});

it("[control:project-memory-browser] opens the project draft on demand and retries an edited save with the same operation key", async () => {
  setup({ guestShareExpiresAt: null });
  using _thread = vi
    .spyOn(environmentThreadShells, "threadShellAtom")
    .mockImplementation(() => harness.threadShellAtom);
  const writes: Array<{ command: DirectAccountControlCommand; idempotencyKey: string }> = [];
  const queries: AccountQuery[] = [];
  harness.sharedContextQuery = ({ query }) => {
    queries.push(query);
    if (query._tag !== "overview") return Effect.die("Unexpected archive lookup");
    return Effect.succeed(linkedOverview());
  };
  harness.sharedContextControl = ({ command, idempotencyKey }) => {
    writes.push({ command, idempotencyKey });
    if (writes.length === 1)
      return Effect.fail(
        new ManagedRelay.ManagedRelaySharedContextError({
          operation: "control",
          failure: "relay-unreachable",
          cause: "Lost response",
        }),
      );
    return Effect.succeed(appliedReceipt);
  };
  const message = { id: MessageId.make("m"), text: "Use the relay. Do not share the rest." };
  await using screen = await render(
    <RegistryContext.Provider value={activeRegistry}>
      <SharedContextActionHost />
      <AssistantMemoryButton
        threadRef={{ environmentId: macbook, threadId: threadA }}
        message={message}
      />
    </RegistryContext.Provider>,
  );
  expect(queries).toEqual([]);
  await userEvent.click(screen.getByRole("button", { name: "Remember for this project" }));
  const dialog = page.getByRole("dialog", { name: "Remember for this project" });
  await expect.element(dialog).toBeVisible();
  const draft = dialog.getByRole("textbox", { name: "Memory" });
  await expect.element(draft).toHaveValue("Use the relay.");
  expect(writes).toEqual([]);
  const statement = "Check the relay with vp.";
  await userEvent.fill(draft, statement);
  const save = dialog.getByRole("button", { name: "Save memory" });
  await userEvent.click(save);
  await expect.element(save).toBeEnabled();
  await expect.element(draft).toHaveValue(statement);
  expect(writes).toHaveLength(1);
  await userEvent.click(save);
  await expect.element(dialog).not.toBeInTheDocument();
  const command = {
    _tag: "correct-memory",
    scope: { _tag: "project", sharedProjectId: "project-a" },
    statement,
    supersedes: null,
  };
  const key = writes[0]?.idempotencyKey;
  expect(key).toBeTruthy();
  expect(writes).toEqual([
    { command, idempotencyKey: key },
    { command, idempotencyKey: key },
  ]);
  expect(harness.pageAtomCalls).toBe(0);
});
