import * as NodeSqlite from "node:sqlite";
import * as Schema from "effect/Schema";

import { migrationManifest } from "./Migrations.ts";

const decodeHead = Schema.decodeUnknownSync(Schema.Struct({ head: Schema.NullOr(Schema.Int) }));
const buildHead = Math.max(...migrationManifest.map(([id]) => id));

export function databaseMigrationHead(databasePath: string): number | undefined {
  try {
    using database = new NodeSqlite.DatabaseSync(databasePath, { readOnly: true });
    const table = database
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'effect_sql_migrations'",
      )
      .get();
    if (table === undefined) return buildHead;
    const { head } = decodeHead(
      database.prepare("SELECT MAX(migration_id) AS head FROM effect_sql_migrations").get(),
    );
    return Math.max(buildHead, head ?? 0);
  } catch {
    return undefined;
  }
}
