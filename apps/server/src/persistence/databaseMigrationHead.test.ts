import * as NodeSqlite from "node:sqlite";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import { BUILD_MIGRATION_HEAD, migrationManifest } from "./Migrations.ts";
import { databaseMigrationHead } from "./databaseMigrationHead.ts";

it.effect("does not create a database while reading its migration head", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const directory = yield* fs.makeTempDirectoryScoped();
    const filename = `${directory}/missing.sqlite`;

    assert.strictEqual(databaseMigrationHead(filename), BUILD_MIGRATION_HEAD);
    assert.isFalse(yield* fs.exists(filename));
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("invalidates older caches for this build and preserves a newer installed head", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const directory = yield* fs.makeTempDirectoryScoped();
    const filename = `${directory}/state.sqlite`;
    const current = Math.max(...migrationManifest.map(([id]) => id));
    using database = new NodeSqlite.DatabaseSync(filename);
    database.exec("CREATE TABLE effect_sql_migrations (migration_id INTEGER, name TEXT)");
    const insert = database.prepare("INSERT INTO effect_sql_migrations VALUES (?, ?)");
    insert.run(current - 1, "PreviousBuild");

    assert.strictEqual(databaseMigrationHead(filename), current);
    insert.run(current + 1, "FutureBuild");
    const before = database.prepare("SELECT * FROM effect_sql_migrations").all();
    assert.strictEqual(databaseMigrationHead(filename), current + 1);
    assert.deepStrictEqual(database.prepare("SELECT * FROM effect_sql_migrations").all(), before);
  }).pipe(Effect.provide(NodeServices.layer)),
);
