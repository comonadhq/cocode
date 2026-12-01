import {
  type EnvironmentId,
  type ProjectId,
  type ScheduledTaskId,
  type ThreadId,
} from "@cocode/contracts";
import type { ControlRequest, ExposureTarget, WorkScopeId } from "@cocode/contracts/sharedContext";
import * as DateTime from "effect/DateTime";
import * as Equal from "effect/Equal";
import * as Hash from "effect/Hash";
import type { EnvironmentAccess } from "../sharedContextFlow.ts";
import { currentWorkSelection, topicLabel, type PanelContext } from "../sharedContextPanel.ts";
import type {
  ContestedRecords,
  ListState,
  SharedContextAccountData,
} from "../sharedContextState.ts";
import { buildAttention, buildHistory, buildSummary } from "./account.ts";
import { buildDayDream, buildEnvironments, buildImports } from "./environments.ts";
import type { DestinationCandidate, Page, PageContext, PageLists, RecordFilter } from "./model.ts";
import { buildDestinations, buildProjects } from "./projects.ts";
import { buildRecords } from "./records.ts";
import { knownProjects, namesFor, type Names } from "./shared.ts";
import { buildViewTabs, type PageModel, type ViewInputs } from "./views.ts";

export interface ThreadIndexInput {
  readonly environmentId: EnvironmentId;
  readonly id: ThreadId;
  readonly title: string;
  readonly projectId: ProjectId;
  readonly guestShare?: boolean | null | undefined;
  readonly guestShareExpiresAt?: string | null | undefined;
}

export interface ThreadIndexEntry {
  readonly environmentId: EnvironmentId;
  readonly id: ThreadId;
  readonly title: string;
  readonly projectId: ProjectId;
  readonly guestShare: boolean | null;
  readonly guestShareExpiresAt: string | null;
}

export interface ThreadIndex extends Equal.Equal {
  get(environmentId: EnvironmentId, threadId: ThreadId): ThreadIndexEntry | null;
  readonly size: number;
  values(): IterableIterator<ThreadIndexEntry>;
}

const threadIndexHashes = new WeakMap<CanonicalThreadIndex, number>();

const sameThreadIndexEntry = (left: ThreadIndexEntry, right: ThreadIndexEntry): boolean =>
  left.environmentId === right.environmentId &&
  left.id === right.id &&
  left.title === right.title &&
  left.projectId === right.projectId &&
  left.guestShare === right.guestShare &&
  left.guestShareExpiresAt === right.guestShareExpiresAt;

class CanonicalThreadIndex implements ThreadIndex {
  readonly size: number;
  readonly byEnvironment: ReadonlyMap<EnvironmentId, ReadonlyMap<ThreadId, ThreadIndexEntry>>;

  constructor(
    byEnvironment: ReadonlyMap<EnvironmentId, ReadonlyMap<ThreadId, ThreadIndexEntry>>,
    size: number,
  ) {
    this.byEnvironment = byEnvironment;
    this.size = size;
  }

  get(environmentId: EnvironmentId, threadId: ThreadId): ThreadIndexEntry | null {
    return this.byEnvironment.get(environmentId)?.get(threadId) ?? null;
  }

  *values(): IterableIterator<ThreadIndexEntry> {
    for (const threads of this.byEnvironment.values()) {
      for (const entry of threads.values()) {
        yield entry;
      }
    }
  }

  [Equal.symbol](that: unknown): boolean {
    return that instanceof CanonicalThreadIndex && threadIndexEqual(this, that);
  }

  [Hash.symbol](): number {
    const cached = threadIndexHashes.get(this);
    if (cached !== undefined) return cached;
    let hash = Hash.number(this.size);
    for (const entry of this.values()) {
      hash = Hash.combine(hash)(Hash.string(entry.environmentId));
      hash = Hash.combine(hash)(Hash.string(entry.id));
      hash = Hash.combine(hash)(Hash.string(entry.title));
      hash = Hash.combine(hash)(Hash.string(entry.projectId));
      hash = Hash.combine(hash)(entry.guestShare === null ? 0 : entry.guestShare ? 1 : 2);
      hash = Hash.combine(hash)(
        entry.guestShareExpiresAt === null ? 0 : Hash.string(entry.guestShareExpiresAt),
      );
    }
    threadIndexHashes.set(this, hash);
    return hash;
  }
}

export function threadIndexEqual(left: ThreadIndex, right: ThreadIndex): boolean {
  if (left === right) return true;
  if (left.size !== right.size) return false;
  for (const entry of left.values()) {
    const other = right.get(entry.environmentId, entry.id);
    if (other === null || !sameThreadIndexEntry(entry, other)) return false;
  }
  return true;
}

const compareText = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);

export function threadIndex(
  threads: ReadonlyArray<ThreadIndexInput>,
  previous?: ThreadIndex | null,
): ThreadIndex {
  const grouped = new Map<EnvironmentId, Map<ThreadId, ThreadIndexEntry>>();
  let size = 0;
  for (const thread of threads) {
    let perEnv = grouped.get(thread.environmentId);
    if (perEnv === undefined) {
      perEnv = new Map();
      grouped.set(thread.environmentId, perEnv);
    }
    if (perEnv.has(thread.id)) continue;
    perEnv.set(thread.id, {
      environmentId: thread.environmentId,
      id: thread.id,
      title: thread.title,
      projectId: thread.projectId,
      guestShare: thread.guestShare ?? null,
      guestShareExpiresAt: thread.guestShareExpiresAt ?? null,
    });
    size += 1;
  }

  // Canonical key ordering keeps structural comparisons independent of input array order.
  const sorted = new Map<EnvironmentId, ReadonlyMap<ThreadId, ThreadIndexEntry>>();
  const envIds = [...grouped.keys()].sort(compareText);
  for (const envId of envIds) {
    const perEnv = grouped.get(envId)!;
    const sortedThreads = new Map<ThreadId, ThreadIndexEntry>();
    for (const threadId of [...perEnv.keys()].sort(compareText)) {
      sortedThreads.set(threadId, perEnv.get(threadId)!);
    }
    sorted.set(envId, sortedThreads);
  }

  const next = new CanonicalThreadIndex(sorted, size);
  return previous != null && threadIndexEqual(previous, next) ? previous : next;
}

export function destinationLookup(
  threads: ThreadIndex,
  scheduledTasks: ReadonlyArray<DestinationCandidate> = [],
): PageContext["destination"] {
  let tasksByEnvironment: Map<EnvironmentId, Map<ScheduledTaskId, DestinationCandidate>> | null =
    null;
  if (scheduledTasks.length > 0) {
    tasksByEnvironment = new Map();
    for (const candidate of scheduledTasks) {
      if (candidate.target._tag !== "scheduled-task") continue;
      let perEnv = tasksByEnvironment.get(candidate.target.environmentId);
      if (perEnv === undefined) {
        perEnv = new Map();
        tasksByEnvironment.set(candidate.target.environmentId, perEnv);
      }
      if (!perEnv.has(candidate.target.scheduledTaskId)) {
        perEnv.set(candidate.target.scheduledTaskId, candidate);
      }
    }
  }

  return (target: ExposureTarget): DestinationCandidate | null => {
    switch (target._tag) {
      case "thread": {
        const entry = threads.get(target.environmentId, target.threadId);
        return entry === null
          ? null
          : { target, title: entry.title, localProjectId: entry.projectId };
      }
      case "scheduled-task":
        return tasksByEnvironment?.get(target.environmentId)?.get(target.scheduledTaskId) ?? null;
      default: {
        const unhandled: never = target;
        return unhandled;
      }
    }
  };
}

export interface MemoizedSectionCache<Sections extends object> {
  readonly get: <K extends keyof Sections, const Deps extends ReadonlyArray<unknown>>(
    section: K,
    deps: Deps,
    build: () => Sections[K],
    depsEqual?: (previous: Deps, next: Deps) => boolean,
  ) => Sections[K];
  readonly clear: (section?: keyof Sections) => void;
}

interface CachedSectionEntry {
  readonly deps: ReadonlyArray<unknown>;
  readonly value: unknown;
}

const shallowTupleEqual = (left: ReadonlyArray<unknown>, right: ReadonlyArray<unknown>): boolean =>
  left.length === right.length && left.every((value, index) => Object.is(value, right[index]));

export function createMemoizedSectionCache<
  Sections extends object,
>(): MemoizedSectionCache<Sections> {
  const entries = new Map<keyof Sections, CachedSectionEntry>();
  return {
    get<K extends keyof Sections, const Deps extends ReadonlyArray<unknown>>(
      section: K,
      deps: Deps,
      build: () => Sections[K],
      depsEqual?: (previous: Deps, next: Deps) => boolean,
    ): Sections[K] {
      const existing = entries.get(section);
      if (existing !== undefined) {
        const same =
          depsEqual === undefined
            ? shallowTupleEqual(existing.deps, deps)
            : existing.deps.length === deps.length && depsEqual(existing.deps as Deps, deps);
        if (same) return existing.value as Sections[K];
      }
      const value = build();
      entries.set(section, { deps, value });
      return value;
    },
    clear(section?: keyof Sections) {
      if (section === undefined) {
        entries.clear();
      } else {
        entries.delete(section);
      }
    },
  };
}

export interface PageCacheInputs {
  readonly data: SharedContextAccountData;
  readonly context: PageContext;
  readonly filter: RecordFilter;
  readonly lists: PageLists;
}

export interface PageCache {
  readonly build: (inputs: PageCacheInputs) => Page;
  readonly buildView: (inputs: ViewInputs) => PageModel;
  readonly clear: () => void;
}

function createStabilizer<T>(equals: (left: T, right: T) => boolean): (value: T) => T {
  let hasPrevious = false;
  let previous: T;
  return (value) => {
    if (hasPrevious && equals(previous, value)) return previous;
    hasPrevious = true;
    previous = value;
    return value;
  };
}

const arraysEqualBy = <T>(
  left: ReadonlyArray<T>,
  right: ReadonlyArray<T>,
  equals: (a: T, b: T) => boolean,
): boolean =>
  left === right ||
  (left.length === right.length && left.every((item, index) => equals(item, right[index]!)));

const mapsEqualBy = <K, V>(
  left: ReadonlyMap<K, V>,
  right: ReadonlyMap<K, V>,
  equals: (a: V, b: V) => boolean,
): boolean => {
  if (left === right) return true;
  if (left.size !== right.size) return false;
  for (const [key, value] of left) {
    if (!right.has(key) || !equals(value, right.get(key)!)) return false;
  }
  return true;
};

const sameDateTime = (left: DateTime.Utc, right: DateTime.Utc): boolean =>
  DateTime.toEpochMillis(left) === DateTime.toEpochMillis(right);

const sameEnvironmentAccess = (left: EnvironmentAccess, right: EnvironmentAccess): boolean =>
  left.environmentId === right.environmentId &&
  left.name === right.name &&
  left.connected === right.connected &&
  left.canWriteSettings === right.canWriteSettings &&
  left.canReadFiles === right.canReadFiles;

const sameProjectEntry = (
  left: PanelContext["projects"][number],
  right: PanelContext["projects"][number],
): boolean =>
  left.environmentId === right.environmentId &&
  left.localProjectId === right.localProjectId &&
  left.name === right.name &&
  left.path === right.path;

const sameListState = (left: ListState, right: ListState): boolean =>
  left === right ||
  (left.kind === right.kind &&
    (left.kind !== "failed" || (right.kind === "failed" && left.message === right.message)));

const sameContestedRecords = (left: ContestedRecords, right: ContestedRecords): boolean =>
  left === right ||
  (left.kind === right.kind &&
    (left.kind === "failed" || (right.kind === "loaded" && left.records === right.records)));

const sameExposureTarget = (left: ExposureTarget, right: ExposureTarget): boolean => {
  if (left._tag !== right._tag) return false;
  if (left._tag === "thread" && right._tag === "thread") {
    return left.environmentId === right.environmentId && left.threadId === right.threadId;
  }
  if (left._tag === "scheduled-task" && right._tag === "scheduled-task") {
    return (
      left.environmentId === right.environmentId && left.scheduledTaskId === right.scheduledTaskId
    );
  }
  return false;
};

const sameDestinationCandidate = (
  left: DestinationCandidate | null,
  right: DestinationCandidate | null,
): boolean => {
  if (left === right) return true;
  if (left === null || right === null) return false;
  return (
    left.title === right.title &&
    left.localProjectId === right.localProjectId &&
    sameExposureTarget(left.target, right.target)
  );
};

function attentionTargets(requests: ReadonlyArray<ControlRequest>): ReadonlyArray<ExposureTarget> {
  const targets: Array<ExposureTarget> = [];
  for (const request of requests) {
    if (request.proposer._tag === "thread-agent") {
      targets.push({
        _tag: "thread",
        environmentId: request.environmentId,
        threadId: request.proposer.threadId,
      });
    }
    const command = request.command;
    if (command._tag === "delete-scope" && command.scope._tag === "thread-history") {
      targets.push({
        _tag: "thread",
        environmentId: command.scope.environmentId,
        threadId: command.scope.threadId,
      });
    } else if (command._tag === "set-exposure") {
      targets.push(command.target);
    }
  }
  return targets;
}

function attentionWorkScopeIds(
  requests: ReadonlyArray<ControlRequest>,
): ReadonlyArray<WorkScopeId> {
  const ids: Array<WorkScopeId> = [];
  for (const request of requests) {
    const command = request.command;
    if (command._tag === "set-work-scope" && command.workScopeId !== null) {
      ids.push(command.workScopeId);
    } else if (command._tag === "correct-memory" && command.scope._tag === "work") {
      ids.push(command.scope.workScopeId);
    }
  }
  return ids;
}

export function createPageCache(): PageCache {
  const sections = createMemoizedSectionCache<
    Page & { readonly knownProjects: PanelContext["projects"] }
  >();
  const stabilizeEnvironments = createStabilizer<ReadonlyArray<EnvironmentAccess>>((l, r) =>
    arraysEqualBy(l, r, sameEnvironmentAccess),
  );
  const stabilizeRawProjects = createStabilizer<PanelContext["projects"]>((l, r) =>
    arraysEqualBy(l, r, sameProjectEntry),
  );
  const stabilizeKnownProjects = createStabilizer<PanelContext["projects"]>((l, r) =>
    arraysEqualBy(l, r, sameProjectEntry),
  );
  const stabilizeChecks = createStabilizer<PageContext["checks"]>((l, r) =>
    mapsEqualBy(l, r, Object.is),
  );
  const stabilizeFailed = createStabilizer<PageContext["failed"]>((l, r) =>
    mapsEqualBy(l, r, Object.is),
  );
  const stabilizeOverviewLoadedAt = createStabilizer<DateTime.Utc>(sameDateTime);
  const stabilizeCheckedAt = createStabilizer<PageContext["checkTimes"]["checkedAt"]>((l, r) =>
    mapsEqualBy(l, r, sameDateTime),
  );
  const stabilizeRecordsList = createStabilizer<ListState>(sameListState);
  const stabilizeImportsList = createStabilizer<ListState>(sameListState);
  const stabilizeContested = createStabilizer<ContestedRecords>(sameContestedRecords);
  const stabilizeProjectWorkScopeLabels = createStabilizer<ReadonlyArray<string | null>>((l, r) =>
    arraysEqualBy(l, r, Object.is),
  );
  const stabilizeAttentionWorkScopeLabels = createStabilizer<ReadonlyArray<string | null>>((l, r) =>
    arraysEqualBy(l, r, Object.is),
  );
  const stabilizeAttentionDestinations = createStabilizer<
    ReadonlyArray<DestinationCandidate | null>
  >((l, r) => arraysEqualBy(l, r, sameDestinationCandidate));
  const stabilizeExposureDestinations = createStabilizer<
    ReadonlyArray<DestinationCandidate | null>
  >((l, r) => arraysEqualBy(l, r, sameDestinationCandidate));
  const stabilizeSuppressionTitles = createStabilizer<ReadonlyArray<string | null>>((l, r) =>
    arraysEqualBy(l, r, Object.is),
  );
  const stabilizeHistoryDestinations = createStabilizer<ReadonlyArray<DestinationCandidate | null>>(
    (l, r) => arraysEqualBy(l, r, sameDestinationCandidate),
  );

  let previousPage: Page | null = null;
  let previousViewModel: PageModel | null = null;
  const stabilizeTabs = createStabilizer<PageModel["tabs"]>((l, r) =>
    arraysEqualBy(
      l,
      r,
      (a, b) =>
        a.view === b.view &&
        a.title === b.title &&
        a.explainer === b.explainer &&
        a.badge?.count === b.badge?.count &&
        a.badge?.tone === b.badge?.tone,
    ),
  );

  return {
    build({ data, context, filter, lists }: PageCacheInputs): Page {
      const overview = data.overview;
      const stableEnvironments = stabilizeEnvironments(context.environments);
      const stableRawProjects = stabilizeRawProjects(context.projects);
      const stableChecks = stabilizeChecks(context.checks);
      const stableFailed = stabilizeFailed(context.failed);
      const stableOverviewLoadedAt = stabilizeOverviewLoadedAt(context.checkTimes.overviewLoadedAt);
      const stableCheckedAt = stabilizeCheckedAt(context.checkTimes.checkedAt);
      const stableRecordsList = stabilizeRecordsList(lists.lists.records);
      const stableImportsList = stabilizeImportsList(lists.lists.imports);
      const stableContested = stabilizeContested(data.contestedRecords);

      const resolvedKnownProjects = stabilizeKnownProjects(
        sections.get("knownProjects", [stableRawProjects, stableChecks], () =>
          knownProjects({ ...context, projects: stableRawProjects, checks: stableChecks }),
        ),
      );

      let cachedNames: Names | null = null;
      const names = () => {
        if (cachedNames === null) {
          cachedNames = namesFor(data, context, resolvedKnownProjects);
        }
        return cachedNames;
      };

      const activeLinks = overview.links.filter((link) => link.state === "active");
      const projectWorkScopeLabels = stabilizeProjectWorkScopeLabels(
        activeLinks.map((link) => {
          const selected = currentWorkSelection(data, link)?.workScopeId ?? null;
          return selected === null ? null : topicLabel(data, selected);
        }),
      );

      const projects = sections.get(
        "projects",
        [
          overview.sharedProjects,
          overview.environments,
          overview.links,
          overview.controls.capturePaused,
          overview.controls.workScopeSelections,
          overview.capabilities?.renameSharedProject,
          projectWorkScopeLabels,
          stableEnvironments,
          resolvedKnownProjects,
        ],
        () => buildProjects(data, resolvedKnownProjects, names()),
      );

      const summaryNextAction =
        overview.sharedProjects.length === 0
          ? projects.create
          : activeLinks.length === 0
            ? projects.link
            : null;
      const summary = sections.get(
        "summary",
        [
          overview.controls.capturePaused,
          overview.links,
          overview.environments,
          overview.sharedProjects,
          overview.usage,
          summaryNextAction,
        ],
        () => buildSummary(data, projects),
      );

      const pendingRequests = overview.pendingRequests.filter(
        (request) => request.state === "pending",
      );
      const hasPendingRequests = pendingRequests.length > 0;
      const resolvedAttentionDestinations = hasPendingRequests
        ? stabilizeAttentionDestinations(
            attentionTargets(pendingRequests).map((target) => context.destination(target)),
          )
        : null;
      const resolvedAttentionWorkScopeLabels = hasPendingRequests
        ? stabilizeAttentionWorkScopeLabels(
            attentionWorkScopeIds(pendingRequests).map((id) => topicLabel(data, id)),
          )
        : null;
      const attention = sections.get(
        "attention",
        [
          overview.pendingRequests,
          overview.reviewItems,
          overview.planProposals,
          hasPendingRequests ? overview.sharedProjects : null,
          hasPendingRequests ? overview.links : null,
          hasPendingRequests ? overview.controls.providerRoots : null,
          resolvedAttentionWorkScopeLabels,
          hasPendingRequests ? stableEnvironments : null,
          hasPendingRequests ? resolvedKnownProjects : null,
          resolvedAttentionDestinations,
        ],
        () => buildAttention(data, context, names()),
      );

      const records = sections.get(
        "records",
        [
          overview.reviewItems,
          overview.planProposals,
          overview.sharedProjects,
          overview.suppressions,
          overview.controls.workScopeSelections,
          data.records,
          data.nextRecords,
          data.recordSuppressions,
          stableContested,
          filter,
          lists.recordsAfter,
          stableRecordsList,
        ],
        () => buildRecords(data, filter, lists.recordsAfter, stableRecordsList, names()),
      );

      const hasExposures = overview.controls.exposures.length > 0;
      const resolvedExposureDestinations = hasExposures
        ? stabilizeExposureDestinations(
            overview.controls.exposures.map((exposure) => context.destination(exposure.target)),
          )
        : null;
      const destinations = sections.get(
        "destinations",
        [
          overview.controls.exposures,
          hasExposures ? overview.links : null,
          hasExposures ? stableEnvironments : null,
          resolvedExposureDestinations,
        ],
        () => buildDestinations(data, context, names()),
      );

      const imports = sections.get(
        "imports",
        [
          overview.environments,
          overview.controls.providerRoots,
          overview.links,
          overview.sharedProjects,
          data.importGrants,
          data.nextImportGrants,
          stableEnvironments,
          lists.importsAfter,
          stableImportsList,
        ],
        () => buildImports(data, context, lists.importsAfter, stableImportsList, names()),
      );

      const environments = sections.get(
        "environments",
        [
          overview.accountId,
          overview.revision,
          overview.readAt,
          overview.controls.capturePaused,
          overview.environments,
          overview.links,
          stableEnvironments,
          resolvedKnownProjects,
          stableChecks,
          stableFailed,
          stableOverviewLoadedAt,
          stableCheckedAt,
          context.formatTime,
        ],
        () => buildEnvironments(data, context, resolvedKnownProjects, names()),
      );

      const dayDream = sections.get(
        "dayDream",
        [
          overview.accountId,
          overview.controls.routine,
          overview.links,
          overview.environments,
          overview.passes,
          overview.runs,
          overview.readAt,
          overview.dueNow,
          overview.olderRunCount,
          overview.olderRunCountWithoutPass,
          stableEnvironments,
          stableChecks,
          stableFailed,
          context.formatTime,
          context.formatWhen,
          environments,
        ],
        () => buildDayDream(data, context, environments, names()),
      );

      const suppressionTitles = stabilizeSuppressionTitles(
        overview.suppressions.map((suppression) => {
          const body = data.records.find(
            (record) => record.recordId === suppression.record.recordId,
          )?.body;
          return body?._tag === "memory" ? body.claim : null;
        }),
      );
      const hasUnlabeledProjectDeletion = overview.deletions.some(
        (deletion) => deletion.label === undefined && deletion.scope._tag === "shared-project",
      );
      const historyThreadTargets: Array<ExposureTarget> = [];
      for (const deletion of overview.deletions) {
        if (deletion.label === undefined && deletion.scope._tag === "thread-history") {
          historyThreadTargets.push({
            _tag: "thread",
            environmentId: deletion.scope.environmentId,
            threadId: deletion.scope.threadId,
          });
        }
      }
      for (const exclusion of overview.excludedThreads ?? []) {
        historyThreadTargets.push({
          _tag: "thread",
          environmentId: exclusion.environmentId,
          threadId: exclusion.threadId,
        });
      }
      const hasHistoryThreadRefs = historyThreadTargets.length > 0;
      const resolvedHistoryDestinations = hasHistoryThreadRefs
        ? stabilizeHistoryDestinations(
            historyThreadTargets.map((target) => context.destination(target)),
          )
        : null;
      const history = sections.get(
        "history",
        [
          overview.suppressions,
          overview.deletions,
          overview.omitted?.deletions,
          overview.excludedThreads,
          overview.capabilities?.threadCaptureExclusion,
          suppressionTitles,
          hasUnlabeledProjectDeletion ? overview.sharedProjects : null,
          hasHistoryThreadRefs ? stableEnvironments : null,
          resolvedHistoryDestinations,
        ],
        () => buildHistory(data, names()),
      );

      if (
        previousPage !== null &&
        previousPage.summary === summary &&
        previousPage.attention === attention &&
        previousPage.records === records &&
        previousPage.projects === projects &&
        previousPage.destinations === destinations &&
        previousPage.imports === imports &&
        previousPage.dayDream === dayDream &&
        previousPage.environments === environments &&
        previousPage.history === history
      ) {
        return previousPage;
      }

      previousPage = {
        summary,
        attention,
        records,
        projects,
        destinations,
        imports,
        dayDream,
        environments,
        history,
      };
      return previousPage;
    },
    buildView(inputs: ViewInputs): PageModel {
      const page = this.build(inputs);
      const tabs = stabilizeTabs(buildViewTabs(inputs.data, inputs.context));
      const sameBody =
        previousViewModel !== null &&
        previousViewModel.tabs === tabs &&
        previousViewModel.body.view === inputs.view &&
        ((inputs.view === "overview" &&
          previousViewModel.body.view === "overview" &&
          previousViewModel.body.summary === page.summary &&
          previousViewModel.body.attention === page.attention &&
          previousViewModel.body.records === page.records) ||
          (inputs.view === "sources" &&
            previousViewModel.body.view === "sources" &&
            previousViewModel.body.projects === page.projects &&
            previousViewModel.body.imports === page.imports &&
            previousViewModel.body.dayDream === page.dayDream) ||
          (inputs.view === "devices" &&
            previousViewModel.body.view === "devices" &&
            previousViewModel.body.environments === page.environments &&
            previousViewModel.body.destinations === page.destinations &&
            previousViewModel.body.history === page.history));
      if (sameBody && previousViewModel !== null) return previousViewModel;
      let next: PageModel;
      switch (inputs.view) {
        case "overview":
          next = {
            tabs,
            body: {
              view: "overview",
              summary: page.summary,
              attention: page.attention,
              records: page.records,
            },
          };
          break;
        case "sources":
          next = {
            tabs,
            body: {
              view: "sources",
              projects: page.projects,
              imports: page.imports,
              dayDream: page.dayDream,
            },
          };
          break;
        case "devices":
          next = {
            tabs,
            body: {
              view: "devices",
              environments: page.environments,
              destinations: page.destinations,
              history: page.history,
            },
          };
          break;
        default: {
          const unhandled: never = inputs.view;
          return unhandled;
        }
      }
      previousViewModel = next;
      return next;
    },
    clear() {
      sections.clear();
      previousPage = null;
      previousViewModel = null;
    },
  };
}
