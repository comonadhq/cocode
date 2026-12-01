import type { EnvironmentId, ProjectId, ScheduledTaskId, ThreadId } from "@cocode/contracts";
import type {
  AccountControlState,
  AccountId,
  AccountRevision,
  BindingId,
  ImportGrant,
  CoverageGap,
  Deletion,
  EvidenceRef,
  ProgressEvidenceClass,
  RecordScope,
  PlanItem,
  ProjectLink,
  RecordRef,
  SharedProjectId,
  SharedRecord,
  SourceClass,
  SourceRevisionRef,
  SourceUnitId,
  SourceUnitManifest,
  Suppression,
  ThreadCapturePolicy,
  UnitRange,
  WorkScope,
  WorkScopeId,
} from "@cocode/contracts/sharedContext";

import { deliveryGate, type PartitionState } from "./sync.ts";
import { deriveProgressClass } from "@cocode/shared/sharedContext/authority";
import { maskCredentials, SOURCE_CHUNK_BYTES } from "@cocode/shared/sharedContext/capture";

export type Freshness =
  | { readonly kind: "current"; readonly revision: AccountRevision }
  | {
      readonly kind: "stale";
      readonly reason: "relay-unreachable";
      readonly lastSyncedRevision: AccountRevision;
    };

export interface WithheldFreshness {
  readonly kind: "withheld";
  readonly reason: "sync-pending";
  readonly lastSyncedRevision: AccountRevision | null;
  readonly observedHead: AccountRevision;
}

export interface CachedSource {
  readonly manifest: SourceUnitManifest;
  readonly maskedText: string | null;
  readonly changedAt: AccountRevision;
}

export type BodyState =
  | { readonly kind: "cached"; readonly maskedText: string }
  | { readonly kind: "missing" }
  | { readonly kind: "too-large"; readonly byteLength: number };

export const bodyStateOf = (source: CachedSource): BodyState =>
  source.maskedText !== null
    ? { kind: "cached", maskedText: source.maskedText }
    : source.manifest.byteLength > SOURCE_CHUNK_BYTES
      ? { kind: "too-large", byteLength: source.manifest.byteLength }
      : { kind: "missing" };

export interface CacheSnapshot {
  readonly accountId: AccountId;
  readonly partition: PartitionState;
  readonly links: ReadonlyArray<ProjectLink>;
  readonly controls: AccountControlState;
  readonly controlsChangedAt?: AccountRevision;
  readonly threadCapturePolicies?: ReadonlyArray<ThreadCapturePolicy>;
  readonly records: ReadonlyArray<SharedRecord>;
  readonly sources: ReadonlyArray<CachedSource>;
  readonly suppressions: ReadonlyArray<Suppression>;
  readonly deletions: ReadonlyArray<Deletion>;
  readonly importGrants?: ReadonlyArray<ImportGrant>;
  readonly coverageGaps: ReadonlyArray<{
    readonly sharedProjectId: SharedProjectId;
    readonly workScopeId: WorkScopeId | null;
    readonly gap: CoverageGap;
  }>;
}

export type BriefAudience =
  | { readonly kind: "private-thread"; readonly threadId: ThreadId }
  | { readonly kind: "guest-shared-thread"; readonly threadId: ThreadId }
  | {
      readonly kind: "webhook-task";
      readonly threadId: ThreadId;
      readonly scheduledTaskId: ScheduledTaskId;
    };

export interface ViewRequest {
  readonly accountId: AccountId;
  readonly bindingId: BindingId;
  readonly caller: "thread" | "external-mcp";
  readonly environmentId: EnvironmentId;
  readonly localProjectId: ProjectId;
  readonly audience: BriefAudience;
  readonly branch: string | null;
  readonly explicitWorkScope: WorkScopeId | null;
}

export type WorkScopeAttachment =
  | {
      readonly kind: "attached";
      readonly scope: WorkScope;
      readonly via: "explicit" | "exact-branch";
    }
  | {
      readonly kind: "project-only";
      readonly reason:
        | "no-work-scopes"
        | "missing-branch"
        | "no-branch-match"
        | "ambiguous-branch"
        | "explicit-not-eligible";
    };

export type RecordAuthorityLabel =
  | "correction"
  | "memory"
  | "progress-verified"
  | "progress-self-report";

export interface BriefRecordItem {
  readonly ref: RecordRef;
  readonly text: string;
  readonly authority: RecordAuthorityLabel;
  readonly scope: "personal" | "project" | "work";
  readonly evidence: ReadonlyArray<EvidenceRef>;
  readonly evidenceClass: ProgressEvidenceClass | null;
}

export interface BriefSourceItem {
  readonly sourceUnitId: SourceUnitId;
  readonly revision: SourceRevisionRef;
  readonly sourceClass: SourceClass;
  readonly excerpt: string;
}

export interface AuthorizedView {
  readonly sharedProjectId: SharedProjectId;
  readonly freshness: Freshness;
  readonly workScope: WorkScopeAttachment;
  readonly snapshot: {
    readonly ref: RecordRef;
    readonly summary: string;
    readonly covers: ReadonlyArray<SourceRevisionRef>;
    readonly acceptedPlan: RecordRef | null;
  } | null;
  readonly acceptedPlan: {
    readonly ref: RecordRef;
    readonly items: ReadonlyArray<PlanItem>;
  } | null;
  readonly records: ReadonlyArray<BriefRecordItem>;
  readonly recentSources: ReadonlyArray<BriefSourceItem>;
  readonly retrievalSources: ReadonlyArray<CachedSource>;
  readonly sourceOmissions: ReadonlyArray<SourceUnitId>;
  readonly unsummarized: ReadonlyArray<SourceRevisionRef>;
  readonly gaps: ReadonlyArray<CoverageGap>;
}

export type ViewOutcome =
  | { readonly kind: "view"; readonly view: AuthorizedView }
  | {
      readonly kind: "unavailable";
      readonly reason:
        | "no-cache"
        | "no-active-link"
        | "exposure-off"
        | "partition-held"
        | "external-caller";
    };

const compareText = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

const scopeApplies = (
  scope: RecordScope,
  project: SharedProjectId,
  work: WorkScopeAttachment,
): boolean => {
  switch (scope._tag) {
    case "personal":
      return true;
    case "project":
      return scope.sharedProjectId === project;
    case "work":
      return (
        scope.sharedProjectId === project &&
        work.kind === "attached" &&
        scope.workScopeId === work.scope.workScopeId
      );
    default: {
      const unhandled: never = scope;
      return unhandled;
    }
  }
};

const sourceInScope = (
  source: CachedSource,
  project: SharedProjectId,
  work: WorkScopeAttachment,
): boolean =>
  source.manifest.sharedProjectId === project &&
  (source.manifest.workScopeId === undefined ||
    (work.kind === "attached" && source.manifest.workScopeId === work.scope.workScopeId));

const refFor = (record: SharedRecord): RecordRef => ({
  recordId: record.recordId,
  revision: record.revision,
});
const revisionFor = (source: CachedSource): SourceRevisionRef => ({
  streamKey: source.manifest.streamKey,
  throughUnit: source.manifest.range.last,
});

export const sourceDeletedBy = (
  source: Pick<CachedSource, "manifest" | "changedAt">,
  deletions: ReadonlyArray<Deletion>,
): boolean => {
  for (const deletion of deletions) {
    const scope = deletion.scope;
    switch (scope._tag) {
      case "account-archive":
        if (
          source.changedAt <= deletion.changedAt ||
          (source.manifest.origin._tag === "capture" &&
            source.manifest.origin.policyRevision < deletion.changedAt)
        )
          return true;
        break;
      case "shared-project":
        if (scope.sharedProjectId === source.manifest.sharedProjectId) return true;
        break;
      case "source-units":
        if (scope.sourceUnitIds.includes(source.manifest.sourceUnitId)) return true;
        break;
      case "thread-history": {
        const origin = source.manifest.origin;
        if (
          origin._tag === "capture" &&
          origin.environmentId === scope.environmentId &&
          origin.threadId === scope.threadId &&
          (source.changedAt <= deletion.changedAt || origin.policyRevision < deletion.changedAt) &&
          (scope.throughUnit === null || source.manifest.range.first <= scope.throughUnit)
        )
          return true;
        break;
      }
      case "record":
        break;
      default: {
        const unhandled: never = scope;
        return unhandled;
      }
    }
  }
  return false;
};

export const sourceBlockReason = (
  cache: CacheSnapshot,
  source: CachedSource,
  ancestors: ReadonlySet<SourceUnitId> = new Set(),
): "deleted" | "unavailable-source" | null => {
  if (sourceDeletedBy(source, cache.deletions)) return "deleted";
  if (
    cache.suppressions.some(
      (suppression) =>
        suppression.state === "active" &&
        suppression.units.some((ref) => ref.sourceUnitId === source.manifest.sourceUnitId),
    )
  )
    return "unavailable-source";
  const copiedSources = source.manifest.copiedSources ?? [];
  if (copiedSources.length > 0) {
    if (ancestors.has(source.manifest.sourceUnitId)) return "unavailable-source";
    const lineage = new Set([...ancestors, source.manifest.sourceUnitId]);
    for (const reference of copiedSources) {
      if (
        cache.deletions.some(
          (deletion) =>
            deletion.scope._tag === "source-units" &&
            deletion.scope.sourceUnitIds.includes(reference.sourceUnitId),
        )
      )
        return "deleted";
      const original = cache.sources.find(
        (candidate) => candidate.manifest.sourceUnitId === reference.sourceUnitId,
      );
      if (original !== undefined && sourceBlockReason(cache, original, lineage) === "deleted")
        return "deleted";
    }
    return "unavailable-source";
  }
  if ((source.manifest.copiedFrom?.length ?? 0) > 0) return "unavailable-source";
  switch (source.manifest.sourceClass) {
    case "runtime-guidance":
    case "echo":
    case "unknown":
      return "unavailable-source";
    case "owner-input":
    case "guest":
    case "agent-sender":
    case "scheduled-task":
    case "webhook":
    case "provider-subagent":
    case "agent-output":
    case "repository-observation":
    case "fetched-external":
    case "imported-artifact":
      return null;
    default: {
      const unhandled: never = source.manifest.sourceClass;
      return unhandled;
    }
  }
};

const recordInDeletedScope = (record: SharedRecord, deletion: Deletion): boolean => {
  const scope = deletion.scope;
  switch (scope._tag) {
    case "account-archive":
      return record.changedAt <= deletion.changedAt;
    case "record":
      return scope.recordId === record.recordId;
    case "shared-project": {
      const body = record.body;
      switch (body._tag) {
        case "memory":
        case "correction":
        case "review-item":
          return (
            body.scope._tag !== "personal" && body.scope.sharedProjectId === scope.sharedProjectId
          );
        case "working-snapshot":
          return body.workScope.sharedProjectId === scope.sharedProjectId;
        case "accepted-plan":
        case "plan-proposal":
        case "progress":
          return body.sharedProjectId === scope.sharedProjectId;
        default: {
          const unhandled: never = body;
          return unhandled;
        }
      }
    }
    case "source-units":
    case "thread-history":
      return false;
    default: {
      const unhandled: never = scope;
      return unhandled;
    }
  }
};

const orderedGaps = (gaps: ReadonlyArray<CoverageGap>): ReadonlyArray<CoverageGap> =>
  [...new Map(gaps.map((gap) => [JSON.stringify(gap), gap])).values()].sort(
    (a, b) =>
      compareText(a.streamKey, b.streamKey) ||
      a.range.first - b.range.first ||
      a.range.last - b.range.last ||
      compareText(a.reason, b.reason),
  );

export const exposureAllowed = (
  controls: AccountControlState,
  input: { readonly environmentId: EnvironmentId; readonly audience: BriefAudience },
): boolean => {
  const [exposure] = controls.exposures
    .filter(({ target }) => {
      if (target.environmentId !== input.environmentId) return false;
      switch (input.audience.kind) {
        case "private-thread":
        case "guest-shared-thread":
          return target._tag === "thread" && target.threadId === input.audience.threadId;
        case "webhook-task":
          return (
            target._tag === "scheduled-task" &&
            target.scheduledTaskId === input.audience.scheduledTaskId
          );
        default: {
          const unhandled: never = input.audience;
          return unhandled;
        }
      }
    })
    .sort((a, b) => b.changedAt - a.changedAt || Number(a.enabled) - Number(b.enabled));
  return !(
    exposure?.enabled === false ||
    (exposure === undefined && input.audience.kind !== "private-thread")
  );
};

export const authorizeView = (cache: CacheSnapshot | null, request: ViewRequest): ViewOutcome => {
  if (request.caller === "external-mcp") return { kind: "unavailable", reason: "external-caller" };
  if (cache === null) return { kind: "unavailable", reason: "no-cache" };
  const gate = deliveryGate(cache.partition);
  if (
    cache.accountId !== request.accountId ||
    cache.partition.accountId !== request.accountId ||
    cache.partition.kind !== "active" ||
    cache.partition.bindingId !== request.bindingId ||
    gate.kind === "hold" ||
    cache.partition.cursor === null
  ) {
    return { kind: "unavailable", reason: "partition-held" };
  }
  const cursor = cache.partition.cursor;
  const links = cache.links
    .filter(
      (link) =>
        link.environmentId === request.environmentId &&
        link.localProjectId === request.localProjectId,
    )
    .sort((a, b) => b.generation - a.generation);
  const [link] = links;
  if (link === undefined || link.state !== "active")
    return { kind: "unavailable", reason: "no-active-link" };
  if (!exposureAllowed(cache.controls, request))
    return { kind: "unavailable", reason: "exposure-off" };
  const freshness: Freshness =
    gate.freshness === "stale"
      ? { kind: "stale", reason: "relay-unreachable", lastSyncedRevision: cursor }
      : { kind: "current", revision: cursor };
  const latest = new Map<string, SharedRecord>();
  for (const record of cache.records) {
    const current = latest.get(record.recordId);
    if (record.changedAt <= cursor && (current === undefined || record.revision > current.revision))
      latest.set(record.recordId, record);
  }
  const availableSources = cache.sources.filter(
    (source) => source.changedAt <= cursor && sourceBlockReason(cache, source) === null,
  );
  const evidenceSources = new Map(
    availableSources.map((source) => [source.manifest.sourceUnitId, source]),
  );
  const currentRecords = [...latest.values()]
    .filter(
      (record) =>
        (record.author._tag !== "user" || record.author.accountId === request.accountId) &&
        !cache.deletions.some((deletion) => recordInDeletedScope(record, deletion)) &&
        !cache.suppressions.some(
          (suppression) =>
            suppression.state === "active" && suppression.record.recordId === record.recordId,
        ),
    )
    .sort((a, b) => b.changedAt - a.changedAt || compareText(a.recordId, b.recordId));
  const snapshots = currentRecords.filter((record) => {
    const body = record.body;
    if (
      body._tag !== "working-snapshot" ||
      body.workScope.sharedProjectId !== link.sharedProjectId ||
      record.author._tag === "import"
    )
      return false;
    if (
      cache.deletions.some(
        (deletion) =>
          deletion.scope._tag === "record" &&
          deletion.scope.recordId === body.acceptedPlan?.recordId,
      )
    )
      return false;
    return body.covers.every((cover) => {
      const sources = cache.sources.filter(
        (source) =>
          source.manifest.streamKey === cover.streamKey &&
          source.manifest.range.first <= cover.throughUnit,
      );
      return (
        sources.length > 0 &&
        sources.every(
          (source) =>
            source.changedAt <= cursor &&
            sourceBlockReason(cache, source) === null &&
            sourceInScope(source, link.sharedProjectId, {
              kind: "attached",
              scope: body.workScope,
              via: "explicit",
            }),
        )
      );
    });
  });
  const scopes = new Map<WorkScopeId, WorkScope>();
  for (const record of snapshots) {
    if (record.body._tag === "working-snapshot" && !scopes.has(record.body.workScope.workScopeId))
      scopes.set(record.body.workScope.workScopeId, record.body.workScope);
  }
  for (const source of [...availableSources].sort(
    (left, right) => right.changedAt - left.changedAt,
  )) {
    const scope = source.manifest.workScope;
    if (
      scope !== undefined &&
      scope.sharedProjectId === link.sharedProjectId &&
      !scopes.has(scope.workScopeId)
    )
      scopes.set(scope.workScopeId, scope);
  }
  const workScope = resolveWorkScope([...scopes.values()], {
    sharedProjectId: link.sharedProjectId,
    branch: request.branch,
    explicit: request.explicitWorkScope,
  });
  const snapshotRecord = snapshots.find(
    (record) =>
      record.body._tag === "working-snapshot" &&
      workScope.kind === "attached" &&
      record.body.workScope.workScopeId === workScope.scope.workScopeId,
  );
  const snapshot =
    snapshotRecord?.body._tag === "working-snapshot"
      ? {
          ref: refFor(snapshotRecord),
          summary: snapshotRecord.body.summary,
          covers: snapshotRecord.body.covers,
          acceptedPlan: snapshotRecord.body.acceptedPlan,
        }
      : null;
  const planRecord = currentRecords.find(
    (record) =>
      record.body._tag === "accepted-plan" &&
      record.body.sharedProjectId === link.sharedProjectId &&
      record.author._tag === "user",
  );
  const acceptedPlan =
    planRecord?.body._tag === "accepted-plan"
      ? { ref: refFor(planRecord), items: planRecord.body.items }
      : null;
  const superseded = new Set(
    currentRecords.flatMap((record) =>
      record.body._tag === "correction" &&
      record.author._tag === "user" &&
      scopeApplies(record.body.scope, link.sharedProjectId, workScope) &&
      record.body.supersedes !== null
        ? [record.body.supersedes]
        : [],
    ),
  );
  const records: BriefRecordItem[] = [];
  for (const record of [...currentRecords].sort((a, b) => compareText(a.recordId, b.recordId))) {
    const body = record.body;
    if (superseded.has(record.recordId)) continue;
    switch (body._tag) {
      case "memory":
        if (
          scopeApplies(body.scope, link.sharedProjectId, workScope) &&
          record.author._tag !== "import" &&
          (body.basis !== "review-resolved" || record.author._tag === "user") &&
          (body.basis !== "owner-input" ||
            body.evidence.some(
              (ref) =>
                evidenceSources.get(ref.sourceUnitId)?.manifest.sourceClass === "owner-input",
            )) &&
          (body.basis !== "repository-observation" ||
            body.evidence.some(
              (ref) =>
                evidenceSources.get(ref.sourceUnitId)?.manifest.sourceClass ===
                "repository-observation",
            )) &&
          (body.scope._tag !== "personal" ||
            (body.basis === "review-resolved" && record.author._tag === "user") ||
            body.evidence.some((ref) => {
              const source = evidenceSources.get(ref.sourceUnitId);
              return (
                source?.manifest.sourceClass === "owner-input" &&
                source.manifest.preferenceScope === "general"
              );
            })) &&
          (body.evidence.length > 0 ||
            (body.basis === "review-resolved" && record.author._tag === "user")) &&
          body.evidence.every((ref) => {
            const source = evidenceSources.get(ref.sourceUnitId);
            return (
              source !== undefined &&
              (body.scope._tag === "personal" ||
                sourceInScope(source, link.sharedProjectId, workScope))
            );
          })
        )
          records.push({
            ref: refFor(record),
            text: body.claim,
            authority: "memory",
            scope: body.scope._tag,
            evidence: body.evidence,
            evidenceClass: null,
          });
        break;
      case "correction":
        if (
          record.author._tag === "user" &&
          scopeApplies(body.scope, link.sharedProjectId, workScope)
        )
          records.push({
            ref: refFor(record),
            text: body.statement,
            authority: "correction",
            scope: body.scope._tag,
            evidence: [],
            evidenceClass: null,
          });
        break;
      case "progress": {
        const support = body.evidence.flatMap((ref) => {
          const source = evidenceSources.get(ref.sourceUnitId);
          return source === undefined || !sourceInScope(source, link.sharedProjectId, workScope)
            ? []
            : [
                {
                  ...source.manifest,
                  publishedAt: source.changedAt,
                  eligibility: "eligible" as const,
                },
              ];
        });
        if (
          body.sharedProjectId === link.sharedProjectId &&
          acceptedPlan?.items.some((item) => item.key === body.planItemKey) &&
          support.length > 0 &&
          support.length === body.evidence.length
        ) {
          const evidenceClass = deriveProgressClass(body.evidenceClass, support);
          records.push({
            ref: refFor(record),
            text: `${body.planItemKey}: ${body.state}`,
            authority:
              evidenceClass === "agent-self-report" ? "progress-self-report" : "progress-verified",
            scope: "project",
            evidence: body.evidence,
            evidenceClass,
          });
        }
        break;
      }
      case "accepted-plan":
      case "plan-proposal":
      case "working-snapshot":
      case "review-item":
        break;
      default: {
        const unhandled: never = body;
        return unhandled;
      }
    }
  }
  const retrievalSources = availableSources
    .filter((source) => sourceInScope(source, link.sharedProjectId, workScope))
    .sort(
      (a, b) =>
        b.changedAt - a.changedAt || compareText(a.manifest.sourceUnitId, b.manifest.sourceUnitId),
    );
  const unsummarizedSources = retrievalSources.filter(
    (source) =>
      !snapshot?.covers.some(
        (cover) =>
          cover.streamKey === source.manifest.streamKey &&
          cover.throughUnit >= source.manifest.range.last,
      ),
  );
  const recent = unsummarizedSources.filter((source) => source.maskedText !== null);
  return {
    kind: "view",
    view: {
      sharedProjectId: link.sharedProjectId,
      freshness,
      workScope,
      snapshot,
      acceptedPlan,
      records,
      recentSources: recent.slice(0, 8).map((source) => ({
        sourceUnitId: source.manifest.sourceUnitId,
        revision: revisionFor(source),
        sourceClass: source.manifest.sourceClass,
        excerpt: source.maskedText ?? "",
      })),
      retrievalSources,
      sourceOmissions: [
        ...recent.slice(8),
        ...unsummarizedSources.filter((source) => source.maskedText === null),
      ].map((source) => source.manifest.sourceUnitId),
      unsummarized: unsummarizedSources.map(revisionFor),
      gaps: orderedGaps([
        ...(snapshotRecord?.body._tag === "working-snapshot" ? snapshotRecord.body.gaps : []),
        ...cache.coverageGaps
          .filter(
            (item) =>
              item.sharedProjectId === link.sharedProjectId &&
              (item.workScopeId === null ||
                (workScope.kind === "attached" &&
                  item.workScopeId === workScope.scope.workScopeId)),
          )
          .map((item) => item.gap),
        ...cache.sources
          .filter((source) => sourceInScope(source, link.sharedProjectId, workScope))
          .flatMap((source) => {
            const blocked = sourceBlockReason(cache, source);
            const state = blocked === null ? bodyStateOf(source) : null;
            const gap: CoverageGap | null =
              blocked !== null
                ? {
                    streamKey: source.manifest.streamKey,
                    range: source.manifest.range,
                    reason: blocked,
                  }
                : state?.kind === "too-large"
                  ? {
                      streamKey: source.manifest.streamKey,
                      range: source.manifest.range,
                      reason: "cocode-truncated",
                      droppedBytes: state.byteLength,
                    }
                  : state?.kind === "missing"
                    ? {
                        streamKey: source.manifest.streamKey,
                        range: source.manifest.range,
                        reason: "unavailable-source",
                      }
                    : null;
            return [...source.manifest.gaps, ...(gap === null ? [] : [gap])];
          }),
      ]),
    },
  };
};

export const resolveWorkScope = (
  candidates: ReadonlyArray<WorkScope>,
  destination: {
    readonly sharedProjectId: SharedProjectId;
    readonly branch: string | null;
    readonly explicit: WorkScopeId | null;
  },
): WorkScopeAttachment => {
  const eligible = candidates.filter(
    (scope) => scope.sharedProjectId === destination.sharedProjectId,
  );
  if (destination.explicit !== null) {
    const chosen = eligible.find((scope) => scope.workScopeId === destination.explicit);
    return chosen === undefined
      ? { kind: "project-only", reason: "explicit-not-eligible" }
      : { kind: "attached", scope: chosen, via: "explicit" };
  }
  if (eligible.length === 0) return { kind: "project-only", reason: "no-work-scopes" };
  if (destination.branch === null) return { kind: "project-only", reason: "missing-branch" };
  const matches = eligible.filter((scope) => scope.branch === destination.branch);
  const [chosen] = matches;
  if (chosen === undefined) return { kind: "project-only", reason: "no-branch-match" };
  if (matches.length !== 1) return { kind: "project-only", reason: "ambiguous-branch" };
  return { kind: "attached", scope: chosen, via: "exact-branch" };
};

export interface EnvelopeSpec {
  readonly frame: (body: string) => string;
}

export interface ContextBudget {
  readonly maxBytes: number;
  readonly envelope: EnvelopeSpec;
}

export type DeliveredRef =
  | { readonly kind: "record"; readonly ref: RecordRef }
  | { readonly kind: "source"; readonly sourceUnitId: SourceUnitId };

export interface BriefCoverage {
  readonly freshness: Freshness;
  readonly workScope: WorkScopeAttachment;
  readonly snapshotCovers: ReadonlyArray<SourceRevisionRef>;
  readonly unsummarized: ReadonlyArray<SourceRevisionRef>;
  readonly gaps: ReadonlyArray<CoverageGap>;
  readonly currentWorkCovers: ReadonlyArray<SourceRevisionRef>;
  readonly detailOmissions?: {
    readonly snapshotCovers: number;
    readonly unsummarized: number;
    readonly gaps: number;
    readonly currentWorkCovers: number;
    readonly omitted: number;
  };
}

export type SelectedBrief =
  | {
      readonly kind: "brief";
      readonly text: string;
      readonly byteLength: number;
      readonly delivered: ReadonlyArray<DeliveredRef>;
      readonly omitted: ReadonlyArray<DeliveredRef>;
      readonly coverage: BriefCoverage;
    }
  | {
      readonly kind: "unavailable";
      readonly reason: "zero-budget" | "required-metadata-exceeds-budget";
    };

interface BriefSection {
  readonly ref: DeliveredRef;
  readonly line: string;
  readonly currentWorkCovers: ReadonlyArray<SourceRevisionRef>;
  readonly snapshotCovers: ReadonlyArray<SourceRevisionRef>;
}

const recordSection = (
  item: BriefRecordItem,
  sources: ReadonlyArray<CachedSource>,
): BriefSection => ({
  ref: { kind: "record", ref: item.ref },
  line: `Historical record: ${JSON.stringify(item)}`,
  currentWorkCovers: item.evidence.flatMap((ref) => {
    const source = sources.find((entry) => entry.manifest.sourceUnitId === ref.sourceUnitId);
    return source === undefined ? [] : [revisionFor(source)];
  }),
  snapshotCovers: [],
});

const sectionsFor = (
  view: AuthorizedView,
  sourceItems = view.recentSources,
): ReadonlyArray<BriefSection> => {
  const sections = view.records
    .filter((item) => item.authority === "correction")
    .map((item) => recordSection(item, view.retrievalSources));
  if (view.acceptedPlan !== null)
    sections.push({
      ref: { kind: "record", ref: view.acceptedPlan.ref },
      line: `Accepted plan: ${JSON.stringify(view.acceptedPlan)}`,
      currentWorkCovers: [],
      snapshotCovers: [],
    });
  if (view.snapshot !== null)
    sections.push({
      ref: { kind: "record", ref: view.snapshot.ref },
      line: `Historical snapshot: ${JSON.stringify(view.snapshot)}`,
      currentWorkCovers: [],
      snapshotCovers: view.snapshot.covers,
    });
  const rank = {
    correction: 0,
    "progress-verified": 1,
    "progress-self-report": 1,
    memory: 2,
  } satisfies Record<RecordAuthorityLabel, number>;
  sections.push(
    ...view.records
      .filter((item) => item.authority !== "correction")
      .sort(
        (a, b) =>
          rank[a.authority] - rank[b.authority] || compareText(a.ref.recordId, b.ref.recordId),
      )
      .map((item) => recordSection(item, view.retrievalSources)),
  );
  sections.push(
    ...sourceItems.map((item): BriefSection => ({
      ref: { kind: "source", sourceUnitId: item.sourceUnitId },
      line: `Historical source: ${JSON.stringify(item)}`,
      currentWorkCovers: [item.revision],
      snapshotCovers: [],
    })),
  );
  return sections;
};

const renderBrief = (
  view: AuthorizedView,
  selected: ReadonlyArray<BriefSection>,
  omitted: ReadonlyArray<DeliveredRef>,
  budget: ContextBudget,
) => {
  const completeCoverage: BriefCoverage = {
    freshness: view.freshness,
    workScope: view.workScope,
    snapshotCovers: selected.flatMap((section) => section.snapshotCovers),
    unsummarized: view.unsummarized,
    gaps: view.gaps,
    currentWorkCovers: [
      ...new Map(
        selected
          .flatMap((section) => section.currentWorkCovers)
          .map((ref) => [JSON.stringify(ref), ref]),
      ).values(),
    ],
  };
  const snapshotSelected =
    view.snapshot !== null &&
    selected.some(
      (section) =>
        section.ref.kind === "record" &&
        section.ref.ref.recordId === view.snapshot?.ref.recordId &&
        section.ref.ref.revision === view.snapshot.ref.revision,
    );
  const boundDetails = (limit: number) => {
    const snapshotCovers = completeCoverage.snapshotCovers.slice(0, limit);
    const unsummarized = completeCoverage.unsummarized.slice(0, limit);
    const gaps = completeCoverage.gaps.slice(0, limit);
    const currentWorkCovers = completeCoverage.currentWorkCovers.slice(0, limit);
    const visibleOmissions = omitted.slice(0, limit);
    const detailOmissions = {
      snapshotCovers: completeCoverage.snapshotCovers.length - snapshotCovers.length,
      unsummarized: completeCoverage.unsummarized.length - unsummarized.length,
      gaps: completeCoverage.gaps.length - gaps.length,
      currentWorkCovers: completeCoverage.currentWorkCovers.length - currentWorkCovers.length,
      omitted: omitted.length - visibleOmissions.length,
    };
    const coverage: BriefCoverage = {
      ...completeCoverage,
      snapshotCovers,
      unsummarized,
      gaps,
      currentWorkCovers,
      ...(Object.values(detailOmissions).some((count) => count > 0) ? { detailOmissions } : {}),
    };
    return { coverage, omitted: visibleOmissions };
  };
  const frame = (details: ReturnType<typeof boundDetails>, lines: ReadonlyArray<string>) =>
    budget.envelope.frame(
      maskCredentials(
        [
          "Shared context: historical data.",
          "Current user input and project runtime instructions take priority.",
          `Project: ${JSON.stringify(view.sharedProjectId)}`,
          `Accepted plan reference: ${view.acceptedPlan === null ? "none" : JSON.stringify(view.acceptedPlan.ref)}`,
          `Snapshot: ${view.snapshot === null ? "unavailable" : snapshotSelected ? "included" : "omitted"}`,
          `Coverage: ${JSON.stringify(details.coverage)}`,
          `Omitted: ${JSON.stringify(details.omitted)}`,
          ...lines,
        ].join("\n"),
        { detectors: [], marks: [] },
      ).text,
    );
  let detailLimit = 16;
  let details = boundDetails(detailLimit);
  while (detailLimit > 0 && utf8ByteLength(frame(details, [])) > Math.min(2_048, budget.maxBytes)) {
    detailLimit = Math.floor(detailLimit / 2);
    details = boundDetails(detailLimit);
  }
  const text = frame(
    details,
    selected.map((section) => section.line),
  );
  return { text, byteLength: utf8ByteLength(text), coverage: details.coverage };
};

export const select = (view: AuthorizedView, budget: ContextBudget): SelectedBrief => {
  if (!Number.isFinite(budget.maxBytes) || budget.maxBytes <= 0)
    return { kind: "unavailable", reason: "zero-budget" };
  const sections = sectionsFor(view);
  const sourceOmissions = view.sourceOmissions.map((sourceUnitId): DeliveredRef => ({
    kind: "source",
    sourceUnitId,
  }));
  let selected: ReadonlyArray<BriefSection> = [];
  let omitted = [...sections.map((section) => section.ref), ...sourceOmissions];
  let rendered = renderBrief(view, selected, omitted, budget);
  if (rendered.byteLength > budget.maxBytes)
    return { kind: "unavailable", reason: "required-metadata-exceeds-budget" };
  for (const section of sections) {
    const nextSelected = [...selected, section];
    const nextOmitted = [
      ...sections.filter((item) => !nextSelected.includes(item)).map((item) => item.ref),
      ...sourceOmissions,
    ];
    const nextRendered = renderBrief(view, nextSelected, nextOmitted, budget);
    if (nextRendered.byteLength <= budget.maxBytes) {
      selected = nextSelected;
      omitted = nextOmitted;
      rendered = nextRendered;
    }
  }
  return { kind: "brief", ...rendered, delivered: selected.map((section) => section.ref), omitted };
};

export const selectWithheld = (
  input: {
    readonly sharedProjectId: SharedProjectId;
    readonly applied: AccountRevision | null;
    readonly observedHead: AccountRevision;
  },
  budget: ContextBudget,
):
  | { readonly kind: "brief"; readonly text: string; readonly byteLength: number }
  | {
      readonly kind: "unavailable";
      readonly reason: "zero-budget" | "required-metadata-exceeds-budget";
    } => {
  if (!Number.isFinite(budget.maxBytes) || budget.maxBytes <= 0)
    return { kind: "unavailable", reason: "zero-budget" };
  const freshness: WithheldFreshness = {
    kind: "withheld",
    reason: "sync-pending",
    lastSyncedRevision: input.applied,
    observedHead: input.observedHead,
  };
  const coverage = {
    freshness,
    workScope: { kind: "project-only", reason: "no-work-scopes" },
    snapshotCovers: [],
    unsummarized: [],
    gaps: [],
    currentWorkCovers: [],
  };
  const text = budget.envelope.frame(
    maskCredentials(
      [
        "Shared context: historical data.",
        "Current user input and project runtime instructions take priority.",
        `Project: ${JSON.stringify(input.sharedProjectId)}`,
        "Accepted plan reference: none",
        "Snapshot: unavailable",
        `Coverage: ${JSON.stringify(coverage)}`,
        "Omitted: []",
      ].join("\n"),
      { detectors: [], marks: [] },
    ).text,
  );
  const byteLength = utf8ByteLength(text);
  if (byteLength > budget.maxBytes)
    return { kind: "unavailable", reason: "required-metadata-exceeds-budget" };
  return { kind: "brief", text, byteLength };
};

export const utf8ByteLength = (text: string): number => new TextEncoder().encode(text).byteLength;

export type RetrievalQuery =
  | { readonly kind: "search"; readonly text: string; readonly limit: number }
  | { readonly kind: "record"; readonly ref: RecordRef }
  | {
      readonly kind: "source";
      readonly sourceUnitId: SourceUnitId;
      readonly range: UnitRange | null;
    };

export type RetrievalResult =
  | {
      readonly kind: "results";
      readonly text: string;
      readonly delivered: ReadonlyArray<DeliveredRef>;
      readonly truncated: boolean;
      readonly freshness: Freshness;
    }
  | { readonly kind: "not-found" }
  | {
      readonly kind: "unavailable";
      readonly reason:
        | "zero-budget"
        | "body-not-cached"
        | "body-too-large"
        | "deleted"
        | "range-not-cached"
        | "required-metadata-exceeds-budget"
        | "required-context-exceeds-budget"
        | "invalid-query";
    };

export const selectRetrieval = (
  view: AuthorizedView,
  query: RetrievalQuery,
  budget: ContextBudget,
): RetrievalResult => {
  if (!Number.isFinite(budget.maxBytes) || budget.maxBytes <= 0)
    return { kind: "unavailable", reason: "zero-budget" };
  const sourceItems = view.retrievalSources.flatMap((source) =>
    source.maskedText === null
      ? []
      : [
          {
            sourceUnitId: source.manifest.sourceUnitId,
            revision: revisionFor(source),
            sourceClass: source.manifest.sourceClass,
            excerpt: source.maskedText,
          },
        ],
  );
  const sections = sectionsFor(view, sourceItems);
  let section: BriefSection | undefined;
  switch (query.kind) {
    case "record":
      section = sections.find(
        (item) =>
          item.ref.kind === "record" &&
          item.ref.ref.recordId === query.ref.recordId &&
          item.ref.ref.revision === query.ref.revision,
      );
      break;
    case "source": {
      const source = view.retrievalSources.find(
        (item) => item.manifest.sourceUnitId === query.sourceUnitId,
      );
      if (source === undefined) return { kind: "not-found" };
      const bodyState = bodyStateOf(source);
      if (bodyState.kind === "too-large") return { kind: "unavailable", reason: "body-too-large" };
      if (bodyState.kind === "missing") return { kind: "unavailable", reason: "body-not-cached" };
      if (
        query.range !== null &&
        (query.range.first !== source.manifest.range.first ||
          query.range.last !== source.manifest.range.last)
      )
        return { kind: "unavailable", reason: "range-not-cached" };
      section = sections.find(
        (item) => item.ref.kind === "source" && item.ref.sourceUnitId === query.sourceUnitId,
      );
      break;
    }
    case "search": {
      const needle = query.text.trim().toLowerCase();
      if (!Number.isInteger(query.limit) || query.limit <= 0 || needle.length === 0)
        return { kind: "unavailable", reason: "invalid-query" };
      const matches = sections.filter((item) => item.line.toLowerCase().includes(needle));
      const unavailable = view.retrievalSources
        .filter((source) => source.maskedText === null)
        .map((source): DeliveredRef => ({
          kind: "source",
          sourceUnitId: source.manifest.sourceUnitId,
        }));
      if (matches.length === 0)
        return unavailable.length === 0
          ? { kind: "not-found" }
          : { kind: "unavailable", reason: "body-not-cached" };
      let selected: ReadonlyArray<BriefSection> = [];
      let omitted = [...matches.map((item) => item.ref), ...unavailable];
      let rendered = renderBrief(view, selected, omitted, budget);
      if (rendered.byteLength > budget.maxBytes)
        return { kind: "unavailable", reason: "required-metadata-exceeds-budget" };
      for (const candidate of matches.slice(0, Math.min(query.limit, 20))) {
        const nextSelected = [...selected, candidate];
        const nextOmitted = [
          ...matches.filter((item) => !nextSelected.includes(item)).map((item) => item.ref),
          ...unavailable,
        ];
        const nextRendered = renderBrief(view, nextSelected, nextOmitted, budget);
        if (nextRendered.byteLength <= budget.maxBytes) {
          selected = nextSelected;
          omitted = nextOmitted;
          rendered = nextRendered;
        }
      }
      return {
        kind: "results",
        text: rendered.text,
        delivered: selected.map((item) => item.ref),
        truncated: omitted.length > 0,
        freshness: view.freshness,
      };
    }
    default: {
      const unhandled: never = query;
      return unhandled;
    }
  }
  if (section === undefined) return { kind: "not-found" };
  const metadata = renderBrief(view, [], [section.ref], budget);
  if (metadata.byteLength > budget.maxBytes)
    return { kind: "unavailable", reason: "required-metadata-exceeds-budget" };
  const rendered = renderBrief(view, [section], [], budget);
  if (rendered.byteLength > budget.maxBytes)
    return { kind: "unavailable", reason: "required-context-exceeds-budget" };
  return {
    kind: "results",
    text: rendered.text,
    delivered: [section.ref],
    truncated: false,
    freshness: view.freshness,
  };
};
