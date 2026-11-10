import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as Hex from "effect/encoding/Hex";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { EnvironmentId, ThreadId, NonNegativeInt, PositiveInt } from "@cocode/contracts";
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
  type EntityRef,
  ArtifactKey,
  ContentDigest,
  ImportGeneration,
  ImportSelection,
  CoverageGap,
  ImportPreviewId,
  ItemResult,
  ProviderRootId,
  RecordRef,
  SharedProjectId,
  SourceUnitManifest,
  ProjectLink,
  PublicationHold,
  PublicationRejection,
  WorkScopeId,
} from "@cocode/contracts/sharedContext";
import { PartitionHoldReason } from "@cocode/contracts/sharedContextRpc";
import type { CachedSource, CacheSnapshot } from "./brief.ts";
import { maskCredentials, planChunks, type MaskedText } from "@cocode/shared/sharedContext/capture";
import {
  ARTIFACT_FORMATS,
  parseArtifact,
  type PreviewEntry,
} from "@cocode/shared/sharedContext/importArtifacts";
import type { CachedEntity, PartitionMode, PartitionState } from "./sync.ts";
import { publishGate, entityKey, mergeEntity } from "./sync.ts";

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
export const DeliveryRecord = Schema.Struct({
  accountId: AccountId,
  deliveryId: DeliveryId,
  threadId: ThreadId,
  state: DeliveryState,
  delivered: Schema.Array(Delivered),
  atRevision: Schema.NullOr(AccountRevision),
  contextKey: Schema.optionalKey(Schema.String),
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

export class SharedContextStore extends Context.Service<
  SharedContextStore,
  {
    readonly readPartitions: Effect.Effect<ReadonlyArray<PartitionState>, SharedContextStoreError>;
    readonly writePartitions: (
      states: ReadonlyArray<PartitionState>,
    ) => Effect.Effect<void, SharedContextStoreError>;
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
    }) => Effect.Effect<void, SharedContextStoreError>;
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
    }) => Effect.Effect<void, SharedContextStoreError>;
    readonly cacheSnapshot: (input: {
      readonly accountId: AccountId;
      readonly sharedProjectId: SharedProjectId | null;
    }) => Effect.Effect<CacheSnapshot | null, SharedContextStoreError>;
    readonly readDelivery: (
      input:
        | { readonly accountId: AccountId; readonly threadId: ThreadId }
        | { readonly accountId: AccountId; readonly deliveryId: DeliveryId },
    ) => Effect.Effect<DeliveryRecord | null, SharedContextStoreError>;
    readonly readDeliveries: (input: {
      readonly accountId: AccountId;
      readonly deliveryIds: ReadonlyArray<DeliveryId>;
    }) => Effect.Effect<ReadonlyArray<DeliveryRecord>, SharedContextStoreError>;
    readonly writeDelivery: (
      record: DeliveryRecord,
    ) => Effect.Effect<void, SharedContextStoreError>;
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
const decodePartitions = Schema.decodeUnknownEffect(Schema.Array(Partition));
const encodePartition = Schema.encodeEffect(Schema.fromJsonString(Partition));
const decodePartitionRows = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ state_json: Schema.fromJsonString(Partition) })),
);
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
  }),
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
    Schema.Struct({ accountId: AccountId, threadId: ThreadId }),
    Schema.Struct({ accountId: AccountId, deliveryId: DeliveryId }),
  ]),
);
const encodeProvenance = Schema.encodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      threadId: ThreadId,
      delivered: Schema.Array(Delivered),
      atRevision: Schema.NullOr(AccountRevision),
      contextKey: Schema.optionalKey(Schema.String),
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

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const digests = yield* Digest.Digest;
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
  const readPartitions = Effect.gen(function* () {
    const rows = yield* decodePartitionRows(
      yield* sql`SELECT state_json FROM shared_context_partitions ORDER BY account_id`,
    );
    return rows.map((row) => row.state_json);
  }).pipe(
    Effect.withSpan("SharedContextStore.readPartitions"),
    Effect.mapError((cause) => new SharedContextStoreError({ operation: "readPartitions", cause })),
  );
  const writePartitions: SharedContextStore["Service"]["writePartitions"] = Effect.fn(
    "SharedContextStore.writePartitions",
  )(
    function* (states) {
      const parsed = yield* decodePartitions(states);
      yield* sql.withTransaction(
        Effect.gen(function* () {
          const current = new Map((yield* readPartitions).map((state) => [state.accountId, state]));
          for (const state of parsed) {
            const previous = current.get(state.accountId);
            const protectedHold =
              previous?.kind === "held" &&
              (previous.reason === "revoked" ||
                previous.reason === "relink-required" ||
                previous.reason === "recovery-hold");
            const next =
              protectedHold && !(state.kind === "held" && state.reason === "recovery-hold")
                ? previous
                : state;
            const stateJson = yield* encodePartition(next);
            yield* sql`INSERT INTO shared_context_partitions (account_id, state_json)
            VALUES (${state.accountId}, ${stateJson})
            ON CONFLICT(account_id) DO UPDATE SET state_json = excluded.state_json`;
            current.set(state.accountId, next);
          }
        }),
      );
    },
    Effect.mapError(
      (cause) => new SharedContextStoreError({ operation: "writePartitions", cause }),
    ),
  );
  const releaseRecoveryHold: SharedContextStore["Service"]["releaseRecoveryHold"] = Effect.fn(
    "SharedContextStore.releaseRecoveryHold",
  )(
    function* (input) {
      yield* sql.withTransaction(
        Effect.gen(function* () {
          const partition = (yield* readPartitions).find(
            (state) => state.accountId === input.accountId,
          );
          if (partition?.kind !== "held" || partition.reason !== "recovery-hold") return;
          const stateJson = yield* encodePartition({
            kind: "active",
            accountId: input.accountId,
            bindingId: input.bindingId,
            epoch: null,
            cursor: null,
            lastChangeId: null,
            mode: "snapshot-needed",
          });
          yield* sql`UPDATE shared_context_partitions SET state_json = ${stateJson} WHERE account_id = ${input.accountId}`;
        }),
      );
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
      yield* sql.withTransaction(
        Effect.gen(function* () {
          for (const [index, unit] of parsed.units.entries()) {
            const tombstone = (yield* decodeSourceTombstoneRows(
              yield* sql`SELECT changed_at FROM shared_context_source_tombstones
              WHERE account_id = ${unit.accountId} AND source_unit_id = ${unit.manifest.sourceUnitId}`,
            ))[0];
            if (tombstone !== undefined) {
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
            } else {
              yield* sql`INSERT INTO shared_context_outbox (account_id, item_id, manifest_json, masked_text)
              VALUES (${unit.accountId}, ${unit.manifest.sourceUnitId}, ${manifestJson}, ${original.body.text})`;
            }
          }
          for (const entry of parsed.gaps) {
            yield* saveGap(entry);
          }
          if (parsed.throughSequence !== null) {
            yield* sql`UPDATE shared_context_capture_cursor SET sequence = MAX(sequence, ${parsed.throughSequence}) WHERE singleton = 1`;
          }
        }),
      );
    },
    Effect.mapError((cause) => new SharedContextStoreError({ operation: "commitCapture", cause })),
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
      yield* sql.withTransaction(
        Effect.gen(function* () {
          const partition = (yield* readPartitions).find(
            (state) => state.accountId === parsed.accountId,
          );
          if (
            partition === undefined ||
            partition.kind !== "active" ||
            partition.bindingId !== parsed.bindingId
          )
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
          const next = {
            ...partition,
            epoch: parsed.through.epoch,
            cursor: parsed.through.revision,
            lastChangeId: parsed.through.changeId,
            mode: parsed.mode,
          };
          const encoded = yield* encodePartition(next);
          yield* sql`UPDATE shared_context_partitions SET state_json = ${encoded} WHERE account_id = ${parsed.accountId}`;
        }),
      );
    },
    Effect.mapError((cause) => new SharedContextStoreError({ operation: "applySyncPage", cause })),
  );
  const cacheSnapshot: SharedContextStore["Service"]["cacheSnapshot"] = Effect.fn(
    "SharedContextStore.cacheSnapshot",
  )(
    function* (input) {
      const parsed = yield* decodeSnapshotRequest(input);
      return yield* sql.withTransaction(
        Effect.gen(function* () {
          const partition = (yield* readPartitions).find(
            (state) => state.accountId === parsed.accountId,
          );
          if (
            partition === undefined ||
            partition.kind !== "active" ||
            partition.cursor === null ||
            partition.epoch === null
          )
            return null;
          const rows = yield* decodeCacheRows(
            yield* sql`SELECT entity_key, changed_at, entity_json FROM shared_context_cache
          WHERE account_id = ${parsed.accountId} ORDER BY entity_key`,
          );
          let controls: AccountControlState | null = null;
          const records: SharedRecord[] = [];
          const sources: CachedSource[] = [];
          const links: CacheSnapshot["links"][number][] = [];
          const suppressions: CacheSnapshot["suppressions"][number][] = [];
          const deletions: CacheSnapshot["deletions"][number][] = [];
          const importGrants: NonNullable<CacheSnapshot["importGrants"]>[number][] = [];
          for (const row of rows) {
            const entity = row.entity_json;
            switch (entity._tag) {
              case "controls":
                controls = entity.controls;
                break;
              case "link":
                if (
                  parsed.sharedProjectId === null ||
                  entity.link.sharedProjectId === parsed.sharedProjectId
                )
                  links.push(entity.link);
                break;
              case "source":
                if (
                  parsed.sharedProjectId === null ||
                  entity.manifest.sharedProjectId === parsed.sharedProjectId
                )
                  sources.push({
                    manifest: entity.manifest,
                    maskedText: entity.maskedText,
                    changedAt: row.changed_at,
                  });
                break;
              case "record": {
                const body = entity.record.body;
                let applies: boolean;
                switch (body._tag) {
                  case "memory":
                  case "correction":
                  case "review-item":
                    applies =
                      body.scope._tag === "personal" ||
                      body.scope.sharedProjectId === parsed.sharedProjectId;
                    break;
                  case "progress":
                  case "accepted-plan":
                  case "plan-proposal":
                    applies = body.sharedProjectId === parsed.sharedProjectId;
                    break;
                  case "working-snapshot":
                    applies = body.workScope.sharedProjectId === parsed.sharedProjectId;
                    break;
                  default: {
                    const unhandled: never = body;
                    return unhandled;
                  }
                }
                if (parsed.sharedProjectId === null || applies) records.push(entity.record);
                break;
              }
              case "suppression":
                suppressions.push(entity.suppression);
                break;
              case "deletion":
                deletions.push(entity.deletion);
                break;
              case "import-grant":
                if (
                  parsed.sharedProjectId === null ||
                  entity.grant.sharedProjectId === parsed.sharedProjectId
                )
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
          if (controls === null) return null;
          const gapRows = yield* decodeGapRows(
            yield* sql`SELECT shared_project_id, work_scope_id, gap_json FROM shared_context_coverage_gaps
          WHERE account_id = ${parsed.accountId} AND (${parsed.sharedProjectId} IS NULL OR shared_project_id = ${parsed.sharedProjectId}) ORDER BY gap_key`,
          );
          return {
            accountId: parsed.accountId,
            partition,
            links,
            controls,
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
          } satisfies CacheSnapshot;
        }),
      );
    },
    Effect.mapError((cause) => new SharedContextStoreError({ operation: "cacheSnapshot", cause })),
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
        UNION ALL SELECT manifest_json FROM shared_context_outbox WHERE account_id = ${parsed.accountId}`,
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
            WHERE account_id = ${parsed.accountId} AND thread_id = ${parsed.threadId} ORDER BY sequence DESC LIMIT 1`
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
  const writeDelivery: SharedContextStore["Service"]["writeDelivery"] = Effect.fn(
    "SharedContextStore.writeDelivery",
  )(
    function* (record) {
      const parsed = yield* decodeDelivery(record);
      yield* sql.withTransaction(
        Effect.gen(function* () {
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
          if (
            existing?.state === "delivered" &&
            parsed.state !== "delivered" &&
            parsed.state !== "stale"
          )
            return;
          const encoded = yield* encodeDelivery(parsed);
          yield* sql`INSERT INTO shared_context_deliveries (account_id, thread_id, delivery_id, record_json)
          VALUES (${parsed.accountId}, ${parsed.threadId}, ${parsed.deliveryId}, ${encoded})
          ON CONFLICT(account_id, delivery_id) DO UPDATE SET record_json = excluded.record_json`;
        }),
      );
    },
    Effect.mapError((cause) => new SharedContextStoreError({ operation: "writeDelivery", cause })),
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
    },
    Effect.mapError((cause) => new SharedContextStoreError({ operation: "dropPartition", cause })),
  );
  return SharedContextStore.of({
    readPartitions,
    writePartitions,
    releaseRecoveryHold,
    captureCursor,
    commitCapture,
    pendingUploads,
    settleUploads,
    uploadSummary,
    retainedHistory,
    applySyncPage,
    cacheSnapshot,
    readDelivery,
    readDeliveries,
    writeDelivery,
    savePreview,
    loadPreview,
    dropPartition,
  });
});

export const layer = Layer.effect(SharedContextStore, make);
