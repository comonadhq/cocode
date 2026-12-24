import type {
  EnvironmentId,
  ProjectId,
  ScheduledTaskId,
  ThreadId,
} from "@cocode/contracts/baseSchemas";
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
  readonly defaultBranch?: string | null;
  readonly explicitWorkScope: WorkScopeId | null;
}

export type ProjectOnlyReason =
  | "no-work-scopes"
  | "missing-branch"
  | "shared-branch"
  | "no-branch-match"
  | "ambiguous-branch"
  | "explicit-not-eligible";

export type TopicAttachment =
  | {
      readonly kind: "attached";
      readonly scope: WorkScope;
      readonly via: "explicit" | "same-thread" | "exact-branch";
    }
  | {
      readonly kind: "project-only";
      readonly reason: ProjectOnlyReason;
    };

export type WorkScopeAttachment = TopicAttachment;

export interface TopicRequest {
  readonly sharedProjectId?: SharedProjectId;
  readonly explicit: WorkScopeId | null;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly branch: string | null;
  readonly defaultBranch: string | null;
  readonly scopes: ReadonlyArray<WorkScope>;
}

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
  const workScope = resolveTopic({
    sharedProjectId: link.sharedProjectId,
    explicit: request.explicitWorkScope,
    environmentId: request.environmentId,
    threadId: request.audience.threadId,
    branch: request.branch,
    defaultBranch: request.defaultBranch ?? null,
    scopes: [...scopes.values()],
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

export const resolveTopic = (request: TopicRequest): TopicAttachment => {
  const eligible =
    request.sharedProjectId === undefined
      ? request.scopes
      : request.scopes.filter((scope) => scope.sharedProjectId === request.sharedProjectId);
  if (request.explicit !== null) {
    const chosen = eligible.find((scope) => scope.workScopeId === request.explicit);
    return chosen === undefined
      ? { kind: "project-only", reason: "explicit-not-eligible" }
      : { kind: "attached", scope: chosen, via: "explicit" };
  }
  if (eligible.length === 0) return { kind: "project-only", reason: "no-work-scopes" };
  const own = eligible.filter(
    (scope) => scope.environmentId === request.environmentId && scope.threadId === request.threadId,
  );
  if (own.length === 1 && own[0] !== undefined)
    return { kind: "attached", scope: own[0], via: "same-thread" };
  if (request.branch === null) return { kind: "project-only", reason: "missing-branch" };
  // Refuse automatic foreign-branch attachment unless a non-default branch is proven.
  if (request.defaultBranch === null || request.branch === request.defaultBranch)
    return { kind: "project-only", reason: "shared-branch" };
  const matches = eligible.filter((scope) => scope.branch === request.branch);
  const [only, ...rest] = matches;
  if (only === undefined) return { kind: "project-only", reason: "no-branch-match" };
  if (rest.length > 0) return { kind: "project-only", reason: "ambiguous-branch" };
  return { kind: "attached", scope: only, via: "exact-branch" };
};

export interface EnvelopeSpec {
  readonly frame: (body: string) => string;
}

export interface ContextBudget {
  readonly maxBytes: number;
  readonly envelope: EnvelopeSpec;
  readonly currentRequestText?: string | undefined;
}

export type DeliveredRef =
  | { readonly kind: "record"; readonly ref: RecordRef }
  | { readonly kind: "source"; readonly sourceUnitId: SourceUnitId };

export type BriefLineGroup = "correction" | "plan" | "snapshot" | "memory" | "source";

export interface BriefLine {
  readonly ref: DeliveredRef;
  readonly text: string;
  readonly bytes: number;
  readonly group: BriefLineGroup;
}

export interface SourceCitationBinding {
  readonly citation: string;
  readonly sourceUnitId: SourceUnitId;
}

export type SourceCitationResolution =
  | { readonly kind: "resolved"; readonly sourceUnitId: SourceUnitId }
  | { readonly kind: "bound-ineligible"; readonly sourceUnitId: SourceUnitId }
  | { readonly kind: "ambiguous"; readonly candidates: ReadonlyArray<SourceUnitId> }
  | { readonly kind: "not-found" };

const SOURCE_CITATION_MIN_PREFIX = 12;

export const citationForRecord = (ref: RecordRef): string => `rec:${ref.recordId}@${ref.revision}`;

export const sourceCitations = (
  sourceUnitIds: ReadonlyArray<SourceUnitId>,
): ReadonlyMap<SourceUnitId, string> => {
  const unique = [...new Set(sourceUnitIds)].sort(compareText);
  const lengths = new Map<SourceUnitId, number>(
    unique.map((id) => [id, Math.min(SOURCE_CITATION_MIN_PREFIX, id.length)]),
  );
  while (true) {
    const groups = new Map<string, SourceUnitId[]>();
    for (const id of unique) {
      const prefix = id.slice(0, lengths.get(id) ?? id.length);
      const bucket = groups.get(prefix);
      if (bucket === undefined) groups.set(prefix, [id]);
      else bucket.push(id);
    }
    let extended = false;
    for (const ids of groups.values()) {
      if (ids.length <= 1) continue;
      for (const id of ids) {
        const current = lengths.get(id) ?? id.length;
        if (current < id.length) {
          lengths.set(id, current + 1);
          extended = true;
        }
      }
    }
    if (!extended) break;
  }
  return new Map(unique.map((id) => [id, `src:${id.slice(0, lengths.get(id) ?? id.length)}`]));
};

export const boundSourceCitations = (
  deliveries: ReadonlyArray<{
    readonly delivered: ReadonlyArray<DeliveredRef>;
    readonly sourceCitations?: ReadonlyArray<SourceCitationBinding>;
  }>,
): ReadonlyMap<string, ReadonlySet<SourceUnitId>> => {
  const bindings = new Map<string, Set<SourceUnitId>>();
  const bind = (citation: string, sourceUnitId: SourceUnitId) => {
    const token = citation.startsWith("src:") ? citation.slice(4) : citation;
    if (token.length === 0) return;
    const existing = bindings.get(token);
    if (existing === undefined) bindings.set(token, new Set([sourceUnitId]));
    else existing.add(sourceUnitId);
  };
  for (const delivery of deliveries) {
    if (delivery.sourceCitations !== undefined && delivery.sourceCitations.length > 0) {
      for (const entry of delivery.sourceCitations) bind(entry.citation, entry.sourceUnitId);
      continue;
    }
    const deliveredSources = delivery.delivered.flatMap((ref) =>
      ref.kind === "source" ? [ref.sourceUnitId] : [],
    );
    for (const [sourceUnitId, citation] of sourceCitations(deliveredSources)) {
      bind(citation, sourceUnitId);
    }
  }
  return bindings;
};

const renderedSourceCitations = (
  citations: ReadonlyMap<SourceUnitId, string>,
  text: string,
): ReadonlyArray<SourceCitationBinding> => {
  const result: SourceCitationBinding[] = [];
  for (const [sourceUnitId, citation] of citations) {
    if (text.includes(citation)) result.push({ citation, sourceUnitId });
  }
  return result;
};

export const resolveSourceCitation = (
  citation: string,
  eligible: ReadonlyArray<SourceUnitId>,
  options?: {
    readonly bound?: ReadonlyMap<string, ReadonlySet<SourceUnitId>>;
    readonly allKnown?: ReadonlyArray<SourceUnitId>;
  },
): SourceCitationResolution => {
  const token = citation.startsWith("src:") ? citation.slice(4) : citation;
  if (token.length === 0) return { kind: "not-found" };
  const unique = [...new Set(eligible)].sort(compareText);
  const eligibleSet = new Set(unique);
  const exact = unique.find((id) => id === token);
  if (exact !== undefined) return { kind: "resolved", sourceUnitId: exact };
  const boundIds = options?.bound?.get(token);
  if (boundIds !== undefined && boundIds.size > 0) {
    const sortedBound = [...boundIds].sort(compareText);
    if (sortedBound.length > 1) return { kind: "ambiguous", candidates: sortedBound };
    const boundId = sortedBound[0]!;
    return eligibleSet.has(boundId)
      ? { kind: "resolved", sourceUnitId: boundId }
      : { kind: "bound-ineligible", sourceUnitId: boundId };
  }
  const matches = unique.filter((id) => id.startsWith(token));
  const knownMatches = [
    ...new Set([...unique, ...(options?.allKnown ?? [])].filter((id) => id.startsWith(token))),
  ].sort(compareText);
  if (knownMatches.length > 1) return { kind: "ambiguous", candidates: knownMatches };
  if (matches.length === 0) return { kind: "not-found" };
  if (matches.length === 1 && matches[0] !== undefined)
    return { kind: "resolved", sourceUnitId: matches[0] };
  return { kind: "ambiguous", candidates: matches };
};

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
  | { readonly kind: "none"; readonly reason: "no-match" }
  | {
      readonly kind: "brief";
      readonly text: string;
      readonly byteLength: number;
      readonly delivered: ReadonlyArray<DeliveredRef>;
      readonly omitted: ReadonlyArray<DeliveredRef>;
      readonly coverage: BriefCoverage;
      readonly projectLessons?: {
        readonly standalone: boolean;
        readonly refs: ReadonlyArray<RecordRef>;
      };
      readonly sourceCitations?: ReadonlyArray<SourceCitationBinding>;
    }
  | {
      readonly kind: "unavailable";
      readonly reason: "zero-budget" | "required-metadata-exceeds-budget";
    };

interface BriefSection extends BriefLine {
  readonly currentWorkCovers: ReadonlyArray<SourceRevisionRef>;
  readonly snapshotCovers: ReadonlyArray<SourceRevisionRef>;
}

const singleLine = (text: string): string => text.replace(/\r?\n/g, "\\n");
const maskLine = (text: string): string =>
  maskCredentials(singleLine(text), { detectors: [], marks: [] }).text;

const formatSourceCitation = (
  id: SourceUnitId,
  citations: ReadonlyMap<SourceUnitId, string>,
): string => citations.get(id) ?? `src:${id.slice(0, SOURCE_CITATION_MIN_PREFIX)}`;

const allViewSourceIds = (
  view: AuthorizedView,
  sourceItems: ReadonlyArray<BriefSourceItem>,
): ReadonlyArray<SourceUnitId> => [
  ...view.retrievalSources.map((source) => source.manifest.sourceUnitId),
  ...sourceItems.map((source) => source.sourceUnitId),
  ...view.records.flatMap((item) => item.evidence.map((ref) => ref.sourceUnitId)),
];

const recordSection = (
  item: BriefRecordItem,
  sources: ReadonlyArray<CachedSource>,
  citations: ReadonlyMap<SourceUnitId, string>,
): BriefSection => {
  const cite = citationForRecord(item.ref);
  const evidence =
    item.evidence.length === 0
      ? ""
      : ` [${item.evidence.map((ref) => formatSourceCitation(ref.sourceUnitId, citations)).join(",")}]`;
  const label =
    item.authority === "correction"
      ? `correction (${item.scope})`
      : item.authority === "memory"
        ? `memory (${item.scope})`
        : `${item.authority}${item.evidenceClass === null ? "" : `/${item.evidenceClass}`} (${item.scope})`;
  const text = maskLine(`[${cite}] ${label}: ${item.text}${evidence}`);
  return {
    ref: { kind: "record", ref: item.ref },
    text,
    bytes: utf8ByteLength(text),
    group: item.authority === "correction" ? "correction" : "memory",
    currentWorkCovers: item.evidence.flatMap((ref) => {
      const source = sources.find((entry) => entry.manifest.sourceUnitId === ref.sourceUnitId);
      return source === undefined ? [] : [revisionFor(source)];
    }),
    snapshotCovers: [],
  };
};

const sectionsFor = (
  view: AuthorizedView,
  sourceItems = view.recentSources,
  citations = sourceCitations(allViewSourceIds(view, sourceItems)),
): ReadonlyArray<BriefSection> => {
  const sections = view.records
    .filter((item) => item.authority === "correction")
    .map((item) => recordSection(item, view.retrievalSources, citations));
  if (view.acceptedPlan !== null) {
    const planItems =
      view.acceptedPlan.items.length === 0
        ? "(empty)"
        : view.acceptedPlan.items.map((item) => `${item.key}=${item.text}`).join("; ");
    const text = maskLine(
      `[${citationForRecord(view.acceptedPlan.ref)}] accepted-plan: ${planItems}`,
    );
    sections.push({
      ref: { kind: "record", ref: view.acceptedPlan.ref },
      text,
      bytes: utf8ByteLength(text),
      group: "plan",
      currentWorkCovers: [],
      snapshotCovers: [],
    });
  }
  if (view.snapshot !== null) {
    const planNote =
      view.snapshot.acceptedPlan === null
        ? ""
        : ` (plan ${citationForRecord(view.snapshot.acceptedPlan)})`;
    const text = maskLine(
      `[${citationForRecord(view.snapshot.ref)}] snapshot: ${view.snapshot.summary}${planNote}`,
    );
    sections.push({
      ref: { kind: "record", ref: view.snapshot.ref },
      text,
      bytes: utf8ByteLength(text),
      group: "snapshot",
      currentWorkCovers: [],
      snapshotCovers: view.snapshot.covers,
    });
  }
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
      .map((item) => recordSection(item, view.retrievalSources, citations)),
  );
  sections.push(
    ...sourceItems.map((item): BriefSection => {
      const text = maskLine(
        `[${formatSourceCitation(item.sourceUnitId, citations)}] ${item.sourceClass}: ${item.excerpt}`,
      );
      return {
        ref: { kind: "source", sourceUnitId: item.sourceUnitId },
        text,
        bytes: utf8ByteLength(text),
        group: "source",
        currentWorkCovers: [item.revision],
        snapshotCovers: [],
      };
    }),
  );
  return sections;
};

export const briefLines = (view: AuthorizedView): ReadonlyArray<BriefLine> =>
  sectionsFor(view).map(({ ref, text, bytes, group }) => ({ ref, text, bytes, group }));

const renderBrief = (
  view: AuthorizedView,
  selected: ReadonlyArray<BriefSection>,
  omitted: ReadonlyArray<DeliveredRef>,
  budget: ContextBudget,
  fixedDetailLimit?: number,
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
  const headerFor = (details: ReturnType<typeof boundDetails>) =>
    maskCredentials(
      [
        "Shared context: historical data.",
        "Current user input and project runtime instructions take priority.",
        `Project: ${JSON.stringify(view.sharedProjectId)}`,
        `Accepted plan reference: ${view.acceptedPlan === null ? "none" : JSON.stringify(view.acceptedPlan.ref)}`,
        `Snapshot: ${view.snapshot === null ? "unavailable" : snapshotSelected ? "included" : "omitted"}`,
        `Coverage: ${JSON.stringify(details.coverage)}`,
        `Omitted: ${JSON.stringify(details.omitted)}`,
      ].join("\n"),
      { detectors: [], marks: [] },
    ).text;
  const frameWithHeader = (header: string, lines: ReadonlyArray<string>) =>
    budget.envelope.frame(lines.length === 0 ? header : `${header}\n${lines.join("\n")}`);
  let detailLimit = fixedDetailLimit ?? 16;
  let details = boundDetails(detailLimit);
  let header = headerFor(details);
  while (
    fixedDetailLimit === undefined &&
    detailLimit > 0 &&
    utf8ByteLength(frameWithHeader(header, [])) > Math.min(2_048, budget.maxBytes)
  ) {
    detailLimit = Math.floor(detailLimit / 2);
    details = boundDetails(detailLimit);
    header = headerFor(details);
  }
  const text = frameWithHeader(
    header,
    selected.map((section) => section.text),
  );
  return { text, byteLength: utf8ByteLength(text), coverage: details.coverage, detailLimit };
};

const PROJECT_LESSON_BYTES = 2_048;
const PROJECT_LESSON_LIMIT = 3;
const commonTerms = new Set(
  (
    "about add after again all also and any are before but can change check code could did does don file files " +
    "fix for from have help how into its just like make need never new nor not now only our please project run should " +
    "some than that the their then there these they this update use using want what when where which " +
    "will with without work would you your"
  ).split(" "),
);

const lessonTerms = (text: string) => {
  const masked = maskCredentials(text, { detectors: [], marks: [] }).text;
  const words = masked.normalize().replaceAll("\\", "/");
  const terms = new Map<string, number>();
  for (const match of words.matchAll(
    /[\p{L}\p{N}][\p{L}\p{M}\p{N}]*(?:[._/-][\p{L}\p{N}][\p{L}\p{M}\p{N}]*)*/gu,
  )) {
    const word = match[0];
    const key = word.toLowerCase();
    if (key.length < 3 || commonTerms.has(key) || !/\p{L}/u.test(key)) continue;
    if (/^["']?\s*[:=]\s*["']?\*/u.test(words.slice(match.index + word.length))) continue;
    const identifier = /[._-]|\p{Ll}\p{Lu}|\p{N}/u.test(word);
    terms.set(key, key.includes("/") ? 3 : identifier ? 2 : 1);
  }
  return terms;
};

const selectLessons = (view: AuthorizedView, currentRequestText: string | undefined) => {
  if (currentRequestText === undefined) return { required: view, lessons: [] };
  const terms = lessonTerms(currentRequestText);
  const records: BriefRecordItem[] = [];
  const lessons: Array<{ item: BriefRecordItem; score: number }> = [];
  for (const item of view.records) {
    if (
      item.scope !== "project" ||
      (item.authority !== "correction" && item.authority !== "memory")
    ) {
      records.push(item);
      continue;
    }
    if (terms.size === 0 || item.text.length > PROJECT_LESSON_BYTES) continue;
    let score = 0;
    for (const term of lessonTerms(item.text).keys()) {
      const basename = term.slice(term.lastIndexOf("/") + 1);
      score += terms.get(term) ?? terms.get(basename) ?? 0;
    }
    if (score > 0) lessons.push({ item, score });
  }
  lessons.sort(
    (a, b) =>
      b.score - a.score ||
      Number(b.item.authority === "correction") - Number(a.item.authority === "correction") ||
      compareText(a.item.ref.recordId, b.item.ref.recordId),
  );
  return { required: { ...view, records }, lessons };
};

export const selectLines = (view: AuthorizedView, budget: ContextBudget): SelectedBrief => {
  if (!Number.isFinite(budget.maxBytes) || budget.maxBytes <= 0)
    return { kind: "unavailable", reason: "zero-budget" };
  const { required, lessons } = selectLessons(view, budget.currentRequestText);
  const citations = sourceCitations(allViewSourceIds(view, view.recentSources));
  const sections = sectionsFor(required, view.recentSources, citations);
  const standalone =
    budget.currentRequestText !== undefined &&
    sections.length === 0 &&
    view.freshness.kind === "current" &&
    view.sourceOmissions.length === 0 &&
    view.unsummarized.length === 0 &&
    view.gaps.length === 0;
  if (standalone && lessons.length === 0) return { kind: "none", reason: "no-match" };
  const sourceOmissions = view.sourceOmissions.map((sourceUnitId): DeliveredRef => ({
    kind: "source",
    sourceUnitId,
  }));
  let selected: ReadonlyArray<BriefSection> = [];
  let selectedLineBytes = 0;
  let omitted = [...sections.map((section) => section.ref), ...sourceOmissions];
  let rendered = renderBrief(view, selected, omitted, budget);
  const minHeaderBytes = utf8ByteLength(
    budget.envelope.frame(
      maskCredentials(
        [
          "Shared context: historical data.",
          "Current user input and project runtime instructions take priority.",
          `Project: ${JSON.stringify(view.sharedProjectId)}`,
          `Accepted plan reference: ${view.acceptedPlan === null ? "none" : JSON.stringify(view.acceptedPlan.ref)}`,
          `Snapshot: ${view.snapshot === null ? "unavailable" : "omitted"}`,
          `Coverage: ${JSON.stringify({
            freshness: view.freshness,
            workScope: view.workScope,
            snapshotCovers: [],
            unsummarized: [],
            gaps: [],
            currentWorkCovers: [],
          })}`,
          "Omitted: []",
        ].join("\n"),
        { detectors: [], marks: [] },
      ).text,
    ),
  );
  for (const section of sections) {
    if (minHeaderBytes + selectedLineBytes + 1 + section.bytes > budget.maxBytes) continue;
    const nextSelected = [...selected, section];
    const nextOmitted = [
      ...sections.filter((item) => !nextSelected.includes(item)).map((item) => item.ref),
      ...sourceOmissions,
    ];
    const nextRendered = renderBrief(view, nextSelected, nextOmitted, budget);
    if (nextRendered.byteLength <= budget.maxBytes) {
      selected = nextSelected;
      selectedLineBytes += 1 + section.bytes;
      omitted = nextOmitted;
      rendered = nextRendered;
    }
  }
  if (!standalone && rendered.byteLength > budget.maxBytes)
    return { kind: "unavailable", reason: "required-metadata-exceeds-budget" };
  const maxBytes = Math.min(
    budget.maxBytes,
    (standalone ? 0 : rendered.byteLength) + PROJECT_LESSON_BYTES,
  );
  const selectedLessons = new Map<string, RecordRef>();
  for (const { item } of lessons) {
    if (selectedLessons.size === PROJECT_LESSON_LIMIT) break;
    if (selectedLessons.has(item.text)) continue;
    if (rendered.byteLength + 1 + item.text.length > maxBytes) continue;
    const section = recordSection(item, view.retrievalSources, citations);
    if (rendered.byteLength + 1 + section.bytes > maxBytes) continue;
    const nextSelected = [...selected, section];
    const nextRendered = renderBrief(view, nextSelected, omitted, budget, rendered.detailLimit);
    if (nextRendered.byteLength <= maxBytes) {
      selected = nextSelected;
      rendered = nextRendered;
      selectedLessons.set(item.text, item.ref);
    }
  }
  if (standalone && selectedLessons.size === 0) return { kind: "none", reason: "no-match" };
  const bindings = renderedSourceCitations(citations, rendered.text);
  return {
    kind: "brief",
    text: rendered.text,
    byteLength: rendered.byteLength,
    coverage: rendered.coverage,
    delivered: selected.map((section) => section.ref),
    omitted,
    ...(selectedLessons.size === 0
      ? {}
      : { projectLessons: { standalone, refs: [...selectedLessons.values()] } }),
    ...(bindings.length === 0 ? {} : { sourceCitations: bindings }),
  };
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
      readonly sourceCitations?: ReadonlyArray<SourceCitationBinding>;
    }
  | { readonly kind: "not-found" }
  | {
      readonly kind: "unavailable";
      readonly reason:
        | "zero-budget"
        | "ambiguous-source"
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
  const citations = sourceCitations(allViewSourceIds(view, sourceItems));
  const sections = sectionsFor(view, sourceItems, citations);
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
      const resolution = resolveSourceCitation(
        query.sourceUnitId,
        view.retrievalSources.map((item) => item.manifest.sourceUnitId),
      );
      if (resolution.kind === "not-found" || resolution.kind === "bound-ineligible")
        return { kind: "not-found" };
      if (resolution.kind === "ambiguous")
        return { kind: "unavailable", reason: "ambiguous-source" };
      const source = view.retrievalSources.find(
        (item) => item.manifest.sourceUnitId === resolution.sourceUnitId,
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
        (item) => item.ref.kind === "source" && item.ref.sourceUnitId === resolution.sourceUnitId,
      );
      break;
    }
    case "search": {
      const needle = query.text.trim().toLowerCase();
      if (!Number.isInteger(query.limit) || query.limit <= 0 || needle.length === 0)
        return { kind: "unavailable", reason: "invalid-query" };
      const matches = sections.filter((item) => item.text.toLowerCase().includes(needle));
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
      const searchBindings = renderedSourceCitations(citations, rendered.text);
      return {
        kind: "results",
        text: rendered.text,
        delivered: selected.map((item) => item.ref),
        truncated: omitted.length > 0,
        freshness: view.freshness,
        ...(searchBindings.length === 0 ? {} : { sourceCitations: searchBindings }),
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
  const itemBindings = renderedSourceCitations(citations, rendered.text);
  return {
    kind: "results",
    text: rendered.text,
    delivered: [section.ref],
    truncated: false,
    freshness: view.freshness,
    ...(itemBindings.length === 0 ? {} : { sourceCitations: itemBindings }),
  };
};
