import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { PGlite } from "@electric-sql/pglite";
import { getTableName, is } from "drizzle-orm";
import { PgTable, getTableConfig } from "drizzle-orm/pg-core";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as RelayDb from "../db.ts";
import * as PgliteRelayDb from "./pgliteRelayDb.testkit.ts";
import * as RelaySchema from "./schema.ts";

const decodeTables = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      tablename: Schema.String,
      rowsecurity: Schema.Boolean,
      forcerowsecurity: Schema.Boolean,
    }),
  ),
);
const decodeCount = Schema.decodeUnknownEffect(
  Schema.Tuple([Schema.Struct({ count: Schema.Number })]),
);
const decodeTableNames = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ relname: Schema.String })),
);
const decodeRetiredRows = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({ accountId: Schema.String, profile: Schema.Unknown, state: Schema.Unknown }),
  ),
);
const decodeRows = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Record(Schema.String, Schema.Unknown)),
);
const decodeLocks = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ relname: Schema.String, mode: Schema.String })),
);
const PASS_MIGRATIONS = [
  "20261116090000_day_dream_passes",
  "20261116090100_day_dream_passes_backfill",
];
const S1_BOUNDED_READS_MIGRATION = "20261130120000_shared_context_bounded_reads";

const utf16KeyBytes = (value: string): Uint8Array => {
  const bytes: number[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const unit = value.charCodeAt(index);
    if (unit < 0x80) bytes.push(unit);
    else if (unit < 0x800) bytes.push(0xc0 + (unit >> 6), 0x80 + (unit & 0x3f));
    else bytes.push(0xe0 + (unit >> 12), 0x80 + ((unit >> 6) & 0x3f), 0x80 + (unit & 0x3f));
  }
  return Uint8Array.from(bytes);
};

const toHex = (bytes: Uint8Array): string =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

const decodeHexRows = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      value: Schema.String,
      utf16Hex: Schema.String,
      jsonHex: Schema.String,
    }),
  ),
);

const decodeValidIndexes = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ name: Schema.String, valid: Schema.Boolean })),
);

const decodeFunctionNames = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ proname: Schema.String })),
);

const decodeKeyArrays = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ id: Schema.String, keys: Schema.Array(Schema.String) })),
);

const S1_EXPECTED_FUNCTIONS = [
  "sc_account_json_keys",
  "sc_code_unit_key",
  "sc_json_id_key",
  "sc_text_digest",
  "sc_utf16_key",
];

const S1_EXPECTED_INDEXES = [
  "idx_relay_sc_control_requests_pending",
  "idx_relay_sc_deletions_recent",
  "idx_relay_sc_deletions_source_units",
  "idx_relay_sc_deletions_target",
  "idx_relay_sc_import_grants_environment",
  "idx_relay_sc_import_grants_preview",
  "idx_relay_sc_passes_overview",
  "idx_relay_sc_records_active_kind",
  "idx_relay_sc_records_correction_target",
  "idx_relay_sc_records_review_contests",
  "idx_relay_sc_records_snapshot_covers",
  "idx_relay_sc_records_snapshot_plan",
  "idx_relay_sc_records_snapshot_topic",
  "idx_relay_sc_records_snapshot_topic_overflow",
  "idx_relay_sc_runs_overview",
  "idx_relay_sc_shared_projects_active",
  "idx_relay_sc_snap_deletions",
  "idx_relay_sc_snap_grants",
  "idx_relay_sc_snap_links",
  "idx_relay_sc_snap_projects",
  "idx_relay_sc_snap_records",
  "idx_relay_sc_snap_requests",
  "idx_relay_sc_snap_runs",
  "idx_relay_sc_snap_sources",
  "idx_relay_sc_snap_suppressions",
  "idx_relay_sc_sources_capture_thread",
  "idx_relay_sc_sources_copied_records",
  "idx_relay_sc_sources_copied_units",
  "idx_relay_sc_sources_fragment",
  "idx_relay_sc_sources_import_grant",
  "idx_relay_sc_sources_project",
  "idx_relay_sc_sources_staging_environment",
  "idx_relay_sc_sources_topic",
  "idx_relay_sc_sources_topic_overflow",
  "idx_relay_sc_staged_chunks_environment",
  "idx_relay_sc_suppressions_account_units",
  "idx_relay_sc_suppressions_active_fingerprint",
  "idx_relay_sc_suppressions_recent",
  "idx_relay_sc_suppressions_record",
  "idx_relay_sc_unit_tombstones_range",
];

describe("relay migrations", () => {
  it.effect(
    "[control:relay-all-tables-rls] apply in name order with RLS enabled and zero policies on every relay table",
    () =>
      Effect.gen(function* () {
        const db = yield* RelayDb.RelayDb;
        const tables = yield* db.$client
          .unsafe(
            `select c.relname as tablename, c.relrowsecurity as rowsecurity, c.relforcerowsecurity as forcerowsecurity
             from pg_class c
             join pg_namespace n on n.oid = c.relnamespace
             where n.nspname = 'public' and c.relkind = 'r'
             order by c.relname`,
          )
          .pipe(Effect.flatMap(decodeTables));
        const policies = yield* db.$client
          .unsafe("select count(*)::int as count from pg_policies")
          .pipe(Effect.flatMap(decodeCount));

        const expectedTables = Object.values(RelaySchema)
          .filter((value) => is(value, PgTable))
          .map((table) => getTableName(table))
          .toSorted();

        expect(tables.map((table) => table.tablename)).toEqual(expectedTables);
        expect(tables.filter((table) => table.rowsecurity).map((table) => table.tablename)).toEqual(
          expectedTables,
        );
        expect(tables.filter((table) => table.forcerowsecurity)).toEqual([]);
        expect(policies).toEqual([{ count: 0 }]);
      }).pipe(Effect.provide(PgliteRelayDb.layerMigrated)),
  );

  it.effect(
    "[control:sc-migration-additive] adds the listed tables and indexes without rewriting storage, accepts old Worker writes, and backfills the publish time",
    () =>
      Effect.gen(function* () {
        const db = yield* RelayDb.RelayDb;
        const tableNames = (statement: string) =>
          db.$client.unsafe(statement).pipe(Effect.flatMap(decodeTableNames));
        const rows = (statement: string) =>
          db.$client.unsafe(statement).pipe(Effect.flatMap(decodeRows));
        expect({
          added: yield* tableNames(
            `select c.relname from pg_class c
             where c.relnamespace = 'public'::regnamespace and c.relkind = 'r'
               and c.relname <> 'sc_tables_before'
               and not exists (select 1 from sc_tables_before b where b.relname = c.relname)
             order by c.relname`,
          ),
          addedIndexes: yield* rows(
            `select i.indexname as "name", i.indexdef as "definition" from pg_indexes i
             where i.schemaname = 'public'
               and not exists (select 1 from sc_tables_before b where b.relname = i.indexname)
             order by i.indexname`,
          ),
          rewritten: yield* tableNames(
            `select b.relname from sc_tables_before b
             join pg_class c on c.relname = b.relname and c.relnamespace = 'public'::regnamespace
             where c.relfilenode <> b.relfilenode
             order by b.relname`,
          ),
          publishedTimes: yield* rows(
            `select account_id as "accountId", source_unit_id as "sourceUnitId",
               to_char(published_time AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as "publishedTime"
             from relay_sc_sources order by account_id, source_unit_id`,
          ),
          oldWorkerWrites: yield* rows(
            `with source as (
               insert into relay_sc_sources (account_id, source_unit_id, shared_project_id, stream_key,
                 range_first, range_last, origin, manifest, state, byte_length)
               values ('account-a', 'unit-2', 'project-1', 'stream-1', 2, 2, '{}', '{}', 'staging', 2)
               returning published_time = now() as "publishedTimeDefaulted"
             ), run as (
               insert into relay_sc_runs (account_id, run_id, purpose, due_key, state, changed_at)
               values ('account-a', 'run-1', 'day-dream', 'manual:1', '{"_tag":"pending","reason":"routine-disabled"}', 2)
               returning pass_id as "passId", started_at as "startedAt"
             ), input as (
               insert into relay_sc_run_inputs (account_id, run_id, source_unit_id)
               values ('account-a', 'run-1', 'unit-1')
               returning outcome_detail as "outcomeDetail"
             )
             select * from source, run, input`,
          ),
        }).toEqual({
          added: [
            { relname: "relay_host_requests" },
            { relname: "relay_sc_batch_receipts" },
            { relname: "relay_sc_environment_sync" },
            { relname: "relay_sc_passes" },
            { relname: "relay_sc_thread_capture_policies" },
          ],
          addedIndexes: [
            {
              name: "idx_relay_host_requests_active_key",
              definition:
                "CREATE UNIQUE INDEX idx_relay_host_requests_active_key ON public.relay_host_requests USING btree (environment_id, host_key_thumbprint) WHERE ((status)::text = ANY ((ARRAY['pending'::character varying, 'approved'::character varying])::text[]))",
            },
            {
              name: "idx_relay_host_requests_address",
              definition:
                "CREATE INDEX idx_relay_host_requests_address ON public.relay_host_requests USING btree (address_digest, created_at)",
            },
            {
              name: "idx_relay_host_requests_approver",
              definition:
                "CREATE INDEX idx_relay_host_requests_approver ON public.relay_host_requests USING btree (approver_user_id) WHERE ((status)::text = 'approved'::text)",
            },
            {
              name: "idx_relay_host_requests_expires",
              definition:
                "CREATE INDEX idx_relay_host_requests_expires ON public.relay_host_requests USING btree (expires_at)",
            },
            {
              name: "idx_relay_sc_control_requests_pending",
              definition:
                "CREATE INDEX idx_relay_sc_control_requests_pending ON public.relay_sc_control_requests USING btree (account_id, changed_at, request_id) WHERE ((state)::text = 'pending'::text)",
            },
            {
              name: "idx_relay_sc_deletions_recent",
              definition:
                "CREATE INDEX idx_relay_sc_deletions_recent ON public.relay_sc_deletions USING btree (account_id, changed_at DESC, deletion_id)",
            },
            {
              name: "idx_relay_sc_deletions_source_units",
              definition:
                "CREATE INDEX idx_relay_sc_deletions_source_units ON public.relay_sc_deletions USING gin (sc_account_json_keys((account_id)::text, (scope -> 'sourceUnitIds'::text), NULL::text)) WITH (fastupdate=off) WHERE ((scope ->> '_tag'::text) = 'source-units'::text)",
            },
            {
              name: "idx_relay_sc_deletions_target",
              definition:
                "CREATE INDEX idx_relay_sc_deletions_target ON public.relay_sc_deletions USING btree (account_id, ((scope ->> '_tag'::text)), sc_text_digest(COALESCE((scope ->> 'sharedProjectId'::text), (scope ->> 'threadId'::text), (scope ->> 'recordId'::text), ''::text)), changed_at DESC)",
            },
            {
              name: "idx_relay_sc_import_grants_environment",
              definition:
                "CREATE INDEX idx_relay_sc_import_grants_environment ON public.relay_sc_import_grants USING btree (account_id, environment_id, import_grant_id)",
            },
            {
              name: "idx_relay_sc_import_grants_preview",
              definition:
                "CREATE INDEX idx_relay_sc_import_grants_preview ON public.relay_sc_import_grants USING btree (account_id, environment_id, preview_id, import_grant_id)",
            },
            {
              name: "idx_relay_sc_passes_due",
              definition:
                "CREATE UNIQUE INDEX idx_relay_sc_passes_due ON public.relay_sc_passes USING btree (account_id, purpose, due_key)",
            },
            {
              name: "idx_relay_sc_passes_night",
              definition:
                "CREATE INDEX idx_relay_sc_passes_night ON public.relay_sc_passes USING btree (account_id, night_key)",
            },
            {
              name: "idx_relay_sc_passes_overview",
              definition:
                "CREATE INDEX idx_relay_sc_passes_overview ON public.relay_sc_passes USING btree (account_id, requested_at DESC, pass_id)",
            },
            {
              name: "idx_relay_sc_passes_running",
              definition:
                "CREATE UNIQUE INDEX idx_relay_sc_passes_running ON public.relay_sc_passes USING btree (account_id) WHERE ((state ->> '_tag'::text) = 'running'::text)",
            },
            {
              name: "idx_relay_sc_records_active_kind",
              definition:
                "CREATE INDEX idx_relay_sc_records_active_kind ON public.relay_sc_records USING btree (account_id, kind, record_id) WHERE ((state)::text = 'active'::text)",
            },
            {
              name: "idx_relay_sc_records_correction_target",
              definition:
                "CREATE INDEX idx_relay_sc_records_correction_target ON public.relay_sc_records USING btree (account_id, ((body ->> 'supersedes'::text))) WHERE (((kind)::text = 'correction'::text) AND ((state)::text = 'active'::text))",
            },
            {
              name: "idx_relay_sc_records_fingerprint",
              definition:
                "CREATE INDEX idx_relay_sc_records_fingerprint ON public.relay_sc_records USING btree (account_id, claim_fingerprint) WHERE ((state)::text = 'active'::text)",
            },
            {
              name: "idx_relay_sc_records_review_contests",
              definition:
                "CREATE INDEX idx_relay_sc_records_review_contests ON public.relay_sc_records USING btree (account_id, (((body -> 'contests'::text) ->> 'recordId'::text)), record_id) WHERE (((kind)::text = 'review-item'::text) AND ((state)::text = 'active'::text))",
            },
            {
              name: "idx_relay_sc_records_snapshot_covers",
              definition:
                "CREATE INDEX idx_relay_sc_records_snapshot_covers ON public.relay_sc_records USING gin (sc_account_json_keys((account_id)::text, (body -> 'covers'::text), 'streamKey'::text)) WITH (fastupdate=off) WHERE (((kind)::text = 'working-snapshot'::text) AND (body IS NOT NULL))",
            },
            {
              name: "idx_relay_sc_records_snapshot_plan",
              definition:
                "CREATE INDEX idx_relay_sc_records_snapshot_plan ON public.relay_sc_records USING btree (account_id, (((body -> 'acceptedPlan'::text) ->> 'recordId'::text)), record_id) WHERE (((kind)::text = 'working-snapshot'::text) AND (body IS NOT NULL))",
            },
            {
              name: "idx_relay_sc_records_snapshot_topic",
              definition:
                "CREATE INDEX idx_relay_sc_records_snapshot_topic ON public.relay_sc_records USING btree (account_id, shared_project_id, sc_utf16_key(((body -> 'workScope'::text) ->> 'workScopeId'::text)), changed_at DESC, record_id) WHERE (((kind)::text = 'working-snapshot'::text) AND ((state)::text = 'active'::text) AND (octet_length(((body -> 'workScope'::text) ->> 'workScopeId'::text)) <= 512))",
            },
            {
              name: "idx_relay_sc_records_snapshot_topic_overflow",
              definition:
                "CREATE INDEX idx_relay_sc_records_snapshot_topic_overflow ON public.relay_sc_records USING btree (account_id, shared_project_id, changed_at DESC, record_id) WHERE (((kind)::text = 'working-snapshot'::text) AND ((state)::text = 'active'::text) AND (octet_length(((body -> 'workScope'::text) ->> 'workScopeId'::text)) > 512))",
            },
            {
              name: "idx_relay_sc_runs_open",
              definition:
                "CREATE INDEX idx_relay_sc_runs_open ON public.relay_sc_runs USING btree (account_id) WHERE ((state ->> '_tag'::text) = ANY (ARRAY['pending'::text, 'claimed'::text]))",
            },
            {
              name: "idx_relay_sc_runs_overview",
              definition:
                "CREATE INDEX idx_relay_sc_runs_overview ON public.relay_sc_runs USING btree (account_id, requested_at DESC NULLS LAST, changed_at DESC, run_id, pass_id) WHERE ((pass_id IS NULL) OR ((state ->> '_tag'::text) IS DISTINCT FROM 'pending'::text))",
            },
            {
              name: "idx_relay_sc_runs_pass",
              definition:
                "CREATE INDEX idx_relay_sc_runs_pass ON public.relay_sc_runs USING btree (account_id, pass_id)",
            },
            {
              name: "idx_relay_sc_runs_started",
              definition:
                "CREATE INDEX idx_relay_sc_runs_started ON public.relay_sc_runs USING btree (account_id, started_at)",
            },
            {
              name: "idx_relay_sc_shared_projects_active",
              definition:
                "CREATE INDEX idx_relay_sc_shared_projects_active ON public.relay_sc_shared_projects USING btree (account_id, shared_project_id) WHERE (deleted_at IS NULL)",
            },
            {
              name: "idx_relay_sc_snap_deletions",
              definition:
                "CREATE INDEX idx_relay_sc_snap_deletions ON public.relay_sc_deletions USING btree (account_id, sc_json_id_key((deletion_id)::text))",
            },
            {
              name: "idx_relay_sc_snap_grants",
              definition:
                "CREATE INDEX idx_relay_sc_snap_grants ON public.relay_sc_import_grants USING btree (account_id, sc_json_id_key((import_grant_id)::text))",
            },
            {
              name: "idx_relay_sc_snap_links",
              definition:
                "CREATE INDEX idx_relay_sc_snap_links ON public.relay_sc_project_links USING btree (sc_text_digest((account_id)::text), sc_json_id_key((environment_id)::text), sc_json_id_key((local_project_id)::text))",
            },
            {
              name: "idx_relay_sc_snap_projects",
              definition:
                "CREATE INDEX idx_relay_sc_snap_projects ON public.relay_sc_shared_projects USING btree (account_id, sc_json_id_key((shared_project_id)::text))",
            },
            {
              name: "idx_relay_sc_snap_records",
              definition:
                "CREATE INDEX idx_relay_sc_snap_records ON public.relay_sc_records USING btree (account_id, sc_json_id_key((record_id)::text))",
            },
            {
              name: "idx_relay_sc_snap_requests",
              definition:
                "CREATE INDEX idx_relay_sc_snap_requests ON public.relay_sc_control_requests USING btree (account_id, sc_json_id_key((request_id)::text))",
            },
            {
              name: "idx_relay_sc_snap_runs",
              definition:
                "CREATE INDEX idx_relay_sc_snap_runs ON public.relay_sc_runs USING btree (account_id, sc_json_id_key((run_id)::text))",
            },
            {
              name: "idx_relay_sc_snap_sources",
              definition:
                "CREATE INDEX idx_relay_sc_snap_sources ON public.relay_sc_sources USING btree (account_id, sc_json_id_key((source_unit_id)::text)) WHERE ((state)::text <> 'staging'::text)",
            },
            {
              name: "idx_relay_sc_snap_suppressions",
              definition:
                "CREATE INDEX idx_relay_sc_snap_suppressions ON public.relay_sc_suppressions USING btree (account_id, sc_json_id_key((suppression_id)::text))",
            },
            {
              name: "idx_relay_sc_sources_capture_thread",
              definition:
                "CREATE INDEX idx_relay_sc_sources_capture_thread ON public.relay_sc_sources USING btree (account_id, ((origin ->> 'environmentId'::text)), sc_text_digest((origin ->> 'threadId'::text)), range_first, source_unit_id) WHERE (((origin ->> '_tag'::text) = 'capture'::text) AND ((state)::text <> 'deleted'::text))",
            },
            {
              name: "idx_relay_sc_sources_copied_records",
              definition:
                "CREATE INDEX idx_relay_sc_sources_copied_records ON public.relay_sc_sources USING gin (sc_account_json_keys((account_id)::text, (manifest -> 'copiedFrom'::text), 'recordId'::text)) WITH (fastupdate=off) WHERE (manifest ? 'copiedFrom'::text)",
            },
            {
              name: "idx_relay_sc_sources_copied_units",
              definition:
                "CREATE INDEX idx_relay_sc_sources_copied_units ON public.relay_sc_sources USING gin (sc_account_json_keys((account_id)::text, (manifest -> 'copiedSources'::text), 'sourceUnitId'::text)) WITH (fastupdate=off) WHERE (manifest ? 'copiedSources'::text)",
            },
            {
              name: "idx_relay_sc_sources_fragment",
              definition:
                "CREATE INDEX idx_relay_sc_sources_fragment ON public.relay_sc_sources USING btree (account_id, shared_project_id, stream_key, (((manifest -> 'fragment'::text) ->> 'group'::text)), source_unit_id) WHERE (manifest ? 'fragment'::text)",
            },
            {
              name: "idx_relay_sc_sources_import_grant",
              definition:
                "CREATE INDEX idx_relay_sc_sources_import_grant ON public.relay_sc_sources USING btree (account_id, ((origin ->> 'importGrantId'::text))) WHERE ((origin ->> '_tag'::text) = 'import'::text)",
            },
            {
              name: "idx_relay_sc_sources_project",
              definition:
                "CREATE INDEX idx_relay_sc_sources_project ON public.relay_sc_sources USING btree (account_id, shared_project_id, source_unit_id) WHERE ((state)::text <> 'deleted'::text)",
            },
            {
              name: "idx_relay_sc_sources_published_time",
              definition:
                "CREATE INDEX idx_relay_sc_sources_published_time ON public.relay_sc_sources USING btree (account_id, published_time) WHERE ((state)::text = 'published'::text)",
            },
            {
              name: "idx_relay_sc_sources_staging_environment",
              definition:
                "CREATE INDEX idx_relay_sc_sources_staging_environment ON public.relay_sc_sources USING btree (account_id, ((origin ->> 'environmentId'::text))) WHERE ((state)::text = 'staging'::text)",
            },
            {
              name: "idx_relay_sc_sources_topic",
              definition:
                "CREATE INDEX idx_relay_sc_sources_topic ON public.relay_sc_sources USING btree (account_id, shared_project_id, sc_utf16_key(((manifest -> 'workScope'::text) ->> 'workScopeId'::text)), published_at DESC, source_unit_id) WHERE (((state)::text = 'published'::text) AND ((origin ->> '_tag'::text) = 'capture'::text) AND (manifest ? 'workScope'::text) AND ((manifest ->> 'sourceClass'::text) <> ALL (ARRAY['runtime-guidance'::text, 'echo'::text, 'unknown'::text])) AND (COALESCE((manifest -> 'copiedFrom'::text), '[]'::jsonb) = '[]'::jsonb) AND (COALESCE((manifest -> 'copiedSources'::text), '[]'::jsonb) = '[]'::jsonb) AND (octet_length(((manifest -> 'workScope'::text) ->> 'workScopeId'::text)) <= 512))",
            },
            {
              name: "idx_relay_sc_sources_topic_overflow",
              definition:
                "CREATE INDEX idx_relay_sc_sources_topic_overflow ON public.relay_sc_sources USING btree (account_id, shared_project_id, published_at DESC, source_unit_id) WHERE (((state)::text = 'published'::text) AND ((origin ->> '_tag'::text) = 'capture'::text) AND (manifest ? 'workScope'::text) AND ((manifest ->> 'sourceClass'::text) <> ALL (ARRAY['runtime-guidance'::text, 'echo'::text, 'unknown'::text])) AND (COALESCE((manifest -> 'copiedFrom'::text), '[]'::jsonb) = '[]'::jsonb) AND (COALESCE((manifest -> 'copiedSources'::text), '[]'::jsonb) = '[]'::jsonb) AND (octet_length(((manifest -> 'workScope'::text) ->> 'workScopeId'::text)) > 512))",
            },
            {
              name: "idx_relay_sc_staged_chunks_environment",
              definition:
                "CREATE INDEX idx_relay_sc_staged_chunks_environment ON public.relay_sc_staged_chunks USING btree (account_id, environment_id, staged_at)",
            },
            {
              name: "idx_relay_sc_suppressions_account_units",
              definition:
                "CREATE INDEX idx_relay_sc_suppressions_account_units ON public.relay_sc_suppressions USING gin (sc_account_json_keys((account_id)::text, unit_ids, NULL::text)) WITH (fastupdate=off) WHERE ((state)::text = 'active'::text)",
            },
            {
              name: "idx_relay_sc_suppressions_active_fingerprint",
              definition:
                "CREATE INDEX idx_relay_sc_suppressions_active_fingerprint ON public.relay_sc_suppressions USING btree (account_id, claim_fingerprint) WHERE ((state)::text = 'active'::text)",
            },
            {
              name: "idx_relay_sc_suppressions_active_units",
              definition:
                "CREATE INDEX idx_relay_sc_suppressions_active_units ON public.relay_sc_suppressions USING gin (unit_ids jsonb_path_ops) WHERE ((state)::text = 'active'::text)",
            },
            {
              name: "idx_relay_sc_suppressions_recent",
              definition:
                "CREATE INDEX idx_relay_sc_suppressions_recent ON public.relay_sc_suppressions USING btree (account_id, changed_at DESC, suppression_id)",
            },
            {
              name: "idx_relay_sc_suppressions_record",
              definition:
                "CREATE INDEX idx_relay_sc_suppressions_record ON public.relay_sc_suppressions USING btree (account_id, record_id, record_revision, suppression_id) WHERE ((state)::text = 'active'::text)",
            },
            {
              name: "idx_relay_sc_thread_capture_policies_env_recent",
              definition:
                "CREATE INDEX idx_relay_sc_thread_capture_policies_env_recent ON public.relay_sc_thread_capture_policies USING btree (account_id, environment_id, excluded, changed_at DESC, thread_key)",
            },
            {
              name: "idx_relay_sc_thread_capture_policies_excluded",
              definition:
                "CREATE INDEX idx_relay_sc_thread_capture_policies_excluded ON public.relay_sc_thread_capture_policies USING btree (account_id, changed_at DESC, environment_id, thread_key) WHERE excluded",
            },
            {
              name: "idx_relay_sc_unit_tombstones_range",
              definition:
                "CREATE INDEX idx_relay_sc_unit_tombstones_range ON public.relay_sc_unit_tombstones USING btree (account_id, stream_key, range_last, range_first, import_generation_floor)",
            },
            {
              name: "relay_host_requests_pkey",
              definition:
                "CREATE UNIQUE INDEX relay_host_requests_pkey ON public.relay_host_requests USING btree (request_id)",
            },
            {
              name: "relay_sc_batch_receipts_pkey",
              definition:
                "CREATE UNIQUE INDEX relay_sc_batch_receipts_pkey ON public.relay_sc_batch_receipts USING btree (account_id, idempotency_key)",
            },
            {
              name: "relay_sc_environment_sync_pkey",
              definition:
                "CREATE UNIQUE INDEX relay_sc_environment_sync_pkey ON public.relay_sc_environment_sync USING btree (account_id, environment_id)",
            },
            {
              name: "relay_sc_passes_pkey",
              definition:
                "CREATE UNIQUE INDEX relay_sc_passes_pkey ON public.relay_sc_passes USING btree (account_id, pass_id)",
            },
            {
              name: "relay_sc_thread_capture_policies_pkey",
              definition:
                "CREATE UNIQUE INDEX relay_sc_thread_capture_policies_pkey ON public.relay_sc_thread_capture_policies USING btree (account_id, environment_id, thread_key)",
            },
          ],
          rewritten: [{ relname: "relay_delivery_attempts_pkey" }],
          publishedTimes: [
            {
              accountId: "account-a",
              sourceUnitId: "unit-1",
              publishedTime: "2026-11-01T10:05:00.000Z",
            },
            {
              accountId: "account-b",
              sourceUnitId: "unit-1",
              publishedTime: "2026-11-03T08:00:00.000Z",
            },
          ],
          oldWorkerWrites: [
            { publishedTimeDefaulted: true, passId: null, startedAt: null, outcomeDetail: null },
          ],
        });
      }).pipe(
        Effect.provide(
          PgliteRelayDb.layerMigratedWith({
            migration: "20261109200100_day_dream_run_requested_at",
            statements: [
              `INSERT INTO relay_sc_account_heads (account_id, enabled_at, updated_at) VALUES
                ('account-a', '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z'),
                ('account-b', '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z')`,
              `INSERT INTO relay_sc_sources (account_id, source_unit_id, shared_project_id, stream_key,
                 range_first, range_last, origin, manifest, state, byte_length, published_at) VALUES
                ('account-a', 'unit-1', 'project-1', 'stream-1', 0, 1, '{}', '{}', 'published', 4, 1),
                ('account-b', 'unit-1', 'project-1', 'stream-1', 0, 0, '{}', '{}', 'published', 2, 1)`,
              `INSERT INTO relay_sc_staged_chunks (account_id, source_unit_id, chunk_index, digest, body,
                 environment_id, credential_id, staged_at) VALUES
                ('account-a', 'unit-1', 0, 'd0', decode('0102', 'hex'), 'env-a', 'cred-a', '2026-11-01T10:00:00.000Z'),
                ('account-a', 'unit-1', 1, 'd1', decode('0304', 'hex'), 'env-a', 'cred-a', '2026-11-01T10:05:00.000Z'),
                ('account-b', 'unit-1', 0, 'd0', decode('0506', 'hex'), 'env-b', 'cred-b', '2026-11-03T08:00:00.000Z')`,
              `CREATE TABLE sc_tables_before AS
               SELECT relname, relfilenode FROM pg_class
               WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r', 'i')`,
            ],
          }),
        ),
      ),
  );

  it.effect(
    "[control:sc-pass-one-running] the database refuses a second running pass for one account, and accepts an ended pass beside it and a running pass of another account",
    () =>
      Effect.gen(function* () {
        const db = yield* RelayDb.RelayDb;
        const insertPass = (accountId: string, passId: string, state: string) =>
          db.$client.unsafe(
            `insert into relay_sc_passes (account_id, pass_id, purpose, due_key, night_key,
               window_from, window_to, total, state, requested_at, changed_at)
             values ($1, $2, 'day-dream', $2, 'UTC:2026-11-15', '2026-11-08T00:00:00Z',
               '2026-11-15T00:00:00Z', 0, $3, '2026-11-15T00:00:00.000Z', 1)`,
            [accountId, passId, state],
          );
        yield* db.$client.unsafe(
          `insert into relay_sc_account_heads (account_id, enabled_at, updated_at) values
             ('account-a', '2026-11-15T00:00:00.000Z', '2026-11-15T00:00:00.000Z'),
             ('account-b', '2026-11-15T00:00:00.000Z', '2026-11-15T00:00:00.000Z')`,
        );
        yield* insertPass("account-a", "running-a", '{"_tag":"running"}');
        yield* insertPass("account-a", "replaced-a", '{"_tag":"stopped","reason":"replaced"}');
        yield* insertPass("account-b", "running-b", '{"_tag":"running"}');
        const secondRunning = yield* insertPass(
          "account-a",
          "second-running-a",
          '{"_tag":"running"}',
        ).pipe(
          Effect.match({
            onSuccess: () => "accepted",
            onFailure: (error) =>
              error.reason._tag === "UniqueViolation" ? error.reason.constraint : error.reason._tag,
          }),
        );
        expect({
          secondRunning,
          passes: yield* db.$client
            .unsafe(
              `select account_id as "accountId", pass_id as "passId" from relay_sc_passes
               order by account_id, pass_id`,
            )
            .pipe(Effect.flatMap(decodeRows)),
        }).toEqual({
          secondRunning: "idx_relay_sc_passes_running",
          passes: [
            { accountId: "account-a", passId: "replaced-a" },
            { accountId: "account-a", passId: "running-a" },
            { accountId: "account-b", passId: "running-b" },
          ],
        });
      }).pipe(Effect.provide(PgliteRelayDb.layerMigrated)),
  );

  it.effect(
    "the day dream pass migrations hold the account heads lock that ledger writers take first before they lock an existing ledger table",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const directory = yield* path.fromFileUrl(
          new URL("../../migrations/postgres/", import.meta.url),
        );
        const pglite = yield* Effect.acquireRelease(
          Effect.promise(() => PGlite.create()),
          (database) => Effect.promise(() => database.close()),
        );
        const exec = (statement: string) => Effect.promise(() => pglite.exec(statement));
        const existingDataTables = Effect.promise(() =>
          pglite.query(
            `select relname from pg_class
             where relkind = 'r' and starts_with(relname, 'relay_sc_')
               and relname <> 'relay_sc_account_heads'`,
          ),
        ).pipe(
          Effect.flatMap((result) => decodeTableNames(result.rows)),
          Effect.map((rows) => new Set(rows.map((row) => row.relname))),
        );
        const heldLocks = Effect.promise(() =>
          pglite.query(
            `select c.relname, l.mode from pg_locks l join pg_class c on c.oid = l.relation
             where c.relkind = 'r' and starts_with(c.relname, 'relay_sc_')
             order by c.relname, l.mode`,
          ),
        ).pipe(Effect.flatMap((result) => decodeLocks(result.rows)));
        const folders = (yield* fs.readDirectory(directory)).toSorted();
        const passFolders = yield* Effect.forEach(folders, (folder) =>
          Effect.gen(function* () {
            const sql = yield* fs.readFileString(path.join(directory, folder, "migration.sql"));
            if (!PASS_MIGRATIONS.includes(folder)) return yield* exec(sql).pipe(Effect.as([]));
            const dataTables = yield* existingDataTables;
            yield* exec("BEGIN");
            const locksAfterEachStatement = yield* Effect.forEach(
              sql.split("--> statement-breakpoint").filter((part) => part.trim().length > 0),
              (statement) => exec(statement).pipe(Effect.andThen(heldLocks)),
            );
            yield* exec("COMMIT");
            const firstDataTableLock = locksAfterEachStatement.find((locks) =>
              locks.some((lock) => dataTables.has(lock.relname)),
            );
            return [
              {
                folder,
                headLocks: (firstDataTableLock ?? [])
                  .filter((lock) => lock.relname === "relay_sc_account_heads")
                  .map((lock) => lock.mode),
              },
            ];
          }),
        );

        expect(passFolders.flat()).toEqual([
          { folder: PASS_MIGRATIONS[0], headLocks: ["ShareRowExclusiveLock"] },
          { folder: PASS_MIGRATIONS[1], headLocks: ["ShareRowExclusiveLock"] },
        ]);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "[control:sc-rollout-retired-profile-rows] clear stored day dream profiles and retired pending reasons",
    () =>
      Effect.gen(function* () {
        const db = yield* RelayDb.RelayDb;
        const rows = yield* db.$client
          .unsafe(
            `select c.account_id as "accountId", c.controls -> 'routine' -> 'profile' as profile, r.state
             from relay_sc_account_controls c join relay_sc_runs r using (account_id)
             order by c.account_id`,
          )
          .pipe(Effect.flatMap(decodeRetiredRows));
        expect(rows).toEqual([
          {
            accountId: "account-disabled",
            profile: null,
            state: { _tag: "pending", reason: "routine-disabled" },
          },
          {
            accountId: "account-enabled",
            profile: null,
            state: { _tag: "pending", reason: "no-eligible-environment" },
          },
        ]);
      }).pipe(
        Effect.provide(
          PgliteRelayDb.layerMigratedWith({
            migration: "20261107213229_backfill_environment_credential_users",
            statements: [
              `INSERT INTO relay_sc_account_heads (account_id, enabled_at, updated_at) VALUES
                ('account-enabled', '2026-11-08T00:00:00.000Z', '2026-11-08T00:00:00.000Z'),
                ('account-disabled', '2026-11-08T00:00:00.000Z', '2026-11-08T00:00:00.000Z')`,
              `INSERT INTO relay_sc_account_controls (account_id, controls, changed_at) VALUES
                ('account-enabled', '{"routine":{"enabled":true,"schedule":{"localTime":"02:00","timeZone":"UTC"},"profile":{"driver":"codex","model":"old"},"changedAt":1}}', 1),
                ('account-disabled', '{"routine":{"enabled":false,"schedule":{"localTime":"02:00","timeZone":"UTC"},"changedAt":1}}', 1)`,
              `INSERT INTO relay_sc_runs (account_id, run_id, purpose, due_key, state, changed_at) VALUES
                ('account-enabled', 'run-enabled', 'day-dream', 'manual:1', '{"_tag":"pending","reason":"no-profile"}', 1),
                ('account-disabled', 'run-disabled', 'day-dream', 'manual:1', '{"_tag":"pending","reason":"unqualified-profile"}', 1)`,
            ],
          }),
        ),
      ),
  );

  it.effect(
    "[control:sco-s1-migration-recovery] S1 bounded-reads migration rolls back atomically on mid-transaction failure, then resumes cleanly with all functions and indexes valid and Drizzle-aligned",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const directory = yield* path.fromFileUrl(
          new URL("../../migrations/postgres/", import.meta.url),
        );
        const pglite = yield* Effect.acquireRelease(
          Effect.promise(() => PGlite.create()),
          (database) => Effect.promise(() => database.close()),
        );
        const exec = (statement: string) => Effect.promise(() => pglite.exec(statement));
        const folders = (yield* fs.readDirectory(directory)).toSorted();
        expect(folders).toContain(S1_BOUNDED_READS_MIGRATION);

        for (const folder of folders) {
          if (folder === S1_BOUNDED_READS_MIGRATION) break;
          const sqlText = yield* fs.readFileString(path.join(directory, folder, "migration.sql"));
          yield* exec(sqlText);
        }

        yield* exec(
          `INSERT INTO relay_sc_account_heads (account_id, enabled_at, updated_at)
           VALUES ('account-recover', '2026-11-30T00:00:00.000Z', '2026-11-30T00:00:00.000Z')`,
        );
        const wideThreadId = "t".repeat(4096);
        yield* Effect.promise(() =>
          pglite.query(
            `INSERT INTO relay_sc_deletions (account_id, deletion_id, scope, state, changed_at)
             VALUES ($1, $2, $3::jsonb, 'active-store-removed', 1)`,
            [
              "account-recover",
              "del-wide-thread",
              JSON.stringify({
                _tag: "thread-history",
                environmentId: "env-recover",
                threadId: wideThreadId,
                throughUnit: 2147483648,
              }),
            ],
          ),
        );

        const s1Sql = yield* fs.readFileString(
          path.join(directory, S1_BOUNDED_READS_MIGRATION, "migration.sql"),
        );
        const statements = s1Sql
          .split("--> statement-breakpoint")
          .map((part) => part.trim())
          .filter((part) => part.length > 0);
        expect(statements.length).toBeGreaterThan(10);

        const midPoint = Math.floor(statements.length / 2);
        yield* exec("BEGIN");
        for (let index = 0; index < midPoint; index += 1) {
          yield* exec(statements[index]!);
        }
        const injectedFailure = yield* Effect.tryPromise({
          try: () => pglite.exec("CREATE INDEX idx_broken ON nonexistent_table (id)"),
          catch: (cause) => String(cause),
        }).pipe(Effect.flip);
        expect(injectedFailure).toBeDefined();
        yield* exec("ROLLBACK");

        const functionsAfterRollback = yield* Effect.promise(() =>
          pglite.query(
            `SELECT proname FROM pg_proc
             WHERE pronamespace = 'public'::regnamespace AND starts_with(proname, 'sc_')
             ORDER BY proname`,
          ),
        ).pipe(Effect.flatMap((result) => decodeFunctionNames(result.rows)));
        const indexesAfterRollback = yield* Effect.promise(() =>
          pglite.query(
            `SELECT c.relname AS name, ix.indisvalid AS valid
             FROM pg_index ix
             JOIN pg_class c ON c.oid = ix.indexrelid
             WHERE c.relnamespace = 'public'::regnamespace
               AND c.relname = ANY($1::text[])
             ORDER BY c.relname`,
            [S1_EXPECTED_INDEXES],
          ),
        ).pipe(Effect.flatMap((result) => decodeValidIndexes(result.rows)));
        expect(functionsAfterRollback).toEqual([]);
        expect(indexesAfterRollback).toEqual([]);

        yield* exec("BEGIN");
        for (const statement of statements) {
          yield* exec(statement);
        }
        yield* exec("COMMIT");

        const functionsAfterCommit = yield* Effect.promise(() =>
          pglite.query(
            `SELECT proname FROM pg_proc
             WHERE pronamespace = 'public'::regnamespace AND starts_with(proname, 'sc_')
             ORDER BY proname`,
          ),
        ).pipe(Effect.flatMap((result) => decodeFunctionNames(result.rows)));
        const indexesAfterCommit = yield* Effect.promise(() =>
          pglite.query(
            `SELECT c.relname AS name, ix.indisvalid AS valid
             FROM pg_index ix
             JOIN pg_class c ON c.oid = ix.indexrelid
             WHERE c.relnamespace = 'public'::regnamespace
               AND c.relname = ANY($1::text[])
             ORDER BY c.relname`,
            [S1_EXPECTED_INDEXES],
          ),
        ).pipe(Effect.flatMap((result) => decodeValidIndexes(result.rows)));

        expect(functionsAfterCommit.map((row) => row.proname)).toEqual(S1_EXPECTED_FUNCTIONS);
        expect(indexesAfterCommit).toEqual(
          S1_EXPECTED_INDEXES.map((name) => ({ name, valid: true })),
        );

        const drizzleConfig = Object.values(RelaySchema)
          .filter((value) => is(value, PgTable))
          .filter(
            (table) =>
              getTableName(table).startsWith("relay_sc_") &&
              getTableName(table) !== "relay_sc_thread_capture_policies",
          )
          .flatMap((table) =>
            getTableConfig(table)
              .indexes.map((entry) => entry.config.name)
              .filter((name): name is string => typeof name === "string"),
          )
          .toSorted();

        const migratedIndexes = yield* Effect.promise(() =>
          pglite.query(
            `SELECT indexname AS relname FROM pg_indexes
             WHERE schemaname = 'public'
               AND starts_with(tablename, 'relay_sc_')
               AND starts_with(indexname, 'idx_relay_sc_')
             ORDER BY indexname`,
          ),
        ).pipe(Effect.flatMap((result) => decodeTableNames(result.rows)));
        expect(migratedIndexes.map((row) => row.relname)).toEqual(drizzleConfig);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "[control:sco-s1-migration-locks] S1 bounded-reads migration holds the account heads ShareRowExclusiveLock before locking any other relay_sc table",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const directory = yield* path.fromFileUrl(
          new URL("../../migrations/postgres/", import.meta.url),
        );
        const pglite = yield* Effect.acquireRelease(
          Effect.promise(() => PGlite.create()),
          (database) => Effect.promise(() => database.close()),
        );
        const exec = (statement: string) => Effect.promise(() => pglite.exec(statement));
        const folders = (yield* fs.readDirectory(directory)).toSorted();
        for (const folder of folders) {
          if (folder === S1_BOUNDED_READS_MIGRATION) break;
          const sqlText = yield* fs.readFileString(path.join(directory, folder, "migration.sql"));
          yield* exec(sqlText);
        }

        const dataTables = yield* Effect.promise(() =>
          pglite.query(
            `SELECT relname FROM pg_class
             WHERE relkind = 'r' AND starts_with(relname, 'relay_sc_')
               AND relname <> 'relay_sc_account_heads'`,
          ),
        ).pipe(
          Effect.flatMap((result) => decodeTableNames(result.rows)),
          Effect.map((rows) => new Set(rows.map((row) => row.relname))),
        );
        const heldLocks = Effect.promise(() =>
          pglite.query(
            `SELECT c.relname, l.mode FROM pg_locks l JOIN pg_class c ON c.oid = l.relation
             WHERE c.relkind = 'r' AND starts_with(c.relname, 'relay_sc_')
             ORDER BY c.relname, l.mode`,
          ),
        ).pipe(Effect.flatMap((result) => decodeLocks(result.rows)));

        const sqlText = yield* fs.readFileString(
          path.join(directory, S1_BOUNDED_READS_MIGRATION, "migration.sql"),
        );
        yield* exec("BEGIN");
        const locksAfterEach = yield* Effect.forEach(
          sqlText
            .split("--> statement-breakpoint")
            .map((part) => part.trim())
            .filter((part) => part.length > 0),
          (statement) => exec(statement).pipe(Effect.andThen(heldLocks)),
        );
        yield* exec("COMMIT");

        const firstDataTableLock = locksAfterEach.find((locks) =>
          locks.some((lock) => dataTables.has(lock.relname)),
        );
        expect(firstDataTableLock).toBeDefined();
        expect(
          (firstDataTableLock ?? [])
            .filter((lock) => lock.relname === "relay_sc_account_heads")
            .map((lock) => lock.mode),
        ).toEqual(["ShareRowExclusiveLock"]);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "[control:sco-s1-utf16-key-parity] SQL sc_utf16_key and sc_json_id_key match JavaScript UTF-16 order and bytes across 230 escaped, JSON, BMP and supplementary keys",
    () =>
      Effect.gen(function* () {
        const db = yield* RelayDb.RelayDb;
        const samples: string[] = [
          "",
          " ",
          "!",
          '"',
          "#",
          ",",
          "-",
          ".",
          "/",
          "0",
          "9",
          ":",
          ";",
          "<",
          "=",
          ">",
          "?",
          "@",
          "A",
          "Z",
          "[",
          "\\",
          "]",
          "^",
          "_",
          "`",
          "a",
          "z",
          "{",
          "|",
          "}",
          "~",
          "\t",
          "\n",
          "\r",
          "\x01",
          "\x1f",
          '\\"',
          '["env-1","thread-1"]',
          '["env-1","thread-10"]',
          '["env-1","thread-2"]',
          '["env-10","thread-1"]',
          '["env_1","thread-1"]',
          '["env/a\\"b","thread\\\\c"]',
          "a".repeat(191),
          `${"a".repeat(190)}b`,
          `${"a".repeat(190)}"`,
          "\u007f",
          "\u0080",
          "\u00ff",
          "\u0100",
          "\u07ff",
          "\u0800",
          "\ud7ff",
          "\ue000",
          "\ufffe",
          "\uffff",
          "\u{10000}",
          "\u{10001}",
          "\u{1f600}",
          "\u{1f601}",
          "\u{10ffff}",
          "prefix-\u{1f600}-a",
          "prefix-\ue000-a",
          "prefix-\uffff-a",
        ];
        for (let index = 0; index < 165; index += 1) {
          const suffix = String.fromCodePoint(0x21 + (index % 90));
          samples.push(
            `link-${String(index).padStart(3, "0")}-${suffix}-${index % 3 === 0 ? "\u{1f680}" : index % 3 === 1 ? 'q"w\\e' : "\u00e9"}`,
          );
        }
        expect(samples.length).toBeGreaterThanOrEqual(226);

        const rows = yield* db.$client
          .unsafe(
            `SELECT value,
               encode(sc_utf16_key(value), 'hex') AS "utf16Hex",
               encode(sc_json_id_key(value), 'hex') AS "jsonHex"
             FROM unnest($1::text[]) AS t(value)
             ORDER BY sc_json_id_key(value) ASC`,
            [samples],
          )
          .pipe(Effect.flatMap(decodeHexRows));

        for (const row of rows) {
          expect(row.utf16Hex).toBe(toHex(utf16KeyBytes(row.value)));
          expect(row.jsonHex).toBe(toHex(utf16KeyBytes(JSON.stringify(row.value))));
        }

        const expectedJsonOrder = [...samples].toSorted((left, right) => {
          const leftJson = JSON.stringify(left);
          const rightJson = JSON.stringify(right);
          return leftJson < rightJson ? -1 : leftJson > rightJson ? 1 : 0;
        });
        expect(rows.map((row) => row.value)).toEqual(expectedJsonOrder);

        const utf16Ordered = yield* db.$client
          .unsafe(
            `SELECT value,
               encode(sc_utf16_key(value), 'hex') AS "utf16Hex",
               encode(sc_json_id_key(value), 'hex') AS "jsonHex"
             FROM unnest($1::text[]) AS t(value)
             ORDER BY sc_utf16_key(value) ASC`,
            [samples],
          )
          .pipe(Effect.flatMap(decodeHexRows));
        const expectedUtf16Order = [...samples].toSorted((left, right) =>
          left < right ? -1 : left > right ? 1 : 0,
        );
        expect(utf16Ordered.map((row) => row.value)).toEqual(expectedUtf16Order);

        // Verify expression functions resolve with empty search_path (pg_restore / REINDEX safety).
        const emptyPathHex = yield* db.$client.withTransaction(
          Effect.gen(function* () {
            yield* db.$client.unsafe("SET LOCAL search_path = ''");
            return yield* db.$client
              .unsafe(
                `SELECT value,
                   pg_catalog.encode(public.sc_utf16_key(value), 'hex') AS "utf16Hex",
                   pg_catalog.encode(public.sc_json_id_key(value), 'hex') AS "jsonHex"
                 FROM pg_catalog.unnest($1::text[]) AS t(value)`,
                [['["env-1","thread-\u{1f600}"]']],
              )
              .pipe(Effect.flatMap(decodeHexRows));
          }),
        );
        expect(emptyPathHex).toEqual([
          {
            value: '["env-1","thread-\u{1f600}"]',
            utf16Hex: toHex(utf16KeyBytes('["env-1","thread-\u{1f600}"]')),
            jsonHex: toHex(utf16KeyBytes(JSON.stringify('["env-1","thread-\u{1f600}"]'))),
          },
        ]);
      }).pipe(Effect.provide(PgliteRelayDb.layerMigrated)),
  );

  it.effect(
    "applies all migrations and executes sc_* expression functions when search_path targets a non-public schema",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const directory = yield* path.fromFileUrl(
          new URL("../../migrations/postgres/", import.meta.url),
        );
        const pglite = yield* Effect.acquireRelease(
          Effect.promise(() => PGlite.create()),
          (database) => Effect.promise(() => database.close()),
        );
        const exec = (statement: string) => Effect.promise(() => pglite.exec(statement));
        yield* exec(
          "CREATE TABLE public.relay_cli_login_codes (code_hash varchar(64) PRIMARY KEY)",
        );
        yield* exec("CREATE SCHEMA relay_custom");
        yield* exec("SET search_path = relay_custom, public");
        const folders = (yield* fs.readDirectory(directory)).toSorted();
        for (const folder of folders) {
          const stat = yield* fs.stat(path.join(directory, folder));
          if (stat.type !== "Directory") continue;
          const sqlText = yield* fs.readFileString(path.join(directory, folder, "migration.sql"));
          yield* exec("BEGIN");
          for (const statement of sqlText.split("--> statement-breakpoint")) {
            const trimmed = statement.trim();
            if (trimmed.length > 0) yield* exec(trimmed);
          }
          yield* exec("COMMIT");
        }
        const customTables = yield* Effect.promise(() =>
          pglite.query(
            `SELECT c.relname AS tablename,
               c.relrowsecurity AS rowsecurity,
               c.relforcerowsecurity AS forcerowsecurity
             FROM pg_class c
             JOIN pg_namespace n ON n.oid = c.relnamespace
             WHERE n.nspname = 'relay_custom' AND c.relkind = 'r'
             ORDER BY c.relname`,
          ),
        ).pipe(Effect.flatMap((result) => decodeTables(result.rows)));
        const publicDecoy = yield* Effect.promise(() =>
          pglite.query(
            `SELECT c.relname AS tablename,
               c.relrowsecurity AS rowsecurity,
               c.relforcerowsecurity AS forcerowsecurity
             FROM pg_class c
             JOIN pg_namespace n ON n.oid = c.relnamespace
             WHERE n.nspname = 'public' AND c.relname = 'relay_cli_login_codes'`,
          ),
        ).pipe(Effect.flatMap((result) => decodeTables(result.rows)));
        const expectedTables = Object.values(RelaySchema)
          .filter((value) => is(value, PgTable))
          .map((table) => getTableName(table))
          .toSorted();
        expect(customTables.map((t) => t.tablename)).toEqual(expectedTables);
        expect(customTables.every((t) => t.rowsecurity && !t.forcerowsecurity)).toBe(true);
        expect(publicDecoy).toEqual([
          { tablename: "relay_cli_login_codes", rowsecurity: false, forcerowsecurity: false },
        ]);
        yield* exec("BEGIN");
        yield* exec("SET LOCAL search_path = ''");
        const emptyPathResult = yield* Effect.promise(() =>
          pglite.query(
            `SELECT value,
               pg_catalog.encode(relay_custom.sc_utf16_key(value), 'hex') AS "utf16Hex",
               pg_catalog.encode(relay_custom.sc_json_id_key(value), 'hex') AS "jsonHex"
             FROM pg_catalog.unnest($1::text[]) AS t(value)`,
            [['["env-1","thread-\u{1f600}"]']],
          ),
        );
        yield* exec("COMMIT");
        expect(yield* decodeHexRows(emptyPathResult.rows)).toEqual([
          {
            value: '["env-1","thread-\u{1f600}"]',
            utf16Hex: toHex(utf16KeyBytes('["env-1","thread-\u{1f600}"]')),
            jsonHex: toHex(utf16KeyBytes(JSON.stringify('["env-1","thread-\u{1f600}"]'))),
          },
        ]);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "[control:sco-s1-copy-fanout-index] sc_account_json_keys scopes GIN copy and cover keys strictly to each account",
    () =>
      Effect.gen(function* () {
        const db = yield* RelayDb.RelayDb;
        const rows = yield* db.$client
          .unsafe(
            `SELECT id, sc_account_json_keys(account_id, payload, 'sourceUnitId') AS keys
             FROM (VALUES
               ('a1', 'acct-a', '[{"sourceUnitId":"unit-shared"},{"sourceUnitId":"unit-2"}]'::jsonb),
               ('b1', 'acct-b', '[{"sourceUnitId":"unit-shared"}]'::jsonb),
               ('empty', 'acct-a', '[]'::jsonb)
             ) AS v(id, account_id, payload)
             ORDER BY id`,
          )
          .pipe(Effect.flatMap(decodeKeyArrays));

        expect(rows).toEqual([
          { id: "a1", keys: ["acct-a\u001funit-2", "acct-a\u001funit-shared"] },
          { id: "b1", keys: ["acct-b\u001funit-shared"] },
          { id: "empty", keys: [] },
        ]);

        const matched = yield* db.$client
          .unsafe(
            `SELECT id AS relname
             FROM (VALUES
               ('a1', 'acct-a', '[{"sourceUnitId":"unit-shared"}]'::jsonb),
               ('b1', 'acct-b', '[{"sourceUnitId":"unit-shared"}]'::jsonb)
             ) AS v(id, account_id, payload)
             WHERE sc_account_json_keys(account_id, payload, 'sourceUnitId') && ARRAY['acct-a' || chr(31) || 'unit-shared']`,
          )
          .pipe(Effect.flatMap(decodeTableNames));
        expect(matched).toEqual([{ relname: "a1" }]);

        const stringArrayRows = yield* db.$client
          .unsafe(
            `SELECT id, sc_account_json_keys(account_id, payload, NULL) AS keys
             FROM (VALUES
               ('a1', 'acct-a', '["unit-shared","unit-2"]'::jsonb),
               ('b1', 'acct-b', '["unit-shared"]'::jsonb),
               ('null', 'acct-a', NULL::jsonb)
             ) AS v(id, account_id, payload)
             ORDER BY id`,
          )
          .pipe(Effect.flatMap(decodeKeyArrays));
        expect(stringArrayRows).toEqual([
          { id: "a1", keys: ["acct-a\u001funit-2", "acct-a\u001funit-shared"] },
          { id: "b1", keys: ["acct-b\u001funit-shared"] },
          { id: "null", keys: [] },
        ]);
      }).pipe(Effect.provide(PgliteRelayDb.layerMigrated)),
  );

  it.effect(
    "[control:sco-s2-capture-policy-ddl] relay_sc_thread_capture_policies enforces digest, monotonicity, RLS and Drizzle index parity including 4096-byte thread ids",
    () =>
      Effect.gen(function* () {
        const db = yield* RelayDb.RelayDb;
        yield* db.$client.unsafe(
          `INSERT INTO relay_sc_account_heads (account_id, enabled_at, updated_at)
           VALUES ('acct-s2', '2026-11-30T00:00:00.000Z', '2026-11-30T00:00:00.000Z')`,
        );

        const wideThreadId = "t".repeat(4096);
        yield* db.$client.unsafe(
          `INSERT INTO relay_sc_thread_capture_policies
             (account_id, environment_id, thread_key, thread_id, excluded, changed_at, last_excluded_at)
           VALUES ('acct-s2', 'env-a', sc_text_digest($1), $1, true, 5, 5)`,
          [wideThreadId],
        );
        yield* db.$client.unsafe(
          `UPDATE relay_sc_thread_capture_policies
           SET excluded = false, changed_at = 8
           WHERE account_id = 'acct-s2' AND environment_id = 'env-a' AND thread_key = sc_text_digest($1)`,
          [wideThreadId],
        );

        const badRows = [
          // Wrong digest
          `INSERT INTO relay_sc_thread_capture_policies
             (account_id, environment_id, thread_key, thread_id, excluded, changed_at, last_excluded_at)
           VALUES ('acct-s2', 'env-a', sc_text_digest('other'), 'thread-bad-digest', true, 5, 5)`,
          // Short key
          `INSERT INTO relay_sc_thread_capture_policies
             (account_id, environment_id, thread_key, thread_id, excluded, changed_at, last_excluded_at)
           VALUES ('acct-s2', 'env-a', decode('0102', 'hex'), 'thread-short-key', true, 5, 5)`,
          // last_excluded_at <= 0
          `INSERT INTO relay_sc_thread_capture_policies
             (account_id, environment_id, thread_key, thread_id, excluded, changed_at, last_excluded_at)
           VALUES ('acct-s2', 'env-a', sc_text_digest('thread-zero'), 'thread-zero', true, 0, 0)`,
          // changed_at < last_excluded_at
          `INSERT INTO relay_sc_thread_capture_policies
             (account_id, environment_id, thread_key, thread_id, excluded, changed_at, last_excluded_at)
           VALUES ('acct-s2', 'env-a', sc_text_digest('thread-back'), 'thread-back', false, 4, 5)`,
          // excluded = true with changed_at != last_excluded_at
          `INSERT INTO relay_sc_thread_capture_policies
             (account_id, environment_id, thread_key, thread_id, excluded, changed_at, last_excluded_at)
           VALUES ('acct-s2', 'env-a', sc_text_digest('thread-skew'), 'thread-skew', true, 7, 5)`,
        ];
        for (const stmt of badRows) {
          const outcome = yield* db.$client.unsafe(stmt).pipe(Effect.result);
          expect(outcome._tag).toBe("Failure");
        }

        const drizzleConfig = Object.values(RelaySchema)
          .filter((value) => is(value, PgTable))
          .filter((table) => getTableName(table).startsWith("relay_sc_"))
          .flatMap((table) =>
            getTableConfig(table)
              .indexes.map((entry) => entry.config.name)
              .filter((name): name is string => typeof name === "string"),
          )
          .toSorted();
        const migratedIndexes = yield* db.$client
          .unsafe(
            `SELECT indexname AS relname FROM pg_indexes
             WHERE schemaname = 'public'
               AND starts_with(tablename, 'relay_sc_')
               AND starts_with(indexname, 'idx_relay_sc_')
             ORDER BY indexname`,
          )
          .pipe(Effect.flatMap(decodeTableNames));
        expect(migratedIndexes.map((row) => row.relname)).toEqual(drizzleConfig);
      }).pipe(Effect.provide(PgliteRelayDb.layerMigrated)),
  );

  it.effect(
    "[control:b02-batch-receipts-ddl] relay_sc_batch_receipts enforces RLS, positive revision, digest length, and batch or rejected outcome tags",
    () =>
      Effect.gen(function* () {
        const db = yield* RelayDb.RelayDb;
        yield* db.$client.unsafe(
          `INSERT INTO relay_sc_account_heads (account_id, enabled_at, updated_at)
           VALUES ('acct-b02', '2026-12-02T00:00:00.000Z', '2026-12-02T00:00:00.000Z')`,
        );

        const rlsRows = yield* db.$client.unsafe(
          `SELECT relrowsecurity AS enabled
           FROM pg_class
           WHERE relnamespace = 'public'::regnamespace
             AND relname = 'relay_sc_batch_receipts'`,
        );
        expect(rlsRows).toEqual([{ enabled: true }]);

        const digest = "a".repeat(64);
        yield* db.$client.unsafe(
          `INSERT INTO relay_sc_batch_receipts
             (account_id, idempotency_key, request_digest, receipt, account_revision)
           VALUES ('acct-b02', 'k-ok', $1, $2::jsonb, 2)`,
          [
            digest,
            JSON.stringify({
              actor: "acct-b02",
              accountRevision: 2,
              outcome: { _tag: "batch", items: [{ _tag: "applied", refs: [] }] },
            }),
          ],
        );

        const badRows = [
          `INSERT INTO relay_sc_batch_receipts
             (account_id, idempotency_key, request_digest, receipt, account_revision)
           VALUES ('acct-b02', 'k-zero', '${digest}', '{"actor":"acct-b02","accountRevision":1,"outcome":{"_tag":"batch","items":[]}}'::jsonb, 0)`,
          `INSERT INTO relay_sc_batch_receipts
             (account_id, idempotency_key, request_digest, receipt, account_revision)
           VALUES ('acct-b02', 'k-short', 'abc', '{"actor":"acct-b02","accountRevision":1,"outcome":{"_tag":"batch","items":[]}}'::jsonb, 1)`,
          `INSERT INTO relay_sc_batch_receipts
             (account_id, idempotency_key, request_digest, receipt, account_revision)
           VALUES ('acct-b02', 'k-single', '${digest}', '{"actor":"acct-b02","accountRevision":1,"outcome":{"_tag":"applied","refs":[]}}'::jsonb, 1)`,
        ];
        for (const stmt of badRows) {
          const outcome = yield* db.$client.unsafe(stmt).pipe(Effect.result);
          expect(outcome._tag).toBe("Failure");
        }
      }).pipe(Effect.provide(PgliteRelayDb.layerMigrated)),
  );

  it.effect(
    "promotes relay_delivery_attempts.source_job_id to primary key even when legacy rows have null source_job_id",
    () =>
      Effect.gen(function* () {
        const db = yield* RelayDb.RelayDb;
        const rows = yield* db.$client
          .unsafe(
            `SELECT id, source_job_id AS "sourceJobId"
             FROM relay_delivery_attempts
             ORDER BY source_job_id`,
          )
          .pipe(Effect.flatMap(decodeRows));
        expect(rows).toEqual([{ id: "attempt-current", sourceJobId: "job-current" }]);
      }).pipe(
        Effect.provide(
          PgliteRelayDb.layerMigratedWith({
            migration: "20261228001646_host_request_approver",
            statements: [
              `INSERT INTO relay_delivery_attempts (id, created_at, kind, source_job_id) VALUES
                ('attempt-legacy', '2026-10-01T00:00:00.000Z', 'apns', NULL),
                ('attempt-current', '2026-12-28T00:00:00.000Z', 'apns', 'job-current')`,
            ],
          }),
        ),
      ),
  );
});
