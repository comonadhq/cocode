import { MessageId, RuntimeRequestId, ThreadId, TurnItemId } from "@cocode/contracts/baseSchemas";
import {
  type ChatAttachment,
  type StoredThreadAttachmentKey,
  ChatFileAttachment,
  ChatImageAttachment,
} from "@cocode/contracts/chatAttachment";
import {
  type ComposerContextRecord,
  ComposerContextId,
  type OrchestrationMessageContext,
} from "@cocode/contracts/composerContext";
import {
  OrchestrationV2ConversationMessage,
  OrchestrationV2TurnItem,
} from "@cocode/contracts/orchestrationV2";
import { assert, describe, it } from "@effect/vitest";
import * as Arbitrary from "effect/Arbitrary";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  attachmentsOf,
  storedFilesOf,
  attachmentKindFromToolName,
  savedScreenshotOf,
  shownImagesOf,
  shownScreenshotKeys,
  withoutAttachments,
} from "./threadAttachments.ts";
import { toolOutputImages } from "./toolOutput.ts";

type Rec = OrchestrationV2ConversationMessage | OrchestrationV2TurnItem;

const RUNS = 1_000;
const OPENED_PATH = "/private/tmp/opened.png";
const SCREENSHOT = "browser-screenshot-orders.png";
const SCREENSHOT_PATH = `/data/userdata/browser-artifacts/${SCREENSHOT}`;
const PAGE_SOURCE = "<p>page source</p>";
const now = DateTime.makeUnsafe(0);
const threadId = ThreadId.make("thread:one");

const literals = <const Values extends ReadonlyArray<string>>(values: Values) =>
  Arbitrary.schema(Schema.Literals(values));
const fileId = literals(["stored-a", "stored-b", "stored-c", "stored-d"]);
const flag = Arbitrary.schema(Schema.Boolean);

const attachments = Arbitrary.array(
  Arbitrary.map(
    Arbitrary.all({ id: fileId, type: literals(["image", "file", "video", "later"]) }),
    ({ id, type }): ChatAttachment =>
      type === "image"
        ? { type, id, name: `${id}.png`, mimeType: "image/png", sizeBytes: 3 }
        : type === "later"
          ? { type, id, name: `${id}.later`, mimeType: "later/type", sizeBytes: 3 }
          : {
              type: "file",
              id,
              name: `${id}.bin`,
              mimeType: type === "video" ? "video/mp4" : "text/plain",
              sizeBytes: 3,
            },
  ),
  { maxLength: 5 },
);

const bound = (id: string) => ({
  label: `${id} label`,
  attachmentId: id,
  name: `${id}.png`,
  mimeType: "image/png",
  sizeBytes: 3,
});

const context = Arbitrary.map(
  Arbitrary.array(
    Arbitrary.all({ id: fileId, kind: literals(["image", "file", "annotation", "mention"]) }),
    { maxLength: 6 },
  ),
  (entries): OrchestrationMessageContext => ({
    version: 1,
    records: entries.map(({ id, kind }, index): ComposerContextRecord => {
      const base = { version: 1 as const, contextId: ComposerContextId.make(`ctx-${index}`) };
      switch (kind) {
        case "image":
          return { ...base, ...bound(id), kind };
        case "file":
          return { ...base, ...bound(id), kind };
        case "annotation":
          return {
            ...base,
            kind: "preview-annotation",
            label: "Note",
            annotationId: "note",
            pageUrl: "https://example.com",
            pageTitle: null,
            comment: "",
            targetSummary: "",
            styleChanges: [],
            screenshotContextId: ComposerContextId.make("ctx-0"),
          };
        case "mention":
          return { ...base, kind, label: "file.ts", path: "src/file.ts" };
      }
    }),
  }),
);

const mediaSizes = Arbitrary.map(
  Arbitrary.array(literals([SCREENSHOT_PATH, "/tmp/shown.png", "docs/flow.png"]), { maxLength: 3 }),
  (paths) => Object.fromEntries(paths.map((path) => [path, { width: 2, height: 1 }])),
);

const messages = Arbitrary.map(
  Arbitrary.all({
    role: literals(["user", "assistant"]),
    createdBy: literals(["user", "agent"]),
    attachments,
    context,
    mediaSizes,
  }),
  (generated): OrchestrationV2ConversationMessage => ({
    ...generated,
    creationSource: "web",
    id: MessageId.make("message:one"),
    threadId,
    runId: null,
    nodeId: null,
    text: "Text",
    streaming: false,
    createdAt: now,
    updatedAt: now,
  }),
);

const itemBase = {
  id: TurnItemId.make("turn-item:run:1:tool:2"),
  threadId,
  runId: null,
  nodeId: null,
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal: 0,
  status: "completed" as const,
  title: null,
  startedAt: now,
  completedAt: now,
  updatedAt: now,
};

const messageItems = Arbitrary.map(
  Arbitrary.all({ fromUser: flag, attachments, context, mediaSizes }),
  ({ fromUser, attachments, context, mediaSizes }): OrchestrationV2TurnItem =>
    fromUser
      ? {
          ...itemBase,
          type: "user_message",
          createdBy: "user",
          creationSource: "web",
          messageId: MessageId.make("message:one"),
          inputIntent: "turn_start",
          text: "Text",
          attachments,
          context,
        }
      : {
          ...itemBase,
          type: "assistant_message",
          messageId: MessageId.make("message:one"),
          text: "Text",
          streaming: false,
          attachments,
          mediaSizes,
        },
);

const isAnswerFile = Schema.is(Schema.Union([ChatImageAttachment, ChatFileAttachment]));

const answers = Arbitrary.map(
  Arbitrary.all({ answered: flag, first: attachments, second: attachments }),
  ({ answered, first, second }): OrchestrationV2TurnItem => ({
    ...itemBase,
    type: "user_input_request",
    requestId: RuntimeRequestId.make("request:one"),
    questions: [],
    questionAnswer: answered
      ? {
          requestId: "request:one",
          answers: {},
          attachmentsByQuestionId: {
            first: first.filter(isAnswerFile),
            second: second.filter(isAnswerFile),
          },
        }
      : undefined,
  }),
);

const imageShapes = Arbitrary.array(literals(["mcp", "claude", "stripped", "svg"]), {
  maxLength: 11,
});

const imageBlock = (shape: "mcp" | "claude" | "stripped" | "svg", index: number) => {
  const data = `bytes+${index}+`;
  switch (shape) {
    case "mcp":
      return { type: "image", mimeType: "image/png", data };
    case "claude":
      return { type: "image", source: { type: "base64", media_type: "image/webp", data } };
    case "stripped":
      return { type: "image", mimeType: "image/png" };
    case "svg":
      return { type: "image", mimeType: "image/svg+xml", data: "vector" };
  }
};

const envelopes = [
  "bare",
  "json",
  "blocks",
  "content",
  "structured",
  "mirrored",
  "terminal",
] as const;

const wrap = (
  envelope: (typeof envelopes)[number],
  result: unknown,
  images: ReadonlyArray<unknown>,
): unknown => {
  const text = JSON.stringify(result);
  const textBlock = { type: "text", text };
  switch (envelope) {
    case "bare":
      return result;
    case "json":
      return text;
    case "blocks":
      return [textBlock, ...images];
    case "content":
      return { content: [...images, textBlock] };
    case "structured":
      return { content: [{ type: "text", text: "Done" }, ...images], structuredContent: result };
    case "mirrored":
      return { content: text, structuredContent: result };
    case "terminal":
      return { output: `12:00 exit 0\nCommand output:\n${text}` };
  }
};

const tools = Arbitrary.map(
  Arbitrary.all({
    toolName: literals([
      "cocode.html_render",
      "mcp__cocode__html_render",
      "execute",
      "mcp__cocode__preview_recording_stop",
      "mcp__cocode__device_screenshot",
      "mcp__cocode__preview_snapshot",
      "Read",
    ]),
    result: literals(["page", "recording", "text"]),
    envelope: literals(envelopes),
    imageShapes,
    id: fileId,
    viewedImagePath: Arbitrary.map(literals(["none", OPENED_PATH, SCREENSHOT_PATH]), (path) =>
      path === "none" ? undefined : path,
    ),
    saved: flag,
  }),
  ({
    toolName,
    result,
    envelope,
    imageShapes,
    id,
    viewedImagePath,
    saved,
  }): OrchestrationV2TurnItem => ({
    ...itemBase,
    type: "dynamic_tool",
    toolName,
    viewedImagePath,
    input: toolName.endsWith("html_render")
      ? { title: "Page", html: PAGE_SOURCE }
      : { path: "/tmp/one.png" },
    output: wrap(
      envelope,
      result === "page"
        ? { htmlRender: { attachmentId: id, title: "Page", height: 200 }, message: "Shown" }
        : result === "recording"
          ? { id, path: `/files/${id}.mp4`, mimeType: "video/mp4", sizeBytes: 3 }
          : { title: "Orders", ...(saved ? { screenshotPath: SCREENSHOT_PATH } : {}) },
      imageShapes.map(imageBlock),
    ),
  }),
);

const isMessage = Schema.is(OrchestrationV2ConversationMessage);
const isTurnItem = Schema.is(OrchestrationV2TurnItem);
const chosen = Arbitrary.array(flag, { minLength: 12, maxLength: 12 });

const entriesOf = (record: Rec) => [
  ...attachmentsOf(record),
  ...("output" in record
    ? shownScreenshotKeys(record, new Set([SCREENSHOT])).map((key) => ({ key }))
    : []),
];

const choose = (
  record: Rec,
  picks: ReadonlyArray<boolean>,
): ReadonlySet<StoredThreadAttachmentKey> =>
  new Set(entriesOf(record).flatMap(({ key }, index) => (picks[index] === true ? [key] : [])));

const isStoredFile = (key: string) => key.startsWith("attachment:");

const secretOf = (record: Rec, { asset }: ReturnType<typeof attachmentsOf>[number]) => {
  if (asset._tag === "attachment") return asset.attachmentId;
  return asset._tag === "tool-output-image" && "output" in record
    ? (toolOutputImages(record.output)[asset.index]?.data ?? "missing")
    : SCREENSHOT_PATH;
};

const sources: ReadonlyArray<readonly [string, Arbitrary.Arbitrary<Rec>]> = [
  ["message", messages],
  ["message turn item", messageItems],
  ["question answer", answers],
  ["tool result", tools],
];

describe.each(sources)("attachments of a %s", (_name, records) => {
  const options = { arbitrary: { runs: RUNS, size: 12 } };

  it.prop(
    "[control:attachments-count-law] a removal leaves exactly the other attachments",
    { record: records, picks: chosen },
    ({ record, picks }) => {
      const keys = choose(record, picks);
      assert.deepEqual(
        entriesOf(withoutAttachments(record, keys)),
        entriesOf(record).filter(({ key }) => !keys.has(key)),
      );
    },
    options,
  );

  it.prop(
    "a repeated removal changes nothing",
    { record: records, picks: chosen },
    ({ record, picks }) => {
      const keys = choose(record, picks);
      const once = withoutAttachments(record, keys);
      assert.strictEqual(withoutAttachments(once, keys), once);
    },
    options,
  );

  it.prop(
    "two removals equal one removal of both key sets, in either order",
    { record: records, left: chosen, right: chosen },
    ({ record, left, right }) => {
      const a = choose(record, left);
      const b = choose(record, right);
      const both = withoutAttachments(record, new Set([...a, ...b]));
      assert.deepEqual(withoutAttachments(withoutAttachments(record, a), b), both);
      assert.deepEqual(withoutAttachments(withoutAttachments(record, b), a), both);
    },
    options,
  );

  it.prop(
    "a removed file leaves no id, name, source or bytes outside its marker",
    { record: records, picks: chosen },
    ({ record, picks }) => {
      const keys = choose(record, picks);
      const { removedAttachments: _markers, ...rest } = {
        removedAttachments: [],
        ...withoutAttachments(record, keys),
      };
      const stored = JSON.stringify(rest);
      for (const attachment of attachmentsOf(record)) {
        const { key, kind } = attachment;
        const textCanStillNameIt = key.startsWith("saved-screenshot:");
        if (!keys.has(key) || textCanStillNameIt) continue;
        assert.notInclude(stored, secretOf(record, attachment));
        if (kind === "page" && "toolName" in record && record.toolName !== "execute")
          assert.notInclude(stored, PAGE_SOURCE);
      }
    },
    options,
  );

  it.prop(
    "an opened image and a saved screenshot keep their path until the last image goes",
    { record: records, picks: chosen },
    ({ record, picks }) => {
      if ("role" in record || record.type !== "dynamic_tool") return;
      const keys = choose(record, picks);
      const images = entriesOf(record).filter(({ key }) => !isStoredFile(key));
      const isLastImage = images.length > 0 && images.every(({ key }) => keys.has(key));
      const next = withoutAttachments(record, keys);
      assert.strictEqual(
        "viewedImagePath" in next ? next.viewedImagePath : "missing",
        isLastImage ? undefined : record.viewedImagePath,
      );
      const everyImage = new Set(images.map(({ key }) => key));
      assert.strictEqual(
        savedScreenshotOf(record, keys),
        isLastImage ? savedScreenshotOf(record, everyImage) : undefined,
      );
    },
    options,
  );

  it.prop(
    "a removal keeps a valid record and the position of each tool image",
    { record: records, picks: chosen },
    ({ record, picks }) => {
      const next = withoutAttachments(record, choose(record, picks));
      assert.isTrue("role" in next ? isMessage(next) : isTurnItem(next));
      const notes = "context" in next ? (next.context?.records ?? []) : [];
      const contextIds = notes.map(({ contextId }) => contextId);
      for (const note of notes) {
        if ("screenshotContextId" in note && note.screenshotContextId !== undefined)
          assert.include(contextIds, note.screenshotContextId);
      }
      if (!("output" in record) || !("output" in next)) return;
      assert.deepEqual(
        toolOutputImages(next.output).map(({ mimeType }) => mimeType),
        toolOutputImages(record.output).map(({ mimeType }) => mimeType),
      );
    },
    options,
  );
});

it.effect("generates every place an attachment can hide", () =>
  Effect.gen(function* () {
    const seen = new Set<string>();
    for (const [name, records] of sources) {
      for (const record of yield* Arbitrary.sampleEffect(records, {
        count: 500,
        size: 12,
        seed: 1,
      })) {
        for (const { key, kind } of attachmentsOf(record))
          seen.add(`${name}: ${key.split(":")[0]} ${kind}`);
      }
    }
    assert.deepEqual([...seen].sort(), [
      "message turn item: attachment file",
      "message turn item: attachment image",
      "message turn item: attachment video",
      "message turn item: saved-screenshot image",
      "message: attachment file",
      "message: attachment image",
      "message: attachment video",
      "message: saved-screenshot image",
      "question answer: attachment file",
      "question answer: attachment image",
      "question answer: attachment video",
      "tool result: attachment page",
      "tool result: attachment video",
      "tool result: saved-screenshot image",
      "tool result: tool-image image",
    ]);
  }),
);

it("lists each local image of a finished reply once for each message", () => {
  const shown = (id: string) =>
    shownImagesOf({
      id: MessageId.make(id),
      threadId,
      mediaSizes: {
        "/tmp/orders.png": { width: 2, height: 1 },
        "docs/flow.png": { width: 1, height: 1 },
      },
    });
  assert.deepEqual(
    shown("message:one").map(({ name, asset, userFilePath }) => ({ name, asset, userFilePath })),
    ["/tmp/orders.png", "docs/flow.png"].map((path) => ({
      name: path.split("/").at(-1) ?? "",
      asset: { _tag: "media-file" as const, threadId, path },
      userFilePath: path,
    })),
  );
  const keys = [...shown("message:one"), ...shown("message:two")].map(({ key }) => key);
  assert.strictEqual(new Set(keys).size, 4);
  assert.match(keys[0] ?? "", /^shown-image:[0-9a-f]{16}:message:one$/);
});

const toolItem = (toolName: string, output: unknown): OrchestrationV2TurnItem => ({
  ...itemBase,
  type: "dynamic_tool",
  toolName,
  input: {},
  output,
});

it.each([
  ["another tool", "mcp__other__preview_snapshot", SCREENSHOT_PATH],
  ["a private file", "mcp__cocode__preview_snapshot", "/Users/me/.ssh/id_ed25519"],
  ["another folder", "mcp__cocode__preview_snapshot", "/tmp/browser-screenshot-orders.png"],
  [
    "a file under the folder name",
    "mcp__cocode__preview_snapshot",
    `${SCREENSHOT_PATH}/../../secret.png`,
  ],
])("trusts no screenshot path from %s", (_name, toolName, screenshotPath) => {
  assert.deepEqual(attachmentsOf(toolItem(toolName, { screenshotPath })), []);
});

it("reads the size of an image whose data is mostly padding", () => {
  const data = `${"=".repeat(1_000_000)}A`;
  const item = toolItem("Read", [{ type: "image", mimeType: "image/png", data }]);
  assert.deepEqual(
    attachmentsOf(item).map(({ sizeBytes }) => sizeBytes),
    [750_000],
  );
});

it.each([
  ["without the bytes", "Read", [{ type: "image", mimeType: "image/png" }], ["tool-image:0:"]],
  ["with no image block", "view_image", { path: SCREENSHOT_PATH }, ["tool-image:0:"]],
  ["with the bytes", "Read", [{ type: "image", mimeType: "image/png", data: "AAAA" }], []],
  ["that saved it", "mcp__cocode__preview_snapshot", { screenshotPath: SCREENSHOT_PATH }, []],
])(
  "a row that opened a saved screenshot, %s, shows its file: %s",
  (_name, toolName, output, keys) => {
    const item = { ...toolItem(toolName, output), viewedImagePath: SCREENSHOT_PATH };
    assert.deepEqual(
      shownScreenshotKeys(item, new Set([SCREENSHOT])),
      keys.map((prefix) => `${prefix}${item.id}`),
    );
  },
);

it.each(["cocode_thread_attach", "mcp__cocode__cocode_thread_attach", "execute"])(
  "[control:attachments-published-count-law] %s retains exactly the unremoved files",
  (toolName) => {
    const pair = [
      { id: "a", type: "image", name: "a.png", mimeType: "image/png", sizeBytes: 4 },
      { id: "b", type: "file", name: "b.mp4", mimeType: "video/mp4", sizeBytes: 7 },
    ];
    const item = toolItem(toolName, { publishedAttachments: pair });
    assert.isNull(attachmentKindFromToolName(toolName));
    assert.deepEqual(
      attachmentsOf(item).map((a) => a.kind),
      ["image", "video"],
    );
    for (const keys of [
      [],
      ["attachment:a"],
      ["attachment:b"],
      ["attachment:a", "attachment:b"],
    ] as const) {
      const rest = withoutAttachments(item, new Set<StoredThreadAttachmentKey>(keys));
      const ids = pair
        .filter((a) => !keys.some((k) => k === "attachment:" + a.id))
        .map((a) => a.id);
      assert.deepEqual(storedFilesOf(rest), ids);
      assert.deepEqual(
        attachmentsOf(rest).map((a) => a.key),
        ids.map((id) => "attachment:" + id),
      );
    }
  },
);
