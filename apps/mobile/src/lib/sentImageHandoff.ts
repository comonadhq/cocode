import type { EnvironmentId } from "@cocode/contracts";
import type { ImageDimensions } from "@cocode/shared/imageDimensions";

const MAX_ENTRIES = 64;
const sizes = new Map<
  string,
  { readonly size: ImageDimensions; readonly draftAttachmentId: string | undefined }
>();

function imageKey(kind: "draft" | "sent", environmentId: EnvironmentId, id: string): string {
  return JSON.stringify([kind, environmentId, id]);
}

export function isKnownImageSize(size: ImageDimensions): boolean {
  return (
    Number.isFinite(size.width) && Number.isFinite(size.height) && size.width > 0 && size.height > 0
  );
}

function remember(key: string, size: ImageDimensions, draftAttachmentId?: string): void {
  if (!isKnownImageSize(size)) return;
  sizes.delete(key);
  sizes.set(key, { size: { width: size.width, height: size.height }, draftAttachmentId });
  if (sizes.size > MAX_ENTRIES) {
    const oldest = sizes.keys().next().value;
    if (oldest !== undefined) sizes.delete(oldest);
  }
}

export function rememberDraftImageSize(
  environmentId: EnvironmentId,
  attachmentId: string,
  size: ImageDimensions,
): void {
  remember(imageKey("draft", environmentId, attachmentId), size);
}

export function rememberSentImageSize(
  environmentId: EnvironmentId,
  mediaKey: string,
  draftAttachmentId: string,
  size: ImageDimensions,
): void {
  remember(imageKey("sent", environmentId, mediaKey), size, draftAttachmentId);
}

export function sentImageSize(
  environmentId: EnvironmentId,
  mediaKey: string | undefined,
  draftAttachmentId?: string,
): ImageDimensions | undefined {
  const sent =
    mediaKey === undefined ? undefined : sizes.get(imageKey("sent", environmentId, mediaKey));
  if (
    sent !== undefined &&
    (draftAttachmentId === undefined || sent.draftAttachmentId === draftAttachmentId)
  ) {
    return sent.size;
  }
  return draftAttachmentId === undefined
    ? undefined
    : sizes.get(imageKey("draft", environmentId, draftAttachmentId))?.size;
}
