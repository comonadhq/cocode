import type { ScopedThreadRef } from "@cocode/contracts/environment";

import type { ImagePreviewActions } from "../../components/ui/FilePreviewModal";
import { openAttachmentFile } from "../../lib/attachmentFile";
import {
  useAddDrawingToThreadChat,
  useAddFilesToThreadChat,
  useThreadAttachmentAccess,
} from "../../state/use-thread-attachment-actions";

export function useChatImageActions(
  ref: ScopedThreadRef,
  options: { readonly isEnabled: boolean; readonly closeViewer: () => void },
): ImagePreviewActions | undefined {
  const { canAddToChat } = useThreadAttachmentAccess(ref);
  const addToChat = useAddFilesToThreadChat(ref);
  const addDrawing = useAddDrawingToThreadChat(ref);
  const { isEnabled, closeViewer } = options;
  if (!isEnabled || !canAddToChat) return undefined;
  return {
    onAddToChat: (item) => {
      closeViewer();
      void addToChat([item], openAttachmentFile);
    },
    onMarkedUp: (item, drawing) => {
      closeViewer();
      void addDrawing(item, drawing);
    },
  };
}
