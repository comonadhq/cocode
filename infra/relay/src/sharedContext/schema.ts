import type {
  AccountControlState,
  AgentProposer,
  DeletionScope,
  EntityRef,
  ImportSelection,
  InputOutcome,
  PassState,
  PublicationReceipt,
  ControlReceipt,
  RecordAuthor,
  RunState,
  SharedRecordBody,
  SourceOrigin,
  SourceUnitManifest,
  UserControlCommand,
} from "@cocode/contracts/sharedContext";
import { RecordRef, SharedProjectId } from "@cocode/contracts/sharedContext";
import * as Schema from "effect/Schema";
import {
  bigint,
  boolean,
  bytea,
  check,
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
import { sql } from "drizzle-orm";

type Encoded<S extends { readonly Encoded: unknown }> = S["Encoded"];

const accountId = () =>
  varchar("account_id", { length: 191 })
    .notNull()
    .references(() => relayScAccountHeads.accountId);
const revision = (name: string) => bigint(name, { mode: "number" });

export const ClaimPlanRef = Schema.Struct({
  sharedProjectId: SharedProjectId,
  accepted: Schema.NullOr(RecordRef),
});

export const relayScAccountHeads = pgTable.withRLS(
  "relay_sc_account_heads",
  {
    accountId: varchar("account_id", { length: 191 }).primaryKey(),
    revision: revision("revision").notNull().default(0),
    headChangeId: varchar("head_change_id", { length: 64 }),
    epoch: integer("epoch").notNull().default(1),
    logFloor: revision("log_floor").notNull().default(0),
    recoveryHold: varchar("recovery_hold", { length: 64 }).$type<
      "restore-epoch-unverified" | "deletion-state-unverified"
    >(),
    enabledAt: varchar("enabled_at", { length: 64 }).notNull(),
    updatedAt: varchar("updated_at", { length: 64 }).notNull(),
  },
  (table) => [
    check("relay_sc_head_revision_nonnegative", sql`${table.revision} >= 0`),
    check("relay_sc_head_epoch_positive", sql`${table.epoch} > 0`),
    check(
      "relay_sc_head_floor_valid",
      sql`${table.logFloor} >= 0 AND ${table.logFloor} <= ${table.revision}`,
    ),
  ],
);

export const relayScAccountControls = pgTable.withRLS("relay_sc_account_controls", {
  accountId: varchar("account_id", { length: 191 }).primaryKey(),
  controls: jsonb("controls").notNull().$type<Encoded<typeof AccountControlState>>(),
  lastCaptureDisabledAt: revision("last_capture_disabled_at"),
  lastNightlyDueKey: varchar("last_nightly_due_key", { length: 96 }),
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
    check("relay_sc_link_generation_positive", sql`${table.generation} > 0`),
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
    state: varchar("state", { length: 16 }).notNull().$type<"staging" | "published" | "deleted">(),
    byteLength: bigint("byte_length", { mode: "number" }).notNull(),
    publishedAt: revision("published_at"),
    publishedTime: timestamp("published_time", { withTimezone: true, mode: "string" })
      .notNull()
      .defaultNow(),
    deletedAt: revision("deleted_at"),
  },
  (table) => [
    primaryKey({ columns: [table.accountId, table.sourceUnitId] }),
    check(
      "relay_sc_source_range_valid",
      sql`${table.rangeFirst} >= 0 AND ${table.rangeLast} >= ${table.rangeFirst}`,
    ),
    check("relay_sc_source_size_nonnegative", sql`${table.byteLength} >= 0`),
    index("idx_relay_sc_sources_stream").on(table.accountId, table.streamKey, table.rangeFirst),
    index("idx_relay_sc_sources_published_time")
      .on(table.accountId, table.publishedTime)
      .where(sql`${table.state} = 'published'`),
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
    credentialId: varchar("credential_id", { length: 64 }).notNull(),
    stagedAt: timestamp("staged_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.accountId, table.sourceUnitId, table.chunkIndex] }),
    check("relay_sc_chunk_index_nonnegative", sql`${table.chunkIndex} >= 0`),
    check("relay_sc_chunk_size_bounded", sql`octet_length(${table.body}) <= 262144`),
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
    body: jsonb("body").$type<Encoded<typeof SharedRecordBody>>(),
    author: jsonb("author").notNull().$type<Encoded<typeof RecordAuthor>>(),
    claimFingerprint: varchar("claim_fingerprint", { length: 64 }),
    state: varchar("state", { length: 16 }).notNull().$type<"active" | "superseded" | "deleted">(),
    changedAt: revision("changed_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.accountId, table.recordId] }),
    check(
      "relay_sc_record_body_state",
      sql`(${table.state} = 'deleted' AND ${table.body} IS NULL) OR (${table.state} IN ('active', 'superseded') AND ${table.body} IS NOT NULL AND ${table.body}->>'_tag' = ${table.kind})`,
    ),
    index("idx_relay_sc_records_project_kind").on(
      table.accountId,
      table.sharedProjectId,
      table.kind,
    ),
    index("idx_relay_sc_records_fingerprint")
      .on(table.accountId, table.claimFingerprint)
      .where(sql`${table.state} = 'active'`),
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
    recordRevision: integer("record_revision").notNull(),
    unitIds: jsonb("unit_ids").notNull().$type<ReadonlyArray<string>>(),
    claimFingerprint: varchar("claim_fingerprint", { length: 64 }).notNull(),
    state: varchar("state", { length: 16 }).notNull().$type<"active" | "reversed">(),
    changedAt: revision("changed_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.accountId, table.suppressionId] }),
    index("idx_relay_sc_suppressions_active_units")
      .using("gin", table.unitIds.op("jsonb_path_ops"))
      .where(sql`${table.state} = 'active'`),
  ],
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
    changeId: varchar("change_id", { length: 64 }).notNull(),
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
    claimCredentialId: varchar("claim_credential_id", { length: 64 }),
    claimEpoch: integer("claim_epoch").notNull().default(0),
    claimPlanRefs: jsonb("claim_plan_refs")
      .notNull()
      .default([])
      .$type<ReadonlyArray<Encoded<typeof ClaimPlanRef>>>(),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true, mode: "string" }),
    joinedRequests: integer("joined_requests").notNull().default(0),
    changedAt: revision("changed_at").notNull(),
    requestedAt: varchar("requested_at", { length: 64 }),
    passId: varchar("pass_id", { length: 96 }),
    startedAt: timestamp("started_at", { withTimezone: true, mode: "string" }),
  },
  (table) => [
    primaryKey({ columns: [table.accountId, table.runId] }),
    uniqueIndex("idx_relay_sc_runs_due").on(table.accountId, table.purpose, table.dueKey),
    index("idx_relay_sc_runs_pass").on(table.accountId, table.passId),
    index("idx_relay_sc_runs_started").on(table.accountId, table.startedAt),
    index("idx_relay_sc_runs_open")
      .on(table.accountId)
      .where(sql`${table.state}->>'_tag' IN ('pending', 'claimed')`),
  ],
);

export const relayScPasses = pgTable.withRLS(
  "relay_sc_passes",
  {
    accountId: accountId(),
    passId: varchar("pass_id", { length: 96 }).notNull(),
    purpose: varchar("purpose", { length: 32 }).notNull().$type<"day-dream">(),
    dueKey: varchar("due_key", { length: 96 }).notNull(),
    nightKey: varchar("night_key", { length: 96 }).notNull(),
    windowFrom: timestamp("window_from", { withTimezone: true, mode: "string" }).notNull(),
    windowTo: timestamp("window_to", { withTimezone: true, mode: "string" }).notNull(),
    total: integer("total").notNull(),
    state: jsonb("state").notNull().$type<Encoded<typeof PassState>>(),
    joinedRequests: integer("joined_requests").notNull().default(0),
    requestedAt: varchar("requested_at", { length: 64 }).notNull(),
    changedAt: revision("changed_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.accountId, table.passId] }),
    uniqueIndex("idx_relay_sc_passes_due").on(table.accountId, table.purpose, table.dueKey),
    index("idx_relay_sc_passes_night").on(table.accountId, table.nightKey),
    uniqueIndex("idx_relay_sc_passes_running")
      .on(table.accountId)
      .where(sql`${table.state}->>'_tag' = 'running'`),
    check("relay_sc_pass_total_nonnegative", sql`${table.total} >= 0`),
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
    outcomeReason: text("outcome_reason").$type<NonNullable<InputOutcome["reason"]>>(),
    outcomeDetail: varchar("outcome_detail", { length: 16 }).$type<
      NonNullable<InputOutcome["detail"]>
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
    bindingId: varchar("binding_id", { length: 64 }).notNull(),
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

export const relayScEnvironmentSync = pgTable.withRLS(
  "relay_sc_environment_sync",
  {
    accountId: varchar("account_id", { length: 191 }).notNull(),
    environmentId: varchar("environment_id", { length: 191 }).notNull(),
    bindingId: varchar("binding_id", { length: 64 }).notNull(),
    epoch: integer("epoch").notNull(),
    revision: revision("revision").notNull(),
    receivedAt: varchar("received_at", { length: 64 }).notNull(),
  },
  (table) => [primaryKey({ columns: [table.accountId, table.environmentId] })],
);

export const relayScUsage = pgTable.withRLS(
  "relay_sc_usage",
  {
    accountId: varchar("account_id", { length: 191 }).primaryKey(),
    storedBytes: bigint("stored_bytes", { mode: "number" }).notNull().default(0),
    stagedBytes: bigint("staged_bytes", { mode: "number" }).notNull().default(0),
    limitBytes: bigint("limit_bytes", { mode: "number" }),
  },
  (table) => [
    check(
      "relay_sc_usage_nonnegative",
      sql`${table.storedBytes} >= 0 AND ${table.stagedBytes} >= 0`,
    ),
    check("relay_sc_limit_positive", sql`${table.limitBytes} IS NULL OR ${table.limitBytes} > 0`),
  ],
);
