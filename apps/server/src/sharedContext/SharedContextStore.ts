import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as Hex from "effect/encoding/Hex";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";
import {
  EnvironmentId,
  ProjectId,
  RunId,
  ScheduledTaskId,
  ThreadId,
  TurnItemId,
  NonNegativeInt,
  PositiveInt,
} from "@cocode/contracts/baseSchemas";
import {
  AccountId,
  AccountRevision,
  BindingId,
  ChangeId,
  SyncEpoch,
  MaskedRange,
  HydratedEntity,
  SyncCursor,
  type AccountControlState,
  type SharedRecord,
  type ThreadCapturePolicy,
  type EntityRef,
  ArtifactKey,
  ContentDigest,
  ImportGeneration,
  ImportSelection,
  CoverageGap,
  ImportPreviewId,
  ItemResult,
  LinkGeneration,
  ProviderRootId,
  RecordRef,
  SharedProjectId,
  SourceOrigin,
  SourceUnitId,
  SourceUnitManifest,
  ProjectLink,
  PublicationHold,
  PublicationRejection,
  WorkScopeId,
} from "@cocode/contracts/sharedContext";
import { PartitionHoldReason } from "@cocode/contracts/sharedContextRpc";
import { sourceDeletedBy, type CachedSource, type CacheSnapshot } from "./brief.ts";
import {
  acceptsThreadCapturedUnit,
  maskCredentials,
  planChunks,
  SOURCE_CHUNK_BYTES,
  type MaskedText,
} from "@cocode/shared/sharedContext/capture";
import {
  ARTIFACT_FORMATS,
  parseArtifact,
  type PreviewEntry,
} from "@cocode/shared/sharedContext/importArtifacts";
import type { CachedEntity, PartitionMode, PartitionState } from "./sync.ts";
import { deliveryGate, publishGate, entityKey, mergeEntity } from "./sync.ts";

import { SharedContextStoreError, DeliveryId } from "./SharedContextTypes.ts";

export interface CapturedUnit {
  readonly accountId: AccountId;
  readonly manifest: SourceUnitManifest;
  readonly body: MaskedText;
}

export interface PendingUpload {
  readonly itemId: string;
  readonly manifest: SourceUnitManifest;
  readonly chunks: ReadonlyArray<{ readonly index: number; readonly bytes: Uint8Array }>;
}

export const DeliveryState = Schema.Literals([
  "selected",
  "pending",
  "delivered",
  "stale",
  "unavailable",
]);
export type DeliveryState = typeof DeliveryState.Type;
const Delivered = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("record"), ref: RecordRef }),
  Schema.Struct({
    kind: Schema.Literal("source"),
    sourceUnitId: SourceUnitManifest.fields.sourceUnitId,
  }),
]);
export const DeliveryChannel = Schema.Literals(["turn", "retrieval"]);
export type DeliveryChannel = typeof DeliveryChannel.Type;
const SourceCitationBindingSchema = Schema.Struct({
  citation: Schema.String,
  sourceUnitId: SourceUnitManifest.fields.sourceUnitId,
});
const TurnReceipt = Schema.Struct({
  runId: RunId,
  projectId: ProjectId,
  sharedProjectId: SharedProjectId,
  linkGeneration: LinkGeneration,
  bindingId: BindingId,
  epoch: Schema.NullOr(SyncEpoch),
  scheduledTaskId: Schema.optionalKey(ScheduledTaskId),
  reason: Schema.optionalKey(
    Schema.Literals(["no-match", "already-delivered", "exposure-off", "sync-pending"]),
  ),
  memories: Schema.Array(RecordRef),
  completeRecordsOnly: Schema.Boolean,
});
export const DeliveryRecord = Schema.Struct({
  accountId: AccountId,
  deliveryId: DeliveryId,
  threadId: ThreadId,
  state: DeliveryState,
  delivered: Schema.Array(Delivered),
  atRevision: Schema.NullOr(AccountRevision),
  contextKey: Schema.optionalKey(Schema.String),
  channel: Schema.optionalKey(DeliveryChannel),
  turn: Schema.optionalKey(TurnReceipt),
  sourceCitations: Schema.optionalKey(Schema.Array(SourceCitationBindingSchema)),
});
export type DeliveryRecord = typeof DeliveryRecord.Type;
export const UploadSummary = Schema.Struct({
  pending: NonNegativeInt,
  held: Schema.Array(Schema.Struct({ reason: PublicationHold, count: NonNegativeInt })),
  rejected: NonNegativeInt,
  rejectedReasons: Schema.Array(
    Schema.Struct({ reason: PublicationRejection, count: NonNegativeInt }),
  ),
});
export type UploadSummary = typeof UploadSummary.Type;
export const RetainedHistory = Schema.Struct({
  sources: Schema.Array(SourceUnitManifest),
  links: Schema.Array(ProjectLink),
});
export type RetainedHistory = typeof RetainedHistory.Type;

export interface StoredPreview {
  readonly accountId: AccountId;
  readonly previewId: ImportPreviewId;
  readonly rootId: ProviderRootId;
  readonly entries: ReadonlyArray<PreviewEntry>;
  readonly bytes: ReadonlyMap<ArtifactKey, Uint8Array>;
}

export const ObservedHead = Schema.Struct({
  bindingId: BindingId,
  epoch: SyncEpoch,
  head: AccountRevision,
});
export type ObservedHead = typeof ObservedHead.Type;

export const knownHeadAhead = (input: {
  readonly applied: AccountRevision | null;
  readonly bindingId: BindingId;
  readonly epoch: SyncEpoch | null;
  readonly observed: ObservedHead | null;
}): boolean =>
  input.observed !== null &&
  input.observed.bindingId === input.bindingId &&
  (input.epoch === null || input.observed.epoch === input.epoch) &&
  (input.applied === null || input.observed.head > input.applied);

export interface ScopedCacheKey {
  readonly accountId: AccountId;
  readonly cursor: AccountRevision;
  readonly sharedProjectId: SharedProjectId | null;
  readonly bodyEpoch: number;
  readonly sources: "full" | "project-only";
}

const TurnReadHint = Schema.Struct({
  threadId: ThreadId,
  branch: Schema.NullOr(Schema.String),
  defaultBranch: Schema.optional(Schema.NullOr(Schema.String)),
  probeDefaultBranch: Schema.optionalKey(Schema.Boolean),
  explicitWorkScope: Schema.NullOr(WorkScopeId),
});
export type TurnReadHint = typeof TurnReadHint.Type;
const decodeTurnSources = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ source: Schema.Literals(["full", "branch"]) })),
);

export type ActivePartitionState = Extract<PartitionState, { readonly kind: "active" }>;

export interface PartitionWithObservedHead {
  readonly partition: PartitionState;
  readonly observedHead: ObservedHead | null;
}

export type FreshStoreSnapshot =
  | { readonly kind: "signed-out" }
  | {
      readonly kind: "partition-held";
      readonly accountId: AccountId;
      readonly partitions: ReadonlyArray<PartitionState>;
    }
  | {
      readonly kind: "withheld";
      readonly accountId: AccountId;
      readonly partition: ActivePartitionState;
      readonly applied: AccountRevision | null;
      readonly observedHead: AccountRevision;
      readonly link: ProjectLink | null;
      readonly controls: AccountControlState | null;
    }
  | {
      readonly kind: "no-cache";
      readonly accountId: AccountId;
      readonly partition: ActivePartitionState;
    }
  | {
      readonly kind: "not-linked";
      readonly accountId: AccountId;
      readonly partition: ActivePartitionState;
      readonly controls: AccountControlState | null;
    }
  | {
      readonly kind: "view";
      readonly accountId: AccountId;
      readonly partition: ActivePartitionState;
      readonly link: ProjectLink;
      readonly cache: CacheSnapshot;
      readonly branchCandidate?: true;
    };

export interface BodyFetchLinkWitness {
  readonly environmentId: EnvironmentId;
  readonly localProjectId: ProjectId;
  readonly sharedProjectId: SharedProjectId;
  readonly generation: LinkGeneration;
}

export interface BodyFetchWitness {
  readonly bindingId: BindingId;
  readonly accountId: AccountId;
  readonly epoch: SyncEpoch;
  readonly sourceUnitId: SourceUnitId;
  readonly changedAt: AccountRevision;
  readonly contentDigest: ContentDigest;
  readonly byteLength: number;
  readonly link?: BodyFetchLinkWitness;
}

export type BodyFetchAnswer =
  | { readonly kind: "tombstone"; readonly responseEpoch?: SyncEpoch }
  | {
      readonly kind: "body";
      readonly sourceUnitId: SourceUnitId;
      readonly changedAt: AccountRevision;
      readonly responseEpoch?: SyncEpoch;
      readonly maskedText: string | null;
      readonly bodyDigest: ContentDigest | null;
      readonly bodyByteLength: number | null;
    };

export type BodyFetchVerdict =
  | { readonly kind: "store"; readonly maskedText: string }
  | {
      readonly kind: "discard";
      readonly reason:
        | "tombstone"
        | "row-changed"
        | "suppressed"
        | "deleted"
        | "link-changed"
        | "binding-changed"
        | "account-changed"
        | "epoch-changed"
        | "partition-held"
        | "head-ahead"
        | "other-source"
        | "revision-changed"
        | "not-returned"
        | "digest-mismatch"
        | "length-mismatch"
        | "too-large";
    };

export const checkFetchedBody = (input: {
  readonly requested: BodyFetchWitness;
  readonly current: BodyFetchWitness | null;
  readonly answer: BodyFetchAnswer;
  readonly blocked?: "tombstone" | "suppressed" | "deleted" | null;
}): BodyFetchVerdict => {
  const { requested, current, answer, blocked = null } = input;
  if (answer.kind === "tombstone") return { kind: "discard", reason: "tombstone" };
  if (blocked !== null) return { kind: "discard", reason: blocked };
  if (current === null) return { kind: "discard", reason: "row-changed" };
  if (current.accountId !== requested.accountId)
    return { kind: "discard", reason: "account-changed" };
  if (current.bindingId !== requested.bindingId)
    return { kind: "discard", reason: "binding-changed" };
  if (current.epoch !== requested.epoch) return { kind: "discard", reason: "epoch-changed" };
  if (answer.responseEpoch !== undefined && answer.responseEpoch !== requested.epoch)
    return { kind: "discard", reason: "epoch-changed" };
  if (requested.link !== undefined) {
    if (
      current.link === undefined ||
      current.link.environmentId !== requested.link.environmentId ||
      current.link.localProjectId !== requested.link.localProjectId ||
      current.link.sharedProjectId !== requested.link.sharedProjectId ||
      current.link.generation !== requested.link.generation
    )
      return { kind: "discard", reason: "link-changed" };
  }
  if (
    current.sourceUnitId !== requested.sourceUnitId ||
    current.changedAt !== requested.changedAt ||
    current.contentDigest !== requested.contentDigest ||
    current.byteLength !== requested.byteLength
  )
    return { kind: "discard", reason: "row-changed" };
  if (answer.sourceUnitId !== requested.sourceUnitId)
    return { kind: "discard", reason: "other-source" };
  if (answer.changedAt !== requested.changedAt)
    return { kind: "discard", reason: "revision-changed" };
  if (answer.maskedText === null) return { kind: "discard", reason: "not-returned" };
  if (requested.byteLength > SOURCE_CHUNK_BYTES) return { kind: "discard", reason: "too-large" };
  if (answer.bodyByteLength !== requested.byteLength)
    return { kind: "discard", reason: "length-mismatch" };
  if (answer.bodyDigest !== requested.contentDigest)
    return { kind: "discard", reason: "digest-mismatch" };
  return { kind: "store", maskedText: answer.maskedText };
};

export interface StoreHydratedBodyInput {
  readonly witness: BodyFetchWitness;
  readonly responseEpoch: SyncEpoch;
  readonly entity: HydratedEntity;
  readonly changedAt: AccountRevision;
}

export interface DeliveryAuthorityFence {
  readonly bindingId: BindingId;
  readonly epoch: SyncEpoch | null;
  readonly cursor: AccountRevision | null;
}

export type FencedDeliveryOutcome =
  | { readonly kind: "committed" }
  | {
      readonly kind: "fenced";
      readonly partition: PartitionState | null;
      readonly observed: ObservedHead | null;
    };

export class SharedContextStore extends Context.Service<
  SharedContextStore,
  {
    readonly readPartitions: Effect.Effect<ReadonlyArray<PartitionState>, SharedContextStoreError>;
    readonly readPartitionsWithObservedHead: Effect.Effect<
      ReadonlyArray<PartitionWithObservedHead>,
      SharedContextStoreError
    >;
    readonly readActivePartition: Effect.Effect<
      {
        readonly partition: ActivePartitionState | null;
        readonly observedHead: ObservedHead | null;
      },
      SharedContextStoreError
    >;
    readonly writePartitions: (
      states: ReadonlyArray<PartitionState>,
    ) => Effect.Effect<void, SharedContextStoreError>;
    readonly recordObservedHead: (input: {
      readonly accountId: AccountId;
      readonly observed: ObservedHead;
    }) => Effect.Effect<void, SharedContextStoreError>;
    readonly releaseRecoveryHold: (input: {
      readonly accountId: AccountId;
      readonly bindingId: BindingId;
    }) => Effect.Effect<void, SharedContextStoreError>;
    readonly captureCursor: Effect.Effect<number, SharedContextStoreError>;
    readonly commitCapture: (input: {
      readonly throughSequence: number | null;
      readonly units: ReadonlyArray<CapturedUnit>;
      readonly gaps: ReadonlyArray<{
        readonly accountId: AccountId;
        readonly sharedProjectId: SharedProjectId;
        readonly workScopeId: WorkScopeId | null;
        readonly gap: CoverageGap;
      }>;
      readonly nativeCapture?: {
        readonly accountId: AccountId;
        readonly threadId: ThreadId;
        readonly turnItemId: TurnItemId;
        readonly sequenceFloor?: number;
      };
      readonly settlePending?: {
        readonly accountId: AccountId;
        readonly threadId: ThreadId;
        readonly logicalKey: string;
      };
    }) => Effect.Effect<boolean, SharedContextStoreError>;
    readonly hasNativeCapture: (input: {
      readonly accountId: AccountId;
      readonly threadId: ThreadId;
      readonly turnItemId: TurnItemId;
    }) => Effect.Effect<boolean, SharedContextStoreError>;
    readonly pendingUploads: (input: {
      readonly accountId: AccountId;
      readonly limit: number;
      readonly origins?: "all" | "imports";
    }) => Effect.Effect<ReadonlyArray<PendingUpload>, SharedContextStoreError>;
    readonly settleUploads: (input: {
      readonly accountId: AccountId;
      readonly results: ReadonlyArray<{ readonly itemId: string; readonly result: ItemResult }>;
    }) => Effect.Effect<void, SharedContextStoreError>;
    readonly uploadSummary: (input: {
      readonly accountId: AccountId;
    }) => Effect.Effect<UploadSummary, SharedContextStoreError>;
    readonly retainedHistory: (input: {
      readonly accountId: AccountId;
    }) => Effect.Effect<RetainedHistory, SharedContextStoreError>;
    readonly applySyncPage: (input: {
      readonly accountId: AccountId;
      readonly bindingId: BindingId;
      readonly through: SyncCursor;
      readonly entities: ReadonlyArray<CachedEntity>;
      readonly mode: PartitionMode;
      readonly replaceSnapshot: boolean;
      readonly releaseRecoveryHold?: boolean;
    }) => Effect.Effect<void, SharedContextStoreError>;
    readonly storeHydratedBody: (
      input: StoreHydratedBodyInput,
    ) => Effect.Effect<BodyFetchVerdict, SharedContextStoreError>;
    readonly cacheSnapshot: (input: {
      readonly accountId: AccountId;
      readonly sharedProjectId: SharedProjectId | null;
    }) => Effect.Effect<CacheSnapshot | null, SharedContextStoreError>;
    readonly readThreadCapturePolicies: (
      accountId: AccountId,
    ) => Effect.Effect<ReadonlyArray<ThreadCapturePolicy>, SharedContextStoreError>;
    readonly readFreshSnapshot: (input: {
      readonly environmentId: EnvironmentId;
      readonly localProjectId: ProjectId;
      readonly turn?: TurnReadHint | undefined;
    }) => Effect.Effect<FreshStoreSnapshot, SharedContextStoreError>;
    readonly readDelivery: (
      input:
        | {
            readonly accountId: AccountId;
            readonly threadId: ThreadId;
            readonly turnOnly?: boolean;
          }
        | { readonly accountId: AccountId; readonly deliveryId: DeliveryId },
    ) => Effect.Effect<DeliveryRecord | null, SharedContextStoreError>;
    readonly readLatestSentForContext: (input: {
      readonly accountId: AccountId;
      readonly threadId: ThreadId;
      readonly contextKey: string;
    }) => Effect.Effect<DeliveryRecord | null, SharedContextStoreError>;
    readonly markThreadDeliveriesStale: (input: {
      readonly accountId: AccountId;
      readonly threadId: ThreadId;
    }) => Effect.Effect<void, SharedContextStoreError>;
    readonly readDeliveries: (input: {
      readonly accountId: AccountId;
      readonly deliveryIds: ReadonlyArray<DeliveryId>;
    }) => Effect.Effect<ReadonlyArray<DeliveryRecord>, SharedContextStoreError>;
    readonly readThreadDeliveries: (input: {
      readonly accountId: AccountId;
      readonly threadId: ThreadId;
    }) => Effect.Effect<ReadonlyArray<DeliveryRecord>, SharedContextStoreError>;
    readonly writeDelivery: (
      record: DeliveryRecord,
    ) => Effect.Effect<void, SharedContextStoreError>;
    readonly commitFencedDelivery: (input: {
      readonly record: DeliveryRecord;
      readonly fence: DeliveryAuthorityFence;
    }) => Effect.Effect<FencedDeliveryOutcome, SharedContextStoreError>;
    readonly savePreview: (preview: StoredPreview) => Effect.Effect<void, SharedContextStoreError>;
    readonly loadPreview: (input: {
      readonly accountId: AccountId;
      readonly previewId: ImportPreviewId;
    }) => Effect.Effect<StoredPreview | null, SharedContextStoreError>;
    readonly dropPartition: (accountId: AccountId) => Effect.Effect<void, SharedContextStoreError>;
  }
>()("cocode/sharedContext/SharedContextStore") {}

export const Partition = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("active"),
    accountId: AccountId,
    epoch: Schema.NullOr(SyncEpoch),
    cursor: Schema.NullOr(AccountRevision),
    mode: Schema.Literals(["snapshot-needed", "reconciling", "current", "relay-unreachable"]),
    bindingId: BindingId,
    lastChangeId: Schema.NullOr(ChangeId),
  }),
  Schema.Struct({
    kind: Schema.Literal("held"),
    accountId: AccountId,
    reason: PartitionHoldReason,
  }),
]);
const StoredPartition = Schema.Union([
  Schema.Struct({
    ...Partition.members[0].fields,
    observedHead: Schema.optionalKey(Schema.NullOr(ObservedHead)),
  }),
  Partition.members[1],
]);
type StoredPartition = typeof StoredPartition.Type;
const decodePartitions = Schema.decodeUnknownEffect(Schema.Array(Partition));
const encodeStoredPartition = Schema.encodeEffect(Schema.fromJsonString(StoredPartition));
const decodeStoredPartitionRows = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ state_json: Schema.fromJsonString(StoredPartition) })),
);
const decodeObservedHeadWrite = Schema.decodeUnknownEffect(
  Schema.Struct({ accountId: AccountId, observed: ObservedHead }),
);
const decodeFreshSnapshotRequest = Schema.decodeUnknownEffect(
  Schema.Struct({
    environmentId: EnvironmentId,
    localProjectId: ProjectId,
    turn: Schema.optional(TurnReadHint),
  }),
);
const encodeEntityKeys = Schema.encodeEffect(Schema.fromJsonString(Schema.Array(Schema.String)));
const CACHE_SNAPSHOT_LRU_MAX = 32;

const toPartitionState = (stored: StoredPartition): PartitionState =>
  stored.kind === "held"
    ? stored
    : {
        kind: "active",
        accountId: stored.accountId,
        epoch: stored.epoch,
        cursor: stored.cursor,
        mode: stored.mode,
        bindingId: stored.bindingId,
        lastChangeId: stored.lastChangeId,
      };

const retainedObservedHead = (
  previous: StoredPartition | undefined,
  next: PartitionState,
): ObservedHead | undefined => {
  if (
    next.kind !== "active" ||
    previous?.kind !== "active" ||
    previous.bindingId !== next.bindingId ||
    previous.observedHead === undefined ||
    previous.observedHead === null ||
    previous.observedHead.bindingId !== next.bindingId
  )
    return undefined;
  if (next.epoch === null && previous.epoch !== null) return undefined;
  if (next.epoch !== null && previous.observedHead.epoch !== next.epoch) return undefined;
  return previous.observedHead;
};

const withObservedHead = (
  state: PartitionState,
  observedHead: ObservedHead | undefined,
): StoredPartition =>
  state.kind === "held" || observedHead === undefined ? state : { ...state, observedHead };

const scopedCacheKeyString = (key: ScopedCacheKey): string =>
  JSON.stringify([key.accountId, key.cursor, key.sharedProjectId, key.bodyEpoch, key.sources]);
const GapEntry = Schema.Struct({
  accountId: AccountId,
  sharedProjectId: SharedProjectId,
  workScopeId: Schema.NullOr(WorkScopeId),
  gap: CoverageGap,
});
const decodeCapture = Schema.decodeUnknownEffect(
  Schema.Struct({
    throughSequence: Schema.NullOr(NonNegativeInt),
    units: Schema.Array(Schema.Struct({ accountId: AccountId, manifest: SourceUnitManifest })),
    gaps: Schema.Array(GapEntry),
    nativeCapture: Schema.optionalKey(
      Schema.Struct({
        accountId: AccountId,
        threadId: ThreadId,
        turnItemId: TurnItemId,
        sequenceFloor: Schema.optionalKey(NonNegativeInt),
      }),
    ),
    settlePending: Schema.optionalKey(
      Schema.Struct({
        accountId: AccountId,
        threadId: ThreadId,
        logicalKey: Schema.String,
      }),
    ),
  }),
);
const decodeNativeCaptureLookup = Schema.decodeUnknownEffect(
  Schema.Struct({
    accountId: AccountId,
    threadId: ThreadId,
    turnItemId: TurnItemId,
  }),
);
const decodePendingBoundaryRows = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      boundary: Schema.NullOr(Schema.Literals(["settled", "interrupted"])),
    }),
  ),
);
const encodeManifest = Schema.encodeEffect(Schema.fromJsonString(SourceUnitManifest));
const encodeGapEntry = Schema.encodeEffect(Schema.fromJsonString(GapEntry));
const encodeGap = Schema.encodeEffect(Schema.fromJsonString(CoverageGap));
const encodeMasking = Schema.encodeEffect(Schema.fromJsonString(Schema.Array(MaskedRange)));
const decodeCursorRows = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ sequence: NonNegativeInt })),
);
const decodeUploadRows = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      item_id: Schema.String,
      manifest_json: Schema.fromJsonString(SourceUnitManifest),
      masked_text: Schema.String,
    }),
  ),
);
const decodeStoredUpload = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      manifest_json: Schema.String,
      masked_text: Schema.String,
    }),
  ),
);
const decodeUploadRequest = Schema.decodeUnknownEffect(
  Schema.Struct({
    accountId: AccountId,
    limit: PositiveInt,
    origins: Schema.optionalKey(Schema.Literals(["all", "imports"])),
  }),
);
const CachedValue = Schema.Struct({
  key: Schema.String,
  changedAt: AccountRevision,
  entity: HydratedEntity,
});
const decodeSync = Schema.decodeUnknownEffect(
  Schema.Struct({
    accountId: AccountId,
    bindingId: BindingId,
    through: SyncCursor,
    entities: Schema.Array(CachedValue),
    mode: Partition.members[0].fields.mode,
    replaceSnapshot: Schema.Boolean,
    releaseRecoveryHold: Schema.optionalKey(Schema.Boolean),
  }),
);
const decodeStoreHydratedBody = Schema.decodeUnknownEffect(
  Schema.Struct({
    witness: Schema.Struct({
      bindingId: BindingId,
      accountId: AccountId,
      epoch: SyncEpoch,
      sourceUnitId: SourceUnitId,
      changedAt: AccountRevision,
      contentDigest: ContentDigest,
      byteLength: NonNegativeInt,
      link: Schema.optionalKey(
        Schema.Struct({
          environmentId: EnvironmentId,
          localProjectId: ProjectId,
          sharedProjectId: SharedProjectId,
          generation: LinkGeneration,
        }),
      ),
    }),
    responseEpoch: SyncEpoch,
    entity: HydratedEntity,
    changedAt: AccountRevision,
  }),
);
const decodeCacheRows = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      entity_key: Schema.String,
      changed_at: AccountRevision,
      entity_json: Schema.fromJsonString(HydratedEntity),
    }),
  ),
);
const encodeEntity = Schema.encodeEffect(Schema.fromJsonString(HydratedEntity));
const decodeSnapshotRequest = Schema.decodeUnknownEffect(
  Schema.Struct({ accountId: AccountId, sharedProjectId: Schema.NullOr(SharedProjectId) }),
);
const decodeGapRows = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      shared_project_id: SharedProjectId,
      work_scope_id: Schema.NullOr(WorkScopeId),
      gap_json: Schema.fromJsonString(CoverageGap),
    }),
  ),
);
const decodeSourceTombstoneRows = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ changed_at: AccountRevision })),
);
const decodeCaptureHeaderRows = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      sequence: NonNegativeInt,
      header_json: Schema.fromJsonString(
        Schema.Struct({
          stamp: Schema.Struct({
            _tag: Schema.String,
            origin: SourceOrigin.members[0],
          }),
        }),
      ),
    }),
  ),
);
const decodeSettlement = Schema.decodeUnknownEffect(
  Schema.Struct({
    accountId: AccountId,
    results: Schema.Array(Schema.Struct({ itemId: Schema.String, result: ItemResult })),
  }),
);
const decodeOutcomeRows = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      outcome_json: Schema.NullOr(Schema.fromJsonString(ItemResult)),
    }),
  ),
);
const decodeSummaryRows = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      manifest_json: Schema.fromJsonString(SourceUnitManifest),
      outcome_json: Schema.NullOr(Schema.fromJsonString(ItemResult)),
    }),
  ),
);
const decodeHistoryRows = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ manifest_json: Schema.fromJsonString(SourceUnitManifest) })),
);
const decodeHistoryLinks = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ link_json: Schema.fromJsonString(ProjectLink) })),
);
const decodeHistoryRequest = Schema.decodeUnknownEffect(Schema.Struct({ accountId: AccountId }));
const encodeOutcome = Schema.encodeEffect(Schema.fromJsonString(ItemResult));
const decodeDelivery = Schema.decodeUnknownEffect(DeliveryRecord);
const encodeDelivery = Schema.encodeEffect(Schema.fromJsonString(DeliveryRecord));
const decodeDeliveryRows = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ record_json: Schema.fromJsonString(DeliveryRecord) })),
);
const decodeDeliveryRequest = Schema.decodeUnknownEffect(
  Schema.Union([
    Schema.Struct({
      accountId: AccountId,
      threadId: ThreadId,
      turnOnly: Schema.optionalKey(Schema.Boolean),
    }),
    Schema.Struct({ accountId: AccountId, deliveryId: DeliveryId }),
  ]),
);
const decodeSentContextLookup = Schema.decodeUnknownEffect(
  Schema.Struct({ accountId: AccountId, threadId: ThreadId, contextKey: Schema.String }),
);
const decodeMarkStaleInput = Schema.decodeUnknownEffect(
  Schema.Struct({ accountId: AccountId, threadId: ThreadId }),
);
const decodeStaleCandidateRows = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      delivery_id: DeliveryId,
      record_json: Schema.fromJsonString(DeliveryRecord),
    }),
  ),
);
const encodeProvenance = Schema.encodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      threadId: ThreadId,
      delivered: Schema.Array(Delivered),
      atRevision: Schema.NullOr(AccountRevision),
      contextKey: Schema.optionalKey(Schema.String),
      channel: Schema.optionalKey(DeliveryChannel),
      turn: Schema.optionalKey(TurnReceipt),
      sourceCitations: Schema.optionalKey(Schema.Array(SourceCitationBindingSchema)),
    }),
  ),
);
const PreviewEntryHeader = Schema.Struct({
  previewId: ImportPreviewId,
  accountId: AccountId,
  environmentId: EnvironmentId,
  bindingId: BindingId,
  sharedProjectId: SharedProjectId,
  generation: ImportGeneration,
  reviewedText: Schema.String,
  fingerprint: ContentDigest,
  artifact: Schema.Struct({
    artifactKey: ArtifactKey,
    rootId: ProviderRootId,
    relativePath: Schema.String,
    format: Schema.Literals(ARTIFACT_FORMATS),
    parserVersion: Schema.String,
    byteLength: NonNegativeInt,
    revision: ContentDigest,
    sourceKind: Schema.optionalKey(ImportSelection.fields.sourceKind),
  }),
});
const decodePreview = Schema.decodeUnknownEffect(
  Schema.Struct({
    accountId: AccountId,
    previewId: ImportPreviewId,
    rootId: ProviderRootId,
    entries: Schema.Array(PreviewEntryHeader),
  }),
);
const encodePreviewEntries = Schema.encodeEffect(
  Schema.fromJsonString(Schema.Array(PreviewEntryHeader)),
);
const decodePreviewRows = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      root_id: ProviderRootId,
      entries_json: Schema.fromJsonString(Schema.Array(PreviewEntryHeader)),
    }),
  ),
);
const decodePreviewBytes = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ artifact_key: ArtifactKey, body: Schema.Uint8Array })),
);
const decodePreviewRequest = Schema.decodeUnknownEffect(
  Schema.Struct({ accountId: AccountId, previewId: ImportPreviewId }),
);
const decodeAccount = Schema.decodeUnknownEffect(AccountId);
const encodeParsedImport = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const encodeDeliveryIds = Schema.encodeEffect(Schema.fromJsonString(Schema.Array(DeliveryId)));

const USER_ACTION_REJECTIONS: ReadonlySet<PublicationRejection> = new Set([
  "link-inactive",
  "link-generation-stale",
  "capture-disabled-after-capture",
  "deleted-source",
  "suppressed-evidence",
]);

const DROPPED_FENCE_MAX_PER_ACCOUNT = 2048;

const mergeDroppedFence = (
  prev: ThreadCapturePolicy | undefined,
  next: ThreadCapturePolicy,
): ThreadCapturePolicy => {
  if (prev === undefined) return next;
  const lastExcludedAt =
    prev.lastExcludedAt >= next.lastExcludedAt ? prev.lastExcludedAt : next.lastExcludedAt;
  const changedAt = prev.changedAt >= next.changedAt ? prev.changedAt : next.changedAt;
  const excluded =
    prev.changedAt > next.changedAt
      ? prev.excluded
      : next.changedAt > prev.changedAt
        ? next.excluded
        : prev.excluded || next.excluded;
  return {
    environmentId: next.environmentId,
    threadId: next.threadId,
    excluded,
    changedAt,
    lastExcludedAt,
  };
};

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const digests = yield* Digest.Digest;
  const bodyEpochs = new Map<AccountId, number>();
  const droppedThreadFences = new Map<
    AccountId,
    {
      readonly byThread: Map<string, ThreadCapturePolicy>;
      evictedFloor: number;
    }
  >();
  const updateDroppedThreadFences = (
    accountId: AccountId,
    droppedFences: ReadonlyMap<string, ThreadCapturePolicy>,
    livePolicies: ReadonlyArray<ThreadCapturePolicy>,
  ): (() => void) => {
    const previous = droppedThreadFences.get(accountId);
    const previousEntries = previous === undefined ? undefined : new Map(previous.byThread);
    const previousFloor = previous?.evictedFloor ?? 0;
    const state =
      previous ??
      (() => {
        const created = { byThread: new Map<string, ThreadCapturePolicy>(), evictedFloor: 0 };
        droppedThreadFences.set(accountId, created);
        return created;
      })();
    for (const [key, fence] of droppedFences) {
      const merged = mergeDroppedFence(state.byThread.get(key), fence);
      state.byThread.delete(key);
      state.byThread.set(key, merged);
    }
    for (const live of livePolicies) {
      const key = `${live.environmentId}:${live.threadId}`;
      const prev = state.byThread.get(key);
      if (
        prev !== undefined &&
        live.lastExcludedAt >= prev.lastExcludedAt &&
        live.changedAt >= prev.changedAt &&
        (live.excluded || live.changedAt > prev.lastExcludedAt)
      ) {
        state.byThread.delete(key);
      }
    }
    while (state.byThread.size > DROPPED_FENCE_MAX_PER_ACCOUNT) {
      const oldest = state.byThread.entries().next().value;
      if (oldest === undefined) break;
      const [oldestKey, evicted] = oldest;
      state.byThread.delete(oldestKey);
      state.evictedFloor = Math.max(
        state.evictedFloor,
        evicted.changedAt,
        evicted.lastExcludedAt + 1,
      );
    }
    if (state.byThread.size === 0 && state.evictedFloor === 0) {
      droppedThreadFences.delete(accountId);
    }
    return () => {
      if (previousEntries === undefined) {
        droppedThreadFences.delete(accountId);
      } else {
        droppedThreadFences.set(accountId, {
          byThread: previousEntries,
          evictedFloor: previousFloor,
        });
      }
    };
  };
  const snapshotLru = new Map<
    string,
    {
      readonly accountId: AccountId;
      readonly bindingId: BindingId;
      readonly epoch: SyncEpoch;
      readonly lastChangeId: ChangeId | null;
      readonly snapshot: CacheSnapshot;
    }
  >();
  const currentBodyEpoch = (accountId: AccountId): number => bodyEpochs.get(accountId) ?? 0;
  const bumpBodyEpoch = (accountId: AccountId): void => {
    bodyEpochs.set(accountId, currentBodyEpoch(accountId) + 1);
    for (const [key, entry] of snapshotLru) {
      if (entry.accountId === accountId) snapshotLru.delete(key);
    }
  };
  const readLru = (
    partition: ActivePartitionState,
    sharedProjectId: SharedProjectId | null,
    sources: ScopedCacheKey["sources"],
  ): CacheSnapshot | null => {
    if (partition.cursor === null || partition.epoch === null) return null;
    const key = scopedCacheKeyString({
      accountId: partition.accountId,
      cursor: partition.cursor,
      sharedProjectId,
      bodyEpoch: currentBodyEpoch(partition.accountId),
      sources,
    });
    const entry = snapshotLru.get(key);
    if (
      entry === undefined ||
      entry.bindingId !== partition.bindingId ||
      entry.epoch !== partition.epoch ||
      entry.lastChangeId !== partition.lastChangeId
    )
      return null;
    snapshotLru.delete(key);
    snapshotLru.set(key, entry);
    return { ...entry.snapshot, partition };
  };
  const writeLru = (
    partition: ActivePartitionState,
    sharedProjectId: SharedProjectId | null,
    sources: ScopedCacheKey["sources"],
    snapshot: CacheSnapshot,
  ): void => {
    if (partition.cursor === null || partition.epoch === null) return;
    const key = scopedCacheKeyString({
      accountId: partition.accountId,
      cursor: partition.cursor,
      sharedProjectId,
      bodyEpoch: currentBodyEpoch(partition.accountId),
      sources,
    });
    snapshotLru.delete(key);
    if (snapshotLru.size >= CACHE_SNAPSHOT_LRU_MAX) {
      const oldest = snapshotLru.keys().next().value;
      if (oldest !== undefined) snapshotLru.delete(oldest);
    }
    snapshotLru.set(key, {
      accountId: partition.accountId,
      bindingId: partition.bindingId,
      epoch: partition.epoch,
      lastChangeId: partition.lastChangeId,
      snapshot,
    });
  };
  const digestBytes = Effect.fn("SharedContextStore.digestBytes")(function* (bytes: Uint8Array) {
    return Hex.encode(yield* digests.digest(Digest.sha256, bytes));
  });
  const saveGap = Effect.fn("SharedContextStore.saveGap")(function* (entry: typeof GapEntry.Type) {
    const encoded = yield* encodeGapEntry(entry);
    const gapJson = yield* encodeGap(entry.gap);
    const gapKey = yield* digestBytes(new TextEncoder().encode(encoded));
    yield* sql`INSERT INTO shared_context_coverage_gaps (account_id, gap_key, shared_project_id, work_scope_id, gap_json)
      VALUES (${entry.accountId}, ${gapKey}, ${entry.sharedProjectId}, ${entry.workScopeId}, ${gapJson})
      ON CONFLICT(account_id, gap_key) DO NOTHING`;
  });
  const readStoredPartitions = Effect.gen(function* () {
    const rows = yield* decodeStoredPartitionRows(
      yield* sql`SELECT state_json FROM shared_context_partitions ORDER BY account_id`,
    );
    return rows.map((row) => row.state_json);
  });
  const readPartitions = readStoredPartitions.pipe(
    Effect.map((rows) => rows.map(toPartitionState)),
    Effect.withSpan("SharedContextStore.readPartitions"),
    Effect.mapError((cause) => new SharedContextStoreError({ operation: "readPartitions", cause })),
  );
  const readPartitionsWithObservedHead: SharedContextStore["Service"]["readPartitionsWithObservedHead"] =
    readStoredPartitions.pipe(
      Effect.map((rows) =>
        rows.map((stored): PartitionWithObservedHead => ({
          partition: toPartitionState(stored),
          observedHead: stored.kind === "active" ? (stored.observedHead ?? null) : null,
        })),
      ),
      Effect.withSpan("SharedContextStore.readPartitionsWithObservedHead"),
      Effect.mapError(
        (cause) =>
          new SharedContextStoreError({ operation: "readPartitionsWithObservedHead", cause }),
      ),
    );
  const readActivePartition: SharedContextStore["Service"]["readActivePartition"] =
    readStoredPartitions.pipe(
      Effect.map((rows) => {
        const active = rows.filter((state) => state.kind === "active");
        const only = active.length === 1 ? active[0] : undefined;
        if (only === undefined) return { partition: null, observedHead: null };
        const partition = toPartitionState(only);
        return {
          partition: partition.kind === "active" ? partition : null,
          observedHead: only.observedHead ?? null,
        };
      }),
      Effect.withSpan("SharedContextStore.readActivePartition"),
      Effect.mapError(
        (cause) => new SharedContextStoreError({ operation: "readActivePartition", cause }),
      ),
    );
  const writePartitions: SharedContextStore["Service"]["writePartitions"] = Effect.fn(
    "SharedContextStore.writePartitions",
  )(
    function* (states) {
      const parsed = yield* decodePartitions(states);
      const invalidated = new Set<AccountId>();
      yield* sql.withTransaction(
        Effect.gen(function* () {
          const current = new Map(
            (yield* readStoredPartitions).map((state) => [state.accountId, state]),
          );
          for (const state of parsed) {
            const previous = current.get(state.accountId);
            const protectedHold =
              previous?.kind === "held" &&
              (previous.reason === "revoked" ||
                previous.reason === "relink-required" ||
                previous.reason === "recovery-hold");
            const nextState =
              protectedHold && !(state.kind === "held" && state.reason === "recovery-hold")
                ? toPartitionState(previous)
                : state;
            const observedHead = retainedObservedHead(previous, nextState);
            const nextStored = withObservedHead(nextState, observedHead);
            const stateJson = yield* encodeStoredPartition(nextStored);
            yield* sql`INSERT INTO shared_context_partitions (account_id, state_json)
            VALUES (${state.accountId}, ${stateJson})
            ON CONFLICT(account_id) DO UPDATE SET state_json = excluded.state_json`;
            current.set(state.accountId, nextStored);
            const cacheIdentityChanged =
              previous === undefined ||
              previous.kind !== nextState.kind ||
              (previous.kind === "active" &&
                nextState.kind === "active" &&
                (previous.bindingId !== nextState.bindingId ||
                  previous.epoch !== nextState.epoch ||
                  previous.cursor !== nextState.cursor ||
                  previous.lastChangeId !== nextState.lastChangeId));
            if (cacheIdentityChanged) invalidated.add(state.accountId);
          }
        }),
      );
      for (const accountId of invalidated) bumpBodyEpoch(accountId);
    },
    Effect.mapError(
      (cause) => new SharedContextStoreError({ operation: "writePartitions", cause }),
    ),
  );
  const recordObservedHead: SharedContextStore["Service"]["recordObservedHead"] = Effect.fn(
    "SharedContextStore.recordObservedHead",
  )(
    function* (input) {
      const parsed = yield* decodeObservedHeadWrite(input);
      yield* sql.withTransaction(
        Effect.gen(function* () {
          const stored = (yield* readStoredPartitions).find(
            (state) => state.accountId === parsed.accountId,
          );
          if (
            stored === undefined ||
            stored.kind !== "active" ||
            stored.bindingId !== parsed.observed.bindingId
          )
            return;
          if (stored.epoch !== null && stored.epoch !== parsed.observed.epoch) return;
          const previous = stored.observedHead ?? null;
          const nextObserved: ObservedHead =
            previous !== null &&
            previous.bindingId === parsed.observed.bindingId &&
            previous.epoch === parsed.observed.epoch &&
            previous.head >= parsed.observed.head
              ? previous
              : parsed.observed;
          const stateJson = yield* encodeStoredPartition({ ...stored, observedHead: nextObserved });
          yield* sql`UPDATE shared_context_partitions SET state_json = ${stateJson} WHERE account_id = ${parsed.accountId}`;
        }),
      );
    },
    Effect.mapError(
      (cause) => new SharedContextStoreError({ operation: "recordObservedHead", cause }),
    ),
  );
  const releaseRecoveryHold: SharedContextStore["Service"]["releaseRecoveryHold"] = Effect.fn(
    "SharedContextStore.releaseRecoveryHold",
  )(
    function* (input) {
      let released = false;
      yield* sql.withTransaction(
        Effect.gen(function* () {
          const partition = (yield* readStoredPartitions).find(
            (state) => state.accountId === input.accountId,
          );
          if (partition?.kind !== "held" || partition.reason !== "recovery-hold") return;
          const stateJson = yield* encodeStoredPartition({
            kind: "active",
            accountId: input.accountId,
            bindingId: input.bindingId,
            epoch: null,
            cursor: null,
            lastChangeId: null,
            mode: "snapshot-needed",
          });
          yield* sql`UPDATE shared_context_partitions SET state_json = ${stateJson} WHERE account_id = ${input.accountId}`;
          released = true;
        }),
      );
      if (released) bumpBodyEpoch(input.accountId);
    },
    Effect.mapError(
      (cause) => new SharedContextStoreError({ operation: "releaseRecoveryHold", cause }),
    ),
  );
  const captureCursor = Effect.gen(function* () {
    const rows = yield* decodeCursorRows(
      yield* sql`SELECT sequence FROM shared_context_capture_cursor WHERE singleton = 1`,
    );
    const row = rows[0];
    if (row === undefined)
      return yield* new SharedContextStoreError({
        operation: "captureCursor",
        cause: "Missing capture cursor.",
      });
    return row.sequence;
  }).pipe(
    Effect.withSpan("SharedContextStore.captureCursor"),
    Effect.mapError((cause) => new SharedContextStoreError({ operation: "captureCursor", cause })),
  );
  const commitCapture: SharedContextStore["Service"]["commitCapture"] = Effect.fn(
    "SharedContextStore.commitCapture",
  )(
    function* (input) {
      const parsed = yield* decodeCapture(input);
      const gapAccounts = new Set<AccountId>();
      let committed = false;
      yield* sql.withTransaction(
        Effect.gen(function* () {
          if (parsed.settlePending !== undefined) {
            const pendingRow = (yield* decodePendingBoundaryRows(
              yield* sql`SELECT boundary FROM shared_context_pending_captures
                WHERE account_id = ${parsed.settlePending.accountId}
                  AND thread_id = ${parsed.settlePending.threadId}
                  AND logical_key = ${parsed.settlePending.logicalKey}
                LIMIT 1`,
            ))[0];
            if (pendingRow?.boundary !== "interrupted") {
              if (parsed.throughSequence !== null) {
                yield* sql`UPDATE shared_context_capture_cursor SET sequence = MAX(sequence, ${parsed.throughSequence}) WHERE singleton = 1`;
              }
              return;
            }
            if (parsed.nativeCapture !== undefined) {
              const existingNative =
                yield* sql`SELECT 1 AS present FROM shared_context_native_captures
                WHERE account_id = ${parsed.nativeCapture.accountId}
                  AND thread_id = ${parsed.nativeCapture.threadId}
                  AND turn_item_id = ${parsed.nativeCapture.turnItemId}
                LIMIT 1`;
              if (existingNative.length > 0) {
                yield* sql`UPDATE shared_context_pending_captures SET boundary = 'settled', event_json = '{}', header_json = '{}'
                  WHERE account_id = ${parsed.settlePending.accountId}
                    AND thread_id = ${parsed.settlePending.threadId}
                    AND logical_key = ${parsed.settlePending.logicalKey}
                    AND boundary = 'interrupted'`;
                if (parsed.throughSequence !== null) {
                  yield* sql`UPDATE shared_context_capture_cursor SET sequence = MAX(sequence, ${parsed.throughSequence}) WHERE singleton = 1`;
                }
                return;
              }
            }
          } else if (parsed.nativeCapture !== undefined) {
            const existingNative =
              yield* sql`SELECT 1 AS present FROM shared_context_native_captures
              WHERE account_id = ${parsed.nativeCapture.accountId}
                AND thread_id = ${parsed.nativeCapture.threadId}
                AND turn_item_id = ${parsed.nativeCapture.turnItemId}
              LIMIT 1`;
            const interruptedPending = (yield* decodePendingBoundaryRows(
              yield* sql`SELECT boundary FROM shared_context_pending_captures
                WHERE account_id = ${parsed.nativeCapture.accountId}
                  AND thread_id = ${parsed.nativeCapture.threadId}
                  AND logical_key = ${`turn-item:${parsed.nativeCapture.turnItemId}`}
                  AND boundary = 'interrupted'
                LIMIT 1`,
            ))[0];
            if (existingNative.length > 0 || interruptedPending !== undefined) {
              if (existingNative.length > 0) {
                yield* sql`UPDATE shared_context_pending_captures SET boundary = 'settled', event_json = '{}', header_json = '{}'
                  WHERE account_id = ${parsed.nativeCapture.accountId}
                    AND thread_id = ${parsed.nativeCapture.threadId}
                    AND logical_key = ${`turn-item:${parsed.nativeCapture.turnItemId}`}
                    AND boundary IS NULL`;
              }
              if (parsed.throughSequence !== null) {
                yield* sql`UPDATE shared_context_capture_cursor SET sequence = MAX(sequence, ${parsed.throughSequence}) WHERE singleton = 1`;
              }
              return;
            }
          }
          const cachedPoliciesByAccount = new Map<AccountId, Map<string, ThreadCapturePolicy>>();
          let rejectedOutcome: string | undefined;
          const loadCachedPolicies = Effect.fnUntraced(function* (accountId: AccountId) {
            const cached = cachedPoliciesByAccount.get(accountId);
            if (cached !== undefined) return cached;
            const controlKey = entityKey({ _tag: "controls" });
            const rows = yield* decodeCacheRows(
              yield* sql`SELECT entity_key, changed_at, entity_json FROM shared_context_cache
              WHERE account_id = ${accountId} AND entity_key = ${controlKey} LIMIT 1`,
            );
            const entry = rows[0]?.entity_json;
            const map = new Map(
              (entry?._tag === "controls" ? (entry.threadCapturePolicies ?? []) : []).map(
                (policy) => [`${policy.environmentId}:${policy.threadId}`, policy],
              ),
            );
            cachedPoliciesByAccount.set(accountId, map);
            return map;
          });
          for (const [index, unit] of parsed.units.entries()) {
            const tombstone = (yield* decodeSourceTombstoneRows(
              yield* sql`SELECT changed_at FROM shared_context_source_tombstones
              WHERE account_id = ${unit.accountId} AND source_unit_id = ${unit.manifest.sourceUnitId}`,
            ))[0];
            if (tombstone !== undefined) {
              gapAccounts.add(unit.accountId);
              yield* saveGap({
                accountId: unit.accountId,
                sharedProjectId: unit.manifest.sharedProjectId,
                workScopeId: unit.manifest.workScopeId ?? null,
                gap: {
                  streamKey: unit.manifest.streamKey,
                  range: unit.manifest.range,
                  reason: "deleted",
                },
              });
              continue;
            }
            const original = input.units[index];
            if (original === undefined)
              return yield* new SharedContextStoreError({
                operation: "commitCapture",
                cause: "Missing captured body.",
              });
            const bytes = new TextEncoder().encode(original.body.text);
            const chunks = planChunks(original.body);
            const bodyDigest = yield* digestBytes(bytes);
            const chunkDigests = yield* Effect.forEach(chunks, (chunk) => digestBytes(chunk.bytes));
            if (
              unit.manifest.byteLength !== bytes.length ||
              unit.manifest.contentDigest !== bodyDigest ||
              chunks.length !== unit.manifest.chunks.length ||
              chunks.some((chunk) => {
                const expected = unit.manifest.chunks[chunk.index];
                return (
                  expected === undefined ||
                  expected.index !== chunk.index ||
                  expected.byteLength !== chunk.bytes.length ||
                  expected.digest !== chunkDigests[chunk.index]
                );
              }) ||
              (yield* encodeMasking(unit.manifest.masking)) !==
                (yield* encodeMasking(original.body.ranges))
            )
              return yield* new SharedContextStoreError({
                operation: "commitCapture",
                cause: "Captured manifest does not match its masked body.",
              });
            const manifestJson = yield* encodeManifest(unit.manifest);
            let rejectedByFence = false;
            if (unit.manifest.origin._tag === "capture") {
              const origin = unit.manifest.origin;
              const threadKey = `${origin.environmentId}:${origin.threadId}`;
              const cachedFence =
                (yield* loadCachedPolicies(unit.accountId)).get(threadKey) ?? null;
              const droppedState = droppedThreadFences.get(unit.accountId);
              const droppedFence = droppedState?.byThread.get(threadKey) ?? null;
              rejectedByFence =
                !acceptsThreadCapturedUnit({
                  policyRevision: origin.policyRevision,
                  fence: cachedFence,
                }) ||
                !acceptsThreadCapturedUnit({
                  policyRevision: origin.policyRevision,
                  fence: droppedFence,
                }) ||
                origin.policyRevision < (droppedState?.evictedFloor ?? 0);
            }
            const existing = (yield* decodeStoredUpload(
              yield* sql`SELECT manifest_json, masked_text FROM shared_context_outbox
            WHERE account_id = ${unit.accountId} AND item_id = ${unit.manifest.sourceUnitId}`,
            ))[0];
            if (existing !== undefined) {
              if (
                existing.manifest_json !== manifestJson ||
                existing.masked_text !== original.body.text
              )
                return yield* new SharedContextStoreError({
                  operation: "commitCapture",
                  cause: "Captured identity already has different immutable content.",
                });
              if (rejectedByFence) {
                rejectedOutcome ??= yield* encodeOutcome({
                  _tag: "rejected",
                  reason: "capture-disabled-after-capture",
                });
                yield* sql`UPDATE shared_context_outbox SET outcome_json = ${rejectedOutcome}
                WHERE account_id = ${unit.accountId} AND item_id = ${unit.manifest.sourceUnitId}
                  AND (outcome_json IS NULL OR json_extract(outcome_json, '$._tag') = 'held')`;
              }
            } else if (rejectedByFence) {
              rejectedOutcome ??= yield* encodeOutcome({
                _tag: "rejected",
                reason: "capture-disabled-after-capture",
              });
              yield* sql`INSERT INTO shared_context_outbox (account_id, item_id, manifest_json, masked_text, outcome_json)
              VALUES (${unit.accountId}, ${unit.manifest.sourceUnitId}, ${manifestJson}, ${original.body.text}, ${rejectedOutcome})`;
            } else {
              yield* sql`INSERT INTO shared_context_outbox (account_id, item_id, manifest_json, masked_text)
              VALUES (${unit.accountId}, ${unit.manifest.sourceUnitId}, ${manifestJson}, ${original.body.text})`;
            }
          }
          for (const entry of parsed.gaps) {
            gapAccounts.add(entry.accountId);
            yield* saveGap(entry);
          }
          if (parsed.nativeCapture !== undefined) {
            const floor =
              parsed.nativeCapture.sequenceFloor ??
              (yield* decodeCursorRows(
                yield* sql`SELECT sequence FROM shared_context_capture_cursor WHERE singleton = 1`,
              ))[0]?.sequence ??
              0;
            yield* sql`INSERT INTO shared_context_native_captures (account_id, thread_id, turn_item_id, sequence_floor)
              VALUES (${parsed.nativeCapture.accountId}, ${parsed.nativeCapture.threadId}, ${parsed.nativeCapture.turnItemId}, ${floor})
              ON CONFLICT(account_id, thread_id, turn_item_id) DO NOTHING`;
            yield* sql`UPDATE shared_context_pending_captures SET boundary = 'settled', event_json = '{}', header_json = '{}'
              WHERE account_id = ${parsed.nativeCapture.accountId}
                AND thread_id = ${parsed.nativeCapture.threadId}
                AND logical_key = ${`turn-item:${parsed.nativeCapture.turnItemId}`}
                AND boundary IS NULL`;
          }
          if (parsed.settlePending !== undefined) {
            yield* sql`UPDATE shared_context_pending_captures SET boundary = 'settled', event_json = '{}', header_json = '{}'
              WHERE account_id = ${parsed.settlePending.accountId}
                AND thread_id = ${parsed.settlePending.threadId}
                AND logical_key = ${parsed.settlePending.logicalKey}
                AND boundary = 'interrupted'`;
          }
          if (parsed.throughSequence !== null) {
            yield* sql`UPDATE shared_context_capture_cursor SET sequence = MAX(sequence, ${parsed.throughSequence}) WHERE singleton = 1`;
          }
          committed = true;
        }),
      );
      for (const accountId of gapAccounts) bumpBodyEpoch(accountId);
      return committed;
    },
    Effect.mapError((cause) => new SharedContextStoreError({ operation: "commitCapture", cause })),
  );
  const hasNativeCapture: SharedContextStore["Service"]["hasNativeCapture"] = Effect.fn(
    "SharedContextStore.hasNativeCapture",
  )(
    function* (input) {
      const parsed = yield* decodeNativeCaptureLookup(input);
      const rows = yield* sql`SELECT 1 AS present FROM shared_context_native_captures
        WHERE account_id = ${parsed.accountId}
          AND thread_id = ${parsed.threadId}
          AND turn_item_id = ${parsed.turnItemId}
        LIMIT 1`;
      return rows.length > 0;
    },
    Effect.mapError(
      (cause) => new SharedContextStoreError({ operation: "hasNativeCapture", cause }),
    ),
  );
  const pendingUploads: SharedContextStore["Service"]["pendingUploads"] = Effect.fn(
    "SharedContextStore.pendingUploads",
  )(
    function* (input) {
      const parsed = yield* decodeUploadRequest(input);
      return yield* sql.withTransaction(
        Effect.gen(function* () {
          const partition =
            (yield* readPartitions).find((state) => state.accountId === parsed.accountId) ?? null;
          if (publishGate(partition).kind !== "publish") return [];
          const rows = yield* decodeUploadRows(
            yield* sql`SELECT item_id, manifest_json, masked_text FROM shared_context_outbox
          WHERE account_id = ${parsed.accountId} AND (outcome_json IS NULL OR json_extract(outcome_json, '$._tag') = 'held')
          AND (${parsed.origins ?? "all"} = 'all' OR json_extract(manifest_json, '$.origin._tag') = 'import')
          ORDER BY item_id LIMIT ${parsed.limit}`,
          );
          return rows.map((row) => ({
            itemId: row.item_id,
            manifest: row.manifest_json,
            chunks: planChunks(maskCredentials(row.masked_text, { detectors: [], marks: [] })),
          }));
        }),
      );
    },
    Effect.mapError((cause) => new SharedContextStoreError({ operation: "pendingUploads", cause })),
  );
  const applySyncPage: SharedContextStore["Service"]["applySyncPage"] = Effect.fn(
    "SharedContextStore.applySyncPage",
  )(
    function* (input) {
      const parsed = yield* decodeSync(input);
      let rollbackDroppedFences: (() => void) | undefined;
      yield* sql
        .withTransaction(
          Effect.gen(function* () {
            const allStored = yield* readStoredPartitions;
            const stored = allStored.find((state) => state.accountId === parsed.accountId);
            const releasingRecoveryHold =
              parsed.replaceSnapshot &&
              parsed.releaseRecoveryHold === true &&
              stored?.kind === "held" &&
              stored.reason === "recovery-hold" &&
              !allStored.some((state) => state.kind === "active");
            if (
              stored === undefined ||
              (!releasingRecoveryHold &&
                (stored.kind !== "active" || stored.bindingId !== parsed.bindingId))
            )
              return yield* new SharedContextStoreError({
                operation: "applySyncPage",
                cause: "Partition binding is unavailable or held.",
              });
            const partition: ActivePartitionState | null = releasingRecoveryHold
              ? {
                  kind: "active",
                  accountId: parsed.accountId,
                  bindingId: parsed.bindingId,
                  epoch: null,
                  cursor: null,
                  lastChangeId: null,
                  mode: "snapshot-needed",
                }
              : (() => {
                  const state = toPartitionState(stored);
                  return state.kind === "active" ? state : null;
                })();
            if (partition === null)
              return yield* new SharedContextStoreError({
                operation: "applySyncPage",
                cause: "Partition binding is unavailable or held.",
              });
            if (
              (partition.epoch !== null && partition.epoch !== parsed.through.epoch) ||
              (partition.cursor !== null && parsed.through.revision < partition.cursor) ||
              (partition.cursor === parsed.through.revision &&
                partition.lastChangeId !== null &&
                partition.lastChangeId !== parsed.through.changeId)
            )
              return yield* new SharedContextStoreError({
                operation: "applySyncPage",
                cause: "Sync cursor conflicts with the current lineage.",
              });
            if (parsed.entities.some((value) => value.changedAt > parsed.through.revision))
              return yield* new SharedContextStoreError({
                operation: "applySyncPage",
                cause: "Entity exceeds the declared sync cursor.",
              });
            const replacesControls =
              parsed.replaceSnapshot ||
              parsed.entities.some(
                (entry) =>
                  entry.entity._tag === "controls" ||
                  (entry.entity._tag === "tombstone" && entry.entity.ref._tag === "controls"),
              );
            const controlKey = entityKey({ _tag: "controls" });
            let priorPolicies: ReadonlyArray<ThreadCapturePolicy> = [];
            if (replacesControls) {
              const priorControlRows = yield* decodeCacheRows(
                yield* sql`SELECT entity_key, changed_at, entity_json FROM shared_context_cache
                WHERE account_id = ${parsed.accountId} AND entity_key = ${controlKey} LIMIT 1`,
              );
              const priorEntry = priorControlRows[0]?.entity_json;
              priorPolicies =
                priorEntry?._tag === "controls" ? (priorEntry.threadCapturePolicies ?? []) : [];
            }
            if (parsed.replaceSnapshot)
              yield* sql`DELETE FROM shared_context_cache WHERE account_id = ${parsed.accountId}`;
            for (const incoming of parsed.entities) {
              let entity = incoming.entity;
              let expectedRef: EntityRef;
              switch (entity._tag) {
                case "record":
                  expectedRef = { _tag: "record", recordId: entity.record.recordId };
                  break;
                case "source":
                  expectedRef = { _tag: "source", sourceUnitId: entity.manifest.sourceUnitId };
                  break;
                case "shared-project":
                  expectedRef = {
                    _tag: "shared-project",
                    sharedProjectId: entity.project.sharedProjectId,
                  };
                  break;
                case "link":
                  expectedRef = {
                    _tag: "link",
                    environmentId: entity.link.environmentId,
                    localProjectId: entity.link.localProjectId,
                  };
                  break;
                case "controls":
                  expectedRef = { _tag: "controls" };
                  break;
                case "suppression":
                  expectedRef = {
                    _tag: "suppression",
                    suppressionId: entity.suppression.suppressionId,
                  };
                  break;
                case "deletion":
                  expectedRef = { _tag: "deletion", deletionId: entity.deletion.deletionId };
                  break;
                case "run":
                  expectedRef = { _tag: "run", runId: entity.run.runId };
                  break;
                case "import-grant":
                  expectedRef = { _tag: "import-grant", importGrantId: entity.grant.importGrantId };
                  break;
                case "control-request":
                  expectedRef = { _tag: "control-request", requestId: entity.request.requestId };
                  break;
                case "tombstone":
                  expectedRef = entity.ref;
                  break;
                default: {
                  const unhandled: never = entity;
                  return unhandled;
                }
              }
              if (entityKey(expectedRef) !== incoming.key)
                return yield* new SharedContextStoreError({
                  operation: "applySyncPage",
                  cause: "Cache key does not identify its entity.",
                });
              if (entity._tag === "source") {
                const tombstone = (yield* decodeSourceTombstoneRows(
                  yield* sql`SELECT changed_at FROM shared_context_source_tombstones
                WHERE account_id = ${parsed.accountId} AND source_unit_id = ${entity.manifest.sourceUnitId}`,
                ))[0];
                if (tombstone !== undefined && tombstone.changed_at >= incoming.changedAt) {
                  entity = { _tag: "tombstone", ref: expectedRef, changedAt: tombstone.changed_at };
                }
              }
              if (entity._tag === "source" && entity.maskedText !== null)
                entity = {
                  ...entity,
                  maskedText: maskCredentials(entity.maskedText, { detectors: [], marks: [] }).text,
                };
              if (entity._tag === "record") {
                const record = entity.record;
                let body = record.body;
                switch (body._tag) {
                  case "memory":
                    body = {
                      ...body,
                      claim: maskCredentials(body.claim, { detectors: [], marks: [] }).text,
                    };
                    break;
                  case "correction":
                    body = {
                      ...body,
                      statement: maskCredentials(body.statement, { detectors: [], marks: [] }).text,
                    };
                    break;
                  case "working-snapshot":
                    body = {
                      ...body,
                      summary: maskCredentials(body.summary, { detectors: [], marks: [] }).text,
                    };
                    break;
                  case "review-item":
                    body = {
                      ...body,
                      candidate: maskCredentials(body.candidate, { detectors: [], marks: [] }).text,
                    };
                    break;
                  case "accepted-plan":
                  case "plan-proposal":
                    body = {
                      ...body,
                      items: body.items.map((item) => ({
                        ...item,
                        text: maskCredentials(item.text, { detectors: [], marks: [] }).text,
                      })),
                    };
                    break;
                  case "progress":
                    break;
                  default: {
                    const unhandled: never = body;
                    return unhandled;
                  }
                }
                entity = { ...entity, record: { ...record, body } };
              }
              const existing = (yield* decodeCacheRows(
                yield* sql`SELECT entity_key, changed_at, entity_json FROM shared_context_cache
            WHERE account_id = ${parsed.accountId} AND entity_key = ${incoming.key}`,
              ))[0];
              const selected = mergeEntity(
                existing === undefined
                  ? undefined
                  : {
                      key: existing.entity_key,
                      changedAt: existing.changed_at,
                      entity: existing.entity_json,
                    },
                { ...incoming, entity },
              );
              if (selected.entity._tag === "tombstone" && selected.entity.ref._tag === "source") {
                const sourceUnitId = selected.entity.ref.sourceUnitId;
                yield* sql`INSERT INTO shared_context_source_tombstones (account_id, source_unit_id, changed_at)
                VALUES (${parsed.accountId}, ${sourceUnitId}, ${selected.changedAt})
                ON CONFLICT(account_id, source_unit_id) DO UPDATE SET changed_at = MAX(changed_at, excluded.changed_at)`;
                yield* sql`DELETE FROM shared_context_outbox WHERE account_id = ${parsed.accountId} AND item_id = ${sourceUnitId}`;
              }
              const encoded = yield* encodeEntity(selected.entity);
              yield* sql`INSERT INTO shared_context_cache (account_id, entity_key, changed_at, entity_json)
            VALUES (${parsed.accountId}, ${selected.key}, ${selected.changedAt}, ${encoded})
            ON CONFLICT(account_id, entity_key) DO UPDATE SET changed_at = excluded.changed_at, entity_json = excluded.entity_json`;
            }
            const nextState: ActivePartitionState = {
              ...partition,
              epoch: parsed.through.epoch,
              cursor: parsed.through.revision,
              lastChangeId: parsed.through.changeId,
              mode: parsed.mode,
            };
            const prevObserved = stored.kind === "active" ? (stored.observedHead ?? null) : null;
            const nextObserved =
              prevObserved !== null &&
              prevObserved.bindingId === parsed.bindingId &&
              prevObserved.epoch === parsed.through.epoch
                ? prevObserved.head > parsed.through.revision
                  ? prevObserved
                  : { ...prevObserved, head: parsed.through.revision }
                : undefined;
            const encoded = yield* encodeStoredPartition(withObservedHead(nextState, nextObserved));
            yield* sql`UPDATE shared_context_partitions SET state_json = ${encoded} WHERE account_id = ${parsed.accountId}`;
            if (
              replacesControls &&
              (priorPolicies.length > 0 || droppedThreadFences.has(parsed.accountId))
            ) {
              const afterControlRows = yield* decodeCacheRows(
                yield* sql`SELECT entity_key, changed_at, entity_json FROM shared_context_cache
              WHERE account_id = ${parsed.accountId} AND entity_key = ${controlKey} LIMIT 1`,
              );
              const afterEntry = afterControlRows[0]?.entity_json;
              const afterPolicies =
                afterEntry?._tag === "controls" ? (afterEntry.threadCapturePolicies ?? []) : [];
              const afterKeys = new Set(
                afterPolicies.map((policy) => `${policy.environmentId}:${policy.threadId}`),
              );
              const droppedFences = new Map(
                priorPolicies
                  .filter((policy) => !afterKeys.has(`${policy.environmentId}:${policy.threadId}`))
                  .map((policy) => [`${policy.environmentId}:${policy.threadId}`, policy]),
              );
              if (droppedFences.size > 0) {
                // Settle queued captures and unread capture headers rejected by fences leaving the cache.
                const queuedCaptures = yield* decodeUploadRows(
                  yield* sql`SELECT item_id, manifest_json, masked_text FROM shared_context_outbox
                WHERE account_id = ${parsed.accountId}
                  AND (outcome_json IS NULL OR json_extract(outcome_json, '$._tag') = 'held')
                  AND json_extract(manifest_json, '$.origin._tag') = 'capture'`,
                );
                const rejectedOutcome = yield* encodeOutcome({
                  _tag: "rejected",
                  reason: "capture-disabled-after-capture",
                });
                for (const queued of queuedCaptures) {
                  const origin = queued.manifest_json.origin;
                  if (origin._tag !== "capture") continue;
                  const fence = droppedFences.get(`${origin.environmentId}:${origin.threadId}`);
                  if (
                    fence !== undefined &&
                    !acceptsThreadCapturedUnit({ policyRevision: origin.policyRevision, fence })
                  ) {
                    yield* sql`UPDATE shared_context_outbox SET outcome_json = ${rejectedOutcome}
                  WHERE account_id = ${parsed.accountId} AND item_id = ${queued.item_id}`;
                  }
                }
                const pendingHeaders = yield* decodeCaptureHeaderRows(
                  yield* sql`SELECT sequence, header_json FROM shared_context_capture_headers
                WHERE account_id = ${parsed.accountId}
                  AND sequence > COALESCE((SELECT sequence FROM shared_context_capture_cursor WHERE singleton = 1), 0)
                  AND json_extract(header_json, '$.stamp._tag') = 'capture'`,
                );
                for (const header of pendingHeaders) {
                  const origin = header.header_json.stamp.origin;
                  const fence = droppedFences.get(`${origin.environmentId}:${origin.threadId}`);
                  if (
                    fence !== undefined &&
                    !acceptsThreadCapturedUnit({ policyRevision: origin.policyRevision, fence })
                  ) {
                    yield* sql`DELETE FROM shared_context_capture_headers WHERE sequence = ${header.sequence}`;
                  }
                }
              }
              // Record dropped fences before transaction commit so concurrent commitCapture sees zero gap.
              rollbackDroppedFences = updateDroppedThreadFences(
                parsed.accountId,
                droppedFences,
                afterPolicies,
              );
            }
          }),
        )
        .pipe(Effect.onError(() => Effect.sync(() => rollbackDroppedFences?.())));
      bumpBodyEpoch(parsed.accountId);
    },
    Effect.mapError((cause) => new SharedContextStoreError({ operation: "applySyncPage", cause })),
  );
  const storeHydratedBody: SharedContextStore["Service"]["storeHydratedBody"] = Effect.fn(
    "SharedContextStore.storeHydratedBody",
  )(
    function* (input) {
      const parsed = yield* decodeStoreHydratedBody(input);
      const { witness } = parsed;
      let answer: BodyFetchAnswer;
      if (parsed.entity._tag === "tombstone") {
        answer = { kind: "tombstone", responseEpoch: parsed.responseEpoch };
      } else if (parsed.entity._tag === "source") {
        const bytes =
          parsed.entity.maskedText === null
            ? null
            : new TextEncoder().encode(parsed.entity.maskedText);
        const bodyDigest = bytes === null ? null : ContentDigest.make(yield* digestBytes(bytes));
        answer = {
          kind: "body",
          sourceUnitId: parsed.entity.manifest.sourceUnitId,
          changedAt: parsed.changedAt,
          responseEpoch: parsed.responseEpoch,
          maskedText: parsed.entity.maskedText,
          bodyDigest,
          bodyByteLength: bytes === null ? null : bytes.byteLength,
        };
      } else {
        return { kind: "discard", reason: "other-source" } satisfies BodyFetchVerdict;
      }
      const verdict = yield* sql.withTransaction(
        Effect.gen(function* () {
          if (answer.kind === "tombstone")
            return { kind: "discard", reason: "tombstone" } satisfies BodyFetchVerdict;
          const storedPartitions = yield* readStoredPartitions;
          const activePartitions = storedPartitions.filter((state) => state.kind === "active");
          const onlyActive = activePartitions.length === 1 ? activePartitions[0] : undefined;
          if (onlyActive === undefined || onlyActive.kind !== "active")
            return { kind: "discard", reason: "binding-changed" } satisfies BodyFetchVerdict;
          if (onlyActive.accountId !== witness.accountId)
            return { kind: "discard", reason: "account-changed" } satisfies BodyFetchVerdict;
          if (onlyActive.bindingId !== witness.bindingId)
            return { kind: "discard", reason: "binding-changed" } satisfies BodyFetchVerdict;
          if (onlyActive.epoch === null || onlyActive.epoch !== witness.epoch)
            return { kind: "discard", reason: "epoch-changed" } satisfies BodyFetchVerdict;
          const activePartition = toPartitionState(onlyActive);
          if (activePartition.kind !== "active")
            return { kind: "discard", reason: "binding-changed" } satisfies BodyFetchVerdict;
          if (deliveryGate(activePartition).kind === "hold")
            return { kind: "discard", reason: "partition-held" } satisfies BodyFetchVerdict;
          if (
            knownHeadAhead({
              applied: activePartition.cursor,
              bindingId: activePartition.bindingId,
              epoch: activePartition.epoch,
              observed: onlyActive.observedHead ?? null,
            })
          )
            return { kind: "discard", reason: "head-ahead" } satisfies BodyFetchVerdict;
          let blocked: "tombstone" | "suppressed" | "deleted" | null = null;
          const tombstone = (yield* decodeSourceTombstoneRows(
            yield* sql`SELECT changed_at FROM shared_context_source_tombstones
              WHERE account_id = ${witness.accountId} AND source_unit_id = ${witness.sourceUnitId}
              LIMIT 1`,
          ))[0];
          if (tombstone !== undefined) blocked = "tombstone";
          const sourceKey = entityKey({ _tag: "source", sourceUnitId: witness.sourceUnitId });
          const currentRow = (yield* decodeCacheRows(
            yield* sql`SELECT entity_key, changed_at, entity_json FROM shared_context_cache
              WHERE account_id = ${witness.accountId} AND entity_key = ${sourceKey}
              LIMIT 1`,
          ))[0];
          if (currentRow?.entity_json._tag === "tombstone") blocked = "tombstone";
          const currentSource =
            currentRow !== undefined && currentRow.entity_json._tag === "source"
              ? currentRow.entity_json
              : undefined;
          if (blocked === null && currentSource !== undefined && currentRow !== undefined) {
            const blockRows = yield* decodeCacheRows(
              yield* sql`SELECT entity_key, changed_at, entity_json FROM shared_context_cache
                WHERE account_id = ${witness.accountId}
                  AND json_extract(entity_json, '$._tag') IN ('suppression', 'deletion')`,
            );
            const deletions: CacheSnapshot["deletions"][number][] = [];
            for (const row of blockRows) {
              if (row.entity_json._tag === "deletion") deletions.push(row.entity_json.deletion);
              else if (
                row.entity_json._tag === "suppression" &&
                row.entity_json.suppression.state === "active" &&
                row.entity_json.suppression.units.some(
                  (ref) => ref.sourceUnitId === witness.sourceUnitId,
                )
              ) {
                blocked = "suppressed";
              }
            }
            if (
              sourceDeletedBy(
                { manifest: currentSource.manifest, changedAt: currentRow.changed_at },
                deletions,
              )
            )
              blocked = "deleted";
          }
          let currentLink: BodyFetchLinkWitness | undefined;
          if (witness.link !== undefined) {
            const linkKey = entityKey({
              _tag: "link",
              environmentId: witness.link.environmentId,
              localProjectId: witness.link.localProjectId,
            });
            const linkRow = (yield* decodeCacheRows(
              yield* sql`SELECT entity_key, changed_at, entity_json FROM shared_context_cache
                WHERE account_id = ${witness.accountId} AND entity_key = ${linkKey}
                LIMIT 1`,
            ))[0];
            if (
              linkRow?.entity_json._tag === "link" &&
              linkRow.entity_json.link.state === "active"
            ) {
              const link = linkRow.entity_json.link;
              if (
                currentSource === undefined ||
                currentSource.manifest.sharedProjectId === link.sharedProjectId
              ) {
                currentLink = {
                  environmentId: link.environmentId,
                  localProjectId: link.localProjectId,
                  sharedProjectId: link.sharedProjectId,
                  generation: link.generation,
                };
              }
            }
          }
          const current: BodyFetchWitness | null =
            currentSource === undefined || currentRow === undefined
              ? null
              : {
                  bindingId: onlyActive.bindingId,
                  accountId: onlyActive.accountId,
                  epoch: onlyActive.epoch,
                  sourceUnitId: currentSource.manifest.sourceUnitId,
                  changedAt: currentRow.changed_at,
                  contentDigest: currentSource.manifest.contentDigest,
                  byteLength: currentSource.manifest.byteLength,
                  ...(currentLink === undefined ? {} : { link: currentLink }),
                };
          const checked = checkFetchedBody({
            requested: witness,
            current,
            answer,
            blocked,
          });
          if (checked.kind !== "store" || currentSource === undefined) return checked;
          const storedText = maskCredentials(checked.maskedText, { detectors: [], marks: [] }).text;
          const encoded = yield* encodeEntity({
            _tag: "source",
            manifest: currentSource.manifest,
            maskedText: storedText,
          });
          yield* sql`UPDATE shared_context_cache SET entity_json = ${encoded}
            WHERE account_id = ${witness.accountId} AND entity_key = ${sourceKey}`;
          return { kind: "store", maskedText: storedText } satisfies BodyFetchVerdict;
        }),
      );
      if (verdict.kind === "store") bumpBodyEpoch(parsed.witness.accountId);
      return verdict;
    },
    Effect.mapError(
      (cause) => new SharedContextStoreError({ operation: "storeHydratedBody", cause }),
    ),
  );
  const turnSourceRead = Effect.fn("SharedContextStore.turnSourceRead")(function* (
    accountId: AccountId,
    link: ProjectLink,
    controls: AccountControlState,
    turn: TurnReadHint | undefined,
  ): Effect.fn.Return<
    ScopedCacheKey["sources"] | "branch",
    SqlError.SqlError | Schema.SchemaError
  > {
    if (
      turn === undefined ||
      turn.explicitWorkScope !== null ||
      controls.workScopeSelections?.some(
        (selection) =>
          selection.environmentId === link.environmentId &&
          selection.localProjectId === link.localProjectId &&
          selection.sharedProjectId === link.sharedProjectId &&
          selection.linkGeneration === link.generation &&
          selection.workScopeId !== null,
      )
    )
      return "full";
    const branch =
      turn.defaultBranch === null || turn.branch === turn.defaultBranch ? null : turn.branch;
    const [candidate] = yield* decodeTurnSources(
      yield* sql`
      SELECT 'full' AS source FROM shared_context_cache
      WHERE account_id = ${accountId} AND scope_project_id = ${link.sharedProjectId}
        AND scope_environment_id IS NULL
      UNION ALL
      SELECT 'full' AS source FROM shared_context_cache
      WHERE account_id = ${accountId} AND scope_project_id = ${link.sharedProjectId}
        AND scope_environment_id = ${link.environmentId} AND scope_thread_id = ${turn.threadId}
      UNION ALL
      SELECT 'branch' AS source FROM shared_context_cache
      WHERE account_id = ${accountId} AND scope_project_id = ${link.sharedProjectId}
        AND scope_branch = ${branch}
      LIMIT 1`,
    );
    if (candidate === undefined) return "project-only";
    return candidate.source === "branch" &&
      turn.defaultBranch === undefined &&
      turn.probeDefaultBranch
      ? "branch"
      : "full";
  });
  const readScopedCache = Effect.fn("SharedContextStore.readScopedCache")(function* (
    partition: ActivePartitionState,
    sharedProjectId: SharedProjectId | null,
    sourceRead: ScopedCacheKey["sources"] = "full",
  ) {
    if (partition.cursor === null || partition.epoch === null) return null;
    const cached = readLru(partition, sharedProjectId, sourceRead);
    if (cached !== null) return cached;
    const accountRows = sql`SELECT entity_key, changed_at, entity_json FROM shared_context_cache
      WHERE account_id = ${partition.accountId}`;
    const candidates =
      sourceRead === "full"
        ? accountRows
        : sql`${accountRows} AND entity_key < '["source",'
              UNION ALL
              ${accountRows} AND entity_key >= '["source"]'`;
    const rows = yield* decodeCacheRows(
      yield* sharedProjectId === null
        ? sql`${accountRows}
            AND json_extract(entity_json, '$._tag') IN ('controls', 'link', 'source', 'record', 'suppression', 'deletion', 'import-grant')
            ORDER BY entity_key`
        : sql`SELECT entity_key, changed_at, entity_json FROM (${candidates})
            WHERE (
                json_extract(entity_json, '$._tag') IN ('controls', 'suppression', 'deletion')
                OR (json_extract(entity_json, '$._tag') = 'link' AND json_extract(entity_json, '$.link.sharedProjectId') = ${sharedProjectId})
                OR (json_extract(entity_json, '$._tag') = 'source' AND json_extract(entity_json, '$.manifest.sharedProjectId') = ${sharedProjectId})
                OR (json_extract(entity_json, '$._tag') = 'import-grant' AND json_extract(entity_json, '$.grant.sharedProjectId') = ${sharedProjectId})
                OR (
                  json_extract(entity_json, '$._tag') = 'record'
                  AND (
                    json_extract(entity_json, '$.record.body.scope._tag') = 'personal'
                    OR json_extract(entity_json, '$.record.body.scope.sharedProjectId') = ${sharedProjectId}
                    OR json_extract(entity_json, '$.record.body.sharedProjectId') = ${sharedProjectId}
                    OR json_extract(entity_json, '$.record.body.workScope.sharedProjectId') = ${sharedProjectId}
                  )
                )
              )
            ORDER BY entity_key`,
    );
    let controls: AccountControlState | null = null;
    let controlsChangedAt: AccountRevision | null = null;
    let threadCapturePolicies: ReadonlyArray<ThreadCapturePolicy> = [];
    const records: SharedRecord[] = [];
    const sources: CachedSource[] = [];
    const includedSources = new Set<string>();
    const links: CacheSnapshot["links"][number][] = [];
    const suppressions: CacheSnapshot["suppressions"][number][] = [];
    const deletions: CacheSnapshot["deletions"][number][] = [];
    const importGrants: NonNullable<CacheSnapshot["importGrants"]>[number][] = [];
    for (const row of rows) {
      const entity = row.entity_json;
      switch (entity._tag) {
        case "controls":
          controls = entity.controls;
          controlsChangedAt = row.changed_at;
          threadCapturePolicies = entity.threadCapturePolicies ?? [];
          break;
        case "link":
          if (sharedProjectId === null || entity.link.sharedProjectId === sharedProjectId)
            links.push(entity.link);
          break;
        case "source":
          if (sharedProjectId === null || entity.manifest.sharedProjectId === sharedProjectId) {
            includedSources.add(entity.manifest.sourceUnitId);
            sources.push({
              manifest: entity.manifest,
              maskedText: entity.maskedText,
              changedAt: row.changed_at,
            });
          }
          break;
        case "record": {
          const body = entity.record.body;
          let applies: boolean;
          switch (body._tag) {
            case "memory":
            case "correction":
            case "review-item":
              applies =
                body.scope._tag === "personal" || body.scope.sharedProjectId === sharedProjectId;
              break;
            case "progress":
            case "accepted-plan":
            case "plan-proposal":
              applies = body.sharedProjectId === sharedProjectId;
              break;
            case "working-snapshot":
              applies = body.workScope.sharedProjectId === sharedProjectId;
              break;
            default: {
              const unhandled: never = body;
              return unhandled;
            }
          }
          if (sharedProjectId === null || applies) records.push(entity.record);
          break;
        }
        case "suppression":
          suppressions.push(entity.suppression);
          break;
        case "deletion":
          deletions.push(entity.deletion);
          break;
        case "import-grant":
          if (sharedProjectId === null || entity.grant.sharedProjectId === sharedProjectId)
            importGrants.push(entity.grant);
          break;
        case "shared-project":
        case "run":
        case "control-request":
        case "tombstone":
          break;
        default: {
          const unhandled: never = entity;
          return unhandled;
        }
      }
    }
    if (controls === null || controlsChangedAt === null) return null;
    if (sharedProjectId !== null) {
      // Personal memories can cite evidence captured in another project; load only those manifests without bodies.
      const extraKeys = [
        ...new Set(
          records.flatMap((record) =>
            record.body._tag === "memory" && record.body.scope._tag === "personal"
              ? record.body.evidence
                  .filter((ref) => !includedSources.has(ref.sourceUnitId))
                  .map((ref) => entityKey({ _tag: "source", sourceUnitId: ref.sourceUnitId }))
              : [],
          ),
        ),
      ];
      if (extraKeys.length > 0) {
        const encodedKeys = yield* encodeEntityKeys(extraKeys);
        const extraRows = yield* decodeCacheRows(
          yield* sql`SELECT entity_key, changed_at, json_set(entity_json, '$.maskedText', NULL) AS entity_json
            FROM shared_context_cache
            WHERE account_id = ${partition.accountId}
              AND entity_key IN (SELECT value FROM json_each(${encodedKeys}))
              AND json_extract(entity_json, '$._tag') = 'source'
            ORDER BY entity_key`,
        );
        for (const row of extraRows) {
          if (row.entity_json._tag === "source")
            sources.push({
              manifest: row.entity_json.manifest,
              maskedText: null,
              changedAt: row.changed_at,
            });
        }
      }
    }
    const gapRows = yield* decodeGapRows(
      yield* sql`SELECT shared_project_id, work_scope_id, gap_json FROM shared_context_coverage_gaps
        WHERE account_id = ${partition.accountId} AND (${sharedProjectId} IS NULL OR shared_project_id = ${sharedProjectId}) ORDER BY gap_key`,
    );
    const snapshot: CacheSnapshot = {
      accountId: partition.accountId,
      partition,
      links,
      controls,
      controlsChangedAt,
      threadCapturePolicies,
      records,
      sources,
      suppressions,
      deletions,
      importGrants,
      coverageGaps: gapRows.map((row) => ({
        sharedProjectId: row.shared_project_id,
        workScopeId: row.work_scope_id,
        gap: row.gap_json,
      })),
    };
    writeLru(partition, sharedProjectId, sourceRead, snapshot);
    return snapshot;
  });
  const cacheSnapshot: SharedContextStore["Service"]["cacheSnapshot"] = Effect.fn(
    "SharedContextStore.cacheSnapshot",
  )(
    function* (input) {
      const parsed = yield* decodeSnapshotRequest(input);
      return yield* sql.withTransaction(
        Effect.gen(function* () {
          const stored = (yield* readStoredPartitions).find(
            (state) => state.accountId === parsed.accountId,
          );
          if (stored === undefined || stored.kind !== "active") return null;
          const partition = toPartitionState(stored);
          if (partition.kind !== "active") return null;
          return yield* readScopedCache(partition, parsed.sharedProjectId);
        }),
      );
    },
    Effect.mapError((cause) => new SharedContextStoreError({ operation: "cacheSnapshot", cause })),
  );
  const readThreadCapturePolicies: SharedContextStore["Service"]["readThreadCapturePolicies"] =
    Effect.fn("SharedContextStore.readThreadCapturePolicies")(
      function* (accountId) {
        const parsed = yield* decodeAccount(accountId);
        const controlKey = entityKey({ _tag: "controls" });
        const rows = yield* decodeCacheRows(
          yield* sql`SELECT entity_key, changed_at, entity_json FROM shared_context_cache
            WHERE account_id = ${parsed} AND entity_key = ${controlKey} LIMIT 1`,
        );
        const entry = rows[0]?.entity_json;
        return entry?._tag === "controls" ? (entry.threadCapturePolicies ?? []) : [];
      },
      Effect.mapError(
        (cause) => new SharedContextStoreError({ operation: "readThreadCapturePolicies", cause }),
      ),
    );
  const readLinkAndControls = Effect.fn("SharedContextStore.readLinkAndControls")(function* (
    accountId: AccountId,
    environmentId: EnvironmentId,
    localProjectId: ProjectId,
  ) {
    const controlKey = entityKey({ _tag: "controls" });
    const linkKey = entityKey({ _tag: "link", environmentId, localProjectId });
    const rows = yield* decodeCacheRows(
      yield* sql`SELECT entity_key, changed_at, entity_json FROM shared_context_cache
        WHERE account_id = ${accountId} AND entity_key IN (${controlKey}, ${linkKey})`,
    );
    let controls: AccountControlState | null = null;
    let link: ProjectLink | null = null;
    for (const row of rows) {
      if (row.entity_json._tag === "controls") controls = row.entity_json.controls;
      else if (row.entity_json._tag === "link" && row.entity_json.link.state === "active")
        link = row.entity_json.link;
    }
    return { controls, link };
  });
  const readFreshSnapshot: SharedContextStore["Service"]["readFreshSnapshot"] = Effect.fn(
    "SharedContextStore.readFreshSnapshot",
  )(
    function* (input) {
      const parsed = yield* decodeFreshSnapshotRequest(input);
      return yield* sql.withTransaction(
        Effect.gen(function* () {
          const stored = yield* readStoredPartitions;
          if (stored.length === 0) return { kind: "signed-out" } satisfies FreshStoreSnapshot;
          const active = stored.filter((state) => state.kind === "active");
          const only = active.length === 1 ? active[0] : undefined;
          if (only === undefined) {
            const first = stored[0];
            if (first === undefined) return { kind: "signed-out" } satisfies FreshStoreSnapshot;
            return {
              kind: "partition-held",
              accountId: first.accountId,
              partitions: stored.map(toPartitionState),
            } satisfies FreshStoreSnapshot;
          }
          const partition = toPartitionState(only);
          if (partition.kind !== "active")
            return {
              kind: "partition-held",
              accountId: only.accountId,
              partitions: stored.map(toPartitionState),
            } satisfies FreshStoreSnapshot;
          const observed = only.observedHead ?? null;
          if (
            observed !== null &&
            knownHeadAhead({
              applied: partition.cursor,
              bindingId: partition.bindingId,
              epoch: partition.epoch,
              observed,
            })
          ) {
            const meta =
              partition.cursor === null
                ? { controls: null, link: null }
                : yield* readLinkAndControls(
                    partition.accountId,
                    parsed.environmentId,
                    parsed.localProjectId,
                  );
            return {
              kind: "withheld",
              accountId: partition.accountId,
              partition,
              applied: partition.cursor,
              observedHead: observed.head,
              link: meta.link,
              controls: meta.controls,
            } satisfies FreshStoreSnapshot;
          }
          if (partition.cursor === null || partition.epoch === null)
            return {
              kind: "no-cache",
              accountId: partition.accountId,
              partition,
            } satisfies FreshStoreSnapshot;
          if (deliveryGate(partition).kind === "hold")
            return {
              kind: "no-cache",
              accountId: partition.accountId,
              partition,
            } satisfies FreshStoreSnapshot;
          const { controls, link } = yield* readLinkAndControls(
            partition.accountId,
            parsed.environmentId,
            parsed.localProjectId,
          );
          if (controls === null)
            return {
              kind: "no-cache",
              accountId: partition.accountId,
              partition,
            } satisfies FreshStoreSnapshot;
          if (link === null)
            return {
              kind: "not-linked",
              accountId: partition.accountId,
              partition,
              controls,
            } satisfies FreshStoreSnapshot;
          const sourceRead = yield* turnSourceRead(
            partition.accountId,
            link,
            controls,
            parsed.turn,
          );
          const cache = yield* readScopedCache(
            partition,
            link.sharedProjectId,
            sourceRead === "branch" ? "project-only" : sourceRead,
          );
          if (cache === null)
            return {
              kind: "no-cache",
              accountId: partition.accountId,
              partition,
            } satisfies FreshStoreSnapshot;
          return {
            kind: "view",
            accountId: partition.accountId,
            partition,
            link,
            cache,
            ...(sourceRead === "branch" ? { branchCandidate: true } : {}),
          } satisfies FreshStoreSnapshot;
        }),
      );
    },
    Effect.mapError(
      (cause) => new SharedContextStoreError({ operation: "readFreshSnapshot", cause }),
    ),
  );
  const settleUploads: SharedContextStore["Service"]["settleUploads"] = Effect.fn(
    "SharedContextStore.settleUploads",
  )(
    function* (input) {
      const parsed = yield* decodeSettlement(input);
      yield* sql.withTransaction(
        Effect.gen(function* () {
          for (const entry of parsed.results) {
            const row = (yield* decodeOutcomeRows(
              yield* sql`SELECT outcome_json FROM shared_context_outbox
            WHERE account_id = ${parsed.accountId} AND item_id = ${entry.itemId}`,
            ))[0];
            if (row === undefined) {
              const deleted = (yield* decodeSourceTombstoneRows(
                yield* sql`SELECT changed_at FROM shared_context_source_tombstones
              WHERE account_id = ${parsed.accountId} AND source_unit_id = ${entry.itemId}`,
              ))[0];
              if (deleted !== undefined) continue;
              return yield* new SharedContextStoreError({
                operation: "settleUploads",
                cause: "Upload does not belong to this account.",
              });
            }
            if (row.outcome_json !== null && row.outcome_json._tag !== "held") continue;
            const result = entry.result;
            if (
              (result._tag === "published" ||
                result._tag === "duplicate" ||
                result._tag === "review" ||
                result._tag === "proposal") &&
              (result.ref._tag !== "source" || result.ref.sourceUnitId !== entry.itemId)
            )
              return yield* new SharedContextStoreError({
                operation: "settleUploads",
                cause: "Upload result refers to another entity.",
              });
            const encoded = yield* encodeOutcome(result);
            yield* sql`UPDATE shared_context_outbox SET outcome_json = ${encoded}
            WHERE account_id = ${parsed.accountId} AND item_id = ${entry.itemId}`;
          }
        }),
      );
    },
    Effect.mapError((cause) => new SharedContextStoreError({ operation: "settleUploads", cause })),
  );
  const uploadSummary: SharedContextStore["Service"]["uploadSummary"] = Effect.fn(
    "SharedContextStore.uploadSummary",
  )(
    function* (input) {
      const parsed = yield* decodeHistoryRequest(input);
      const rows = yield* decodeSummaryRows(
        yield* sql`SELECT manifest_json, outcome_json FROM shared_context_outbox WHERE account_id = ${parsed.accountId}`,
      );
      let pending = 0;
      const rejected = new Map<PublicationRejection, number>();
      const held = new Map<PublicationHold, number>();
      for (const row of rows) {
        const outcome = row.outcome_json;
        if (outcome === null) pending += 1;
        else if (outcome._tag === "rejected" && !USER_ACTION_REJECTIONS.has(outcome.reason))
          rejected.set(outcome.reason, (rejected.get(outcome.reason) ?? 0) + 1);
        else if (outcome._tag === "held")
          held.set(outcome.reason, (held.get(outcome.reason) ?? 0) + 1);
      }
      const counts = <Reason extends string>(map: ReadonlyMap<Reason, number>) =>
        [...map]
          .sort(([left], [right]) => left.localeCompare(right))
          .map(([reason, count]) => ({ reason, count }));
      return {
        pending,
        rejected: [...rejected.values()].reduce((sum, count) => sum + count, 0),
        rejectedReasons: counts(rejected),
        held: counts(held),
      };
    },
    Effect.mapError((cause) => new SharedContextStoreError({ operation: "uploadSummary", cause })),
  );
  const retainedHistory: SharedContextStore["Service"]["retainedHistory"] = Effect.fn(
    "SharedContextStore.retainedHistory",
  )(
    function* (input) {
      const parsed = yield* decodeHistoryRequest(input);
      return yield* sql.withTransaction(
        Effect.gen(function* () {
          const rows = yield* decodeHistoryRows(
            yield* sql`SELECT json_extract(entity_json, '$.manifest') AS manifest_json FROM shared_context_cache
        WHERE account_id = ${parsed.accountId} AND json_extract(entity_json, '$._tag') = 'source'
        UNION ALL SELECT manifest_json FROM shared_context_outbox
        WHERE account_id = ${parsed.accountId}
          AND (outcome_json IS NULL OR json_extract(outcome_json, '$._tag') != 'rejected')`,
          );
          const links = yield* decodeHistoryLinks(
            yield* sql`SELECT json_extract(entity_json, '$.link') AS link_json FROM shared_context_cache
        WHERE account_id = ${parsed.accountId} AND json_extract(entity_json, '$._tag') = 'link'`,
          );
          return {
            sources: [
              ...new Map(
                rows.map((row) => [row.manifest_json.sourceUnitId, row.manifest_json]),
              ).values(),
            ],
            links: links.map((row) => row.link_json),
          };
        }),
      );
    },
    Effect.mapError(
      (cause) => new SharedContextStoreError({ operation: "retainedHistory", cause }),
    ),
  );
  const readDelivery: SharedContextStore["Service"]["readDelivery"] = Effect.fn(
    "SharedContextStore.readDelivery",
  )(
    function* (input) {
      const parsed = yield* decodeDeliveryRequest(input);
      const row = (yield* decodeDeliveryRows(
        yield* "threadId" in parsed
          ? sql`SELECT record_json FROM shared_context_deliveries
            WHERE account_id = ${parsed.accountId} AND thread_id = ${parsed.threadId}
              AND (${parsed.turnOnly === true ? 1 : 0} = 0 OR coalesce(json_extract(record_json, '$.channel'), 'unknown') != 'retrieval')
            ORDER BY sequence DESC LIMIT 1`
          : sql`SELECT record_json FROM shared_context_deliveries
            WHERE account_id = ${parsed.accountId} AND delivery_id = ${parsed.deliveryId}`,
      ))[0];
      if (row === undefined) return null;
      if (
        row.record_json.accountId !== parsed.accountId ||
        ("threadId" in parsed
          ? row.record_json.threadId !== parsed.threadId
          : row.record_json.deliveryId !== parsed.deliveryId)
      )
        return yield* new SharedContextStoreError({
          operation: "readDelivery",
          cause: "Delivery scope does not match its storage key.",
        });
      return row.record_json;
    },
    Effect.mapError((cause) => new SharedContextStoreError({ operation: "readDelivery", cause })),
  );
  const readLatestSentForContext: SharedContextStore["Service"]["readLatestSentForContext"] =
    Effect.fn("SharedContextStore.readLatestSentForContext")(
      function* (input) {
        const parsed = yield* decodeSentContextLookup(input);
        const row = (yield* decodeDeliveryRows(
          yield* sql`SELECT record_json FROM shared_context_deliveries
            WHERE account_id = ${parsed.accountId}
              AND thread_id = ${parsed.threadId}
              AND json_extract(record_json, '$.contextKey') = ${parsed.contextKey}
              AND json_extract(record_json, '$.state') IN ('delivered', 'stale')
            ORDER BY sequence DESC LIMIT 1`,
        ))[0];
        if (row === undefined) return null;
        if (
          row.record_json.accountId !== parsed.accountId ||
          row.record_json.threadId !== parsed.threadId ||
          row.record_json.contextKey !== parsed.contextKey
        )
          return yield* new SharedContextStoreError({
            operation: "readLatestSentForContext",
            cause: "Delivery scope does not match its storage key.",
          });
        return row.record_json;
      },
      Effect.mapError(
        (cause) => new SharedContextStoreError({ operation: "readLatestSentForContext", cause }),
      ),
    );
  const markThreadDeliveriesStale: SharedContextStore["Service"]["markThreadDeliveriesStale"] =
    Effect.fn("SharedContextStore.markThreadDeliveriesStale")(
      function* (input) {
        const parsed = yield* decodeMarkStaleInput(input);
        yield* sql.withTransaction(
          Effect.gen(function* () {
            const rows = yield* decodeStaleCandidateRows(
              yield* sql`SELECT delivery_id, record_json FROM shared_context_deliveries
                WHERE account_id = ${parsed.accountId}
                  AND thread_id = ${parsed.threadId}
                  AND json_extract(record_json, '$.state') IN ('selected', 'pending', 'delivered')
                  AND COALESCE(json_extract(record_json, '$.channel'), 'turn') != 'retrieval'
                  AND COALESCE(json_extract(record_json, '$.contextKey'), '') != 'retrieval'`,
            );
            for (const row of rows) {
              const encoded = yield* encodeDelivery({ ...row.record_json, state: "stale" });
              yield* sql`UPDATE shared_context_deliveries
                SET record_json = ${encoded}
                WHERE account_id = ${parsed.accountId} AND delivery_id = ${row.delivery_id}`;
            }
          }),
        );
      },
      Effect.mapError(
        (cause) => new SharedContextStoreError({ operation: "markThreadDeliveriesStale", cause }),
      ),
    );
  const readDeliveries: SharedContextStore["Service"]["readDeliveries"] = Effect.fn(
    "SharedContextStore.readDeliveries",
  )(
    function* (input) {
      const ids = yield* encodeDeliveryIds(input.deliveryIds);
      const rows = yield* decodeDeliveryRows(
        yield* sql`SELECT record_json FROM shared_context_deliveries WHERE account_id = ${input.accountId} AND delivery_id IN (SELECT value FROM json_each(${ids})) ORDER BY sequence`,
      );
      if (
        rows.some(
          (row) =>
            row.record_json.accountId !== input.accountId ||
            !input.deliveryIds.includes(row.record_json.deliveryId),
        )
      )
        return yield* new SharedContextStoreError({
          operation: "readDeliveries",
          cause: "Delivery scope does not match its storage key.",
        });
      return rows.map((row) => row.record_json);
    },
    Effect.mapError((cause) => new SharedContextStoreError({ operation: "readDeliveries", cause })),
  );
  const readThreadDeliveries: SharedContextStore["Service"]["readThreadDeliveries"] = Effect.fn(
    "SharedContextStore.readThreadDeliveries",
  )(
    function* (input) {
      const parsed = yield* decodeMarkStaleInput(input);
      const rows = yield* decodeDeliveryRows(
        yield* sql`SELECT record_json FROM shared_context_deliveries
            WHERE account_id = ${parsed.accountId}
              AND thread_id = ${parsed.threadId}
              AND json_extract(record_json, '$.state') IN ('selected', 'delivered', 'stale')
            ORDER BY sequence DESC
            LIMIT 64`,
      );
      if (
        rows.some(
          (row) =>
            row.record_json.accountId !== parsed.accountId ||
            row.record_json.threadId !== parsed.threadId,
        )
      )
        return yield* new SharedContextStoreError({
          operation: "readThreadDeliveries",
          cause: "Delivery scope does not match its storage key.",
        });
      return rows.map((row) => row.record_json);
    },
    Effect.mapError(
      (cause) => new SharedContextStoreError({ operation: "readThreadDeliveries", cause }),
    ),
  );
  const upsertDeliveryInTx = Effect.fn("SharedContextStore.upsertDeliveryInTx")(function* (
    parsed: DeliveryRecord,
  ) {
    const existing = (yield* decodeDeliveryRows(
      yield* sql`SELECT record_json FROM shared_context_deliveries
          WHERE account_id = ${parsed.accountId} AND delivery_id = ${parsed.deliveryId}`,
    ))[0]?.record_json;
    if (
      existing !== undefined &&
      (yield* encodeProvenance(existing)) !== (yield* encodeProvenance(parsed)) &&
      !(
        existing.state === "pending" &&
        existing.delivered.length === 0 &&
        existing.atRevision === null &&
        existing.threadId === parsed.threadId
      )
    )
      return yield* new SharedContextStoreError({
        operation: "writeDelivery",
        cause: "Delivery provenance is immutable after selection.",
      });
    // Provider-reset stale barriers are terminal so late sent callbacks cannot reinstate old briefs.
    if (existing?.state === "stale") return;
    if (existing?.state === "delivered" && parsed.state !== "delivered" && parsed.state !== "stale")
      return;
    const encoded = yield* encodeDelivery(parsed);
    yield* sql`INSERT INTO shared_context_deliveries (account_id, thread_id, delivery_id, record_json)
          VALUES (${parsed.accountId}, ${parsed.threadId}, ${parsed.deliveryId}, ${encoded})
          ON CONFLICT(account_id, delivery_id) DO UPDATE SET record_json = excluded.record_json`;
  });
  const writeDelivery: SharedContextStore["Service"]["writeDelivery"] = Effect.fn(
    "SharedContextStore.writeDelivery",
  )(
    function* (record) {
      const parsed = yield* decodeDelivery(record);
      if (
        parsed.state === "unavailable" &&
        parsed.turn?.reason !== undefined &&
        parsed.delivered.length === 0
      ) {
        const deliveryId = DeliveryId.make(`skipped-turn:${parsed.threadId}`);
        const encoded = yield* encodeDelivery({ ...parsed, deliveryId });
        yield* sql`INSERT INTO shared_context_deliveries (account_id, thread_id, delivery_id, record_json)
          VALUES (${parsed.accountId}, ${parsed.threadId}, ${deliveryId}, ${encoded})
          ON CONFLICT(account_id, delivery_id) DO UPDATE
            SET sequence = excluded.sequence, record_json = excluded.record_json`;
        return;
      }
      yield* sql.withTransaction(upsertDeliveryInTx(parsed));
    },
    Effect.mapError((cause) => new SharedContextStoreError({ operation: "writeDelivery", cause })),
  );
  const commitFencedDelivery: SharedContextStore["Service"]["commitFencedDelivery"] = Effect.fn(
    "SharedContextStore.commitFencedDelivery",
  )(
    function* (input) {
      const parsed = yield* decodeDelivery(input.record);
      return yield* sql.withTransaction(
        Effect.gen(function* () {
          const stored = yield* readStoredPartitions;
          const active = stored.filter((state) => state.kind === "active");
          const only = active.length === 1 ? active[0] : undefined;
          if (only === undefined || only.kind !== "active") {
            const first = stored[0];
            return {
              kind: "fenced",
              partition: first === undefined ? null : toPartitionState(first),
              observed: null,
            } satisfies FencedDeliveryOutcome;
          }
          const partition = toPartitionState(only);
          const observed = only.observedHead ?? null;
          if (
            partition.kind !== "active" ||
            partition.accountId !== parsed.accountId ||
            partition.bindingId !== input.fence.bindingId ||
            partition.epoch !== input.fence.epoch ||
            partition.cursor !== input.fence.cursor ||
            deliveryGate(partition).kind === "hold" ||
            knownHeadAhead({
              applied: partition.cursor,
              bindingId: partition.bindingId,
              epoch: partition.epoch,
              observed,
            })
          ) {
            return {
              kind: "fenced",
              partition,
              observed,
            } satisfies FencedDeliveryOutcome;
          }
          yield* upsertDeliveryInTx(parsed);
          return { kind: "committed" } satisfies FencedDeliveryOutcome;
        }),
      );
    },
    Effect.mapError(
      (cause) => new SharedContextStoreError({ operation: "commitFencedDelivery", cause }),
    ),
  );
  const savePreview: SharedContextStore["Service"]["savePreview"] = Effect.fn(
    "SharedContextStore.savePreview",
  )(
    function* (preview) {
      const parsed = yield* decodePreview(preview);
      const blobs = yield* decodePreviewBytes(
        [...preview.bytes].map(([artifact_key, body]) => ({ artifact_key, body })),
      );
      const bytesByArtifact = new Map(blobs.map((blob) => [blob.artifact_key, blob.body]));
      if (
        bytesByArtifact.size !== parsed.entries.length ||
        new Set(parsed.entries.map((entry) => entry.artifact.artifactKey)).size !==
          parsed.entries.length
      )
        return yield* new SharedContextStoreError({
          operation: "savePreview",
          cause: "Preview artifacts are incomplete or duplicated.",
        });
      for (const [index, entry] of parsed.entries.entries()) {
        const bytes = bytesByArtifact.get(entry.artifact.artifactKey);
        const original = preview.entries[index];
        if (
          bytes === undefined ||
          original === undefined ||
          entry.accountId !== parsed.accountId ||
          entry.previewId !== parsed.previewId ||
          entry.artifact.rootId !== parsed.rootId
        )
          return yield* new SharedContextStoreError({
            operation: "savePreview",
            cause: "Preview metadata does not match its scope.",
          });
        const fingerprint = yield* digestBytes(bytes);
        const reviewed = new TextEncoder().encode(entry.reviewedText);
        const reparsed = parseArtifact(entry.artifact, bytes);
        if (
          fingerprint !== entry.fingerprint ||
          fingerprint !== entry.artifact.revision ||
          reviewed.length !== bytes.length ||
          reviewed.some((byte, offset) => byte !== bytes[offset]) ||
          reparsed.kind === "unsupported" ||
          (yield* encodeParsedImport(reparsed)) !== (yield* encodeParsedImport(original.parsed))
        )
          return yield* new SharedContextStoreError({
            operation: "savePreview",
            cause: "Preview bytes differ from the reviewed artifact.",
          });
      }
      const encoded = yield* encodePreviewEntries(parsed.entries);
      yield* sql.withTransaction(
        Effect.gen(function* () {
          const existing = (yield* decodePreviewRows(
            yield* sql`SELECT root_id, entries_json FROM shared_context_previews
          WHERE account_id = ${parsed.accountId} AND preview_id = ${parsed.previewId}`,
          ))[0];
          if (existing !== undefined) {
            if (
              existing.root_id !== parsed.rootId ||
              (yield* encodePreviewEntries(existing.entries_json)) !== encoded
            )
              return yield* new SharedContextStoreError({
                operation: "savePreview",
                cause: "Reviewed preview revisions cannot be overwritten.",
              });
            const stored = yield* decodePreviewBytes(
              yield* sql`SELECT artifact_key, body FROM shared_context_preview_bytes
            WHERE account_id = ${parsed.accountId} AND preview_id = ${parsed.previewId}`,
            );
            if (
              stored.length !== blobs.length ||
              stored.some((blob) => {
                const bytes = bytesByArtifact.get(blob.artifact_key);
                return (
                  bytes === undefined ||
                  bytes.length !== blob.body.length ||
                  blob.body.some((byte, index) => byte !== bytes[index])
                );
              })
            )
              return yield* new SharedContextStoreError({
                operation: "savePreview",
                cause: "Reviewed preview bytes cannot be overwritten.",
              });
            return;
          }
          yield* sql`INSERT INTO shared_context_previews (account_id, preview_id, root_id, entries_json)
          VALUES (${parsed.accountId}, ${parsed.previewId}, ${parsed.rootId}, ${encoded})`;
          for (const blob of blobs)
            yield* sql`INSERT INTO shared_context_preview_bytes (account_id, preview_id, artifact_key, body)
          VALUES (${parsed.accountId}, ${parsed.previewId}, ${blob.artifact_key}, ${blob.body})`;
        }),
      );
    },
    Effect.mapError((cause) => new SharedContextStoreError({ operation: "savePreview", cause })),
  );
  const loadPreview: SharedContextStore["Service"]["loadPreview"] = Effect.fn(
    "SharedContextStore.loadPreview",
  )(
    function* (input) {
      const parsed = yield* decodePreviewRequest(input);
      return yield* sql.withTransaction(
        Effect.gen(function* () {
          const existing = (yield* decodePreviewRows(
            yield* sql`SELECT root_id, entries_json FROM shared_context_previews
          WHERE account_id = ${parsed.accountId} AND preview_id = ${parsed.previewId}`,
          ))[0];
          if (existing === undefined) return null;
          const blobs = yield* decodePreviewBytes(
            yield* sql`SELECT artifact_key, body FROM shared_context_preview_bytes
          WHERE account_id = ${parsed.accountId} AND preview_id = ${parsed.previewId} ORDER BY artifact_key`,
          );
          const bytes = new Map(blobs.map((blob) => [blob.artifact_key, blob.body]));
          const entries: PreviewEntry[] = [];
          for (const entry of existing.entries_json) {
            const body = bytes.get(entry.artifact.artifactKey);
            if (
              body === undefined ||
              entry.accountId !== parsed.accountId ||
              entry.previewId !== parsed.previewId ||
              entry.artifact.rootId !== existing.root_id
            )
              return yield* new SharedContextStoreError({
                operation: "loadPreview",
                cause: "Stored preview scope or bytes are incomplete.",
              });
            const fingerprint = yield* digestBytes(body);
            const reviewed = new TextEncoder().encode(entry.reviewedText);
            const artifact = parseArtifact(entry.artifact, body);
            if (
              fingerprint !== entry.fingerprint ||
              reviewed.length !== body.length ||
              reviewed.some((byte, index) => byte !== body[index]) ||
              artifact.kind === "unsupported"
            )
              return yield* new SharedContextStoreError({
                operation: "loadPreview",
                cause: "Stored preview no longer matches its reviewed revision.",
              });
            entries.push({ ...entry, parsed: artifact });
          }
          if (entries.length !== bytes.size)
            return yield* new SharedContextStoreError({
              operation: "loadPreview",
              cause: "Stored preview has unreviewed artifacts.",
            });
          return {
            accountId: parsed.accountId,
            previewId: parsed.previewId,
            rootId: existing.root_id,
            entries,
            bytes,
          };
        }),
      );
    },
    Effect.mapError((cause) => new SharedContextStoreError({ operation: "loadPreview", cause })),
  );
  const dropPartition: SharedContextStore["Service"]["dropPartition"] = Effect.fn(
    "SharedContextStore.dropPartition",
  )(
    function* (accountId) {
      const parsed = yield* decodeAccount(accountId);
      yield* sql`DELETE FROM shared_context_partitions WHERE account_id = ${parsed}`;
      droppedThreadFences.delete(parsed);
      bumpBodyEpoch(parsed);
    },
    Effect.mapError((cause) => new SharedContextStoreError({ operation: "dropPartition", cause })),
  );
  return SharedContextStore.of({
    readPartitions,
    readPartitionsWithObservedHead,
    readActivePartition,
    writePartitions,
    recordObservedHead,
    releaseRecoveryHold,
    captureCursor,
    commitCapture,
    hasNativeCapture,
    pendingUploads,
    settleUploads,
    uploadSummary,
    retainedHistory,
    applySyncPage,
    storeHydratedBody,
    cacheSnapshot,
    readThreadCapturePolicies,
    readFreshSnapshot,
    readDelivery,
    readLatestSentForContext,
    markThreadDeliveriesStale,
    readDeliveries,
    readThreadDeliveries,
    writeDelivery,
    commitFencedDelivery,
    savePreview,
    loadPreview,
    dropPartition,
  });
});

export const layer = Layer.effect(SharedContextStore, make);
