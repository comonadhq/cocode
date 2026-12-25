import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@cocode/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import {
  LOCAL_LAUNCHING_THREAD,
  NAMES_UNLISTED_FILE,
} from "../../orchestration-v2/attachmentCount.ts";
import { runMigrations } from "../Migrations.ts";

const at = "2026-12-01T00:00:00.000Z";
const file = { type: "file", id: "stored", name: "a.txt", mimeType: "text/plain", sizeBytes: 3 };

const message = (id: string, fields: object) => ({
  id,
  threadId: "thread-a",
  runId: null,
  nodeId: null,
  role: "user",
  createdBy: "user",
  creationSource: "web",
  text: "Text",
  attachments: [],
  streaming: false,
  createdAt: at,
  updatedAt: at,
  ...fields,
});

const item = (id: string, type: string, fields: object) => ({
  id,
  threadId: "thread-a",
  runId: null,
  nodeId: null,
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal: 1,
  status: "completed",
  title: null,
  startedAt: null,
  completedAt: null,
  updatedAt: at,
  type,
  ...fields,
});

const tool = (id: string, toolName: string, output: unknown, fields: object = {}) =>
  item(id, "dynamic_tool", { toolName, input: {}, output, ...fields });

const image = { type: "image", mimeType: "image/png", data: "iVBORw0KGgo=" };
const screenshotPath = "/data/userdata/browser-artifacts/browser-screenshot-one.png";
const deeperThanSqliteReads = JSON.parse(`${"[".repeat(1_100)}${"]".repeat(1_100)}`) as unknown;

it.effect("counts what each stored record holds or shows, over more than one page of rows", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* runMigrations({ toMigrationInclusive: 186 });
    const insertMessage = (id: string, payload: string) => sql`
      INSERT INTO orchestration_v2_projection_messages (
        message_id, thread_id, role, streaming, created_at, updated_at, payload_json
      ) VALUES (${id}, 'thread-a', 'user', 0, ${at}, ${at}, ${payload})
    `;
    const insertItem = (id: string, type: string, payload: string) => sql`
      INSERT INTO orchestration_v2_projection_turn_items (
        turn_item_id, thread_id, ordinal, type, status, updated_at, payload_json
      ) VALUES (${id}, 'thread-a', 1, ${type}, 'completed', ${at}, ${payload})
    `;
    const messages = [
      message("file", { attachments: [file] }),
      message("plain", { text: 'Writes "attachments":[{ and image' }),
      message("reply", {
        role: "assistant",
        mediaSizes: { "a.png": { width: 1, height: 1 }, "b.png": { width: 1, height: 1 } },
      }),
    ];
    for (const row of messages) yield* insertMessage(row.id, JSON.stringify(row));
    yield* insertMessage("broken", '{"attachments":[{');

    const items = [
      item("answer", "user_input_request", {
        requestId: "request",
        questions: [],
        questionAnswer: {
          requestId: "request",
          answers: {},
          attachmentsByQuestionId: { question: [file] },
        },
      }),
      tool("image", "mcp__cocode__device_screenshot", { content: [image, image] }),
      tool("page", "mcp__cocode__html_render", {
        htmlRender: { attachmentId: "page", title: "Report", height: 400 },
      }),
      tool("page-in-text", "mcp__cocode__html_render", [
        {
          type: "text",
          text: '{"htmlRender":{"attachmentId":"page","title":"Report","height":400}}',
        },
      ]),
      tool("recording", "mcp__cocode__preview_recording_stop", { id: "recording" }),
      tool("saved", "mcp__cocode__preview_snapshot", { screenshotPath }),
      tool("saved-and-opened", "Read", {}, { viewedImagePath: screenshotPath }),
      tool("saved-and-kept", "Read", [image], { viewedImagePath: screenshotPath }),
      tool("app", "mcp__maps__show", { cocodeMcpApp: { attachmentId: "app" } }),
      tool("app-with-image", "mcp__maps__show", {
        content: [image],
        structuredContent: { cocodeMcpApp: { attachmentId: "app" } },
      }),
      tool("opened", "Read", { content: [{ type: "image", mimeType: "image/png" }] }),
      tool("deep", "Read", { content: [image], structuredContent: deeperThanSqliteReads }),
      item("mirror", "user_message", {
        createdBy: "user",
        creationSource: "web",
        messageId: "file",
        inputIntent: "turn_start",
        text: "Text",
        attachments: [file],
      }),
      ...Array.from({ length: 200 }, (_, index) => tool(`more-${index}`, "Read", [image])),
    ];
    for (const row of items) yield* insertItem(row.id, row.type, JSON.stringify(row));
    yield* insertItem("broken", "dynamic_tool", '{"output":{"type":"image"');
    const insertThread = (id: string, payload: string) => sql`
      INSERT INTO orchestration_v2_projection_threads (
        thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
        created_at, updated_at, payload_json
      ) VALUES (${id}, 'project', 'Title', 'codex', 'full-access', 'default', ${at}, ${at}, ${payload})
    `;
    yield* insertThread("alone", "{}");
    yield* insertThread("launched", '{"launchedFrom":{"threadId":"thread-a"}}');
    yield* insertThread(
      "launched-elsewhere",
      '{"launchedFrom":{"threadId":"thread-a","environmentId":"studio"}}',
    );
    yield* insertThread("broken", '{"launchedFrom":{');

    assert.deepEqual(yield* runMigrations({ toMigrationInclusive: 187 }), [
      [187, "AttachmentCount"],
    ]);

    assert.deepEqual(
      yield* sql`SELECT message_id AS id, attachment_count AS count
        FROM orchestration_v2_projection_messages ORDER BY id`,
      [
        { id: "broken", count: 0 },
        { id: "file", count: 1 },
        { id: "plain", count: 0 },
        { id: "reply", count: 2 },
      ],
    );
    assert.deepEqual(
      yield* sql`SELECT turn_item_id AS id, attachment_count AS count
        FROM orchestration_v2_projection_turn_items WHERE id NOT GLOB 'more-*' ORDER BY id`,
      [
        { id: "answer", count: 1 },
        { id: "app", count: 0 },
        { id: "app-with-image", count: 1 },
        { id: "broken", count: 0 },
        { id: "deep", count: 1 },
        { id: "image", count: 2 },
        { id: "mirror", count: 0 },
        { id: "opened", count: 0 },
        { id: "page", count: 1 },
        { id: "page-in-text", count: 1 },
        { id: "recording", count: 1 },
        { id: "saved", count: 1 },
        { id: "saved-and-kept", count: 1 },
        { id: "saved-and-opened", count: 0 },
      ],
    );
    assert.deepEqual(
      yield* sql`SELECT turn_item_id AS id FROM orchestration_v2_projection_turn_items
          INDEXED BY orchestration_v2_projection_turn_items_unlisted_file_idx
        WHERE ${sql.literal(NAMES_UNLISTED_FILE)} ORDER BY id`,
      [{ id: "app" }, { id: "app-with-image" }, { id: "saved-and-opened" }],
    );
    assert.deepEqual(
      yield* sql`SELECT SUM(attachment_count) AS count
        FROM orchestration_v2_projection_turn_items WHERE turn_item_id GLOB 'more-*'`,
      [{ count: 200 }],
    );
    assert.deepEqual(
      yield* sql`SELECT thread_id AS id FROM orchestration_v2_projection_threads
          INDEXED BY orchestration_v2_projection_threads_launched_from_idx
        WHERE ${sql.literal(LOCAL_LAUNCHING_THREAD)} IS NOT NULL`,
      [{ id: "launched" }],
    );
    assert.deepEqual(
      yield* sql`SELECT name FROM pragma_table_info('thread_attachment_previews') ORDER BY cid`,
      [
        { name: "record_id" },
        { name: "entry_key" },
        { name: "source_revision" },
        { name: "mime_type" },
        { name: "width" },
        { name: "height" },
        { name: "created_at" },
        { name: "bytes" },
      ],
    );
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);
