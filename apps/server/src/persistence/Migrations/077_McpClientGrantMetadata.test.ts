import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@cocode/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "../Migrations.ts";

it.effect("fills an agent's access only where its scopes fix it", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* runMigrations({ toMigrationInclusive: 76 });
    const insertAgent = (sessionId: string, scopes: ReadonlyArray<string>) => sql`
      INSERT INTO auth_sessions (session_id, subject, scopes, method, issued_at, expires_at)
      VALUES (
        ${sessionId}, 'mcp-client', ${JSON.stringify(scopes)}, 'bearer-access-token',
        '2026-10-01T00:00:00.000Z', '2026-10-31T00:00:00.000Z'
      )
    `;
    const fullAccess = [
      "orchestration:read",
      "orchestration:operate",
      "settings:write",
      "source-control:write",
    ];
    yield* insertAgent("a-read-only", ["orchestration:read"]);
    yield* insertAgent("b-full-access", fullAccess);
    yield* insertAgent("c-operate", ["orchestration:read", "orchestration:operate"]);
    yield* insertAgent("d-every-scope", [...fullAccess, "terminal:operate", "access:write"]);

    yield* runMigrations({ toMigrationInclusive: 77 });

    assert.deepStrictEqual(
      yield* sql`
        SELECT session_id, mcp_access, mcp_credential, mcp_redirect_host
        FROM auth_sessions ORDER BY session_id
      `,
      [
        {
          session_id: "a-read-only",
          mcp_access: "read-only",
          mcp_credential: null,
          mcp_redirect_host: null,
        },
        {
          session_id: "b-full-access",
          mcp_access: "full-access",
          mcp_credential: null,
          mcp_redirect_host: null,
        },
        {
          session_id: "c-operate",
          mcp_access: null,
          mcp_credential: null,
          mcp_redirect_host: null,
        },
        {
          session_id: "d-every-scope",
          mcp_access: null,
          mcp_credential: null,
          mcp_redirect_host: null,
        },
      ],
    );
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);
