import { McpAttachmentInput } from "./input.ts";
import {
  AgentAttachmentCreateUploadUrlInput,
  AttachmentCreateUploadUrlResult,
  AttachmentDeleteInput,
} from "@cocode/contracts/assets";
import {
  IsoDateTime,
  MessageId,
  NonNegativeInt,
  RunId,
  ThreadId,
} from "@cocode/contracts/baseSchemas";
import { OrchestrationV2RunStatus } from "@cocode/contracts/orchestrationV2";
import {
  clampedPositiveInt,
  OrchestratorMcpClientRequestId,
  OrchestratorMcpEnvironmentTarget,
  OrchestratorMcpFailure,
} from "@cocode/contracts/orchestratorMcp";
import {
  ThreadAttachmentEntry,
  ThreadAttachmentKind,
  ThreadAttachmentsListInput,
  ThreadAttachmentsListResult,
} from "@cocode/contracts/threadAttachments";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import * as ServerSecretStore from "../../../auth/ServerSecretStore.ts";
import * as ServerConfig from "../../../config.ts";
import * as DocumentText from "../../../provider/DocumentText.ts";
import * as ThreadAttachments from "../../../orchestration-v2/ThreadAttachments.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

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
const AttachmentSendTool = Tool.make("cocode_thread_send_attachments", {
  ...shared,
  dependencies: [...shared.dependencies, DocumentText.DocumentText, Digest.Digest],
  description:
    "Send attachments to a thread within your mode limits. Retry with the same `clientRequestId`. Success confirms CoCode accepted it.",
  parameters: Schema.Struct({
    threadId: Schema.optional(ThreadId),
    clientRequestId: Schema.optional(OrchestratorMcpClientRequestId),
    message: Schema.optional(Schema.String.check(Schema.isMaxLength(120000))),
    attachments: Schema.Array(McpAttachmentInput).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(8),
    ),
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
    "Files and images of a thread and the threads under it, newest first: sent files, agents' screenshots, images they showed or opened outside the project, pages, recordings. Use it to find one, such as a subagent's screenshot. Older: `cursor=nextCursor`. `path`: the saved file on that machine, to read or upload. No `path`: point the user to Attachments. `remote` threads are not listed: call again with their ids. To send files: `cocode_thread_send_attachments`.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    threadId: Schema.optional(ThreadId),
    scope: Schema.optional(ThreadAttachmentsListInput.fields.scope).annotate({
      description: "`thread`: leave out the threads under it.",
    }),
    kind: Schema.optional(ThreadAttachmentKind),
    cursor: Schema.optional(Schema.String),
    limit: Schema.optional(clampedPositiveInt(LISTED_ATTACHMENTS_MAX)).annotate({
      description: `Max ${LISTED_ATTACHMENTS_MAX}.`,
    }),
  }),
  success: Schema.Struct({
    attachments: Schema.Array(
      Schema.Struct({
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
  AttachmentListTool,
);
