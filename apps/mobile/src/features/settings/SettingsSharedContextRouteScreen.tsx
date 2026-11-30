import { useAtomValue } from "@effect/atom-react";
import {
  SharedContextFlow,
  SharedContextPage,
  managedRelaySessionAtom,
  type SharedContextAccount,
} from "@cocode/client-runtime/relay";
import type { EnvironmentId } from "@cocode/contracts";
import * as DateTime from "effect/DateTime";
import { useFocusEffect, useNavigation } from "@react-navigation/native";
import {
  useCallback,
  useState,
  type ComponentProps,
  type ReactElement,
  type ReactNode,
} from "react";
import { Platform, SectionList, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { RefreshControl } from "../../components/ui/RefreshControl";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { appAtomRegistry } from "../../state/atom-registry";
import { useQuietThreadShells } from "../../state/entities";
import { hasCloudPublicConfig } from "../cloud/publicConfig";
import { readManagedRelayLinkedAtByEnvironment } from "../cloud/managedRelayState";
import { sharedContextAccount } from "../cloud/sharedContextState";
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
import { DetailRow, StatusFootnote } from "./sharedContext/SharedContextRows";
import {
  createSharedContextPageBuilder,
  createSharedContextSectionCache,
  pageControls,
  projectCachedChecks,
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
    isFirstSection={section.key === SharedContextPage.SECTION_ORDER[0]}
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
  return <SharedContextSessionScreen key={session?.accountId ?? "signed-out"} />;
}

function SharedContextSessionScreen() {
  const [importsOpen, setImportsOpen] = useState(false);
  const [suppressionsOpen, setSuppressionsOpen] = useState(false);
  const view = useAtomValue(
    sharedContextAccount.pageAtom({
      records: true,
      imports: importsOpen,
      suppressions: suppressionsOpen,
    }),
  );
  useFocusEffect(
    useCallback(() => {
      sharedContextAccount.revalidate(appAtomRegistry);
    }, []),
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
        importsOpen={importsOpen}
        onToggleImports={() => setImportsOpen((open) => !open)}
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
  importsOpen,
  onToggleImports,
  suppressionsOpen,
  onShowOlderSuppressions,
}: {
  readonly view: PageView;
  readonly refresh: UserRefresh;
  readonly importsOpen: boolean;
  readonly onToggleImports: () => void;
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
          importsOpen={importsOpen}
          onToggleImports={onToggleImports}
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
  return (
    <EmptyState
      title={state.title}
      detail={state.detail}
      action={
        <Button
          label={SharedContextPage.LABELS.signIn}
          tone="primary"
          disabled={state.signInBlocked !== null}
          onPress={() => navigation.navigate("SettingsAuth")}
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

function ReadyPage({
  view,
  userRefresh,
  importsOpen,
  onToggleImports,
  suppressionsOpen,
  onShowOlderSuppressions,
}: {
  readonly view: ReadyView;
  readonly userRefresh: UserRefresh;
  readonly importsOpen: boolean;
  readonly onToggleImports: () => void;
  readonly suppressionsOpen: boolean;
  readonly onShowOlderSuppressions: () => void;
}) {
  const insets = useSafeAreaInsets();
  const { runner, state, checking, busy } = useSharedContextFlow(view.session);
  const cachedChecks = useAtomValue(sharedContextAccount.checksAtom);
  const environments = useSharedContextEnvironments();
  const threads = useQuietThreadShells();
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
  const [historyOpen, setHistoryOpen] = useState(false);

  const projectedChecks = projectCachedChecks({
    partition: view.partition,
    checks: cachedChecks,
    overview: view.data.overview,
    linkedAtByEnvironment: environments.linkedAtByEnvironment,
  });

  const loaded = SharedContextPage.loadedFilter(view.recordKinds);
  const page = pageBuilder.build({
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
    page.dayDream.checkModels.targets.length > 0 &&
    page.dayDream.checkModels.targets.every((target) => checking.models.has(target.environmentId));

  const sections = sectionCache.build({
    page,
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
  });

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
    onRecordsPage: (after) =>
      sharedContextAccount.recordsPage(appAtomRegistry, view.session, after),
    onImportsPage: (after) =>
      sharedContextAccount.importsPage(appAtomRegistry, view.session, after),
    onSuppressionsPage: (after) =>
      sharedContextAccount.suppressionsPage(appAtomRegistry, view.session, after),
    onToggleDestinations: () => setChoosingDestinations((open) => !open),
    onToggleImports,
    onToggleHistory: () => setHistoryOpen((open) => !open),
    onShowOlderSuppressions,
    onCheckModels: () => {
      void runner.checkEnvironments("models", page.dayDream.checkModels.targets, {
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
        callbacks={callbacks}
      />
    );
  };

  const listHeader = (
    <View className="gap-4">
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
      <SectionList<SharedContextListItem, SharedContextListSection>
        sections={sections}
        keyExtractor={extractItemKey}
        renderItem={renderItem}
        renderSectionHeader={renderSectionHeader}
        renderSectionFooter={renderSectionFooter}
        renderScrollComponent={renderSectionScrollComponent}
        ListHeaderComponent={listHeader}
        extraData={{ busy, activeSheetRow: controls.activeSheetRow, checking }}
        stickySectionHeadersEnabled={false}
        removeClippedSubviews={Platform.OS === "android"}
        initialNumToRender={12}
        maxToRenderPerBatch={10}
        windowSize={7}
        className="flex-1"
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl refreshing={userRefresh.showing} onRefresh={userRefresh.start} />
        }
        contentContainerStyle={{
          paddingHorizontal: 20,
          paddingTop: 16,
          paddingBottom: Math.max(insets.bottom, 18) + 18,
        }}
      />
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
