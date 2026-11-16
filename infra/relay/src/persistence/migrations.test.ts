import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { PGlite } from "@electric-sql/pglite";
import { getTableName, is } from "drizzle-orm";
import { PgTable } from "drizzle-orm/pg-core";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as RelayDb from "../db.ts";
import * as PgliteRelayDb from "./pgliteRelayDb.testkit.ts";
import * as RelaySchema from "./schema.ts";

const decodeTables = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ tablename: Schema.String, rowsecurity: Schema.Boolean })),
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

describe("relay migrations", () => {
  it.effect("apply in name order with RLS on private MCP snapshots and shared context", () =>
    Effect.gen(function* () {
      const db = yield* RelayDb.RelayDb;
      const tables = yield* db.$client
        .unsafe(
          "select tablename, rowsecurity from pg_tables where schemaname = 'public' order by tablename",
        )
        .pipe(Effect.flatMap(decodeTables));
      const policies = yield* db.$client
        .unsafe("select count(*)::int as count from pg_policies")
        .pipe(Effect.flatMap(decodeCount));

      expect(tables.map((table) => table.tablename)).toEqual(
        Object.values(RelaySchema)
          .filter((value) => is(value, PgTable))
          .map((table) => getTableName(table))
          .toSorted(),
      );
      expect(tables.filter((table) => table.rowsecurity).map((table) => table.tablename)).toEqual(
        Object.values(RelaySchema)
          .filter((value) => is(value, PgTable))
          .map((table) => getTableName(table))
          .filter((name) => name === "relay_mcp_client_snapshots" || name.startsWith("relay_sc_"))
          .toSorted(),
      );
      expect(policies).toEqual([{ count: 0 }]);
    }).pipe(Effect.provide(PgliteRelayDb.layerMigrated)),
  );

  it.effect(
    "[control:sc-migration-additive] migrations after the day dream request time add only the sync cursor and pass tables and the listed indexes, rewrite no table or index, accept old Worker writes and backfill the publish time from the last staged chunk",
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
          added: [{ relname: "relay_sc_environment_sync" }, { relname: "relay_sc_passes" }],
          addedIndexes: [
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
              name: "idx_relay_sc_passes_running",
              definition:
                "CREATE UNIQUE INDEX idx_relay_sc_passes_running ON public.relay_sc_passes USING btree (account_id) WHERE ((state ->> '_tag'::text) = 'running'::text)",
            },
            {
              name: "idx_relay_sc_records_fingerprint",
              definition:
                "CREATE INDEX idx_relay_sc_records_fingerprint ON public.relay_sc_records USING btree (account_id, claim_fingerprint) WHERE ((state)::text = 'active'::text)",
            },
            {
              name: "idx_relay_sc_runs_open",
              definition:
                "CREATE INDEX idx_relay_sc_runs_open ON public.relay_sc_runs USING btree (account_id) WHERE ((state ->> '_tag'::text) = ANY (ARRAY['pending'::text, 'claimed'::text]))",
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
              name: "idx_relay_sc_sources_published_time",
              definition:
                "CREATE INDEX idx_relay_sc_sources_published_time ON public.relay_sc_sources USING btree (account_id, published_time) WHERE ((state)::text = 'published'::text)",
            },
            {
              name: "idx_relay_sc_suppressions_active_units",
              definition:
                "CREATE INDEX idx_relay_sc_suppressions_active_units ON public.relay_sc_suppressions USING gin (unit_ids jsonb_path_ops) WHERE ((state)::text = 'active'::text)",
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
          ],
          rewritten: [],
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
});
