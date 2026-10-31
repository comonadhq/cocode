import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE auth_sessions ADD COLUMN mcp_refresh_generation INTEGER`;
  yield* sql`ALTER TABLE auth_sessions ADD COLUMN mcp_refresh_rotated_at TEXT`;
});
