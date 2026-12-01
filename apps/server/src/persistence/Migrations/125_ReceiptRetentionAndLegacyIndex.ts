import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  // Null explicitly marks zero-event and rejected receipts so replay never falls back to unbounded scans.
  yield* sql`
    ALTER TABLE orchestration_command_receipts
    ADD COLUMN first_event_sequence INTEGER
  `;

  yield* sql`
    UPDATE orchestration_command_receipts
    SET first_event_sequence = (
      SELECT MIN(event.sequence)
      FROM orchestration_events AS event
        INDEXED BY idx_orch_events_command_id
      WHERE event.command_id = orchestration_command_receipts.command_id
        AND event.sequence <= orchestration_command_receipts.result_sequence
        AND (
          (
            orchestration_command_receipts.aggregate_kind = 'project'
            AND event.aggregate_kind = 'project'
          )
          OR (
            orchestration_command_receipts.aggregate_kind = 'thread'
            AND event.aggregate_kind = 'thread'
            AND event.application_event_version = 2
          )
        )
    )
    WHERE status = 'accepted'
      AND command_type <> 'legacy'
  `;

  // Constant-key partial index keeps entries sorted by rowid so idle legacy sweeps scan zero non-legacy rows.
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_orch_command_receipts_legacy_thread
    ON orchestration_command_receipts(command_type)
    WHERE command_type = 'legacy' AND aggregate_kind = 'thread'
  `;

  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_orch_command_receipts_v2_visits
    ON orchestration_command_receipts(accepted_at)
    WHERE command_type = 'thread.visit'
  `;

  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_orch_command_receipts_v2_other
    ON orchestration_command_receipts(accepted_at)
    WHERE command_type NOT IN ('legacy', 'thread.visit')
  `;
});
