import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { stripUnservedToolOutputImageBytes } from "../../orchestration-v2/toolOutputImageBytes.ts";

const KEY_PAGE_SIZE = 200;
const isToolOutput = Schema.is(
  Schema.Struct({ type: Schema.Literal("dynamic_tool"), output: Schema.Unknown }),
);

function strippedPayloadJson(payloadJson: string): string | undefined {
  const item: unknown = JSON.parse(payloadJson);
  if (!isToolOutput(item)) return undefined;
  const stripped = stripUnservedToolOutputImageBytes(item);
  return stripped === item ? undefined : JSON.stringify(stripped);
}

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  let afterItemId = "";
  while (true) {
    const rows = yield* sql<{ readonly turn_item_id: string }>`
      SELECT turn_item_id FROM orchestration_v2_projection_turn_items
      WHERE turn_item_id > ${afterItemId} AND type = 'dynamic_tool'
        AND instr(payload_json, 'image') > 0 AND json_valid(payload_json)
      ORDER BY turn_item_id LIMIT ${KEY_PAGE_SIZE}
    `;
    for (const row of rows) {
      const [item] = yield* sql<{ readonly payload_json: string }>`
        SELECT payload_json FROM orchestration_v2_projection_turn_items
        WHERE turn_item_id = ${row.turn_item_id}
      `;
      const stripped = item && strippedPayloadJson(item.payload_json);
      if (stripped === undefined) continue;
      yield* sql`
        UPDATE orchestration_v2_projection_turn_items SET payload_json = ${stripped}
        WHERE turn_item_id = ${row.turn_item_id}
      `;
    }
    const last = rows.at(-1);
    if (last === undefined || rows.length < KEY_PAGE_SIZE) break;
    afterItemId = last.turn_item_id;
  }

  let afterSequence = 0;
  while (true) {
    const rows = yield* sql<{ readonly sequence: number }>`
      SELECT sequence FROM orchestration_events
      WHERE sequence > ${afterSequence} AND application_event_version = 2
        AND aggregate_kind = 'thread' AND event_type = 'turn-item.updated'
        AND instr(payload_json, 'image') > 0 AND json_valid(payload_json)
        AND json_extract(payload_json, '$.type') = 'dynamic_tool'
      ORDER BY sequence LIMIT ${KEY_PAGE_SIZE}
    `;
    for (const row of rows) {
      const [event] = yield* sql<{ readonly payload_json: string }>`
        SELECT payload_json FROM orchestration_events WHERE sequence = ${row.sequence}
      `;
      const stripped = event && strippedPayloadJson(event.payload_json);
      if (stripped === undefined) continue;
      yield* sql`
        UPDATE orchestration_events SET payload_json = ${stripped} WHERE sequence = ${row.sequence}
      `;
    }
    const last = rows.at(-1);
    if (last === undefined || rows.length < KEY_PAGE_SIZE) break;
    afterSequence = last.sequence;
  }
});
