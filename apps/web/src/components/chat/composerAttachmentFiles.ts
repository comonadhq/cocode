import {
  type EnvironmentId,
  isProviderSendTurnSupportedImageMimeType,
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
} from "@cocode/contracts";
import { fileAttachmentTooLargeMessage } from "@cocode/client-runtime/state/attachments";

import type { ComposerFileAttachment, ComposerImageAttachment } from "../../composerDraftStore";
import { isHeicImageFile } from "../../lib/imageCompression";
import { isVideoAttachment, videoMimeType } from "../../types";
import { isSvgAttachment } from "@cocode/shared/image";
import { isWorkspaceImagePreviewPath } from "@cocode/shared/mediaPreview";

type ComposerAttachmentFileKind = "image" | "file" | "unsupported-image";

interface FileAttachmentCapabilityState {
  readonly attachmentUploadsCapabilityKnown: boolean;
  readonly supportsAttachmentUploads: boolean;
  readonly maxFileAttachmentBytes: number | null;
}

const IMAGE_MIME_TYPE_BY_EXTENSION: Readonly<Record<string, string>> = {
  gif: "image/gif",
  jpeg: "image/jpeg",
  jpg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
};

/**
 * Some sources (drags from other apps, files piped through a shell) hand over a
 * `File` with an empty or generic MIME type.
 */
function inferImageMimeTypeFromName(name: string): string | null {
  const dotIndex = name.lastIndexOf(".");
  if (dotIndex <= 0) {
    return null;
  }
  return IMAGE_MIME_TYPE_BY_EXTENSION[name.slice(dotIndex + 1).toLowerCase()] ?? null;
}

function inferImageMimeTypeForUnknownFile(file: Pick<File, "name" | "type">): string | null {
  const mimeType = file.type.toLowerCase();
  if (mimeType !== "" && mimeType !== "application/octet-stream") {
    return null;
  }
  return inferImageMimeTypeFromName(file.name);
}

export function normalizeComposerImageFileMimeType(file: File): File {
  const inferredMimeType = inferImageMimeTypeForUnknownFile(file);
  if (!inferredMimeType) {
    return file;
  }
  return new File([file], file.name, {
    type: inferredMimeType,
    lastModified: file.lastModified,
  });
}

function composerImageSignature(
  image: Pick<ComposerImageAttachment, "mimeType" | "sizeBytes" | "name">,
): string {
  return `${image.mimeType}\u0000${image.sizeBytes}\u0000${image.name}`;
}

const composerImageFingerprints = new WeakMap<File, string>();
let unreadComposerImageCount = 0;

function composerImageFingerprint(file: File): string {
  let fingerprint = composerImageFingerprints.get(file);
  if (fingerprint === undefined) {
    fingerprint = `unread:${unreadComposerImageCount++}`;
    composerImageFingerprints.set(file, fingerprint);
  }
  return fingerprint;
}

export function rememberComposerImageBytes(file: File, bytes: Uint8Array): void {
  // cyrb53, synchronous: crypto.subtle is missing on plain-http remote origins.
  let first = 0xdeadbeef;
  let second = 0x41c6ce57;
  for (const byte of bytes) {
    first = Math.imul(first ^ byte, 2654435761);
    second = Math.imul(second ^ byte, 1597334677);
  }
  first = Math.imul(first ^ (first >>> 16), 2246822507);
  first ^= Math.imul(second ^ (second >>> 13), 3266489909);
  second = Math.imul(second ^ (second >>> 16), 2246822507);
  second ^= Math.imul(first ^ (first >>> 13), 3266489909);
  composerImageFingerprints.set(file, `${second >>> 0}:${first >>> 0}`);
}

export async function composerFilesHaveSameBytes(left: File, right: File): Promise<boolean> {
  if (left === right) return true;
  if (left.size !== right.size) return false;
  const chunkBytes = 1024 * 1024;
  for (let start = 0; start < left.size; start += chunkBytes) {
    const end = Math.min(start + chunkBytes, left.size);
    const buffers = await Promise.all([
      left.slice(start, end).arrayBuffer(),
      right.slice(start, end).arrayBuffer(),
    ]).catch((error: unknown) => {
      if (error instanceof DOMException) return null;
      throw error;
    });
    if (buffers === null) return false;
    const leftBytes = new Uint8Array(buffers[0]);
    const rightBytes = new Uint8Array(buffers[1]);
    if (leftBytes.length !== end - start || rightBytes.length !== end - start) return false;
    for (let index = 0; index < leftBytes.length; index++) {
      if (leftBytes[index] !== rightBytes[index]) return false;
    }
  }
  return true;
}

export async function readComposerImageBytes(file: File): Promise<void> {
  const bytes = await file.arrayBuffer().catch(() => null);
  if (bytes) rememberComposerImageBytes(file, new Uint8Array(bytes));
}

export function composerImageDedupKey(
  image: Pick<ComposerImageAttachment, "mimeType" | "sizeBytes" | "name" | "file">,
): string {
  return `${composerImageSignature(image)}\u0000${composerImageFingerprint(image.file)}`;
}

const composerImageSourceKeys = new WeakMap<File, string>();

export function composerImageSourceKey(file: File): string {
  return (
    composerImageSourceKeys.get(file) ??
    composerImageSignature({
      mimeType: file.type,
      sizeBytes: file.size,
      name: file.name || "image",
    })
  );
}

export function rememberComposerImageSource(source: File, prepared: File): void {
  if (prepared !== source) composerImageSourceKeys.set(prepared, composerImageSourceKey(source));
}

function isDngFile(file: Pick<File, "name" | "type">): boolean {
  const mimeType = file.type.split(";", 1)[0]?.trim().toLowerCase();
  return (
    file.name.toLowerCase().endsWith(".dng") ||
    mimeType === "image/dng" ||
    mimeType === "image/x-dng" ||
    mimeType === "image/x-adobe-dng"
  );
}

export function composerFileAttachmentMimeType(file: Pick<File, "name" | "type">): string {
  // Downstream image detection uses MIME, even for attachments staged as files.
  if (isDngFile(file)) return "image/x-adobe-dng";
  if (isSvgAttachment({ name: file.name, mimeType: file.type })) return "image/svg+xml";
  return (
    videoMimeType({ name: file.name, mimeType: file.type }) ??
    (file.type || "application/octet-stream")
  );
}

export function classifyComposerAttachmentFile(
  file: Pick<File, "name" | "type">,
): ComposerAttachmentFileKind {
  if (isSvgAttachment({ name: file.name, mimeType: file.type })) return "file";
  if (isDngFile(file)) return "file";
  if (isHeicImageFile(file)) {
    return "image";
  }
  if (inferImageMimeTypeForUnknownFile(file)) {
    return "image";
  }
  if (!file.type.toLowerCase().startsWith("image/")) {
    return "file";
  }
  if (isProviderSendTurnSupportedImageMimeType(file.type)) return "image";
  // These can be previewed as files, but providers must not receive them as images.
  return isWorkspaceImagePreviewPath(file.name) ? "file" : "unsupported-image";
}

type FileUpload = Pick<ComposerFileAttachment, "uploadedAttachmentId" | "uploadEnvironmentId">;

function isFileUploadedTo(file: FileUpload, environmentId: EnvironmentId): boolean {
  return file.uploadedAttachmentId !== undefined && file.uploadEnvironmentId === environmentId;
}

export function isPreviewableComposerVideo(
  file: ComposerFileAttachment,
  environmentId: EnvironmentId,
): boolean {
  return isVideoAttachment(file) && (file.file !== null || isFileUploadedTo(file, environmentId));
}

export function composerOtherFilesForPresentation(
  files: ReadonlyArray<ComposerFileAttachment>,
  environmentId: EnvironmentId,
  inlineFileIds: ReadonlySet<string>,
): ComposerFileAttachment[] {
  return files.filter(
    (file) => !isPreviewableComposerVideo(file, environmentId) && !inlineFileIds.has(file.id),
  );
}

export function fileAttachmentStagingLimit(input: FileAttachmentCapabilityState): number | null {
  if (!input.attachmentUploadsCapabilityKnown) {
    return PROVIDER_SEND_TURN_MAX_FILE_BYTES;
  }
  if (!input.supportsAttachmentUploads || input.maxFileAttachmentBytes === null) {
    return null;
  }
  return input.maxFileAttachmentBytes;
}

export function fileFitsUploadLimit(
  file: FileUpload & Pick<ComposerFileAttachment, "sizeBytes">,
  maxFileAttachmentBytes: number | null,
  environmentId: EnvironmentId,
): boolean {
  return (
    maxFileAttachmentBytes !== null &&
    (file.sizeBytes <= maxFileAttachmentBytes || isFileUploadedTo(file, environmentId))
  );
}

export function fileAttachmentCapabilityBlockReason(
  input: FileAttachmentCapabilityState & {
    readonly files: ReadonlyArray<FileUpload & Pick<ComposerFileAttachment, "name" | "sizeBytes">>;
    readonly environmentId: EnvironmentId;
  },
): string | null {
  if (input.files.length === 0) {
    return null;
  }
  if (!input.attachmentUploadsCapabilityKnown) {
    return "Waiting for the server before file attachments can send";
  }
  const maxFileAttachmentBytes = fileAttachmentStagingLimit(input);
  if (maxFileAttachmentBytes === null) {
    return "This server does not accept file attachments right now. Remove the files to send.";
  }
  const oversizedFile = input.files.find(
    (file) => !fileFitsUploadLimit(file, maxFileAttachmentBytes, input.environmentId),
  );
  if (oversizedFile) {
    return fileAttachmentTooLargeMessage(oversizedFile.name, maxFileAttachmentBytes);
  }
  return null;
}

/** Release only unpersisted uploads; hydrated files still need their server copies. */
export function attachmentsToReleaseOnUploadCapabilityLoss(
  attachments: ReadonlyArray<ComposerImageAttachment | ComposerFileAttachment>,
): Array<ComposerImageAttachment | ComposerFileAttachment> {
  return attachments.filter(
    (attachment) => !(attachment.type === "file" && attachment.uploadedAttachmentId !== undefined),
  );
}

/**
 * A browser's Copy Image puts only an <img> in text/html; a chat message (QQ, WeChat) puts its text
 * beside the <img>; rich text sources (Word, Pages) put only the text there.
 */
export function clipboardHtmlImageContent(html: string): "only-image" | "image-and-text" | "none" {
  if (html.length === 0) return "none";
  const body = new DOMParser().parseFromString(html, "text/html").body;
  if (body.querySelector("img") === null) return "none";
  return (body.textContent ?? "").trim().length === 0 ? "only-image" : "image-and-text";
}

function isPastedImageFile(file: File): boolean {
  const classification = classifyComposerAttachmentFile(file);
  return classification === "image" || classification === "unsupported-image";
}

/** The images of a message copied with its text: they attach while the text pastes as text. */
export function imagesToAttachBesidePastedText(input: {
  readonly files: ReadonlyArray<File>;
  readonly plainText: string;
  readonly bypassAutoAttachment?: boolean;
  readonly htmlHasImageAndText: boolean;
}): File[] {
  if (input.bypassAutoAttachment || input.plainText.length === 0 || !input.htmlHasImageAndText) {
    return [];
  }
  return input.files.filter(isPastedImageFile);
}

export function shouldHandleComposerAttachmentPaste(input: {
  readonly files: ReadonlyArray<File>;
  readonly plainText: string;
  readonly bypassAutoAttachment?: boolean;
  readonly htmlIsOnlyImage?: boolean;
}): boolean {
  // Paste as Text keeps the text even when the source also put an image of it on the clipboard.
  if (input.bypassAutoAttachment && input.plainText.length > 0) return false;
  if (
    input.files.some(
      (file) => isDngFile(file) || isSvgAttachment({ name: file.name, mimeType: file.type }),
    )
  ) {
    return true;
  }
  const hasImage = input.files.some(isPastedImageFile);
  if (input.plainText.length === 0) {
    return hasImage || input.files.some((file) => classifyComposerAttachmentFile(file) === "file");
  }
  const lines = input.plainText.split(/\r?\n/).filter((line) => line.length > 0);
  const names = new Set(input.files.map((file) => file.name));
  if (lines.length > 0 && lines.every((line) => names.has(line))) return true;
  return hasImage && (input.htmlIsOnlyImage === true || lines.length === 0);
}
