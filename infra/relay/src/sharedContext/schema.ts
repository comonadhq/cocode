import type {
  AccountControlState,
  AgentProposer,
  DeletionScope,
  EntityRef,
  ImportSelection,
  PublicationReceipt,
  ControlReceipt,
  RecordAuthor,
  RunState,
  SharedRecordBody,
  SourceOrigin,
  SourceUnitManifest,
  UserControlCommand,
} from "@cocode/contracts/sharedContext";
import {
  bigint,
  boolean,
  bytea,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  varchar,
} from "drizzle-orm/pg-core";

type Encoded<S extends { readonly Encoded: unknown }> = S["Encoded"];

const accountId = () => varchar("account_id", { length: 191 }).notNull();
const revision = (name: string) => bigint(name, { mode: "number" });

export const relayScAccountHeads = pgTable.withRLS("relay_sc_account_heads", {
  accountId: varchar("account_id", { length: 191 }).primaryKey(),
  revision: revision("revision").notNull().default(0),
  epoch: integer("epoch").notNull().default(1),
  logFloor: revision("log_floor").notNull().default(0),
  recoveryHold: varchar("recovery_hold", { length: 64 }).$type<
    "restore-epoch-unverified" | "deletion-state-unverified"
  >(),
  enabledAt: varchar("enabled_at", { length: 64 }).notNull(),
  updatedAt: varchar("updated_at", { length: 64 }).notNull(),
});

export const relayScAccountControls = pgTable.withRLS("relay_sc_account_controls", {
  accountId: varchar("account_id", { length: 191 }).primaryKey(),
  controls: jsonb("controls").notNull().$type<Encoded<typeof AccountControlState>>(),
  lastCaptureDisabledAt: revision("last_capture_disabled_at"),
  changedAt: revision("changed_at").notNull(),
});

export const relayScSharedProjects = pgTable.withRLS(
  "relay_sc_shared_projects",
  {
    accountId: accountId(),
    sharedProjectId: varchar("shared_project_id", { length: 64 }).notNull(),
    name: text("name").notNull(),
    deletedAt: revision("deleted_at"),
    changedAt: revision("changed_at").notNull(),
  },
  (table) => [primaryKey({ columns: [table.accountId, table.sharedProjectId] })],
);

export const relayScProjectLinks = pgTable.withRLS(
  "relay_sc_project_links",
  {
    accountId: accountId(),
    environmentId: varchar("environment_id", { length: 191 }).notNull(),
    localProjectId: varchar("local_project_id", { length: 191 }).notNull(),
    sharedProjectId: varchar("shared_project_id", { length: 64 }).notNull(),
    generation: integer("generation").notNull(),
    state: varchar("state", { length: 16 }).notNull().$type<"active" | "replaced" | "unlinked">(),
    captureEnabled: boolean("capture_enabled").notNull(),
    lastCaptureDisabledAt: revision("last_capture_disabled_at"),
    changedAt: revision("changed_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.accountId, table.environmentId, table.localProjectId] }),
    index("idx_relay_sc_project_links_shared").on(table.accountId, table.sharedProjectId),
  ],
);

export const relayScSources = pgTable.withRLS(
  "relay_sc_sources",
  {
    accountId: accountId(),
    sourceUnitId: varchar("source_unit_id", { length: 96 }).notNull(),
    sharedProjectId: varchar("shared_project_id", { length: 64 }).notNull(),
    streamKey: varchar("stream_key", { length: 191 }).notNull(),
    rangeFirst: integer("range_first").notNull(),
    rangeLast: integer("range_last").notNull(),
    origin: jsonb("origin").notNull().$type<Encoded<typeof SourceOrigin>>(),
    manifest: jsonb("manifest").notNull().$type<Encoded<typeof SourceUnitManifest>>(),
    state: varchar("state", { length: 16 }).notNull().$type<"published" | "deleted">(),
    byteLength: bigint("byte_length", { mode: "number" }).notNull(),
    publishedAt: revision("published_at").notNull(),
    deletedAt: revision("deleted_at"),
  },
  (table) => [
    primaryKey({ columns: [table.accountId, table.sourceUnitId] }),
    index("idx_relay_sc_sources_stream").on(table.accountId, table.streamKey, table.rangeFirst),
  ],
);

export const relayScStagedChunks = pgTable.withRLS(
  "relay_sc_staged_chunks",
  {
    accountId: accountId(),
    sourceUnitId: varchar("source_unit_id", { length: 96 }).notNull(),
    chunkIndex: integer("chunk_index").notNull(),
    digest: varchar("digest", { length: 64 }).notNull(),
    body: bytea("body").notNull(),
    environmentId: varchar("environment_id", { length: 191 }).notNull(),
    stagedAt: timestamp("staged_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.accountId, table.sourceUnitId, table.chunkIndex] }),
    index("idx_relay_sc_staged_chunks_age").on(table.stagedAt),
  ],
);

export const relayScRecords = pgTable.withRLS(
  "relay_sc_records",
  {
    accountId: accountId(),
    recordId: varchar("record_id", { length: 96 }).notNull(),
    kind: varchar("kind", { length: 32 })
      .notNull()
      .$type<Encoded<typeof SharedRecordBody>["_tag"]>(),
    revision: integer("revision").notNull(),
    sharedProjectId: varchar("shared_project_id", { length: 64 }),
    body: jsonb("body").notNull().$type<Encoded<typeof SharedRecordBody>>(),
    author: jsonb("author").notNull().$type<Encoded<typeof RecordAuthor>>(),
    claimFingerprint: varchar("claim_fingerprint", { length: 64 }),
    state: varchar("state", { length: 16 }).notNull().$type<"active" | "superseded" | "deleted">(),
    changedAt: revision("changed_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.accountId, table.recordId] }),
    index("idx_relay_sc_records_project_kind").on(
      table.accountId,
      table.sharedProjectId,
      table.kind,
    ),
  ],
);

export const relayScRecordEvidence = pgTable.withRLS(
  "relay_sc_record_evidence",
  {
    accountId: accountId(),
    recordId: varchar("record_id", { length: 96 }).notNull(),
    sourceUnitId: varchar("source_unit_id", { length: 96 }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.accountId, table.recordId, table.sourceUnitId] }),
    index("idx_relay_sc_record_evidence_unit").on(table.accountId, table.sourceUnitId),
  ],
);

export const relayScSuppressions = pgTable.withRLS(
  "relay_sc_suppressions",
  {
    accountId: accountId(),
    suppressionId: varchar("suppression_id", { length: 96 }).notNull(),
    recordId: varchar("record_id", { length: 96 }).notNull(),
    unitIds: jsonb("unit_ids").notNull().$type<ReadonlyArray<string>>(),
    claimFingerprint: varchar("claim_fingerprint", { length: 64 }).notNull(),
    state: varchar("state", { length: 16 }).notNull().$type<"active" | "reversed">(),
    changedAt: revision("changed_at").notNull(),
  },
  (table) => [primaryKey({ columns: [table.accountId, table.suppressionId] })],
);

export const relayScDeletions = pgTable.withRLS(
  "relay_sc_deletions",
  {
    accountId: accountId(),
    deletionId: varchar("deletion_id", { length: 96 }).notNull(),
    scope: jsonb("scope").notNull().$type<Encoded<typeof DeletionScope>>(),
    state: varchar("state", { length: 32 })
      .notNull()
      .$type<"accepted" | "active-store-removed" | "cleanup-pending" | "purged">(),
    changedAt: revision("changed_at").notNull(),
  },
  (table) => [primaryKey({ columns: [table.accountId, table.deletionId] })],
);

export const relayScUnitTombstones = pgTable.withRLS(
  "relay_sc_unit_tombstones",
  {
    accountId: accountId(),
    streamKey: varchar("stream_key", { length: 191 }).notNull(),
    rangeFirst: integer("range_first").notNull(),
    rangeLast: integer("range_last").notNull(),
    importGenerationFloor: integer("import_generation_floor").notNull(),
    deletionId: varchar("deletion_id", { length: 96 }).notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.accountId, table.streamKey, table.rangeFirst, table.deletionId],
    }),
  ],
);

export const relayScChanges = pgTable.withRLS(
  "relay_sc_changes",
  {
    accountId: accountId(),
    revision: revision("revision").notNull(),
    seq: integer("seq").notNull(),
    epoch: integer("epoch").notNull(),
    ref: jsonb("ref").notNull().$type<Encoded<typeof EntityRef>>(),
  },
  (table) => [primaryKey({ columns: [table.accountId, table.revision, table.seq] })],
);

export const relayScRuns = pgTable.withRLS(
  "relay_sc_runs",
  {
    accountId: accountId(),
    runId: varchar("run_id", { length: 96 }).notNull(),
    purpose: varchar("purpose", { length: 32 }).notNull().$type<"day-dream">(),
    dueKey: varchar("due_key", { length: 96 }).notNull(),
    state: jsonb("state").notNull().$type<Encoded<typeof RunState>>(),
    claimEnvironmentId: varchar("claim_environment_id", { length: 191 }),
    claimEpoch: integer("claim_epoch").notNull().default(0),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true, mode: "string" }),
    joinedRequests: integer("joined_requests").notNull().default(0),
    changedAt: revision("changed_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.accountId, table.runId] }),
    uniqueIndex("idx_relay_sc_runs_due").on(table.accountId, table.purpose, table.dueKey),
  ],
);

export const relayScRunInputs = pgTable.withRLS(
  "relay_sc_run_inputs",
  {
    accountId: accountId(),
    runId: varchar("run_id", { length: 96 }).notNull(),
    sourceUnitId: varchar("source_unit_id", { length: 96 }).notNull(),
    outcome: varchar("outcome", { length: 16 }).$type<
      "processed" | "failed" | "ineligible" | "cancelled"
    >(),
  },
  (table) => [
    primaryKey({ columns: [table.accountId, table.runId, table.sourceUnitId] }),
    index("idx_relay_sc_run_inputs_unit").on(table.accountId, table.sourceUnitId),
  ],
);

export const relayScReceipts = pgTable.withRLS(
  "relay_sc_receipts",
  {
    accountId: accountId(),
    idempotencyKey: varchar("idempotency_key", { length: 128 }).notNull(),
    requestDigest: varchar("request_digest", { length: 64 }).notNull(),
    receipt: jsonb("receipt").notNull().$type<
      | { readonly kind: "control"; readonly receipt: Encoded<typeof ControlReceipt> }
      | {
          readonly kind: "publication";
          readonly receipt: Encoded<typeof PublicationReceipt>;
        }
    >(),
    accountRevision: revision("account_revision").notNull(),
  },
  (table) => [primaryKey({ columns: [table.accountId, table.idempotencyKey] })],
);

export const relayScControlRequests = pgTable.withRLS(
  "relay_sc_control_requests",
  {
    accountId: accountId(),
    requestId: varchar("request_id", { length: 96 }).notNull(),
    environmentId: varchar("environment_id", { length: 191 }).notNull(),
    proposer: jsonb("proposer").notNull().$type<Encoded<typeof AgentProposer>>(),
    command: jsonb("command").notNull().$type<Encoded<typeof UserControlCommand>>(),
    state: varchar("state", { length: 16 }).notNull().$type<"pending" | "accepted" | "rejected">(),
    changedAt: revision("changed_at").notNull(),
  },
  (table) => [primaryKey({ columns: [table.accountId, table.requestId] })],
);

export const relayScImportGrants = pgTable.withRLS(
  "relay_sc_import_grants",
  {
    accountId: accountId(),
    importGrantId: varchar("import_grant_id", { length: 96 }).notNull(),
    environmentId: varchar("environment_id", { length: 191 }).notNull(),
    previewId: varchar("preview_id", { length: 96 }).notNull(),
    rootId: varchar("root_id", { length: 96 }).notNull(),
    sharedProjectId: varchar("shared_project_id", { length: 64 }).notNull(),
    selections: jsonb("selections")
      .notNull()
      .$type<ReadonlyArray<Encoded<typeof ImportSelection>>>(),
    generation: integer("generation").notNull(),
    state: varchar("state", { length: 16 })
      .notNull()
      .$type<"authorized" | "uploaded" | "revoked">(),
    changedAt: revision("changed_at").notNull(),
  },
  (table) => [primaryKey({ columns: [table.accountId, table.importGrantId] })],
);

export const relayScUsage = pgTable.withRLS("relay_sc_usage", {
  accountId: varchar("account_id", { length: 191 }).primaryKey(),
  storedBytes: bigint("stored_bytes", { mode: "number" }).notNull().default(0),
  limitBytes: bigint("limit_bytes", { mode: "number" }),
});
