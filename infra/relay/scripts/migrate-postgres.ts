// oxlint-disable effecttsgo/node-builtin-import -- Node-only migration runner. pg stays out of the Worker bundle.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import pg from "pg";

const MIGRATIONS_DIR = NodePath.resolve(
  NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
  "../migrations/postgres",
);

export async function applyRelayMigrations(
  connectionString: string,
  target: "prod" | "fixture",
): Promise<void> {
  const client = new pg.Client(
    /supabase\.(co|com)\b/.test(connectionString)
      ? { connectionString, ssl: { rejectUnauthorized: false } }
      : { connectionString },
  );
  await client.connect();
  try {
    if (target === "prod") {
      try {
        await client.query(
          "SELECT digest FROM cocode_private.verified_host_digests('00000000-0000-0000-0000-000000000000'::uuid)",
        );
      } catch (cause) {
        throw new Error(
          "Cannot read the host request directory. Check infra/relay/scripts/provision-host-request-directory.sql with the database owner.",
          { cause },
        );
      }
    }
    const migrationTableRlsQuery = `
      SELECT c.relrowsecurity
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = current_schema() AND c.relname = 'relay_migrations'
    `;
    const migrationTable = await client.query<{ relrowsecurity: boolean }>(migrationTableRlsQuery);
    if (migrationTable.rows[0]?.relrowsecurity !== true) {
      await client.query("BEGIN");
      try {
        await client.query("SET LOCAL lock_timeout = '10s'");
        await client.query(`
          CREATE TABLE IF NOT EXISTS relay_migrations (
            id varchar(255) PRIMARY KEY,
            hash varchar(64) NOT NULL,
            created_at varchar(64) NOT NULL
          )
        `);
        const currentRls = await client.query<{ relrowsecurity: boolean }>(migrationTableRlsQuery);
        if (currentRls.rows[0]?.relrowsecurity !== true) {
          await client.query("ALTER TABLE relay_migrations ENABLE ROW LEVEL SECURITY");
        }
        await client.query("COMMIT");
      } catch (cause) {
        await client.query("ROLLBACK");
        throw cause;
      }
    }
    const applied = new Set(
      (await client.query<{ id: string }>("SELECT id FROM relay_migrations")).rows.map(
        (row) => row.id,
      ),
    );
    const entries = (await NodeFSP.readdir(MIGRATIONS_DIR, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
    for (const id of entries) {
      if (applied.has(id)) continue;
      const sql = await NodeFSP.readFile(
        NodePath.join(MIGRATIONS_DIR, id, "migration.sql"),
        "utf8",
      );
      const hash = NodeCrypto.createHash("sha256").update(sql).digest("hex");
      await client.query("BEGIN");
      try {
        for (const statement of sql.split("--> statement-breakpoint")) {
          const trimmed = statement.trim();
          if (trimmed.length > 0) await client.query(trimmed);
        }
        await client.query(
          "INSERT INTO relay_migrations (id, hash, created_at) VALUES ($1, $2, $3)",
          [id, hash, "1970-01-01T00:00:00.000Z"],
        );
        await client.query("COMMIT");
      } catch (cause) {
        await client.query("ROLLBACK");
        throw cause;
      }
    }
  } finally {
    await client.end();
  }
}
