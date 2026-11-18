import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@cocode/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "../Migrations.ts";

it.effect(
  "[control:int-message-ordinal-index] installs the message ordinal index on retained malformed items",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 96 });
      const write = (id: string, payload: string) => sql`
      INSERT INTO orchestration_v2_projection_turn_items (
        turn_item_id, thread_id, ordinal, type, status, updated_at, payload_json
      ) VALUES (${id}, 'thread-a', 3, 'assistant_message', 'completed', '2026-11-17T00:00:00Z', ${payload})
    `;
      yield* write("legacy-broken", "{old");
      yield* write("legacy-message", '{"messageId":"message-a"}');
      const throughOrdinalIndex = { toMigrationInclusive: 97 };
      assert.deepEqual(yield* runMigrations(throughOrdinalIndex), [
        [97, "TurnItemMessageOrdinalIndex"],
      ]);
      yield* write("new-broken", "{new");
      assert.deepEqual(yield* runMigrations(throughOrdinalIndex), []);
      assert.deepEqual(
        yield* sql`SELECT turn_item_id, payload_json FROM orchestration_v2_projection_turn_items
        ORDER BY turn_item_id`,
        [
          { turn_item_id: "legacy-broken", payload_json: "{old" },
          { turn_item_id: "legacy-message", payload_json: '{"messageId":"message-a"}' },
          { turn_item_id: "new-broken", payload_json: "{new" },
        ],
      );
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);
