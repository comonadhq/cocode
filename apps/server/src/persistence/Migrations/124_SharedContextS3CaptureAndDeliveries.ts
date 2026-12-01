import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE INDEX IF NOT EXISTS shared_context_deliveries_sent_context
    ON shared_context_deliveries (
      account_id,
      thread_id,
      json_extract(record_json, '$.contextKey'),
      sequence DESC
    )
    WHERE json_extract(record_json, '$.state') IN ('delivered', 'stale')`;
  yield* sql`CREATE TABLE IF NOT EXISTS shared_context_native_captures (
    account_id TEXT NOT NULL REFERENCES shared_context_partitions(account_id) ON DELETE CASCADE,
    thread_id TEXT NOT NULL,
    turn_item_id TEXT NOT NULL,
    sequence_floor INTEGER NOT NULL CHECK (sequence_floor >= 0),
    PRIMARY KEY (account_id, thread_id, turn_item_id)
  )`;
  yield* sql`CREATE TABLE IF NOT EXISTS shared_context_pending_captures (
    account_id TEXT NOT NULL REFERENCES shared_context_partitions(account_id) ON DELETE CASCADE,
    thread_id TEXT NOT NULL,
    logical_key TEXT NOT NULL,
    run_id TEXT,
    first_sequence INTEGER NOT NULL CHECK (first_sequence > 0),
    last_sequence INTEGER NOT NULL CHECK (last_sequence >= first_sequence),
    driver TEXT NOT NULL,
    source_class TEXT NOT NULL,
    header_json TEXT NOT NULL CHECK (json_valid(header_json)),
    event_json TEXT NOT NULL CHECK (json_valid(event_json)),
    boundary TEXT CHECK (boundary IS NULL OR boundary IN ('settled', 'interrupted')),
    PRIMARY KEY (account_id, thread_id, logical_key)
  )`;
  yield* sql`CREATE INDEX IF NOT EXISTS shared_context_pending_captures_interrupted
    ON shared_context_pending_captures (account_id, last_sequence)
    WHERE boundary = 'interrupted'`;
  yield* sql`CREATE INDEX IF NOT EXISTS shared_context_pending_captures_open_thread
    ON shared_context_pending_captures (thread_id, run_id)
    WHERE boundary IS NULL`;
});
