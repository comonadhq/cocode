import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

const guardedIndexSql = `CREATE INDEX orchestration_v2_projection_turn_items_queued_input_idx
    ON orchestration_v2_projection_turn_items(run_id)
    WHERE type = 'user_message'
      AND CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.inputIntent') END = 'queued_turn'`;

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const current = yield* sql`
    SELECT 1 FROM sqlite_schema
    WHERE type = 'index' AND name = 'orchestration_v2_projection_turn_items_queued_input_idx'
      AND sql = ${guardedIndexSql}
  `;
  if (current.length === 0) {
    yield* sql`DROP INDEX IF EXISTS orchestration_v2_projection_turn_items_queued_input_idx`;
    yield* sql.unsafe(guardedIndexSql);
  }
});
