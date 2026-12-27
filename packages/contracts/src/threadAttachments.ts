import * as Schema from "effect/Schema";

import { AssetResource } from "./assets.ts";
import {
  CommandId,
  EnvironmentId,
  MessageId,
  NonNegativeInt,
  PositiveInt,
  RunId,
  ThreadId,
  TrimmedNonEmptyString,
  TurnItemId,
} from "./baseSchemas.ts";
import { StoredThreadAttachmentKey, ThreadAttachmentKey } from "./chatAttachment.ts";

export const THREAD_ATTACHMENTS_PAGE_SIZE = 60;
export const THREAD_ATTACHMENTS_REMOVE_MAX_KEYS = 100;

export const ThreadAttachmentKind = Schema.Literals(["image", "file", "page", "video"]);
export type ThreadAttachmentKind = typeof ThreadAttachmentKind.Type;

export const ThreadAttachmentMaker = Schema.Literals(["user", "agent"]);
export type ThreadAttachmentMaker = typeof ThreadAttachmentMaker.Type;

export const ThreadAttachment = Schema.Struct({
  key: ThreadAttachmentKey,
  kind: ThreadAttachmentKind,
  maker: ThreadAttachmentMaker,
  name: TrimmedNonEmptyString,
  mimeType: Schema.NullOr(TrimmedNonEmptyString),
  sizeBytes: Schema.NullOr(NonNegativeInt),
  asset: AssetResource,
  userFilePath: Schema.optionalKey(TrimmedNonEmptyString),
});
export type ThreadAttachment = typeof ThreadAttachment.Type;

export const ThreadAttachmentEntry = Schema.Struct({
  ...ThreadAttachment.fields,
  threadId: ThreadId,
  runId: Schema.NullOr(RunId),
  record: Schema.Union([
    Schema.TaggedStruct("message", { messageId: MessageId }),
    Schema.TaggedStruct("turn-item", { itemId: TurnItemId }),
  ]),
  createdAt: Schema.DateTimeUtcFromString,
  reverted: Schema.Boolean,
});
export type ThreadAttachmentEntry = typeof ThreadAttachmentEntry.Type;

export const ThreadAttachmentsListInput = Schema.Struct({
  threadId: ThreadId,
  scope: Schema.Literals(["thread", "tree"]),
  kind: Schema.optionalKey(ThreadAttachmentKind),
  maker: Schema.optionalKey(ThreadAttachmentMaker),
  query: Schema.optionalKey(TrimmedNonEmptyString),
  makerThreadId: Schema.optionalKey(ThreadId),
  cursor: Schema.optionalKey(TrimmedNonEmptyString),
  limit: Schema.optionalKey(
    PositiveInt.check(Schema.isLessThanOrEqualTo(THREAD_ATTACHMENTS_PAGE_SIZE)),
  ),
});
export type ThreadAttachmentsListInput = typeof ThreadAttachmentsListInput.Type;

export const ThreadAttachmentsListResult = Schema.Struct({
  entries: Schema.Array(ThreadAttachmentEntry),
  nextCursor: Schema.NullOr(TrimmedNonEmptyString),
  total: NonNegativeInt,
  threads: Schema.Array(
    Schema.Struct({
      threadId: ThreadId,
      title: Schema.String,
      parentThreadId: Schema.NullOr(ThreadId),
      deleted: Schema.optionalKey(Schema.Literal(true)),
    }),
  ),
  remoteTasks: Schema.Array(
    Schema.Struct({
      environmentId: EnvironmentId,
      environmentLabel: Schema.String,
      threadId: ThreadId,
    }),
  ),
});
export type ThreadAttachmentsListResult = typeof ThreadAttachmentsListResult.Type;

export class ThreadAttachmentsReadError extends Schema.TaggedError<ThreadAttachmentsReadError>()(
  "ThreadAttachmentsReadError",
  { threadId: ThreadId, cause: Schema.Defect() },
) {
  override get message(): string {
    return "Failed to read the thread's attachments.";
  }
}

export const ThreadAttachmentsRemoveCommand = Schema.Struct({
  type: Schema.Literal("thread.attachments.remove"),
  commandId: CommandId,
  threadId: ThreadId,
  keys: Schema.NonEmptyArray(StoredThreadAttachmentKey).check(
    Schema.isMaxLength(THREAD_ATTACHMENTS_REMOVE_MAX_KEYS),
  ),
});
export type ThreadAttachmentsRemoveCommand = typeof ThreadAttachmentsRemoveCommand.Type;

export const ThreadAttachmentInUseReason = Schema.Literals(["agent-running", "message-not-sent"]);
export type ThreadAttachmentInUseReason = typeof ThreadAttachmentInUseReason.Type;

export const RemovedThreadAttachment = Schema.Struct({
  key: TrimmedNonEmptyString,
  kind: TrimmedNonEmptyString,
});
export type RemovedThreadAttachment = typeof RemovedThreadAttachment.Type;
