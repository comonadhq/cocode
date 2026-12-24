import { MessageId } from "@cocode/contracts/baseSchemas";
import type { ChatAttachment } from "@cocode/contracts/chatAttachment";
import { OrchestratorMcpFailure } from "@cocode/contracts/orchestratorMcp";
import type {
  ThreadAttachmentEntry,
  ThreadAttachmentsListResult,
} from "@cocode/contracts/threadAttachments";
import { graphemePrefixByCodePoints } from "@cocode/shared/graphemes";
import { stableStringify } from "@cocode/shared/relaySigning";
import * as Digest from "effect/crypto/Digest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import type * as Tool from "effect/ai/Tool";
import * as AssetSigner from "../../../assets/AssetSigner.ts";
import * as PendingUploadOwners from "../../../assets/PendingUploadOwners.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as Upload from "../../../assets/AttachmentUpload.ts";
import { resolveAttachmentPathById } from "../../../attachmentStore.ts";
import * as ServerConfig from "../../../config.ts";
import * as Claims from "../../../orchestration-v2/AttachmentClaims.ts";
import * as ThreadAttachments from "../../../orchestration-v2/ThreadAttachments.ts";
import * as ThreadMessageIntake from "../../../orchestration-v2/ThreadMessageIntake.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import {
  isThreadManagementError,
  stableCommandId,
  threadManagementFailure,
} from "../../OrchestratorMcpService.ts";
import {
  assertSendableThread,
  dispatchFailure,
  newCommandId,
  readThread,
  unavailable,
} from "../../threadAccess.ts";
import { AttachmentToolkit, LISTED_ATTACHMENTS_MAX } from "./tools.ts";

const attachmentSendIds = Effect.fn("mcp.attachmentSendIds")(function* (
  scope: McpInvocationContext.McpInvocationScope,
  threadId: string,
  input: Tool.Parameters<typeof AttachmentToolkit.tools.cocode_thread_send_attachments>,
) {
  if (input.clientRequestId === undefined) {
    const commandId = yield* newCommandId();
    return { commandId, messageId: MessageId.make(commandId) };
  }
  const commandId = stableCommandId({
    scope,
    requestKey: input.clientRequestId,
    operation: "thread-send-attachments",
  });
  // A key identifies one command. Hash the request into its message id before claims replace the upload ids.
  const crypto = yield* Digest.Digest;
  const bytes = new TextEncoder().encode(
    stableStringify([commandId, threadId, input.message ?? "", input.attachments]),
  );
  const digest = yield* crypto.digest(Digest.sha256, bytes).pipe(Effect.mapError(unavailable));
  return { commandId, messageId: MessageId.make(`message:mcp:attachments:${Hex.encode(digest)}`) };
});

export function resolveAttachmentReferences(
  requested: ReadonlyArray<ChatAttachment>,
  stored: ReadonlyArray<ChatAttachment>,
) {
  const owned = new Map(stored.map((attachment) => [attachment.id, attachment]));
  return Effect.forEach(requested, (attachment) => {
    const canonical = Claims.attachmentIsPendingUpload(attachment)
      ? attachment
      : owned.get(attachment.id);
    return canonical === undefined
      ? Effect.fail(
          new OrchestratorMcpFailure({
            code: "invalid_request",
            message: "Attachments must be pending uploads or already belong to the target thread.",
          }),
        )
      : Effect.succeed(canonical);
  });
}

const LISTED_REMOTE_THREADS = 10;
const LISTED_NAME_MAX_CHARS = 40;

const listedName = (name: string) => {
  const kept = graphemePrefixByCodePoints(name, LISTED_NAME_MAX_CHARS);
  return kept === name ? name : `${kept}…`;
};

const listedAttachment = (entry: ThreadAttachmentEntry, attachmentsDir: string) => {
  const { name, kind, maker, createdAt, sizeBytes, threadId, reverted, asset } = entry;
  const path =
    asset._tag === "attachment"
      ? resolveAttachmentPathById({ attachmentsDir, attachmentId: asset.attachmentId })
      : null;
  return {
    name: listedName(name),
    kind,
    maker,
    createdAt: DateTime.formatIso(createdAt),
    ...(sizeBytes === null ? {} : { sizeBytes }),
    threadId,
    ...(reverted ? { reverted } : {}),
    ...(path === null ? {} : { path }),
  };
};

const listedThreads = (
  scope: McpInvocationContext.McpInvocationScope,
  { entries, threads }: ThreadAttachmentsListResult,
) => {
  const makers = new Set(entries.map(({ threadId }) => threadId));
  return threads
    .filter(({ threadId }) => makers.has(threadId))
    .map(({ threadId, title, deleted }) => ({
      threadId,
      title: listedName(title),
      ...(deleted ? {} : { link: McpInvocationContext.threadLinkFor(scope, threadId) }),
    }));
};

export const layer = McpToolAccess.toLayer(
  AttachmentToolkit,
  Effect.gen(function* () {
    const sendToThread = yield* ThreadMessageIntake.makeAttachmentSender;
    const assetSigner = yield* AssetSigner.AssetSigner;
    const uploadOwners = yield* PendingUploadOwners.PendingUploadOwners;
    return {
      // A pending upload belongs to its caller until a send claims it, so
      // linked callers may stage the uploads their own sends need.
      cocode_attachment_prepare_upload: McpToolAccess.writes(
        (input) =>
          Effect.gen(function* () {
            const result = yield* Upload.issueAttachmentUploadUrl(input.upload).pipe(
              Effect.provideService(AssetSigner.AssetSigner, assetSigner),
              Effect.mapError(unavailable),
            );
            const scope = yield* McpInvocationContext.McpInvocationContext;
            yield* uploadOwners.record(
              result.attachmentId,
              McpInvocationContext.pendingUploadOwner(scope),
            );
            const { origin } = scope;
            return origin === undefined
              ? result
              : { ...result, uploadUrl: `${origin}${result.relativeUrl}` };
          }),
        { linkedCallers: "allowed" },
      ),
      cocode_attachment_discard: McpToolAccess.writes(
        (input) =>
          Effect.gen(function* () {
            const scope = yield* McpInvocationContext.McpInvocationContext;
            if (
              !uploadOwners.owns(input.attachmentId, McpInvocationContext.pendingUploadOwner(scope))
            ) {
              return yield* new OrchestratorMcpFailure({
                code: "invalid_request",
                message: "Only the caller that prepared a pending upload can discard it.",
              });
            }
            yield* Upload.deletePendingAttachment(input.attachmentId);
            yield* uploadOwners.forget(input.attachmentId);
            return {};
          }),
        { linkedCallers: "allowed" },
      ),
      cocode_thread_attachments: McpToolAccess.readsHistory((input) =>
        Effect.gen(function* () {
          const { projection, scope } = yield* readThread(input.threadId);
          const { attachmentsDir } = yield* ServerConfig.ServerConfig;
          const threadAttachments = yield* ThreadAttachments.ThreadAttachments;
          const { kind, cursor, limit = LISTED_ATTACHMENTS_MAX } = input;
          const page = yield* threadAttachments
            .listThreadAttachments({
              threadId: projection.thread.id,
              scope: input.scope ?? "tree",
              limit,
              ...(kind === undefined ? {} : { kind }),
              ...(cursor === undefined ? {} : { cursor }),
            })
            .pipe(
              Effect.mapError(
                ({ message }) =>
                  new OrchestratorMcpFailure({
                    code: "orchestration_error",
                    message:
                      cursor === undefined
                        ? message
                        : `${message} Pass \`nextCursor\` unchanged with the same thread and filters, or omit \`cursor\` to start again.`,
                  }),
              ),
            );
          const { entries, remoteTasks, total, nextCursor } = page;
          return {
            attachments: entries.map((entry) => listedAttachment(entry, attachmentsDir)),
            threads: listedThreads(scope, page),
            ...(cursor === undefined && remoteTasks.length > 0
              ? {
                  remote: {
                    total: remoteTasks.length,
                    threads: remoteTasks.slice(-LISTED_REMOTE_THREADS).map((task) => ({
                      ...task,
                      environmentLabel: listedName(task.environmentLabel),
                    })),
                  },
                }
              : {}),
            total,
            nextCursor,
          };
        }),
      ),
      cocode_thread_send_attachments: McpToolAccess.writesThreads(
        (input) => [input.threadId],
        (input) =>
          Effect.gen(function* () {
            const { caller, projection, scope } = yield* readThread(
              input.threadId,
              ["messages"],
              input.attachments.every(Claims.attachmentIsPendingUpload)
                ? { messageIds: [] }
                : undefined,
            );
            yield* assertSendableThread(projection.thread, caller?.id);
            if (projection.thread.archivedAt !== null)
              return yield* new OrchestratorMcpFailure({
                code: "invalid_request",
                message: "Unarchive the target thread before sending attachments.",
              });
            const attachments = yield* resolveAttachmentReferences(
              input.attachments,
              projection.messages.flatMap((message) => message.attachments),
            );
            const { commandId, messageId } = yield* attachmentSendIds(
              scope,
              projection.thread.id,
              input,
            );
            const result = yield* sendToThread({
              retryable: input.clientRequestId !== undefined,
              projectId: projection.thread.projectId,
              threadId: projection.thread.id,
              commandId,
              messageId,
              ...(caller === undefined ? {} : { senderThreadId: caller.id }),
              // A linked environment's agent has no thread here; the link names it.
              ...(caller === undefined && scope.client?.senderThread !== undefined
                ? { linkedSender: scope.client.senderThread }
                : {}),
              text: input.message ?? "",
              attachments,
              mode: "auto",
              createdBy: "agent",
              creationSource: "mcp",
            }).pipe(
              Effect.mapError((error) => {
                switch (error._tag) {
                  case "AttachmentSendConflictError":
                    return new OrchestratorMcpFailure({
                      code: "invalid_request",
                      message: error.message,
                    });
                  case "AttachmentClaimError":
                    return new OrchestratorMcpFailure({
                      code: "orchestration_error",
                      message: error.message,
                    });
                  default:
                    return isThreadManagementError(error)
                      ? threadManagementFailure(error)
                      : dispatchFailure(error);
                }
              }),
            );
            return {
              threadId: projection.thread.id,
              messageId,
              runId: result.run.id,
              status: result.run.status,
            };
          }),
      ),
    };
  }),
);
