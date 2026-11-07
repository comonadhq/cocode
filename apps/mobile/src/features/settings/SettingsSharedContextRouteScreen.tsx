import { useAtomValue } from "@effect/atom-react";
import {
  SharedContextFlow,
  SharedContextPage,
  type SharedContextAccount,
} from "@cocode/client-runtime/relay";
import type { EnvironmentId } from "@cocode/contracts";
import { useNavigation } from "@react-navigation/native";
import { Fragment, useState, type ReactNode } from "react";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { appAtomRegistry } from "../../state/atom-registry";
import { useThreadShells } from "../../state/entities";
import { useManagedRelayEnvironments } from "../cloud/managedRelayState";
import { hasCloudPublicConfig } from "../cloud/publicConfig";
import { sharedContextAccount } from "../cloud/sharedContextState";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";
import { SharedContextDestinationChooser } from "./sharedContext/SharedContextDestinationChooser";
import {
  SharedContextFlowNotice,
  SharedContextFlowSheet,
} from "./sharedContext/SharedContextFlowSheet";
import { DetailRow } from "./sharedContext/SharedContextRows";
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

export function SettingsSharedContextRouteScreen() {
  const view = useAtomValue(sharedContextAccount.viewAtom);
  const insets = useSafeAreaInsets();
  return (
    <SettingsScreen
      title={SharedContextPage.LABELS.page}
      refresh={
        view.kind === "ready"
          ? {
              accessibilityLabel: SharedContextPage.LABELS.refresh,
              disabled: view.refreshing,
              onPress: () => sharedContextAccount.refresh(appAtomRegistry),
            }
          : undefined
      }
    >
      <ScreenScrollView
        className="flex-1"
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        <AccountState view={view} />
      </ScreenScrollView>
    </SettingsScreen>
  );
}

function AccountState({ view }: { readonly view: AccountView }) {
  const state = SharedContextPage.describeView(view, hasCloudPublicConfig());
  switch (state.kind) {
    case "signed-out":
      return <SignedOutState state={state} />;
    case "loading":
      return (
        <SettingsSection>
          <DetailRow live title={state.title} />
        </SettingsSection>
      );
    case "failed":
      return (
        <SettingsSection>
          <DetailRow live title={state.title} description={state.detail}>
            <Button
              label={state.retry}
              onPress={() => sharedContextAccount.refresh(appAtomRegistry)}
            />
          </DetailRow>
        </SettingsSection>
      );
    case "disabled":
      return view.kind === "disabled" ? (
        <EnableState key={view.sessionKey} view={view} state={state} />
      ) : null;
    case "ready":
    case "refreshing":
      return view.kind === "ready" ? (
        <ReadyPage key={view.sessionKey} view={view} title={state.title} />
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
      <SharedContextFlowNotice state={flowState} flow={flow} />
      <SharedContextFlowSheet
        state={flowState}
        flow={flow}
        data={null}
        session={view.session}
        context={{
          environments: environments.page,
          projects: environments.projects,
          exposures: [],
          offers: [],
        }}
      />
    </>
  );
}

function ReadyPage({ view, title }: { readonly view: ReadyView; readonly title: string }) {
  const { flow, state } = useSharedContextFlow(view.session);
  const linked = useManagedRelayEnvironments();
  const environments = useSharedContextEnvironments(linked.data ?? []);
  const threads = useThreadShells();
  const [filter, setFilter] = useState<SharedContextPage.RecordFilter>("all");
  const page = SharedContextPage.buildPage(
    view.data,
    {
      environments: environments.page,
      projects: environments.projects,
      destinationTitle: (target) =>
        target._tag === "thread"
          ? (threads.find(
              (thread) =>
                thread.environmentId === target.environmentId && thread.id === target.threadId,
            )?.title ?? null)
          : null,
      checks: state.checks.statuses,
    },
    filter,
  );
  const pending = view.pending || view.refreshing || state.pending;
  const run = (intent: SharedContextFlow.Intent) => void flow.run(intent, view.data);
  const changeFilter = (next: SharedContextPage.RecordFilter) => {
    setFilter(next);
    sharedContextAccount.filterRecords(
      appAtomRegistry,
      view.session,
      SharedContextPage.RECORD_FILTERS[next].kinds,
    );
  };
  const check = (environmentIds: ReadonlyArray<EnvironmentId>) =>
    void flow.checkEnvironments(
      environments.access.filter((access) => environmentIds.includes(access.environmentId)),
      environments.projects,
    );
  const clearHeld = (environmentId: EnvironmentId) => {
    const access = environments.access.find((item) => item.environmentId === environmentId);
    const status = state.checks.statuses.get(environmentId);
    const intent =
      access === undefined || status === undefined
        ? null
        : SharedContextFlow.clearHeldData(access, status);
    return intent === null ? null : () => run(intent);
  };
  const sections = {
    summary: <SummarySection summary={page.summary} pending={pending} onIntent={run} />,
    attention: (
      <AttentionSection
        attention={page.attention}
        pending={pending}
        onIntent={run}
        onFilter={changeFilter}
      />
    ),
    records: (
      <RecordsSection
        records={page.records}
        pending={pending}
        onIntent={run}
        onFilter={changeFilter}
        onPage={(after) => sharedContextAccount.recordsPage(appAtomRegistry, view.session, after)}
      />
    ),
    projects: <ProjectsSection projects={page.projects} pending={pending} onIntent={run} />,
    destinations: (
      <DestinationsSection
        destinations={page.destinations}
        pending={pending}
        onIntent={run}
        chooser={
          <SharedContextDestinationChooser
            environments={environments.page}
            exposures={view.data.overview.controls.exposures}
            pending={pending}
            onIntent={run}
          />
        }
      />
    ),
    imports: (
      <ImportsSection
        imports={page.imports}
        pending={pending}
        onIntent={run}
        onPage={(after) => sharedContextAccount.importsPage(appAtomRegistry, view.session, after)}
      />
    ),
    dayDream: (
      <DayDreamSection
        dayDream={page.dayDream}
        pending={pending}
        running={state.checks.running}
        skipped={[
          ...page.dayDream.findModels.skipped.map((skip) => skip.reason),
          ...[...state.checks.skipped.values()]
            .filter((skip) => skip.reason === "failed")
            .map((skip) => skip.text),
        ]}
        onIntent={run}
        onFindModels={() =>
          check(page.dayDream.findModels.targets.map((target) => target.environmentId))
        }
      />
    ),
    environments: (
      <EnvironmentsSection
        environments={page.environments}
        pending={pending}
        running={state.checks.running}
        skipped={state.checks.skipped}
        onIntent={run}
        onCheck={(environmentId) => check([environmentId])}
        clearHeld={clearHeld}
      />
    ),
    history: <HistorySection history={page.history} pending={pending} onIntent={run} />,
  } satisfies Record<SharedContextPage.SectionKey, ReactNode>;
  return (
    <>
      <AppText
        textRole="footnote"
        accessibilityLiveRegion="polite"
        className="px-2 text-foreground-muted"
      >
        {title}
      </AppText>
      <SharedContextFlowNotice state={state} flow={flow} />
      {SharedContextPage.SECTION_ORDER.map((key) => (
        <Fragment key={key}>{sections[key]}</Fragment>
      ))}
      <SharedContextFlowSheet
        state={state}
        flow={flow}
        data={view.data}
        session={view.session}
        context={{
          environments: environments.page,
          projects: environments.projects,
          exposures: [],
          offers: [],
        }}
      />
    </>
  );
}
