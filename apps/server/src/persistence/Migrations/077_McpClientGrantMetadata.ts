import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE auth_sessions ADD COLUMN mcp_access TEXT`;
  yield* sql`ALTER TABLE auth_sessions ADD COLUMN mcp_credential TEXT`;
  yield* sql`ALTER TABLE auth_sessions ADD COLUMN mcp_redirect_host TEXT`;
  yield* sql`
    UPDATE auth_sessions
    SET mcp_access = CASE
      WHEN json_array_length(scopes) = 1 AND json_extract(scopes, '$[0]') = 'orchestration:read'
        THEN 'read-only'
      WHEN json_array_length(scopes) = 4 AND (
        SELECT count(DISTINCT value) FROM json_each(auth_sessions.scopes)
        WHERE value IN (
          'orchestration:read', 'orchestration:operate', 'settings:write', 'source-control:write'
        )
      ) = 4 THEN 'full-access'
    END
    WHERE subject = 'mcp-client'
  `;
});
