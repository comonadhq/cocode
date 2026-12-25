import {
  OrchestrationV2ConversationMessageJson,
  OrchestrationV2TurnItemJson,
} from "@cocode/contracts/orchestrationV2";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import {
  attachmentCountOf,
  ITEM_ATTACHMENT_TIME,
  ITEM_IMAGE_PATH,
  ITEM_TOOL_NAME,
  LOCAL_LAUNCHING_THREAD,
  NAMES_UNLISTED_FILE,
  namesNoFileIn,
} from "../../orchestration-v2/attachmentCount.ts";

const ROW_PAGE_SIZE = 200;

const decodeMessage = Schema.decodeUnknownOption(
  Schema.fromJsonString(OrchestrationV2ConversationMessageJson),
);
const decodeTurnItem = Schema.decodeUnknownOption(
  Schema.fromJsonString(OrchestrationV2TurnItemJson),
);

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const tables = [
    {
      name: "orchestration_v2_projection_messages",
      recordId: "message_id",
      mayHoldAttachment: sql`(
        instr(payload_json, '"attachments":[{') > 0 OR instr(payload_json, '"mediaSizes":{"') > 0
      )`,
      countOf: (payload: string) => Option.map(decodeMessage(payload), attachmentCountOf),
    },
    {
      name: "orchestration_v2_projection_turn_items",
      recordId: "turn_item_id",
      mayHoldAttachment: sql`(
        type = 'user_input_request' AND instr(payload_json, '"attachmentsByQuestionId":{"') > 0
        OR type = 'dynamic_tool' AND (
          instr(payload_json, '"type":"image"') > 0
          OR instr(payload_json, '"screenshotPath"') > 0
          OR instr(payload_json, 'htmlRender') > 0
          OR instr(payload_json, 'preview_recording_stop') > 0
        )
      )`,
      countOf: (payload: string) => Option.map(decodeTurnItem(payload), attachmentCountOf),
    },
  ];

  for (const { name, mayHoldAttachment, countOf } of tables) {
    yield* sql`
      ALTER TABLE ${sql(name)} ADD COLUMN attachment_count INTEGER NOT NULL DEFAULT 0
    `;
    for (let afterRowid = 0; ;) {
      const rows = yield* sql<{ readonly row_id: number }>`
        SELECT rowid AS row_id FROM ${sql(name)}
        WHERE rowid > ${afterRowid} AND ${mayHoldAttachment}
        ORDER BY rowid LIMIT ${ROW_PAGE_SIZE}
      `;
      for (const { row_id: rowId } of rows) {
        const [row] = yield* sql<{ readonly payload_json: string }>`
          SELECT payload_json FROM ${sql(name)} WHERE rowid = ${rowId}
        `;
        const count = row === undefined ? 0 : Option.getOrElse(countOf(row.payload_json), () => 0);
        if (count === 0) continue;
        yield* sql`UPDATE ${sql(name)} SET attachment_count = ${count} WHERE rowid = ${rowId}`;
      }
      const last = rows.at(-1);
      if (last === undefined || rows.length < ROW_PAGE_SIZE) break;
      afterRowid = last.row_id;
    }
  }

  yield* sql`
    CREATE INDEX orchestration_v2_projection_messages_attachment_idx
    ON orchestration_v2_projection_messages(
      thread_id, created_at, message_id, run_id, attachment_count
    )
    WHERE attachment_count > 0
  `;
  yield* sql`
    CREATE INDEX orchestration_v2_projection_turn_items_attachment_idx
    ON orchestration_v2_projection_turn_items(
      thread_id,
      ${sql.literal(ITEM_ATTACHMENT_TIME)},
      turn_item_id,
      run_id,
      type,
      attachment_count,
      ${sql.literal(ITEM_TOOL_NAME)},
      ${sql.literal(ITEM_IMAGE_PATH)}
    )
    WHERE attachment_count > 0
  `;
  yield* sql`
    CREATE INDEX orchestration_v2_projection_turn_items_unlisted_file_idx
    ON orchestration_v2_projection_turn_items(thread_id, turn_item_id)
    WHERE ${sql.literal(NAMES_UNLISTED_FILE)}
  `;
  yield* sql`
    CREATE INDEX orchestration_v2_projection_threads_launched_from_idx
    ON orchestration_v2_projection_threads(${sql.literal(LOCAL_LAUNCHING_THREAD)})
    WHERE ${sql.literal(LOCAL_LAUNCHING_THREAD)} IS NOT NULL
  `;

  yield* sql`
    CREATE TABLE thread_attachment_previews (
      record_id TEXT NOT NULL,
      entry_key TEXT NOT NULL,
      source_revision TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      width INTEGER NOT NULL,
      height INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      bytes BLOB NOT NULL,
      PRIMARY KEY (record_id, entry_key)
    )
  `;
  for (const { name, recordId } of tables) {
    const ofRecord = sql`record_id = OLD.${sql(recordId)}`;
    yield* sql`
      CREATE TRIGGER ${sql(`${name}_previews_delete`)}
      AFTER DELETE ON ${sql(name)} WHEN OLD.attachment_count > 0
      BEGIN
        DELETE FROM thread_attachment_previews WHERE ${ofRecord};
      END
    `;
    yield* sql`
      CREATE TRIGGER ${sql(`${name}_previews_update`)}
      AFTER UPDATE OF payload_json, attachment_count ON ${sql(name)}
      WHEN OLD.attachment_count > 0
      BEGIN
        DELETE FROM thread_attachment_previews WHERE ${ofRecord} AND (
          NEW.attachment_count < OLD.attachment_count
          OR ${sql.literal(namesNoFileIn("NEW.payload_json"))}
        );
      END
    `;
  }
});
