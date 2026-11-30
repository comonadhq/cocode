import { RegistryContext, useAtomValue } from "@effect/atom-react";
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
import type { EnvironmentId } from "@cocode/contracts";
import type { TimestampFormat } from "@cocode/contracts/settings";
import type {
  ImportGrantId,
  RecordId,
  SharedRecord,
  Suppression,
  SuppressionId,
} from "@cocode/contracts/sharedContext";
import * as DateTime from "effect/DateTime";
import { LibraryBigIcon } from "lucide-react";
import { Fragment, type ReactNode, useContext, useEffect, useState } from "react";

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
import { SettingsPageContainer, SettingsSection } from "../settingsLayout";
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
  SummarySection,
} from "./SharedContextSections";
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
const LOADING_SUPPRESSIONS_VIEW: SharedContextPage.ListView = {
  kind: "loading",
  title: "Loading forgotten memories…",
};

function shortenClaim(text: string): string {
  const line = text.split("\n")[0] ?? text;
  return line.length > 60 ? `${line.slice(0, 59)}…` : line;
}

function buildSuppressionRows(
  suppressions: ReadonlyArray<Suppression>,
  records: ReadonlyArray<SharedRecord>,
): ReadonlyArray<SharedContextPage.SuppressionRow> {
  return suppressions.map((suppression) => {
    const memory = records.find((record) => record.recordId === suppression.record.recordId)?.body;
    const title = memory?._tag === "memory" ? shortenClaim(memory.claim) : "Forgotten memory";
    const active = suppression.state === "active";
    return {
      key: suppression.suppressionId,
      title,
      detail: active
        ? suppression.units.length === 0
          ? "It is not used in briefs or day dream."
          : `It and ${SharedContextPanel.plural(suppression.units.length, "evidence item", "evidence items")} are not used in briefs or day dream.`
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

function buildSuppressionsListView(
  state: SharedContextAccount.ListState,
): SharedContextPage.ListView {
  switch (state.kind) {
    case "loaded":
      return LOADED_LIST_VIEW;
    case "loading":
      return LOADING_SUPPRESSIONS_VIEW;
    case "failed":
      return {
        kind: "failed",
        title: "Could not load forgotten memories",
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

function buildSuppressionsPaging(
  after: SuppressionId | null,
  next: SuppressionId | null,
): SharedContextPage.Paging<SuppressionId> | null {
  if (after === null && next === null) return null;
  return {
    first: after === null ? null : { label: "First", name: "First page of suppressions" },
    next: next === null ? null : { label: "Next", name: "Next page of suppressions", after: next },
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
    buildPage(
      threads: ReadonlyArray<SharedContextPageCache.ThreadIndexInput>,
      tasks: ReadonlyArray<SharedContextPage.DestinationCandidate>,
      inputs: {
        readonly data: SharedContextAccount.SharedContextAccountData;
        readonly context: Omit<SharedContextPage.PageContext, "destination">;
        readonly filter: SharedContextPage.RecordFilter;
        readonly lists: SharedContextPage.PageLists;
      },
    ): SharedContextPage.Page {
      lastThreads = SharedContextPageCache.threadIndex(threads, lastThreads);
      return pageCache.build({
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
    ) {
      const rows = suppressionCache.get("rows", [enabled, suppressions, records], () =>
        enabled ? buildSuppressionRows(suppressions, records) : null,
      );
      const list = suppressionCache.get(
        "list",
        [enabled, listState.kind, listState.kind === "failed" ? listState.message : null],
        () => (enabled ? buildSuppressionsListView(listState) : LOADED_LIST_VIEW),
      );
      const paging = suppressionCache.get(
        "paging",
        [enabled, listState.kind === "loaded", after, next],
        () =>
          enabled && listState.kind === "loaded" ? buildSuppressionsPaging(after, next) : null,
      );
      return { rows, list, paging };
    },
  };
}

export function SharedContextSettingsPage() {
  const registry = useContext(RegistryContext);
  const activeSession = useAtomValue(managedRelaySessionAtom);
  const [importsDisclosure, setImportsDisclosure] = useState<{
    readonly open: boolean;
    readonly session: ManagedRelaySession | null;
  }>({ open: false, session: activeSession });
  const [suppressionsDisclosure, setSuppressionsDisclosure] = useState<{
    readonly open: boolean;
    readonly session: ManagedRelaySession | null;
  }>({ open: false, session: activeSession });

  const importsOpen = importsDisclosure.open && importsDisclosure.session === activeSession;
  const suppressionsOpen =
    suppressionsDisclosure.open && suppressionsDisclosure.session === activeSession;

  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- Triggers stale-while-revalidate when opening Settings on cached data.
  useEffect(() => {
    sharedContextAccount.revalidate(registry);
  }, [registry]);

  const view = useAtomValue(
    sharedContextAccount.pageAtom({
      records: true,
      imports: importsOpen,
      suppressions: suppressionsOpen,
    }),
  );

  const onToggleImports = useStableCallback((open: boolean) => {
    setImportsDisclosure({ open, session: activeSession });
  });
  const onOpenSuppressions = useStableCallback(() => {
    setSuppressionsDisclosure({ open: true, session: activeSession });
  });

  return (
    <SettingsPageContainer>
      <AccountState
        view={view}
        importsOpen={importsOpen}
        suppressionsOpen={suppressionsOpen}
        onToggleImports={onToggleImports}
        onOpenSuppressions={onOpenSuppressions}
      />
    </SettingsPageContainer>
  );
}

function AccountState({
  view,
  importsOpen,
  suppressionsOpen,
  onToggleImports,
  onOpenSuppressions,
}: {
  readonly view: PageView;
  readonly importsOpen: boolean;
  readonly suppressionsOpen: boolean;
  readonly onToggleImports: (open: boolean) => void;
  readonly onOpenSuppressions: () => void;
}) {
  const registry = useContext(RegistryContext);
  const state = SharedContextPage.describeView(view, hasCloudPublicConfig());
  if (view.kind === "ready")
    return (
      <ReadyPage
        key={view.sessionKey}
        view={view}
        importsOpen={importsOpen}
        suppressionsOpen={suppressionsOpen}
        onToggleImports={onToggleImports}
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

function ReadyPage({
  view,
  importsOpen,
  suppressionsOpen,
  onToggleImports,
  onOpenSuppressions,
}: {
  readonly view: ReadyView;
  readonly importsOpen: boolean;
  readonly suppressionsOpen: boolean;
  readonly onToggleImports: (open: boolean) => void;
  readonly onOpenSuppressions: () => void;
}) {
  const registry = useContext(RegistryContext);
  const environments = useSharedContextEnvironments();
  const localProjects = useProjects();
  const threads = useQuietThreadShells();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const shared = useSharedContextFlow(view.session);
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
  const page = caches.buildPage(threads, tasks, {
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
    view.suppressionPagesSupported && suppressionsOpen,
    view.suppressions,
    data.records,
    view.lists.suppressions,
    view.suppressionsAfter,
    view.nextSuppressions,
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
    sharedContextAccount.recordsPage(
      registry,
      view.session,
      null,
      SharedContextPage.RECORD_FILTERS[filter].kinds,
    );
  });
  const onRecordsPage = useStableCallback((after: RecordId | null) =>
    sharedContextAccount.recordsPage(registry, view.session, after),
  );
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
    void shared.check("models", page.dayDream.checkModels.targets, opener);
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

  const step = flowState.step;
  const omittedSuppressions = data.overview.omitted?.suppressions ?? 0;
  const sections = {
    summary: (
      <SummarySection
        summary={page.summary}
        checked={checked}
        refreshing={view.refreshing}
        failure={failure}
        onRefresh={refresh}
        busy={shared.busy}
        onIntent={onIntent}
      />
    ),
    attention: (
      <AttentionSection
        attention={page.attention}
        onReview={showRecords}
        busy={shared.busy}
        onIntent={onIntent}
      />
    ),
    records: (
      <RecordsSection
        records={page.records}
        selected={selected}
        failure={failure}
        onRetry={onRetryRecords}
        onFilter={showRecords}
        onPage={onRecordsPage}
        busy={shared.busy}
        onIntent={onIntent}
      />
    ),
    projects: <ProjectsSection projects={page.projects} busy={shared.busy} onIntent={onIntent} />,
    destinations: (
      <DestinationsSection
        destinations={page.destinations}
        onAdd={onAddDestination}
        busy={shared.busy}
        onIntent={onIntent}
      />
    ),
    imports: (
      <ImportsSection
        imports={page.imports}
        importsOpen={importsOpen}
        onToggleImports={onToggleImports}
        onPage={onImportsPage}
        onRetry={onRetryImports}
        busy={shared.busy}
        onIntent={onIntent}
      />
    ),
    dayDream: (
      <DayDreamSection
        dayDream={page.dayDream}
        checking={shared.checkingModels}
        onCheckModels={onCheckModels}
        busy={shared.busy}
        onIntent={onIntent}
      />
    ),
    environments: (
      <EnvironmentsSection
        environments={page.environments}
        checking={shared.checking}
        onCheck={onCheckEnvironment}
        onClearHeld={onClearHeld}
        busy={shared.busy}
        onIntent={onIntent}
      />
    ),
    history: (
      <HistorySection
        history={page.history}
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
    ),
  } satisfies Record<SharedContextPage.SectionKey, ReactNode>;
  return (
    <>
      <div className="contents" {...focusFallback}>
        {SharedContextPage.SECTION_ORDER.map((key) => (
          <Fragment key={key}>{sections[key]}</Fragment>
        ))}
      </div>
      {choosing ? (
        <SharedContextDestinationChooser
          title={page.destinations.add}
          description={page.destinations.meaning}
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
