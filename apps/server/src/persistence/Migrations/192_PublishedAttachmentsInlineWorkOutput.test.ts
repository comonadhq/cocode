import { omitToolOutputFile } from "@cocode/shared/toolOutput";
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
      yield* runMigrations({ toMigrationInclusive: 191 });
      yield* sql`
        INSERT INTO orchestration_v2_projection_threads (
          thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
          created_at, updated_at, payload_json
        ) VALUES ('thread-a', 'p', 'A', 'codex', 'full-access', 'default',
          '2026-12-15', '2026-12-27', '{}')
      `;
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
      yield* insert("malformed", '{"publishedAttachments":', 0);
      const flags = sql<{ turn_item_id: string; inline_work_output: number }>`
        SELECT turn_item_id, inline_work_output FROM orchestration_v2_projection_turn_items
      `.pipe(
        Effect.map((rows) =>
          Object.fromEntries(rows.map((row) => [row.turn_item_id, row.inline_work_output])),
        ),
      );
      assert.deepEqual(yield* flags, {
        "attach-tool": 0,
        "attach-execute": 0,
        "widget-tool": 0,
        "widget-execute": 0,
        malformed: 0,
      });
      yield* runMigrations({ toMigrationInclusive: 192 });
      yield* insert("fresh", '{"toolName":"cocode_thread_attach"}', 0);
      yield* insert("ordinary", '{"toolName":"mcp__cocode__cocode_thread_attachments"}', 0);

      const expected = {
        "attach-tool": 1,
        "attach-execute": 1,
        "widget-tool": 1,
        "widget-execute": 1,
        malformed: 0,
        ordinary: 0,
        fresh: 1,
      };
      assert.deepEqual(yield* flags, expected);
      const publication = {
        publishedAttachments: [
          { id: "a", type: "file", name: "a.txt", mimeType: "text/plain", sizeBytes: 1 },
        ],
      };
      for (const output of [publication, omitToolOutputFile(publication, "a")]) {
        yield* sql`UPDATE orchestration_v2_projection_turn_items SET payload_json = ${JSON.stringify({ toolName: "execute", output })} WHERE turn_item_id = 'attach-execute'`;
        assert.deepEqual(yield* flags, expected);
      }
      for (const marker of [{ publishedAttachments: [] }, { homeWidgetId: "w1" }]) {
        yield* sql`UPDATE orchestration_v2_projection_turn_items SET payload_json = ${JSON.stringify({ toolName: "execute", output: marker })} WHERE turn_item_id = 'ordinary'`;
        assert.deepEqual(yield* flags, { ...expected, ordinary: 1 });
        yield* sql`UPDATE orchestration_v2_projection_turn_items SET payload_json = '{"toolName":"execute"}' WHERE turn_item_id = 'ordinary'`;
        assert.deepEqual(yield* flags, expected);
      }
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);
