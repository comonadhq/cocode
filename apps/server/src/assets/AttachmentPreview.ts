// oxlint-disable effecttsgo/node-builtin-import -- the isolated decoder process is an external runtime boundary.
import * as NodeChildProcess from "node:child_process";
import * as NodeURL from "node:url";

import { ThreadId } from "@cocode/contracts/baseSchemas";
import type { ThreadAttachmentKey } from "@cocode/contracts/chatAttachment";
import {
  OrchestrationV2ConversationMessageJson,
  OrchestrationV2TurnItemJson,
} from "@cocode/contracts/orchestrationV2";
import type { ThreadAttachment } from "@cocode/contracts/threadAttachments";
import * as HostProcess from "@cocode/shared/HostProcess";
import * as KeyedLock from "@cocode/shared/KeyedLock";
import * as NodeSqliteClient from "@cocode/shared/nodeSqliteClient";
import {
  type AttachmentRecord,
  attachmentsOf,
  shownImagesOf,
} from "@cocode/shared/threadAttachments";
import { screenshotFileOf } from "@cocode/shared/toolOutput";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Pool from "effect/Pool";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type * as Statement from "effect/sql/Statement";
import { namesNoFileIn } from "../orchestration-v2/attachmentCount.ts";

const MAX_DECODER_PROCESSES = 2;
const DECODER_IDLE_TIME = "20 seconds";
const PREVIEW_TIME_LIMIT = "15 seconds";
const MAX_REMEMBERED_REFUSALS = 1024;

const RefusalReason = Schema.Literals(["unsupported", "too-large", "undecodable", "no-decoder"]);
const MadePreview = Schema.TaggedStruct("Preview", {
  mimeType: Schema.Literals(["image/jpeg", "image/webp"]),
  width: Schema.Int,
  height: Schema.Int,
  bytes: Schema.Uint8Array,
});
type MadePreview = typeof MadePreview.Type;
const PreviewReply = Schema.Union([
  MadePreview,
  Schema.TaggedStruct("Refused", { reason: RefusalReason }),
]);
export type PreviewReply = typeof PreviewReply.Type;
const decodeReply = Schema.decodeUnknownEffect(PreviewReply);

class AttachmentPreviewStoreError extends Schema.TaggedError<AttachmentPreviewStoreError>()(
  "AttachmentPreviewStoreError",
  {
    operation: Schema.Literals(["find", "read", "save"]),
    threadId: ThreadId,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to ${this.operation} an attachment preview.`;
  }
}

export class PreviewRefusedError extends Schema.TaggedError<PreviewRefusedError>()(
  "PreviewRefusedError",
  {
    reason: Schema.Union([RefusalReason, Schema.Literal("timeout")]),
  },
) {
  override get message(): string {
    return `The preview process made no preview (${this.reason}).`;
  }
}

class PreviewProcessError extends Schema.TaggedError<PreviewProcessError>()("PreviewProcessError", {
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return "The preview process stopped.";
  }
}

const decodeMessage = Schema.decodeUnknownEffect(
  Schema.fromJsonString(OrchestrationV2ConversationMessageJson),
);
const decodeTurnItem = Schema.decodeUnknownEffect(
  Schema.fromJsonString(OrchestrationV2TurnItemJson),
);

const RECORDS = {
  message: {
    table: "orchestration_v2_projection_messages",
    id: "message_id",
    attachmentIndex: "orchestration_v2_projection_messages_attachment_idx",
  },
  "turn-item": {
    table: "orchestration_v2_projection_turn_items",
    id: "turn_item_id",
    attachmentIndex: "orchestration_v2_projection_turn_items_attachment_idx",
  },
} as const;
type RecordKind = keyof typeof RECORDS;

const decodeRecord = (
  kind: RecordKind,
  payload: string,
): Effect.Effect<AttachmentRecord, Schema.SchemaError> =>
  kind === "message" ? decodeMessage(payload) : decodeTurnItem(payload);

const ITEM_IMAGE_KEY = /^(?:tool-image:\d+|saved-screenshot):(.+)$/s;
const SHOWN_IMAGE_KEY = /^shown-image:[^:]*:(.+)$/s;
const ATTACHMENT_KEY = /^attachment:(.+)$/s;

const listedImage = (record: AttachmentRecord, key: ThreadAttachmentKey) =>
  [...attachmentsOf(record), ...("role" in record ? shownImagesOf(record) : [])].find(
    (entry) => entry.key === key && entry.kind === "image",
  );

interface HeldImage {
  readonly image: ThreadAttachment;
  readonly recordId: string;
  readonly recordKind: RecordKind;
  readonly recordUpdatedAt: DateTime.Utc;
  readonly attachmentCount: number;
  readonly hasPreview: boolean;
}

interface RecordLookup {
  readonly recordKind: RecordKind;
  readonly usesAttachmentIndex: boolean;
  readonly condition: Statement.Fragment;
}

interface ImageKey {
  readonly threadId: ThreadId;
  readonly key: ThreadAttachmentKey;
}

interface PreviewOriginal<R> {
  readonly revision: string;
  readonly read: Effect.Effect<Uint8Array | null, PreviewRefusedError, R>;
}

type AttachmentPreviewResult =
  | { readonly _tag: "Preview"; readonly mimeType: string; readonly bytes: Uint8Array }
  | { readonly _tag: "NoPreview" }
  | { readonly _tag: "NotFound" };

export class AttachmentPreview extends Context.Service<
  AttachmentPreview,
  {
    readonly findImage: (
      input: ImageKey,
    ) => Effect.Effect<HeldImage | null, AttachmentPreviewStoreError>;
    readonly previewAttachment: <R>(
      input: ImageKey & { readonly original: PreviewOriginal<R> | null },
    ) => Effect.Effect<AttachmentPreviewResult, AttachmentPreviewStoreError, R>;
  }
>()("cocode/assets/AttachmentPreview") {}

const makeDecoder = Effect.gen(function* () {
  const executable = yield* HostProcess.ExecutablePath;
  const isExecutable = yield* HostProcess.IsExecutable;
  const environment = yield* HostProcess.Environment;
  const entry = NodeURL.fileURLToPath(
    new URL(import.meta.url.endsWith(".ts") ? "../bin.ts" : "./bin.mjs", import.meta.url),
  );
  const child = yield* Effect.acquireRelease(
    Effect.sync(() =>
      NodeChildProcess.spawn(
        executable,
        [...(isExecutable ? [] : [entry]), "__attachment-preview"],
        {
          stdio: ["ignore", "ignore", "ignore", "ipc"],
          serialization: "advanced",
          windowsHide: true,
          env: {
            ...environment,
            ELECTRON_RUN_AS_NODE: "1",
            NODE_OPTIONS: `${environment.NODE_OPTIONS ?? ""} --max-old-space-size=192`,
          },
        },
      ),
    ),
    (process) => Effect.sync(() => process.kill("SIGKILL")),
  );
  const stopped = yield* Deferred.make<never, PreviewProcessError>();
  const stop = (cause: unknown) =>
    void Deferred.doneUnsafe(stopped, Effect.fail(new PreviewProcessError({ cause })));
  child.on("error", stop);
  child.on("exit", (code, signal) => stop(new Error(`Exit ${signal ?? code}.`)));
  const request = (source: Uint8Array) =>
    Effect.callback<unknown, PreviewProcessError>((resume) => {
      const receive = (message: unknown) => resume(Effect.succeed(message));
      child.once("message", receive);
      child.send(source, (error) => {
        if (error !== null) stop(error);
      });
      return Effect.sync(() => child.off("message", receive));
    });
  const decode = Effect.fn("AttachmentPreview.decode")(function* (source: Uint8Array) {
    const reply = yield* request(source).pipe(
      Effect.raceFirst(Deferred.await(stopped)),
      Effect.flatMap(decodeReply),
      Effect.catchTags({
        SchemaError: (cause) => Effect.fail(new PreviewProcessError({ cause })),
      }),
    );
    if (reply._tag === "Refused") {
      return yield* new PreviewRefusedError({ reason: reply.reason });
    }
    return reply;
  });
  return { decode, stopped: Deferred.await(stopped) };
});
type Decoder = Effect.Success<typeof makeDecoder>;

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const scope = yield* Effect.scope;
  const decoders: Pool.Pool<Decoder> = yield* Pool.makeWithTTL({
    acquire: Effect.tap(makeDecoder, (decoder) =>
      decoder.stopped.pipe(
        Effect.catchTags({ PreviewProcessError: () => Pool.invalidate(decoders, decoder) }),
        Effect.forkIn(scope),
      ),
    ),
    min: 0,
    max: MAX_DECODER_PROCESSES,
    timeToLive: DECODER_IDLE_TIME,
    timeToLiveStrategy: "usage",
  });
  const pictureLocks = yield* KeyedLock.make<string>();
  const refused = new Set<string>();
  const clients = new Map<string, number>();

  const storeError = (operation: AttachmentPreviewStoreError["operation"], threadId: ThreadId) =>
    Effect.mapError(
      (cause: unknown) => new AttachmentPreviewStoreError({ operation, threadId, cause }),
    );

  const readRecords = Effect.fn("AttachmentPreview.readRecords")(function* (
    { recordKind, usesAttachmentIndex, condition }: RecordLookup,
    { threadId, key }: ImageKey,
  ) {
    const { table, id, attachmentIndex } = RECORDS[recordKind];
    const rows = yield* sql<{
      readonly payload_json: string;
      readonly attachment_count: number;
      readonly has_preview: number;
    }>`
      SELECT payload_json, attachment_count, EXISTS (
        SELECT 1 FROM thread_attachment_previews
        WHERE record_id = ${sql(id)} AND entry_key = ${key}
      ) AS has_preview
      FROM ${sql(table)} ${usesAttachmentIndex ? sql`INDEXED BY ${sql(attachmentIndex)}` : sql``}
      WHERE thread_id = ${threadId} AND attachment_count > 0 AND ${condition}
      ORDER BY ${sql(id)}
    `.pipe(NodeSqliteClient.readOnly);
    const held: HeldImage[] = [];
    for (const row of rows) {
      const record = yield* decodeRecord(recordKind, row.payload_json);
      const image = listedImage(record, key);
      if (image === undefined) continue;
      held.push({
        image,
        recordId: record.id,
        recordKind,
        recordUpdatedAt: record.updatedAt,
        attachmentCount: row.attachment_count,
        hasPreview: row.has_preview === 1,
      });
    }
    return held;
  });

  const lookupsOf = (key: ThreadAttachmentKey): ReadonlyArray<RecordLookup> => {
    const byId = (recordKind: RecordKind, condition: Statement.Fragment) => [
      { recordKind, usesAttachmentIndex: false, condition },
    ];
    const screenshot = screenshotFileOf(key);
    if (screenshot !== undefined) {
      const namesScreenshot = sql`instr(payload_json, ${screenshot}) > 0`;
      return [{ recordKind: "message", usesAttachmentIndex: true, condition: namesScreenshot }];
    }
    const itemId = ITEM_IMAGE_KEY.exec(key)?.[1];
    if (itemId !== undefined) return byId("turn-item", sql`turn_item_id = ${itemId}`);
    const messageId = SHOWN_IMAGE_KEY.exec(key)?.[1];
    if (messageId !== undefined) return byId("message", sql`message_id = ${messageId}`);
    const attachmentId = ATTACHMENT_KEY.exec(key)?.[1];
    if (attachmentId === undefined) return [];
    const namesFile = sql`instr(payload_json, ${attachmentId}) > 0`;
    return [
      { recordKind: "message", usesAttachmentIndex: true, condition: namesFile },
      {
        recordKind: "turn-item",
        usesAttachmentIndex: true,
        condition: sql`type IN ('user_input_request', 'dynamic_tool') AND ${namesFile}`,
      },
    ];
  };

  const findImage = Effect.fn("AttachmentPreview.findImage")(
    function* (input: ImageKey) {
      const held = yield* Effect.forEach(lookupsOf(input.key), (lookup) =>
        readRecords(lookup, input),
      );
      return held.flat()[0] ?? null;
    },
    (effect, { threadId }) => effect.pipe(storeError("find", threadId)),
  );

  const readStored = Effect.fn("AttachmentPreview.readStored")(function* (
    { recordId }: HeldImage,
    key: ThreadAttachmentKey,
    revision: string | undefined,
  ) {
    const rows = yield* sql<{ readonly mime_type: string; readonly bytes: Uint8Array }>`
      SELECT mime_type, bytes FROM thread_attachment_previews
      WHERE record_id = ${recordId} AND entry_key = ${key}
        ${revision === undefined ? sql`` : sql`AND source_revision = ${revision}`}
    `.pipe(NodeSqliteClient.readOnly);
    return rows[0];
  });

  const save = Effect.fn("AttachmentPreview.save")(function* (
    { recordId, recordKind, attachmentCount }: HeldImage,
    key: ThreadAttachmentKey,
    revision: string,
    preview: MadePreview,
  ) {
    const { table, id } = RECORDS[recordKind];
    const saved = yield* sql`
      INSERT INTO thread_attachment_previews (
        record_id, entry_key, source_revision, mime_type, width, height, created_at, bytes
      )
      SELECT ${recordId}, ${key}, ${revision}, ${preview.mimeType}, ${preview.width},
        ${preview.height}, ${DateTime.formatIso(yield* DateTime.now)}, ${preview.bytes}
      FROM ${sql(table)}, (SELECT ${key} AS entry_key)
      WHERE ${sql(id)} = ${recordId} AND attachment_count = ${attachmentCount}
        AND NOT (${sql.literal(namesNoFileIn("payload_json"))})
      ON CONFLICT (record_id, entry_key) DO UPDATE SET
        source_revision = excluded.source_revision, mime_type = excluded.mime_type,
        width = excluded.width, height = excluded.height, created_at = excluded.created_at,
        bytes = excluded.bytes
      RETURNING record_id
    `;
    return saved.length > 0;
  });

  const makePreview = Effect.fn("AttachmentPreview.makePreview")(function* <R>(
    held: HeldImage,
    { threadId, key }: ImageKey,
    { revision, read }: PreviewOriginal<R>,
    isWanted: () => boolean,
  ) {
    const preview = yield* Pool.use(decoders, (decoder) =>
      Effect.gen(function* () {
        if (!isWanted()) return null;
        const reading = yield* Effect.forkDetach(read);
        const original = yield* Fiber.join(reading).pipe(
          Effect.onInterrupt(() => Effect.forkDetach(Fiber.interrupt(reading))),
        );
        if (original === null) return null;
        return yield* decoder
          .decode(original)
          .pipe(Effect.onError(() => Pool.invalidate(decoders, decoder)));
      }).pipe(
        Effect.timeoutOrElse({
          duration: PREVIEW_TIME_LIMIT,
          orElse: () => Effect.fail(new PreviewRefusedError({ reason: "timeout" })),
        }),
      ),
    );
    if (preview === null) return { _tag: "NotFound" as const };
    const isSaved = yield* save(held, key, revision, preview).pipe(storeError("save", threadId));
    return isSaved || (yield* findImage({ threadId, key })) !== null
      ? { _tag: "Preview" as const, mimeType: preview.mimeType, bytes: preview.bytes }
      : { _tag: "NotFound" as const };
  });

  const previewAttachment: AttachmentPreview["Service"]["previewAttachment"] = Effect.fn(
    "AttachmentPreview.previewAttachment",
  )(function* (input) {
    const { threadId, key, original } = input;
    const picture = [threadId, key, original?.revision].join("\n");
    const makeOnce = Effect.gen(function* () {
      const held = yield* findImage(input);
      if (held === null) return { _tag: "NotFound" as const };
      const stored = yield* readStored(held, key, original?.revision).pipe(
        storeError("read", threadId),
      );
      if (stored !== undefined) {
        return { _tag: "Preview" as const, mimeType: stored.mime_type, bytes: stored.bytes };
      }
      if (original === null) return { _tag: "NotFound" as const };
      if (refused.has(picture)) return { _tag: "NoPreview" as const };
      return yield* makePreview(held, input, original, () => clients.has(picture)).pipe(
        Effect.catchTags({
          PreviewRefusedError: ({ reason }) =>
            Effect.sync(() => {
              if (refused.size >= MAX_REMEMBERED_REFUSALS) refused.clear();
              refused.add(picture);
            }).pipe(
              Effect.andThen(Effect.logWarning("Made no attachment preview.", { reason })),
              Effect.as({ _tag: "NoPreview" as const }),
            ),
          PreviewProcessError: (cause) =>
            Effect.logWarning("The attachment preview process stopped.", { cause }).pipe(
              Effect.as({ _tag: "NoPreview" as const }),
            ),
        }),
      );
    });
    return yield* Effect.acquireUseRelease(
      Effect.sync(() => clients.set(picture, (clients.get(picture) ?? 0) + 1)),
      () =>
        Effect.flatMap(Effect.forkIn(pictureLocks.withLock(picture, makeOnce), scope), Fiber.join),
      () =>
        Effect.sync(() => {
          const others = (clients.get(picture) ?? 1) - 1;
          if (others === 0) clients.delete(picture);
          else clients.set(picture, others);
        }),
    );
  });

  return AttachmentPreview.of({ findImage, previewAttachment });
});

export const layer = Layer.effect(AttachmentPreview, make);
