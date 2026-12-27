import { MessageId } from "@cocode/contracts/baseSchemas";
import type { ChatAttachment } from "@cocode/contracts/chatAttachment";
import { OrchestratorMcpFailure } from "@cocode/contracts/orchestratorMcp";
import type {
  ThreadAttachmentEntry,
  ThreadAttachmentsListResult,
} from "@cocode/contracts/threadAttachments";
import { expandHomePath } from "@cocode/provider-core/server/pathExpansion";
import * as HostProcess from "@cocode/shared/HostProcess";
import { splitsSurrogatePair } from "@cocode/shared/assistantCitations";
import { hostPreviewMimeTypeFromExtension } from "@cocode/shared/filePreview";
import { graphemePrefixByCodePoints } from "@cocode/shared/graphemes";
import { readImageDimensions } from "@cocode/shared/imageDimensions";
import { isNetworkPath } from "@cocode/shared/path";
import { stableStringify } from "@cocode/shared/relaySigning";
import { toolOutputImages } from "@cocode/shared/toolOutput";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as Tool from "effect/ai/Tool";
import * as Digest from "effect/crypto/Digest";
import * as Hex from "effect/encoding/Hex";
import * as AssetSigner from "../../../assets/AssetSigner.ts";
import * as AttachmentPreview from "../../../assets/AttachmentPreview.ts";
import * as Upload from "../../../assets/AttachmentUpload.ts";
import * as PendingUploadOwners from "../../../assets/PendingUploadOwners.ts";
import { hasVersionedText } from "../../../attachmentPaths.ts";
import { attachmentFileExtension, resolveAttachmentPathById } from "../../../attachmentStore.ts";
import { makeIsServerInternalPath } from "../../../auth/serverInternalPaths.ts";
import * as ServerConfig from "../../../config.ts";
import * as Claims from "../../../orchestration-v2/AttachmentClaims.ts";
import * as Orchestrator from "../../../orchestration-v2/Orchestrator.ts";
import * as ThreadAttachments from "../../../orchestration-v2/ThreadAttachments.ts";
import * as ThreadMessageIntake from "../../../orchestration-v2/ThreadMessageIntake.ts";
import * as DocumentText from "../../../provider/DocumentText.ts";
import { isWithinRoot } from "../../../workspace/KnownWorkspaces.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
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
import { AttachmentReadToolkit, AttachmentToolkit, LISTED_ATTACHMENTS_MAX } from "./tools.ts";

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
const LISTED_NAME_MAX_CHARS = 24;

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
    key: entry.key,
    ...(entry.mimeType === null ? {} : { mimeType: entry.mimeType }),
    source:
      asset._tag === "attachment"
        ? ("stored" as const)
        : asset._tag === "tool-output-image"
          ? ("tool-image" as const)
          : entry.key.startsWith("saved-screenshot:")
            ? ("saved-screenshot" as const)
            : ("disk" as const),
    record:
      entry.record._tag === "message"
        ? { kind: entry.record._tag, messageId: entry.record.messageId }
        : { kind: entry.record._tag, itemId: entry.record.itemId },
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
          const {
            maker,
            query,
            makerThreadId,
            kind,
            cursor,
            limit = LISTED_ATTACHMENTS_MAX,
          } = input;
          const page = yield* threadAttachments
            .listThreadAttachments({
              threadId: projection.thread.id,
              scope: input.scope ?? "tree",
              limit,
              ...(maker === undefined ? {} : { maker }),
              ...(query === undefined ? {} : { query }),
              ...(makerThreadId === undefined ? {} : { makerThreadId }),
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

const MAX_INLINE_IMAGE_BYTES = 2 * 1024 * 1024;
const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });
const internalFile = () =>
  invalid("This attachment points to a server-internal file and cannot be read.");
const missingFile = () => invalid("The attachment file is no longer on disk.");

const originalImage = Effect.fn("mcp.originalImage")(function* (
  entry: ThreadAttachmentEntry,
  workspaceRoot: string | null,
) {
  const { asset } = entry;
  if (asset._tag === "tool-output-image") {
    const orchestrator = yield* Effect.serviceOption(Orchestrator.OrchestratorV2);
    if (Option.isNone(orchestrator)) return yield* unavailable();
    const item = yield* orchestrator.value.getTurnItem(asset).pipe(Effect.mapError(unavailable));
    const image =
      item?.type === "dynamic_tool" ? toolOutputImages(item.output)[asset.index] : undefined;
    return image?.data === undefined
      ? null
      : { bytes: Buffer.from(image.data, "base64"), mimeType: image.mimeType };
  }
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  let filePath: string | null;
  if (asset._tag === "attachment") {
    const { attachmentsDir } = yield* ServerConfig.ServerConfig;
    filePath = resolveAttachmentPathById({ attachmentsDir, attachmentId: asset.attachmentId });
  } else if (asset._tag === "media-file") {
    const expanded = expandHomePath(asset.path, yield* HostProcess.HomeDirectory);
    if (!path.isAbsolute(expanded) && !workspaceRoot) return null;
    const requested = path.resolve(workspaceRoot ?? "", expanded);
    const outsideWorkspace = (candidate: string) =>
      !workspaceRoot || !isWithinRoot(path, candidate, path.resolve(workspaceRoot));
    if ((isNetworkPath(expanded) || isNetworkPath(requested)) && outsideWorkspace(requested))
      return yield* invalid("Cannot read a network path outside the workspace.");
    const internal = yield* makeIsServerInternalPath;
    if (yield* internal(requested)) return yield* internalFile();
    filePath = yield* fs
      .realPath(requested)
      .pipe(
        Effect.catch((error) =>
          error.reason._tag === "NotFound" ? Effect.succeed(null) : Effect.fail(unavailable()),
        ),
      );
    if (filePath !== null) {
      if (yield* internal(filePath)) return yield* internalFile();
      if (isNetworkPath(filePath) && outsideWorkspace(filePath))
        return yield* invalid("Cannot read a network path outside the workspace.");
    }
  } else return yield* invalid("Unsupported image source.");
  if (filePath === null) return null;
  const mimeType =
    asset._tag === "attachment"
      ? entry.mimeType
      : hostPreviewMimeTypeFromExtension(path.extname(filePath));
  if (!mimeType?.startsWith("image/"))
    return yield* invalid("The attachment is not a supported image.");
  const bytes = yield* fs
    .readFile(filePath)
    .pipe(
      Effect.catch((error) =>
        error.reason._tag === "NotFound" ? Effect.succeed(null) : Effect.fail(unavailable()),
      ),
    );
  return bytes === null ? null : { mimeType, bytes };
});

const inlineImage = Effect.fn("mcp.inlineImage")(function* (
  entry: ThreadAttachmentEntry,
  workspaceRoot: string | null,
) {
  const original = yield* originalImage(entry, workspaceRoot);
  let image = original;
  const fallback = original === null || original.bytes.byteLength > MAX_INLINE_IMAGE_BYTES;
  if (fallback) {
    const previews = yield* Effect.serviceOption(AttachmentPreview.AttachmentPreview);
    const preview = Option.isNone(previews)
      ? null
      : yield* previews.value
          .previewAttachment({
            threadId: entry.threadId,
            key: entry.key,
            original:
              original === null
                ? null
                : {
                    revision: Hex.encode(
                      yield* (yield* Digest.Digest)
                        .digest(Digest.sha256, original.bytes)
                        .pipe(Effect.mapError(unavailable)),
                    ),
                    read: Effect.succeed(original.bytes),
                  },
          })
          .pipe(Effect.mapError(unavailable));
    image = preview?._tag === "Preview" ? preview : null;
  }
  if (!image || image.bytes.byteLength > MAX_INLINE_IMAGE_BYTES)
    return yield* invalid(
      original === null
        ? "The attachment file is no longer on disk and no cached preview is available."
        : "The image exceeds the 2 MiB inline read cap and no smaller preview is available.",
    );
  const dimensions = readImageDimensions(image.bytes);
  return {
    ...(original === null ? { originalMissing: true as const } : {}),
    ...(fallback ? { previewFallback: true as const } : {}),
    ...(dimensions ? { dimensions } : {}),
    image: { mimeType: image.mimeType, data: Buffer.from(image.bytes).toString("base64") },
  };
});

const documentContents = Effect.fn("mcp.documentContents")(function* (
  entry: ThreadAttachmentEntry,
) {
  const { attachmentsDir } = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const filePath =
    entry.asset._tag === "attachment"
      ? resolveAttachmentPathById({ attachmentsDir, attachmentId: entry.asset.attachmentId })
      : null;
  if (!filePath) return yield* missingFile();
  if (hasVersionedText(attachmentFileExtension(filePath))) {
    const sidecar = yield* (yield* DocumentText.DocumentText).ensure(filePath);
    if (!sidecar) return yield* invalid("Could not extract text from this document.");
    return {
      contents: yield* fs.readFileString(sidecar).pipe(Effect.mapError(unavailable)),
      textSource: "extracted" as const,
    };
  }
  const bytes = yield* Effect.scoped(
    fs.open(filePath).pipe(
      Effect.flatMap((file) => file.readAlloc(2 * 1024 * 1024)),
      Effect.map(Option.getOrUndefined),
      Effect.mapError((error) =>
        error.reason._tag === "NotFound" ? missingFile() : unavailable(),
      ),
    ),
  );
  if (bytes?.includes(0)) return yield* invalid("This binary file cannot be read as text.");
  return { contents: new TextDecoder().decode(bytes), textSource: "utf8" as const };
});

export const layerRead = McpToolAccess.toLayer(AttachmentReadToolkit, {
  cocode_thread_attachment_read: McpToolAccess.readsHistory((input) =>
    Effect.gen(function* () {
      const { projection } = yield* readThread(input.threadId);
      const attachments = yield* ThreadAttachments.ThreadAttachments;
      const found = yield* attachments
        .findThreadAttachment({
          threadId: projection.thread.id,
          scope: input.scope ?? "tree",
          key: input.key,
        })
        .pipe(Effect.mapError(unavailable));
      if (!found) return yield* invalid("Attachment not found in this thread.");
      const { entry, workspaceRoot } = found;
      const { key, name, kind, mimeType, sizeBytes, threadId, createdAt } = entry;
      const metadata = {
        key,
        name,
        kind,
        threadId,
        createdAt: DateTime.formatIso(createdAt),
        ...(mimeType === null ? {} : { mimeType }),
        ...(sizeBytes === null ? {} : { sizeBytes }),
      };
      if (kind === "video")
        return yield* invalid(
          "Video attachments cannot be read inline. Export the attachment or inspect it in the Attachments UI.",
        );
      if (kind === "image") return { ...metadata, ...(yield* inlineImage(entry, workspaceRoot)) };
      const { contents, textSource } = yield* documentContents(entry);
      let offset = Math.min(input.offset ?? 0, contents.length);
      if (splitsSurrogatePair(contents, offset)) offset--;
      let end = Math.min(offset + (input.maxChars ?? 16000), contents.length);
      if (splitsSurrogatePair(contents, end)) end += end === offset + 1 ? 1 : -1;
      const hasMore = end < contents.length;
      return {
        ...metadata,
        text: contents.slice(offset, end),
        textSource,
        offset,
        hasMore,
        nextOffset: hasMore ? end : null,
        totalChars: contents.length,
      };
    }),
  ),
});
