import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  SharedContextAccountCache,
  SharedContextBatch,
  SharedContextFlow,
  SharedContextPage,
  SharedContextPageCache,
  SharedContextPanel,
  managedRelaySessionAtom,
  type ManagedRelaySession,
  type SharedContextAccount,
} from "@cocode/client-runtime/relay";
import type { EnvironmentId } from "@cocode/contracts/baseSchemas";
import type { TimestampFormat } from "@cocode/contracts/settings";
import type {
  ControlRequestId,
  ImportGrantId,
  RecordId,
  SharedRecord,
  Suppression,
  SuppressionId,
} from "@cocode/contracts/sharedContext";
import * as DateTime from "effect/DateTime";
import { type M, msg, part, plural, useMessages } from "gt-react";
import { LibraryBigIcon } from "lucide-react";
import { useContext, useEffect, useRef, useState } from "react";

import { requestSignInDialog } from "../../../auth/AuthProvider";
import { hasCloudPublicConfig } from "../../../cloud/publicConfig";
import { sharedContextAccount } from "../../../cloud/sharedContextState";
import { useClientSettings } from "../../../hooks/useSettings";
import { useStableCallback } from "../../../hooks/useStableCallback";
import { useProjects, useQuietThreadShells } from "../../../state/entities";
import { formatUpcomingTimestamp } from "../../../timestampFormat";
import { Button } from "../../ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../../ui/empty";
import {
  SettingsPageContainer,
  SettingsSection,
  scrollToSettingsTarget,
  useSettingsSearchTargetHandled,
  useSettingsSearchTargetId,
} from "../settingsLayout";
import {
  SharedContextDestinationChooser,
  useScheduledTaskCandidates,
} from "./SharedContextDestinationChooser";
import { SharedContextFlowDialog } from "./SharedContextFlowDialog";
import { SharedContextRow } from "./SharedContextRow";
import {
  AttentionSection,
  DayDreamSection,
  DestinationsSection,
  EnvironmentsSection,
  HistorySection,
  ImportsSection,
  ProjectsSection,
  RecordsSection,
  RetryButton,
  SECTION_IDS,
  SharedContextViewTabs,
  SummarySection,
  type SectionBatchProps,
} from "./SharedContextSections";
import { currentSharedContextSessionKey, sharedContextFocusTickAtom } from "./sharedContextFocus";
import { useFocusFallback } from "./useFocusFallback";
import { useSharedContextEnvironments } from "./useSharedContextEnvironments";
import { projectCachedChecks, useSharedContextFlow } from "./useSharedContextFlow";

type PageView = SharedContextAccount.SharedContextPageView;
type ReadyView = Extract<PageView, { readonly kind: "ready" }>;
type DisabledView = Extract<PageView, { readonly kind: "disabled" }>;
type DisabledState = Extract<SharedContextPage.ViewState, { readonly kind: "disabled" }>;

function makeTimeFormatters(timestampFormat: TimestampFormat) {
  const formatTime = (at: DateTime.Utc) =>
    formatUpcomingTimestamp(DateTime.formatIso(at), timestampFormat);
  const formatWhen = (at: DateTime.Utc) =>
    DateTime.toDate(at).toDateString() === new Date(Date.now()).toDateString()
      ? `at ${formatTime(at)}`
      : formatTime(at);
  return { formatTime, formatWhen };
}

const TIME_FORMATTERS: Record<
  TimestampFormat,
  {
    readonly formatTime: (at: DateTime.Utc) => string;
    readonly formatWhen: (at: DateTime.Utc) => string;
  }
> = {
  locale: makeTimeFormatters("locale"),
  "12-hour": makeTimeFormatters("12-hour"),
  "24-hour": makeTimeFormatters("24-hour"),
};

const LOADED_LIST_VIEW: SharedContextPage.ListView = { kind: "loaded" };

function shortenClaim(text: string): string {
  const line = text.split("\n")[0] ?? text;
  return line.length > 60 ? `${line.slice(0, 59)}…` : line;
}

function buildSuppressionRows(
  suppressions: ReadonlyArray<Suppression>,
  records: ReadonlyArray<SharedRecord>,
  resolve: M,
): ReadonlyArray<SharedContextPage.SuppressionRow> {
  return suppressions.map((suppression) => {
    const memory = records.find((record) => record.recordId === suppression.record.recordId)?.body;
    const title =
      memory?._tag === "memory" ? shortenClaim(memory.claim) : resolve(msg("Forgotten memory"));
    const active = suppression.state === "active";
    return {
      key: suppression.suppressionId,
      title,
      detail: active
        ? suppression.units.length === 0
          ? resolve(msg("It is not used in briefs or day dream."))
          : resolve(
              msg`${plural(
                { count: suppression.units.length },
                {
                  one: part`It and ${{ count: suppression.units.length }} evidence item are not used in briefs or day dream.`,
                  other: part`It and ${{ count: suppression.units.length }} evidence items are not used in briefs or day dream.`,
                },
              )}`,
            )
        : resolve(msg("Back in automatic use.")),
      state: suppression.state,
      status: active
        ? { label: resolve(msg("Excluded from automatic use")), tone: "warning" }
        : { label: resolve(msg("Forgetting undone")), tone: "neutral" },
      view: {
        name: resolve(msg`View: ${{ title }}`),
        intent: {
          kind: "query",
          label: resolve(msg("View")),
          query: { _tag: "record", recordId: suppression.record.recordId },
        },
      },
      undo: active
        ? {
            name: resolve(msg`Undo: ${{ title }}`),
            intent: SharedContextPanel.control(
              resolve(msg("Undo")),
              {
                _tag: "reverse-suppression",
                suppressionId: suppression.suppressionId,
                expectedChangedAt: suppression.changedAt,
              },
              resolve(
                msg(
                  "Stop excluding this memory and its known evidence from automatic use? Deleted history stays deleted.",
                ),
              ),
            ),
          }
        : null,
    };
  });
}

function buildSuppressionsListView(
  state: SharedContextAccount.ListState,
  resolve: M,
): SharedContextPage.ListView {
  switch (state.kind) {
    case "loaded":
      return LOADED_LIST_VIEW;
    case "loading":
      return {
        kind: "loading",
        title: resolve(msg("Loading forgotten memories…")),
      };
    case "failed":
      return {
        kind: "failed",
        title: resolve(msg("Could not load forgotten memories")),
        detail: state.message,
        retry: resolve(msg("Try again")),
        retrying: false,
      };
    default: {
      const unhandled: never = state;
      return unhandled;
    }
  }
}

function buildSuppressionsPaging(
  after: SuppressionId | null,
  next: SuppressionId | null,
  resolve: M,
): SharedContextPage.Paging<SuppressionId> | null {
  if (after === null && next === null) return null;
  return {
    first:
      after === null
        ? null
        : { label: resolve(msg("First")), name: resolve(msg("First page of suppressions")) },
    next:
      next === null
        ? null
        : {
            label: resolve(msg("Next")),
            name: resolve(msg("Next page of suppressions")),
            after: next,
          },
  };
}

function createReadyPageCaches() {
  const pageCache = SharedContextPageCache.createPageCache();
  const suppressionCache = SharedContextPageCache.createMemoizedSectionCache<{
    readonly rows: ReadonlyArray<SharedContextPage.SuppressionRow> | null;
    readonly list: SharedContextPage.ListView;
    readonly paging: SharedContextPage.Paging<SuppressionId> | null;
  }>();
  let lastThreads: SharedContextPageCache.ThreadIndex | null = null;
  return {
    buildView(
      view: SharedContextPage.PageView,
      threads: ReadonlyArray<SharedContextPageCache.ThreadIndexInput>,
      tasks: ReadonlyArray<SharedContextPage.DestinationCandidate>,
      inputs: {
        readonly data: SharedContextAccount.SharedContextAccountData;
        readonly context: Omit<SharedContextPage.PageContext, "destination">;
        readonly filter: SharedContextPage.RecordFilter;
        readonly lists: SharedContextPage.PageLists;
      },
    ): SharedContextPage.PageModel {
      lastThreads = SharedContextPageCache.threadIndex(threads, lastThreads);
      return pageCache.buildView({
        view,
        data: inputs.data,
        filter: inputs.filter,
        lists: inputs.lists,
        context: {
          ...inputs.context,
          destination: SharedContextPageCache.destinationLookup(lastThreads, tasks),
        },
      });
    },
    buildSuppressions(
      enabled: boolean,
      suppressions: ReadonlyArray<Suppression>,
      records: ReadonlyArray<SharedRecord>,
      listState: SharedContextAccount.ListState,
      after: SuppressionId | null,
      next: SuppressionId | null,
      resolve: M,
    ) {
      const rows = suppressionCache.get("rows", [enabled, suppressions, records, resolve], () =>
        enabled ? buildSuppressionRows(suppressions, records, resolve) : null,
      );
      const list = suppressionCache.get(
        "list",
        [enabled, listState.kind, listState.kind === "failed" ? listState.message : null, resolve],
        () => (enabled ? buildSuppressionsListView(listState, resolve) : LOADED_LIST_VIEW),
      );
      const paging = suppressionCache.get(
        "paging",
        [enabled, listState.kind === "loaded", after, next, resolve],
        () =>
          enabled && listState.kind === "loaded"
            ? buildSuppressionsPaging(after, next, resolve)
            : null,
      );
      return { rows, list, paging };
    },
  };
}

export function SharedContextSettingsPage() {
  return (
    <SettingsPageContainer>
      <SharedContextSettingsContent />
    </SettingsPageContainer>
  );
}

interface ViewSelectionState {
  readonly view: SharedContextPage.PageView;
  readonly session: ManagedRelaySession | null;
  readonly targetSection: SharedContextPage.SectionKey | null;
  readonly targetSessionKey: string | null;
  readonly focusRequestId: number;
}

function SharedContextSettingsContent() {
  const registry = useContext(RegistryContext);
  const activeSession = useAtomValue(managedRelaySessionAtom);
  const focusTick = useAtomValue(sharedContextFocusTickAtom);
  const searchTargetId = useSettingsSearchTargetId();
  const onTargetHandled = useSettingsSearchTargetHandled();

  const [viewSelection, setViewSelection] = useState<ViewSelectionState>(() => {
    const initialSessionKey = currentSharedContextSessionKey(registry);
    const initialHandoff = SharedContextPage.peekFocus(initialSessionKey);
    const initialSearch = SharedContextPage.sectionForTargetId(searchTargetId);
    const initialView: SharedContextPage.PageView =
      initialHandoff !== null
        ? SharedContextPage.sectionView(initialHandoff.section)
        : initialSearch !== null
          ? SharedContextPage.sectionView(initialSearch.section)
          : "overview";
    return {
      view: initialView,
      session: activeSession,
      targetSection: null,
      targetSessionKey: null,
      focusRequestId: 0,
    };
  });
  const [suppressionsDisclosure, setSuppressionsDisclosure] = useState<{
    readonly open: boolean;
    readonly session: ManagedRelaySession | null;
  }>({ open: false, session: activeSession });
  const [historyOpenRequest, setHistoryOpenRequest] = useState(0);
  const handledFocusRequestIdRef = useRef(0);

  const activeView: SharedContextPage.PageView =
    viewSelection.session === activeSession ? viewSelection.view : "overview";
  const suppressionsOpen =
    suppressionsDisclosure.open && suppressionsDisclosure.session === activeSession;

  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- Triggers stale-while-revalidate when opening Settings on cached data.
  useEffect(() => {
    sharedContextAccount.revalidate(registry);
  }, [registry]);

  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- Clears any abandoned focus handoff on unmount so a later visit starts cleanly on Overview (SCO-S2-FOCUS-HANDOFF).
  useEffect(() => () => SharedContextPage.clearFocus(), []);

  const view = useAtomValue(
    sharedContextAccount.pageAtom({
      records: activeView === "overview",
      imports: activeView === "sources",
      suppressions: activeView === "devices" && suppressionsOpen,
    }),
  );

  const sessionKey = view.kind === "signed-out" ? null : view.sessionKey;
  const [trackedSessionKey, setTrackedSessionKey] = useState<string | null>(sessionKey);
  if (trackedSessionKey !== sessionKey) {
    setTrackedSessionKey(sessionKey);
    setViewSelection((current) => ({
      view: "overview",
      session: activeSession,
      targetSection: null,
      targetSessionKey: null,
      focusRequestId: current.focusRequestId,
    }));
    setSuppressionsDisclosure({ open: false, session: activeSession });
  }

  const [trackedSearchTargetId, setTrackedSearchTargetId] = useState<string | null>(null);
  const searchTargetSection = SharedContextPage.sectionForTargetId(searchTargetId);
  if (trackedSearchTargetId !== searchTargetId) {
    setTrackedSearchTargetId(searchTargetId);
    if (searchTargetSection !== null) {
      const targetView = SharedContextPage.sectionView(searchTargetSection.section);
      setViewSelection((current) => ({
        view: targetView,
        session: activeSession,
        targetSection: searchTargetSection.section,
        targetSessionKey: sessionKey,
        focusRequestId: current.focusRequestId + 1,
      }));
      if (searchTargetSection.section === "history") {
        setHistoryOpenRequest((count) => count + 1);
      }
    }
  }

  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- Strips any search target hash after handling so zero URL view state remains (ADR 0007).
  useEffect(() => {
    if (searchTargetSection !== null) {
      onTargetHandled();
    }
  }, [onTargetHandled, searchTargetSection]);

  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- Consumes one-shot in-memory focus handoff asynchronously so StrictMode mounts and cancelled visits never leak focus (SCO-S2-FOCUS-HANDOFF).
  useEffect(() => {
    let cancelled = false;
    void Promise.resolve(focusTick).then(() => {
      if (cancelled) return;
      const handoff = SharedContextPage.consumeFocus(sessionKey);
      if (handoff === null) return;
      const targetView = SharedContextPage.sectionView(handoff.section);
      setViewSelection((current) => ({
        view: targetView,
        session: activeSession,
        targetSection: handoff.section,
        targetSessionKey: sessionKey,
        focusRequestId: current.focusRequestId + 1,
      }));
      if (handoff.section === "history") {
        setHistoryOpenRequest((count) => count + 1);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [activeSession, focusTick, sessionKey]);

  const readyKind = view.kind;
  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- Scrolls and focuses the target section once the owning view mounts under the matching session.
  useEffect(() => {
    if (
      readyKind !== "ready" ||
      viewSelection.targetSection === null ||
      viewSelection.focusRequestId === handledFocusRequestIdRef.current
    ) {
      return;
    }
    if (viewSelection.targetSessionKey !== sessionKey) {
      handledFocusRequestIdRef.current = viewSelection.focusRequestId;
      return;
    }
    if (activeView !== SharedContextPage.sectionView(viewSelection.targetSection)) return;
    scrollToSettingsTarget(SECTION_IDS[viewSelection.targetSection]);
    handledFocusRequestIdRef.current = viewSelection.focusRequestId;
  }, [activeView, readyKind, sessionKey, viewSelection]);

  const onSelectView = useStableCallback((nextView: SharedContextPage.PageView) => {
    setViewSelection((current) => ({
      view: nextView,
      session: activeSession,
      targetSection: null,
      targetSessionKey: null,
      focusRequestId: current.focusRequestId,
    }));
  });
  const onOpenSuppressions = useStableCallback(() => {
    setSuppressionsDisclosure({ open: true, session: activeSession });
  });

  return (
    <AccountState
      view={view}
      activeView={activeView}
      suppressionsOpen={suppressionsOpen}
      historyOpenRequest={historyOpenRequest}
      onSelectView={onSelectView}
      onOpenSuppressions={onOpenSuppressions}
    />
  );
}

function AccountState({
  view,
  activeView,
  suppressionsOpen,
  historyOpenRequest,
  onSelectView,
  onOpenSuppressions,
}: {
  readonly view: PageView;
  readonly activeView: SharedContextPage.PageView;
  readonly suppressionsOpen: boolean;
  readonly historyOpenRequest: number;
  readonly onSelectView: (view: SharedContextPage.PageView) => void;
  readonly onOpenSuppressions: () => void;
}) {
  const registry = useContext(RegistryContext);
  const state = SharedContextPage.describeView(view, hasCloudPublicConfig());
  if (view.kind === "ready")
    return (
      <ReadyPage
        key={view.sessionKey}
        view={view}
        activeView={activeView}
        suppressionsOpen={suppressionsOpen}
        historyOpenRequest={historyOpenRequest}
        onSelectView={onSelectView}
        onOpenSuppressions={onOpenSuppressions}
      />
    );
  if (view.kind === "disabled" && state.kind === "disabled")
    return <DisabledPage key={view.sessionKey} view={view} state={state} />;
  switch (state.kind) {
    case "signed-out":
      return (
        <SettingsSection
          id={SECTION_IDS.summary}
          title={SharedContextPage.LABELS.page}
          variant="plain"
        >
          <Empty>
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <LibraryBigIcon />
              </EmptyMedia>
              <EmptyTitle>{state.title}</EmptyTitle>
              <EmptyDescription>{state.detail}</EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <Button
                size="sm"
                disabled={state.signInBlocked !== null}
                onClick={requestSignInDialog}
              >
                {SharedContextPage.LABELS.signIn}
              </Button>
            </EmptyContent>
          </Empty>
        </SettingsSection>
      );
    case "loading":
      return (
        <SettingsSection
          id={SECTION_IDS.summary}
          title={SharedContextPage.LABELS.page}
          variant="plain"
          aria-busy
        >
          {null}
        </SettingsSection>
      );
    case "failed":
      return (
        <SettingsSection id={SECTION_IDS.summary} title={SharedContextPage.LABELS.page}>
          <SharedContextRow
            title={state.title}
            description={state.detail}
            role="alert"
            control={
              <RetryButton failure={state} onRetry={() => sharedContextAccount.refresh(registry)} />
            }
          />
        </SettingsSection>
      );
    case "disabled":
    case "ready":
    case "refreshing":
      return null;
    default: {
      const unhandled: never = state;
      return unhandled;
    }
  }
}

function DisabledPage({
  view,
  state,
}: {
  readonly view: DisabledView;
  readonly state: DisabledState;
}) {
  const shared = useSharedContextFlow(view.session);
  const step = shared.state.step;
  const locked = SharedContextAccountCache.flowControlLocked(
    "initiating-row",
    shared.busy,
    "disabled:enable",
  );
  return (
    <>
      <SettingsSection
        id={SECTION_IDS.summary}
        title={SharedContextPage.LABELS.page}
        variant="plain"
      >
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <LibraryBigIcon />
            </EmptyMedia>
            <EmptyTitle>{state.title}</EmptyTitle>
            <EmptyDescription>{state.detail}</EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button
              size="sm"
              disabled={locked || shared.state.pending || view.pending}
              onClick={(event) =>
                shared.act(state.enable, event.currentTarget, null, "disabled:enable")
              }
            >
              {state.enable.label}
            </Button>
          </EmptyContent>
        </Empty>
      </SettingsSection>
      {step === null ? null : (
        <SharedContextFlowDialog
          step={step}
          notice={shared.state.notice}
          pending={shared.state.pending}
          origin={shared.origin}
          session={view.session}
          importContext={{ projects: [] }}
          links={[]}
          environments={[]}
          onRun={(intent) => void shared.run(intent, null)}
          onSubmit={(values) => void shared.submit(values)}
          onClose={shared.flow.close}
        />
      )}
    </>
  );
}

const EMPTY_RECORD_SELECTION: ReadonlySet<RecordId> = new Set();
const EMPTY_REQUEST_SELECTION: ReadonlySet<ControlRequestId> = new Set();

function ReadyPage({
  view,
  activeView,
  suppressionsOpen,
  historyOpenRequest,
  onSelectView,
  onOpenSuppressions,
}: {
  readonly view: ReadyView;
  readonly activeView: SharedContextPage.PageView;
  readonly suppressionsOpen: boolean;
  readonly historyOpenRequest: number;
  readonly onSelectView: (view: SharedContextPage.PageView) => void;
  readonly onOpenSuppressions: () => void;
}) {
  const m = useMessages();
  const registry = useContext(RegistryContext);
  const environments = useSharedContextEnvironments();
  const localProjects = useProjects();
  const threads = useQuietThreadShells();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const pendingBatches = useAtomValue(sharedContextAccount.pendingBatchesAtom);
  const [selectedRecords, setSelectedRecords] =
    useState<ReadonlySet<RecordId>>(EMPTY_RECORD_SELECTION);
  const [selectedRequests, setSelectedRequests] =
    useState<ReadonlySet<ControlRequestId>>(EMPTY_REQUEST_SELECTION);
  const lastBatchRef = useRef<
    | { readonly kind: "records"; readonly keys: ReadonlyArray<RecordId> }
    | { readonly kind: "requests"; readonly keys: ReadonlyArray<ControlRequestId> }
    | null
  >(null);
  const shared = useSharedContextFlow(view.session, {
    onReceipt: (command, receipt) => {
      if (command._tag !== "batch-control") return;
      const last = lastBatchRef.current;
      if (command.items.length === 1 && command.items[0]?._tag === "forget-memories") {
        const forgetKeys = command.items[0].records.map((ref) => ref.recordId);
        setSelectedRecords((current) =>
          SharedContextBatch.reconcileSelectionAfterReceipt(current, forgetKeys, command, receipt),
        );
        return;
      }
      if (last?.kind === "records") {
        setSelectedRecords((current) =>
          SharedContextBatch.reconcileSelectionAfterReceipt(current, last.keys, command, receipt),
        );
      } else if (last?.kind === "requests") {
        setSelectedRequests((current) =>
          SharedContextBatch.reconcileSelectionAfterReceipt(current, last.keys, command, receipt),
        );
      }
    },
  });
  const focusFallback = useFocusFallback();
  const [caches] = useState(createReadyPageCaches);
  const [requested, setRequested] = useState<SharedContextPage.RecordFilter | null>(null);
  const [choosing, setChoosing] = useState(false);

  const flowState = shared.state;
  const data = view.data;
  const exposures = data.overview.controls.exposures;
  const connected = environments.filter((environment) => environment.connected);
  const taskEnvironments = connected
    .map((environment) => environment.environmentId)
    .filter((id) =>
      exposures.some(
        (exposure) =>
          exposure.target._tag === "scheduled-task" && exposure.target.environmentId === id,
      ),
    );
  const tasks = useScheduledTaskCandidates(taskEnvironments);
  const projects = localProjects.map((project) => ({
    environmentId: project.environmentId,
    localProjectId: project.id,
    name: project.title,
    path: project.workspaceRoot,
  }));
  const { formatTime, formatWhen } = TIME_FORMATTERS[timestampFormat];
  const projectedChecks = projectCachedChecks(data.overview, view.partition, shared.checks);
  const loaded = SharedContextPage.loadedFilter(view.recordKinds);
  const selected = requested ?? loaded;
  const model = caches.buildView(activeView, threads, tasks, {
    data,
    context: {
      environments,
      projects,
      checks: projectedChecks.statuses,
      checkTimes: { overviewLoadedAt: view.checkedAt, checkedAt: projectedChecks.checkedAt },
      failed: projectedChecks.failed,
      formatTime,
      formatWhen,
    },
    filter: loaded,
    lists: view,
  });

  const suppressionsUi = caches.buildSuppressions(
    activeView === "devices" && view.suppressionPagesSupported && suppressionsOpen,
    view.suppressions,
    data.records,
    view.lists.suppressions,
    view.suppressionsAfter,
    view.nextSuppressions,
    m,
  );

  const onIntent = useStableCallback(
    (intent: SharedContextFlow.Intent, opener: HTMLElement | null, rowKey: string) =>
      shared.act(intent, opener, data, rowKey),
  );
  const checked = SharedContextPage.checkedStatus(view, formatTime);
  const failure = SharedContextPage.refreshFailure(view, formatTime);
  const refresh = useStableCallback(() => sharedContextAccount.refresh(registry));
  const showRecords = useStableCallback((filter: SharedContextPage.RecordFilter) => {
    setRequested(filter);
    setSelectedRecords(EMPTY_RECORD_SELECTION);
    sharedContextAccount.recordsPage(
      registry,
      view.session,
      null,
      SharedContextPage.RECORD_FILTERS[filter].kinds,
    );
  });
  const onRecordsPage = useStableCallback((after: RecordId | null) => {
    setSelectedRecords(EMPTY_RECORD_SELECTION);
    sharedContextAccount.recordsPage(registry, view.session, after);
  });
  const onRetryRecords = useStableCallback(() => {
    if (selected !== loaded) {
      sharedContextAccount.recordsPage(
        registry,
        view.session,
        null,
        SharedContextPage.RECORD_FILTERS[selected].kinds,
      );
      return;
    }
    sharedContextAccount.recordsPage(registry, view.session, view.recordsAfter);
  });
  const onImportsPage = useStableCallback((after: ImportGrantId | null) =>
    sharedContextAccount.importsPage(registry, view.session, after),
  );
  const onRetryImports = useStableCallback(() =>
    sharedContextAccount.importsPage(registry, view.session, view.importsAfter),
  );
  const onShowOlderSuppressions = useStableCallback(() => {
    const lastOverviewId = data.overview.suppressions.at(-1)?.suppressionId ?? null;
    sharedContextAccount.suppressionsPage(registry, view.session, lastOverviewId);
    onOpenSuppressions();
  });
  const onSuppressionsPage = useStableCallback((after: SuppressionId | null) =>
    sharedContextAccount.suppressionsPage(registry, view.session, after),
  );
  const onRetrySuppressions = useStableCallback(() =>
    sharedContextAccount.suppressionsPage(registry, view.session, view.suppressionsAfter),
  );
  const onAddDestination = useStableCallback((opener: HTMLElement) => {
    shared.remember(opener, "destinations:add");
    setChoosing(true);
  });
  const onCheckModels = useStableCallback((opener: HTMLElement) => {
    if (model.body.view !== "sources") return;
    void shared.check("models", model.body.dayDream.checkModels.targets, opener);
  });
  const onCheckEnvironment = useStableCallback(
    (target: SharedContextFlow.CheckTarget, opener: HTMLElement) => {
      void shared.check("environment", [target], opener);
    },
  );
  const onClearHeld = useStableCallback((environmentId: EnvironmentId, opener: HTMLElement) => {
    const environment = environments.find((item) => item.environmentId === environmentId);
    const status = projectedChecks.statuses.get(environmentId);
    const intent =
      environment === undefined || status === undefined
        ? null
        : SharedContextFlow.clearHeldData(environment, status);
    if (intent !== null) onIntent(intent, opener, `environment:${environmentId}`);
  });

  const batchEnabled = SharedContextBatch.isBatchControlSupported(data.overview);
  const batchBusy = shared.busy.inFlight !== null || flowState.pending;
  const selectableRecordList = batchEnabled
    ? SharedContextBatch.selectableRecordIds(data, loaded)
    : [];
  const selectableRecordSet = new Set<RecordId>(selectableRecordList);
  const prunedRecordSelection =
    batchEnabled && activeView === "overview"
      ? SharedContextBatch.pruneSelection(selectedRecords, selectableRecordList)
      : EMPTY_RECORD_SELECTION;
  const recordActions = batchEnabled
    ? SharedContextBatch.recordBatchActions(data, prunedRecordSelection)
    : [];

  const selectableRequestList = batchEnabled ? SharedContextBatch.selectableRequestIds(data) : [];
  const selectableRequestSet = new Set<ControlRequestId>(selectableRequestList);
  const prunedRequestSelection =
    batchEnabled && activeView === "overview"
      ? SharedContextBatch.pruneSelection(selectedRequests, selectableRequestList)
      : EMPTY_REQUEST_SELECTION;
  const requestToolbar = batchEnabled
    ? SharedContextBatch.requestBatchActions(data, prunedRequestSelection)
    : { actions: [], destructiveNote: null };

  const onToggleRecord = useStableCallback((id: RecordId) => {
    setSelectedRecords((current) => SharedContextBatch.toggleSelection(current, id));
  });
  const onSelectAllRecords = useStableCallback(() => {
    setSelectedRecords(SharedContextBatch.selectAllLoaded(selectableRecordList));
  });
  const onClearRecords = useStableCallback(() => {
    setSelectedRecords(EMPTY_RECORD_SELECTION);
  });
  const onRecordBatchAction = useStableCallback(
    (action: SharedContextBatch.BatchToolbarAction<RecordId>, opener: HTMLElement | null) => {
      lastBatchRef.current = { kind: "records", keys: action.itemKeys };
      onIntent(action.intent, opener, "records:batch");
    },
  );
  const onToggleRequest = useStableCallback((id: ControlRequestId) => {
    setSelectedRequests((current) => SharedContextBatch.toggleSelection(current, id));
  });
  const onSelectAllRequests = useStableCallback(() => {
    setSelectedRequests(SharedContextBatch.selectAllLoaded(selectableRequestList));
  });
  const onClearRequests = useStableCallback(() => {
    setSelectedRequests(EMPTY_REQUEST_SELECTION);
  });
  const onRequestBatchAction = useStableCallback(
    (
      action: SharedContextBatch.BatchToolbarAction<ControlRequestId>,
      opener: HTMLElement | null,
    ) => {
      lastBatchRef.current = { kind: "requests", keys: action.itemKeys };
      onIntent(action.intent, opener, "requests:batch");
    },
  );
  const onRetryPendingBatch = useStableCallback(
    (entry: SharedContextAccount.PendingBatchEntry, opener: HTMLElement | null) => {
      lastBatchRef.current = null;
      onIntent(
        SharedContextPanel.control(m(msg("Retry batch")), entry.command),
        opener,
        `batch:${entry.idempotencyKey}`,
      );
    },
  );

  const recordsBatch: SectionBatchProps<RecordId> | undefined = batchEnabled
    ? {
        enabled: true,
        selectableIds: selectableRecordSet,
        selectedIds: prunedRecordSelection,
        actions: recordActions,
        busy: batchBusy,
        onToggle: onToggleRecord,
        onSelectAll: onSelectAllRecords,
        onClear: onClearRecords,
        onBatchAction: onRecordBatchAction,
      }
    : undefined;
  const requestsBatch: SectionBatchProps<ControlRequestId> | undefined = batchEnabled
    ? {
        enabled: true,
        selectableIds: selectableRequestSet,
        selectedIds: prunedRequestSelection,
        actions: requestToolbar.actions,
        note: requestToolbar.destructiveNote,
        busy: batchBusy,
        onToggle: onToggleRequest,
        onSelectAll: onSelectAllRequests,
        onClear: onClearRequests,
        onBatchAction: onRequestBatchAction,
      }
    : undefined;

  const step = flowState.step;
  const omittedSuppressions = data.overview.omitted?.suppressions ?? 0;
  const body = model.body;

  return (
    <>
      <SharedContextViewTabs
        tabs={model.tabs}
        activeView={activeView}
        onSelectView={(nextView) => {
          setChoosing(false);
          setSelectedRecords(EMPTY_RECORD_SELECTION);
          setSelectedRequests(EMPTY_REQUEST_SELECTION);
          onSelectView(nextView);
        }}
      />
      <div className="contents" {...focusFallback}>
        {body.view === "overview" ? (
          <>
            <SummarySection
              summary={body.summary}
              checked={checked}
              refreshing={view.refreshing}
              failure={failure}
              onRefresh={refresh}
              busy={shared.busy}
              onIntent={onIntent}
            />
            <AttentionSection
              attention={body.attention}
              onReview={showRecords}
              batch={requestsBatch}
              busy={shared.busy}
              onIntent={onIntent}
            />
            <RecordsSection
              records={body.records}
              selected={selected}
              failure={failure}
              onRetry={onRetryRecords}
              onFilter={showRecords}
              onPage={onRecordsPage}
              batch={recordsBatch}
              pendingBatches={pendingBatches.length > 0 ? pendingBatches : undefined}
              onRetryPendingBatch={pendingBatches.length > 0 ? onRetryPendingBatch : undefined}
              busy={shared.busy}
              onIntent={onIntent}
            />
          </>
        ) : body.view === "sources" ? (
          <>
            <ProjectsSection projects={body.projects} busy={shared.busy} onIntent={onIntent} />
            <ImportsSection
              imports={body.imports}
              onPage={onImportsPage}
              onRetry={onRetryImports}
              busy={shared.busy}
              onIntent={onIntent}
            />
            <DayDreamSection
              dayDream={body.dayDream}
              checking={shared.checkingModels}
              onCheckModels={onCheckModels}
              busy={shared.busy}
              onIntent={onIntent}
            />
          </>
        ) : (
          <>
            <EnvironmentsSection
              environments={body.environments}
              checking={shared.checking}
              onCheck={onCheckEnvironment}
              onClearHeld={onClearHeld}
              busy={shared.busy}
              onIntent={onIntent}
            />
            <DestinationsSection
              destinations={body.destinations}
              onAdd={onAddDestination}
              busy={shared.busy}
              onIntent={onIntent}
            />
            <HistorySection
              history={body.history}
              openRequest={historyOpenRequest}
              suppressionPagesSupported={view.suppressionPagesSupported}
              suppressionsOpen={suppressionsOpen}
              omittedSuppressions={omittedSuppressions}
              pagedSuppressions={suppressionsUi.rows}
              suppressionsList={suppressionsUi.list}
              suppressionsPaging={suppressionsUi.paging}
              onShowOlderSuppressions={onShowOlderSuppressions}
              onSuppressionsPage={onSuppressionsPage}
              onRetrySuppressions={onRetrySuppressions}
              busy={shared.busy}
              onIntent={onIntent}
            />
          </>
        )}
      </div>
      {choosing && body.view === "devices" ? (
        <SharedContextDestinationChooser
          title={body.destinations.add}
          description={body.destinations.meaning}
          environments={environments}
          connected={connected.map((environment) => environment.environmentId)}
          accountEnvironments={data.overview.environments}
          exposures={exposures}
          links={data.overview.links}
          origin={shared.origin}
          onChoose={(intent) => {
            setChoosing(false);
            void shared.run(intent, data);
          }}
          onClose={() => setChoosing(false)}
        />
      ) : null}
      {step === null ? null : (
        <SharedContextFlowDialog
          step={step}
          notice={flowState.notice}
          pending={flowState.pending}
          origin={shared.origin}
          session={view.session}
          importContext={{ projects }}
          links={data.overview.links}
          environments={environments}
          onRun={(intent) => void shared.run(intent, data)}
          onSubmit={(values) => void shared.submit(values)}
          onClose={shared.flow.close}
        />
      )}
    </>
  );
}
