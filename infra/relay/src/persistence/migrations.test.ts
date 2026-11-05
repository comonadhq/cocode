import { describe, expect, it } from "@effect/vitest";
import { getTableName, is } from "drizzle-orm";
import { PgTable } from "drizzle-orm/pg-core";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as RelayDb from "../db.ts";
import * as PgliteRelayDb from "./pgliteRelayDb.testkit.ts";
import * as RelaySchema from "./schema.ts";

const decodeTables = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ tablename: Schema.String, rowsecurity: Schema.Boolean })),
);
const decodeCount = Schema.decodeUnknownEffect(
  Schema.Tuple([Schema.Struct({ count: Schema.Number })]),
);

describe("relay migrations", () => {
  it.effect("apply in name order with RLS on private MCP snapshots and shared context", () =>
    Effect.gen(function* () {
      const db = yield* RelayDb.RelayDb;
      const tables = yield* db.$client
        .unsafe(
          "select tablename, rowsecurity from pg_tables where schemaname = 'public' order by tablename",
        )
        .pipe(Effect.flatMap(decodeTables));
      const policies = yield* db.$client
        .unsafe("select count(*)::int as count from pg_policies")
        .pipe(Effect.flatMap(decodeCount));

      expect(tables.map((table) => table.tablename)).toEqual(
        Object.values(RelaySchema)
          .filter((value) => is(value, PgTable))
          .map((table) => getTableName(table))
          .toSorted(),
      );
      expect(tables.filter((table) => table.rowsecurity).map((table) => table.tablename)).toEqual(
        Object.values(RelaySchema)
          .filter((value) => is(value, PgTable))
          .map((table) => getTableName(table))
          .filter((name) => name === "relay_mcp_client_snapshots" || name.startsWith("relay_sc_"))
          .toSorted(),
      );
      expect(policies).toEqual([{ count: 0 }]);
    }).pipe(Effect.provide(PgliteRelayDb.layerMigrated)),
  );
});
