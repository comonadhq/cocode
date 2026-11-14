// @effect-diagnostics nodeBuiltinImport:off - Preflight runs before the Effect runtime is available.
import * as NodeFS from "node:fs";
import * as NodeSqlite from "node:sqlite";
import * as Schema from "effect/Schema";

import { migrationManifest } from "./Migrations.ts";

const decodeHead = Schema.decodeUnknownSync(Schema.Struct({ head: Schema.NullOr(Schema.Int) }));
const decodeMigrations = Schema.decodeUnknownSync(
  Schema.Array(Schema.Struct({ id: Schema.Int, name: Schema.String })),
);
export const BUILD_MIGRATION_HEAD = Math.max(...migrationManifest.map(([id]) => id));

export function recordedMigrations(databasePath: string) {
  try {
    using database = new NodeSqlite.DatabaseSync(databasePath, { readOnly: true });
    const table = database
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'effect_sql_migrations'",
      )
      .get();
    if (table === undefined) return [];
    return decodeMigrations(
      database
        .prepare("SELECT migration_id AS id, name FROM effect_sql_migrations ORDER BY migration_id")
        .all(),
    );
  } catch {
    return NodeFS.existsSync(databasePath) ? null : [];
  }
}

export function databaseMigrationHead(databasePath: string): number | undefined {
  try {
    using database = new NodeSqlite.DatabaseSync(databasePath, { readOnly: true });
    const table = database
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'effect_sql_migrations'",
      )
      .get();
    if (table === undefined) return BUILD_MIGRATION_HEAD;
    const { head } = decodeHead(
      database.prepare("SELECT MAX(migration_id) AS head FROM effect_sql_migrations").get(),
    );
    return Math.max(BUILD_MIGRATION_HEAD, head ?? 0);
  } catch {
    return undefined;
  }
}
