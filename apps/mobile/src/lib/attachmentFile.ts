import { videoMimeType } from "@cocode/shared/video";
import { getMessages, msg } from "gt-react-native";

import type { FilePreviewItem } from "../components/ui/FilePreviewModal.types";
import { refreshAssetUrl } from "../state/assets";
import { downloadAttachmentForPreview, downloadFileName } from "./attachmentDownload";
import type { OpenedAttachmentFile } from "./composerImages";
import { filePreviewName } from "./filePreviewGallery";
import { loadLocalAttachmentPreview } from "./localAttachmentPreview";
import { normalizeNativeMarkdownUrl } from "./markdownLinks";

const EXTENSION = /\.[a-z0-9]{1,8}$/i;

const extensionOfUrl = (url: string) =>
  /^https?:/i.test(url) ? (EXTENSION.exec(new URL(url).pathname)?.[0] ?? "") : "";

export async function openAttachmentFile(
  item: FilePreviewItem,
  signal: AbortSignal,
): Promise<OpenedAttachmentFile> {
  const m = await getMessages();
  const source = item.actionsSource;
  const name = source?.name ?? item.name ?? filePreviewName(item);
  const mimeType = source?.mimeType ?? item.mimeType ?? (item.kind === "image" ? "image/*" : "");
  if ("attachment" in item) {
    const local = await loadLocalAttachmentPreview(item.attachment, signal);
    if (local === null) throw new Error(m(msg("Attach the file again and retry.")));
    return { uri: local.uri, name, mimeType, dispose: local.dispose };
  }
  const url =
    "uri" in item
      ? normalizeNativeMarkdownUrl(item.uri)
      : await refreshAssetUrl(item.environmentId, item.resource, signal);
  if (url === null) throw new Error(m(msg("Reconnect to this environment and try again.")));
  const named = downloadFileName(name, mimeType);
  const fileName = EXTENSION.test(named) ? named : named + extensionOfUrl(url);
  const type = mimeType || (videoMimeType({ name: fileName, mimeType: "" }) ?? "");
  if (/^(file|content):/i.test(url)) {
    return { uri: url, name: fileName, mimeType: type, dispose: () => {} };
  }
  const file = await downloadAttachmentForPreview({
    url,
    attachment: { name: fileName, mimeType: type },
    signal,
    allowInlineImage: true,
  });
  if (file === null) throw new Error(m(msg("The attachment is unavailable.")));
  return { uri: file.uri, name: fileName, mimeType: type, dispose: file.dispose };
}
