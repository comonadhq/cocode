import { useAtomValue } from "@effect/atom-react";
import {
  SharedContextFlow,
  SharedContextPage,
  type SharedContextAccount,
} from "@cocode/client-runtime/relay";
import type { EnvironmentId } from "@cocode/contracts";
import * as DateTime from "effect/DateTime";
import { useNavigation } from "@react-navigation/native";
import { Fragment, useState, type ReactElement, type ReactNode } from "react";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { RefreshControl } from "../../components/ui/RefreshControl";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { appAtomRegistry } from "../../state/atom-registry";
import { useQuietThreadShells } from "../../state/entities";
import { useManagedRelayEnvironments } from "../cloud/managedRelayState";
import { hasCloudPublicConfig } from "../cloud/publicConfig";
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
import { pageControls, type ActiveRow } from "./sharedContext/screenState";
import {
  AttentionSection,
  DayDreamSection,
  DestinationsSection,
  EnvironmentsSection,
  HistorySection,
  ImportsSection,
  ProjectsSection,
  RecordsSection,
  SummarySection,
} from "./sharedContext/SharedContextSections";
import { useSharedContextEnvironments } from "./sharedContext/useSharedContextEnvironments";
import { useSharedContextFlow } from "./sharedContext/useSharedContextFlow";

type AccountView = SharedContextAccount.SharedContextAccountView;
type ReadyView = Extract<AccountView, { readonly kind: "ready" }>;
type DisabledView = Extract<AccountView, { readonly kind: "disabled" }>;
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

interface UserRefresh {
  readonly showing: boolean;
  readonly start: () => void;
}

export function SettingsSharedContextRouteScreen() {
  const view = useAtomValue(sharedContextAccount.viewAtom);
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
      <AccountState view={view} refresh={refresh} />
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
}: {
  readonly view: AccountView;
  readonly refresh: UserRefresh;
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
          <SettingsSection>
            <DetailRow live title={state.title} />
          </SettingsSection>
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
        <ReadyPage key={view.sessionKey} view={view} userRefresh={refresh} />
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
  const { flow, state: flowState } = useSharedContextFlow(view.session);
  const environments = useSharedContextEnvironments([]);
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
              disabled={view.pending || flowState.pending}
              onPress={() => void flow.run(state.enable, null)}
            />
          }
        />
      </PageScroll>
      <SharedContextFlowToast state={flowState} flow={flow} busy={null} />
      <SharedContextFlowSheet
        state={flowState}
        flow={flow}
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
}: {
  readonly view: ReadyView;
  readonly userRefresh: UserRefresh;
}) {
  const { flow, state } = useSharedContextFlow(view.session);
  const linked = useManagedRelayEnvironments();
  const environments = useSharedContextEnvironments(linked.data ?? []);
  const threads = useQuietThreadShells();
  const exposures = view.data.overview.controls.exposures;
  const tasks = useAtomValue(
    scheduledTaskCandidates(
      environments.access
        .filter((environment) => environment.connected)
        .map((environment) => environment.environmentId)
        .filter((id) =>
          exposures.some(
            (exposure) =>
              exposure.target._tag === "scheduled-task" && exposure.target.environmentId === id,
          ),
        ),
    ),
  );
  const [requested, setRequested] = useState<SharedContextPage.RecordFilter | null>(null);
  const [held, setHeld] = useState<ActiveRow | null>(null);
  const loaded = SharedContextPage.loadedFilter(view.recordKinds);
  const page = SharedContextPage.buildPage(
    view.data,
    {
      environments: environments.access,
      projects: environments.projects,
      destination: (target) => {
        if (target._tag === "scheduled-task")
          return (
            tasks.find(
              (task) =>
                task.target._tag === "scheduled-task" &&
                task.target.environmentId === target.environmentId &&
                task.target.scheduledTaskId === target.scheduledTaskId,
            ) ?? null
          );
        const thread = threads.find(
          (item) => item.environmentId === target.environmentId && item.id === target.threadId,
        );
        return thread === undefined
          ? null
          : { target, title: thread.title, localProjectId: thread.projectId };
      },
      checks: state.checks.statuses,
      checkTimes: { overviewLoadedAt: view.checkedAt, checkedAt: state.checks.checkedAt },
      failed: state.checks.failed,
      formatTime: shortDateTime,
    },
    loaded,
    view,
  );
  const refreshing = SharedContextPage.describeView(
    { ...view, refreshing: true },
    hasCloudPublicConfig(),
  );
  const { active, controls } = pageControls({
    active: held,
    flow: state,
    refreshing: view.refreshing,
    run: (next) => {
      setHeld(next);
      void flow.run(next.intent, view.data);
    },
  });
  if (active !== held) setHeld(active);
  const refresh = () => sharedContextAccount.refresh(appAtomRegistry);
  const failure = SharedContextPage.refreshFailure(view, checkedTime);
  const changeFilter = (next: SharedContextPage.RecordFilter) => {
    setRequested(next);
    sharedContextAccount.filterRecords(
      appAtomRegistry,
      view.session,
      SharedContextPage.RECORD_FILTERS[next].kinds,
    );
  };
  const clearHeld = (environmentId: EnvironmentId) => {
    const access = environments.access.find((item) => item.environmentId === environmentId);
    const status = state.checks.statuses.get(environmentId);
    return access === undefined || status === undefined
      ? null
      : SharedContextFlow.clearHeldData(access, status);
  };
  const sections = {
    summary: <SummarySection summary={page.summary} {...controls} />,
    attention: (
      <AttentionSection attention={page.attention} onFilter={changeFilter} {...controls} />
    ),
    records: (
      <RecordsSection
        records={page.records}
        requested={requested ?? loaded}
        loading={refreshing.title}
        failure={failure}
        pageLoading={view.refreshing}
        onFilter={changeFilter}
        onRetry={refresh}
        onPage={(after) => sharedContextAccount.recordsPage(appAtomRegistry, view.session, after)}
        {...controls}
      />
    ),
    projects: <ProjectsSection projects={page.projects} {...controls} />,
    destinations: (
      <DestinationsSection
        destinations={page.destinations}
        chooser={
          <SharedContextDestinationChooser
            environments={environments.access}
            accountEnvironments={view.data.overview.environments}
            exposures={exposures}
            links={view.data.overview.links}
            {...controls}
          />
        }
        {...controls}
      />
    ),
    imports: (
      <ImportsSection
        imports={page.imports}
        pageLoading={view.refreshing}
        onPage={(after) => sharedContextAccount.importsPage(appAtomRegistry, view.session, after)}
        {...controls}
      />
    ),
    dayDream: (
      <DayDreamSection
        dayDream={page.dayDream}
        running={SharedContextFlow.isChecking(state.checks, page.dayDream.checkModels.targets)}
        skipped={page.dayDream.checkModels.skipped.map((skip) => skip.reason)}
        onCheckModels={() => void flow.checkEnvironments(page.dayDream.checkModels.targets)}
        {...controls}
      />
    ),
    environments: (
      <EnvironmentsSection
        environments={page.environments}
        checking={state.checks.checking}
        checked={
          new Map(
            [...state.checks.checkedAt].map(([id, at]) => [
              id,
              SharedContextPage.LABELS.checked(checkedTime(at)),
            ]),
          )
        }
        onCheck={(target) => void flow.checkEnvironments([target])}
        clearHeld={clearHeld}
        {...controls}
      />
    ),
    history: <HistorySection history={page.history} {...controls} />,
  } satisfies Record<SharedContextPage.SectionKey, ReactNode>;
  return (
    <>
      <PageScroll
        refreshControl={
          <RefreshControl refreshing={userRefresh.showing} onRefresh={userRefresh.start} />
        }
      >
        <StatusFootnote text={SharedContextPage.checkedStatus(view, checkedTime)} />
        {failure === null ? null : (
          <SettingsSection>
            <DetailRow live title={failure.title} description={failure.detail}>
              <Button label={failure.retry} loading={failure.retrying} onPress={refresh} />
            </DetailRow>
          </SettingsSection>
        )}
        {SharedContextPage.SECTION_ORDER.map((key) => (
          <Fragment key={key}>{sections[key]}</Fragment>
        ))}
      </PageScroll>
      <SharedContextFlowToast
        state={state}
        flow={flow}
        busy={active === null ? null : SharedContextPage.busyLabel(active.intent)}
      />
      <SharedContextFlowSheet
        state={state}
        flow={flow}
        data={view.data}
        session={view.session}
        context={{ projects: environments.projects }}
        environments={environments.access}
      />
    </>
  );
}
