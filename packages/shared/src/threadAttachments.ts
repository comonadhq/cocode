import { type MessageId, TurnItemId } from "@cocode/contracts/baseSchemas";
import type {
  ChatAttachment,
  StoredThreadAttachmentKey,
  ThreadAttachmentKey,
} from "@cocode/contracts/chatAttachment";
import type { OrchestrationMessageContext } from "@cocode/contracts/composerContext";
import type {
  OrchestrationV2ConversationMessage,
  OrchestrationV2TurnItem,
} from "@cocode/contracts/orchestrationV2";
import type {
  RemovedThreadAttachment,
  ThreadAttachment,
  ThreadAttachmentKind,
} from "@cocode/contracts/threadAttachments";
import { sha256 } from "@noble/hashes/sha2";
import * as Hex from "effect/encoding/Hex";
import * as Predicate from "effect/Predicate";

import { resolveCoCodeMcpToolId } from "./cocodeMcpToolPresentation.ts";
import { HTML_RENDER_TOOL_NAME } from "./htmlRender.ts";
import { viewedImagePreviewPath } from "./mediaPreview.ts";
import {
  base64DecodedLength,
  htmlRenderFromToolItem,
  mcpAppFromToolItem,
  omitSavedScreenshotPath,
  omitToolOutputFile,
  omitToolOutputImageData,
  OPENCODE_CODE_MODE_TOOL_NAME,
  previewRecordingIdFromToolItem,
  savedScreenshotName,
  savedScreenshotPath,
  toolOutputImages,
} from "./toolOutput.ts";

export type AttachmentRecord = OrchestrationV2ConversationMessage | OrchestrationV2TurnItem;

type ToolRecord = Extract<OrchestrationV2TurnItem, { readonly type: "dynamic_tool" }>;
type StoredAttachment = ThreadAttachment & { readonly key: StoredThreadAttachmentKey };

const ATTACHMENT_PREFIX = "attachment:";
const attachmentKey = (attachmentId: string) => `${ATTACHMENT_PREFIX}${attachmentId}` as const;
export const toolImageKey = (itemId: string, index: number) =>
  `tool-image:${index}:${itemId}` as const;
const savedScreenshotKey = (itemId: string) => `saved-screenshot:${itemId}` as const;

const fileName = (path: string | undefined) => path?.split(/[\\/]/).at(-1)?.trim() || undefined;

const storedFile = (attachmentId: string) => ({
  key: attachmentKey(attachmentId),
  asset: { _tag: "attachment" as const, attachmentId },
});

function chatFiles(
  attachments: ReadonlyArray<ChatAttachment> | undefined,
  maker: ThreadAttachment["maker"],
): ReadonlyArray<StoredAttachment> {
  return (attachments ?? []).flatMap((attachment) =>
    attachment.type === "image" || attachment.type === "file"
      ? [
          {
            ...storedFile(attachment.id),
            kind:
              attachment.type === "image"
                ? ("image" as const)
                : attachment.mimeType.startsWith("video/")
                  ? ("video" as const)
                  : ("file" as const),
            maker,
            name: attachment.name,
            mimeType: attachment.mimeType,
            sizeBytes: attachment.sizeBytes,
          },
        ]
      : [],
  );
}

function toolImageName(item: ToolRecord): string {
  const details = Predicate.isObject(item.output) ? item.output.structuredContent : undefined;
  const pageTitle =
    Predicate.isObject(details) && typeof details.title === "string" ? details.title.trim() : "";
  return fileName(item.viewedImagePath) || pageTitle || item.title?.trim() || "Image";
}

function toolFiles(item: ToolRecord): ReadonlyArray<StoredAttachment> {
  const page = htmlRenderFromToolItem(item);
  const recordingId = previewRecordingIdFromToolItem(item);
  const screenshotPath = savedScreenshotPath(item);
  const userFilePath = viewedImagePreviewPath(item.viewedImagePath);
  const images = toolOutputImages(item.output).flatMap(
    ({ data, mimeType }, index): ReadonlyArray<StoredAttachment> =>
      data === undefined
        ? []
        : [
            {
              key: toolImageKey(item.id, index),
              kind: "image",
              maker: "agent",
              name: toolImageName(item),
              mimeType,
              sizeBytes: base64DecodedLength(data),
              asset: {
                _tag: "tool-output-image",
                threadId: item.threadId,
                itemId: TurnItemId.make(item.id),
                index,
              },
              ...(userFilePath === undefined ? {} : { userFilePath }),
            },
          ],
  );
  return [
    ...images,
    ...(screenshotPath === undefined || images.length > 0
      ? []
      : [
          {
            key: savedScreenshotKey(item.id),
            kind: "image" as const,
            maker: "agent" as const,
            name: toolImageName(item),
            mimeType: "image/png",
            sizeBytes: null,
            asset: {
              _tag: "media-file" as const,
              threadId: item.threadId,
              path: screenshotPath,
            },
          },
        ]),
    ...(page === undefined
      ? []
      : [
          {
            ...storedFile(page.attachmentId),
            kind: "page" as const,
            maker: "agent" as const,
            name: page.title,
            mimeType: "text/html",
            sizeBytes: null,
          },
        ]),
    ...(recordingId === undefined
      ? []
      : [
          {
            ...storedFile(recordingId),
            kind: "video" as const,
            maker: "agent" as const,
            name: "Browser recording",
            mimeType: null,
            sizeBytes: null,
          },
        ]),
  ];
}

export function attachmentKindFromToolName(toolName: string | null): ThreadAttachmentKind | null {
  if (toolName === null || toolName === OPENCODE_CODE_MODE_TOOL_NAME) return null;
  switch (resolveCoCodeMcpToolId(toolName)) {
    case HTML_RENDER_TOOL_NAME:
      return "page";
    case "preview_recording_stop":
      return "video";
    default:
      return "image";
  }
}

function filesOf(record: AttachmentRecord): ReadonlyArray<StoredAttachment> {
  if ("role" in record) {
    return chatFiles(record.attachments, record.createdBy === "user" ? "user" : "agent");
  }
  switch (record.type) {
    case "user_message":
      return chatFiles(record.attachments, record.createdBy === "user" ? "user" : "agent");
    case "assistant_message":
      return chatFiles(record.attachments, "agent");
    case "user_input_request":
      return chatFiles(
        Object.values(record.questionAnswer?.attachmentsByQuestionId ?? {}).flat(),
        record.answeredBy === undefined ? "user" : "agent",
      );
    case "dynamic_tool":
      return toolFiles(record);
    default:
      return [];
  }
}

export function attachmentsOf(record: AttachmentRecord): ReadonlyArray<StoredAttachment> {
  return [...new Map(filesOf(record).map((file) => [file.key, file])).values()];
}

const shownImageKey = (path: string, messageId: MessageId) =>
  `shown-image:${Hex.encode(sha256(new TextEncoder().encode(path)).slice(0, 8))}:${messageId}` as const;

/** The images of a finished reply. Each path is as the reply wrote it, so it can be relative. */
export function shownImagesOf(
  message: Pick<OrchestrationV2ConversationMessage, "id" | "threadId" | "mediaSizes">,
): ReadonlyArray<ThreadAttachment> {
  return Object.keys(message.mediaSizes ?? {}).map((path) => ({
    key: shownImageKey(path, message.id),
    kind: "image",
    maker: "agent",
    name: fileName(path) ?? "Image",
    mimeType: null,
    sizeBytes: null,
    asset: { _tag: "media-file", threadId: message.threadId, path },
    userFilePath: path,
  }));
}

const isRowImage = ({ key }: ThreadAttachment) => !key.startsWith(ATTACHMENT_PREFIX);

function openedScreenshot(item: ToolRecord): ReadonlyArray<ThreadAttachment> {
  const path = viewedImagePreviewPath(item.viewedImagePath);
  if (
    path === undefined ||
    savedScreenshotName(path) === undefined ||
    toolFiles(item).some(isRowImage)
  ) {
    return [];
  }
  return [
    {
      key: toolImageKey(item.id, 0),
      kind: "image",
      maker: "agent",
      name: toolImageName(item),
      mimeType: "image/png",
      sizeBytes: null,
      asset: { _tag: "media-file", threadId: item.threadId, path },
      userFilePath: path,
    },
  ];
}

function shownBy(record: AttachmentRecord): ReadonlyArray<ThreadAttachment> {
  if ("role" in record) return shownImagesOf(record);
  switch (record.type) {
    case "assistant_message":
      return shownImagesOf({ ...record, id: record.messageId });
    case "dynamic_tool":
      return openedScreenshot(record);
    default:
      return [];
  }
}

export const shownScreenshotKeys = (record: AttachmentRecord, files: ReadonlySet<string>) =>
  shownBy(record).flatMap(({ key, userFilePath }) => {
    const file = userFilePath === undefined ? undefined : savedScreenshotName(userFilePath);
    return file !== undefined && files.has(file) ? [key] : [];
  });

function savedScreenshotNameOf(item: ToolRecord): string | undefined {
  const path = savedScreenshotPath(item);
  return path === undefined ? undefined : savedScreenshotName(path);
}

export function storedFilesOf(record: AttachmentRecord): ReadonlyArray<string> {
  const files = attachmentsOf(record).flatMap(({ asset }) =>
    asset._tag === "attachment" ? [asset.attachmentId] : [],
  );
  if ("role" in record || record.type !== "dynamic_tool") return files;
  const unlisted = [mcpAppFromToolItem(record)?.attachmentId, savedScreenshotNameOf(record)];
  return [...files, ...unlisted.flatMap((file) => file ?? [])];
}

const removesLastImage = (item: ToolRecord, keys: ReadonlySet<ThreadAttachmentKey>) => {
  const images = [...toolFiles(item).filter(isRowImage), ...openedScreenshot(item)];
  return images.length > 0 && images.every(({ key }) => keys.has(key));
};

/** The name of the saved browser screenshot that goes from the disk when these keys go. */
export function savedScreenshotOf(
  record: AttachmentRecord,
  keys: ReadonlySet<ThreadAttachmentKey>,
): string | undefined {
  return !("role" in record) && record.type === "dynamic_tool" && removesLastImage(record, keys)
    ? savedScreenshotNameOf(record)
    : undefined;
}

type Keeps = (attachmentId: string) => boolean;

function contextWithout(
  context: OrchestrationMessageContext | undefined,
  keeps: Keeps,
): { readonly context?: OrchestrationMessageContext } {
  if (context === undefined) return {};
  const records = context.records.filter(
    (record) => !("attachmentId" in record) || keeps(record.attachmentId),
  );
  const contextIds = new Set<string>(records.map((record) => record.contextId));
  return {
    context: {
      ...context,
      records: records.map((record) => {
        if (
          !("screenshotContextId" in record) ||
          record.screenshotContextId === undefined ||
          contextIds.has(record.screenshotContextId)
        ) {
          return record;
        }
        const { screenshotContextId: _screenshot, ...annotation } = record;
        return annotation;
      }),
    },
  };
}

function pageInputWithoutSource(input: unknown): unknown {
  if (!Predicate.isObject(input)) return input;
  const { html: _html, ...rest } = input;
  return "args" in rest ? { ...rest, args: pageInputWithoutSource(rest.args) } : rest;
}

function mediaSizesWithout(
  { mediaSizes }: Pick<OrchestrationV2ConversationMessage, "mediaSizes">,
  removed: ReadonlyArray<ThreadAttachment>,
): Pick<OrchestrationV2ConversationMessage, "mediaSizes"> {
  if (mediaSizes === undefined) return {};
  const paths = new Set(removed.map(({ userFilePath }) => userFilePath));
  return {
    mediaSizes: Object.fromEntries(Object.entries(mediaSizes).filter(([path]) => !paths.has(path))),
  };
}

function toolWithout(item: ToolRecord, removed: ReadonlyArray<ThreadAttachment>): ToolRecord {
  const keys = new Set(removed.map(({ key }) => key));
  const withoutImages = omitToolOutputImageData(item.output, (index) =>
    keys.has(toolImageKey(item.id, index)),
  );
  const withoutFiles = [...keys].reduce(
    (value, key) =>
      key.startsWith(ATTACHMENT_PREFIX)
        ? omitToolOutputFile(value, key.slice(ATTACHMENT_PREFIX.length))
        : value,
    withoutImages,
  );
  const isLastImage = removesLastImage(item, keys);
  return {
    ...item,
    output: isLastImage ? omitSavedScreenshotPath(withoutFiles) : withoutFiles,
    ...(removed.some(({ kind }) => kind === "page")
      ? { input: pageInputWithoutSource(item.input) }
      : {}),
    ...(isLastImage ? { viewedImagePath: undefined, viewedImageDimensions: undefined } : {}),
  };
}

function recordWithout(
  record: AttachmentRecord,
  removed: ReadonlyArray<ThreadAttachment>,
): AttachmentRecord {
  const keys = new Set<string>(removed.map(({ key }) => key));
  const keeps: Keeps = (attachmentId) => !keys.has(attachmentKey(attachmentId));
  const kept = <File extends { readonly id: string }>(files: ReadonlyArray<File>) =>
    files.filter((file) => keeps(file.id));
  if ("role" in record || record.type === "user_message") {
    return {
      ...record,
      attachments: kept(record.attachments),
      ...contextWithout(record.context, keeps),
      ...("role" in record ? mediaSizesWithout(record, removed) : {}),
    };
  }
  switch (record.type) {
    case "assistant_message":
      return {
        ...record,
        ...(record.attachments === undefined ? {} : { attachments: kept(record.attachments) }),
        ...mediaSizesWithout(record, removed),
      };
    case "user_input_request":
      return record.questionAnswer === undefined
        ? record
        : {
            ...record,
            questionAnswer: {
              ...record.questionAnswer,
              attachmentsByQuestionId: Object.fromEntries(
                Object.entries(record.questionAnswer.attachmentsByQuestionId).map(
                  ([questionId, files]) => [questionId, kept(files)],
                ),
              ),
            },
          };
    case "dynamic_tool":
      return toolWithout(record, removed);
    default:
      return record;
  }
}

const removedOf = (record: AttachmentRecord): ReadonlyArray<RemovedThreadAttachment> =>
  "removedAttachments" in record ? (record.removedAttachments ?? []) : [];

export function withoutAttachments(
  record: AttachmentRecord,
  keys: ReadonlySet<ThreadAttachmentKey>,
): AttachmentRecord {
  const removed = [...attachmentsOf(record), ...shownBy(record)].filter(({ key }) => keys.has(key));
  if (removed.length === 0) return record;
  const markers = new Map(
    [...removedOf(record), ...removed.map(({ key, kind }) => ({ key, kind }))].map(
      (marker) => [marker.key, marker] as const,
    ),
  );
  return {
    ...recordWithout(record, removed),
    removedAttachments: [...markers.values()].sort((left, right) =>
      left.key < right.key ? -1 : 1,
    ),
  };
}
