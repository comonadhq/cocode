import type { ScopedThreadRef } from "@cocode/contracts/environment";

import type { FilePreviewItem, ImagePreviewActions } from "../../components/ui/FilePreviewModal";
import { openAttachmentFile } from "../../lib/attachmentFile";
import {
  useAddFilesToThreadChat,
  useThreadAttachmentAccess,
} from "../../state/use-thread-attachment-actions";

export function useChatImageActions(
  ref: ScopedThreadRef,
  options: { readonly isEnabled: boolean; readonly closeViewer: () => void },
): ImagePreviewActions | undefined {
  const { canAddToChat } = useThreadAttachmentAccess(ref);
  const addToChat = useAddFilesToThreadChat(ref);
  const { isEnabled, closeViewer } = options;
  if (!isEnabled || !canAddToChat) return undefined;
  const add = (
    item: FilePreviewItem,
    openFile: Parameters<typeof addToChat<FilePreviewItem>>[1],
  ) => {
    closeViewer();
    return addToChat([item], openFile);
  };
  return {
    onAddToChat: (item) => void add(item, openAttachmentFile),
    onMarkedUp: (item, { dispose, ...copy }) =>
      void add(item, async () => ({ ...copy, dispose: () => {} })).finally(dispose),
  };
}
