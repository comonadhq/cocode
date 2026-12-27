import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const publication = (source: "row" | "trigger") => {
    const payload = sql.literal(source === "row" ? "payload_json" : "NEW.payload_json");
    return sql`(
      ${payload} LIKE '%"toolName":"%cocode_widget_set"%'
      OR ${payload} LIKE '%"toolName":"%cocode_thread_attach"%'
      OR ${payload} LIKE '%homeWidgetId%'
      OR ${payload} LIKE '%publishedAttachments%'
    ) AND json_valid(${payload})`;
  };
  yield* sql`
    UPDATE orchestration_v2_projection_turn_items
    SET inline_work_output = 1
    WHERE thread_id IN (
        SELECT thread_id FROM orchestration_v2_projection_threads WHERE updated_at >= '2026-12-15'
      )
      AND updated_at >= '2026-12-15' AND type = 'dynamic_tool' AND inline_work_output = 0
      AND ${publication("row")}
  `;
  const inlineOutput = sql`
    NEW.type = 'dynamic_tool' AND (
      NEW.payload_json LIKE '%htmlRender%' OR NEW.payload_json LIKE '%cocodeMcpApp%'
      OR NEW.payload_json LIKE '%"viewedImagePath"%'
      OR NEW.payload_json LIKE '%"toolName":"%delegate_task"%'
      OR NEW.payload_json LIKE '%"toolName":"%send_to_user"%'
      OR NEW.payload_json LIKE '%sentMessage%'
      OR (${publication("trigger")})
    )
  `;
  const syncInlineOutput = sql`
    WHEN NEW.inline_work_output <> (${inlineOutput})
    BEGIN
      UPDATE orchestration_v2_projection_turn_items
      SET inline_work_output = NOT NEW.inline_work_output
      WHERE rowid = NEW.rowid;
    END
  `;
  yield* sql`DROP TRIGGER IF EXISTS orchestration_v2_projection_turn_items_inline_output_insert`;
  yield* sql`DROP TRIGGER IF EXISTS orchestration_v2_projection_turn_items_inline_output_update`;
  yield* sql`
    CREATE TRIGGER orchestration_v2_projection_turn_items_inline_output_insert
    AFTER INSERT ON orchestration_v2_projection_turn_items
    ${syncInlineOutput}
  `;
  yield* sql`
    CREATE TRIGGER orchestration_v2_projection_turn_items_inline_output_update
    AFTER UPDATE OF type, payload_json ON orchestration_v2_projection_turn_items
    ${syncInlineOutput}
  `;
});
