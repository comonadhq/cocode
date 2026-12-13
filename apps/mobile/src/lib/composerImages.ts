import {
  clampFileAttachmentUploadBytes,
  fileAttachmentTooLargeMessage,
} from "@cocode/client-runtime/state/attachments";
import {
  isProviderSendTurnSupportedImageMimeType,
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
  type EnvironmentId,
  type PastedTextAttachmentSource,
  type UploadChatImageAttachment,
} from "@cocode/contracts";
import type { ImagePickerResult } from "expo-image-picker";
import type { DocumentPickerResult } from "expo-document-picker";
import { estimateBase64ByteSize } from "./base64";
import {
  COMPOSER_ATTACHMENT_DIRECTORY,
  isComposerAttachmentFileRetained,
  isDocumentPickerCacheFile,
  resolveOwnedComposerAttachmentFileUri,
} from "./composerAttachmentFiles";
import { imageMimeType } from "@cocode/shared/image";
import { videoMimeType } from "@cocode/shared/video";
import {
  fitComposerImage,
  fitComposerImageFile,
  renderPhoto,
  renderPhotoFile,
} from "./composerImageFit";
import { beginForegroundHandoff } from "./foreground-handoff";
import type { ComposerAttachmentUploadState } from "./composerAttachmentUploadState";
import { uuidv4 } from "./uuid";
import { writeFileAtomically } from "./atomic-file";

export interface DraftComposerImageAttachment extends Omit<UploadChatImageAttachment, "dataUrl"> {
  readonly id: string;
  readonly previewUri: string;
  readonly fileUri?: string;
  readonly dataUrl?: string;
  /** Every paste is stored under a new file name, so only this tells a repeated paste apart. */
  readonly contentDigest?: string;
  readonly uploadedAttachmentId?: string;
  readonly uploadEnvironmentId?: EnvironmentId;
}

export interface DraftComposerFileAttachment {
  readonly id: string;
  readonly type: "file";
  readonly name: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly fileUri: string;
  readonly source?: PastedTextAttachmentSource;
  readonly uploadedAttachmentId?: string;
  readonly uploadEnvironmentId?: EnvironmentId;
}

export async function createPastedTextComposerAttachment(input: {
  readonly text: string;
  readonly name: string;
  readonly maxBytes: number;
}): Promise<DraftComposerFileAttachment> {
  const bytes = new TextEncoder().encode(input.text).byteLength;
  if (bytes <= 0) {
    throw new Error("Clipboard is empty.");
  }
  if (bytes > input.maxBytes) {
    throw new Error(fileAttachmentTooLargeMessage(input.name, input.maxBytes));
  }

  const { Directory, File, Paths } = await import("expo-file-system");
  const directory = new Directory(Paths.document, COMPOSER_ATTACHMENT_DIRECTORY);
  directory.create({ idempotent: true, intermediates: true });
  const file = new File(directory, `${uuidv4()}-${input.name}`);
  await writeFileAtomically(file, input.text);
  return {
    id: uuidv4(),
    type: "file",
    name: input.name,
    mimeType: "text/plain;charset=utf-8",
    sizeBytes: bytes,
    fileUri: file.uri,
    source: { _tag: "pasted-text" },
  };
}

export type DraftComposerAttachment = DraftComposerImageAttachment | DraftComposerFileAttachment;

/** Non-media attachments require chip references; missing references mean lost draft files. */
export function composerStripAttachments(
  attachments: ReadonlyArray<DraftComposerAttachment>,
  uploadState: (attachmentId: string) => ComposerAttachmentUploadState | undefined,
): ReadonlyArray<DraftComposerAttachment> {
  return attachments.filter((attachment) => {
    if (
      attachment.type === "image" ||
      imageMimeType(attachment) !== null ||
      videoMimeType(attachment) !== null
    ) {
      return true;
    }
    const upload = uploadState(attachment.id);
    return (
      upload?.status === "failed" || (upload?.status === "uploading" && upload.retrying === true)
    );
  });
}

/** Promote legacy document-picked images only when their originals fit the image contract. */
export function isComposerImageAttachment(
  attachment: DraftComposerAttachment,
): attachment is DraftComposerImageAttachment {
  return (
    attachment.type === "image" ||
    (attachment.sizeBytes <= PROVIDER_SEND_TURN_MAX_IMAGE_BYTES &&
      imageMimeType(attachment) !== null)
  );
}

export type FileBackedComposerAttachment = DraftComposerAttachment & { readonly fileUri: string };

export function isFileBackedComposerAttachment(
  attachment: DraftComposerAttachment,
): attachment is FileBackedComposerAttachment {
  return attachment.fileUri !== undefined;
}

/** Legacy inline images have only a local draft id, so a remote asset lookup cannot load them. */
export function composerAttachmentInlineUri(
  attachment: DraftComposerAttachment | undefined,
): string | undefined {
  if (attachment === undefined || isFileBackedComposerAttachment(attachment)) return undefined;
  return attachment.type === "image" ? (attachment.dataUrl ?? attachment.previewUri) : undefined;
}

const OWNED_PASTED_IMAGE_DIRECTORY = "cocode-composer-paste";
const ATTACHMENT_COPY_CHUNK_BYTES = 64 * 1024;

// Android's java.net.URI rejects characters expo-file-system leaves unencoded, such as `[` and `]`.
function safeComposerAttachmentName(name: string): string {
  return name.replace(/[^\w. -]/g, "-") || "file";
}

export async function persistComposerAttachmentFile(
  uri: string,
  name: string,
  maxBytes?: number,
): Promise<string> {
  const { Directory, File, FileMode, Paths } = await import("expo-file-system");
  const directory = new Directory(Paths.document, COMPOSER_ATTACHMENT_DIRECTORY);
  directory.create({ idempotent: true, intermediates: true });
  const prefix = `${uuidv4()}-`;
  // The basename is ASCII. Keep its tail for the extension within the 255-byte filesystem limit.
  const nameBudget = 255 - prefix.length;
  const destination = new File(
    directory,
    prefix + safeComposerAttachmentName(name).slice(-nameBudget),
  );
  const source = new File(uri);
  const sourceSize = source.size;
  if (
    maxBytes !== undefined &&
    (sourceSize === null || (sourceSize === 0 && uri.startsWith("content:")))
  ) {
    destination.create();
    try {
      const reader = source.open(FileMode.ReadOnly);
      try {
        const writer = destination.open(FileMode.WriteOnly);
        try {
          let copiedBytes = 0;
          while (true) {
            const chunk = await reader.readBytes(
              Math.min(ATTACHMENT_COPY_CHUNK_BYTES, maxBytes - copiedBytes + 1),
            );
            if (chunk.byteLength === 0) {
              break;
            }
            copiedBytes += chunk.byteLength;
            if (copiedBytes > maxBytes) {
              throw new Error(fileAttachmentTooLargeMessage(name, maxBytes));
            }
            await writer.writeBytes(chunk);
          }
        } finally {
          writer.close();
        }
      } finally {
        reader.close();
      }
    } catch (error) {
      if (destination.exists) {
        destination.delete();
      }
      throw error;
    }
    return destination.uri;
  }

  if (maxBytes !== undefined && sourceSize !== null && sourceSize > maxBytes) {
    throw new Error(fileAttachmentTooLargeMessage(name, maxBytes));
  }
  try {
    await source.copy(destination);
  } catch (error) {
    // Failed copies may leave untracked partial files; delete before surfacing failure.
    try {
      if (destination.exists) {
        destination.delete();
      }
    } catch (cleanupError) {
      console.warn("[composer-attachments] could not remove a partial copy", cleanupError);
    }
    throw error;
  }
  // Android content streams may exceed reported size; validate the persisted copy.
  const copiedSize = destination.size;
  if (maxBytes !== undefined && copiedSize !== null && copiedSize > maxBytes) {
    try {
      if (destination.exists) {
        destination.delete();
      }
    } catch (cleanupError) {
      console.warn("[composer-attachments] could not remove an oversized copy", cleanupError);
    }
    throw new Error(fileAttachmentTooLargeMessage(name, maxBytes));
  }
  return destination.uri;
}

async function ownedComposerImageAttachment(input: {
  readonly fileUri: string;
  readonly name: string;
  readonly mimeType: string;
  readonly contentDigest?: string;
}): Promise<DraftComposerImageAttachment> {
  try {
    const { File } = await import("expo-file-system");
    const sizeBytes = new File(input.fileUri).size;
    if (sizeBytes === null || sizeBytes <= 0) {
      throw new Error(`'${input.name}' is empty or could not be read.`);
    }
    if (sizeBytes > PROVIDER_SEND_TURN_MAX_IMAGE_BYTES) {
      throw new Error(
        fileAttachmentTooLargeMessage(input.name, PROVIDER_SEND_TURN_MAX_IMAGE_BYTES),
      );
    }
    return {
      ...input,
      id: uuidv4(),
      type: "image",
      sizeBytes,
      previewUri: input.fileUri,
    };
  } catch (error) {
    await removePersistedComposerAttachmentFile(input.fileUri);
    throw error;
  }
}

export async function removePersistedComposerAttachmentFile(uri: string): Promise<void> {
  try {
    const { File, Paths } = await import("expo-file-system");
    const ownedUri = resolveOwnedComposerAttachmentFileUri(uri, Paths.document.uri);
    if (ownedUri === null || isComposerAttachmentFileRetained(ownedUri)) {
      return;
    }
    const file = new File(ownedUri);
    if (file.exists) {
      file.delete();
    }
  } catch (error) {
    console.warn("[composer-attachments] could not remove local file", error);
  }
}

export async function createComposerFileAttachment(input: {
  readonly uri: string;
  readonly name: string;
  readonly mimeType: string;
  readonly sizeBytes: number | null;
  readonly maxBytes: number;
}): Promise<DraftComposerFileAttachment> {
  if (input.sizeBytes !== null && input.sizeBytes > input.maxBytes) {
    throw new Error(fileAttachmentTooLargeMessage(input.name, input.maxBytes));
  }
  const { File } = await import("expo-file-system");
  const fileUri = await persistComposerAttachmentFile(input.uri, input.name, input.maxBytes);
  try {
    const sizeBytes = new File(fileUri).size ?? input.sizeBytes ?? 0;
    if (sizeBytes <= 0) {
      throw new Error(`'${input.name}' is empty or could not be read.`);
    }
    if (sizeBytes > input.maxBytes) {
      throw new Error(fileAttachmentTooLargeMessage(input.name, input.maxBytes));
    }
    return {
      id: uuidv4(),
      type: "file",
      name: input.name,
      mimeType: input.mimeType,
      sizeBytes,
      fileUri,
    };
  } catch (error) {
    await removePersistedComposerAttachmentFile(fileUri);
    throw error;
  }
}

export async function removeDocumentPickerCacheFiles(uris: ReadonlyArray<string>): Promise<void> {
  if (uris.length === 0) return;
  const { File, Paths } = await import("expo-file-system");
  for (const uri of uris) {
    if (!isDocumentPickerCacheFile(uri, Paths.cache.uri)) continue;
    try {
      const file = new File(uri);
      if (file.exists) file.delete();
    } catch (error) {
      console.warn("[composer-attachments] could not remove picker cache copy", error);
    }
  }
}

export async function pickComposerFiles(input: {
  readonly existingCount: number;
  readonly maxBytes?: number;
  readonly acceptSelection?: () => boolean;
}): Promise<{
  readonly files: ReadonlyArray<DraftComposerAttachment>;
  readonly error: string | null;
}> {
  const remainingSlots = PROVIDER_SEND_TURN_MAX_ATTACHMENTS - input.existingCount;
  if (remainingSlots <= 0) {
    return {
      files: [],
      error: `You can attach up to ${PROVIDER_SEND_TURN_MAX_ATTACHMENTS} files per message.`,
    };
  }

  const { getDocumentAsync } = await import("expo-document-picker");
  const endHandoff = beginForegroundHandoff();
  let result: DocumentPickerResult;
  try {
    // Import a readable cache copy because FileSystem may not read provider URIs directly.
    result = await getDocumentAsync({ multiple: true, copyToCacheDirectory: true });
  } catch (cause) {
    return {
      files: [],
      error: cause instanceof Error ? cause.message : "Could not open the file picker.",
    };
  } finally {
    endHandoff();
  }
  if (result.canceled) return { files: [], error: null };
  try {
    if (input.acceptSelection?.() === false) return { files: [], error: null };
    const maxBytes = clampFileAttachmentUploadBytes(
      input.maxBytes ?? PROVIDER_SEND_TURN_MAX_FILE_BYTES,
    );
    const attachments: DraftComposerAttachment[] = [];
    let error: string | null = null;
    let exceededAttachmentLimit = false;
    for (const file of result.assets) {
      if (attachments.length >= remainingSlots) {
        exceededAttachmentLimit = true;
        break;
      }
      // SAF can return blank display names, but the wire contract rejects them; fill before persisting.
      const name = file.name.trim().length > 0 ? file.name : "file";
      try {
        const mimeType = imageMimeType({ name, mimeType: file.mimeType ?? "" });
        const attachment = await createComposerFileAttachment({
          uri: file.uri,
          name,
          mimeType: file.mimeType || "application/octet-stream",
          sizeBytes: file.size ?? null,
          maxBytes:
            mimeType === null ? maxBytes : Math.max(maxBytes, PROVIDER_SEND_TURN_MAX_IMAGE_BYTES),
        });
        if (mimeType === null || attachment.sizeBytes > PROVIDER_SEND_TURN_MAX_IMAGE_BYTES) {
          attachments.push(attachment);
          continue;
        }
        let fileUri = attachment.fileUri;
        try {
          const fitted = await fitComposerImageFile({ uri: fileUri, mimeType }).catch(
            (cause: unknown) => {
              throw new Error(`'${name}' is empty or could not be read.`, { cause });
            },
          );
          if (fitted && fitted.sizeBytes <= PROVIDER_SEND_TURN_MAX_IMAGE_BYTES) {
            fileUri = await persistComposerAttachmentFile(
              fitted.uri,
              name,
              PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
            );
            await removePersistedComposerAttachmentFile(attachment.fileUri);
          }
        } catch (cause) {
          await removePersistedComposerAttachmentFile(attachment.fileUri);
          throw cause;
        }
        attachments.push(await ownedComposerImageAttachment({ fileUri, name, mimeType }));
      } catch (cause) {
        error = cause instanceof Error ? cause.message : `Could not read '${name}'.`;
      }
    }
    if (exceededAttachmentLimit) {
      error = `You can attach up to ${PROVIDER_SEND_TURN_MAX_ATTACHMENTS} files per message.`;
    }
    return { files: attachments, error };
  } finally {
    await removeDocumentPickerCacheFiles(result.assets.map(({ uri }) => uri));
  }
}

async function loadImagePicker() {
  try {
    return await import("expo-image-picker");
  } catch (error) {
    throw new Error("The photo library is unavailable right now.", { cause: error });
  }
}

type CameraPermission = { readonly granted: boolean; readonly canAskAgain: boolean };

export async function requestComposerCameraAccess(
  camera: {
    readonly getCameraPermissionsAsync: () => Promise<CameraPermission>;
    readonly requestCameraPermissionsAsync: () => Promise<CameraPermission>;
  },
  isCurrent: () => boolean,
) {
  let permission = await camera.getCameraPermissionsAsync();
  if (!isCurrent()) return "cancelled";
  if (!permission.granted && permission.canAskAgain) {
    permission = await camera.requestCameraPermissionsAsync();
    if (!isCurrent()) return "cancelled";
  }
  if (permission.granted) return "granted";
  return permission.canAskAgain ? "cancelled" : "settings";
}

export type ComposerMediaSource =
  | "library"
  | { readonly takePhoto: () => Promise<ImagePickerResult | null> };

export async function captureComposerPhoto(
  shoot: () => Promise<{ readonly uri: string; readonly width: number; readonly height: number }>,
  accept: (result: ImagePickerResult) => boolean,
) {
  const { uri, width, height } = await shoot();
  const accepted = accept({
    canceled: false,
    assets: [{ uri, width, height, type: "image", mimeType: "image/jpeg", fileName: "photo.jpg" }],
  });
  if (!accepted) await removeTemporaryPhoto(uri);
  return accepted;
}

async function removeTemporaryPhoto(uri: string) {
  try {
    const { File } = await import("expo-file-system");
    const file = new File(uri);
    if (file.exists) file.delete();
  } catch (error) {
    console.warn("[composer-attachments] could not remove temporary photo", error);
  }
}

export async function pickComposerImages(input: {
  readonly existingCount: number;
  readonly source?: ComposerMediaSource;
}): Promise<{
  readonly images: ReadonlyArray<DraftComposerImageAttachment>;
  readonly error: string | null;
}> {
  const result = await pickComposerMedia(input);
  return {
    images: result.attachments.filter((attachment) => attachment.type === "image"),
    error: result.error,
  };
}

export async function pickComposerMedia(input: {
  readonly source?: ComposerMediaSource;
  readonly existingCount: number;
  readonly maxVideoBytes?: number;
  readonly acceptSelection?: () => boolean;
}): Promise<{
  readonly attachments: ReadonlyArray<DraftComposerAttachment>;
  readonly error: string | null;
}> {
  const remainingSlots = PROVIDER_SEND_TURN_MAX_ATTACHMENTS - input.existingCount;
  if (remainingSlots <= 0) {
    return {
      attachments: [],
      error: `You can attach up to ${PROVIDER_SEND_TURN_MAX_ATTACHMENTS} attachments per message.`,
    };
  }

  const source = input.source ?? "library";
  const endHandoff = beginForegroundHandoff();
  let result: ImagePickerResult | null;
  try {
    if (source !== "library") {
      result = await source.takePhoto();
    } else {
      const imagePicker = await loadImagePicker();
      result = await imagePicker.launchImageLibraryAsync({
        mediaTypes: input.maxVideoBytes === undefined ? ["images"] : ["images", "videos"],
        allowsMultipleSelection: true,
        selectionLimit: remainingSlots,
        base64: false,
        quality: 1,
        shouldDownloadFromNetwork: true,
      });
    }
  } catch (error) {
    return {
      attachments: [],
      error:
        source !== "library"
          ? "Could not open the camera."
          : error instanceof Error
            ? error.message
            : "Could not open the photo library.",
    };
  } finally {
    endHandoff();
  }

  if (!result || result.canceled) return { attachments: [], error: null };
  try {
    if (input.acceptSelection?.() === false) return { attachments: [], error: null };
    return await prepareComposerMedia(result.assets, remainingSlots, input.maxVideoBytes);
  } finally {
    if (source !== "library") {
      for (const asset of result.assets) await removeTemporaryPhoto(asset.uri);
    }
  }
}

async function prepareComposerMedia(
  assets: NonNullable<ImagePickerResult["assets"]>,
  remainingSlots: number,
  maxVideoBytes: number | undefined,
) {
  const attachments: DraftComposerAttachment[] = [];
  let error: string | null = null;

  for (const asset of assets) {
    if (attachments.length >= remainingSlots) {
      error = `You can attach up to ${PROVIDER_SEND_TURN_MAX_ATTACHMENTS} attachments per message.`;
      break;
    }
    const mimeType = asset.mimeType?.toLowerCase();
    if (asset.type === "video" || mimeType?.startsWith("video/")) {
      if (maxVideoBytes === undefined) {
        error = "Video attachments are unavailable here.";
        continue;
      }
      try {
        const { File } = await import("expo-file-system");
        const file = new File(asset.uri);
        attachments.push(
          await createComposerFileAttachment({
            uri: asset.uri,
            name: asset.fileName?.trim() || file.name || "video",
            mimeType: mimeType || file.type || "application/octet-stream",
            sizeBytes: asset.fileSize ?? null,
            maxBytes: clampFileAttachmentUploadBytes(maxVideoBytes),
          }),
        );
      } catch (cause) {
        error =
          cause instanceof Error ? cause.message : `Could not read '${asset.fileName ?? "video"}'.`;
      }
      continue;
    }
    if (asset.type !== "image" && !mimeType?.startsWith("image/")) {
      error = `Unsupported file type for '${asset.fileName ?? "image"}'.`;
      continue;
    }

    const name = asset.fileName?.trim() || "image";
    // Android content streams can exceed their reported size; measure the file before loading bytes into JS.
    let sourceBytes: number | null = null;
    try {
      const { File } = await import("expo-file-system");
      sourceBytes = new File(asset.uri).size;
    } catch {
      sourceBytes = null;
    }
    // Pass through supported, under-cap originals unchanged to preserve transparency and animation.
    const originalMimeType =
      mimeType !== undefined &&
      isProviderSendTurnSupportedImageMimeType(mimeType) &&
      sourceBytes !== null &&
      sourceBytes > 0 &&
      sourceBytes <= PROVIDER_SEND_TURN_MAX_IMAGE_BYTES
        ? mimeType
        : null;

    let image: { sizeBytes: number; mimeType: string; name: string; uri: string };
    try {
      if (originalMimeType !== null && sourceBytes !== null) {
        const fitted = await fitComposerImageFile({
          uri: asset.uri,
          mimeType: originalMimeType,
        });
        image = {
          sizeBytes: fitted?.sizeBytes ?? sourceBytes,
          mimeType: originalMimeType,
          name,
          uri: fitted?.uri ?? asset.uri,
        };
      } else {
        const rendered = await renderPhotoFile(asset.uri);
        image = {
          sizeBytes: rendered.sizeBytes,
          mimeType: "image/jpeg",
          name: /\.jpe?g$/i.test(name) ? name : `${name.replace(/\.[^.]+$/, "")}.jpg`,
          uri: rendered.uri,
        };
      }
    } catch {
      error = `Failed to read '${name}'.`;
      continue;
    }

    try {
      if (image.sizeBytes <= 0 || image.sizeBytes > PROVIDER_SEND_TURN_MAX_IMAGE_BYTES) {
        error = `'${name}' exceeds the 10 MB attachment limit.`;
        continue;
      }

      const fileUri = await persistComposerAttachmentFile(
        image.uri,
        image.name,
        PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
      );
      attachments.push(
        await ownedComposerImageAttachment({ fileUri, name: image.name, mimeType: image.mimeType }),
      );
    } catch (cause) {
      error = cause instanceof Error ? cause.message : `Failed to read '${name}'.`;
    } finally {
      if (image.uri !== asset.uri) await removeTemporaryPhoto(image.uri);
    }
  }

  return {
    attachments,
    error,
  };
}

function mimeTypeFromUri(uri: string): string {
  const ext = uri.split(".").pop()?.toLowerCase();
  switch (ext) {
    case "png":
      return "image/png";
    case "jpg":
    case "jpeg":
      return "image/jpeg";
    case "gif":
      return "image/gif";
    case "webp":
      return "image/webp";
    case "heic":
      return "image/heic";
    default:
      return "image/png";
  }
}

function isOwnedPastedImageUri(uri: string): boolean {
  try {
    const url = new URL(uri);
    if (url.protocol !== "file:") {
      return false;
    }
    const segments = url.pathname.split("/").filter(Boolean);
    return segments.at(-2) === OWNED_PASTED_IMAGE_DIRECTORY;
  } catch {
    return false;
  }
}

/** Leave out existingCount when the draft store caps after its duplicate check. */
export async function convertPastedImagesToAttachments(input: {
  readonly uris: ReadonlyArray<string>;
  readonly existingCount?: number;
}): Promise<{
  readonly attachments: ReadonlyArray<DraftComposerImageAttachment>;
  readonly error: string | null;
}> {
  const { File } = await import("expo-file-system");
  const remainingSlots =
    input.existingCount === undefined
      ? Number.POSITIVE_INFINITY
      : PROVIDER_SEND_TURN_MAX_ATTACHMENTS - input.existingCount;
  const attachments: DraftComposerImageAttachment[] = [];
  let error: string | null = null;

  for (const [index, uri] of input.uris.entries()) {
    const temporaryUris = isOwnedPastedImageUri(uri) ? [uri] : [];
    try {
      if (index >= Math.max(0, remainingSlots)) {
        continue;
      }
      const file = new File(uri);
      const reportedMimeType = file.type;
      const sourceMimeType = reportedMimeType?.startsWith("image/")
        ? reportedMimeType
        : mimeTypeFromUri(uri);
      let mimeType = isProviderSendTurnSupportedImageMimeType(sourceMimeType)
        ? sourceMimeType
        : "image/jpeg";
      const rendered = mimeType === sourceMimeType ? null : await renderPhoto(uri);
      const pastedBase64 = rendered?.base64 ?? (await file.base64());
      const fitted = rendered ?? (await fitComposerImage({ uri, mimeType, base64: pastedBase64 }));
      if (fitted !== null) {
        temporaryUris.push(fitted.uri);
      }
      let base64 = fitted?.base64 ?? pastedBase64;
      let sourceUri = fitted?.uri ?? uri;
      if (
        rendered === null &&
        estimateBase64ByteSize(base64) > PROVIDER_SEND_TURN_MAX_IMAGE_BYTES
      ) {
        const jpeg = await renderPhoto(uri);
        temporaryUris.push(jpeg.uri);
        mimeType = "image/jpeg";
        base64 = jpeg.base64;
        sourceUri = jpeg.uri;
      }
      const sizeBytes = estimateBase64ByteSize(base64);
      if (sizeBytes <= 0 || sizeBytes > PROVIDER_SEND_TURN_MAX_IMAGE_BYTES) {
        error =
          sizeBytes > 0
            ? "A pasted image exceeds the 10 MB attachment limit."
            : "Could not read a pasted image.";
        continue;
      }
      const name = `pasted-image.${mimeType.split("/")[1] ?? "png"}`;
      const { CryptoDigestAlgorithm, digestStringAsync } = await import("expo-crypto");
      const contentDigest = await digestStringAsync(CryptoDigestAlgorithm.SHA256, base64);
      const fileUri = await persistComposerAttachmentFile(
        sourceUri,
        name,
        PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
      );
      attachments.push(
        await ownedComposerImageAttachment({ fileUri, name, mimeType, contentDigest }),
      );
    } catch (cause) {
      console.warn("Failed to read pasted image", uri, cause);
      error = "Could not read a pasted image.";
    } finally {
      for (const temporaryUri of temporaryUris) {
        try {
          const file = new File(temporaryUri);
          if (file.exists) {
            file.delete();
          }
        } catch (error) {
          console.warn("Failed to remove temporary pasted image", temporaryUri, error);
        }
      }
    }
  }

  return { attachments, error };
}
