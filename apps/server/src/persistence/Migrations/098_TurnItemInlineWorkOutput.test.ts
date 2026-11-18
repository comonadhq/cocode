import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@cocode/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "../Migrations.ts";

it.effect(
  "[control:int-inline-output-index] keeps inline tool output classification through upgrade and projection writes",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 97 });
      const insert = (id: string, type: string, payload: string) => sql`
      INSERT INTO orchestration_v2_projection_turn_items (
        turn_item_id, thread_id, ordinal, type, status, updated_at, payload_json
      ) VALUES (
        ${id}, 'thread-a', 3, ${type}, 'completed', '2026-11-17T00:00:00Z', ${payload}
      )
    `;
      const reads = sql<{ turn_item_id: string; inline_work_output: number }>`
      SELECT turn_item_id, inline_work_output FROM orchestration_v2_projection_turn_items
      ORDER BY turn_item_id
    `.pipe(
        Effect.map((rows) =>
          Object.fromEntries(rows.map((row) => [row.turn_item_id, row.inline_work_output])),
        ),
      );
      yield* insert("html", "dynamic_tool", '{"output":{"htmlRender":{}}}');
      yield* insert("mcp-app", "dynamic_tool", '{"output":{"cocodeMcpApp":{}}}');
      yield* insert("image", "dynamic_tool", '{"viewedImagePath":"/preview.png"}');
      yield* insert("delegate", "dynamic_tool", '{"toolName":"mcp__cocode__delegate_task"}');
      yield* insert("legacy-message", "dynamic_tool", '{"output":"sentMessage"}');
      yield* insert("command", "command_execution", '{"output":"htmlRender"}');
      yield* insert("malformed", "dynamic_tool", "{old");
      assert.deepEqual(yield* runMigrations({ toMigrationInclusive: 98 }), [
        [98, "TurnItemInlineWorkOutput"],
      ]);
      const backfill = {
        command: 0,
        delegate: 1,
        html: 1,
        image: 1,
        "legacy-message": 1,
        malformed: 0,
        "mcp-app": 1,
      };
      assert.deepEqual(yield* reads, backfill);

      yield* insert("send", "dynamic_tool", '{"toolName":"mcp__cocode__send_to_user"}');
      yield* sql`UPDATE orchestration_v2_projection_turn_items
      SET payload_json = '{"output":"ordinary"}' WHERE turn_item_id = 'html'`;
      yield* sql`UPDATE orchestration_v2_projection_turn_items
      SET type = 'dynamic_tool' WHERE turn_item_id = 'command'`;
      assert.deepEqual(yield* reads, { ...backfill, command: 1, html: 0, send: 1 });
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);
