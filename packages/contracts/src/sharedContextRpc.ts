import * as Schema from "effect/Schema";
import {
  EnvironmentId,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  RunId,
  ThreadId,
} from "./baseSchemas.ts";
import {
  AccountId,
  AccountRevision,
  ArtifactKey,
  BindingId,
  ContentDigest,
  DayDreamReadiness,
  ImportGeneration,
  ImportGrantId,
  ImportPreviewId,
  MaskedRange,
  ProviderRootId,
  PublicationHold,
  PublicationRejection,
  RecordRef,
  SharedProjectId,
  SyncEpoch,
  UnitRange,
} from "./sharedContext.ts";

export const PartitionHoldReason = Schema.Literals([
  "unlinked",
  "account-switched",
  "revoked",
  "relink-required",
  "recovery-hold",
]);
export type PartitionHoldReason = typeof PartitionHoldReason.Type;

export const SharedContextStatusInput = Schema.Struct({
  projectId: ProjectId,
  accountId: Schema.optionalKey(AccountId),
  threadId: Schema.optionalKey(ThreadId),
  memoryRunId: Schema.optional(RunId),
});
const ProjectMemoryDelivery = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("sent"),
    threadId: ThreadId,
    runId: RunId,
    memories: Schema.Array(
      Schema.Struct({ ref: RecordRef, statement: Schema.NullOr(Schema.String) }),
    ),
  }),
  Schema.Struct({
    kind: Schema.Literals([
      "no-match",
      "already-delivered",
      "not-sent",
      "sync-pending",
      "exposure-off",
    ]),
    threadId: ThreadId,
    runId: RunId,
  }),
]);
export const SharedContextStatusResult = Schema.Struct({
  projectId: ProjectId,
  localProjects: Schema.Array(Schema.Struct({ localProjectId: ProjectId, name: Schema.String })),
  distillOffers: Schema.Tuple([]),
  dayDream: Schema.optionalKey(DayDreamReadiness),
  relayUnreachable: Schema.optionalKey(Schema.Boolean),
  availability: Schema.Union([
    Schema.Struct({ kind: Schema.Literal("signed-out") }),
    Schema.Struct({ kind: Schema.Literal("relink-required") }),
    Schema.Struct({
      kind: Schema.Literal("held"),
      accountId: AccountId,
      reason: PartitionHoldReason,
    }),
    Schema.Struct({
      kind: Schema.Literal("active"),
      accountId: AccountId,
      mode: Schema.Literals(["snapshot-needed", "reconciling", "current", "relay-unreachable"]),
      lastSyncedRevision: Schema.NullOr(AccountRevision),
    }),
  ]),
  link: Schema.Union([
    Schema.Struct({ kind: Schema.Literal("unlinked") }),
    Schema.Struct({
      kind: Schema.Literal("linked"),
      sharedProjectId: SharedProjectId,
      captureEnabled: Schema.Boolean,
    }),
  ]),
  projectMemoryDelivery: Schema.optionalKey(ProjectMemoryDelivery),
  threadCapture: Schema.optionalKey(
    Schema.Struct({
      threadId: ThreadId,
      excluded: Schema.Boolean,
      appliedAt: AccountRevision,
      bindingId: Schema.optionalKey(BindingId),
      epoch: Schema.optionalKey(SyncEpoch),
    }),
  ),
  uploads: Schema.Struct({
    pending: NonNegativeInt,
    rejected: NonNegativeInt,
    held: Schema.Array(Schema.Struct({ reason: PublicationHold, count: NonNegativeInt })),
    rejectedReasons: Schema.optionalKey(
      Schema.Array(Schema.Struct({ reason: PublicationRejection, count: NonNegativeInt })),
    ),
  }),
});
export type SharedContextStatusResult = typeof SharedContextStatusResult.Type;

export const SharedContextPreviewInput = Schema.Struct({
  projectId: ProjectId,
  rootId: ProviderRootId,
  continuation: Schema.optional(Schema.String),
});
const Artifact = Schema.Struct({
  artifactKey: ArtifactKey,
  rootId: ProviderRootId,
  relativePath: Schema.String,
  format: Schema.String,
  parserVersion: Schema.String,
  byteLength: NonNegativeInt,
  revision: ContentDigest,
  sourceKind: Schema.optional(
    Schema.Literals(["memory", "plan", "project-reference", "transcript"]),
  ),
});
export const SharedContextPreviewEntry = Schema.Struct({
  accountId: AccountId,
  previewId: ImportPreviewId,
  environmentId: EnvironmentId,
  bindingId: BindingId,
  sharedProjectId: SharedProjectId,
  generation: ImportGeneration,
  artifact: Artifact,
  fingerprint: ContentDigest,
  reviewedMaskedText: Schema.String,
  textComplete: Schema.Boolean,
  maskedByteLength: NonNegativeInt,
  nextTextOffset: Schema.NullOr(NonNegativeInt),
  masking: Schema.Array(MaskedRange),
  sourceKind: Schema.Literals(["memory", "plan", "project-reference", "transcript", "unsupported"]),
  ranges: Schema.Array(UnitRange),
});
export type SharedContextPreviewEntry = typeof SharedContextPreviewEntry.Type;
const ScanOutcome = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("artifact"), artifact: Artifact }),
  Schema.Struct({
    kind: Schema.Literals(["excluded", "unreadable", "unsupported"]),
    relativePath: Schema.String,
    reason: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("limit"),
    relativePath: Schema.String,
    bound: Schema.String,
  }),
]);
export const SharedContextUnavailableReason = Schema.Literals([
  "relay-unreachable",
  "authority-revoked",
  "relink-required",
  "not-enabled",
  "recovery-hold",
  "protocol-error",
  "snapshot-changed",
  "policy",
  "capacity",
  "integrity",
  "connection-changed",
  "root-revoked",
  "binding-mismatch",
  "root-unavailable",
  "root-changed",
  "invalid-continuation",
  "capability-unavailable",
  "scan-capacity",
  "invalid-limits",
  "randomness-unavailable",
  "not-linked",
  "partition-held",
  "no-cache",
  "root-not-granted",
  "grant-not-authorized",
  "new-preview-required",
  "invalid-text-range",
]);
export type SharedContextUnavailableReason = typeof SharedContextUnavailableReason.Type;
const Unavailable = Schema.Struct({
  kind: Schema.Literal("unavailable"),
  reason: SharedContextUnavailableReason,
});
export const SharedContextPreviewResult = Schema.Union([
  Unavailable,
  Schema.Struct({
    kind: Schema.Literal("preview"),
    previewId: ImportPreviewId,
    rootId: ProviderRootId,
    atRevision: AccountRevision,
    entries: Schema.Array(SharedContextPreviewEntry),
    outcomes: Schema.Array(ScanOutcome),
    coverage: Schema.Literals(["complete", "partial"]),
    continuation: Schema.NullOr(Schema.String),
    limitations: Schema.Array(Schema.String),
    omittedEntries: NonNegativeInt,
    omittedOutcomes: NonNegativeInt,
    responseMaxBytes: PositiveInt,
    volume: Schema.Struct({
      visitedEntries: NonNegativeInt,
      contentFilesRead: NonNegativeInt,
      contentBytesRead: NonNegativeInt,
      reviewedBytes: NonNegativeInt,
    }),
  }),
]);
export type SharedContextPreviewResult = typeof SharedContextPreviewResult.Type;
export const SharedContextPreviewTextInput = Schema.Struct({
  previewId: ImportPreviewId,
  artifactKey: ArtifactKey,
  offset: NonNegativeInt,
  maxBytes: PositiveInt.check(Schema.isLessThanOrEqualTo(65_536)),
});
export const SharedContextPreviewTextResult = Schema.Union([
  Unavailable,
  Schema.Struct({
    kind: Schema.Literal("text"),
    previewId: ImportPreviewId,
    artifactKey: ArtifactKey,
    fingerprint: ContentDigest,
    offsetUnit: Schema.Literal("masked-utf8-bytes"),
    offset: NonNegativeInt,
    nextOffset: Schema.NullOr(NonNegativeInt),
    maskedText: Schema.String,
    maskedByteLength: NonNegativeInt,
  }),
]);
export type SharedContextPreviewTextResult = typeof SharedContextPreviewTextResult.Type;
export const SharedContextEnqueueImportInput = Schema.Struct({
  previewId: ImportPreviewId,
  importGrantId: ImportGrantId,
});
export const SharedContextEnqueueImportResult = Schema.Union([
  Unavailable,
  Schema.Struct({ kind: Schema.Literal("queued"), units: NonNegativeInt }),
  Schema.Struct({
    kind: Schema.Literal("new-preview-required"),
    artifactKeys: Schema.Array(ArtifactKey),
  }),
]);
export type SharedContextEnqueueImportResult = typeof SharedContextEnqueueImportResult.Type;
export const SharedContextLocalDeletionInput = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("thread"),
    threadId: ThreadId,
    accountId: Schema.optionalKey(AccountId),
  }),
  Schema.Struct({
    kind: Schema.Literal("project"),
    projectId: ProjectId,
    accountId: Schema.optionalKey(AccountId),
  }),
]);
export const SharedContextLocalDeletionResult = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("no-shared-history"),
    verified: Schema.optionalKey(Schema.Boolean),
    accountId: Schema.optionalKey(AccountId),
  }),
  Schema.Struct({
    kind: Schema.Literal("shared-history-retained"),
    deletionControl: Schema.Literal("account-controls"),
    accountId: Schema.optionalKey(AccountId),
    projects: Schema.Array(
      Schema.Struct({ sharedProjectId: SharedProjectId, sourceUnits: NonNegativeInt }),
    ),
  }),
]);
export type SharedContextLocalDeletionResult = typeof SharedContextLocalDeletionResult.Type;
export const SharedContextRemoveHeldInput = Schema.Struct({ accountId: AccountId });
export class SharedContextEnvironmentError extends Schema.TaggedError<SharedContextEnvironmentError>()(
  "SharedContextEnvironmentError",
  { operation: Schema.String, message: Schema.String },
) {}
