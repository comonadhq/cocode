import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE shared_context_capture_headers (
    sequence INTEGER PRIMARY KEY CHECK (sequence > 0),
    account_id TEXT NOT NULL REFERENCES shared_context_partitions(account_id) ON DELETE CASCADE,
    header_json TEXT NOT NULL CHECK (json_valid(header_json))
  )`;
});
