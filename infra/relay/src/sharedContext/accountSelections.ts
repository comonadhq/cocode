import type { EnvironmentId, ProjectId } from "@cocode/contracts";
import * as Sc from "@cocode/contracts/sharedContext";
import * as Authority from "@cocode/shared/sharedContext/authority";
import { and, asc, desc, eq, inArray, isNotNull, ne, sql, type SQL } from "drizzle-orm";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Schema from "effect/Schema";

import * as RelayDb from "../db.ts";
import * as EvidenceFacts from "./evidenceFacts.ts";
import type { PersistenceFailure } from "./recordFacts.ts";
import type { SharedContextLedgerPersistenceError } from "./SharedContextLedger.ts";
import * as Tables from "./schema.ts";

type Read<A> = Effect.Effect<A, SharedContextLedgerPersistenceError>;

export interface StoredRecord {
  readonly record: Sc.SharedRecord;
  readonly state: "active" | "superseded";
  readonly fingerprint: Sc.ContentDigest | null;
}

export interface StoredSource {
  readonly manifest: Sc.SourceUnitManifest;
  readonly state: "staging" | "published" | "deleted";
  readonly byteLength: number;
  readonly publishedAt: Sc.AccountRevision | null;
  readonly deletedAt: Sc.AccountRevision | null;
}

export const DELETION_DERIVED_LIMIT = 200;
const WORK_SCOPE_INLINE_MAX_BYTES = 512;
const GIN_KEY_BATCH = 64;
const WORK_SCOPE_BATCH = 64;

export interface DeletionSelection {
  readonly sources: ReadonlyArray<StoredSource>;
  readonly records: ReadonlyArray<StoredRecord>;
  readonly units: ReadonlySet<Sc.SourceUnitId>;
  readonly recordIds: ReadonlySet<Sc.RecordId>;
  readonly unitCount: number;
  readonly derived: Sc.DeletionPreview["derived"];
  readonly derivedTotal: number;
  readonly omittedDerived: number;
  readonly digest: Sc.ContentDigest;
}

export interface ForgetSelection {
  readonly target: StoredRecord;
  readonly units: ReadonlySet<Sc.SourceUnitId>;
  readonly plan: Authority.ForgetPlan;
  readonly digest: Sc.ContentDigest;
}

export interface ForgetBatchTarget {
  readonly ref: Sc.RecordRef;
  readonly memory: Extract<Sc.SharedRecordBody, { readonly _tag: "memory" }>;
  readonly units: ReadonlyArray<Sc.SourceUnitId>;
}

/** Null when any record is missing, inactive, at another revision, duplicated with mismatched revision, or not a memory. */
export interface ForgetBatchSelection {
  readonly targets: ReadonlyArray<ForgetBatchTarget>;
  readonly units: ReadonlySet<Sc.SourceUnitId>;
  readonly plan: Authority.ForgetPlan;
  readonly digest: Sc.ContentDigest;
}

export type TopicOrigin = "working-snapshot" | "captured-source";

export interface WorkScopePage {
  readonly scopes: ReadonlyArray<Sc.WorkScope>;
  readonly next: Sc.WorkScopeId | null;
}

export interface SnapshotSlice {
  readonly refs: ReadonlyArray<Sc.EntityRef>;
  readonly nextAfter: Sc.EntityRef | null;
}

export const SNAPSHOT_TAG_ORDER = [
  "control-request",
  "controls",
  "deletion",
  "import-grant",
  "link",
  "record",
  "run",
  "shared-project",
  "source",
  "suppression",
] as const satisfies ReadonlyArray<Sc.EntityRef["_tag"]>;

type MissingSnapshotTag = Exclude<Sc.EntityRef["_tag"], (typeof SNAPSHOT_TAG_ORDER)[number]>;
export const SNAPSHOT_TAGS_COMPLETE: [MissingSnapshotTag] extends [never] ? true : false = true;

/** Byte key whose order equals JavaScript UTF-16 string order. Mirrors SQL `sc_utf16_key`. */
export const utf16Key = (value: string): Uint8Array => {
  const bytes: number[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const unit = value.charCodeAt(index);
    if (unit < 0x80) bytes.push(unit);
    else if (unit < 0x800) bytes.push(0xc0 + (unit >> 6), 0x80 + (unit & 0x3f));
    else bytes.push(0xe0 + (unit >> 12), 0x80 + ((unit >> 6) & 0x3f), 0x80 + (unit & 0x3f));
  }
  return Uint8Array.from(bytes);
};

/** Mirrors SQL `sc_json_id_key`: UTF-16 key of the JSON-quoted id inside `stableStringify` output. */
export const jsonIdKey = (value: string): Uint8Array => utf16Key(JSON.stringify(value));

export interface SnapshotCursor {
  readonly tag: Sc.EntityRef["_tag"];
  readonly keys: ReadonlyArray<Uint8Array>;
}

export const snapshotCursor = (ref: Sc.EntityRef): SnapshotCursor => {
  switch (ref._tag) {
    case "record":
      return { tag: ref._tag, keys: [jsonIdKey(ref.recordId)] };
    case "source":
      return { tag: ref._tag, keys: [jsonIdKey(ref.sourceUnitId)] };
    case "shared-project":
      return { tag: ref._tag, keys: [jsonIdKey(ref.sharedProjectId)] };
    case "link":
      return { tag: ref._tag, keys: [jsonIdKey(ref.environmentId), jsonIdKey(ref.localProjectId)] };
    case "controls":
      return { tag: ref._tag, keys: [] };
    case "suppression":
      return { tag: ref._tag, keys: [jsonIdKey(ref.suppressionId)] };
    case "deletion":
      return { tag: ref._tag, keys: [jsonIdKey(ref.deletionId)] };
    case "run":
      return { tag: ref._tag, keys: [jsonIdKey(ref.runId)] };
    case "import-grant":
      return { tag: ref._tag, keys: [jsonIdKey(ref.importGrantId)] };
    case "control-request":
      return { tag: ref._tag, keys: [jsonIdKey(ref.requestId)] };
    default: {
      const unhandled: never = ref;
      return unhandled;
    }
  }
};

export const recordProject = (body: Sc.SharedRecordBody): Sc.SharedProjectId | null => {
  switch (body._tag) {
    case "memory":
    case "correction":
    case "review-item":
      return body.scope._tag === "personal" ? null : body.scope.sharedProjectId;
    case "working-snapshot":
      return body.workScope.sharedProjectId;
    case "accepted-plan":
    case "plan-proposal":
    case "progress":
      return body.sharedProjectId;
    default: {
      const unhandled: never = body;
      return unhandled;
    }
  }
};

export const evidenceOf = (body: Sc.SharedRecordBody): ReadonlyArray<Sc.EvidenceRef> => {
  switch (body._tag) {
    case "memory":
    case "progress":
    case "plan-proposal":
      return body.evidence;
    case "review-item":
      return body.sources;
    case "correction":
    case "accepted-plan":
    case "working-snapshot":
      return [];
    default: {
      const unhandled: never = body;
      return unhandled;
    }
  }
};

export const completeFragments = (
  manifests: ReadonlyArray<
    Pick<Sc.SourceUnitManifest, "sharedProjectId" | "streamKey" | "fragment">
  >,
) =>
  manifests.every((manifest) => {
    const fragment = manifest.fragment;
    if (fragment === undefined) return true;
    const group = manifests.filter(
      (item) =>
        item.sharedProjectId === manifest.sharedProjectId &&
        item.streamKey === manifest.streamKey &&
        item.fragment?.group === fragment.group,
    );
    return (
      group.length === fragment.count &&
      group.every((item) => item.fragment?.count === fragment.count) &&
      new Set(group.map((item) => item.fragment?.index)).size === fragment.count
    );
  });

const decodeRecord = Schema.decodeUnknownEffect(Sc.SharedRecord);
const decodeRecordId = Schema.decodeUnknownEffect(Sc.RecordId);
const decodeManifest = Schema.decodeUnknownEffect(Sc.SourceUnitManifest);
const decodeRevision = Schema.decodeEffect(Sc.AccountRevision);
const decodeContentDigest = Schema.decodeEffect(Sc.ContentDigest);
const decodeProjectLink = Schema.decodeUnknownEffect(Sc.ProjectLink);
const decodeSuppression = Schema.decodeUnknownEffect(Sc.Suppression);
const decodeSourceUnitIds = Schema.decodeUnknownEffect(Schema.Array(Sc.SourceUnitId));
const decodeEntityRef = Schema.decodeUnknownEffect(Sc.EntityRef);
const decodeWorkScope = Schema.decodeUnknownEffect(Sc.WorkScope);

const SkipSnapshotRow = Schema.Struct({
  recordId: Schema.String,
  changedAt: Schema.Number,
  workScopeId: Schema.String,
  record: Schema.Unknown,
});
const decodeSkipSnapshotRows = Schema.decodeUnknownEffect(Schema.Array(SkipSnapshotRow));

const SkipSourceRow = Schema.Struct({
  sourceUnitId: Schema.String,
  publishedAt: Schema.NullOr(Schema.Number),
  workScopeId: Schema.String,
  manifest: Schema.Unknown,
});
const decodeSkipSourceRows = Schema.decodeUnknownEffect(Schema.Array(SkipSourceRow));

const ExistsRows = Schema.Array(Schema.Struct({ hit: Schema.Number }));
const decodeExistsRows = Schema.decodeUnknownEffect(ExistsRows);

const StringIdRows = Schema.Array(Schema.Struct({ id: Schema.String }));
const decodeStringIdRows = Schema.decodeUnknownEffect(StringIdRows);

const LinkKeyRows = Schema.Array(
  Schema.Struct({ environmentId: Schema.String, localProjectId: Schema.String }),
);
const decodeLinkKeyRows = Schema.decodeUnknownEffect(LinkKeyRows);

const byteaLiteral = (bytes: Uint8Array): SQL => sql`decode(${Hex.encode(bytes)}, 'hex')`;
const textArrayLiteral = (values: ReadonlyArray<string>): SQL =>
  sql`ARRAY[${sql.join(
    values.map((value) => sql`${value}::text`),
    sql`, `,
  )}]`;

const scopedGinKeys = (
  accountId: Sc.AccountId,
  ids: ReadonlyArray<string>,
): ReadonlyArray<string> => ids.map((id) => `${accountId}\u001f${id}`);

const chunked = <A>(items: ReadonlyArray<A>, size: number): ReadonlyArray<ReadonlyArray<A>> => {
  const chunks: A[][] = [];
  for (let offset = 0; offset < items.length; offset += size) {
    chunks.push(items.slice(offset, offset + size));
  }
  return chunks;
};

const compareJs = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

const isTopicExcludedClass = (sourceClass: Sc.SourceClass): boolean =>
  sourceClass === "runtime-guidance" || sourceClass === "echo" || sourceClass === "unknown";

const utf8ByteLength = (value: string): number => new TextEncoder().encode(value).byteLength;

export interface AccountSelections {
  readonly records: (
    accountId: Sc.AccountId,
    ids: ReadonlyArray<Sc.RecordId>,
  ) => Read<ReadonlyMap<Sc.RecordId, StoredRecord>>;
  readonly projectRecords: (
    accountId: Sc.AccountId,
    input: {
      readonly sharedProjectId: Sc.SharedProjectId;
      readonly kind: "accepted-plan" | "plan-proposal";
    },
  ) => Read<ReadonlyArray<StoredRecord>>;
  readonly projectLink: (
    accountId: Sc.AccountId,
    environmentId: EnvironmentId,
    localProjectId: ProjectId,
  ) => Read<Sc.ProjectLink | null>;
  readonly hasActiveProjectLink: (
    accountId: Sc.AccountId,
    environmentId: EnvironmentId,
    sharedProjectId: Sc.SharedProjectId,
  ) => Read<boolean>;
  readonly projectLinksBySharedProject: (
    accountId: Sc.AccountId,
    sharedProjectId: Sc.SharedProjectId,
  ) => Read<ReadonlyArray<Sc.ProjectLink>>;
  readonly projectLinksByEnvironment: (
    accountId: Sc.AccountId,
    environmentId: EnvironmentId,
  ) => Read<ReadonlyArray<Sc.ProjectLink>>;
  readonly activeSuppressionForRecord: (
    accountId: Sc.AccountId,
    ref: Sc.RecordRef,
  ) => Read<boolean>;
  readonly activeSuppressionsForRecords: (
    accountId: Sc.AccountId,
    refs: ReadonlyArray<Sc.RecordRef>,
  ) => Read<boolean>;
  readonly suppressionById: (
    accountId: Sc.AccountId,
    suppressionId: Sc.SuppressionId,
  ) => Read<Sc.Suppression | null>;
  readonly sourcesByImportGrant: (
    accountId: Sc.AccountId,
    importGrantId: Sc.ImportGrantId,
  ) => Read<ReadonlyArray<StoredSource>>;
  readonly stagingSourcesByEnvironment: (
    accountId: Sc.AccountId,
    environmentId: EnvironmentId,
  ) => Read<ReadonlyArray<StoredSource>>;
  readonly uploadDeletionConflict: (
    accountId: Sc.AccountId,
    manifest: Sc.SourceUnitManifest,
  ) => Read<boolean>;
  readonly deletion: (
    accountId: Sc.AccountId,
    scope: Sc.DeletionScope,
    head: Sc.AccountRevision,
  ) => Read<DeletionSelection>;
  readonly forget: (
    accountId: Sc.AccountId,
    ref: Sc.RecordRef,
    head: Sc.AccountRevision,
  ) => Read<ForgetSelection | null>;
  readonly forgetBatch: (
    accountId: Sc.AccountId,
    refs: ReadonlyArray<Sc.RecordRef>,
    head: Sc.AccountRevision,
  ) => Read<ForgetBatchSelection | null>;
  readonly workScopes: (
    accountId: Sc.AccountId,
    input: {
      readonly sharedProjectId: Sc.SharedProjectId;
      readonly after: Sc.WorkScopeId | null;
      readonly limit: number;
    },
  ) => Read<WorkScopePage>;
  readonly workScope: (
    accountId: Sc.AccountId,
    input: { readonly sharedProjectId: Sc.SharedProjectId; readonly id: Sc.WorkScopeId },
  ) => Read<{ readonly scope: Sc.WorkScope; readonly origin: TopicOrigin } | null>;
  readonly evidenceFacts: (
    accountId: Sc.AccountId,
    units: ReadonlySet<Sc.SourceUnitId>,
  ) => Read<ReadonlyMap<Sc.SourceUnitId, Authority.EvidenceFact>>;
  readonly snapshotPage: (
    accountId: Sc.AccountId,
    input: { readonly after: Sc.EntityRef | null; readonly limit: number },
  ) => Read<SnapshotSlice>;
}

export const make = Effect.fn("AccountSelections.make")(function* (
  failed: PersistenceFailure,
  digestValue: (value: unknown) => Read<Sc.ContentDigest>,
) {
  const db = yield* RelayDb.RelayDb;
  const Records = Tables.relayScRecords;
  const Sources = Tables.relayScSources;
  const Evidence = Tables.relayScRecordEvidence;
  const Suppressions = Tables.relayScSuppressions;
  const Deletions = Tables.relayScDeletions;
  const Tombstones = Tables.relayScUnitTombstones;
  const Links = Tables.relayScProjectLinks;

  const parseSourceRow = Effect.fn("relay.shared_context.parse_stored_source")(
    function* (row: typeof Sources.$inferSelect) {
      const manifest = yield* decodeManifest(row.manifest);
      const publishedAt = row.publishedAt === null ? null : yield* decodeRevision(row.publishedAt);
      const deletedAt = row.deletedAt === null ? null : yield* decodeRevision(row.deletedAt);
      return {
        manifest,
        state: row.state,
        byteLength: row.byteLength,
        publishedAt,
        deletedAt,
      } satisfies StoredSource;
    },
    Effect.mapError(failed("parse-source")),
  );

  const parseRecordRow = Effect.fn("relay.shared_context.parse_stored_record")(function* (
    row: typeof Records.$inferSelect,
  ): Effect.fn.Return<StoredRecord | null, SharedContextLedgerPersistenceError> {
    if (row.state === "deleted" || row.body === null) return null;
    const record = yield* decodeRecord(row).pipe(Effect.mapError(failed("parse-record")));
    const fingerprint =
      row.claimFingerprint === null
        ? null
        : yield* decodeContentDigest(row.claimFingerprint).pipe(
            Effect.mapError(failed("parse-record-fingerprint")),
          );
    return { record, state: row.state, fingerprint };
  });

  const parseLinkRow = Effect.fn("relay.shared_context.parse_link")(function* (
    row: typeof Links.$inferSelect,
  ) {
    return yield* decodeProjectLink({
      ...row,
      captureChangedAt: row.changedAt,
    }).pipe(Effect.mapError(failed("parse-project-link")));
  });

  const records = Effect.fn("relay.shared_context.select_records")(function* (
    accountId: Sc.AccountId,
    ids: ReadonlyArray<Sc.RecordId>,
  ): Effect.fn.Return<ReadonlyMap<Sc.RecordId, StoredRecord>, SharedContextLedgerPersistenceError> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return new Map();
    const rows = yield* db
      .select()
      .from(Records)
      .where(
        and(
          eq(Records.accountId, accountId),
          inArray(Records.recordId, unique),
          ne(Records.state, "deleted"),
        ),
      )
      .orderBy(Records.recordId)
      .pipe(Effect.mapError(failed("select-records")));
    const map = new Map<Sc.RecordId, StoredRecord>();
    for (const row of rows) {
      const parsed = yield* parseRecordRow(row);
      if (parsed !== null) map.set(parsed.record.recordId, parsed);
    }
    return map;
  });

  const projectRecords = Effect.fn("relay.shared_context.select_project_records")(function* (
    accountId: Sc.AccountId,
    input: {
      readonly sharedProjectId: Sc.SharedProjectId;
      readonly kind: "accepted-plan" | "plan-proposal";
    },
  ): Effect.fn.Return<ReadonlyArray<StoredRecord>, SharedContextLedgerPersistenceError> {
    const rows = yield* db
      .select()
      .from(Records)
      .where(
        and(
          eq(Records.accountId, accountId),
          eq(Records.sharedProjectId, input.sharedProjectId),
          eq(Records.kind, input.kind),
          eq(Records.state, "active"),
        ),
      )
      .orderBy(Records.recordId)
      .pipe(Effect.mapError(failed("select-project-records")));
    const result: StoredRecord[] = [];
    for (const row of rows) {
      const parsed = yield* parseRecordRow(row);
      if (parsed !== null) result.push(parsed);
    }
    return result;
  });

  const sourcesByIds = Effect.fn("relay.shared_context.select_sources_by_ids")(function* (
    accountId: Sc.AccountId,
    ids: ReadonlyArray<Sc.SourceUnitId>,
  ): Effect.fn.Return<
    ReadonlyMap<Sc.SourceUnitId, StoredSource>,
    SharedContextLedgerPersistenceError
  > {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return new Map();
    const map = new Map<Sc.SourceUnitId, StoredSource>();
    for (const batch of chunked(unique, 200)) {
      const rows = yield* db
        .select()
        .from(Sources)
        .where(and(eq(Sources.accountId, accountId), inArray(Sources.sourceUnitId, [...batch])))
        .orderBy(Sources.sourceUnitId)
        .pipe(Effect.mapError(failed("select-sources")));
      for (const row of rows) {
        const parsed = yield* parseSourceRow(row);
        map.set(parsed.manifest.sourceUnitId, parsed);
      }
    }
    return map;
  });

  // `account_id || '' = $accountId` prevents PG from combining a secondary account_id B-tree BitmapAnd
  // while keeping exact account verification alongside the account-prefixed GIN key.
  const findSourcesCopyingUnits = Effect.fn("relay.shared_context.select_copied_units")(function* (
    accountId: Sc.AccountId,
    unitIds: ReadonlyArray<Sc.SourceUnitId>,
  ): Effect.fn.Return<ReadonlyArray<StoredSource>, SharedContextLedgerPersistenceError> {
    if (unitIds.length === 0) return [];
    const seen = new Map<Sc.SourceUnitId, StoredSource>();
    for (const batch of chunked(unitIds, GIN_KEY_BATCH)) {
      const keys = scopedGinKeys(accountId, batch);
      const rows = yield* db
        .select()
        .from(Sources)
        .where(
          and(
            sql`${Sources.manifest} ? 'copiedSources'`,
            sql`sc_account_json_keys(${Sources.accountId}, ${Sources.manifest}->'copiedSources', 'sourceUnitId') && ${textArrayLiteral(keys)}`,
            sql`${Sources.accountId} || '' = ${accountId}`,
          ),
        )
        .orderBy(Sources.sourceUnitId)
        .pipe(Effect.mapError(failed("select-copied-units")));
      for (const row of rows) {
        const parsed = yield* parseSourceRow(row);
        seen.set(parsed.manifest.sourceUnitId, parsed);
      }
    }
    return [...seen.values()].toSorted((a, b) =>
      compareJs(a.manifest.sourceUnitId, b.manifest.sourceUnitId),
    );
  });

  const findSourcesCopyingRecords = Effect.fn("relay.shared_context.select_copied_records")(
    function* (
      accountId: Sc.AccountId,
      recordIds: ReadonlyArray<Sc.RecordId>,
    ): Effect.fn.Return<ReadonlyArray<StoredSource>, SharedContextLedgerPersistenceError> {
      if (recordIds.length === 0) return [];
      const seen = new Map<Sc.SourceUnitId, StoredSource>();
      for (const batch of chunked(recordIds, GIN_KEY_BATCH)) {
        const keys = scopedGinKeys(accountId, batch);
        const rows = yield* db
          .select()
          .from(Sources)
          .where(
            and(
              sql`${Sources.manifest} ? 'copiedFrom'`,
              sql`sc_account_json_keys(${Sources.accountId}, ${Sources.manifest}->'copiedFrom', 'recordId') && ${textArrayLiteral(keys)}`,
              sql`${Sources.accountId} || '' = ${accountId}`,
            ),
          )
          .orderBy(Sources.sourceUnitId)
          .pipe(Effect.mapError(failed("select-copied-records")));
        for (const row of rows) {
          const parsed = yield* parseSourceRow(row);
          seen.set(parsed.manifest.sourceUnitId, parsed);
        }
      }
      return [...seen.values()].toSorted((a, b) =>
        compareJs(a.manifest.sourceUnitId, b.manifest.sourceUnitId),
      );
    },
  );

  const expandForwardCopyClosure = Effect.fn("relay.shared_context.copy_closure")(function* (
    accountId: Sc.AccountId,
    seedUnits: ReadonlyArray<Sc.SourceUnitId>,
    seedRecords: ReadonlyArray<Sc.RecordId>,
  ): Effect.fn.Return<
    {
      readonly units: ReadonlySet<Sc.SourceUnitId>;
      readonly discovered: ReadonlyMap<Sc.SourceUnitId, StoredSource>;
    },
    SharedContextLedgerPersistenceError
  > {
    const units = new Set<Sc.SourceUnitId>(seedUnits);
    const discovered = new Map<Sc.SourceUnitId, StoredSource>();
    let pendingUnits = [...units];
    let pendingRecords = [...new Set(seedRecords)];
    while (pendingUnits.length > 0 || pendingRecords.length > 0) {
      const nextUnits: Sc.SourceUnitId[] = [];
      const byUnits = yield* findSourcesCopyingUnits(accountId, pendingUnits);
      const byRecords = yield* findSourcesCopyingRecords(accountId, pendingRecords);
      pendingUnits = [];
      pendingRecords = [];
      for (const source of [...byUnits, ...byRecords]) {
        const id = source.manifest.sourceUnitId;
        discovered.set(id, source);
        if (!units.has(id)) {
          units.add(id);
          nextUnits.push(id);
        }
      }
      nextUnits.sort(compareJs);
      pendingUnits = nextUnits;
    }
    return { units, discovered };
  });

  const activeSuppressedUnitIds = Effect.fn("relay.shared_context.suppressed_units")(function* (
    accountId: Sc.AccountId,
    unitIds: ReadonlyArray<Sc.SourceUnitId>,
  ): Effect.fn.Return<ReadonlySet<Sc.SourceUnitId>, SharedContextLedgerPersistenceError> {
    const unique = [...new Set(unitIds)];
    if (unique.length === 0) return new Set();
    const suppressed = new Set<Sc.SourceUnitId>();
    const requested = new Set<string>(unique);
    for (const batch of chunked(unique, GIN_KEY_BATCH)) {
      const keys = scopedGinKeys(accountId, batch);
      const rows = yield* db
        .select({ unitIds: Suppressions.unitIds })
        .from(Suppressions)
        .where(
          and(
            eq(Suppressions.state, "active"),
            sql`sc_account_json_keys(${Suppressions.accountId}, ${Suppressions.unitIds}, NULL) && ${textArrayLiteral(keys)}`,
            sql`${Suppressions.accountId} || '' = ${accountId}`,
          ),
        )
        .pipe(Effect.mapError(failed("select-suppressed-units")));
      for (const row of rows) {
        const parsed = yield* decodeSourceUnitIds(row.unitIds).pipe(
          Effect.mapError(failed("parse-suppressed-units")),
        );
        for (const id of parsed) {
          if (requested.has(id)) suppressed.add(id);
        }
      }
    }
    return suppressed;
  });

  const activeSuppressedRecordIds = Effect.fn("relay.shared_context.suppressed_records")(function* (
    accountId: Sc.AccountId,
    recordIds: ReadonlyArray<Sc.RecordId>,
  ): Effect.fn.Return<ReadonlySet<Sc.RecordId>, SharedContextLedgerPersistenceError> {
    const unique = [...new Set(recordIds)];
    if (unique.length === 0) return new Set();
    const suppressed = new Set<Sc.RecordId>();
    for (const batch of chunked(unique, 200)) {
      const rows = yield* db
        .select({ recordId: Suppressions.recordId })
        .from(Suppressions)
        .where(
          and(
            eq(Suppressions.accountId, accountId),
            eq(Suppressions.state, "active"),
            inArray(Suppressions.recordId, [...batch]),
          ),
        )
        .pipe(Effect.mapError(failed("select-suppressed-records")));
      for (const row of rows) {
        suppressed.add(row.recordId as Sc.RecordId);
      }
    }
    return suppressed;
  });

  const activeLinkedProjectSet = Effect.fn("relay.shared_context.active_linked_projects")(
    function* (
      accountId: Sc.AccountId,
      projectIds: ReadonlyArray<Sc.SharedProjectId>,
    ): Effect.fn.Return<ReadonlySet<Sc.SharedProjectId>, SharedContextLedgerPersistenceError> {
      const unique = [...new Set(projectIds)];
      if (unique.length === 0) return new Set();
      const rows = yield* db
        .select({ sharedProjectId: Links.sharedProjectId })
        .from(Links)
        .where(
          and(
            eq(Links.accountId, accountId),
            eq(Links.state, "active"),
            inArray(Links.sharedProjectId, unique),
          ),
        )
        .pipe(Effect.mapError(failed("select-active-linked-projects")));
      return new Set(rows.map((row) => row.sharedProjectId as Sc.SharedProjectId));
    },
  );

  const evidenceFacts = Effect.fn("relay.shared_context.select_evidence_facts")(function* (
    accountId: Sc.AccountId,
    units: ReadonlySet<Sc.SourceUnitId>,
  ): Effect.fn.Return<
    ReadonlyMap<Sc.SourceUnitId, Authority.EvidenceFact>,
    SharedContextLedgerPersistenceError
  > {
    if (units.size === 0) return new Map();
    const allRead = new Map<Sc.SourceUnitId, StoredSource>();
    let frontier: Sc.SourceUnitId[] = [...units];
    while (frontier.length > 0) {
      const fetched = yield* sourcesByIds(accountId, frontier);
      const next: Sc.SourceUnitId[] = [];
      for (const [id, source] of fetched) {
        allRead.set(id, source);
        for (const ref of source.manifest.copiedSources ?? []) {
          if (!allRead.has(ref.sourceUnitId)) next.push(ref.sourceUnitId);
        }
      }
      frontier = [...new Set(next)];
    }
    const allUnitIds = [...allRead.keys()];
    const allRecordIds = [
      ...new Set(
        [...allRead.values()].flatMap((source) =>
          (source.manifest.copiedFrom ?? []).map((ref) => ref.recordId),
        ),
      ),
    ];
    const suppressedUnitsDirect = yield* activeSuppressedUnitIds(accountId, allUnitIds);
    const suppressedRecords = yield* activeSuppressedRecordIds(accountId, allRecordIds);
    const suppressed: EvidenceFacts.Suppressed = {
      records: suppressedRecords,
      units: EvidenceFacts.sourceCopyClosure(
        [...allRead.values()].map((source) => source.manifest),
        suppressedUnitsDirect,
        suppressedRecords,
      ),
    };
    const linkedProjects = yield* activeLinkedProjectSet(
      accountId,
      [...units].flatMap((id) => {
        const source = allRead.get(id);
        return source === undefined ? [] : [source.manifest.sharedProjectId];
      }),
    );
    const facts = new Map<Sc.SourceUnitId, Authority.EvidenceFact>();
    for (const id of units) {
      const source = allRead.get(id);
      if (source === undefined) continue;
      const fact = yield* EvidenceFacts.evidenceFact(source, suppressed, linkedProjects).pipe(
        Effect.mapError(failed("parse-source-fact")),
      );
      facts.set(id, fact);
    }
    return facts;
  });

  const forget = Effect.fn("relay.shared_context.select_forget")(function* (
    accountId: Sc.AccountId,
    ref: Sc.RecordRef,
    head: Sc.AccountRevision,
  ): Effect.fn.Return<ForgetSelection | null, SharedContextLedgerPersistenceError> {
    const found = yield* records(accountId, [ref.recordId]);
    const target = found.get(ref.recordId);
    if (
      target === undefined ||
      target.state !== "active" ||
      target.record.revision !== ref.revision ||
      target.record.body._tag !== "memory"
    )
      return null;
    const seedUnits = target.record.body.evidence.map((item) => item.sourceUnitId);
    const { units } = yield* expandForwardCopyClosure(accountId, seedUnits, [ref.recordId]);
    const unitList = [...units];
    const collateralIds = new Set<Sc.RecordId>();
    for (const batch of chunked(unitList, 200)) {
      const rows = yield* db
        .select({ recordId: Evidence.recordId })
        .from(Evidence)
        .where(and(eq(Evidence.accountId, accountId), inArray(Evidence.sourceUnitId, [...batch])))
        .pipe(Effect.mapError(failed("select-forget-collateral-ids")));
      for (const row of rows) {
        const id = row.recordId as Sc.RecordId;
        if (id !== ref.recordId) collateralIds.add(id);
      }
    }
    const collateralRecords = yield* records(accountId, [...collateralIds]);
    const others = [...collateralRecords.values()]
      .filter((item) => item.state === "active")
      .toSorted((left, right) => compareJs(left.record.recordId, right.record.recordId))
      .map(({ record }) => ({
        ref: { recordId: record.recordId, revision: record.revision },
        evidence: evidenceOf(record.body),
      }));
    const plan = Authority.planForget(
      { ref, evidence: unitList.map((sourceUnitId) => ({ sourceUnitId })) },
      others,
    );
    const digest = yield* digestValue({
      accountId,
      revision: head,
      record: ref,
      ...plan,
    });
    return { target, units, plan, digest };
  });

  const forgetBatch = Effect.fn("relay.shared_context.select_forget_batch")(function* (
    accountId: Sc.AccountId,
    refs: ReadonlyArray<Sc.RecordRef>,
    head: Sc.AccountRevision,
  ): Effect.fn.Return<ForgetBatchSelection | null, SharedContextLedgerPersistenceError> {
    if (refs.length === 0) return null;
    const deduped = new Map<Sc.RecordId, Sc.RecordRef>();
    for (const ref of refs) {
      const existing = deduped.get(ref.recordId);
      if (existing !== undefined && existing.revision !== ref.revision) return null;
      deduped.set(ref.recordId, ref);
    }
    const canonicalRefs = [...deduped.values()].toSorted((left, right) =>
      compareJs(left.recordId, right.recordId),
    );
    const targetIds = canonicalRefs.map((ref) => ref.recordId);
    const targetIdSet = new Set(targetIds);
    const found = yield* records(accountId, targetIds);
    const storedTargets: Array<{
      readonly ref: Sc.RecordRef;
      readonly memory: Extract<Sc.SharedRecordBody, { readonly _tag: "memory" }>;
      readonly seedUnits: ReadonlyArray<Sc.SourceUnitId>;
    }> = [];
    const unionSeedUnits: Sc.SourceUnitId[] = [];
    for (const ref of canonicalRefs) {
      const target = found.get(ref.recordId);
      if (
        target === undefined ||
        target.state !== "active" ||
        target.record.revision !== ref.revision ||
        target.record.body._tag !== "memory"
      )
        return null;
      const seedUnits = target.record.body.evidence.map((item) => item.sourceUnitId);
      storedTargets.push({ ref, memory: target.record.body, seedUnits });
      unionSeedUnits.push(...seedUnits);
    }
    const { units, discovered } = yield* expandForwardCopyClosure(
      accountId,
      unionSeedUnits,
      targetIds,
    );
    const byCopiedSource = new Map<Sc.SourceUnitId, Sc.SourceUnitId[]>();
    const byCopiedRecord = new Map<Sc.RecordId, Sc.SourceUnitId[]>();
    for (const source of discovered.values()) {
      const id = source.manifest.sourceUnitId;
      for (const copied of source.manifest.copiedSources ?? []) {
        const list = byCopiedSource.get(copied.sourceUnitId);
        if (list === undefined) byCopiedSource.set(copied.sourceUnitId, [id]);
        else list.push(id);
      }
      for (const copied of source.manifest.copiedFrom ?? []) {
        const list = byCopiedRecord.get(copied.recordId);
        if (list === undefined) byCopiedRecord.set(copied.recordId, [id]);
        else list.push(id);
      }
    }
    const targets: ForgetBatchTarget[] = storedTargets.map(({ ref, memory, seedUnits }) => {
      const owned = new Set<Sc.SourceUnitId>([
        ...seedUnits,
        ...(byCopiedRecord.get(ref.recordId) ?? []),
      ]);
      const queue = [...owned];
      while (queue.length > 0) {
        const current = queue.pop();
        if (current === undefined) continue;
        for (const next of byCopiedSource.get(current) ?? []) {
          if (!owned.has(next)) {
            owned.add(next);
            queue.push(next);
          }
        }
      }
      return { ref, memory, units: [...owned].toSorted(compareJs) };
    });
    const unitList = [...units].toSorted(compareJs);
    const collateralIds = new Set<Sc.RecordId>();
    for (const batch of chunked(unitList, 200)) {
      const rows = yield* db
        .select({ recordId: Evidence.recordId })
        .from(Evidence)
        .where(and(eq(Evidence.accountId, accountId), inArray(Evidence.sourceUnitId, [...batch])))
        .pipe(Effect.mapError(failed("select-forget-batch-collateral-ids")));
      for (const row of rows) {
        const id = yield* decodeRecordId(row.recordId).pipe(
          Effect.mapError(failed("parse-forget-batch-collateral-id")),
        );
        if (!targetIdSet.has(id)) collateralIds.add(id);
      }
    }
    const collateralRecords = yield* records(accountId, [...collateralIds]);
    const others = [...collateralRecords.values()]
      .filter((item) => item.state === "active")
      .toSorted((left, right) => compareJs(left.record.recordId, right.record.recordId))
      .map(({ record }) => ({
        ref: { recordId: record.recordId, revision: record.revision },
        evidence: evidenceOf(record.body),
      }));
    const rawPlan = Authority.planForgetBatch(
      targets.map((item) => ({
        ref: item.ref,
        evidence: item.units.map((sourceUnitId) => ({ sourceUnitId })),
      })),
      others,
    );
    const plan: Authority.ForgetPlan = {
      units: [...rawPlan.units].toSorted((left, right) =>
        compareJs(left.sourceUnitId, right.sourceUnitId),
      ),
      collateral: rawPlan.collateral,
    };
    const digest = yield* digestValue({
      kind: "forget-batch",
      accountId,
      revision: head,
      records: canonicalRefs,
      ...plan,
    });
    return { targets, units, plan, digest };
  });

  const deletion = Effect.fn("relay.shared_context.select_deletion")(function* (
    accountId: Sc.AccountId,
    scope: Sc.DeletionScope,
    head: Sc.AccountRevision,
    options?: { readonly capDerived?: boolean },
  ): Effect.fn.Return<DeletionSelection, SharedContextLedgerPersistenceError> {
    const sourceMap = new Map<Sc.SourceUnitId, StoredSource>();
    const recordMap = new Map<Sc.RecordId, StoredRecord>();
    const units = new Set<Sc.SourceUnitId>();
    const recordIds = new Set<Sc.RecordId>();
    const touchedRecordIds = new Set<Sc.RecordId>();

    if (scope._tag === "account-archive") {
      const allSourceRows = yield* db
        .select()
        .from(Sources)
        .where(and(eq(Sources.accountId, accountId), ne(Sources.state, "deleted")))
        .orderBy(Sources.sourceUnitId)
        .pipe(Effect.mapError(failed("select-archive-sources")));
      for (const row of allSourceRows) {
        const parsed = yield* parseSourceRow(row);
        sourceMap.set(parsed.manifest.sourceUnitId, parsed);
        units.add(parsed.manifest.sourceUnitId);
      }
      const allRecordRows = yield* db
        .select()
        .from(Records)
        .where(and(eq(Records.accountId, accountId), ne(Records.state, "deleted")))
        .orderBy(Records.recordId)
        .pipe(Effect.mapError(failed("select-archive-records")));
      for (const row of allRecordRows) {
        const parsed = yield* parseRecordRow(row);
        if (parsed !== null) {
          recordMap.set(parsed.record.recordId, parsed);
          recordIds.add(parsed.record.recordId);
          touchedRecordIds.add(parsed.record.recordId);
        }
      }
    } else {
      // Seed sources by scope using targeted indexes.
      let seedSourceRows: ReadonlyArray<typeof Sources.$inferSelect> = [];
      switch (scope._tag) {
        case "shared-project":
          seedSourceRows = yield* db
            .select()
            .from(Sources)
            .where(
              and(
                eq(Sources.accountId, accountId),
                eq(Sources.sharedProjectId, scope.sharedProjectId),
                ne(Sources.state, "deleted"),
              ),
            )
            .orderBy(Sources.sourceUnitId)
            .pipe(Effect.mapError(failed("select-project-deletion-sources")));
          break;
        case "source-units":
          if (scope.sourceUnitIds.length > 0) {
            seedSourceRows = yield* db
              .select()
              .from(Sources)
              .where(
                and(
                  eq(Sources.accountId, accountId),
                  inArray(Sources.sourceUnitId, [...new Set(scope.sourceUnitIds)]),
                  ne(Sources.state, "deleted"),
                ),
              )
              .orderBy(Sources.sourceUnitId)
              .pipe(Effect.mapError(failed("select-unit-deletion-sources")));
          }
          break;
        case "thread-history":
          seedSourceRows = yield* db
            .select()
            .from(Sources)
            .where(
              and(
                eq(Sources.accountId, accountId),
                sql`${Sources.origin}->>'_tag' = 'capture'`,
                ne(Sources.state, "deleted"),
                sql`${Sources.origin}->>'environmentId' = ${scope.environmentId}`,
                sql`sc_text_digest(${Sources.origin}->>'threadId') = sc_text_digest(${scope.threadId})`,
                sql`${Sources.origin}->>'threadId' = ${scope.threadId}`,
                scope.throughUnit === null
                  ? undefined
                  : sql`${Sources.rangeFirst} <= ${String(scope.throughUnit)}::bigint`,
              ),
            )
            .orderBy(Sources.sourceUnitId)
            .pipe(Effect.mapError(failed("select-thread-deletion-sources")));
          break;
        case "record":
          break;
        default: {
          const unhandled: never = scope;
          return unhandled;
        }
      }
      for (const row of seedSourceRows) {
        const parsed = yield* parseSourceRow(row);
        sourceMap.set(parsed.manifest.sourceUnitId, parsed);
        units.add(parsed.manifest.sourceUnitId);
      }

      // Seed records by scope.
      if (scope._tag === "record") {
        const found = yield* records(accountId, [scope.recordId]);
        const target = found.get(scope.recordId);
        if (target !== undefined) {
          recordMap.set(target.record.recordId, target);
          recordIds.add(target.record.recordId);
          touchedRecordIds.add(target.record.recordId);
        }
      } else if (scope._tag === "shared-project") {
        const rows = yield* db
          .select()
          .from(Records)
          .where(
            and(
              eq(Records.accountId, accountId),
              eq(Records.sharedProjectId, scope.sharedProjectId),
              ne(Records.state, "deleted"),
            ),
          )
          .orderBy(Records.recordId)
          .pipe(Effect.mapError(failed("select-project-deletion-records")));
        for (const row of rows) {
          const parsed = yield* parseRecordRow(row);
          if (parsed !== null) {
            recordMap.set(parsed.record.recordId, parsed);
            recordIds.add(parsed.record.recordId);
            touchedRecordIds.add(parsed.record.recordId);
          }
        }
      }

      // Frontier fixpoint: copy closure -> evidence invalidation -> working-snapshot covers/plan.
      const expandedUnits = new Set<Sc.SourceUnitId>();
      const expandedRecords = new Set<Sc.RecordId>();
      const checkedDeletedStatus = new Map<Sc.SourceUnitId, boolean>();

      for (;;) {
        const frontierUnits = [...units].filter((id) => !expandedUnits.has(id));
        const frontierRecords = [...recordIds].filter((id) => !expandedRecords.has(id));
        if (frontierUnits.length === 0 && frontierRecords.length === 0) break;

        for (const id of frontierUnits) expandedUnits.add(id);
        for (const id of frontierRecords) expandedRecords.add(id);

        // 1. Sources copying frontier units or records (account-scoped GIN, zero foreign fanout).
        const copiedByUnits = yield* findSourcesCopyingUnits(accountId, frontierUnits);
        const copiedByRecords = yield* findSourcesCopyingRecords(accountId, frontierRecords);
        for (const source of [...copiedByUnits, ...copiedByRecords]) {
          const id = source.manifest.sourceUnitId;
          sourceMap.set(id, source);
          units.add(id);
        }

        // 2. Records citing frontier units via relay_sc_record_evidence.
        if (frontierUnits.length > 0) {
          const citingIds = new Set<Sc.RecordId>();
          for (const batch of chunked(frontierUnits, 200)) {
            const rows = yield* db
              .select({ recordId: Evidence.recordId })
              .from(Evidence)
              .where(
                and(eq(Evidence.accountId, accountId), inArray(Evidence.sourceUnitId, [...batch])),
              )
              .pipe(Effect.mapError(failed("select-deletion-evidence-records")));
            for (const row of rows) {
              citingIds.add(row.recordId as Sc.RecordId);
            }
          }
          const unreadRecordIds = [...citingIds].filter((id) => !recordMap.has(id));
          if (unreadRecordIds.length > 0) {
            const loaded = yield* records(accountId, unreadRecordIds);
            for (const [id, rec] of loaded) recordMap.set(id, rec);
          }
          for (const id of citingIds) {
            if (recordMap.has(id)) touchedRecordIds.add(id);
          }
        }

        // Check all touched records not yet invalidated to see if every evidence unit is deleted/selected.
        const unknownStatusUnits = new Set<Sc.SourceUnitId>();
        for (const id of touchedRecordIds) {
          if (recordIds.has(id)) continue;
          const stored = recordMap.get(id);
          if (stored === undefined) continue;
          for (const ref of evidenceOf(stored.record.body)) {
            if (!units.has(ref.sourceUnitId) && !checkedDeletedStatus.has(ref.sourceUnitId)) {
              const cached = sourceMap.get(ref.sourceUnitId);
              if (cached !== undefined) {
                checkedDeletedStatus.set(ref.sourceUnitId, cached.state === "deleted");
              } else {
                unknownStatusUnits.add(ref.sourceUnitId);
              }
            }
          }
        }
        if (unknownStatusUnits.size > 0) {
          for (const batch of chunked([...unknownStatusUnits], 200)) {
            const rows = yield* db
              .select({ sourceUnitId: Sources.sourceUnitId, state: Sources.state })
              .from(Sources)
              .where(
                and(eq(Sources.accountId, accountId), inArray(Sources.sourceUnitId, [...batch])),
              )
              .pipe(Effect.mapError(failed("select-deletion-evidence-states")));
            const found = new Map(rows.map((row) => [row.sourceUnitId, row.state]));
            for (const id of batch) {
              checkedDeletedStatus.set(id, found.get(id) === "deleted");
            }
          }
        }
        for (const id of touchedRecordIds) {
          if (recordIds.has(id)) continue;
          const stored = recordMap.get(id);
          if (stored === undefined) continue;
          const evidence = evidenceOf(stored.record.body);
          if (
            evidence.length > 0 &&
            evidence.every(
              (ref) =>
                units.has(ref.sourceUnitId) || checkedDeletedStatus.get(ref.sourceUnitId) === true,
            )
          ) {
            recordIds.add(id);
          }
        }

        // 3. Working-snapshots covering any frontier unit's streamKey (account-scoped GIN).
        const streamToMinRange = new Map<Sc.SourceStreamKey, number>();
        for (const id of frontierUnits) {
          const source = sourceMap.get(id);
          if (source === undefined) continue;
          const prev = streamToMinRange.get(source.manifest.streamKey);
          if (prev === undefined || source.manifest.range.first < prev) {
            streamToMinRange.set(source.manifest.streamKey, source.manifest.range.first);
          }
        }
        if (streamToMinRange.size > 0) {
          for (const batch of chunked([...streamToMinRange.keys()], GIN_KEY_BATCH)) {
            const keys = scopedGinKeys(accountId, batch);
            const rows = yield* db
              .select()
              .from(Records)
              .where(
                and(
                  eq(Records.kind, "working-snapshot"),
                  isNotNull(Records.body),
                  sql`sc_account_json_keys(${Records.accountId}, ${Records.body}->'covers', 'streamKey') && ${textArrayLiteral(keys)}`,
                  sql`${Records.accountId} || '' = ${accountId}`,
                ),
              )
              .orderBy(Records.recordId)
              .pipe(Effect.mapError(failed("select-deletion-snapshot-covers")));
            for (const row of rows) {
              const parsed = yield* parseRecordRow(row);
              if (parsed === null || parsed.record.body._tag !== "working-snapshot") continue;
              const hits = parsed.record.body.covers.some((cover) => {
                const minFirst = streamToMinRange.get(cover.streamKey);
                return minFirst !== undefined && minFirst <= cover.throughUnit;
              });
              if (hits) {
                recordMap.set(parsed.record.recordId, parsed);
                recordIds.add(parsed.record.recordId);
                touchedRecordIds.add(parsed.record.recordId);
              }
            }
          }
        }

        // 4. Working-snapshots whose acceptedPlan is in frontierRecords.
        if (frontierRecords.length > 0) {
          for (const batch of chunked(frontierRecords, 200)) {
            const rows = yield* db
              .select()
              .from(Records)
              .where(
                and(
                  eq(Records.accountId, accountId),
                  eq(Records.kind, "working-snapshot"),
                  isNotNull(Records.body),
                  inArray(sql`${Records.body}->'acceptedPlan'->>'recordId'`, [...batch]),
                ),
              )
              .orderBy(Records.recordId)
              .pipe(Effect.mapError(failed("select-deletion-snapshot-plans")));
            for (const row of rows) {
              const parsed = yield* parseRecordRow(row);
              if (parsed !== null) {
                recordMap.set(parsed.record.recordId, parsed);
                recordIds.add(parsed.record.recordId);
                touchedRecordIds.add(parsed.record.recordId);
              }
            }
          }
        }
      }
    }

    const sortedRecords = [...recordMap.values()].toSorted((a, b) =>
      compareJs(a.record.recordId, b.record.recordId),
    );
    const allDerived = sortedRecords
      .filter(
        ({ record }) =>
          recordIds.has(record.recordId) ||
          evidenceOf(record.body).some((ref) => units.has(ref.sourceUnitId)),
      )
      .map(({ record }) => ({
        record: { recordId: record.recordId, revision: record.revision },
        outcome: recordIds.has(record.recordId)
          ? ("invalidated" as const)
          : ("keeps-other-support" as const),
      }));

    const capDerived =
      options?.capDerived === true &&
      scope._tag === "account-archive" &&
      allDerived.length > DELETION_DERIVED_LIMIT;
    const shownDerived = capDerived ? allDerived.slice(0, DELETION_DERIVED_LIMIT) : allDerived;
    const omittedDerived = allDerived.length - shownDerived.length;

    // Bind digest to the complete selection (every unit ID and every derived record, including capped tail)
    // so quiet staging or a hidden-tail replacement at equal counts produces `stale-preview`.
    const digest = yield* digestValue({
      accountId,
      revision: head,
      scope,
      units: [...units].toSorted(compareJs),
      unitCount: units.size,
      derived: allDerived,
    });

    const sortedSources = [...sourceMap.values()].toSorted((a, b) =>
      compareJs(a.manifest.sourceUnitId, b.manifest.sourceUnitId),
    );

    return {
      sources: sortedSources,
      records: sortedRecords,
      units,
      recordIds,
      unitCount: units.size,
      derived: shownDerived,
      derivedTotal: allDerived.length,
      omittedDerived,
      digest,
    };
  });

  const checkFragmentGroupComplete = Effect.fn("relay.shared_context.topic_fragment_complete")(
    function* (
      accountId: Sc.AccountId,
      manifest: Sc.SourceUnitManifest,
      suppressedCache: Map<Sc.SourceUnitId, boolean>,
    ): Effect.fn.Return<boolean, SharedContextLedgerPersistenceError> {
      const fragment = manifest.fragment;
      if (fragment === undefined) return true;
      const rows = yield* db
        .select()
        .from(Sources)
        .where(
          and(
            eq(Sources.accountId, accountId),
            eq(Sources.sharedProjectId, manifest.sharedProjectId),
            eq(Sources.streamKey, manifest.streamKey),
            sql`${Sources.manifest} ? 'fragment'`,
            sql`${Sources.manifest}->'fragment'->>'group' = ${fragment.group}`,
          ),
        )
        .orderBy(Sources.sourceUnitId)
        .pipe(Effect.mapError(failed("select-topic-fragments")));
      const groupSources: StoredSource[] = [];
      for (const row of rows) {
        const parsed = yield* parseSourceRow(row);
        if (
          parsed.state === "published" &&
          parsed.publishedAt !== null &&
          !isTopicExcludedClass(parsed.manifest.sourceClass) &&
          (parsed.manifest.copiedFrom?.length ?? 0) === 0 &&
          (parsed.manifest.copiedSources?.length ?? 0) === 0
        ) {
          groupSources.push(parsed);
        }
      }
      if (groupSources.length < fragment.count) return false;
      const unchecked = groupSources
        .map((s) => s.manifest.sourceUnitId)
        .filter((id) => !suppressedCache.has(id));
      if (unchecked.length > 0) {
        const suppressed = yield* activeSuppressedUnitIds(accountId, unchecked);
        for (const id of unchecked) suppressedCache.set(id, suppressed.has(id));
      }
      const eligibleManifests = groupSources
        .filter((s) => suppressedCache.get(s.manifest.sourceUnitId) !== true)
        .map((s) => s.manifest);
      return (
        eligibleManifests.some((item) => item.sourceUnitId === manifest.sourceUnitId) &&
        completeFragments(eligibleManifests)
      );
    },
  );

  const isSourceEligibleForTopic = Effect.fn("relay.shared_context.topic_source_eligible")(
    function* (
      accountId: Sc.AccountId,
      source: StoredSource,
      sharedProjectId: Sc.SharedProjectId,
      suppressedCache: Map<Sc.SourceUnitId, boolean>,
    ): Effect.fn.Return<boolean, SharedContextLedgerPersistenceError> {
      if (
        source.state !== "published" ||
        source.publishedAt === null ||
        source.manifest.sharedProjectId !== sharedProjectId ||
        isTopicExcludedClass(source.manifest.sourceClass) ||
        (source.manifest.copiedFrom?.length ?? 0) > 0 ||
        (source.manifest.copiedSources?.length ?? 0) > 0
      )
        return false;
      const id = source.manifest.sourceUnitId;
      if (!suppressedCache.has(id)) {
        const suppressed = yield* activeSuppressedUnitIds(accountId, [id]);
        suppressedCache.set(id, suppressed.has(id));
      }
      if (suppressedCache.get(id) === true) return false;
      return yield* checkFragmentGroupComplete(accountId, source.manifest, suppressedCache);
    },
  );

  const isSnapshotCoveredForTopic = Effect.fn("relay.shared_context.topic_snapshot_covered")(
    function* (
      accountId: Sc.AccountId,
      record: Sc.SharedRecord,
      sharedProjectId: Sc.SharedProjectId,
      suppressedCache: Map<Sc.SourceUnitId, boolean>,
    ): Effect.fn.Return<boolean, SharedContextLedgerPersistenceError> {
      if (
        record.author._tag === "import" ||
        (record.author._tag === "user" && record.author.accountId !== accountId) ||
        record.body._tag !== "working-snapshot" ||
        record.body.workScope.sharedProjectId !== sharedProjectId
      )
        return false;
      const targetWorkScopeId = record.body.workScope.workScopeId;
      for (const cover of record.body.covers) {
        const rows = yield* db
          .select()
          .from(Sources)
          .where(
            and(
              eq(Sources.accountId, accountId),
              eq(Sources.streamKey, cover.streamKey),
              sql`${Sources.rangeFirst} <= ${String(cover.throughUnit)}::bigint`,
            ),
          )
          .orderBy(Sources.rangeFirst, Sources.sourceUnitId)
          .pipe(Effect.mapError(failed("select-topic-snapshot-support")));
        if (rows.length === 0) return false;
        const parsedSources: StoredSource[] = [];
        for (const row of rows) {
          parsedSources.push(yield* parseSourceRow(row));
        }
        const unchecked = parsedSources
          .map((s) => s.manifest.sourceUnitId)
          .filter((id) => !suppressedCache.has(id));
        if (unchecked.length > 0) {
          const suppressed = yield* activeSuppressedUnitIds(accountId, unchecked);
          for (const id of unchecked) suppressedCache.set(id, suppressed.has(id));
        }
        for (const support of parsedSources) {
          if (
            support.manifest.workScopeId !== undefined &&
            support.manifest.workScopeId !== targetWorkScopeId
          )
            return false;
          const ok = yield* isSourceEligibleForTopic(
            accountId,
            support,
            sharedProjectId,
            suppressedCache,
          );
          if (!ok) return false;
        }
      }
      return true;
    },
  );

  const verifyExactTopicSnapshots = Effect.fn("relay.shared_context.topic_exact_snapshots")(
    function* (
      accountId: Sc.AccountId,
      sharedProjectId: Sc.SharedProjectId,
      workScopeId: Sc.WorkScopeId,
      suppressedCache: Map<Sc.SourceUnitId, boolean>,
      skipRecordId?: string,
    ): Effect.fn.Return<Sc.WorkScope | null, SharedContextLedgerPersistenceError> {
      const oversized = utf8ByteLength(workScopeId) > WORK_SCOPE_INLINE_MAX_BYTES;
      const rows = yield* db
        .select()
        .from(Records)
        .where(
          and(
            eq(Records.accountId, accountId),
            eq(Records.sharedProjectId, sharedProjectId),
            eq(Records.kind, "working-snapshot"),
            eq(Records.state, "active"),
            oversized
              ? and(
                  sql`octet_length(${Records.body}->'workScope'->>'workScopeId') > ${WORK_SCOPE_INLINE_MAX_BYTES}`,
                  sql`${Records.body}->'workScope'->>'workScopeId' = ${workScopeId}`,
                )
              : and(
                  sql`octet_length(${Records.body}->'workScope'->>'workScopeId') <= ${WORK_SCOPE_INLINE_MAX_BYTES}`,
                  sql`sc_utf16_key(${Records.body}->'workScope'->>'workScopeId') = ${byteaLiteral(utf16Key(workScopeId))}`,
                ),
          ),
        )
        .orderBy(desc(Records.changedAt), Records.recordId)
        .pipe(Effect.mapError(failed("select-topic-exact-snapshots")));
      for (const row of rows) {
        if (skipRecordId !== undefined && row.recordId === skipRecordId) continue;
        const parsed = yield* parseRecordRow(row);
        if (parsed === null || parsed.record.body._tag !== "working-snapshot") continue;
        if (
          yield* isSnapshotCoveredForTopic(
            accountId,
            parsed.record,
            sharedProjectId,
            suppressedCache,
          )
        ) {
          return parsed.record.body.workScope;
        }
      }
      return null;
    },
  );

  const verifyExactTopicSources = Effect.fn("relay.shared_context.topic_exact_sources")(function* (
    accountId: Sc.AccountId,
    sharedProjectId: Sc.SharedProjectId,
    workScopeId: Sc.WorkScopeId,
    suppressedCache: Map<Sc.SourceUnitId, boolean>,
    skipSourceUnitId?: string,
  ): Effect.fn.Return<Sc.WorkScope | null, SharedContextLedgerPersistenceError> {
    const oversized = utf8ByteLength(workScopeId) > WORK_SCOPE_INLINE_MAX_BYTES;
    const rows = yield* db
      .select()
      .from(Sources)
      .where(
        and(
          eq(Sources.accountId, accountId),
          eq(Sources.sharedProjectId, sharedProjectId),
          eq(Sources.state, "published"),
          sql`${Sources.origin}->>'_tag' = 'capture'`,
          sql`${Sources.manifest} ? 'workScope'`,
          sql`${Sources.manifest}->>'sourceClass' NOT IN ('runtime-guidance','echo','unknown')`,
          sql`COALESCE(${Sources.manifest}->'copiedFrom','[]'::jsonb) = '[]'::jsonb`,
          sql`COALESCE(${Sources.manifest}->'copiedSources','[]'::jsonb) = '[]'::jsonb`,
          oversized
            ? and(
                sql`octet_length(${Sources.manifest}->'workScope'->>'workScopeId') > ${WORK_SCOPE_INLINE_MAX_BYTES}`,
                sql`${Sources.manifest}->'workScope'->>'workScopeId' = ${workScopeId}`,
              )
            : and(
                sql`octet_length(${Sources.manifest}->'workScope'->>'workScopeId') <= ${WORK_SCOPE_INLINE_MAX_BYTES}`,
                sql`sc_utf16_key(${Sources.manifest}->'workScope'->>'workScopeId') = ${byteaLiteral(utf16Key(workScopeId))}`,
              ),
        ),
      )
      .orderBy(desc(Sources.publishedAt), Sources.sourceUnitId)
      .pipe(Effect.mapError(failed("select-topic-exact-sources")));
    for (const row of rows) {
      if (skipSourceUnitId !== undefined && row.sourceUnitId === skipSourceUnitId) continue;
      const parsed = yield* parseSourceRow(row);
      if (parsed.manifest.workScope === undefined) continue;
      if (yield* isSourceEligibleForTopic(accountId, parsed, sharedProjectId, suppressedCache)) {
        return parsed.manifest.workScope;
      }
    }
    return null;
  });

  // Loose index skip-scan: 1 B-tree seek per distinct workScopeId instead of scanning all rows per Topic.
  const fetchNextSnapshotTopicBatch = Effect.fn("relay.shared_context.topic_skip_snapshots")(
    function* (
      accountId: Sc.AccountId,
      sharedProjectId: Sc.SharedProjectId,
      afterKeyHex: string | null,
      batchLimit: number,
    ) {
      const seedFilter =
        afterKeyHex === null
          ? ""
          : " AND sc_utf16_key(body->'workScope'->>'workScopeId') > decode($3, 'hex')";
      const limitParam = afterKeyHex === null ? "$3" : "$4";
      const params =
        afterKeyHex === null
          ? [accountId, sharedProjectId, batchLimit]
          : [accountId, sharedProjectId, afterKeyHex, batchLimit];
      const rows = yield* db.$client
        .unsafe(
          `WITH RECURSIVE next_scope AS (
            (
              SELECT
                sc_utf16_key(body->'workScope'->>'workScopeId') AS k,
                record_id AS "recordId",
                changed_at AS "changedAt",
                body->'workScope'->>'workScopeId' AS "workScopeId",
                jsonb_build_object(
                  'recordId', record_id,
                  'revision', revision,
                  'body', body,
                  'author', author,
                  'changedAt', changed_at
                ) AS record
              FROM relay_sc_records
              WHERE account_id = $1 AND shared_project_id = $2
                AND kind = 'working-snapshot' AND state = 'active'
                AND octet_length(body->'workScope'->>'workScopeId') <= 512${seedFilter}
              ORDER BY sc_utf16_key(body->'workScope'->>'workScopeId') ASC, changed_at DESC, record_id ASC
              LIMIT 1
            )
            UNION ALL
            SELECT s.k, s."recordId", s."changedAt", s."workScopeId", s.record
            FROM next_scope prev
            CROSS JOIN LATERAL (
              SELECT
                sc_utf16_key(body->'workScope'->>'workScopeId') AS k,
                record_id AS "recordId",
                changed_at AS "changedAt",
                body->'workScope'->>'workScopeId' AS "workScopeId",
                jsonb_build_object(
                  'recordId', record_id,
                  'revision', revision,
                  'body', body,
                  'author', author,
                  'changedAt', changed_at
                ) AS record
              FROM relay_sc_records
              WHERE account_id = $1 AND shared_project_id = $2
                AND kind = 'working-snapshot' AND state = 'active'
                AND octet_length(body->'workScope'->>'workScopeId') <= 512
                AND sc_utf16_key(body->'workScope'->>'workScopeId') > prev.k
              ORDER BY sc_utf16_key(body->'workScope'->>'workScopeId') ASC, changed_at DESC, record_id ASC
              LIMIT 1
            ) AS s
          )
          SELECT "recordId", "changedAt"::double precision AS "changedAt", "workScopeId", record
          FROM next_scope
          LIMIT ${limitParam}`,
          params,
        )
        .pipe(Effect.mapError(failed("select-topic-snapshot-batch")));
      return yield* decodeSkipSnapshotRows(rows).pipe(
        Effect.mapError(failed("parse-topic-snapshot-batch")),
      );
    },
  );

  const fetchNextSourceTopicBatch = Effect.fn("relay.shared_context.topic_skip_sources")(function* (
    accountId: Sc.AccountId,
    sharedProjectId: Sc.SharedProjectId,
    afterKeyHex: string | null,
    batchLimit: number,
  ) {
    const seedFilter =
      afterKeyHex === null
        ? ""
        : " AND sc_utf16_key(manifest->'workScope'->>'workScopeId') > decode($3, 'hex')";
    const limitParam = afterKeyHex === null ? "$3" : "$4";
    const params =
      afterKeyHex === null
        ? [accountId, sharedProjectId, batchLimit]
        : [accountId, sharedProjectId, afterKeyHex, batchLimit];
    const rows = yield* db.$client
      .unsafe(
        `WITH RECURSIVE next_scope AS (
            (
              SELECT
                sc_utf16_key(manifest->'workScope'->>'workScopeId') AS k,
                source_unit_id AS "sourceUnitId",
                published_at AS "publishedAt",
                manifest->'workScope'->>'workScopeId' AS "workScopeId",
                manifest
              FROM relay_sc_sources
              WHERE account_id = $1 AND shared_project_id = $2
                AND state = 'published' AND origin->>'_tag' = 'capture'
                AND manifest ? 'workScope'
                AND manifest->>'sourceClass' NOT IN ('runtime-guidance','echo','unknown')
                AND COALESCE(manifest->'copiedFrom','[]'::jsonb) = '[]'::jsonb
                AND COALESCE(manifest->'copiedSources','[]'::jsonb) = '[]'::jsonb
                AND octet_length(manifest->'workScope'->>'workScopeId') <= 512${seedFilter}
              ORDER BY sc_utf16_key(manifest->'workScope'->>'workScopeId') ASC, published_at DESC, source_unit_id ASC
              LIMIT 1
            )
            UNION ALL
            SELECT s.k, s."sourceUnitId", s."publishedAt", s."workScopeId", s.manifest
            FROM next_scope prev
            CROSS JOIN LATERAL (
              SELECT
                sc_utf16_key(manifest->'workScope'->>'workScopeId') AS k,
                source_unit_id AS "sourceUnitId",
                published_at AS "publishedAt",
                manifest->'workScope'->>'workScopeId' AS "workScopeId",
                manifest
              FROM relay_sc_sources
              WHERE account_id = $1 AND shared_project_id = $2
                AND state = 'published' AND origin->>'_tag' = 'capture'
                AND manifest ? 'workScope'
                AND manifest->>'sourceClass' NOT IN ('runtime-guidance','echo','unknown')
                AND COALESCE(manifest->'copiedFrom','[]'::jsonb) = '[]'::jsonb
                AND COALESCE(manifest->'copiedSources','[]'::jsonb) = '[]'::jsonb
                AND octet_length(manifest->'workScope'->>'workScopeId') <= 512
                AND sc_utf16_key(manifest->'workScope'->>'workScopeId') > prev.k
              ORDER BY sc_utf16_key(manifest->'workScope'->>'workScopeId') ASC, published_at DESC, source_unit_id ASC
              LIMIT 1
            ) AS s
          )
          SELECT "sourceUnitId", "publishedAt"::double precision AS "publishedAt", "workScopeId", manifest
          FROM next_scope
          LIMIT ${limitParam}`,
        params,
      )
      .pipe(Effect.mapError(failed("select-topic-source-batch")));
    return yield* decodeSkipSourceRows(rows).pipe(
      Effect.mapError(failed("parse-topic-source-batch")),
    );
  });

  const fetchOverflowTopics = Effect.fn("relay.shared_context.topic_overflow")(function* (
    accountId: Sc.AccountId,
    sharedProjectId: Sc.SharedProjectId,
    after: Sc.WorkScopeId | null,
  ) {
    const snapRows = yield* db
      .select()
      .from(Records)
      .where(
        and(
          eq(Records.accountId, accountId),
          eq(Records.sharedProjectId, sharedProjectId),
          eq(Records.kind, "working-snapshot"),
          eq(Records.state, "active"),
          sql`octet_length(${Records.body}->'workScope'->>'workScopeId') > ${WORK_SCOPE_INLINE_MAX_BYTES}`,
        ),
      )
      .orderBy(desc(Records.changedAt), Records.recordId)
      .pipe(Effect.mapError(failed("select-topic-overflow-snapshots")));
    const srcRows = yield* db
      .select()
      .from(Sources)
      .where(
        and(
          eq(Sources.accountId, accountId),
          eq(Sources.sharedProjectId, sharedProjectId),
          eq(Sources.state, "published"),
          sql`${Sources.origin}->>'_tag' = 'capture'`,
          sql`${Sources.manifest} ? 'workScope'`,
          sql`${Sources.manifest}->>'sourceClass' NOT IN ('runtime-guidance','echo','unknown')`,
          sql`COALESCE(${Sources.manifest}->'copiedFrom','[]'::jsonb) = '[]'::jsonb`,
          sql`COALESCE(${Sources.manifest}->'copiedSources','[]'::jsonb) = '[]'::jsonb`,
          sql`octet_length(${Sources.manifest}->'workScope'->>'workScopeId') > ${WORK_SCOPE_INLINE_MAX_BYTES}`,
        ),
      )
      .orderBy(desc(Sources.publishedAt), Sources.sourceUnitId)
      .pipe(Effect.mapError(failed("select-topic-overflow-sources")));

    const snapsByScope = new Map<Sc.WorkScopeId, Sc.SharedRecord[]>();
    for (const row of snapRows) {
      const parsed = yield* parseRecordRow(row);
      if (parsed === null || parsed.record.body._tag !== "working-snapshot") continue;
      const id = parsed.record.body.workScope.workScopeId;
      if (after !== null && compareJs(id, after) <= 0) continue;
      const list = snapsByScope.get(id) ?? [];
      list.push(parsed.record);
      snapsByScope.set(id, list);
    }
    const sourcesByScope = new Map<Sc.WorkScopeId, StoredSource[]>();
    for (const row of srcRows) {
      const parsed = yield* parseSourceRow(row);
      const id = parsed.manifest.workScope?.workScopeId;
      if (id === undefined || (after !== null && compareJs(id, after) <= 0)) continue;
      const list = sourcesByScope.get(id) ?? [];
      list.push(parsed);
      sourcesByScope.set(id, list);
    }
    const ids = [...new Set([...snapsByScope.keys(), ...sourcesByScope.keys()])].toSorted(
      compareJs,
    );
    return { ids, snapsByScope, sourcesByScope };
  });

  const workScope = Effect.fn("relay.shared_context.select_work_scope")(function* (
    accountId: Sc.AccountId,
    input: { readonly sharedProjectId: Sc.SharedProjectId; readonly id: Sc.WorkScopeId },
  ): Effect.fn.Return<
    { readonly scope: Sc.WorkScope; readonly origin: TopicOrigin } | null,
    SharedContextLedgerPersistenceError
  > {
    const linked = yield* activeLinkedProjectSet(accountId, [input.sharedProjectId]);
    if (!linked.has(input.sharedProjectId)) return null;
    const suppressedCache = new Map<Sc.SourceUnitId, boolean>();
    const fromSnap = yield* verifyExactTopicSnapshots(
      accountId,
      input.sharedProjectId,
      input.id,
      suppressedCache,
    );
    if (fromSnap !== null) return { scope: fromSnap, origin: "working-snapshot" };
    const fromSource = yield* verifyExactTopicSources(
      accountId,
      input.sharedProjectId,
      input.id,
      suppressedCache,
    );
    return fromSource === null ? null : { scope: fromSource, origin: "captured-source" };
  });

  const workScopes = Effect.fn("relay.shared_context.select_work_scopes")(function* (
    accountId: Sc.AccountId,
    input: {
      readonly sharedProjectId: Sc.SharedProjectId;
      readonly after: Sc.WorkScopeId | null;
      readonly limit: number;
    },
  ): Effect.fn.Return<WorkScopePage, SharedContextLedgerPersistenceError> {
    const limit = Math.min(Math.max(input.limit, 1), 50);
    const linked = yield* activeLinkedProjectSet(accountId, [input.sharedProjectId]);
    if (!linked.has(input.sharedProjectId)) return { scopes: [], next: null };

    const suppressedCache = new Map<Sc.SourceUnitId, boolean>();
    const overflow = yield* fetchOverflowTopics(accountId, input.sharedProjectId, input.after);
    let overflowIndex = 0;

    let snapCursorHex: string | null =
      input.after === null ? null : Hex.encode(utf16Key(input.after));
    let srcCursorHex: string | null = snapCursorHex;
    let snapBuffer: ReadonlyArray<typeof SkipSnapshotRow.Type> = [];
    let srcBuffer: ReadonlyArray<typeof SkipSourceRow.Type> = [];
    let snapIndex = 0;
    let srcIndex = 0;
    let snapDone = false;
    let srcDone = false;

    const batchSize = Math.min(Math.max(limit + 1, 16), WORK_SCOPE_BATCH);

    const refillSnapshots = Effect.gen(function* () {
      if (snapDone || snapIndex < snapBuffer.length) return;
      snapBuffer = yield* fetchNextSnapshotTopicBatch(
        accountId,
        input.sharedProjectId,
        snapCursorHex,
        batchSize,
      );
      snapIndex = 0;
      if (snapBuffer.length < batchSize) snapDone = true;
      const last = snapBuffer.at(-1);
      if (last !== undefined) snapCursorHex = Hex.encode(utf16Key(last.workScopeId));
    });

    const refillSources = Effect.gen(function* () {
      if (srcDone || srcIndex < srcBuffer.length) return;
      srcBuffer = yield* fetchNextSourceTopicBatch(
        accountId,
        input.sharedProjectId,
        srcCursorHex,
        batchSize,
      );
      srcIndex = 0;
      if (srcBuffer.length < batchSize) srcDone = true;
      const last = srcBuffer.at(-1);
      if (last !== undefined) srcCursorHex = Hex.encode(utf16Key(last.workScopeId));
      // Batch suppression check for the newly loaded source candidates in 1 GIN query.
      const unchecked = srcBuffer
        .map((row) => row.sourceUnitId as Sc.SourceUnitId)
        .filter((id) => !suppressedCache.has(id));
      if (unchecked.length > 0) {
        const suppressed = yield* activeSuppressedUnitIds(accountId, unchecked);
        for (const id of unchecked) suppressedCache.set(id, suppressed.has(id));
      }
    });

    const selected: Sc.WorkScope[] = [];
    while (selected.length < limit + 1) {
      yield* refillSnapshots;
      yield* refillSources;

      const snapHead = snapIndex < snapBuffer.length ? snapBuffer[snapIndex] : undefined;
      const srcHead = srcIndex < srcBuffer.length ? srcBuffer[srcIndex] : undefined;
      const overHead =
        overflowIndex < overflow.ids.length ? overflow.ids[overflowIndex] : undefined;

      if (snapHead === undefined && srcHead === undefined && overHead === undefined) break;

      let nextId: string = snapHead?.workScopeId ?? srcHead?.workScopeId ?? overHead!;
      if (srcHead !== undefined && compareJs(srcHead.workScopeId, nextId) < 0)
        nextId = srcHead.workScopeId;
      if (overHead !== undefined && compareJs(overHead, nextId) < 0) nextId = overHead;

      const isOver = overHead === nextId;
      const matchedSnap = snapHead?.workScopeId === nextId ? snapHead : undefined;
      const matchedSrc = srcHead?.workScopeId === nextId ? srcHead : undefined;
      if (isOver) overflowIndex += 1;
      if (matchedSnap !== undefined) snapIndex += 1;
      if (matchedSrc !== undefined) srcIndex += 1;

      if (isOver) {
        const overId = nextId as Sc.WorkScopeId;
        let winner: Sc.WorkScope | null = null;
        for (const candidate of overflow.snapsByScope.get(overId) ?? []) {
          if (
            candidate.body._tag === "working-snapshot" &&
            (yield* isSnapshotCoveredForTopic(
              accountId,
              candidate,
              input.sharedProjectId,
              suppressedCache,
            ))
          ) {
            winner = candidate.body.workScope;
            break;
          }
        }
        if (winner === null) {
          for (const candidate of overflow.sourcesByScope.get(overId) ?? []) {
            if (
              candidate.manifest.workScope !== undefined &&
              (yield* isSourceEligibleForTopic(
                accountId,
                candidate,
                input.sharedProjectId,
                suppressedCache,
              ))
            ) {
              winner = candidate.manifest.workScope;
              break;
            }
          }
        }
        if (winner !== null) selected.push(winner);
        continue;
      }

      // Indexed <= 512 byte Topic candidate: try newest working-snapshot first, then older snapshots, then source.
      let winner: Sc.WorkScope | null = null;
      if (matchedSnap !== undefined) {
        const parsedSnap = yield* decodeRecord(matchedSnap.record).pipe(
          Effect.mapError(failed("parse-topic-snapshot")),
        );
        if (
          parsedSnap.body._tag === "working-snapshot" &&
          (yield* isSnapshotCoveredForTopic(
            accountId,
            parsedSnap,
            input.sharedProjectId,
            suppressedCache,
          ))
        ) {
          winner = parsedSnap.body.workScope;
        } else {
          winner = yield* verifyExactTopicSnapshots(
            accountId,
            input.sharedProjectId,
            nextId as Sc.WorkScopeId,
            suppressedCache,
            matchedSnap.recordId,
          );
        }
      }

      if (winner === null && matchedSrc !== undefined) {
        const manifest = yield* decodeManifest(matchedSrc.manifest).pipe(
          Effect.mapError(failed("parse-topic-source")),
        );
        const publishedAt =
          matchedSrc.publishedAt === null
            ? null
            : yield* decodeRevision(matchedSrc.publishedAt).pipe(
                Effect.mapError(failed("parse-topic-source")),
              );
        const stored: StoredSource = {
          manifest,
          state: "published",
          byteLength: manifest.byteLength,
          publishedAt,
          deletedAt: null,
        };
        if (
          manifest.workScope !== undefined &&
          (yield* isSourceEligibleForTopic(
            accountId,
            stored,
            input.sharedProjectId,
            suppressedCache,
          ))
        ) {
          winner = yield* decodeWorkScope(manifest.workScope).pipe(
            Effect.mapError(failed("parse-topic-scope")),
          );
        } else {
          winner = yield* verifyExactTopicSources(
            accountId,
            input.sharedProjectId,
            nextId as Sc.WorkScopeId,
            suppressedCache,
            matchedSrc.sourceUnitId,
          );
        }
      }

      if (winner !== null) selected.push(winner);
    }

    const page = selected.slice(0, limit);
    return {
      scopes: page,
      next: selected.length > limit ? (page.at(-1)?.workScopeId ?? null) : null,
    };
  });

  const snapshotTagRows = Effect.fn("relay.shared_context.snapshot_tag")(function* (
    accountId: Sc.AccountId,
    tag: Sc.EntityRef["_tag"],
    afterKeys: ReadonlyArray<Uint8Array> | null,
    limit: number,
  ): Effect.fn.Return<ReadonlyArray<Sc.EntityRef>, SharedContextLedgerPersistenceError> {
    if (limit <= 0) return [];
    if (tag === "controls") {
      return afterKeys !== null ? [] : [{ _tag: "controls" }];
    }
    const keyHex = afterKeys?.[0] === undefined ? null : Hex.encode(afterKeys[0]);
    if (tag === "link") {
      const envHex = afterKeys?.[0] === undefined ? null : Hex.encode(afterKeys[0]);
      const projHex = afterKeys?.[1] === undefined ? null : Hex.encode(afterKeys[1]);
      const linkQuery =
        envHex === null || projHex === null
          ? {
              sql: `SELECT environment_id AS "environmentId", local_project_id AS "localProjectId"
                    FROM relay_sc_project_links
                    WHERE sc_text_digest(account_id) = sc_text_digest($1) AND account_id = $1
                    ORDER BY sc_json_id_key(environment_id) ASC, sc_json_id_key(local_project_id) ASC
                    LIMIT $2`,
              params: [accountId, limit],
            }
          : {
              sql: `SELECT environment_id AS "environmentId", local_project_id AS "localProjectId"
                    FROM relay_sc_project_links
                    WHERE sc_text_digest(account_id) = sc_text_digest($1) AND account_id = $1
                      AND (sc_json_id_key(environment_id), sc_json_id_key(local_project_id)) > (decode($2, 'hex'), decode($3, 'hex'))
                    ORDER BY sc_json_id_key(environment_id) ASC, sc_json_id_key(local_project_id) ASC
                    LIMIT $4`,
              params: [accountId, envHex, projHex, limit],
            };
      const rows = yield* db.$client
        .unsafe(linkQuery.sql, linkQuery.params)
        .pipe(Effect.mapError(failed("snapshot-links")));
      const decoded = yield* decodeLinkKeyRows(rows).pipe(
        Effect.mapError(failed("parse-snapshot-links")),
      );
      return yield* Effect.forEach(decoded, (row) =>
        decodeEntityRef({
          _tag: "link",
          environmentId: row.environmentId,
          localProjectId: row.localProjectId,
        }).pipe(Effect.mapError(failed("parse-snapshot-ref"))),
      );
    }

    const querySpec: Record<
      Exclude<Sc.EntityRef["_tag"], "controls" | "link">,
      {
        readonly table: string;
        readonly col: string;
        readonly extraWhere: string;
        readonly field: string;
      }
    > = {
      "control-request": {
        table: "relay_sc_control_requests",
        col: "request_id",
        extraWhere: "",
        field: "requestId",
      },
      deletion: {
        table: "relay_sc_deletions",
        col: "deletion_id",
        extraWhere: "",
        field: "deletionId",
      },
      "import-grant": {
        table: "relay_sc_import_grants",
        col: "import_grant_id",
        extraWhere: "",
        field: "importGrantId",
      },
      record: {
        table: "relay_sc_records",
        col: "record_id",
        extraWhere: "",
        field: "recordId",
      },
      run: {
        table: "relay_sc_runs",
        col: "run_id",
        extraWhere: "",
        field: "runId",
      },
      "shared-project": {
        table: "relay_sc_shared_projects",
        col: "shared_project_id",
        extraWhere: "",
        field: "sharedProjectId",
      },
      source: {
        table: "relay_sc_sources",
        col: "source_unit_id",
        extraWhere: " AND state <> 'staging'",
        field: "sourceUnitId",
      },
      suppression: {
        table: "relay_sc_suppressions",
        col: "suppression_id",
        extraWhere: "",
        field: "suppressionId",
      },
    };
    const spec = querySpec[tag];
    const tagSql =
      keyHex === null
        ? `SELECT ${spec.col} AS id FROM ${spec.table} WHERE account_id = $1${spec.extraWhere} ORDER BY sc_json_id_key(${spec.col}) ASC LIMIT $2`
        : `SELECT ${spec.col} AS id FROM ${spec.table} WHERE account_id = $1${spec.extraWhere} AND sc_json_id_key(${spec.col}) > decode($2, 'hex') ORDER BY sc_json_id_key(${spec.col}) ASC LIMIT $3`;
    const tagParams = keyHex === null ? [accountId, limit] : [accountId, keyHex, limit];
    const rows = yield* db.$client
      .unsafe(tagSql, tagParams)
      .pipe(Effect.mapError(failed(`snapshot-${tag}`)));
    const ids = yield* decodeStringIdRows(rows).pipe(
      Effect.mapError(failed(`parse-snapshot-${tag}`)),
    );
    return yield* Effect.forEach(ids, ({ id }) =>
      decodeEntityRef({ _tag: tag, [spec.field]: id }).pipe(
        Effect.mapError(failed("parse-snapshot-ref")),
      ),
    );
  });

  const snapshotPage = Effect.fn("relay.shared_context.snapshot_page")(function* (
    accountId: Sc.AccountId,
    input: { readonly after: Sc.EntityRef | null; readonly limit: number },
  ): Effect.fn.Return<SnapshotSlice, SharedContextLedgerPersistenceError> {
    const limit = Math.min(Math.max(input.limit, 1), 500);
    const cursor = input.after === null ? null : snapshotCursor(input.after);
    const startTagIndex = cursor === null ? 0 : SNAPSHOT_TAG_ORDER.indexOf(cursor.tag);
    const collected: Sc.EntityRef[] = [];

    for (let tagIndex = startTagIndex; tagIndex < SNAPSHOT_TAG_ORDER.length; tagIndex += 1) {
      const remaining = limit + 1 - collected.length;
      if (remaining <= 0) break;
      const tag = SNAPSHOT_TAG_ORDER[tagIndex]!;
      const afterKeys = cursor !== null && tagIndex === startTagIndex ? cursor.keys : null;
      const batch = yield* snapshotTagRows(accountId, tag, afterKeys, remaining);
      collected.push(...batch);
    }

    const page = collected.slice(0, limit);
    return {
      refs: page,
      nextAfter: collected.length > limit ? (page.at(-1) ?? null) : null,
    };
  });

  const uploadDeletionConflict = Effect.fn("relay.shared_context.upload_deletion_conflict")(
    function* (
      accountId: Sc.AccountId,
      manifest: Sc.SourceUnitManifest,
    ): Effect.fn.Return<boolean, SharedContextLedgerPersistenceError> {
      // 1. Source-unit deletions citing this unit or any copied source (account-scoped GIN).
      const unitTargets = [
        ...new Set([
          manifest.sourceUnitId,
          ...(manifest.copiedSources?.map((copy) => copy.sourceUnitId) ?? []),
        ]),
      ];
      for (const batch of chunked(unitTargets, GIN_KEY_BATCH)) {
        const keys = scopedGinKeys(accountId, batch);
        const rows = yield* db
          .select({ hit: sql<number>`1`.as("hit") })
          .from(Deletions)
          .where(
            and(
              sql`${Deletions.scope}->>'_tag' = 'source-units'`,
              sql`sc_account_json_keys(${Deletions.accountId}, ${Deletions.scope}->'sourceUnitIds', NULL) && ${textArrayLiteral(keys)}`,
              sql`${Deletions.accountId} || '' = ${accountId}`,
            ),
          )
          .limit(1)
          .pipe(Effect.mapError(failed("read-upload-unit-deletions")));
        if (rows.length > 0) return true;
      }

      // 2. Record deletions citing any copiedFrom recordId.
      const recordTargets = [...new Set(manifest.copiedFrom?.map((copy) => copy.recordId) ?? [])];
      if (recordTargets.length > 0) {
        const rows = yield* db
          .select({ hit: sql<number>`1`.as("hit") })
          .from(Deletions)
          .where(
            and(
              eq(Deletions.accountId, accountId),
              sql`${Deletions.scope}->>'_tag' = 'record'`,
              sql`sc_text_digest(COALESCE(${Deletions.scope}->>'sharedProjectId', ${Deletions.scope}->>'threadId', ${Deletions.scope}->>'recordId', '')) IN (${sql.join(
                recordTargets.map((targetId) => sql`sc_text_digest(${targetId})`),
                sql`, `,
              )})`,
              inArray(
                sql`COALESCE(${Deletions.scope}->>'sharedProjectId', ${Deletions.scope}->>'threadId', ${Deletions.scope}->>'recordId', '')`,
                recordTargets,
              ),
            ),
          )
          .limit(1)
          .pipe(Effect.mapError(failed("read-upload-record-deletions")));
        if (rows.length > 0) return true;
      }

      // 3. For capture origins: account-archive or matching thread-history deletions newer than policyRevision.
      if (manifest.origin._tag === "capture") {
        const origin = manifest.origin;
        const rows = yield* db.$client
          .unsafe(
            `SELECT 1 AS hit FROM relay_sc_deletions
             WHERE account_id = $1 AND scope->>'_tag' = 'account-archive'
               AND sc_text_digest(COALESCE(scope->>'sharedProjectId', scope->>'threadId', scope->>'recordId', '')) = sc_text_digest('')
               AND COALESCE(scope->>'sharedProjectId', scope->>'threadId', scope->>'recordId', '') = ''
               AND changed_at > $2
             UNION ALL
             SELECT 1 AS hit FROM relay_sc_deletions
             WHERE account_id = $1 AND scope->>'_tag' = 'thread-history'
               AND sc_text_digest(COALESCE(scope->>'sharedProjectId', scope->>'threadId', scope->>'recordId', '')) = sc_text_digest($3)
               AND COALESCE(scope->>'sharedProjectId', scope->>'threadId', scope->>'recordId', '') = $3
               AND changed_at > $2
               AND scope->>'environmentId' = $4
               AND (scope->'throughUnit' = 'null'::jsonb OR (scope->>'throughUnit')::bigint >= $5::bigint)
             LIMIT 1`,
            [
              accountId,
              origin.policyRevision,
              origin.threadId,
              origin.environmentId,
              String(manifest.range.first),
            ],
          )
          .pipe(Effect.mapError(failed("read-upload-scope-deletions")));
        const hits = yield* decodeExistsRows(rows).pipe(
          Effect.mapError(failed("parse-upload-scope-deletions")),
        );
        if (hits.length > 0) return true;
      }

      // 4. Stream-range unit tombstones via idx_relay_sc_unit_tombstones_range.
      const generation = manifest.origin._tag === "import" ? manifest.origin.importGeneration : 0;
      const tombstones = yield* db
        .select({ hit: sql<number>`1`.as("hit") })
        .from(Tombstones)
        .where(
          and(
            eq(Tombstones.accountId, accountId),
            eq(Tombstones.streamKey, manifest.streamKey),
            sql`${Tombstones.rangeLast} >= ${manifest.range.first}`,
            sql`${Tombstones.rangeFirst} <= ${manifest.range.last}`,
            sql`${Tombstones.importGenerationFloor} >= ${generation}`,
          ),
        )
        .limit(1)
        .pipe(Effect.mapError(failed("read-source-tombstones")));
      return tombstones.length > 0;
    },
  );

  return {
    records,
    projectRecords,
    projectLink: Effect.fn("relay.shared_context.select_project_link")(function* (
      accountId: Sc.AccountId,
      environmentId: EnvironmentId,
      localProjectId: ProjectId,
    ) {
      const [row] = yield* db
        .select()
        .from(Links)
        .where(
          and(
            eq(Links.accountId, accountId),
            eq(Links.environmentId, environmentId),
            eq(Links.localProjectId, localProjectId),
          ),
        )
        .limit(1)
        .pipe(Effect.mapError(failed("select-project-link")));
      return row === undefined ? null : yield* parseLinkRow(row);
    }),
    hasActiveProjectLink: Effect.fn("relay.shared_context.has_active_project_link")(function* (
      accountId: Sc.AccountId,
      environmentId: EnvironmentId,
      sharedProjectId: Sc.SharedProjectId,
    ) {
      const rows = yield* db
        .select({ hit: sql<number>`1`.as("hit") })
        .from(Links)
        .where(
          and(
            eq(Links.accountId, accountId),
            eq(Links.environmentId, environmentId),
            eq(Links.sharedProjectId, sharedProjectId),
            eq(Links.state, "active"),
          ),
        )
        .limit(1)
        .pipe(Effect.mapError(failed("select-active-project-link")));
      return rows.length > 0;
    }),
    projectLinksBySharedProject: Effect.fn("relay.shared_context.select_project_links_shared")(
      function* (accountId: Sc.AccountId, sharedProjectId: Sc.SharedProjectId) {
        const rows = yield* db
          .select()
          .from(Links)
          .where(and(eq(Links.accountId, accountId), eq(Links.sharedProjectId, sharedProjectId)))
          .orderBy(Links.environmentId, Links.localProjectId)
          .pipe(Effect.mapError(failed("select-project-links-shared")));
        return yield* Effect.forEach(rows, parseLinkRow);
      },
    ),
    projectLinksByEnvironment: Effect.fn("relay.shared_context.select_project_links_env")(
      function* (accountId: Sc.AccountId, environmentId: EnvironmentId) {
        const rows = yield* db
          .select()
          .from(Links)
          .where(and(eq(Links.accountId, accountId), eq(Links.environmentId, environmentId)))
          .orderBy(Links.localProjectId)
          .pipe(Effect.mapError(failed("select-project-links-env")));
        return yield* Effect.forEach(rows, parseLinkRow);
      },
    ),
    activeSuppressionForRecord: Effect.fn("relay.shared_context.select_active_suppression")(
      function* (accountId: Sc.AccountId, ref: Sc.RecordRef) {
        const rows = yield* db
          .select({ hit: sql<number>`1`.as("hit") })
          .from(Suppressions)
          .where(
            and(
              eq(Suppressions.accountId, accountId),
              eq(Suppressions.recordId, ref.recordId),
              eq(Suppressions.recordRevision, ref.revision),
              eq(Suppressions.state, "active"),
            ),
          )
          .limit(1)
          .pipe(Effect.mapError(failed("select-active-suppression")));
        return rows.length > 0;
      },
    ),
    activeSuppressionsForRecords: Effect.fn(
      "relay.shared_context.select_active_suppressions_for_records",
    )(function* (accountId: Sc.AccountId, refs: ReadonlyArray<Sc.RecordRef>) {
      if (refs.length === 0) return false;
      const expected = new Map<string, Sc.RecordRevision>(
        refs.map((ref) => [ref.recordId, ref.revision]),
      );
      const rows = yield* db
        .select({
          recordId: Suppressions.recordId,
          recordRevision: Suppressions.recordRevision,
        })
        .from(Suppressions)
        .where(
          and(
            eq(Suppressions.accountId, accountId),
            eq(Suppressions.state, "active"),
            inArray(Suppressions.recordId, [...expected.keys()]),
          ),
        )
        .pipe(Effect.mapError(failed("select-active-suppressions-for-records")));
      return rows.some((row) => expected.get(row.recordId) === row.recordRevision);
    }),
    suppressionById: Effect.fn("relay.shared_context.select_suppression_by_id")(function* (
      accountId: Sc.AccountId,
      suppressionId: Sc.SuppressionId,
    ) {
      const [row] = yield* db
        .select()
        .from(Suppressions)
        .where(
          and(eq(Suppressions.accountId, accountId), eq(Suppressions.suppressionId, suppressionId)),
        )
        .limit(1)
        .pipe(Effect.mapError(failed("select-suppression-by-id")));
      if (row === undefined) return null;
      const unitIds = yield* decodeSourceUnitIds(row.unitIds).pipe(
        Effect.mapError(failed("parse-suppression")),
      );
      return yield* decodeSuppression({
        ...row,
        record: { recordId: row.recordId, revision: row.recordRevision },
        units: unitIds.map((sourceUnitId) => ({ sourceUnitId })),
      }).pipe(Effect.mapError(failed("parse-suppression")));
    }),
    sourcesByImportGrant: Effect.fn("relay.shared_context.select_import_grant_sources")(function* (
      accountId: Sc.AccountId,
      importGrantId: Sc.ImportGrantId,
    ) {
      const rows = yield* db
        .select()
        .from(Sources)
        .where(
          and(
            eq(Sources.accountId, accountId),
            sql`${Sources.origin}->>'_tag' = 'import'`,
            sql`${Sources.origin}->>'importGrantId' = ${importGrantId}`,
            eq(Sources.state, "published"),
          ),
        )
        .orderBy(asc(Sources.sourceUnitId))
        .pipe(Effect.mapError(failed("select-import-grant-sources")));
      return yield* Effect.forEach(rows, parseSourceRow);
    }),
    stagingSourcesByEnvironment: Effect.fn("relay.shared_context.select_staging_env_sources")(
      function* (accountId: Sc.AccountId, environmentId: EnvironmentId) {
        const rows = yield* db
          .select()
          .from(Sources)
          .where(
            and(
              eq(Sources.accountId, accountId),
              eq(Sources.state, "staging"),
              sql`${Sources.origin}->>'environmentId' = ${environmentId}`,
            ),
          )
          .orderBy(asc(Sources.sourceUnitId))
          .pipe(Effect.mapError(failed("select-staging-env-sources")));
        return yield* Effect.forEach(rows, parseSourceRow);
      },
    ),
    uploadDeletionConflict,
    deletion,
    forget,
    forgetBatch,
    workScopes,
    workScope,
    evidenceFacts,
    snapshotPage,
  } satisfies AccountSelections;
});
