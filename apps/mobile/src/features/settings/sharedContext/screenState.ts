import {
  SharedContextAccountCache,
  SharedContextFlow,
  SharedContextPage,
  SharedContextPageCache,
  SharedContextPanel,
  managedRelaySessionAtom,
  type ManagedRelaySession,
  type SharedContextAccount,
} from "@cocode/client-runtime/relay";
import { runAtomCommand, type AtomCommandResult } from "@cocode/client-runtime/state/runtime";
import type { EnvironmentId, ProjectId } from "@cocode/contracts";
import type {
  AccountId,
  AccountOverview,
  SharedRecord,
  Suppression,
  SuppressionId,
} from "@cocode/contracts/sharedContext";
import type {
  SharedContextEnqueueImportInput,
  SharedContextEnqueueImportResult,
  SharedContextStatusResult,
} from "@cocode/contracts/sharedContextRpc";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import type { AtomRegistry } from "effect/reactivity";

export const MOBILE_LOCK_POLICY: SharedContextAccountCache.LockPolicy = "every-flow-row";

export interface ActiveRow {
  readonly intent: SharedContextFlow.Intent;
  readonly row: string;
}

export interface Controls {
  readonly busy: SharedContextAccountCache.BusyState;
  readonly busyRow: string | null;
  readonly activeSheetRow: string | null;
  readonly locked: boolean;
  readonly onIntent: (intent: SharedContextFlow.Intent, row: string) => void;
}

export function pageControls(input: {
  readonly active: ActiveRow | null;
  readonly busy: SharedContextAccountCache.BusyState;
  readonly flow: Pick<SharedContextFlow.FlowState, "pending" | "step">;
  readonly run: (active: ActiveRow) => void;
}): { readonly active: ActiveRow | null; readonly controls: Controls } {
  const activeSheetRow = input.flow.step !== null ? (input.active?.row ?? null) : null;
  const reloadingKey =
    input.active !== null && input.busy.reloading.has(input.active.row)
      ? input.active.row
      : (input.busy.reloading.values().next().value ?? null);
  const inFlightKey = input.busy.inFlight?.kind === "row" ? input.busy.inFlight.key : null;
  const busyRow = inFlightKey ?? reloadingKey ?? activeSheetRow;
  const active = busyRow !== null && input.active?.row === busyRow ? input.active : null;
  const locked = input.busy.inFlight !== null || input.flow.pending;
  return {
    active,
    controls: {
      busy: input.busy,
      busyRow,
      activeSheetRow,
      locked,
      onIntent: (intent, row) => {
        if (
          activeSheetRow !== null ||
          input.flow.pending ||
          SharedContextAccountCache.flowControlLocked(MOBILE_LOCK_POLICY, input.busy, row)
        ) {
          return;
        }
        input.run({ intent, row });
      },
    },
  };
}

export function rowControls(controls: Controls, row: string) {
  const locked = SharedContextAccountCache.flowControlLocked(
    MOBILE_LOCK_POLICY,
    controls.busy,
    row,
  );
  const busy =
    SharedContextAccountCache.isRowBusy(controls.busy, row) || controls.activeSheetRow === row;
  return {
    busy,
    disabled: locked || busy,
    onIntent: (intent: SharedContextFlow.Intent) => controls.onIntent(intent, row),
  };
}

export type FilterStatus =
  | { readonly kind: "settled" }
  | { readonly kind: "loading" }
  | { readonly kind: "failed"; readonly failure: SharedContextPage.LoadFailure };

export function filterStatus(
  loaded: SharedContextPage.RecordFilter,
  requested: SharedContextPage.RecordFilter,
  failure: SharedContextPage.LoadFailure | null,
): FilterStatus {
  return requested === loaded
    ? { kind: "settled" }
    : failure === null || failure.retrying
      ? { kind: "loading" }
      : { kind: "failed", failure };
}

export function environmentBindingStamp(
  overview: Pick<AccountOverview, "accountId" | "environments">,
  environmentId: EnvironmentId,
  linkedAt?: string | null,
): string {
  const binding = overview.environments.find((item) => item.environmentId === environmentId);
  const state = binding?.state ?? "unbound";
  const identity = binding?.bindingId ?? linkedAt;
  return identity ? `${overview.accountId}:${state}:${identity}` : `${overview.accountId}:${state}`;
}

export function storedSyncTimeForEnvironment(
  overview: Pick<AccountOverview, "environments" | "readAt">,
  overviewLoadedAt: DateTime.Utc,
  environmentId: EnvironmentId,
): SharedContextAccountCache.StoredSyncTime | null {
  const binding = overview.environments.find((item) => item.environmentId === environmentId);
  if (binding?.state !== "bound" || binding.sync === undefined || overview.readAt === undefined) {
    return null;
  }
  const receivedAt = DateTime.make(binding.sync.receivedAt);
  const asOf = DateTime.make(overview.readAt);
  if (Option.isNone(receivedAt) || Option.isNone(asOf)) return null;
  return {
    receivedAt: receivedAt.value,
    asOf: asOf.value,
    overviewLoadedAt,
  };
}

export interface ProjectedChecks {
  readonly statuses: ReadonlyMap<EnvironmentId, SharedContextStatusResult>;
  readonly failed: ReadonlyMap<EnvironmentId, string>;
  readonly checkedAt: ReadonlyMap<EnvironmentId, DateTime.Utc>;
}

export function projectCachedChecks(input: {
  readonly partition: SharedContextAccountCache.CachePartition;
  readonly checks: ReadonlyMap<string, SharedContextAccountCache.CachedCheck>;
  readonly overview: Pick<AccountOverview, "accountId" | "environments">;
  readonly linkedAtByEnvironment?: ReadonlyMap<EnvironmentId, string>;
}): ProjectedChecks {
  const winners = new Map<EnvironmentId, SharedContextAccountCache.CachedCheck>();
  for (const entry of input.checks.values()) {
    const environmentId = entry.key.environmentId;
    const activeStamp = environmentBindingStamp(
      input.overview,
      environmentId,
      input.linkedAtByEnvironment?.get(environmentId),
    );
    const activeKey: SharedContextAccountCache.CheckKey = {
      kind: entry.key.kind,
      environmentId,
      bindingStamp: activeStamp,
    };
    if (
      !SharedContextAccountCache.checkWins({
        activePartition: input.partition,
        activeKey,
        check: entry,
        stored: null,
      })
    ) {
      continue;
    }
    const existing = winners.get(environmentId);
    if (existing === undefined || DateTime.isGreaterThan(entry.readAt, existing.readAt)) {
      winners.set(environmentId, entry);
    }
  }
  const statuses = new Map<EnvironmentId, SharedContextStatusResult>();
  const failed = new Map<EnvironmentId, string>();
  const checkedAt = new Map<EnvironmentId, DateTime.Utc>();
  for (const [environmentId, winner] of winners) {
    if (winner.outcome.kind === "ok") {
      statuses.set(environmentId, winner.outcome.status);
      checkedAt.set(environmentId, winner.readAt);
    } else {
      failed.set(environmentId, winner.outcome.message);
    }
  }
  return { statuses, failed, checkedAt };
}

export interface CheckingSnapshot {
  readonly environments: ReadonlySet<EnvironmentId>;
  readonly models: ReadonlySet<EnvironmentId>;
}

const EMPTY_CHECKING: CheckingSnapshot = {
  environments: new Set(),
  models: new Set(),
};

export interface MobileFlowRunnerPorts {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly manager: SharedContextAccount.SharedContextAccountManager;
  readonly session: ManagedRelaySession;
  readonly now: () => DateTime.Utc;
  readonly status: (
    environmentId: EnvironmentId,
    input: { readonly projectId: ProjectId; readonly accountId: AccountId },
  ) => Promise<AtomCommandResult<SharedContextStatusResult, unknown>>;
  readonly removeHeld: (
    environmentId: EnvironmentId,
    accountId: AccountId,
  ) => Promise<AtomCommandResult<void, unknown>>;
  readonly enqueue: (
    environmentId: EnvironmentId,
    input: typeof SharedContextEnqueueImportInput.Type,
  ) => Promise<AtomCommandResult<SharedContextEnqueueImportResult, unknown>>;
}

export function createMobileFlowRunner(ports: MobileFlowRunnerPorts) {
  let activeScope: SharedContextAccountCache.BusyScope | null = null;
  let activeRow: ActiveRow | null = null;
  let checking: CheckingSnapshot = EMPTY_CHECKING;
  let checkSeq = 0;
  const checkingListeners = new Set<() => void>();

  const notifyChecking = () => {
    for (const listener of checkingListeners) listener();
  };

  const flow = SharedContextFlow.createFlow({
    isCurrent: () => ports.registry.get(managedRelaySessionAtom) === ports.session,
    now: ports.now,
    control: (command) =>
      runAtomCommand(
        ports.registry,
        ports.manager.control,
        {
          session: ports.session,
          command,
          ...(activeScope === null ? {} : { busyScope: activeScope }),
        },
        { reportFailure: false },
      ),
    query: (query) =>
      runAtomCommand(
        ports.registry,
        ports.manager.query,
        { session: ports.session, query },
        { reportFailure: false },
      ),
    status: ports.status,
    removeHeld: async (environmentId, accountId) => {
      const result = await ports.removeHeld(environmentId, accountId);
      if (result._tag === "Success") {
        ports.manager.clearChecks(ports.registry, { environmentId });
      }
      return result;
    },
    enqueue: ports.enqueue,
  });

  const runScoped = async (
    scope: SharedContextAccountCache.BusyScope,
    work: () => Promise<void>,
  ) => {
    const token = ports.manager.beginBusy(ports.registry, scope);
    if (token === null) return;
    activeScope = scope;
    try {
      await work();
    } finally {
      activeScope = null;
      ports.manager.endBusy(ports.registry, token, { keepReloading: true });
      const busyAfter = ports.registry.get(ports.manager.busyAtom);
      if (
        flow.getSnapshot().step === null &&
        (activeRow === null || !busyAfter.reloading.has(activeRow.row))
      ) {
        activeRow = null;
      }
    }
  };

  return {
    flow,
    getActiveRow: (): ActiveRow | null => activeRow,
    getActiveScope: (): SharedContextAccountCache.BusyScope =>
      activeRow !== null ? { kind: "row", key: activeRow.row } : { kind: "dialog" },
    getCheckingSnapshot: (): CheckingSnapshot => checking,
    subscribeChecking(listener: () => void) {
      checkingListeners.add(listener);
      return () => {
        checkingListeners.delete(listener);
      };
    },
    runRow: async (
      rowKey: string,
      intent: SharedContextFlow.Intent,
      data: SharedContextFlow.FlowData,
    ) => {
      const busy = ports.registry.get(ports.manager.busyAtom);
      if (SharedContextAccountCache.flowControlLocked(MOBILE_LOCK_POLICY, busy, rowKey)) return;
      activeRow = { intent, row: rowKey };
      await runScoped({ kind: "row", key: rowKey }, () => flow.run(intent, data));
    },
    runSheetIntent: async (intent: SharedContextFlow.Intent, data: SharedContextFlow.FlowData) => {
      const scope: SharedContextAccountCache.BusyScope =
        activeRow !== null ? { kind: "row", key: activeRow.row } : { kind: "dialog" };
      await runScoped(scope, () => flow.run(intent, data));
    },
    submitSheet: async (values: Readonly<Record<string, string>>) => {
      const scope: SharedContextAccountCache.BusyScope =
        activeRow !== null ? { kind: "row", key: activeRow.row } : { kind: "dialog" };
      await runScoped(scope, () => flow.submit(values));
    },
    closeSheet() {
      flow.close();
      if (flow.getSnapshot().step === null) {
        activeRow = null;
      }
    },
    checkEnvironments: async (
      kind: SharedContextAccountCache.CheckKey["kind"],
      targets: ReadonlyArray<SharedContextFlow.CheckTarget>,
      context: {
        readonly partition: SharedContextAccountCache.CachePartition;
        readonly overview: AccountOverview;
        readonly overviewLoadedAt: DateTime.Utc;
        readonly linkedAtByEnvironment?: ReadonlyMap<EnvironmentId, string>;
        readonly getLinkedAtByEnvironment?: () => ReadonlyMap<EnvironmentId, string>;
      },
    ) => {
      const activeSet = kind === "environment" ? checking.environments : checking.models;
      const fresh = targets.filter((target) => !activeSet.has(target.environmentId));
      if (fresh.length === 0) return;
      const ids = new Set(fresh.map((target) => target.environmentId));
      checking =
        kind === "environment"
          ? { ...checking, environments: new Set([...checking.environments, ...ids]) }
          : { ...checking, models: new Set([...checking.models, ...ids]) };
      notifyChecking();

      await Promise.all(
        fresh.map(async (target) => {
          const requestSeq = (checkSeq += 1);
          const startLinkedAt =
            context.getLinkedAtByEnvironment?.().get(target.environmentId) ??
            context.linkedAtByEnvironment?.get(target.environmentId);
          const capturedStamp = environmentBindingStamp(
            context.overview,
            target.environmentId,
            startLinkedAt,
          );
          const result = await ports
            .status(target.environmentId, {
              projectId: target.projectId,
              accountId: target.accountId,
            })
            .catch(() => null);
          const readAt = ports.now();
          const latestAccount = ports.registry.get(ports.manager.accountAtom);
          const latestOverview =
            latestAccount.kind === "ready" ? latestAccount.overview : context.overview;
          const latestLoadedAt =
            latestAccount.kind === "ready" ? latestAccount.checkedAt : context.overviewLoadedAt;
          const liveLinkedAt =
            context.getLinkedAtByEnvironment?.().get(target.environmentId) ??
            context.linkedAtByEnvironment?.get(target.environmentId);
          const activeBindingStamp = environmentBindingStamp(
            latestOverview,
            target.environmentId,
            liveLinkedAt,
          );
          const stored = storedSyncTimeForEnvironment(
            latestOverview,
            latestLoadedAt,
            target.environmentId,
          );
          const outcome: SharedContextAccountCache.CheckOutcome =
            result?._tag === "Success" && result.value.projectId === target.projectId
              ? { kind: "ok", status: result.value }
              : { kind: "failed", message: `Could not check ${target.name}. Try again.` };
          ports.manager.recordCheck(ports.registry, {
            partition: context.partition,
            key: { kind, environmentId: target.environmentId, bindingStamp: capturedStamp },
            activeBindingStamp,
            readAt,
            requestSeq,
            stored,
            outcome,
          });
        }),
      );

      checking =
        kind === "environment"
          ? {
              ...checking,
              environments: new Set([...checking.environments].filter((id) => !ids.has(id))),
            }
          : {
              ...checking,
              models: new Set([...checking.models].filter((id) => !ids.has(id))),
            };
      notifyChecking();
    },
  };
}

export type MobileFlowRunner = ReturnType<typeof createMobileFlowRunner>;

export function overviewOnlyAccountData(
  overview: AccountOverview,
): SharedContextAccount.SharedContextAccountData {
  return {
    overview,
    records: [],
    nextRecords: null,
    contestedRecords: { kind: "loaded", records: [] },
    importGrants: [],
    nextImportGrants: null,
  };
}

export function createSharedContextPageBuilder() {
  const cache = SharedContextPageCache.createPageCache();
  let previousThreads: SharedContextPageCache.ThreadIndex | null = null;
  return {
    build(input: {
      readonly data: SharedContextAccount.SharedContextAccountData;
      readonly environments: ReadonlyArray<SharedContextFlow.EnvironmentAccess>;
      readonly projects: SharedContextPanel.PanelContext["projects"];
      readonly threads: ReadonlyArray<SharedContextPageCache.ThreadIndexInput>;
      readonly scheduledTasks: ReadonlyArray<SharedContextPage.DestinationCandidate>;
      readonly checks: ReadonlyMap<EnvironmentId, SharedContextStatusResult>;
      readonly checkTimes: SharedContextPage.PageContext["checkTimes"];
      readonly failed: ReadonlyMap<EnvironmentId, string>;
      readonly formatTime: SharedContextPage.PageContext["formatTime"];
      readonly filter: SharedContextPage.RecordFilter;
      readonly lists: SharedContextPage.PageLists;
    }): SharedContextPage.Page {
      const threads = SharedContextPageCache.threadIndex(input.threads, previousThreads);
      previousThreads = threads;
      return cache.build({
        data: input.data,
        context: {
          environments: input.environments,
          projects: input.projects,
          destination: SharedContextPageCache.destinationLookup(threads, input.scheduledTasks),
          checks: input.checks,
          checkTimes: input.checkTimes,
          failed: input.failed,
          formatTime: input.formatTime,
        },
        filter: input.filter,
        lists: input.lists,
      });
    },
    clear() {
      previousThreads = null;
      cache.clear();
    },
  };
}

export type SharedContextPageBuilder = ReturnType<typeof createSharedContextPageBuilder>;

const shortenTitle = (text: string) => {
  const line = text.split("\n")[0] ?? text;
  return line.length > 60 ? `${line.slice(0, 59)}…` : line;
};

export function buildSuppressionRows(
  suppressions: ReadonlyArray<Suppression>,
  records: ReadonlyArray<SharedRecord>,
): ReadonlyArray<SharedContextPage.SuppressionRow> {
  return suppressions.map((suppression) => {
    const memory = records.find((record) => record.recordId === suppression.record.recordId)?.body;
    const title = memory?._tag === "memory" ? shortenTitle(memory.claim) : "Forgotten memory";
    const active = suppression.state === "active";
    const unitCount = suppression.units.length;
    return {
      key: suppression.suppressionId,
      title,
      detail: active
        ? unitCount === 0
          ? "It is not used in briefs or day dream."
          : `It and ${SharedContextPanel.plural(unitCount, "evidence item", "evidence items")} are not used in briefs or day dream.`
        : "Back in automatic use.",
      state: suppression.state,
      status: active
        ? { label: "Excluded from automatic use", tone: "warning" }
        : { label: "Forgetting undone", tone: "neutral" },
      view: {
        name: `View: ${title}`,
        intent: {
          kind: "query",
          label: "View",
          query: { _tag: "record", recordId: suppression.record.recordId },
        },
      },
      undo: active
        ? {
            name: `Undo: ${title}`,
            intent: SharedContextPanel.control(
              "Undo",
              {
                _tag: "reverse-suppression",
                suppressionId: suppression.suppressionId,
                expectedChangedAt: suppression.changedAt,
              },
              "Stop excluding this memory and its known evidence from automatic use? Deleted history stays deleted.",
            ),
          }
        : null,
    };
  });
}

export function buildSuppressionPaging(
  after: SuppressionId | null,
  next: SuppressionId | null,
): SharedContextPage.Paging<SuppressionId> | null {
  if (after === null && next === null) return null;
  return {
    first: after === null ? null : { label: "First", name: "First page of suppressions" },
    next: next === null ? null : { label: "Next", name: "Next page of suppressions", after: next },
  };
}

function buildSuppressionsListView(
  state: SharedContextAccount.ListState,
): SharedContextPage.ListView {
  switch (state.kind) {
    case "loaded":
      return { kind: "loaded" };
    case "loading":
      return { kind: "loading", title: "Loading older suppressions…" };
    case "failed":
      return {
        kind: "failed",
        title: "Could not load older suppressions",
        detail: state.message,
        retry: "Try again",
        retrying: false,
      };
    default: {
      const unhandled: never = state;
      return unhandled;
    }
  }
}

const PREVIEW_OMITTED_DERIVED_PATTERN =
  /^(\d+ additional affected (?:record is|records are) omitted from this preview and will also be affected\.)$/m;

export function extractPreviewOmittedNotice(text: string): {
  readonly body: string;
  readonly omittedNotice: string | null;
} {
  const match = PREVIEW_OMITTED_DERIVED_PATTERN.exec(text);
  if (match === null) return { body: text, omittedNotice: null };
  const omittedNotice = match[1]!;
  const body = text
    .split("\n")
    .filter((line) => line !== omittedNotice)
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { body, omittedNotice };
}

export type RetryListTarget = "records" | "imports" | "suppressions";

export type SharedContextListItem =
  | {
      readonly kind: "summary-coverage";
      readonly key: string;
      readonly coverage: SharedContextPage.Coverage;
    }
  | {
      readonly kind: "summary-capture";
      readonly key: string;
      readonly capture: SharedContextPage.Summary["capture"];
    }
  | {
      readonly kind: "summary-usage";
      readonly key: string;
      readonly usage: SharedContextPage.Usage;
      readonly changeLimit: SharedContextPanel.PanelAction;
    }
  | {
      readonly kind: "attention-request";
      readonly key: string;
      readonly request: SharedContextPage.RequestRow;
    }
  | {
      readonly kind: "attention-review";
      readonly key: string;
      readonly review: NonNullable<SharedContextPage.Attention["review"]>;
    }
  | {
      readonly kind: "records-filter";
      readonly key: string;
      readonly records: SharedContextPage.Records;
      readonly requested: SharedContextPage.RecordFilter;
      readonly filterState: FilterStatus;
      readonly loadingText: string;
    }
  | { readonly kind: "records-filter-failed"; readonly key: string; readonly retryLabel: string }
  | { readonly kind: "record-row"; readonly key: string; readonly row: SharedContextPage.RecordRow }
  | {
      readonly kind: "records-paging";
      readonly key: string;
      readonly paging: SharedContextPage.Paging<SharedContextPage.RecordRow["key"]>;
      readonly disabled: boolean;
    }
  | {
      readonly kind: "project-row";
      readonly key: string;
      readonly project: SharedContextPage.SharedProjectRow;
    }
  | { readonly kind: "link-row"; readonly key: string; readonly link: SharedContextPage.LinkRow }
  | {
      readonly kind: "destination-row";
      readonly key: string;
      readonly row: SharedContextPage.DestinationRow;
    }
  | {
      readonly kind: "destinations-toggle";
      readonly key: string;
      readonly label: string;
      readonly open: boolean;
    }
  | { readonly kind: "destinations-chooser"; readonly key: string }
  | {
      readonly kind: "import-folder";
      readonly key: string;
      readonly folder: SharedContextPage.FolderRow;
    }
  | { readonly kind: "imports-disclosure"; readonly key: string; readonly open: boolean }
  | {
      readonly kind: "import-grant";
      readonly key: string;
      readonly grant: SharedContextPage.GrantRow;
    }
  | {
      readonly kind: "imports-paging";
      readonly key: string;
      readonly paging: SharedContextPage.Paging<SharedContextPage.GrantRow["key"]>;
      readonly disabled: boolean;
    }
  | {
      readonly kind: "day-dream-status";
      readonly key: string;
      readonly dayDream: SharedContextPage.DayDream;
    }
  | {
      readonly kind: "day-dream-schedule";
      readonly key: string;
      readonly schedule: string;
      readonly edit: SharedContextPanel.PanelAction;
    }
  | {
      readonly kind: "day-dream-models";
      readonly key: string;
      readonly dayDream: SharedContextPage.DayDream;
      readonly running: boolean;
    }
  | { readonly kind: "day-dream-run"; readonly key: string; readonly run: SharedContextPage.RunRow }
  | {
      readonly kind: "environment-row";
      readonly key: string;
      readonly row: SharedContextPage.EnvironmentRow;
    }
  | {
      readonly kind: "history-toggle";
      readonly key: string;
      readonly title: string;
      readonly summary: string;
      readonly open: boolean;
    }
  | {
      readonly kind: "history-suppression";
      readonly key: string;
      readonly row: SharedContextPage.SuppressionRow;
    }
  | {
      readonly kind: "history-show-older-suppressions";
      readonly key: string;
      readonly omittedCount: number;
    }
  | {
      readonly kind: "suppressions-paging";
      readonly key: string;
      readonly paging: SharedContextPage.Paging<SuppressionId>;
      readonly disabled: boolean;
    }
  | {
      readonly kind: "history-deletion";
      readonly key: string;
      readonly row: SharedContextPage.DeletionRow;
    }
  | {
      readonly kind: "history-delete-archive";
      readonly key: string;
      readonly deleteArchive: SharedContextPanel.PanelAction;
      readonly detail: string;
    }
  | {
      readonly kind: "list-load";
      readonly key: string;
      readonly list: Exclude<SharedContextPage.ListView, { readonly kind: "loaded" }>;
      readonly retryTarget: RetryListTarget;
    }
  | {
      readonly kind: "action";
      readonly key: string;
      readonly rowKey: string;
      readonly intent: SharedContextPanel.PanelAction;
    }
  | { readonly kind: "empty"; readonly key: string; readonly text: string };

export interface SharedContextListSection {
  readonly key: SharedContextPage.SectionKey;
  readonly title?: string;
  readonly footer?: string;
  readonly data: ReadonlyArray<SharedContextListItem>;
}

export interface BuildSharedContextSectionsInput {
  readonly page: SharedContextPage.Page;
  readonly requestedFilter: SharedContextPage.RecordFilter;
  readonly filterFailure: SharedContextPage.LoadFailure | null;
  readonly loadingText: string;
  readonly pageLoading: boolean;
  readonly choosingDestinations: boolean;
  readonly importsOpen: boolean;
  readonly historyOpen: boolean;
  readonly suppressionsOpen: boolean;
  readonly suppressionPagesSupported: boolean;
  readonly suppressions: ReadonlyArray<Suppression>;
  readonly suppressionsAfter: SuppressionId | null;
  readonly nextSuppressions: SuppressionId | null;
  readonly suppressionsListState: SharedContextAccount.ListState;
  readonly omittedSuppressions: number;
  readonly records: ReadonlyArray<SharedRecord>;
  readonly checkingModels: boolean;
}

export function createSharedContextSectionCache() {
  let previousInput: BuildSharedContextSectionsInput | null = null;
  let previousSections: ReadonlyArray<SharedContextListSection> | null = null;
  return {
    build(input: BuildSharedContextSectionsInput): ReadonlyArray<SharedContextListSection> {
      if (
        previousInput !== null &&
        previousSections !== null &&
        previousInput.page === input.page &&
        previousInput.requestedFilter === input.requestedFilter &&
        previousInput.filterFailure?.title === input.filterFailure?.title &&
        previousInput.filterFailure?.detail === input.filterFailure?.detail &&
        previousInput.filterFailure?.retrying === input.filterFailure?.retrying &&
        previousInput.loadingText === input.loadingText &&
        previousInput.pageLoading === input.pageLoading &&
        previousInput.choosingDestinations === input.choosingDestinations &&
        previousInput.importsOpen === input.importsOpen &&
        previousInput.historyOpen === input.historyOpen &&
        previousInput.suppressionsOpen === input.suppressionsOpen &&
        previousInput.suppressionPagesSupported === input.suppressionPagesSupported &&
        previousInput.suppressions === input.suppressions &&
        previousInput.suppressionsAfter === input.suppressionsAfter &&
        previousInput.nextSuppressions === input.nextSuppressions &&
        previousInput.suppressionsListState === input.suppressionsListState &&
        previousInput.omittedSuppressions === input.omittedSuppressions &&
        previousInput.records === input.records &&
        previousInput.checkingModels === input.checkingModels
      ) {
        return previousSections;
      }
      previousInput = input;
      previousSections = buildSharedContextSections(input);
      return previousSections;
    },
  };
}

export function buildSharedContextSections(
  input: BuildSharedContextSectionsInput,
): ReadonlyArray<SharedContextListSection> {
  const { page } = input;
  const currentFilterState = filterStatus(
    page.records.filter,
    input.requestedFilter,
    input.filterFailure,
  );

  const summaryItems: Array<SharedContextListItem> = [
    { kind: "summary-coverage", key: "summary:coverage", coverage: page.summary.coverage },
    { kind: "summary-capture", key: "summary:capture", capture: page.summary.capture },
    {
      kind: "summary-usage",
      key: "summary:usage",
      usage: page.summary.usage,
      changeLimit: page.summary.changeLimit,
    },
  ];

  const attentionItems: Array<SharedContextListItem> = [
    ...page.attention.requests.map((request): SharedContextListItem => ({
      kind: "attention-request",
      key: `attention:${request.key}`,
      request,
    })),
    ...(page.attention.review === null
      ? []
      : [
          {
            kind: "attention-review" as const,
            key: "attention:review",
            review: page.attention.review,
          },
        ]),
    ...(page.attention.empty === null
      ? []
      : [{ kind: "empty" as const, key: "attention:empty", text: page.attention.empty }]),
  ];

  const recordItems: Array<SharedContextListItem> = [
    {
      kind: "records-filter",
      key: "records:filter",
      records: page.records,
      requested: input.requestedFilter,
      filterState: currentFilterState,
      loadingText: input.loadingText,
    },
    ...(page.records.list.kind === "loaded"
      ? []
      : [
          {
            kind: "list-load" as const,
            key: "records:list-load",
            list: page.records.list,
            retryTarget: "records" as const,
          },
        ]),
    ...(currentFilterState.kind === "failed"
      ? [
          {
            kind: "records-filter-failed" as const,
            key: "records:filter-failed",
            retryLabel: currentFilterState.failure.retry,
          },
        ]
      : []),
    ...page.records.rows.map((row): SharedContextListItem => ({
      kind: "record-row",
      key: `records:${row.key}`,
      row,
    })),
    ...(page.records.empty === null
      ? []
      : [{ kind: "empty" as const, key: "records:empty", text: page.records.empty }]),
    ...(page.records.paging === null
      ? []
      : [
          {
            kind: "records-paging" as const,
            key: "records:paging",
            paging: page.records.paging,
            disabled: input.pageLoading || currentFilterState.kind !== "settled",
          },
        ]),
    { kind: "action", key: "records:add", rowKey: "records:add", intent: page.records.addMemory },
  ];

  const projectItems: Array<SharedContextListItem> = [
    ...page.projects.rows.flatMap((project): ReadonlyArray<SharedContextListItem> => [
      { kind: "project-row", key: `projects:${project.key}`, project },
      ...project.links.map((link): SharedContextListItem => ({
        kind: "link-row",
        key: `links:${project.key}:${link.key}`,
        link,
      })),
    ]),
    ...(page.projects.empty === null
      ? []
      : [{ kind: "empty" as const, key: "projects:empty", text: page.projects.empty }]),
    {
      kind: "action",
      key: "projects:create",
      rowKey: "projects:create",
      intent: page.projects.create,
    },
    ...(page.projects.link === null
      ? []
      : [
          {
            kind: "action" as const,
            key: "projects:link",
            rowKey: "projects:link",
            intent: page.projects.link,
          },
        ]),
    ...(page.projects.linkHint === null || page.projects.empty !== null
      ? []
      : [{ kind: "empty" as const, key: "projects:link-hint", text: page.projects.linkHint }]),
  ];

  const destinationItems: Array<SharedContextListItem> = [
    ...page.destinations.rows.map((row): SharedContextListItem => ({
      kind: "destination-row",
      key: `destinations:${row.key}`,
      row,
    })),
    ...(page.destinations.empty === null
      ? []
      : [{ kind: "empty" as const, key: "destinations:empty", text: page.destinations.empty }]),
    {
      kind: "destinations-toggle",
      key: "destinations:toggle",
      label: page.destinations.add,
      open: input.choosingDestinations,
    },
    ...(input.choosingDestinations
      ? [{ kind: "destinations-chooser" as const, key: "destinations:chooser" }]
      : []),
  ];

  const importItems: Array<SharedContextListItem> = [
    ...page.imports.folders.map((folder): SharedContextListItem => ({
      kind: "import-folder",
      key: `imports:folder:${folder.key}`,
      folder,
    })),
    ...(page.imports.empty === null
      ? []
      : [{ kind: "empty" as const, key: "imports:empty", text: page.imports.empty }]),
    { kind: "imports-disclosure", key: "imports:grants-toggle", open: input.importsOpen },
    ...(input.importsOpen
      ? [
          ...(page.imports.list.kind === "loaded"
            ? []
            : [
                {
                  kind: "list-load" as const,
                  key: "imports:list-load",
                  list: page.imports.list,
                  retryTarget: "imports" as const,
                },
              ]),
          ...page.imports.grants.map((grant): SharedContextListItem => ({
            kind: "import-grant",
            key: `imports:grant:${grant.key}`,
            grant,
          })),
          ...(page.imports.list.kind === "loaded" && page.imports.grants.length === 0
            ? [
                {
                  kind: "empty" as const,
                  key: "imports:grants-empty",
                  text: "No import approvals yet.",
                },
              ]
            : []),
          ...(page.imports.paging === null
            ? []
            : [
                {
                  kind: "imports-paging" as const,
                  key: "imports:paging",
                  paging: page.imports.paging,
                  disabled: input.pageLoading,
                },
              ]),
        ]
      : []),
    ...(page.imports.addFolderHint === null
      ? []
      : [{ kind: "empty" as const, key: "imports:add-hint", text: page.imports.addFolderHint }]),
    ...page.imports.addFolder.map((action): SharedContextListItem => ({
      kind: "action",
      key: `imports:add:${action.label}`,
      rowKey: "imports:add",
      intent: action,
    })),
    { kind: "empty", key: "imports:detection-limit", text: page.imports.detectionLimit },
  ];

  const dayDreamItems: Array<SharedContextListItem> = [
    { kind: "day-dream-status", key: "day-dream:status", dayDream: page.dayDream },
    {
      kind: "day-dream-schedule",
      key: "day-dream:schedule",
      schedule: page.dayDream.schedule,
      edit: page.dayDream.edit,
    },
    {
      kind: "day-dream-models",
      key: "day-dream:models",
      dayDream: page.dayDream,
      running: input.checkingModels,
    },
    ...(page.dayDream.due === null
      ? []
      : [{ kind: "empty" as const, key: "day-dream:due", text: page.dayDream.due }]),
    ...page.dayDream.runs.map((run): SharedContextListItem => ({
      kind: "day-dream-run",
      key: `day-dream:run:${run.key}`,
      run,
    })),
    ...(page.dayDream.olderRuns === null
      ? []
      : [{ kind: "empty" as const, key: "day-dream:older-runs", text: page.dayDream.olderRuns }]),
  ];

  const environmentItems: Array<SharedContextListItem> = [
    ...page.environments.rows.map((row): SharedContextListItem => ({
      kind: "environment-row",
      key: `environments:${row.key}`,
      row,
    })),
    ...(page.environments.empty === null
      ? []
      : [{ kind: "empty" as const, key: "environments:empty", text: page.environments.empty }]),
  ];

  const suppressionsListView = buildSuppressionsListView(input.suppressionsListState);
  const activeSuppressions =
    input.suppressionPagesSupported && input.suppressionsOpen
      ? buildSuppressionRows(input.suppressions, input.records)
      : page.history.suppressions;
  const suppressionsPaging =
    input.suppressionPagesSupported &&
    input.suppressionsOpen &&
    suppressionsListView.kind === "loaded"
      ? buildSuppressionPaging(input.suppressionsAfter, input.nextSuppressions)
      : null;

  const historyItems: Array<SharedContextListItem> = [
    {
      kind: "history-toggle",
      key: "history:toggle",
      title: page.history.title,
      summary: page.history.summary,
      open: input.historyOpen,
    },
    ...(input.historyOpen
      ? [
          ...(input.suppressionPagesSupported &&
          input.suppressionsOpen &&
          suppressionsListView.kind !== "loaded"
            ? [
                {
                  kind: "list-load" as const,
                  key: "history:suppressions-load",
                  list: suppressionsListView,
                  retryTarget: "suppressions" as const,
                },
              ]
            : []),
          ...activeSuppressions.map((row): SharedContextListItem => ({
            kind: "history-suppression",
            key: `history:suppression:${row.key}`,
            row,
          })),
          ...(input.suppressionPagesSupported &&
          !input.suppressionsOpen &&
          input.omittedSuppressions > 0
            ? [
                {
                  kind: "history-show-older-suppressions" as const,
                  key: "history:show-older-suppressions",
                  omittedCount: input.omittedSuppressions,
                },
              ]
            : []),
          ...(suppressionsPaging === null
            ? []
            : [
                {
                  kind: "suppressions-paging" as const,
                  key: "history:suppressions-paging",
                  paging: suppressionsPaging,
                  disabled: input.pageLoading,
                },
              ]),
          ...page.history.deletions.map((row): SharedContextListItem => ({
            kind: "history-deletion",
            key: `history:deletion:${row.key}`,
            row,
          })),
          ...(page.history.moreDeletions === null
            ? []
            : [
                {
                  kind: "empty" as const,
                  key: "history:more-deletions",
                  text: page.history.moreDeletions,
                },
              ]),
          {
            kind: "history-delete-archive" as const,
            key: "history:delete-archive",
            deleteArchive: page.history.deleteArchive,
            detail: page.history.deleteArchiveDetail,
          },
        ]
      : []),
  ];

  const byKey: Record<SharedContextPage.SectionKey, SharedContextListSection> = {
    summary: {
      key: "summary",
      title: page.summary.title,
      footer: page.summary.meaning,
      data: summaryItems,
    },
    attention: { key: "attention", title: page.attention.title, data: attentionItems },
    records: { key: "records", title: page.records.title, data: recordItems },
    projects: {
      key: "projects",
      title: page.projects.title,
      footer: page.projects.meaning,
      data: projectItems,
    },
    destinations: {
      key: "destinations",
      title: page.destinations.title,
      footer: page.destinations.meaning,
      data: destinationItems,
    },
    imports: {
      key: "imports",
      title: page.imports.title,
      footer: page.imports.meaning,
      data: importItems,
    },
    dayDream: {
      key: "dayDream",
      title: page.dayDream.title,
      footer: page.dayDream.meaning,
      data: dayDreamItems,
    },
    environments: {
      key: "environments",
      title: page.environments.title,
      footer: page.environments.meaning,
      data: environmentItems,
    },
    history: { key: "history", data: historyItems },
  };

  return SharedContextPage.SECTION_ORDER.map((key) => byKey[key]);
}
