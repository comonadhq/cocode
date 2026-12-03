import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SchemaGetter from "effect/SchemaGetter";

import {
  EnvironmentId,
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  ScheduledTaskId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { ProviderDriverKind } from "./providerInstance.ts";

export const AccountId = TrimmedNonEmptyString.pipe(Schema.brand("SharedContextAccountId"));
export type AccountId = typeof AccountId.Type;
export const ChangeId = TrimmedNonEmptyString.pipe(Schema.brand("SharedContextChangeId"));
export type ChangeId = typeof ChangeId.Type;
export const BindingId = TrimmedNonEmptyString.pipe(Schema.brand("SharedContextBindingId"));
export type BindingId = typeof BindingId.Type;
export const SharedProjectId = TrimmedNonEmptyString.pipe(Schema.brand("SharedProjectId"));
export type SharedProjectId = typeof SharedProjectId.Type;
export const WorkScopeId = TrimmedNonEmptyString.pipe(Schema.brand("SharedContextWorkScopeId"));
export type WorkScopeId = typeof WorkScopeId.Type;
export const SourceStreamKey = TrimmedNonEmptyString.pipe(Schema.brand("SourceStreamKey"));
export type SourceStreamKey = typeof SourceStreamKey.Type;
export const SourceUnitId = TrimmedNonEmptyString.pipe(Schema.brand("SourceUnitId"));
export type SourceUnitId = typeof SourceUnitId.Type;
export const RecordId = TrimmedNonEmptyString.pipe(Schema.brand("SharedRecordId"));
export type RecordId = typeof RecordId.Type;
export const SuppressionId = TrimmedNonEmptyString.pipe(Schema.brand("SuppressionId"));
export type SuppressionId = typeof SuppressionId.Type;
export const DeletionId = TrimmedNonEmptyString.pipe(Schema.brand("DeletionId"));
export type DeletionId = typeof DeletionId.Type;
export const DayDreamRunId = TrimmedNonEmptyString.pipe(Schema.brand("DayDreamRunId"));
export type DayDreamRunId = typeof DayDreamRunId.Type;
export const DayDreamPassId = TrimmedNonEmptyString.pipe(Schema.brand("DayDreamPassId"));
export type DayDreamPassId = typeof DayDreamPassId.Type;
export const ImportGrantId = TrimmedNonEmptyString.pipe(Schema.brand("ImportGrantId"));
export type ImportGrantId = typeof ImportGrantId.Type;
export const ImportPreviewId = TrimmedNonEmptyString.pipe(Schema.brand("ImportPreviewId"));
export type ImportPreviewId = typeof ImportPreviewId.Type;
export const ProviderRootId = TrimmedNonEmptyString.pipe(Schema.brand("ProviderRootId"));
export type ProviderRootId = typeof ProviderRootId.Type;
export const ArtifactKey = TrimmedNonEmptyString.pipe(Schema.brand("ImportArtifactKey"));
export type ArtifactKey = typeof ArtifactKey.Type;
export const ControlRequestId = TrimmedNonEmptyString.pipe(Schema.brand("ControlRequestId"));
export type ControlRequestId = typeof ControlRequestId.Type;
export const IdempotencyKey = TrimmedNonEmptyString.pipe(
  Schema.brand("SharedContextIdempotencyKey"),
);
export type IdempotencyKey = typeof IdempotencyKey.Type;
export const PlanItemKey = TrimmedNonEmptyString.pipe(Schema.brand("PlanItemKey"));
export type PlanItemKey = typeof PlanItemKey.Type;
export const ContentDigest = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/)).pipe(
  Schema.brand("ContentDigest"),
);
export type ContentDigest = typeof ContentDigest.Type;

export const AccountRevision = NonNegativeInt.pipe(Schema.brand("AccountRevision"));
export type AccountRevision = typeof AccountRevision.Type;
export const SyncEpoch = PositiveInt.pipe(Schema.brand("SyncEpoch"));
export type SyncEpoch = typeof SyncEpoch.Type;
export const RecordRevision = PositiveInt.pipe(Schema.brand("RecordRevision"));
export type RecordRevision = typeof RecordRevision.Type;
export const LinkGeneration = PositiveInt.pipe(Schema.brand("LinkGeneration"));
export type LinkGeneration = typeof LinkGeneration.Type;
export const ClaimEpoch = PositiveInt.pipe(Schema.brand("ClaimEpoch"));
export type ClaimEpoch = typeof ClaimEpoch.Type;
export const ImportGeneration = PositiveInt.pipe(Schema.brand("ImportGeneration"));
export type ImportGeneration = typeof ImportGeneration.Type;

export const SyncCursor = Schema.Struct({
  epoch: SyncEpoch,
  revision: AccountRevision,
  changeId: Schema.NullOr(ChangeId),
});
export type SyncCursor = typeof SyncCursor.Type;

export const SourceClass = Schema.Literals([
  "owner-input",
  "guest",
  "agent-sender",
  "scheduled-task",
  "webhook",
  "provider-subagent",
  "agent-output",
  "repository-observation",
  "fetched-external",
  "imported-artifact",
  "runtime-guidance",
  "echo",
  "unknown",
]);
export type SourceClass = typeof SourceClass.Type;

export const RecordScope = Schema.Union([
  Schema.TaggedStruct("personal", {}),
  Schema.TaggedStruct("project", { sharedProjectId: SharedProjectId }),
  Schema.TaggedStruct("work", { sharedProjectId: SharedProjectId, workScopeId: WorkScopeId }),
]);
export type RecordScope = typeof RecordScope.Type;

export const WorkScope = Schema.Struct({
  workScopeId: WorkScopeId,
  sharedProjectId: SharedProjectId,
  environmentId: EnvironmentId,
  threadId: Schema.NullOr(ThreadId),
  branch: Schema.NullOr(TrimmedNonEmptyString),
  label: TrimmedNonEmptyString,
});
export type WorkScope = typeof WorkScope.Type;

export const UnitRange = Schema.Struct({ first: NonNegativeInt, last: NonNegativeInt }).check(
  Schema.makeFilter((range) => range.last >= range.first),
);
export type UnitRange = typeof UnitRange.Type;

export const SourceRevisionRef = Schema.Struct({
  streamKey: SourceStreamKey,
  throughUnit: NonNegativeInt,
});
export type SourceRevisionRef = typeof SourceRevisionRef.Type;

export const EvidenceRef = Schema.Struct({ sourceUnitId: SourceUnitId });
export type EvidenceRef = typeof EvidenceRef.Type;

export const RecordRef = Schema.Struct({ recordId: RecordId, revision: RecordRevision });
export type RecordRef = typeof RecordRef.Type;

export const CoverageGapReason = Schema.Literals([
  "not-captured",
  "capture-paused",
  "unselected-history",
  "truncated-upstream",
  "cocode-truncated",
  "unavailable-source",
  "deleted",
  "unsupported-format",
]);
export type CoverageGapReason = typeof CoverageGapReason.Type;

export const CoverageGap = Schema.Struct({
  streamKey: SourceStreamKey,
  range: UnitRange,
  reason: CoverageGapReason,
  droppedBytes: Schema.optional(NonNegativeInt),
});
export type CoverageGap = typeof CoverageGap.Type;

export const MaskedRange = Schema.Struct({
  start: NonNegativeInt,
  end: NonNegativeInt,
  marker: Schema.Literals(["detected", "marked"]),
  detector: TrimmedNonEmptyString,
});
export type MaskedRange = typeof MaskedRange.Type;

export const SourceOrigin = Schema.Union([
  Schema.TaggedStruct("capture", {
    environmentId: EnvironmentId,
    bindingId: BindingId,
    localProjectId: ProjectId,
    threadId: ThreadId,
    linkGeneration: LinkGeneration,
    policyRevision: AccountRevision,
  }),
  Schema.TaggedStruct("import", {
    environmentId: EnvironmentId,
    importGrantId: ImportGrantId,
    previewId: ImportPreviewId,
    artifactRevision: ContentDigest,
    sourceFingerprint: ContentDigest,
    importGeneration: ImportGeneration,
    rootId: ProviderRootId,
    artifactKey: ArtifactKey,
  }),
]);
export type SourceOrigin = typeof SourceOrigin.Type;

export const SourceChunkManifest = Schema.Struct({
  index: NonNegativeInt,
  digest: ContentDigest,
  byteLength: PositiveInt,
});
export type SourceChunkManifest = typeof SourceChunkManifest.Type;

/**
 * One immutable source unit: a masked revision range of a capture stream or an imported artifact.
 * `sourceUnitId` derives from stream, range and origin generation, so a retry names the same unit.
 * Bodies travel as staged chunks. The unit publishes only when every chunk digest matches.
 */
export const SourceUnitManifest = Schema.Struct({
  sourceUnitId: SourceUnitId,
  sharedProjectId: SharedProjectId,
  streamKey: SourceStreamKey,
  range: UnitRange,
  origin: SourceOrigin,
  sourceClass: SourceClass,
  fragment: Schema.optional(
    Schema.Struct({
      group: ContentDigest,
      index: NonNegativeInt,
      count: PositiveInt,
    }).check(Schema.makeFilter((fragment) => fragment.index < fragment.count)),
  ),
  copiedFrom: Schema.optional(Schema.Array(RecordRef)),
  copiedSources: Schema.optional(Schema.Array(EvidenceRef)),
  preferenceScope: Schema.optional(Schema.Literals(["general", "project-specific", "unknown"])),
  observation: Schema.optional(
    Schema.Literals([
      "unknown",
      "file-content",
      "check-passed",
      "repository-state",
      "pull-request-state",
    ]),
  ),
  workScopeId: Schema.optional(WorkScopeId),
  workScope: Schema.optional(WorkScope),
  gaps: Schema.Array(CoverageGap),
  masking: Schema.Array(MaskedRange),
  chunks: Schema.Array(SourceChunkManifest),
  contentDigest: ContentDigest,
  byteLength: NonNegativeInt,
}).check(
  Schema.makeFilter(
    (manifest) =>
      manifest.workScope === undefined ||
      (manifest.workScopeId === manifest.workScope.workScopeId &&
        manifest.sharedProjectId === manifest.workScope.sharedProjectId &&
        manifest.origin.environmentId === manifest.workScope.environmentId &&
        (manifest.origin._tag !== "capture" ||
          manifest.origin.threadId === manifest.workScope.threadId)),
  ),
);
export type SourceUnitManifest = typeof SourceUnitManifest.Type;

export const PlanItem = Schema.Struct({ key: PlanItemKey, text: TrimmedNonEmptyString });
export type PlanItem = typeof PlanItem.Type;

export const ProgressEvidenceClass = Schema.Literals([
  "observed-check",
  "repository-state",
  "pull-request-state",
  "agent-self-report",
]);
export type ProgressEvidenceClass = typeof ProgressEvidenceClass.Type;

export const MemoryBasis = Schema.Literals([
  "owner-input",
  "repository-observation",
  "review-resolved",
]);
export type MemoryBasis = typeof MemoryBasis.Type;

export const ReviewReason = Schema.Literals([
  "uncertain-conflict",
  "correction-dispute",
  "unknown-origin",
  "external-authorship",
  "uncertain-scope",
  "imported-claim",
]);
export type ReviewReason = typeof ReviewReason.Type;

export const SharedRecordBody = Schema.Union([
  Schema.TaggedStruct("memory", {
    scope: RecordScope,
    claim: TrimmedNonEmptyString,
    basis: MemoryBasis,
    evidence: Schema.Array(EvidenceRef),
  }),
  Schema.TaggedStruct("correction", {
    scope: RecordScope,
    statement: TrimmedNonEmptyString,
    supersedes: Schema.NullOr(RecordId),
  }),
  Schema.TaggedStruct("accepted-plan", {
    sharedProjectId: SharedProjectId,
    items: Schema.Array(PlanItem),
    fromProposal: Schema.NullOr(RecordRef),
  }),
  Schema.TaggedStruct("plan-proposal", {
    sharedProjectId: SharedProjectId,
    baseAccepted: Schema.NullOr(RecordRef),
    items: Schema.Array(PlanItem),
    evidence: Schema.Array(EvidenceRef),
  }),
  Schema.TaggedStruct("progress", {
    sharedProjectId: SharedProjectId,
    planItemKey: PlanItemKey,
    state: Schema.Literals(["in-progress", "done"]),
    evidenceClass: ProgressEvidenceClass,
    evidence: Schema.Array(EvidenceRef),
  }),
  Schema.TaggedStruct("working-snapshot", {
    workScope: WorkScope,
    summary: TrimmedNonEmptyString,
    covers: Schema.Array(SourceRevisionRef),
    gaps: Schema.Array(CoverageGap),
    acceptedPlan: Schema.NullOr(RecordRef),
  }),
  Schema.TaggedStruct("review-item", {
    reason: ReviewReason,
    scope: RecordScope,
    candidate: TrimmedNonEmptyString,
    sources: Schema.Array(EvidenceRef),
    contests: Schema.NullOr(RecordRef),
  }),
]);
export type SharedRecordBody = typeof SharedRecordBody.Type;

export const SharedRecordKind = Schema.Literals([
  "memory",
  "correction",
  "accepted-plan",
  "plan-proposal",
  "progress",
  "working-snapshot",
  "review-item",
]);
export type SharedRecordKind = typeof SharedRecordKind.Type;

export const RecordAuthor = Schema.Union([
  Schema.TaggedStruct("user", { accountId: AccountId }),
  Schema.TaggedStruct("routine", { runId: DayDreamRunId, claimEpoch: ClaimEpoch }),
  Schema.TaggedStruct("import", { importGrantId: ImportGrantId }),
]);
export type RecordAuthor = typeof RecordAuthor.Type;

export const SharedRecord = Schema.Struct({
  recordId: RecordId,
  revision: RecordRevision,
  body: SharedRecordBody,
  author: RecordAuthor,
  changedAt: AccountRevision,
});
export type SharedRecord = typeof SharedRecord.Type;

export const ProjectLink = Schema.Struct({
  environmentId: EnvironmentId,
  localProjectId: ProjectId,
  sharedProjectId: SharedProjectId,
  generation: LinkGeneration,
  state: Schema.Literals(["active", "replaced", "unlinked"]),
  captureEnabled: Schema.Boolean,
  captureChangedAt: AccountRevision,
});
export type ProjectLink = typeof ProjectLink.Type;

export const SharedProject = Schema.Struct({
  sharedProjectId: SharedProjectId,
  name: TrimmedNonEmptyString,
  changedAt: AccountRevision,
});
export type SharedProject = typeof SharedProject.Type;

export const ExposureTarget = Schema.Union([
  Schema.TaggedStruct("thread", { environmentId: EnvironmentId, threadId: ThreadId }),
  Schema.TaggedStruct("scheduled-task", {
    environmentId: EnvironmentId,
    scheduledTaskId: ScheduledTaskId,
  }),
]);
export type ExposureTarget = typeof ExposureTarget.Type;

export const ProviderRootKind = Schema.Literals(["claude", "codex", "configured"]);
export type ProviderRootKind = typeof ProviderRootKind.Type;

export const ProviderRootGrant = Schema.Struct({
  rootId: ProviderRootId,
  environmentId: EnvironmentId,
  kind: ProviderRootKind,
  canonicalPath: TrimmedNonEmptyString,
  originLabel: TrimmedNonEmptyString,
  layout: Schema.optional(Schema.Literals(["home", "memory", "plans", "markdown"])),
  markdownKind: Schema.optional(Schema.Literals(["memory", "plan"])),
  state: Schema.Literals(["active", "revoked"]),
});
export type ProviderRootGrant = typeof ProviderRootGrant.Type;

const ProfileKeyForOldPeers = Schema.optionalKey(Schema.Unknown).pipe(
  Schema.decodeTo(Schema.Null, {
    decode: SchemaGetter.transformOptional(() => Option.some(null)),
    encode: SchemaGetter.transformOptional(() => Option.some(null)),
  }),
);

export const RoutineSchedule = Schema.Struct({
  localTime: Schema.String.check(Schema.isPattern(/^([01]\d|2[0-3]):[0-5]\d$/)),
  timeZone: TrimmedNonEmptyString.check(
    Schema.makeFilter((timeZone) => {
      try {
        const formatter = new Intl.DateTimeFormat("en", { timeZone });
        return formatter.resolvedOptions().timeZone.length > 0;
      } catch {
        return false;
      }
    }),
  ),
});
export type RoutineSchedule = typeof RoutineSchedule.Type;

export const RoutineSettings = Schema.Struct({
  enabled: Schema.Boolean,
  schedule: RoutineSchedule,
  profile: ProfileKeyForOldPeers,
  changedAt: AccountRevision,
});
export type RoutineSettings = typeof RoutineSettings.Type;

export const ExposureGrant = Schema.Struct({
  target: ExposureTarget,
  enabled: Schema.Boolean,
  changedAt: AccountRevision,
});
export type ExposureGrant = typeof ExposureGrant.Type;

export const WorkScopeSelection = Schema.Struct({
  environmentId: EnvironmentId,
  localProjectId: ProjectId,
  sharedProjectId: SharedProjectId,
  linkGeneration: LinkGeneration,
  workScopeId: Schema.NullOr(WorkScopeId),
  label: Schema.optionalKey(TrimmedNonEmptyString),
  changedAt: AccountRevision,
});
export type WorkScopeSelection = typeof WorkScopeSelection.Type;

export const AccountControlState = Schema.Struct({
  capturePaused: Schema.Boolean,
  captureChangedAt: AccountRevision,
  routine: RoutineSettings,
  exposures: Schema.Array(ExposureGrant),
  providerRoots: Schema.Array(ProviderRootGrant),
  workScopeSelections: Schema.optional(Schema.Array(WorkScopeSelection)),
});
export type AccountControlState = typeof AccountControlState.Type;

export const Suppression = Schema.Struct({
  suppressionId: SuppressionId,
  record: RecordRef,
  units: Schema.Array(EvidenceRef),
  claimFingerprint: ContentDigest,
  state: Schema.Literals(["active", "reversed"]),
  changedAt: AccountRevision,
});
export type Suppression = typeof Suppression.Type;

export const SourceUnitsScope = Schema.TaggedStruct("source-units", {
  sourceUnitIds: Schema.Array(SourceUnitId),
});
export const ThreadHistoryScope = Schema.TaggedStruct("thread-history", {
  environmentId: EnvironmentId,
  threadId: ThreadId,
  throughUnit: Schema.NullOr(NonNegativeInt),
});
export const RecordDeletionScope = Schema.TaggedStruct("record", { recordId: RecordId });
export const SharedProjectScope = Schema.TaggedStruct("shared-project", {
  sharedProjectId: SharedProjectId,
});
export const AccountArchiveScope = Schema.TaggedStruct("account-archive", {});

export const DeletionScope = Schema.Union([
  SourceUnitsScope,
  ThreadHistoryScope,
  RecordDeletionScope,
  SharedProjectScope,
  AccountArchiveScope,
]);
export type DeletionScope = typeof DeletionScope.Type;

export const DeletionState = Schema.Literals([
  "accepted",
  "active-store-removed",
  "cleanup-pending",
  "purged",
]);
export type DeletionState = typeof DeletionState.Type;

export const Deletion = Schema.Struct({
  deletionId: DeletionId,
  scope: DeletionScope,
  state: DeletionState,
  label: Schema.optionalKey(TrimmedNonEmptyString),
  changedAt: AccountRevision,
});
export type Deletion = typeof Deletion.Type;

export const RunPurpose = Schema.Literals(["day-dream"]);
export type RunPurpose = typeof RunPurpose.Type;

export const RunPendingReason = Schema.Literals([
  "routine-disabled",
  "no-profile",
  "unqualified-profile",
  "no-eligible-environment",
  "recovery-hold",
]).pipe(
  Schema.decodeTo(
    Schema.Literals(["routine-disabled", "no-eligible-environment", "recovery-hold"]),
    {
      decode: SchemaGetter.transform((reason) =>
        reason === "no-profile" || reason === "unqualified-profile"
          ? "no-eligible-environment"
          : reason,
      ),
      encode: SchemaGetter.passthroughSubtype(),
    },
  ),
);
export type RunPendingReason = typeof RunPendingReason.Type;

export const RunState = Schema.Union([
  Schema.TaggedStruct("pending", { reason: RunPendingReason }),
  Schema.TaggedStruct("claimed", {
    environmentId: EnvironmentId,
    claimEpoch: ClaimEpoch,
    leaseExpiresAt: IsoDateTime,
  }),
  Schema.TaggedStruct("published", { publishedAt: AccountRevision }),
  Schema.TaggedStruct("cancelled", { remainingInputs: NonNegativeInt }),
]);
export type RunState = typeof RunState.Type;

export const InputOutcome = Schema.Struct({
  input: EvidenceRef,
  outcome: Schema.Literals(["processed", "failed", "ineligible", "cancelled"]),
  reason: Schema.optional(
    Schema.Literals([
      "generation-failed",
      "deleted",
      "suppressed",
      "disabled",
      "link-revoked",
      "stale-revision",
      "unavailable",
      "budget",
      "runtime-origin",
      "echo-origin",
      "invalid-output",
      "timeout",
      "output-too-large",
    ]),
  ),
  detail: Schema.optionalKey(Schema.Literal("too-large")),
}).check(
  Schema.makeFilter(
    (outcome) =>
      outcome.detail === undefined ||
      (outcome.outcome === "ineligible" && outcome.reason === "budget"),
  ),
);
export type InputOutcome = typeof InputOutcome.Type;

export const PassOutcomeCounts = Schema.Struct({
  processed: NonNegativeInt,
  failed: NonNegativeInt,
  ineligible: NonNegativeInt,
  cancelled: NonNegativeInt,
});
export type PassOutcomeCounts = typeof PassOutcomeCounts.Type;

export const DayDreamRun = Schema.Struct({
  runId: DayDreamRunId,
  purpose: RunPurpose,
  dueKey: TrimmedNonEmptyString,
  state: RunState,
  inputCount: NonNegativeInt,
  joinedRequests: NonNegativeInt,
  inputOutcomes: Schema.optional(Schema.Array(InputOutcome)),
  outcomeCounts: Schema.optionalKey(PassOutcomeCounts),
  changedAt: Schema.optionalKey(AccountRevision),
  requestedAt: Schema.optionalKey(IsoDateTime),
  passId: Schema.optionalKey(DayDreamPassId),
});
export type DayDreamRun = typeof DayDreamRun.Type;

export const PassState = Schema.Union([
  Schema.TaggedStruct("running", {}),
  Schema.TaggedStruct("done", {}),
  Schema.TaggedStruct("stopped", { reason: Schema.Literals(["no-progress", "replaced"]) }),
  Schema.TaggedStruct("cancelled", {}),
]);
export type PassState = typeof PassState.Type;

/** `total` counts only the captures that the pass can select at its start. */
export const DayDreamPass = Schema.Struct({
  passId: DayDreamPassId,
  purpose: RunPurpose,
  dueKey: TrimmedNonEmptyString,
  state: PassState,
  requestedAt: IsoDateTime,
  total: NonNegativeInt,
  outcomes: PassOutcomeCounts,
  batches: NonNegativeInt,
  joinedRequests: NonNegativeInt,
  openBatch: Schema.optionalKey(Schema.Struct({ runId: DayDreamRunId, state: RunState })),
  nextBatchAt: Schema.optionalKey(IsoDateTime),
});
export type DayDreamPass = typeof DayDreamPass.Type;

export const DayDreamBatchLine = Schema.Struct({
  runId: DayDreamRunId,
  dueKey: TrimmedNonEmptyString,
  requestedAt: Schema.optionalKey(IsoDateTime),
  state: RunState,
  inputCount: NonNegativeInt,
  outcomes: PassOutcomeCounts,
});
export type DayDreamBatchLine = typeof DayDreamBatchLine.Type;

export const ImportSelection = Schema.Struct({
  artifactKey: ArtifactKey,
  revision: ContentDigest,
  ranges: Schema.Array(UnitRange),
  fingerprint: ContentDigest,
  sourceKind: Schema.Literals(["memory", "plan", "project-reference", "transcript"]),
});
export type ImportSelection = typeof ImportSelection.Type;

export const ImportGrant = Schema.Struct({
  importGrantId: ImportGrantId,
  environmentId: EnvironmentId,
  bindingId: BindingId,
  previewId: ImportPreviewId,
  rootId: ProviderRootId,
  sharedProjectId: SharedProjectId,
  selections: Schema.Array(ImportSelection),
  generation: ImportGeneration,
  state: Schema.Literals(["authorized", "uploaded", "revoked"]),
  grantedBy: AccountId,
});
export type ImportGrant = typeof ImportGrant.Type;

export const AgentProposer = Schema.Union([
  Schema.TaggedStruct("thread-agent", { threadId: ThreadId, driver: ProviderDriverKind }),
  Schema.TaggedStruct("routine", { runId: DayDreamRunId }),
]);
export type AgentProposer = typeof AgentProposer.Type;

export const SetWorkScope = Schema.TaggedStruct("set-work-scope", {
  environmentId: EnvironmentId,
  localProjectId: ProjectId,
  expectedGeneration: LinkGeneration,
  workScopeId: Schema.NullOr(WorkScopeId),
});

export const CorrectMemory = Schema.TaggedStruct("correct-memory", {
  scope: RecordScope,
  statement: TrimmedNonEmptyString,
  supersedes: Schema.NullOr(RecordRef),
});

export const ForgetMemory = Schema.TaggedStruct("forget-memory", {
  record: RecordRef,
  previewDigest: ContentDigest,
});

export const ResolveReview = Schema.TaggedStruct("resolve-review", {
  reviewItem: RecordRef,
  resolution: Schema.Literals(["accept-candidate", "keep-current", "dismiss"]),
});

export const DecideProposal = Schema.TaggedStruct("decide-proposal", {
  proposal: RecordRef,
  sharedProjectId: SharedProjectId,
  decision: Schema.Literals(["accept", "reject"]),
});

export const DeleteScope = Schema.TaggedStruct("delete-scope", {
  scope: DeletionScope,
  previewDigest: ContentDigest,
});

export const DecideControlRequest = Schema.TaggedStruct("decide-control-request", {
  requestId: ControlRequestId,
  decision: Schema.Literals(["accept", "reject"]),
});

/**
 * Every protected control. The relay takes the actor from the authenticated user principal.
 * No member carries an actor, approval label or account id.
 * Agents and routines can store one of these only as a pending `ControlRequest`.
 */
export const UserControlCommand = Schema.Union([
  Schema.TaggedStruct("enable-shared-context", { limitBytes: PositiveInt }),
  Schema.TaggedStruct("set-storage-limit", { limitBytes: PositiveInt }),
  Schema.TaggedStruct("create-shared-project", { name: TrimmedNonEmptyString }),
  Schema.TaggedStruct("confirm-project-link", {
    environmentId: EnvironmentId,
    localProjectId: ProjectId,
    sharedProjectId: SharedProjectId,
    expectedGeneration: Schema.NullOr(LinkGeneration),
  }),
  SetWorkScope,
  Schema.TaggedStruct("unlink-project", {
    environmentId: EnvironmentId,
    localProjectId: ProjectId,
    expectedGeneration: LinkGeneration,
  }),
  Schema.TaggedStruct("set-capture", {
    target: Schema.Union([
      Schema.TaggedStruct("account", {}),
      Schema.TaggedStruct("link", { environmentId: EnvironmentId, localProjectId: ProjectId }),
    ]),
    enabled: Schema.Boolean,
  }),
  CorrectMemory,
  ForgetMemory,
  Schema.TaggedStruct("reverse-suppression", {
    suppressionId: SuppressionId,
    expectedChangedAt: AccountRevision,
  }),
  ResolveReview,
  DecideProposal,
  DeleteScope,
  Schema.TaggedStruct("set-routine", {
    enabled: Schema.Boolean,
    schedule: RoutineSchedule,
    profile: ProfileKeyForOldPeers,
  }),
  Schema.TaggedStruct("request-run-now", { purpose: RunPurpose }),
  Schema.TaggedStruct("set-exposure", { target: ExposureTarget, enabled: Schema.Boolean }),
  Schema.TaggedStruct("set-provider-root", {
    environmentId: EnvironmentId,
    kind: ProviderRootKind,
    canonicalPath: TrimmedNonEmptyString,
    originLabel: TrimmedNonEmptyString,
    layout: ProviderRootGrant.fields.layout,
    markdownKind: ProviderRootGrant.fields.markdownKind,
    enabled: Schema.Boolean,
  }),
  Schema.TaggedStruct("authorize-import", {
    environmentId: EnvironmentId,
    previewId: ImportPreviewId,
    rootId: ProviderRootId,
    sharedProjectId: SharedProjectId,
    selections: Schema.Array(ImportSelection),
  }),
  DecideControlRequest,
]);
export type UserControlCommand = typeof UserControlCommand.Type;

/** The members an agent or routine can store as a pending `ControlRequest`. Never a direct-only command. */
export const ProposableControlCommand = UserControlCommand;
export type ProposableControlCommand = UserControlCommand;

export const AgentDeletionScope = Schema.Union([
  SourceUnitsScope,
  ThreadHistoryScope,
  RecordDeletionScope,
  SharedProjectScope,
]);
export type AgentDeletionScope = typeof AgentDeletionScope.Type;

/** The six human-approved commands exposed through `cocode_shared_context_propose` (excludes `account-archive` and direct-only controls). */
export const AgentProposalCommand = Schema.Union([
  CorrectMemory,
  ForgetMemory,
  ResolveReview,
  DecideProposal,
  SetWorkScope,
  Schema.TaggedStruct("delete-scope", { scope: AgentDeletionScope, previewDigest: ContentDigest }),
]);
export type AgentProposalCommand = typeof AgentProposalCommand.Type;

export const THREAD_CAPTURE_EXCLUSION_LIMIT = 500;
export const THREAD_CAPTURE_MAX_THREAD_ID_BYTES = 4_096;
export const THREAD_CAPTURE_RECENT_REENABLES_LIMIT = 200;
export const THREAD_CAPTURE_REENABLES_MAX_BYTES = 256 * 1024;

const utf8Encoder = new TextEncoder();
const BoundedCaptureThreadId = ThreadId.check(
  Schema.makeFilter(
    (value) => utf8Encoder.encode(value).byteLength <= THREAD_CAPTURE_MAX_THREAD_ID_BYTES,
    { title: "ThreadCaptureThreadId" },
  ),
);

/** Controls only the signed-in user sends directly. They never enter `ControlRequest.command`. */
export const SetThreadCapture = Schema.TaggedStruct("set-thread-capture", {
  environmentId: EnvironmentId,
  threadId: BoundedCaptureThreadId,
  enabled: Schema.Boolean,
});
export const RenameSharedProject = Schema.TaggedStruct("rename-shared-project", {
  sharedProjectId: SharedProjectId,
  name: TrimmedNonEmptyString,
  expectedChangedAt: AccountRevision,
});
export const BATCH_CONTROL_ITEM_LIMIT = 50;
export const FORGET_BATCH_LIMIT = 50;

export const BatchRecordRefs = Schema.Array(RecordRef).check(
  Schema.isMinLength(1),
  Schema.isMaxLength(FORGET_BATCH_LIMIT),
);

/** Forgets every selected memory together under one `forget-batch-preview` digest. All or none apply. */
export const ForgetMemories = Schema.TaggedStruct("forget-memories", {
  records: BatchRecordRefs,
  previewDigest: ContentDigest,
});
export type ForgetMemories = typeof ForgetMemories.Type;

/** Accepted destructive `decide-control-request` items fail with `requires-reviewed-digest`. */
export const BatchControlItem = Schema.Union([
  CorrectMemory,
  ResolveReview,
  DecideProposal,
  DecideControlRequest,
  ForgetMemories,
]);
export type BatchControlItem = typeof BatchControlItem.Type;

/** Direct-only batch command executed best-effort under one account write lock. */
export const BatchControl = Schema.TaggedStruct("batch-control", {
  items: Schema.Array(BatchControlItem).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(BATCH_CONTROL_ITEM_LIMIT),
  ),
});
export type BatchControl = typeof BatchControl.Type;

export const DirectControlCommand = Schema.Union([
  SetThreadCapture,
  RenameSharedProject,
  BatchControl,
]);
export type DirectControlCommand = typeof DirectControlCommand.Type;

export const DirectAccountControlCommand = Schema.Union([
  ...ProposableControlCommand.members,
  ...DirectControlCommand.members,
]);
export type DirectAccountControlCommand = typeof DirectAccountControlCommand.Type;

/** Relay-owned fence row. A row exists only after the first exclusion and stays after re-enable. */
export const ThreadCapturePolicy = Schema.Struct({
  environmentId: EnvironmentId,
  threadId: ThreadId,
  excluded: Schema.Boolean,
  changedAt: AccountRevision,
  lastExcludedAt: AccountRevision,
});
export type ThreadCapturePolicy = typeof ThreadCapturePolicy.Type;

export const ThreadCaptureExclusion = Schema.Struct({
  environmentId: EnvironmentId,
  threadId: ThreadId,
  excludedAt: AccountRevision,
});
export type ThreadCaptureExclusion = typeof ThreadCaptureExclusion.Type;

export const ControlRequest = Schema.Struct({
  requestId: ControlRequestId,
  proposer: AgentProposer,
  environmentId: EnvironmentId,
  command: ProposableControlCommand,
  state: Schema.Literals(["pending", "accepted", "rejected"]),
  changedAt: AccountRevision,
});
export type ControlRequest = typeof ControlRequest.Type;

export const EntityRef = Schema.Union([
  Schema.TaggedStruct("record", { recordId: RecordId }),
  Schema.TaggedStruct("source", { sourceUnitId: SourceUnitId }),
  Schema.TaggedStruct("shared-project", { sharedProjectId: SharedProjectId }),
  Schema.TaggedStruct("link", { environmentId: EnvironmentId, localProjectId: ProjectId }),
  Schema.TaggedStruct("controls", {}),
  Schema.TaggedStruct("suppression", { suppressionId: SuppressionId }),
  Schema.TaggedStruct("deletion", { deletionId: DeletionId }),
  Schema.TaggedStruct("run", { runId: DayDreamRunId }),
  Schema.TaggedStruct("import-grant", { importGrantId: ImportGrantId }),
  Schema.TaggedStruct("control-request", { requestId: ControlRequestId }),
]);
export type EntityRef = typeof EntityRef.Type;

export const ChangeEntry = Schema.Struct({
  revision: AccountRevision,
  changeId: ChangeId,
  ref: EntityRef,
});
export type ChangeEntry = typeof ChangeEntry.Type;

export const ControlRejection = Schema.Literals([
  "capacity",
  "not-enabled",
  "not-found",
  "stale-preview",
  "stale-revision",
  "proposal-superseded",
  "link-conflict",
  "unknown-environment",
  "unqualified-profile",
  "invalid-schedule",
  "root-not-granted",
  "idempotency-conflict",
  "requires-reviewed-digest",
]);
export type ControlRejection = typeof ControlRejection.Type;

export const SingleControlOutcome = Schema.Union([
  Schema.TaggedStruct("applied", { refs: Schema.Array(EntityRef) }),
  Schema.TaggedStruct("replayed", { originalRevision: AccountRevision }),
  Schema.TaggedStruct("rejected", { reason: ControlRejection }),
  Schema.TaggedStruct("deletion-accepted", { deletionId: DeletionId, state: DeletionState }),
  Schema.TaggedStruct("run-joined", {
    runId: DayDreamRunId,
    state: RunState,
    passId: Schema.optionalKey(DayDreamPassId),
  }),
]);
export type SingleControlOutcome = typeof SingleControlOutcome.Type;

/** `items[i]` is the outcome of `BatchControl.items[i]`. Both arrays have the same length. */
export const ControlOutcome = Schema.Union([
  ...SingleControlOutcome.members,
  Schema.TaggedStruct("batch", {
    items: Schema.Array(SingleControlOutcome).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(BATCH_CONTROL_ITEM_LIMIT),
    ),
  }),
]);
export type ControlOutcome = typeof ControlOutcome.Type;

export const ControlEnvelope = Schema.Struct({
  idempotencyKey: IdempotencyKey,
  command: UserControlCommand,
});
export type ControlEnvelope = typeof ControlEnvelope.Type;

/** `reviewedPreviewDigest` approves a pending destructive request against a fresh preview. */
export const DirectAccountControlEnvelope = Schema.Struct({
  idempotencyKey: IdempotencyKey,
  command: DirectAccountControlCommand,
  reviewedPreviewDigest: Schema.optionalKey(ContentDigest),
});
export type DirectAccountControlEnvelope = typeof DirectAccountControlEnvelope.Type;

export const ControlReceipt = Schema.Struct({
  actor: AccountId,
  accountRevision: AccountRevision,
  outcome: ControlOutcome,
});
export type ControlReceipt = typeof ControlReceipt.Type;

export const ForgetPreview = Schema.Struct({
  record: RecordRef,
  units: Schema.Array(EvidenceRef),
  collateral: Schema.Array(
    Schema.Struct({
      record: RecordRef,
      outcome: Schema.Literals(["keeps-other-support", "remains-without-evidence"]),
    }),
  ),
  digest: ContentDigest,
});
export type ForgetPreview = typeof ForgetPreview.Type;

/** Union-closure preview over selected memories so `forget-memories` validates one combined digest. */
export const ForgetBatchPreview = Schema.Struct({
  records: BatchRecordRefs,
  units: ForgetPreview.fields.units,
  collateral: ForgetPreview.fields.collateral,
  digest: ContentDigest,
});
export type ForgetBatchPreview = typeof ForgetBatchPreview.Type;

export const DeletionPreview = Schema.Struct({
  scope: DeletionScope,
  unitCount: NonNegativeInt,
  derived: Schema.Array(
    Schema.Struct({
      record: RecordRef,
      outcome: Schema.Literals(["invalidated", "keeps-other-support"]),
    }),
  ),
  digest: ContentDigest,
  omitted: Schema.optionalKey(Schema.Struct({ derived: NonNegativeInt })),
});
export type DeletionPreview = typeof DeletionPreview.Type;

export const EnvironmentBindingView = Schema.Struct({
  environmentId: EnvironmentId,
  state: Schema.Literals(["bound", "relink-required", "revoked"]),
  bindingId: Schema.optionalKey(TrimmedNonEmptyString),
  lastSyncedRevision: Schema.NullOr(AccountRevision),
  sync: Schema.optionalKey(Schema.Struct({ revision: AccountRevision, receivedAt: IsoDateTime })),
});
export type EnvironmentBindingView = typeof EnvironmentBindingView.Type;

export const UsageView = Schema.Struct({
  storedBytes: NonNegativeInt,
  limitBytes: Schema.NullOr(PositiveInt),
  state: Schema.Literals(["ok", "near-limit", "uploads-paused"]),
});
export type UsageView = typeof UsageView.Type;

/** Sent by a relay that serves the matching feature. Absent keys mean the feature is unavailable there. */
export const OverviewCapabilities = Schema.Struct({
  summary: Schema.optionalKey(Schema.Boolean),
  suppressionPages: Schema.optionalKey(Schema.Boolean),
  threadCaptureExclusion: Schema.optionalKey(Schema.Boolean),
  renameSharedProject: Schema.optionalKey(Schema.Boolean),
  reviewedPreviewDigest: Schema.optionalKey(Schema.Boolean),
  batchControl: Schema.optionalKey(Schema.Boolean),
});
export type OverviewCapabilities = typeof OverviewCapabilities.Type;

export const OVERVIEW_SUPPRESSION_LIMIT = 50;

export const AccountOverview = Schema.Struct({
  accountId: AccountId,
  revision: AccountRevision,
  controls: AccountControlState,
  sharedProjects: Schema.Array(SharedProject),
  links: Schema.Array(ProjectLink),
  environments: Schema.Array(EnvironmentBindingView),
  runs: Schema.Array(DayDreamRun),
  passes: Schema.optionalKey(Schema.Array(DayDreamPass)),
  olderRunCount: Schema.optionalKey(NonNegativeInt),
  olderRunCountWithoutPass: Schema.optionalKey(NonNegativeInt),
  dueNow: Schema.optionalKey(Schema.Struct({ dueKey: TrimmedNonEmptyString, dueAt: IsoDateTime })),
  readAt: Schema.optionalKey(IsoDateTime),
  deletions: Schema.Array(Deletion),
  suppressions: Schema.Array(Suppression),
  pendingRequests: Schema.Array(ControlRequest),
  reviewItems: NonNegativeInt,
  planProposals: Schema.optionalKey(NonNegativeInt),
  usage: UsageView,
  omitted: Schema.optionalKey(
    Schema.Struct({
      deletions: NonNegativeInt,
      suppressions: Schema.optionalKey(NonNegativeInt),
      runInputs: Schema.optionalKey(NonNegativeInt),
    }),
  ),
  excludedThreads: Schema.optionalKey(
    Schema.Array(ThreadCaptureExclusion).check(Schema.isMaxLength(THREAD_CAPTURE_EXCLUSION_LIMIT)),
  ),
  capabilities: Schema.optionalKey(OverviewCapabilities),
});
export type AccountOverview = typeof AccountOverview.Type;

export const SourceBody = Schema.Struct({
  manifest: SourceUnitManifest,
  maskedText: Schema.String,
});
export type SourceBody = typeof SourceBody.Type;

export const RECORD_IDS_LIMIT = 50;

export const SuppressionsQuery = Schema.TaggedStruct("suppressions", {
  after: Schema.NullOr(SuppressionId),
  afterChangedAt: Schema.optionalKey(AccountRevision),
  limit: PositiveInt.check(Schema.isLessThanOrEqualTo(OVERVIEW_SUPPRESSION_LIMIT)),
});
export type SuppressionsQuery = typeof SuppressionsQuery.Type;

export const SuppressionsResult = Schema.TaggedStruct("suppressions", {
  suppressions: Schema.Array(Suppression).check(Schema.isMaxLength(OVERVIEW_SUPPRESSION_LIMIT)),
  next: Schema.NullOr(SuppressionId),
});
export type SuppressionsResult = typeof SuppressionsResult.Type;

export const AccountQuery = Schema.Union([
  Schema.TaggedStruct("overview", { summary: Schema.optionalKey(Schema.Boolean) }),
  Schema.TaggedStruct("record", { recordId: RecordId }),
  Schema.TaggedStruct("run", { runId: DayDreamRunId }),
  Schema.TaggedStruct("pass", { passId: DayDreamPassId }),
  Schema.TaggedStruct("import-grants", {
    environmentId: Schema.NullOr(EnvironmentId),
    after: Schema.NullOr(ImportGrantId),
    limit: PositiveInt,
    previewId: Schema.optional(ImportPreviewId),
  }),
  Schema.TaggedStruct("records", {
    sharedProjectId: Schema.NullOr(SharedProjectId),
    kinds: Schema.Array(SharedRecordKind),
    after: Schema.NullOr(RecordId),
    limit: PositiveInt,
  }),
  Schema.TaggedStruct("record-ids", {
    recordIds: Schema.Array(RecordId).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(RECORD_IDS_LIMIT),
    ),
  }),
  Schema.TaggedStruct("work-scopes", {
    environmentId: EnvironmentId,
    localProjectId: ProjectId,
    expectedGeneration: LinkGeneration,
    after: Schema.NullOr(WorkScopeId),
    limit: PositiveInt.check(Schema.isLessThanOrEqualTo(50)),
  }),
  Schema.TaggedStruct("forget-preview", { record: RecordRef }),
  Schema.TaggedStruct("forget-batch-preview", { records: BatchRecordRefs }),
  Schema.TaggedStruct("deletion-preview", {
    scope: DeletionScope,
    summary: Schema.optionalKey(Schema.Boolean),
  }),
  Schema.TaggedStruct("source", { sourceUnitId: SourceUnitId }),
  SuppressionsQuery,
]);
export type AccountQuery = typeof AccountQuery.Type;

export const AccountQueryEnvelope = Schema.Struct({ query: AccountQuery });
export type AccountQueryEnvelope = typeof AccountQueryEnvelope.Type;

export const AccountQueryResult = Schema.Union([
  Schema.TaggedStruct("not-found", {}),
  Schema.TaggedStruct("overview", { overview: AccountOverview }),
  Schema.TaggedStruct("run", { run: DayDreamRun }),
  Schema.TaggedStruct("pass", { pass: DayDreamPass, batches: Schema.Array(DayDreamBatchLine) }),
  Schema.TaggedStruct("record", { record: SharedRecord }),
  Schema.TaggedStruct("import-grants", {
    grants: Schema.Array(ImportGrant),
    next: Schema.NullOr(ImportGrantId),
  }),
  Schema.TaggedStruct("records", {
    records: Schema.Array(SharedRecord),
    next: Schema.NullOr(RecordId),
    accountRevision: Schema.optionalKey(AccountRevision),
    suppressions: Schema.optionalKey(Schema.Array(Suppression)),
  }),
  Schema.TaggedStruct("work-scopes", {
    link: ProjectLink,
    scopes: Schema.Array(WorkScope).check(Schema.isMaxLength(50)),
    next: Schema.NullOr(WorkScopeId),
  }),
  Schema.TaggedStruct("forget-preview", { preview: ForgetPreview }),
  Schema.TaggedStruct("forget-batch-preview", { preview: ForgetBatchPreview }),
  Schema.TaggedStruct("deletion-preview", { preview: DeletionPreview }),
  Schema.TaggedStruct("source", { source: SourceBody }),
  SuppressionsResult,
  Schema.TaggedStruct("not-enabled", {}),
]);
export type AccountQueryResult = typeof AccountQueryResult.Type;

export const ModelCandidate = Schema.Union([
  Schema.TaggedStruct("memory", {
    scope: RecordScope,
    claim: TrimmedNonEmptyString,
    certainty: Schema.Literals(["clear", "uncertain"]),
    evidence: Schema.Array(EvidenceRef),
    supersedes: Schema.NullOr(RecordRef),
  }),
  Schema.TaggedStruct("progress", {
    sharedProjectId: SharedProjectId,
    planItemKey: PlanItemKey,
    state: Schema.Literals(["in-progress", "done"]),
    evidenceClass: ProgressEvidenceClass,
    evidence: Schema.Array(EvidenceRef),
  }),
  Schema.TaggedStruct("plan-change", {
    sharedProjectId: SharedProjectId,
    baseAccepted: Schema.NullOr(RecordRef),
    items: Schema.Array(PlanItem),
    evidence: Schema.Array(EvidenceRef),
  }),
  Schema.TaggedStruct("working-snapshot", {
    workScope: WorkScope,
    summary: TrimmedNonEmptyString,
    covers: Schema.Array(SourceRevisionRef),
    gaps: Schema.Array(CoverageGap),
  }),
]);
export type ModelCandidate = typeof ModelCandidate.Type;

export const EnvironmentBatch = Schema.Union([
  Schema.TaggedStruct("captured", { items: Schema.Array(SourceUnitManifest) }),
  Schema.TaggedStruct("imported", {
    importGrantId: ImportGrantId,
    items: Schema.Array(SourceUnitManifest),
  }),
  Schema.TaggedStruct("run-result", {
    runId: DayDreamRunId,
    claimEpoch: ClaimEpoch,
    candidates: Schema.Array(ModelCandidate),
    outcomes: Schema.Array(InputOutcome),
  }),
  Schema.TaggedStruct("propose-control", {
    proposer: AgentProposer,
    command: ProposableControlCommand,
    localProjectId: Schema.optionalKey(ProjectId),
  }),
]);
export type EnvironmentBatch = typeof EnvironmentBatch.Type;

export const PublicationEnvelope = Schema.Struct({
  idempotencyKey: IdempotencyKey,
  batch: EnvironmentBatch,
});
export type PublicationEnvelope = typeof PublicationEnvelope.Type;

export const PublicationRejection = Schema.Literals([
  "link-inactive",
  "link-generation-stale",
  "capture-disabled-after-capture",
  "deleted-source",
  "suppressed-evidence",
  "stale-claim",
  "routine-disabled",
  "expected-revision-conflict",
  "grant-mismatch",
  "runtime-origin",
  "out-of-scope",
  "integrity-mismatch",
]);
export type PublicationRejection = typeof PublicationRejection.Type;

export const PublicationHold = Schema.Literals(["capacity", "incomplete-upload", "recovery-hold"]);
export type PublicationHold = typeof PublicationHold.Type;

export const ItemResult = Schema.Union([
  Schema.TaggedStruct("published", { ref: EntityRef }),
  Schema.TaggedStruct("duplicate", { ref: EntityRef }),
  Schema.TaggedStruct("review", { ref: EntityRef }),
  Schema.TaggedStruct("proposal", { ref: EntityRef }),
  Schema.TaggedStruct("preserved-correction", { correction: RecordRef }),
  Schema.TaggedStruct("rejected", { reason: PublicationRejection }),
  Schema.TaggedStruct("held", { reason: PublicationHold }),
]);
export type ItemResult = typeof ItemResult.Type;

export const PublicationReceipt = Schema.Struct({
  accountRevision: AccountRevision,
  replayed: Schema.Boolean,
  items: Schema.Array(Schema.Struct({ index: NonNegativeInt, result: ItemResult })),
});
export type PublicationReceipt = typeof PublicationReceipt.Type;

export const StagedChunk = Schema.Struct({
  manifest: SourceUnitManifest,
  index: NonNegativeInt,
  digest: ContentDigest,
  base64: Schema.String,
});
export type StagedChunk = typeof StagedChunk.Type;

export const PullRequest = Schema.Struct({
  cursor: Schema.NullOr(SyncCursor),
  limit: PositiveInt,
});
export type PullRequest = typeof PullRequest.Type;

export const PullResult = Schema.Union([
  Schema.TaggedStruct("changes", {
    epoch: SyncEpoch,
    entries: Schema.Array(ChangeEntry),
    through: AccountRevision,
    throughChangeId: Schema.NullOr(ChangeId),
    head: AccountRevision,
    headChangeId: Schema.NullOr(ChangeId),
  }),
  Schema.TaggedStruct("snapshot-required", {
    epoch: SyncEpoch,
    reason: Schema.Literals([
      "no-cursor",
      "epoch-changed",
      "below-log-floor",
      "revision-too-large",
    ]),
  }),
]);
export type PullResult = typeof PullResult.Type;

export const SnapshotRequest = Schema.Union([
  Schema.Struct({
    after: Schema.Null,
    position: Schema.optional(SyncCursor),
    limit: PositiveInt,
  }),
  Schema.Struct({ after: EntityRef, position: SyncCursor, limit: PositiveInt }),
]);
export type SnapshotRequest = typeof SnapshotRequest.Type;

export const SnapshotPage = Schema.Struct({
  epoch: SyncEpoch,
  revision: AccountRevision,
  changeId: Schema.NullOr(ChangeId),
  refs: Schema.Array(EntityRef),
  nextAfter: Schema.NullOr(EntityRef),
});
export type SnapshotPage = typeof SnapshotPage.Type;

export const HydrateRequest = Schema.Struct({
  refs: Schema.Array(EntityRef),
  sourceBodies: Schema.Literals(["none", "bounded"]),
});
export type HydrateRequest = typeof HydrateRequest.Type;

export const HydratedEntity = Schema.Union([
  Schema.TaggedStruct("record", { record: SharedRecord }),
  Schema.TaggedStruct("source", {
    manifest: SourceUnitManifest,
    maskedText: Schema.NullOr(Schema.String),
  }),
  Schema.TaggedStruct("shared-project", { project: SharedProject }),
  Schema.TaggedStruct("link", { link: ProjectLink }),
  Schema.TaggedStruct("controls", {
    controls: AccountControlState,
    threadCapturePolicies: Schema.optionalKey(Schema.Array(ThreadCapturePolicy)),
  }),
  Schema.TaggedStruct("suppression", { suppression: Suppression }),
  Schema.TaggedStruct("deletion", { deletion: Deletion }),
  Schema.TaggedStruct("run", { run: DayDreamRun }),
  Schema.TaggedStruct("import-grant", { grant: ImportGrant }),
  Schema.TaggedStruct("control-request", { request: ControlRequest }),
  Schema.TaggedStruct("tombstone", { ref: EntityRef, changedAt: AccountRevision }),
]);
export type HydratedEntity = typeof HydratedEntity.Type;

export const HydrateResult = Schema.Struct({
  revision: AccountRevision,
  epoch: SyncEpoch,
  changeId: Schema.NullOr(ChangeId),
  entities: Schema.Array(Schema.Struct({ changedAt: AccountRevision, entity: HydratedEntity })),
});
export type HydrateResult = typeof HydrateResult.Type;

export const BindingView = Schema.Struct({
  accountId: AccountId,
  environmentId: EnvironmentId,
  bindingId: BindingId,
  enabled: Schema.Boolean,
  epoch: SyncEpoch,
  head: AccountRevision,
  headChangeId: Schema.NullOr(ChangeId),
});
export type BindingView = typeof BindingView.Type;

export const BindingQuery = Schema.Struct({
  cursor: Schema.optionalKey(Schema.fromJsonString(SyncCursor)),
});

export const ClaimRequest = Schema.Struct({
  purpose: RunPurpose,
  claimGate: Schema.optionalKey(Schema.Literal(true)),
});
export type ClaimRequest = typeof ClaimRequest.Type;

export const ClaimResult = Schema.Union([
  Schema.TaggedStruct("claimed", {
    run: DayDreamRun,
    claimEpoch: ClaimEpoch,
    leaseExpiresAt: IsoDateTime,
    relayNow: Schema.optionalKey(IsoDateTime),
    inputs: Schema.Array(EvidenceRef),
    contextRecords: Schema.Array(SharedRecord),
  }),
  Schema.TaggedStruct("nothing-due", { nextDueAt: Schema.optionalKey(IsoDateTime) }),
  Schema.TaggedStruct("held-by-other", { runId: DayDreamRunId }),
  Schema.TaggedStruct("ineligible", {
    reason: Schema.Literals(["routine-disabled", "no-active-link"]),
  }),
]);
export type ClaimResult = typeof ClaimResult.Type;

export const RenewClaimRequest = Schema.Struct({
  runId: DayDreamRunId,
  claimEpoch: ClaimEpoch,
});
export type RenewClaimRequest = typeof RenewClaimRequest.Type;

export const RenewClaimResult = Schema.Union([
  Schema.TaggedStruct("renewed", {
    leaseExpiresAt: IsoDateTime,
    relayNow: Schema.optionalKey(IsoDateTime),
  }),
  Schema.TaggedStruct("fenced", {
    reason: Schema.Literals(["reassigned", "expired", "routine-disabled", "cancelled"]),
  }),
]);
export type RenewClaimResult = typeof RenewClaimResult.Type;

export const DayDreamReadiness = Schema.Union([
  Schema.TaggedStruct("ready", {
    provider: TrimmedNonEmptyString,
    model: TrimmedNonEmptyString,
    replaces: Schema.NullOr(TrimmedNonEmptyString),
  }),
  Schema.TaggedStruct("unavailable", {
    reason: Schema.Literals(["not-ready", "off", "settings-unreadable"]),
    provider: Schema.NullOr(TrimmedNonEmptyString),
  }),
]);
export type DayDreamReadiness = typeof DayDreamReadiness.Type;
