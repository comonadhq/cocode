import { useAtomValue } from "@effect/atom-react";
import {
  SharedContextBatch,
  SharedContextFlow,
  SharedContextPage,
  SharedContextPanel,
  managedRelaySessionAtom,
  type SharedContextAccount,
} from "@cocode/client-runtime/relay";
import type { EnvironmentId } from "@cocode/contracts/baseSchemas";
import type { ControlRequestId, RecordId } from "@cocode/contracts/sharedContext";
import * as DateTime from "effect/DateTime";
import { useFocusEffect, useNavigation } from "@react-navigation/native";
import { part, plural, useGT, useMessages } from "gt-react-native";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type ComponentProps,
  type ReactElement,
  type ReactNode,
} from "react";
import { Platform, SectionList, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { RefreshControl } from "../../components/ui/RefreshControl";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { appAtomRegistry } from "../../state/atom-registry";
import { useDestinationThreadShells } from "../../state/entities";
import { hasCloudPublicConfig } from "../cloud/publicConfig";
import { readManagedRelayLinkedAtByEnvironment } from "../cloud/managedRelayState";
import { sharedContextAccount } from "../cloud/sharedContextState";
import { SwipeableScrollGateProvider, useSwipeableScrollGate } from "../home/thread-swipe-actions";
import { openSignIn } from "../layout/account-presentation";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";
import {
  SharedContextDestinationChooser,
  scheduledTaskCandidates,
} from "./sharedContext/SharedContextDestinationChooser";
import {
  SharedContextFlowSheet,
  SharedContextFlowToast,
} from "./sharedContext/SharedContextFlowSheet";
import { useProfileEntry } from "./profile/useProfileEntry";
import { pushSettingsPage } from "./settings-navigation";
import { DetailRow, StatusFootnote } from "./sharedContext/SharedContextRows";
import {
  INITIAL_FOCUS_HANDOFF_STATE,
  createSharedContextPageBuilder,
  createSharedContextSectionCache,
  pageControls,
  projectCachedChecks,
  sharedContextSessionKey,
  subscribeSharedContextFocus,
  type FocusHandoffState,
  type MobileSectionBatchBar,
  type RetryListTarget,
  type SharedContextListItem,
  type SharedContextListSection,
} from "./sharedContext/screenState";
import {
  SharedContextListRow,
  SharedContextSectionFooter,
  SharedContextSectionHeader,
  itemRowKey,
  rowLockFlags,
  type SharedContextRowCallbacks,
} from "./sharedContext/SharedContextSections";
import { useSharedContextEnvironments } from "./sharedContext/useSharedContextEnvironments";
import { useSharedContextFlow } from "./sharedContext/useSharedContextFlow";

type PageView = SharedContextAccount.SharedContextPageView;
type ReadyView = Extract<PageView, { readonly kind: "ready" }>;
type DisabledView = Extract<PageView, { readonly kind: "disabled" }>;
type ViewState<Kind extends SharedContextPage.ViewState["kind"]> = Extract<
  SharedContextPage.ViewState,
  { readonly kind: Kind }
>;

const shortDateTime = (at: DateTime.Utc) =>
  DateTime.toDate(at).toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });

const checkedTime = (at: DateTime.Utc) => {
  const date = DateTime.toDate(at);
  return date.toDateString() === new Date().toDateString()
    ? date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
    : shortDateTime(at);
};

const renderSectionScrollComponent = (props: ComponentProps<typeof ScreenScrollView>) => (
  <ScreenScrollView {...props} />
);

const extractItemKey = (item: SharedContextListItem) => item.key;

const renderSectionHeader = ({ section }: { readonly section: SharedContextListSection }) => (
  <SharedContextSectionHeader
    title={section.title}
    isFirstSection={section.isFirst ?? section.key === SharedContextPage.SECTION_ORDER[0]}
  />
);

const renderSectionFooter = ({ section }: { readonly section: SharedContextListSection }) => (
  <SharedContextSectionFooter footer={section.footer} />
);

interface UserRefresh {
  readonly showing: boolean;
  readonly start: () => void;
}

export function SettingsSharedContextRouteScreen() {
  const session = useAtomValue(managedRelaySessionAtom);
  const sessionKey = sharedContextSessionKey(session);
  return <SharedContextSessionScreen key={sessionKey ?? "signed-out"} sessionKey={sessionKey} />;
}

function SharedContextSessionScreen({ sessionKey }: { readonly sessionKey: string | null }) {
  const [initialFocus] = useState(() => SharedContextPage.peekFocus(sessionKey));
  const [focusState, setFocusState] = useState<FocusHandoffState>(() =>
    initialFocus === null
      ? INITIAL_FOCUS_HANDOFF_STATE
      : {
          activeView: initialFocus.view,
          pendingSection: null,
          focusSequence: 0,
        },
  );
  const [importsOpen, setImportsOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(() => initialFocus?.section === "history");
  const [suppressionsOpen, setSuppressionsOpen] = useState(false);
  const activeView = focusState.activeView;
  const view = useAtomValue(
    sharedContextAccount.pageAtom({
      records: activeView === "overview",
      imports: activeView === "sources",
      suppressions: activeView === "devices" && suppressionsOpen,
    }),
  );
  useFocusEffect(
    useCallback(() => {
      sharedContextAccount.revalidate(appAtomRegistry);
      const consume = () => {
        const focus = SharedContextPage.consumeFocus(sessionKey);
        if (focus === null) return;
        setFocusState((current) => ({
          activeView: focus.view,
          pendingSection: focus.section,
          focusSequence: current.focusSequence + 1,
        }));
        if (focus.section === "history") setHistoryOpen(true);
      };
      consume();
      const unsubscribe = subscribeSharedContextFocus(consume);
      return () => {
        unsubscribe();
        SharedContextPage.clearFocus();
        setFocusState((current) =>
          current.pendingSection === null ? current : { ...current, pendingSection: null },
        );
      };
    }, [sessionKey]),
  );
  const [requested, setRequested] = useState(false);
  const refreshing = view.kind === "ready" && view.refreshing;
  if (requested && !refreshing) setRequested(false);
  const refresh: UserRefresh = {
    showing: requested && refreshing,
    start: () => {
      setRequested(true);
      sharedContextAccount.refresh(appAtomRegistry);
    },
  };
  return (
    <SettingsScreen
      title={SharedContextPage.LABELS.page}
      refresh={
        view.kind === "ready"
          ? {
              accessibilityLabel: SharedContextPage.LABELS.refresh,
              disabled: view.refreshing,
              onPress: refresh.start,
            }
          : undefined
      }
    >
      <AccountState
        view={view}
        refresh={refresh}
        activeView={activeView}
        pendingSection={focusState.pendingSection}
        focusSequence={focusState.focusSequence}
        onSelectView={(nextView) =>
          setFocusState((current) => ({
            activeView: nextView,
            pendingSection: null,
            focusSequence: current.focusSequence,
          }))
        }
        onConsumePendingSection={(sequence) =>
          setFocusState((current) =>
            current.focusSequence === sequence && current.pendingSection !== null
              ? { ...current, pendingSection: null }
              : current,
          )
        }
        importsOpen={importsOpen}
        onToggleImports={() => setImportsOpen((open) => !open)}
        historyOpen={historyOpen}
        onToggleHistory={() => setHistoryOpen((open) => !open)}
        suppressionsOpen={suppressionsOpen}
        onShowOlderSuppressions={() => setSuppressionsOpen(true)}
      />
    </SettingsScreen>
  );
}

function PageScroll(props: {
  readonly children: ReactNode;
  readonly refreshControl?: ReactElement;
}) {
  const insets = useSafeAreaInsets();
  return (
    <ScreenScrollView
      refreshControl={props.refreshControl}
      className="flex-1"
      contentInsetAdjustmentBehavior="automatic"
      keyboardShouldPersistTaps="handled"
      automaticallyAdjustKeyboardInsets
      showsVerticalScrollIndicator={false}
      contentContainerClassName="gap-6 px-5 pt-4"
      contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
    >
      {props.children}
    </ScreenScrollView>
  );
}

function AccountState({
  view,
  refresh,
  activeView,
  pendingSection,
  focusSequence,
  onSelectView,
  onConsumePendingSection,
  importsOpen,
  onToggleImports,
  historyOpen,
  onToggleHistory,
  suppressionsOpen,
  onShowOlderSuppressions,
}: {
  readonly view: PageView;
  readonly refresh: UserRefresh;
  readonly activeView: SharedContextPage.PageView;
  readonly pendingSection: SharedContextPage.SectionKey | null;
  readonly focusSequence: number;
  readonly onSelectView: (view: SharedContextPage.PageView) => void;
  readonly onConsumePendingSection: (sequence: number) => void;
  readonly importsOpen: boolean;
  readonly onToggleImports: () => void;
  readonly historyOpen: boolean;
  readonly onToggleHistory: () => void;
  readonly suppressionsOpen: boolean;
  readonly onShowOlderSuppressions: () => void;
}) {
  const state = SharedContextPage.describeView(view, hasCloudPublicConfig());
  switch (state.kind) {
    case "signed-out":
      return (
        <PageScroll>
          <SignedOutState state={state} />
        </PageScroll>
      );
    case "loading":
      return (
        <PageScroll>
          <View accessibilityState={{ busy: true }}>
            <SettingsSection title={SharedContextPage.LABELS.page}>{null}</SettingsSection>
          </View>
        </PageScroll>
      );
    case "failed":
      return (
        <PageScroll>
          <SettingsSection>
            <DetailRow live title={state.title} description={state.detail}>
              <Button
                label={state.retry}
                loading={state.retrying}
                onPress={() => sharedContextAccount.refresh(appAtomRegistry)}
              />
            </DetailRow>
          </SettingsSection>
        </PageScroll>
      );
    case "disabled":
      return view.kind === "disabled" ? (
        <EnableState key={view.sessionKey} view={view} state={state} />
      ) : null;
    case "ready":
    case "refreshing":
      return view.kind === "ready" ? (
        <ReadyPage
          key={view.sessionKey}
          view={view}
          userRefresh={refresh}
          activeView={activeView}
          pendingSection={pendingSection}
          focusSequence={focusSequence}
          onSelectView={onSelectView}
          onConsumePendingSection={onConsumePendingSection}
          importsOpen={importsOpen}
          onToggleImports={onToggleImports}
          historyOpen={historyOpen}
          onToggleHistory={onToggleHistory}
          suppressionsOpen={suppressionsOpen}
          onShowOlderSuppressions={onShowOlderSuppressions}
        />
      ) : null;
    default: {
      const unhandled: never = state;
      return unhandled;
    }
  }
}

function SignedOutState({ state }: { readonly state: ViewState<"signed-out"> }) {
  const navigation = useNavigation();
  const { opensSignIn } = useProfileEntry();
  return (
    <EmptyState
      title={state.title}
      detail={state.detail}
      action={
        <Button
          label={SharedContextPage.LABELS.signIn}
          tone="primary"
          disabled={state.signInBlocked !== null}
          onPress={() =>
            opensSignIn ? openSignIn() : pushSettingsPage(navigation, "SettingsProfile")
          }
        />
      }
    />
  );
}

function EnableState({
  view,
  state,
}: {
  readonly view: DisabledView;
  readonly state: ViewState<"disabled">;
}) {
  const { runner, state: flowState, busy } = useSharedContextFlow(view.session);
  const environments = useSharedContextEnvironments();
  return (
    <>
      <PageScroll>
        <EmptyState
          title={state.title}
          detail={state.detail}
          action={
            <Button
              label={state.enable.label}
              tone="primary"
              disabled={view.pending || flowState.pending || busy.inFlight !== null}
              onPress={() => void runner.runRow("summary:enable", state.enable, null)}
            />
          }
        />
      </PageScroll>
      <SharedContextFlowToast state={flowState} runner={runner} busy={null} />
      <SharedContextFlowSheet
        state={flowState}
        runner={runner}
        data={null}
        session={view.session}
        context={{ projects: environments.projects }}
        environments={environments.access}
      />
    </>
  );
}

const EMPTY_RECORD_SELECTION: ReadonlySet<RecordId> = new Set();
const EMPTY_REQUEST_SELECTION: ReadonlySet<ControlRequestId> = new Set();

function ReadyPage({
  view,
  userRefresh,
  activeView,
  pendingSection,
  focusSequence,
  onSelectView,
  onConsumePendingSection,
  importsOpen,
  onToggleImports,
  historyOpen,
  onToggleHistory,
  suppressionsOpen,
  onShowOlderSuppressions,
}: {
  readonly view: ReadyView;
  readonly userRefresh: UserRefresh;
  readonly activeView: SharedContextPage.PageView;
  readonly pendingSection: SharedContextPage.SectionKey | null;
  readonly focusSequence: number;
  readonly onSelectView: (view: SharedContextPage.PageView) => void;
  readonly onConsumePendingSection: (sequence: number) => void;
  readonly importsOpen: boolean;
  readonly onToggleImports: () => void;
  readonly historyOpen: boolean;
  readonly onToggleHistory: () => void;
  readonly suppressionsOpen: boolean;
  readonly onShowOlderSuppressions: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const insets = useSafeAreaInsets();
  const sectionListRef = useRef<SectionList<SharedContextListItem, SharedContextListSection>>(null);
  const { swipeEnabled, scrollGateHandlers } = useSwipeableScrollGate();
  const pendingBatches = useAtomValue(sharedContextAccount.pendingBatchesAtom);
  const [selectingRecords, setSelectingRecords] = useState(false);
  const [selectedRecords, setSelectedRecords] =
    useState<ReadonlySet<RecordId>>(EMPTY_RECORD_SELECTION);
  const [selectingRequests, setSelectingRequests] = useState(false);
  const [selectedRequests, setSelectedRequests] =
    useState<ReadonlySet<ControlRequestId>>(EMPTY_REQUEST_SELECTION);
  const lastBatchRef = useRef<
    | { readonly kind: "records"; readonly keys: ReadonlyArray<RecordId> }
    | { readonly kind: "requests"; readonly keys: ReadonlyArray<ControlRequestId> }
    | null
  >(null);
  const { runner, state, checking, busy } = useSharedContextFlow(view.session, {
    onReceipt: (command, receipt) => {
      if (command._tag !== "batch-control") return;
      if (command.items.length === 1 && command.items[0]?._tag === "forget-memories") {
        const forgetKeys = command.items[0].records.map((ref) => ref.recordId);
        const next = SharedContextBatch.reconcileSelectionAfterReceipt(
          selectedRecords,
          forgetKeys,
          command,
          receipt,
        );
        setSelectedRecords(next);
        if (next.size === 0) setSelectingRecords(false);
        return;
      }
      const last = lastBatchRef.current;
      if (last?.kind === "records") {
        const next = SharedContextBatch.reconcileSelectionAfterReceipt(
          selectedRecords,
          last.keys,
          command,
          receipt,
        );
        setSelectedRecords(next);
        if (next.size === 0) setSelectingRecords(false);
      } else if (last?.kind === "requests") {
        const next = SharedContextBatch.reconcileSelectionAfterReceipt(
          selectedRequests,
          last.keys,
          command,
          receipt,
        );
        setSelectedRequests(next);
        if (next.size === 0) setSelectingRequests(false);
      }
    },
  });
  const cachedChecks = useAtomValue(sharedContextAccount.checksAtom);
  const environments = useSharedContextEnvironments();
  const threads = useDestinationThreadShells();
  const exposures = view.data.overview.controls.exposures;
  const exposedTaskEnvironmentIds = environments.access
    .filter((environment) => environment.connected)
    .map((environment) => environment.environmentId)
    .filter((id) =>
      exposures.some(
        (exposure) =>
          exposure.target._tag === "scheduled-task" && exposure.target.environmentId === id,
      ),
    );
  const tasks = useAtomValue(scheduledTaskCandidates(exposedTaskEnvironmentIds));
  const [pageBuilder] = useState(() => createSharedContextPageBuilder());
  const [sectionCache] = useState(() => createSharedContextSectionCache());
  const [requestedFilter, setRequestedFilter] = useState<SharedContextPage.RecordFilter | null>(
    null,
  );
  const [choosingDestinations, setChoosingDestinations] = useState(false);

  const projectedChecks = projectCachedChecks({
    partition: view.partition,
    checks: cachedChecks,
    overview: view.data.overview,
    linkedAtByEnvironment: environments.linkedAtByEnvironment,
  });

  const loaded = SharedContextPage.loadedFilter(view.recordKinds);
  const model = pageBuilder.buildView({
    view: activeView,
    data: view.data,
    environments: environments.access,
    projects: environments.projects,
    threads,
    scheduledTasks: tasks,
    checks: projectedChecks.statuses,
    checkTimes: { overviewLoadedAt: view.checkedAt, checkedAt: projectedChecks.checkedAt },
    failed: projectedChecks.failed,
    formatTime: shortDateTime,
    filter: loaded,
    lists: view,
  });

  const refreshingView = SharedContextPage.describeView(
    { ...view, refreshing: true },
    hasCloudPublicConfig(),
  );
  const { active, controls } = pageControls({
    active: runner.getActiveRow(),
    busy,
    flow: state,
    run: (next) => {
      void runner.runRow(next.row, next.intent, view.data);
    },
  });

  const refresh = () => sharedContextAccount.refresh(appAtomRegistry);
  const failure = SharedContextPage.refreshFailure(view, checkedTime);
  const activeFilter = requestedFilter ?? loaded;

  const changeFilter = (next: SharedContextPage.RecordFilter) => {
    setRequestedFilter(next);
    setSelectingRecords(false);
    setSelectedRecords(EMPTY_RECORD_SELECTION);
    sharedContextAccount.recordsPage(
      appAtomRegistry,
      view.session,
      null,
      SharedContextPage.RECORD_FILTERS[next].kinds,
    );
  };

  const retryFilter = () => {
    sharedContextAccount.recordsPage(
      appAtomRegistry,
      view.session,
      null,
      SharedContextPage.RECORD_FILTERS[activeFilter].kinds,
    );
  };

  const retryList = (target: RetryListTarget) => {
    switch (target) {
      case "records":
        sharedContextAccount.recordsPage(
          appAtomRegistry,
          view.session,
          view.recordsAfter,
          view.recordKinds,
        );
        break;
      case "imports":
        sharedContextAccount.importsPage(appAtomRegistry, view.session, view.importsAfter);
        break;
      case "suppressions":
        sharedContextAccount.suppressionsPage(
          appAtomRegistry,
          view.session,
          view.suppressionsAfter,
        );
        break;
      default: {
        const unhandled: never = target;
        return unhandled;
      }
    }
  };

  const checkingModels =
    model.body.view === "sources" &&
    model.body.dayDream.checkModels.targets.length > 0 &&
    model.body.dayDream.checkModels.targets.every((target) =>
      checking.models.has(target.environmentId),
    );

  const batchEnabled = SharedContextBatch.isBatchControlSupported(view.data.overview);
  const selectableRecordList = batchEnabled
    ? SharedContextBatch.selectableRecordIds(view.data, loaded)
    : [];
  const selectableRecordSet = new Set<RecordId>(selectableRecordList);
  const activeSelectingRecords =
    batchEnabled &&
    activeView === "overview" &&
    selectingRecords &&
    selectableRecordList.length > 0;
  const prunedRecordSelection = activeSelectingRecords
    ? SharedContextBatch.pruneSelection(selectedRecords, selectableRecordList)
    : EMPTY_RECORD_SELECTION;
  const recordActions = activeSelectingRecords
    ? SharedContextBatch.recordBatchActions(view.data, prunedRecordSelection)
    : [];
  const recordsBatchBar: MobileSectionBatchBar<RecordId> | null =
    batchEnabled && selectableRecordList.length > 0
      ? {
          selecting: activeSelectingRecords,
          selectableCount: selectableRecordList.length,
          selectedCount: prunedRecordSelection.size,
          actions: recordActions,
        }
      : null;

  const selectableRequestList = batchEnabled
    ? SharedContextBatch.selectableRequestIds(view.data)
    : [];
  const selectableRequestSet = new Set<ControlRequestId>(selectableRequestList);
  const activeSelectingRequests =
    batchEnabled &&
    activeView === "overview" &&
    selectingRequests &&
    selectableRequestList.length > 0;
  const prunedRequestSelection = activeSelectingRequests
    ? SharedContextBatch.pruneSelection(selectedRequests, selectableRequestList)
    : EMPTY_REQUEST_SELECTION;
  const requestToolbar = activeSelectingRequests
    ? SharedContextBatch.requestBatchActions(view.data, prunedRequestSelection)
    : { actions: [], destructiveNote: null };
  const attentionBatchBar: MobileSectionBatchBar<ControlRequestId> | null =
    batchEnabled && selectableRequestList.length > 0
      ? {
          selecting: activeSelectingRequests,
          selectableCount: selectableRequestList.length,
          selectedCount: prunedRequestSelection.size,
          actions: requestToolbar.actions,
          note: requestToolbar.destructiveNote,
        }
      : null;

  const sections = sectionCache.build({
    body: model.body,
    requestedFilter: activeFilter,
    filterFailure: failure,
    loadingText: refreshingView.title,
    pageLoading: view.refreshing,
    choosingDestinations,
    importsOpen,
    historyOpen,
    suppressionsOpen,
    suppressionPagesSupported: view.suppressionPagesSupported,
    suppressions: view.suppressions,
    suppressionsAfter: view.suppressionsAfter,
    nextSuppressions: view.nextSuppressions,
    suppressionsListState: view.lists.suppressions,
    omittedSuppressions: view.data.overview.omitted?.suppressions ?? 0,
    records: view.data.records,
    checkingModels,
    attentionBatch: attentionBatchBar,
    recordsBatch: recordsBatchBar,
    pendingBatches,
    batchEnabled,
    resolve: m,
  });

  const pendingSectionIndex =
    pendingSection === null ? -1 : sections.findIndex((section) => section.key === pendingSection);
  const markPendingSectionConsumed = useEffectEvent((sequence: number) => {
    onConsumePendingSection(sequence);
  });
  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- scrolls SectionList once to a consumed focus handoff target
  useEffect(() => {
    if (pendingSectionIndex < 0) return;
    sectionListRef.current?.scrollToLocation({
      sectionIndex: pendingSectionIndex,
      itemIndex: 0,
      animated: true,
      viewPosition: 0,
    });
    markPendingSectionConsumed(focusSequence);
  }, [focusSequence, pendingSectionIndex, sectionListRef]);

  const clearHeld = (environmentId: EnvironmentId) => {
    const access = environments.access.find((item) => item.environmentId === environmentId);
    const status = projectedChecks.statuses.get(environmentId);
    return access === undefined || status === undefined
      ? null
      : SharedContextFlow.clearHeldData(access, status);
  };

  const callbacks: SharedContextRowCallbacks = {
    onIntent: controls.onIntent,
    onFilter: changeFilter,
    onRetryFilter: retryFilter,
    onRetryList: retryList,
    onRecordsPage: (after) => {
      setSelectingRecords(false);
      setSelectedRecords(EMPTY_RECORD_SELECTION);
      sharedContextAccount.recordsPage(appAtomRegistry, view.session, after);
    },
    onImportsPage: (after) =>
      sharedContextAccount.importsPage(appAtomRegistry, view.session, after),
    onSuppressionsPage: (after) =>
      sharedContextAccount.suppressionsPage(appAtomRegistry, view.session, after),
    onToggleDestinations: () => setChoosingDestinations((open) => !open),
    onToggleImports,
    onToggleHistory,
    onShowOlderSuppressions,
    onCheckModels: () => {
      if (model.body.view !== "sources") return;
      void runner.checkEnvironments("models", model.body.dayDream.checkModels.targets, {
        partition: view.partition,
        overview: view.data.overview,
        overviewLoadedAt: view.checkedAt,
        linkedAtByEnvironment: environments.linkedAtByEnvironment,
        getLinkedAtByEnvironment: readManagedRelayLinkedAtByEnvironment,
      });
    },
    onCheckEnvironment: (target) => {
      void runner.checkEnvironments("environment", [target], {
        partition: view.partition,
        overview: view.data.overview,
        overviewLoadedAt: view.checkedAt,
        linkedAtByEnvironment: environments.linkedAtByEnvironment,
        getLinkedAtByEnvironment: readManagedRelayLinkedAtByEnvironment,
      });
    },
    clearHeld,
    renderDestinationChooser: () => (
      <SharedContextDestinationChooser
        environments={environments.access}
        accountEnvironments={view.data.overview.environments}
        exposures={exposures}
        links={view.data.overview.links}
        {...controls}
      />
    ),
    onToggleSelectRecordsMode: () => {
      if (selectingRecords) {
        setSelectingRecords(false);
        setSelectedRecords(EMPTY_RECORD_SELECTION);
      } else {
        setSelectingRecords(true);
      }
    },
    onSelectAllRecords: () => {
      setSelectingRecords(true);
      setSelectedRecords(SharedContextBatch.selectAllLoaded(selectableRecordList));
    },
    onClearRecords: () => {
      setSelectedRecords(EMPTY_RECORD_SELECTION);
    },
    onToggleRecord: (id) => {
      setSelectedRecords((current) => SharedContextBatch.toggleSelection(current, id));
    },
    onRecordBatchAction: (action) => {
      lastBatchRef.current = { kind: "records", keys: action.itemKeys };
      controls.onIntent(action.intent, "records:batch");
    },
    onToggleSelectRequestsMode: () => {
      if (selectingRequests) {
        setSelectingRequests(false);
        setSelectedRequests(EMPTY_REQUEST_SELECTION);
      } else {
        setSelectingRequests(true);
      }
    },
    onSelectAllRequests: () => {
      setSelectingRequests(true);
      setSelectedRequests(SharedContextBatch.selectAllLoaded(selectableRequestList));
    },
    onClearRequests: () => {
      setSelectedRequests(EMPTY_REQUEST_SELECTION);
    },
    onToggleRequest: (id) => {
      setSelectedRequests((current) => SharedContextBatch.toggleSelection(current, id));
    },
    onRequestBatchAction: (action) => {
      lastBatchRef.current = { kind: "requests", keys: action.itemKeys };
      controls.onIntent(action.intent, "attention:batch");
    },
    onRetryPendingBatch: (entry) => {
      lastBatchRef.current = null;
      controls.onIntent(
        SharedContextPanel.control(gt`Retry batch`, entry.command),
        `batch:${entry.idempotencyKey}`,
      );
    },
  };

  const renderItem = ({
    item,
    index,
    section,
  }: {
    readonly item: SharedContextListItem;
    readonly index: number;
    readonly section: SharedContextListSection;
  }) => {
    const flags = rowLockFlags(controls, itemRowKey(item));
    const itemSelecting =
      item.kind === "record-row"
        ? activeSelectingRecords
        : item.kind === "attention-request"
          ? activeSelectingRequests
          : false;
    const itemSelectable =
      item.kind === "record-row"
        ? selectableRecordSet.has(item.row.key)
        : item.kind === "attention-request"
          ? selectableRequestSet.has(item.request.key)
          : false;
    const itemSelected =
      item.kind === "record-row"
        ? prunedRecordSelection.has(item.row.key)
        : item.kind === "attention-request"
          ? prunedRequestSelection.has(item.request.key)
          : false;
    return (
      <SharedContextListRow
        item={item}
        isFirst={index === 0}
        isLast={index === section.data.length - 1}
        busy={flags.busy}
        disabled={flags.disabled}
        checkingEnvironment={
          item.kind === "environment-row" && checking.environments.has(item.row.key)
        }
        selecting={itemSelecting}
        selectable={itemSelectable}
        selected={itemSelected}
        callbacks={callbacks}
      />
    );
  };

  const activeTab = model.tabs.find((tab) => tab.view === activeView) ?? model.tabs[0];
  const handleSelectView = (nextView: SharedContextPage.PageView) => {
    setSelectingRecords(false);
    setSelectedRecords(EMPTY_RECORD_SELECTION);
    setSelectingRequests(false);
    setSelectedRequests(EMPTY_REQUEST_SELECTION);
    onSelectView(nextView);
  };
  const listHeader = (
    <View className="gap-3">
      <SegmentedControl
        role="tab"
        options={model.tabs.map((tab) => ({
          value: tab.view,
          label: tab.badge === null ? tab.title : `${tab.title} (${tab.badge.count})`,
          accessibilityLabel:
            tab.badge === null
              ? tab.title
              : gt`${{ title: tab.title }}, ${plural(
                  { count: tab.badge.count },
                  {
                    one: part`${{ count: tab.badge.count }} item needing attention`,
                    other: part`${{ count: tab.badge.count }} items needing attention`,
                  },
                )}`,
        }))}
        selected={activeView}
        onSelect={handleSelectView}
      />
      {activeTab === undefined ? null : (
        <AppText textRole="footnote" className="px-2 text-foreground-muted">
          {activeTab.explainer}
        </AppText>
      )}
      <StatusFootnote text={SharedContextPage.checkedStatus(view, checkedTime)} />
      {failure === null ? null : (
        <SettingsSection>
          <DetailRow live title={failure.title} description={failure.detail}>
            <Button label={failure.retry} loading={failure.retrying} onPress={refresh} />
          </DetailRow>
        </SettingsSection>
      )}
    </View>
  );

  return (
    <>
      <SwipeableScrollGateProvider enabled={swipeEnabled}>
        <SectionList<SharedContextListItem, SharedContextListSection>
          ref={sectionListRef}
          sections={sections}
          keyExtractor={extractItemKey}
          renderItem={renderItem}
          renderSectionHeader={renderSectionHeader}
          renderSectionFooter={renderSectionFooter}
          renderScrollComponent={renderSectionScrollComponent}
          ListHeaderComponent={listHeader}
          extraData={{
            busy,
            activeSheetRow: controls.activeSheetRow,
            checking,
            activeView,
            activeSelectingRecords,
            prunedRecordSelection,
            activeSelectingRequests,
            prunedRequestSelection,
            batchEnabled,
          }}
          stickySectionHeadersEnabled={false}
          removeClippedSubviews={Platform.OS === "android"}
          initialNumToRender={12}
          maxToRenderPerBatch={10}
          windowSize={7}
          onScrollToIndexFailed={(info) => {
            sectionListRef.current?.getScrollResponder()?.scrollTo({
              y: info.averageItemLength * info.index,
              animated: false,
            });
          }}
          className="flex-1"
          contentInsetAdjustmentBehavior="automatic"
          keyboardShouldPersistTaps="handled"
          automaticallyAdjustKeyboardInsets
          showsVerticalScrollIndicator={false}
          {...scrollGateHandlers}
          refreshControl={
            <RefreshControl refreshing={userRefresh.showing} onRefresh={userRefresh.start} />
          }
          contentContainerStyle={{
            paddingHorizontal: 20,
            paddingTop: 16,
            paddingBottom: Math.max(insets.bottom, 18) + 18,
          }}
        />
      </SwipeableScrollGateProvider>
      <SharedContextFlowToast
        state={state}
        runner={runner}
        busy={active === null ? null : SharedContextPage.busyLabel(active.intent)}
      />
      <SharedContextFlowSheet
        state={state}
        runner={runner}
        data={view.data}
        session={view.session}
        context={{ projects: environments.projects }}
        environments={environments.access}
      />
    </>
  );
}
