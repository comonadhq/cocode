import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@cocode/shared/nodeSqliteClient";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";

import * as AuthPairingLinks from "../AuthPairingLinks.ts";
import { runMigrations } from "../Migrations.ts";

const layer = it.layer(NodeSqliteClient.layer({ filename: ":memory:" }));

layer("106_AuthConnectDevices", (it) => {
  it.effect(
    "[control:auth-connect-migration-106] keeps links and sessions from before 106 working and trusts no device",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* runMigrations({ toMigrationInclusive: 105 });
        yield* sql`
          INSERT INTO auth_pairing_links (
            id, credential, method, scopes, subject, label, proof_key_thumbprint,
            created_at, expires_at, consumed_at, revoked_at
          )
          VALUES
            ('unspent', 'UNSPENTCODE2', 'one-time-token', '["access:read"]', 'cloud-connect',
             'CoCode Connect', 'device-key', '2026-11-20T00:00:00.000Z',
             '2026-11-20T00:02:00.000Z', NULL, NULL),
            ('spent', 'SPENTCODE234', 'one-time-token', '["access:read"]', 'cloud-connect',
             'CoCode Connect', 'old-device-key', '2026-11-19T00:00:00.000Z',
             '2026-11-19T00:02:00.000Z', '2026-11-19T00:01:00.000Z', NULL)
        `;
        yield* sql`
          INSERT INTO auth_sessions (
            session_id, subject, scopes, method, client_device_type, issued_at, expires_at
          )
          VALUES (
            'connect-session', 'cloud-connect', '["access:read"]', 'dpop-access-token', 'mobile',
            '2026-11-20T00:00:30.000Z', '2026-11-20T01:00:30.000Z'
          )
        `;

        yield* runMigrations();

        assert.deepEqual(
          yield* sql`
            SELECT id, requires_connect_approval, connect_denied, requested_client_json
            FROM auth_pairing_links
            ORDER BY id
          `,
          [
            {
              id: "spent",
              requires_connect_approval: 0,
              connect_denied: 0,
              requested_client_json: null,
            },
            {
              id: "unspent",
              requires_connect_approval: 0,
              connect_denied: 0,
              requested_client_json: null,
            },
          ],
        );
        assert.deepEqual(yield* sql`SELECT session_id, proof_key_thumbprint FROM auth_sessions`, [
          { session_id: "connect-session", proof_key_thumbprint: null },
        ]);
        assert.deepEqual(yield* sql`SELECT * FROM auth_connect_devices`, []);

        const pairingLinks = yield* AuthPairingLinks.make;
        const now = DateTime.makeUnsafe("2026-11-20T00:01:00.000Z");
        const consumed = yield* pairingLinks.consumeAvailable({
          credential: "UNSPENTCODE2",
          proofKeyThumbprint: "device-key",
          consumedAt: now,
          now,
        });
        assert.equal(Option.map(consumed, (link) => link.id).pipe(Option.getOrNull), "unspent");
      }),
  );
});
