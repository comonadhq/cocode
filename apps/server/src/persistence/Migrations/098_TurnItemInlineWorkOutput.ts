import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const inlineOutput = (source: "row" | "trigger") => {
    const type = sql.literal(source === "row" ? "type" : "NEW.type");
    const payload = sql.literal(source === "row" ? "payload_json" : "NEW.payload_json");
    return sql`
      ${type} = 'dynamic_tool' AND (
        ${payload} LIKE '%htmlRender%' OR ${payload} LIKE '%cocodeMcpApp%'
        OR ${payload} LIKE '%"viewedImagePath"%'
        OR ${payload} LIKE '%"toolName":"%delegate_task"%'
        OR ${payload} LIKE '%"toolName":"%send_to_user"%'
        OR ${payload} LIKE '%sentMessage%'
      )
    `;
  };
  yield* sql`
    ALTER TABLE orchestration_v2_projection_turn_items
    ADD COLUMN inline_work_output INTEGER NOT NULL DEFAULT 0 CHECK (inline_work_output IN (0, 1))
  `;
  yield* sql`
    UPDATE orchestration_v2_projection_turn_items
    SET inline_work_output = 1
    WHERE ${inlineOutput("row")}
  `;
  const syncInlineOutput = sql`
    WHEN NEW.inline_work_output <> (${inlineOutput("trigger")})
    BEGIN
      UPDATE orchestration_v2_projection_turn_items
      SET inline_work_output = NOT NEW.inline_work_output
      WHERE rowid = NEW.rowid;
    END
  `;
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
