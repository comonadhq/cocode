import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@cocode/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "../Migrations.ts";

it.effect(
  "keeps published attachments and home widgets classified as inline work output after migration 192",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 192 });
      const insert = (id: string, payload: string, inlineWorkOutput = 1) => sql`
        INSERT INTO orchestration_v2_projection_turn_items (
          turn_item_id, thread_id, ordinal, type, status, updated_at, payload_json, inline_work_output
        ) VALUES (
          ${id}, 'thread-a', 3, 'dynamic_tool', 'completed', '2026-12-27T00:00:00Z', ${payload}, ${inlineWorkOutput}
        )
      `;
      yield* insert("attach-tool", '{"toolName":"mcp__cocode__cocode_thread_attach"}', 1);
      yield* insert(
        "attach-execute",
        '{"toolName":"execute","output":{"publishedAttachments":[]}}',
        0,
      );
      yield* insert("widget-tool", '{"toolName":"mcp__cocode__cocode_widget_set"}', 1);
      yield* insert("widget-execute", '{"toolName":"execute","output":{"homeWidgetId":"w1"}}', 0);
      yield* insert("ordinary", '{"toolName":"mcp__cocode__cocode_thread_attachments"}', 0);

      const rows = yield* sql<{ turn_item_id: string; inline_work_output: number }>`
        SELECT turn_item_id, inline_work_output
        FROM orchestration_v2_projection_turn_items
        ORDER BY turn_item_id
      `;
      assert.deepEqual(
        Object.fromEntries(rows.map((row) => [row.turn_item_id, row.inline_work_output])),
        {
          "attach-execute": 1,
          "attach-tool": 1,
          ordinary: 0,
          "widget-execute": 1,
          "widget-tool": 1,
        },
      );
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);
