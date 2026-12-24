import { AuthOrchestrationOperateScope } from "@cocode/contracts/auth";
import type { ThreadId } from "@cocode/contracts/baseSchemas";
import { scopeThreadRef } from "@cocode/client-runtime/environment";
import { useGT } from "gt-react";
import { useState } from "react";

import { useEnvironmentConnected } from "../../state/environments";
import { useEnvironmentScope } from "../../state/session";
import { toastManager } from "../ui/toast";
import type { StoredAttachment } from "./ExpandedImagePreview";
import {
  type AttachmentDeleteRequest,
  attachmentDeleteRequest,
  DeleteAttachmentsDialog,
  useDeleteAttachments,
} from "./threadAttachmentActions";

interface DeleteQuestion {
  readonly stored: StoredAttachment;
  readonly request: AttachmentDeleteRequest;
  readonly open: boolean;
}

export function useStoredAttachmentDelete(
  stored: StoredAttachment | undefined,
  currentThreadId: ThreadId | undefined,
  onDeleted: (stored: StoredAttachment) => void,
) {
  const gt = useGT();
  const environmentId = stored?.environmentId ?? null;
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const connected = useEnvironmentConnected(environmentId);
  const deleteAttachments = useDeleteAttachments();
  const [question, setQuestion] = useState<DeleteQuestion | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  const ask = () => {
    if (stored === undefined) return;
    const { environmentId, entry } = stored;
    const threadRef = scopeThreadRef(environmentId, currentThreadId ?? entry.threadId);
    const request = attachmentDeleteRequest(threadRef, [entry]);
    if (request.entries.length > 0) return setQuestion({ stored, request, open: true });
    toastManager.add({
      type: "info",
      title: gt`This file is on your disk. CoCode does not delete it.`,
    });
  };
  const close = () => setQuestion((current) => current && { ...current, open: false });
  const confirm = async ({ stored: asked, request }: DeleteQuestion) => {
    close();
    setIsDeleting(true);
    const deleted = await deleteAttachments(asked.environmentId, request.entries);
    setIsDeleting(false);
    if (deleted.length > 0) onDeleted(asked);
  };
  return {
    canDelete: stored !== undefined && canOperate,
    disabled: !connected || isDeleting,
    isDeleting,
    ask,
    dialog: question && (
      <DeleteAttachmentsDialog
        overMedia
        request={question.request}
        open={question.open}
        onClose={close}
        onConfirm={() => void confirm(question)}
      />
    ),
  };
}
