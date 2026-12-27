import {
  AgentAttachmentCreateUploadUrlInput,
  AttachmentCreateUploadUrlResult,
  AttachmentDeleteInput,
} from "@cocode/contracts/assets";
import {
  IsoDateTime,
  MessageId,
  NonNegativeInt,
  PositiveInt,
  TrimmedNonEmptyString,
  TurnItemId,
  RunId,
  ThreadId,
} from "@cocode/contracts/baseSchemas";
import { ThreadAttachmentKey } from "@cocode/contracts/chatAttachment";
import { OrchestrationV2RunStatus } from "@cocode/contracts/orchestrationV2";
import {
  clampedPositiveInt,
  OrchestratorMcpClientRequestId,
  OrchestratorMcpEnvironmentTarget,
  OrchestratorMcpFailure,
} from "@cocode/contracts/orchestratorMcp";
import {
  THREAD_ATTACHMENTS_REMOVE_MAX_KEYS,
  ThreadAttachmentEntry,
  ThreadAttachmentKind,
  ThreadAttachmentMaker,
  ThreadAttachmentsListInput,
  ThreadAttachmentsListResult,
} from "@cocode/contracts/threadAttachments";
import { PublishedThreadAttachment, THREAD_ATTACH_TOOL_NAME } from "@cocode/shared/toolOutput";
import * as HostProcess from "@cocode/shared/HostProcess";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as ServerSecretStore from "../../../auth/ServerSecretStore.ts";
import * as ServerConfig from "../../../config.ts";
import * as ThreadAttachments from "../../../orchestration-v2/ThreadAttachments.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as DocumentText from "../../../provider/DocumentText.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpSchema from "effect/ai/McpSchema";
import * as WorkspacePaths from "../../../workspace/WorkspacePaths.ts";
import { McpStagedAttachmentInput } from "./input.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ServerConfig.ServerConfig,
    ServerSecretStore.ServerSecretStore,
    FileSystem.FileSystem,
    SecureRandom.SecureRandom,
  ],
};
const AttachmentUploadTool = Tool.make("cocode_attachment_prepare_upload", {
  ...shared,
  description:
    "Get an upload URL. POST the file's exact bytes to `uploadUrl` (else this server's `relativeUrl`), then send via `cocode_thread_send_attachments` with the returned `attachmentId`.",
  parameters: Schema.Struct({ upload: AgentAttachmentCreateUploadUrlInput }),
  success: Schema.Struct({
    ...AttachmentCreateUploadUrlResult.fields,
    uploadUrl: Schema.optionalKey(Schema.String),
  }),
}).annotate(Tool.Destructive, true);
const AttachmentDiscardTool = Tool.make("cocode_attachment_discard", {
  ...shared,
  description: "Discard a pending upload (not a sent attachment).",
  parameters: AttachmentDeleteInput,
  success: Schema.Struct({}),
}).annotate(Tool.Destructive, true);
const stagingDependencies = [
  ...shared.dependencies,
  DocumentText.DocumentText,
  Digest.Digest,
  Path.Path,
  HostProcess.HomeDirectory,
  ThreadAttachments.ThreadAttachments,
];
const attachments = Schema.Array(McpStagedAttachmentInput).check(
  Schema.isMinLength(1),
  Schema.isMaxLength(8),
);
const caption = Schema.String.check(Schema.isMaxLength(500));
const AttachmentPublishTool = Tool.make(THREAD_ATTACH_TOOL_NAME, {
  ...shared,
  dependencies: stagingDependencies,
  description:
    "Attach files to this thread now without starting a turn. Use local_path, thread_attachment or a pending upload.",
  parameters: Schema.Struct({ attachments, caption: Schema.optional(caption) }),
  success: Schema.Struct({
    threadId: ThreadId,
    publishedAttachments: Schema.Array(PublishedThreadAttachment),
    caption: Schema.optionalKey(caption),
  }),
})
  .annotate(Tool.Title, "Attach files to this thread")
  .annotate(Tool.Destructive, false)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);
const AttachmentExportTool = Tool.make("cocode_thread_attachment_export", {
  ...shared,
  dependencies: [...stagingDependencies, WorkspacePaths.WorkspacePaths],
  description:
    "Copy an attachment by key to a relative path in your workspace. Set overwrite only to replace an existing file.",
  parameters: Schema.Struct({
    threadId: Schema.optional(ThreadId),
    key: ThreadAttachmentKey,
    scope: Schema.optional(ThreadAttachmentsListInput.fields.scope),
    destinationPath: TrimmedNonEmptyString,
    overwrite: Schema.optional(Schema.Boolean),
  }),
  success: Schema.Struct({
    threadId: ThreadId,
    key: ThreadAttachmentKey,
    path: Schema.String,
    relativePath: Schema.String,
    sizeBytes: NonNegativeInt,
    mimeType: Schema.optionalKey(Schema.String),
  }),
})
  .annotate(Tool.Title, "Export a thread attachment to the workspace")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);
const AttachmentRemoveTool = Tool.make("cocode_thread_attachments_remove", {
  ...shared,
  dependencies: [...shared.dependencies, ThreadAttachments.ThreadAttachments],
  description:
    "Permanently remove stored attachments by key from one thread. Returns removed keys and refusals. User disk files stay untouched.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    threadId: Schema.optional(ThreadId),
    keys: Schema.NonEmptyArray(ThreadAttachmentKey).check(
      Schema.isMaxLength(THREAD_ATTACHMENTS_REMOVE_MAX_KEYS),
    ),
  }),
  success: Schema.Struct({
    threadId: ThreadId,
    removed: Schema.Array(ThreadAttachmentKey),
    refused: Schema.Array(
      Schema.Struct({
        key: ThreadAttachmentKey,
        reason: Schema.Literals(["agent-running", "message-not-sent", "user-disk-file"]),
      }),
    ),
  }),
})
  .annotate(Tool.Title, "Remove thread attachments")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false);
const AttachmentSendTool = Tool.make("cocode_thread_send_attachments", {
  ...shared,
  dependencies: stagingDependencies,
  description:
    'Send attachments in one step with {source: "local_path", path} or {source: "thread_attachment", key, threadId?}. Retry with the same `clientRequestId`.',
  parameters: Schema.Struct({
    threadId: Schema.optional(ThreadId),
    clientRequestId: Schema.optional(OrchestratorMcpClientRequestId),
    message: Schema.optional(Schema.String.check(Schema.isMaxLength(120000))),
    attachments,
  }),
  success: Schema.Struct({
    threadId: ThreadId,
    messageId: MessageId,
    runId: RunId,
    status: OrchestrationV2RunStatus,
  }),
})
  .annotate(Tool.Destructive, true)
  .annotate(Tool.OpenWorld, true);
export const LISTED_ATTACHMENTS_MAX = 20;
const AttachmentListTool = Tool.make("cocode_thread_attachments", {
  ...shared,
  dependencies: [...shared.dependencies, ThreadAttachments.ThreadAttachments],
  description:
    "List attachments of a thread and its subagents, newest first. Filter by `query`, `maker`, `makerThreadId`, or `kind`. Pass `key` to `cocode_thread_attachment_read` to inspect an image or document. Older: `cursor=nextCursor`. For `remote` threads, call again with their environment and thread ids.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    threadId: Schema.optional(ThreadId),
    scope: Schema.optional(ThreadAttachmentsListInput.fields.scope).annotate({
      description: "`thread`: leave out the threads under it.",
    }),
    kind: Schema.optional(ThreadAttachmentKind),
    maker: Schema.optional(ThreadAttachmentMaker),
    query: Schema.optional(TrimmedNonEmptyString),
    makerThreadId: Schema.optional(ThreadId),
    cursor: Schema.optional(Schema.String),
    limit: Schema.optional(clampedPositiveInt(LISTED_ATTACHMENTS_MAX)).annotate({
      description: `Max ${LISTED_ATTACHMENTS_MAX}.`,
    }),
  }),
  success: Schema.Struct({
    attachments: Schema.Array(
      Schema.Struct({
        key: ThreadAttachmentKey,
        mimeType: Schema.optionalKey(Schema.String),
        source: Schema.Literals(["stored", "tool-image", "saved-screenshot", "disk"]),
        record: Schema.Union([
          Schema.Struct({ kind: Schema.Literal("message"), messageId: MessageId }),
          Schema.Struct({ kind: Schema.Literal("turn-item"), itemId: TurnItemId }),
        ]),
        name: Schema.String,
        kind: ThreadAttachmentKind,
        maker: ThreadAttachmentEntry.fields.maker,
        createdAt: IsoDateTime,
        sizeBytes: Schema.optionalKey(NonNegativeInt),
        threadId: ThreadId,
        reverted: Schema.optionalKey(Schema.Literal(true)),
        path: Schema.optionalKey(Schema.String),
      }),
    ),
    threads: Schema.Array(
      Schema.Struct({
        threadId: ThreadId,
        title: Schema.String,
        link: Schema.optionalKey(Schema.String),
      }),
    ),
    remote: Schema.optionalKey(
      Schema.Struct({
        total: NonNegativeInt,
        threads: ThreadAttachmentsListResult.fields.remoteTasks,
      }),
    ),
    total: NonNegativeInt,
    nextCursor: ThreadAttachmentsListResult.fields.nextCursor,
  }),
})
  .annotate(Tool.Title, "List a thread's attachments")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);
export const AttachmentToolkit = Toolkit.make(
  AttachmentUploadTool,
  AttachmentDiscardTool,
  AttachmentSendTool,
  AttachmentPublishTool,
  AttachmentExportTool,
  AttachmentRemoveTool,
  AttachmentListTool,
);

export const AttachmentReadTool = Tool.make("cocode_thread_attachment_read", {
  failure: OrchestratorMcpFailure,
  dependencies: [
    Digest.Digest,
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ServerConfig.ServerConfig,
    FileSystem.FileSystem,
    Path.Path,
    HostProcess.HomeDirectory,
    ThreadAttachments.ThreadAttachments,
    DocumentText.DocumentText,
  ],
  description:
    "Read an image or paged document text by key from cocode_thread_attachments. Use the same thread and scope. Continue at nextOffset.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    threadId: Schema.optional(ThreadId),
    key: ThreadAttachmentKey,
    scope: Schema.optional(ThreadAttachmentsListInput.fields.scope),
    offset: Schema.optional(NonNegativeInt),
    maxChars: Schema.optional(clampedPositiveInt(16_000)),
  }),
  success: Schema.Struct({
    key: ThreadAttachmentKey,
    name: Schema.String,
    kind: ThreadAttachmentKind,
    mimeType: Schema.optionalKey(Schema.String),
    sizeBytes: Schema.optionalKey(NonNegativeInt),
    dimensions: Schema.optionalKey(Schema.Struct({ width: PositiveInt, height: PositiveInt })),
    threadId: ThreadId,
    createdAt: IsoDateTime,
    originalMissing: Schema.optionalKey(Schema.Literal(true)),
    previewFallback: Schema.optionalKey(Schema.Literal(true)),
    image: Schema.optionalKey(Schema.Struct({ mimeType: Schema.String, data: Schema.String })),
    text: Schema.optionalKey(Schema.String),
    offset: Schema.optionalKey(NonNegativeInt),
    nextOffset: Schema.optionalKey(Schema.NullOr(NonNegativeInt)),
    hasMore: Schema.optionalKey(Schema.Boolean),
    totalChars: Schema.optionalKey(NonNegativeInt),
    textSource: Schema.optionalKey(Schema.Literals(["extracted", "utf8"])),
  }),
})
  .annotate(Tool.Title, "Read a thread attachment")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);
export const AttachmentReadToolkit = Toolkit.make(AttachmentReadTool);
