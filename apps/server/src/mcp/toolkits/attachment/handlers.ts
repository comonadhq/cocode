import { AgentAttachmentCreateUploadUrlInput } from "@cocode/contracts/assets";
import {
  StoredThreadAttachmentKey,
  type ThreadAttachmentKey,
  type ChatAttachment,
  isProviderSendTurnSupportedImageMimeType,
} from "@cocode/contracts/chatAttachment";
import { MessageId, type ThreadId } from "@cocode/contracts/baseSchemas";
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
import {
  toolOutputImages,
  compactDynamicToolOutput,
  THREAD_ATTACH_TOOL_NAME,
} from "@cocode/shared/toolOutput";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import type * as Tool from "effect/ai/Tool";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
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
import * as ProjectService from "../../../project/ProjectService.ts";
import { threadWorkspaceRoot } from "../../../project/threadWorkspaceRoot.ts";
import * as DocumentText from "../../../provider/DocumentText.ts";
import { isWithinRoot } from "../../../workspace/KnownWorkspaces.ts";
import * as WorkspacePaths from "../../../workspace/WorkspacePaths.ts";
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
            message:
              "Attachments must be pending uploads or already belong to the target thread. Upload a file from another thread with cocode_attachment_prepare_upload and pass the returned id.",
          }),
        )
      : Effect.succeed(canonical);
  });
}

const encodeList = Schema.encodeEffect(
  Schema.fromJsonString(AttachmentToolkit.tools.cocode_thread_attachments.successSchema),
);
const LIST_PAYLOAD_MAX_BYTES = 30_000;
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

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });
const internalFile = () =>
  invalid("This attachment points to a server-internal file and cannot be read.");
const missing = invalid("The attachment file is no longer on disk.");

const isUpload = Schema.is(AgentAttachmentCreateUploadUrlInput);
const isStoredKey = Schema.is(StoredThreadAttachmentKey);

const findAttachment = Effect.fn("mcp.findAttachment")(function* (input: {
  readonly threadId?: ThreadId | undefined;
  readonly key: ThreadAttachmentKey;
  readonly scope?: "tree" | "thread" | undefined;
}) {
  const { projection } = yield* readThread(input.threadId);
  const found = yield* (yield* ThreadAttachments.ThreadAttachments)
    .findThreadAttachment({
      threadId: projection.thread.id,
      key: input.key,
      scope: input.scope ?? "tree",
    })
    .pipe(Effect.mapError(unavailable));
  if (!found) return yield* invalid("Attachment not found in this thread.");
  return found;
});

const fileSource = Effect.fn("mcp.fileSource")(function* (
  requestedPath: string,
  workspaceRoot: string | null | undefined,
  mime?: string | null,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const expanded = expandHomePath(requestedPath, yield* HostProcess.HomeDirectory);
  if (!path.isAbsolute(expanded) && !workspaceRoot)
    return yield* invalid("A relative path requires a workspace.");
  const requested = path.resolve(workspaceRoot ?? "", expanded);
  const outside = (file: string) =>
    !workspaceRoot || !isWithinRoot(path, file, path.resolve(workspaceRoot));
  const network = invalid("Cannot read a network path outside the workspace.");
  if ((isNetworkPath(expanded) || isNetworkPath(requested)) && outside(requested))
    return yield* network;
  const internal = yield* makeIsServerInternalPath;
  if (yield* internal(requested)) return yield* internalFile();
  const file = yield* fs
    .realPath(requested)
    .pipe(Effect.mapError((error) => (error.reason._tag === "NotFound" ? missing : unavailable())));
  if (isNetworkPath(file) && outside(file)) return yield* network;
  if (yield* internal(file)) return yield* internalFile();
  const info = yield* fs
    .stat(file)
    .pipe(Effect.mapError((error) => (error.reason._tag === "NotFound" ? missing : unavailable())));
  if (info.type !== "File") return yield* invalid("Expected a regular file.");
  const extension = path.extname(file);
  return {
    name: path.basename(requested),
    mimeType: (
      mime ??
      hostPreviewMimeTypeFromExtension(extension) ??
      "application/octet-stream"
    ).toLowerCase(),
    sizeBytes: Number(info.size),
    read: fs
      .readFile(file)
      .pipe(
        Effect.mapError((error) => (error.reason._tag === "NotFound" ? missing : unavailable())),
      ),
  };
});

const originalSource = Effect.fn("mcp.originalSource")(function* (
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
    if (image?.data === undefined) return yield* missing;
    const data = image.data;
    return {
      name: entry.name,
      mimeType: image.mimeType,
      sizeBytes: Buffer.byteLength(data, "base64"),
      read: Effect.sync(() => Buffer.from(data, "base64")),
    };
  }
  if (asset._tag !== "attachment" && asset._tag !== "media-file")
    return yield* invalid("Unsupported attachment source.");
  const file =
    asset._tag === "attachment"
      ? resolveAttachmentPathById({
          attachmentsDir: (yield* ServerConfig.ServerConfig).attachmentsDir,
          attachmentId: asset.attachmentId,
        })
      : asset.path;
  if (!file) return yield* missing;
  const source = yield* fileSource(
    file,
    workspaceRoot,
    asset._tag === "attachment" ? entry.mimeType : undefined,
  );
  return { ...source, name: entry.name };
});

const callerRoot = Effect.fn("mcp.callerRoot")(function* (threadId: ThreadId) {
  const projects = yield* Effect.serviceOption(ProjectService.ProjectService);
  if (Option.isNone(projects)) return undefined;
  return yield* threadWorkspaceRoot(threadId).pipe(
    Effect.provideService(ProjectService.ProjectService, projects.value),
  );
});

const stageMcpAttachmentInputs = Effect.fn("mcp.stageMcpAttachmentInputs")(function* (
  inputs: Tool.Parameters<typeof AttachmentToolkit.tools.cocode_thread_attach>["attachments"],
  callerId: ThreadId | undefined,
) {
  const staged: ChatAttachment[] = [];
  const workspace =
    callerId && inputs.some((item) => "source" in item && item.source === "local_path")
      ? yield* callerRoot(callerId)
      : undefined;
  for (const item of inputs) {
    if ("id" in item) {
      staged.push(item);
      continue;
    }
    let source;
    if (item.source === "local_path") {
      if (!callerId) return yield* invalid("Local files require a calling thread.");
      source = yield* fileSource(item.path, workspace, item.mimeType);
    } else {
      const found = yield* findAttachment(item);
      source = yield* originalSource(found.entry, found.workspaceRoot);
    }
    const { mimeType, sizeBytes } = source;
    const type = isProviderSendTurnSupportedImageMimeType(mimeType)
      ? ("image" as const)
      : ("file" as const);
    const upload = { type, name: item.name ?? source.name, mimeType, sizeBytes };
    if (!isUpload(upload))
      return yield* invalid(
        "Invalid attachment name, MIME type or size. Images must be 1 byte to 10 MiB and files 1 byte to 50 MiB.",
      );
    const issued = yield* Upload.issueAttachmentUploadUrl(upload).pipe(
      Effect.mapError(unavailable),
    );
    yield* Effect.addFinalizer(() => Upload.deletePendingAttachment(issued.attachmentId));
    const claims = yield* Upload.validateAttachmentUploadToken(
      issued.relativeUrl.slice(Upload.ATTACHMENT_UPLOAD_ROUTE_PREFIX.length + 1),
    );
    if (!claims) return yield* unavailable();
    const result = yield* Upload.storeAttachmentUpload(claims, yield* source.read);
    if (!result.ok) return yield* invalid(result.detail);
    staged.push({ ...upload, id: issued.attachmentId });
  }
  return staged;
});

const exportAttachment = Effect.fn("mcp.exportAttachment")(function* (
  input: Tool.Parameters<typeof AttachmentToolkit.tools.cocode_thread_attachment_export>,
) {
  const { limits, scope, projection } = yield* readThread();
  if (
    limits.interactionMode === "plan" ||
    limits.runtimeMode === "approval-required" ||
    scope.client?.access === "read-only"
  )
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "Your current mode does not allow workspace exports.",
    });
  const workspaceRoot = yield* callerRoot(projection.thread.id);
  if (!workspaceRoot) return yield* invalid("A workspace is required to export attachments.");
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const paths = yield* WorkspacePaths.WorkspacePaths;
  const unsafe = invalid(
    "Choose a relative destination inside the workspace outside .git and server state.",
  );
  if (
    input.destinationPath
      .split(/[\\/]/)
      .some((part) => part === ".." || part.toLowerCase() === ".git")
  )
    return yield* unsafe;
  const resolved = yield* paths
    .resolveRelativePathWithinRoot({ workspaceRoot, relativePath: input.destinationPath })
    .pipe(Effect.mapError(() => unsafe));
  const root = yield* fs.realPath(workspaceRoot).pipe(Effect.mapError(() => unsafe));
  const internal = yield* makeIsServerInternalPath;
  const { entry, workspaceRoot: sourceRoot } = yield* findAttachment(input);
  const source = yield* originalSource(entry, sourceRoot);
  if (yield* internal(root)) return yield* unsafe;
  const inspect = Effect.fn("mcp.inspectExportPath")(function* (file: string) {
    if (yield* internal(file)) return yield* unsafe;
    return yield* fs
      .lstat(file)
      .pipe(
        Effect.catch((error) =>
          error.reason._tag === "NotFound" ? Effect.succeed(null) : Effect.fail(unsafe),
        ),
      );
  });
  const segments = resolved.relativePath.split("/");
  const name = segments.pop();
  if (!name) return yield* unsafe;
  let parent = root;
  for (const segment of segments) {
    const next = path.join(parent, segment);
    const info = yield* inspect(next);
    if (info === null) yield* fs.makeDirectory(next).pipe(Effect.mapError(() => unsafe));
    else if (info.type !== "Directory") return yield* unsafe;
    parent = yield* fs.realPath(next).pipe(Effect.mapError(() => unsafe));
    if (!isWithinRoot(path, parent, root) || (yield* internal(parent))) return yield* unsafe;
  }
  const dest = path.join(parent, name);
  const existing = yield* inspect(dest);
  if (existing && existing.type !== "File") return yield* unsafe;
  const exists = invalid("Destination file already exists. Pass overwrite: true to replace it.");
  if (existing && !input.overwrite) return yield* exists;
  const bytes = yield* source.read;
  if ((yield* fs.realPath(parent).pipe(Effect.mapError(() => unsafe))) !== parent)
    return yield* unsafe;
  const part = dest + "." + (yield* (yield* SecureRandom.SecureRandom).uuidV4()) + ".part";
  yield* fs.writeFile(part, bytes, { flag: "wx" }).pipe(
    Effect.andThen(input.overwrite ? fs.rename(part, dest) : fs.link(part, dest)),
    Effect.mapError((error) => (error.reason._tag === "AlreadyExists" ? exists : unavailable())),
    Effect.ensuring(fs.remove(part, { force: true }).pipe(Effect.ignore)),
  );
  return {
    path: resolved.absolutePath,
    relativePath: resolved.relativePath,
    sizeBytes: bytes.byteLength,
    mimeType: source.mimeType,
    key: entry.key,
    threadId: entry.threadId,
  };
});

const removeAttachments = Effect.fn("mcp.removeAttachments")(function* (
  input: Tool.Parameters<typeof AttachmentToolkit.tools.cocode_thread_attachments_remove>,
) {
  const { projection } = yield* readThread(input.threadId);
  const threadId = projection.thread.id;
  const attachments = yield* ThreadAttachments.ThreadAttachments;
  const orchestrator = yield* Effect.serviceOption(Orchestrator.OrchestratorV2);
  if (Option.isNone(orchestrator)) return yield* unavailable();
  const refused: Array<{
    key: ThreadAttachmentKey;
    reason: "user-disk-file" | "agent-running" | "message-not-sent";
  }> = [];
  let keys: StoredThreadAttachmentKey[] = [];
  for (const key of new Set(input.keys)) {
    if (!isStoredKey(key)) refused.push({ key, reason: "user-disk-file" });
    else keys.push(key);
  }
  if (keys.length) {
    const found = yield* attachments
      .findThreadAttachments({ threadId, scope: "thread", keys })
      .pipe(Effect.mapError(unavailable));
    keys = keys.filter((key) => found.has(key));
  }
  while (keys.length) {
    const [first, ...rest] = keys;
    if (first === undefined) break;
    const result = yield* orchestrator.value
      .dispatch({
        type: "thread.attachments.remove",
        threadId,
        keys: [first, ...rest],
        commandId: yield* newCommandId(),
      })
      .pipe(Effect.result);
    if (result._tag === "Success") {
      return { threadId, removed: result.success.storedEvents.length ? keys : [], refused };
    }
    const error = result.failure;
    if (
      error._tag !== "OrchestratorAttachmentInUseError" ||
      !keys.some((key) => error.keys.includes(key))
    )
      return yield* dispatchFailure(error);
    for (const key of error.keys) refused.push({ key, reason: error.reason });
    keys = keys.filter((key) => !error.keys.includes(key));
  }
  return { threadId, removed: [], refused };
});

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
          const { entries, remoteTasks, total } = page;
          const common = {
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
          };
          const attachments = entries.map((entry) => listedAttachment(entry, attachmentsDir));
          const buildPage = (
            kept: readonly ThreadAttachmentEntry[],
            nextCursor: string | null,
          ) => ({
            ...common,
            attachments: attachments.slice(0, kept.length),
            threads: listedThreads(scope, { ...page, entries: kept }),
            nextCursor,
          });
          const fits = (payload: ReturnType<typeof buildPage>) =>
            encodeList(payload).pipe(
              Effect.map((json) => Buffer.byteLength(json) < LIST_PAYLOAD_MAX_BYTES),
              Effect.mapError(unavailable),
            );
          const full = buildPage(entries, page.nextCursor);
          if (yield* fits(full)) return full;
          let accepted: typeof full | undefined;
          for (const [index, entry] of entries.slice(0, -1).entries()) {
            const nextCursor = yield* ThreadAttachments.cursorAfter(
              projection.thread.id,
              entry,
            ).pipe(Effect.mapError(unavailable));
            const candidate = buildPage(entries.slice(0, index + 1), nextCursor);
            if (!(yield* fits(candidate))) break;
            accepted = candidate;
          }
          if (!accepted) return yield* invalid("Attachment metadata exceeds the list size limit.");
          return accepted;
        }),
      ),
      cocode_thread_attach: McpToolAccess.actsAsCaller((input) =>
        Effect.scoped(
          Effect.gen(function* () {
            const { projection, scope } = yield* readThread();
            const threadId = projection.thread.id;
            const owner = McpInvocationContext.pendingUploadOwner(scope);
            for (const item of input.attachments) {
              if (
                "id" in item &&
                (!Claims.attachmentIsPendingUpload(item) || !uploadOwners.owns(item.id, owner))
              )
                return yield* invalid("Only pending uploads owned by this caller may be attached.");
            }
            const attachments = yield* stageMcpAttachmentInputs(input.attachments, threadId).pipe(
              Effect.provideService(AssetSigner.AssetSigner, assetSigner),
            );
            const claimed = yield* Claims.claimAttachments({
              threadId,
              attachments,
              foreignIds: [],
            }).pipe(Effect.mapError((error) => invalid(error.message)));
            const publishedAttachments = claimed.attachments.map(
              ({ id, type, name, mimeType, sizeBytes }) => ({
                id,
                type: type === "image" ? ("image" as const) : ("file" as const),
                name,
                mimeType,
                sizeBytes,
              }),
            );
            const output = {
              threadId,
              publishedAttachments,
              ...(input.caption ? { caption: input.caption } : {}),
            };
            const compact = compactDynamicToolOutput(output, THREAD_ATTACH_TOOL_NAME);
            if (!compact?.publishedAttachments || compact.caption !== output.caption) {
              yield* Claims.releaseClaimedAttachments(claimed.claimedPaths);
              return yield* invalid(
                "Attachment metadata is too large. Shorten the names or caption, or attach fewer files.",
              );
            }
            for (const item of input.attachments)
              if ("id" in item) {
                yield* Upload.deletePendingAttachment(item.id);
                yield* uploadOwners.forget(item.id);
              }
            return output;
          }),
        ),
      ),
      cocode_thread_attachment_export: McpToolAccess.actsAsCaller(exportAttachment),
      cocode_thread_attachments_remove: McpToolAccess.writesThreads(
        (input) => [input.threadId],
        removeAttachments,
      ),
      cocode_thread_send_attachments: McpToolAccess.writesThreads(
        (input) => [input.threadId],
        (input) =>
          Effect.scoped(
            Effect.gen(function* () {
              const { caller, projection, scope, threads } = yield* readThread(
                input.threadId,
                ["messages"],
                input.attachments.every(
                  (item) => !("id" in item) || Claims.attachmentIsPendingUpload(item),
                )
                  ? { messageIds: [] }
                  : undefined,
              );
              yield* assertSendableThread(projection.thread, caller?.id);
              if (projection.thread.archivedAt !== null)
                return yield* new OrchestratorMcpFailure({
                  code: "invalid_request",
                  message: "Unarchive the target thread before sending attachments.",
                });
              const { commandId, messageId } = yield* attachmentSendIds(
                scope,
                projection.thread.id,
                input,
              );
              const accepted =
                input.clientRequestId !== undefined &&
                (yield* threads.hasAcceptedReceipt(commandId));
              const staged = accepted
                ? []
                : yield* stageMcpAttachmentInputs(input.attachments, caller?.id).pipe(
                    Effect.provideService(AssetSigner.AssetSigner, assetSigner),
                  );
              const attachments = yield* resolveAttachmentReferences(
                staged,
                projection.messages.flatMap((message) => message.attachments),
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
      ),
    };
  }),
);

const MAX_INLINE_IMAGE_BYTES = 2 * 1024 * 1024;
const inlineImage = Effect.fn("mcp.inlineImage")(function* (
  entry: ThreadAttachmentEntry,
  workspaceRoot: string | null,
) {
  const original = yield* Effect.gen(function* () {
    const source = yield* originalSource(entry, workspaceRoot);
    if (!source.mimeType.startsWith("image/"))
      return yield* invalid("The attachment is not a supported image.");
    return { mimeType: source.mimeType, bytes: yield* source.read };
  }).pipe(
    Effect.catchIf(
      (error) => error === missing,
      () => Effect.succeed(null),
    ),
  );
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
  requested: number,
  maxChars: number,
) {
  const { attachmentsDir } = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const filePath =
    entry.asset._tag === "attachment"
      ? resolveAttachmentPathById({ attachmentsDir, attachmentId: entry.asset.attachmentId })
      : null;
  if (!filePath) return yield* missing;
  const internal = yield* makeIsServerInternalPath;
  if (yield* internal(filePath)) return yield* internalFile();
  const start = Math.max(0, requested - 1);
  let contents = "";
  let totalChars = 0;
  const capture = (chunk: string) => {
    const end = requested + maxChars + 1;
    if (totalChars < end && totalChars + chunk.length > start)
      contents += chunk.slice(Math.max(0, start - totalChars), end - totalChars);
    totalChars += chunk.length;
  };
  const extracted = hasVersionedText(attachmentFileExtension(filePath));
  if (extracted) {
    const sidecar = yield* (yield* DocumentText.DocumentText).ensure(filePath);
    if (!sidecar) return yield* invalid("Could not extract text from this document.");
    if (yield* internal(sidecar)) return yield* internalFile();
    capture(yield* fs.readFileString(sidecar).pipe(Effect.mapError(unavailable)));
  } else {
    const binary = invalid("This binary file cannot be read as text.");
    const decoder = new TextDecoder("utf-8", { fatal: true });
    const file = yield* fs
      .open(filePath)
      .pipe(
        Effect.mapError((error) => (error.reason._tag === "NotFound" ? missing : unavailable())),
      );
    for (;;) {
      const chunk = yield* file.readAlloc(64 * 1024).pipe(Effect.mapError(unavailable));
      const bytes = Option.getOrUndefined(chunk);
      if (bytes?.includes(0)) return yield* binary;
      capture(
        yield* Effect.try({
          try: () => (bytes ? decoder.decode(bytes, { stream: true }) : decoder.decode()),
          catch: () => binary,
        }),
      );
      if (!bytes) break;
    }
  }
  let offset = Math.min(requested, totalChars);
  if (splitsSurrogatePair(contents, offset - start)) offset--;
  let end = Math.min(offset + maxChars, totalChars);
  if (splitsSurrogatePair(contents, end - start)) end += end === offset + 1 ? 1 : -1;
  const hasMore = end < totalChars;
  return {
    text: contents.slice(offset - start, end - start),
    textSource: extracted ? ("extracted" as const) : ("utf8" as const),
    offset,
    hasMore,
    nextOffset: hasMore ? end : null,
    totalChars,
  };
}, Effect.scoped);

export const layerRead = McpToolAccess.toLayer(AttachmentReadToolkit, {
  cocode_thread_attachment_read: McpToolAccess.readsHistory((input) =>
    Effect.gen(function* () {
      const { entry, workspaceRoot } = yield* findAttachment(input);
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
      return {
        ...metadata,
        ...(yield* documentContents(entry, input.offset ?? 0, input.maxChars ?? 16000)),
      };
    }),
  ),
});
