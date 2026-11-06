import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE shared_context_partitions (
    account_id TEXT PRIMARY KEY,
    state_json TEXT NOT NULL CHECK (json_valid(state_json))
  )`;
  yield* sql`CREATE TABLE shared_context_capture_cursor (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    sequence INTEGER NOT NULL CHECK (sequence >= 0)
  )`;
  yield* sql`INSERT INTO shared_context_capture_cursor (singleton, sequence) VALUES (1, 0)`;
  yield* sql`CREATE TABLE shared_context_routine_journal (
    account_id TEXT PRIMARY KEY REFERENCES shared_context_partitions(account_id) ON DELETE CASCADE,
    journal_json TEXT NOT NULL CHECK (json_valid(journal_json))
  )`;
  yield* sql`CREATE TABLE shared_context_outbox (
    account_id TEXT NOT NULL REFERENCES shared_context_partitions(account_id) ON DELETE CASCADE,
    item_id TEXT NOT NULL,
    manifest_json TEXT NOT NULL CHECK (json_valid(manifest_json)),
    masked_text TEXT NOT NULL,
    outcome_json TEXT CHECK (outcome_json IS NULL OR json_valid(outcome_json)),
    PRIMARY KEY (account_id, item_id)
  )`;
  yield* sql`CREATE TABLE shared_context_cache (
    account_id TEXT NOT NULL REFERENCES shared_context_partitions(account_id) ON DELETE CASCADE,
    entity_key TEXT NOT NULL,
    changed_at INTEGER NOT NULL CHECK (changed_at >= 0),
    entity_json TEXT NOT NULL CHECK (json_valid(entity_json)),
    PRIMARY KEY (account_id, entity_key)
  )`;
  yield* sql`CREATE TABLE shared_context_source_tombstones (
    account_id TEXT NOT NULL REFERENCES shared_context_partitions(account_id) ON DELETE CASCADE,
    source_unit_id TEXT NOT NULL,
    changed_at INTEGER NOT NULL CHECK (changed_at >= 0),
    PRIMARY KEY (account_id, source_unit_id)
  )`;
  yield* sql`CREATE TABLE shared_context_deliveries (
    sequence INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id TEXT NOT NULL REFERENCES shared_context_partitions(account_id) ON DELETE CASCADE,
    thread_id TEXT NOT NULL,
    delivery_id TEXT NOT NULL,
    record_json TEXT NOT NULL CHECK (json_valid(record_json)),
    UNIQUE (account_id, delivery_id)
  )`;
  yield* sql`CREATE INDEX shared_context_deliveries_thread ON shared_context_deliveries (account_id, thread_id, sequence DESC)`;
  yield* sql`CREATE TABLE shared_context_previews (
    account_id TEXT NOT NULL REFERENCES shared_context_partitions(account_id) ON DELETE CASCADE,
    preview_id TEXT NOT NULL,
    root_id TEXT NOT NULL,
    entries_json TEXT NOT NULL CHECK (json_valid(entries_json)),
    PRIMARY KEY (account_id, preview_id)
  )`;
  yield* sql`CREATE TABLE shared_context_preview_bytes (
    account_id TEXT NOT NULL,
    preview_id TEXT NOT NULL,
    artifact_key TEXT NOT NULL,
    body BLOB NOT NULL,
    PRIMARY KEY (account_id, preview_id, artifact_key),
    FOREIGN KEY (account_id, preview_id)
      REFERENCES shared_context_previews(account_id, preview_id) ON DELETE CASCADE
  )`;
  yield* sql`CREATE TABLE shared_context_coverage_gaps (
    account_id TEXT NOT NULL REFERENCES shared_context_partitions(account_id) ON DELETE CASCADE,
    gap_key TEXT NOT NULL,
    shared_project_id TEXT NOT NULL,
    work_scope_id TEXT,
    gap_json TEXT NOT NULL CHECK (json_valid(gap_json)),
    PRIMARY KEY (account_id, gap_key)
  )`;
  yield* sql`CREATE TRIGGER shared_context_routine_journal_source_insert
    AFTER INSERT ON shared_context_source_tombstones
    BEGIN
      DELETE FROM shared_context_routine_journal
      WHERE account_id = NEW.account_id AND EXISTS (
        SELECT 1 FROM json_each(shared_context_routine_journal.journal_json, '$.inputs') AS input
        WHERE json_extract(input.value, '$.sourceUnitId') = NEW.source_unit_id
      );
    END`;
  yield* sql`CREATE TRIGGER shared_context_routine_journal_source_update
    AFTER UPDATE OF changed_at ON shared_context_source_tombstones
    BEGIN
      DELETE FROM shared_context_routine_journal
      WHERE account_id = NEW.account_id AND EXISTS (
        SELECT 1 FROM json_each(shared_context_routine_journal.journal_json, '$.inputs') AS input
        WHERE json_extract(input.value, '$.sourceUnitId') = NEW.source_unit_id
      );
    END`;
});
