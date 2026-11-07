import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  SharedContextFlow,
  SharedContextPage,
  type ManagedRelaySession,
  type SharedContextAccount,
} from "@cocode/client-runtime/relay";
import type { EnvironmentId } from "@cocode/contracts";
import type { ImportGrantId, RecordId, SharedRecordKind } from "@cocode/contracts/sharedContext";
import * as DateTime from "effect/DateTime";
import { LibraryBigIcon } from "lucide-react";
import {
  Fragment,
  type ReactNode,
  useContext,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import { requestSignInDialog } from "../../../auth/AuthProvider";
import { hasCloudPublicConfig } from "../../../cloud/publicConfig";
import { sharedContextAccount, sharedContextLocal } from "../../../cloud/sharedContextState";
import { useClientSettings } from "../../../hooks/useSettings";
import { useProjects, useQuietThreadShells } from "../../../state/entities";
import { useAtomCommand } from "../../../state/use-atom-command";
import { formatShortTimestamp } from "../../../timestampFormat";
import { Button } from "../../ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../../ui/empty";
import { toastManager } from "../../ui/toast";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "../settingsLayout";
import {
  SharedContextDestinationChooser,
  useScheduledTaskCandidates,
} from "./SharedContextDestinationChooser";
import { type Origin, SharedContextFlowDialog, returnFocus } from "./SharedContextFlowDialog";
import {
  AttentionSection,
  DayDreamSection,
  DestinationsSection,
  EnvironmentsSection,
  HistorySection,
  ImportsSection,
  ProjectsSection,
  RecordsSection,
  SECTION_IDS,
  SummarySection,
} from "./SharedContextSections";
import { useSharedContextEnvironments } from "./useSharedContextEnvironments";

type AccountView = SharedContextAccount.SharedContextAccountView;
type ReadyView = Extract<AccountView, { readonly kind: "ready" }>;
type DisabledView = Extract<AccountView, { readonly kind: "disabled" }>;
type DisabledState = Extract<SharedContextPage.ViewState, { readonly kind: "disabled" }>;

export function SharedContextSettingsPage() {
  const view = useAtomValue(sharedContextAccount.viewAtom);
  return (
    <SettingsPageContainer>
      <AccountState view={view} />
    </SettingsPageContainer>
  );
}

function AccountState({ view }: { readonly view: AccountView }) {
  const registry = useContext(RegistryContext);
  const state = SharedContextPage.describeView(view, hasCloudPublicConfig());
  if (view.kind === "ready") return <ReadyPage key={view.sessionKey} view={view} />;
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
        <SettingsSection id={SECTION_IDS.summary} title={SharedContextPage.LABELS.page}>
          <SettingsRow title={state.title} role="status" />
        </SettingsSection>
      );
    case "failed":
      return (
        <SettingsSection id={SECTION_IDS.summary} title={SharedContextPage.LABELS.page}>
          <SettingsRow
            title={state.title}
            description={state.detail}
            role="alert"
            control={
              <Button
                size="xs"
                variant="outline"
                onClick={() => sharedContextAccount.refresh(registry)}
              >
                {state.retry}
              </Button>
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

function useSharedContextFlow(session: ManagedRelaySession) {
  const registry = useContext(RegistryContext);
  const control = useAtomCommand(sharedContextAccount.control, { reportFailure: false });
  const query = useAtomCommand(sharedContextAccount.query, { reportFailure: false });
  const status = useAtomCommand(sharedContextLocal.status, { reportFailure: false });
  const removeHeld = useAtomCommand(sharedContextLocal.removeHeld, { reportFailure: false });
  const [flow] = useState(() =>
    SharedContextFlow.createFlow({
      isCurrent: () => {
        const current = registry.get(sharedContextAccount.viewAtom);
        return current.kind !== "signed-out" && current.session === session;
      },
      control: (command) => control({ session, command }),
      query: (request) => query({ session, query: request }),
      status: (environmentId, projectId) => status({ environmentId, input: { projectId } }),
      removeHeld: (environmentId, accountId) => removeHeld({ environmentId, input: { accountId } }),
    }),
  );
  const state = useSyncExternalStore(flow.subscribe, flow.getSnapshot);
  const origin = useRef<Origin | null>(null);
  const settle = () => {
    const next = flow.getSnapshot();
    if (next.step !== null) return;
    if (next.notice !== null) toastManager.add({ type: next.notice.tone, title: next.notice.text });
    if (document.activeElement === null || document.activeElement === document.body)
      returnFocus(origin.current);
  };
  const remember = (opener: HTMLElement | null) => {
    origin.current = { opener, section: opener?.closest("section") ?? null };
  };
  const run = async (intent: SharedContextFlow.Intent, data: SharedContextFlow.FlowData) => {
    if (flow.getSnapshot().pending) return;
    await flow.run(intent, data);
    settle();
  };
  return {
    flow,
    state,
    origin,
    remember,
    run,
    act(
      intent: SharedContextFlow.Intent,
      opener: HTMLElement | null,
      data: SharedContextFlow.FlowData,
    ) {
      if (flow.getSnapshot().pending) return;
      remember(opener);
      void run(intent, data);
    },
    async submit(values: Readonly<Record<string, string>>) {
      await flow.submit(values);
      settle();
    },
  };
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
              disabled={shared.state.pending || view.pending}
              onClick={(event) => shared.act(state.enable, event.currentTarget, null)}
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
          importContext={{ environments: [], projects: [], exposures: [], offers: [] }}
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

const isRecordFilter = (value: string): value is SharedContextPage.RecordFilter =>
  Object.hasOwn(SharedContextPage.RECORD_FILTERS, value);

function loadedFilter(kinds: ReadonlyArray<SharedRecordKind>): SharedContextPage.RecordFilter {
  const match = Object.entries(SharedContextPage.RECORD_FILTERS).find(
    ([, filter]) =>
      filter.kinds.length === kinds.length &&
      filter.kinds.every((kind, index) => kinds[index] === kind),
  );
  return match !== undefined && isRecordFilter(match[0]) ? match[0] : "all";
}

function ReadyPage({ view }: { readonly view: ReadyView }) {
  const registry = useContext(RegistryContext);
  const { access, environments } = useSharedContextEnvironments();
  const localProjects = useProjects();
  const threads = useQuietThreadShells();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const shared = useSharedContextFlow(view.session);
  const flowState = shared.state;
  const [requested, setRequested] = useState<SharedContextPage.RecordFilter | null>(null);
  const [recordsAfter, setRecordsAfter] = useState<RecordId | null>(null);
  const [importsAfter, setImportsAfter] = useState<ImportGrantId | null>(null);
  const [choosing, setChoosing] = useState(false);
  const data = view.data;
  const exposures = data.overview.controls.exposures;
  const connected = access.filter((environment) => environment.connected);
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
  const loaded = loadedFilter(view.recordKinds);
  const selected = requested ?? loaded;
  const page = SharedContextPage.buildPage(
    data,
    {
      environments,
      projects,
      checks: flowState.checks.statuses,
      destinationTitle: (target) =>
        target._tag === "thread"
          ? (threads.find(
              (thread) =>
                thread.environmentId === target.environmentId && thread.id === target.threadId,
            )?.title ?? null)
          : (tasks.find(
              (task) =>
                task.target._tag === "scheduled-task" &&
                task.target.environmentId === target.environmentId &&
                task.target.scheduledTaskId === target.scheduledTaskId,
            )?.title ?? null),
    },
    loaded,
  );
  const busy = flowState.pending;
  const onIntent = (intent: SharedContextFlow.Intent, opener: HTMLElement | null) =>
    shared.act(intent, opener, data);
  const controls = { busy, onIntent };
  const configured = hasCloudPublicConfig();
  const refreshingTitle = SharedContextPage.describeView(
    { ...view, refreshing: true },
    configured,
  ).title;
  const checked = view.refreshing
    ? refreshingTitle
    : SharedContextPage.LABELS.checked(
        formatShortTimestamp(DateTime.formatIso(view.checkedAt), timestampFormat),
      );
  const check = (targets: ReadonlyArray<EnvironmentId>, opener: HTMLElement) => {
    shared.remember(opener);
    void shared.flow.checkEnvironments(
      access.filter((environment) => targets.includes(environment.environmentId)),
      projects,
    );
  };
  const failures = [...flowState.checks.skipped.values()]
    .filter((skip) => skip.reason === "failed")
    .map((skip) => skip.text);
  const showRecords = (filter: SharedContextPage.RecordFilter) => {
    setRequested(filter);
    setRecordsAfter(null);
    sharedContextAccount.filterRecords(
      registry,
      view.session,
      SharedContextPage.RECORD_FILTERS[filter].kinds,
    );
  };
  const step = flowState.step;
  const sections = {
    summary: (
      <SummarySection
        summary={page.summary}
        checked={checked}
        refreshing={view.refreshing}
        onRefresh={() => sharedContextAccount.refresh(registry)}
        {...controls}
      />
    ),
    attention: <AttentionSection attention={page.attention} onReview={showRecords} {...controls} />,
    records: (
      <RecordsSection
        records={page.records}
        selected={selected}
        reviewCount={data.overview.reviewItems}
        loading={refreshingTitle}
        onFilter={showRecords}
        cursor={{
          after: recordsAfter,
          onPage: (after) => {
            setRecordsAfter(after);
            sharedContextAccount.recordsPage(registry, view.session, after);
          },
        }}
        {...controls}
      />
    ),
    projects: <ProjectsSection projects={page.projects} {...controls} />,
    destinations: (
      <DestinationsSection
        destinations={page.destinations}
        onAdd={(opener) => {
          shared.remember(opener);
          setChoosing(true);
        }}
        {...controls}
      />
    ),
    imports: (
      <ImportsSection
        imports={page.imports}
        cursor={{
          after: importsAfter,
          onPage: (after) => {
            setImportsAfter(after);
            sharedContextAccount.importsPage(registry, view.session, after);
          },
        }}
        {...controls}
      />
    ),
    dayDream: (
      <DayDreamSection
        dayDream={page.dayDream}
        checking={flowState.checks.running}
        failures={failures}
        onFindModels={(opener) =>
          check(
            page.dayDream.findModels.targets.map((target) => target.environmentId),
            opener,
          )
        }
        {...controls}
      />
    ),
    environments: (
      <EnvironmentsSection
        environments={page.environments}
        checking={flowState.checks.running}
        onCheck={(environmentId, opener) => check([environmentId], opener)}
        onClearHeld={(environmentId, opener) => {
          const environment = access.find((item) => item.environmentId === environmentId);
          const status = flowState.checks.statuses.get(environmentId);
          const intent =
            environment === undefined || status === undefined
              ? null
              : SharedContextFlow.clearHeldData(environment, status);
          if (intent !== null) onIntent(intent, opener);
        }}
        {...controls}
      />
    ),
    history: <HistorySection history={page.history} {...controls} />,
  } satisfies Record<SharedContextPage.SectionKey, ReactNode>;
  return (
    <>
      {SharedContextPage.SECTION_ORDER.map((key) => (
        <Fragment key={key}>{sections[key]}</Fragment>
      ))}
      {choosing ? (
        <SharedContextDestinationChooser
          title={page.destinations.add}
          description={page.destinations.meaning}
          environments={environments}
          connected={connected.map((environment) => environment.environmentId)}
          exposures={exposures}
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
          importContext={{ environments, projects, exposures: [], offers: [] }}
          links={data.overview.links}
          environments={access}
          onRun={(intent) => void shared.run(intent, data)}
          onSubmit={(values) => void shared.submit(values)}
          onClose={shared.flow.close}
        />
      )}
    </>
  );
}
