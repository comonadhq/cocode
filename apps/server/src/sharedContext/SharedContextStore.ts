import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type { ThreadId } from "@cocode/contracts";
import type {
  AccountId,
  AccountRevision,
  ArtifactKey,
  CoverageGap,
  ImportPreviewId,
  ItemResult,
  LinkGeneration,
  ProviderRootId,
  SharedProjectId,
  SourceClass,
  SourceStreamKey,
  SourceUnitManifest,
  SyncCursor,
  UnitRange,
} from "@cocode/contracts/sharedContext";
import type { CacheSnapshot, DeliveredRef } from "@cocode/shared/sharedContext/brief";
import type { MaskedText } from "@cocode/shared/sharedContext/capture";
import type { PreviewEntry } from "@cocode/shared/sharedContext/importArtifacts";
import type {
  CachedEntity,
  PartitionMode,
  PartitionState,
} from "@cocode/shared/sharedContext/sync";

import type { DeliveryId, SharedContextStoreError } from "./SharedContext.ts";

export interface CapturedUnit {
  readonly accountId: AccountId;
  readonly sharedProjectId: SharedProjectId;
  readonly linkGeneration: LinkGeneration;
  readonly policyRevision: AccountRevision;
  readonly streamKey: SourceStreamKey;
  readonly range: UnitRange;
  readonly sourceClass: SourceClass;
  readonly gaps: ReadonlyArray<CoverageGap>;
  readonly body: MaskedText;
}

export interface PendingUpload {
  readonly itemId: string;
  readonly manifest: SourceUnitManifest;
  readonly chunks: ReadonlyArray<{ readonly index: number; readonly bytes: Uint8Array }>;
}

export type DeliveryState = "selected" | "pending" | "delivered" | "stale" | "unavailable";

export interface DeliveryRecord {
  readonly deliveryId: DeliveryId;
  readonly threadId: ThreadId;
  readonly state: DeliveryState;
  readonly delivered: ReadonlyArray<DeliveredRef>;
  readonly atRevision: AccountRevision | null;
}

export interface StoredPreview {
  readonly previewId: ImportPreviewId;
  readonly rootId: ProviderRootId;
  readonly entries: ReadonlyArray<PreviewEntry>;
  readonly bytes: ReadonlyMap<ArtifactKey, Uint8Array>;
}

/**
 * Account-partitioned SQLite state. Each method is one transaction. `commitCapture` advances the
 * event cursor with its outbox rows, and `applySyncPage` advances the sync cursor with its cache rows.
 */
export class SharedContextStore extends Context.Service<
  SharedContextStore,
  {
    readonly readPartitions: Effect.Effect<ReadonlyArray<PartitionState>, SharedContextStoreError>;
    readonly writePartitions: (
      states: ReadonlyArray<PartitionState>,
    ) => Effect.Effect<void, SharedContextStoreError>;
    readonly captureCursor: Effect.Effect<number, SharedContextStoreError>;
    readonly commitCapture: (input: {
      readonly throughSequence: number;
      readonly units: ReadonlyArray<CapturedUnit>;
      readonly gaps: ReadonlyArray<{ readonly accountId: AccountId; readonly gap: CoverageGap }>;
    }) => Effect.Effect<void, SharedContextStoreError>;
    readonly pendingUploads: (input: {
      readonly accountId: AccountId;
      readonly limit: number;
    }) => Effect.Effect<ReadonlyArray<PendingUpload>, SharedContextStoreError>;
    readonly settleUploads: (input: {
      readonly accountId: AccountId;
      readonly results: ReadonlyArray<{ readonly itemId: string; readonly result: ItemResult }>;
    }) => Effect.Effect<void, SharedContextStoreError>;
    readonly applySyncPage: (input: {
      readonly accountId: AccountId;
      readonly through: SyncCursor;
      readonly entities: ReadonlyArray<CachedEntity>;
      readonly mode: PartitionMode;
    }) => Effect.Effect<void, SharedContextStoreError>;
    readonly cacheSnapshot: (input: {
      readonly accountId: AccountId;
      readonly sharedProjectId: SharedProjectId | null;
    }) => Effect.Effect<CacheSnapshot | null, SharedContextStoreError>;
    readonly readDelivery: (
      threadId: ThreadId,
    ) => Effect.Effect<DeliveryRecord | null, SharedContextStoreError>;
    readonly writeDelivery: (
      record: DeliveryRecord,
    ) => Effect.Effect<void, SharedContextStoreError>;
    readonly savePreview: (preview: StoredPreview) => Effect.Effect<void, SharedContextStoreError>;
    readonly loadPreview: (
      previewId: ImportPreviewId,
    ) => Effect.Effect<StoredPreview | null, SharedContextStoreError>;
    readonly dropPartition: (accountId: AccountId) => Effect.Effect<void, SharedContextStoreError>;
  }
>()("cocode/sharedContext/SharedContextStore") {}
