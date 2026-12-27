import { ThreadId, TrimmedNonEmptyString } from "@cocode/contracts/baseSchemas";
import {
  ThreadAttachmentKey,
  AgentChatFileAttachment,
  ChatImageAttachment,
} from "@cocode/contracts/chatAttachment";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";

// Keep screenshot provenance in app metadata; its recursive tree breaks model tool schemas.
export const McpAttachmentInput = Schema.Union([
  ChatImageAttachment.mapFields(Struct.omit(["source"])),
  AgentChatFileAttachment,
]);

// Launch accepts pending uploads only. Publishing and sending can also stage a source.
export const McpStagedAttachmentInput = Schema.Union([
  ...McpAttachmentInput.members,
  Schema.Struct({
    source: Schema.Literal("local_path"),
    path: TrimmedNonEmptyString,
    name: Schema.optionalKey(TrimmedNonEmptyString),
    mimeType: Schema.optionalKey(TrimmedNonEmptyString),
  }),
  Schema.Struct({
    source: Schema.Literal("thread_attachment"),
    threadId: Schema.optionalKey(ThreadId),
    key: ThreadAttachmentKey,
    name: Schema.optionalKey(TrimmedNonEmptyString),
  }),
]);
