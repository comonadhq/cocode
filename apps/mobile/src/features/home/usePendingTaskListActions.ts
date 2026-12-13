import type { MessageId } from "@cocode/contracts";
import * as Dialog from "../../components/ui/Dialog";
import { useCallback } from "react";

import { removeThreadOutboxMessage } from "../../state/thread-outbox-removal";
import { clearComposerDraftContent } from "../../state/use-composer-drafts";
import type { PendingNewTask } from "../../state/use-pending-new-tasks";
import { appAtomRegistry } from "../../state/atom-registry";
import {
  editingQueuedMessageIdsAtom,
  holdEditingQueuedMessage,
  releaseEditingQueuedMessage,
} from "../../state/use-thread-outbox";
import { withThreadDismissal } from "./thread-dismissal";

const deletingMessageIds = new Set<MessageId>();

export function usePendingTaskListActions(
  selectThreadRoute: (params: ReactNavigation.RootParamList["Thread"]) => void,
): {
  readonly openPendingTask: (pendingTask: PendingNewTask) => void;
  readonly confirmDeletePendingTask: (pendingTask: PendingNewTask) => void;
} {
  const openPendingTask = useCallback(
    (pendingTask: PendingNewTask) => {
      selectThreadRoute(
        pendingTask.kind === "pending"
          ? {
              environmentId: String(pendingTask.environmentId),
              threadId: String(pendingTask.message.threadId),
            }
          : {
              draft: {
                environmentId: String(pendingTask.environmentId),
                projectId: String(pendingTask.projectId),
                draftId: pendingTask.draftKey,
              },
            },
      );
    },
    [selectThreadRoute],
  );

  const confirmDeletePendingTask = useCallback((pendingTask: PendingNewTask) => {
    if (pendingTask.kind === "draft") {
      Dialog.alert("Discard draft?", `“${pendingTask.title}” will be removed.`, [
        { text: "Cancel", style: "cancel" },
        {
          text: "Discard",
          style: "destructive",
          onPress: () => {
            void withThreadDismissal(
              pendingTask.key,
              async () =>
                clearComposerDraftContent(pendingTask.draftKey, {
                  clearModelSelection: true,
                  clearWorkspaceSelection: true,
                }),
              () => true,
            );
          },
        },
      ]);
      return;
    }
    const { messageId } = pendingTask.message;
    if (deletingMessageIds.has(messageId)) return;
    deletingMessageIds.add(messageId);
    const heldByEditor = appAtomRegistry.get(editingQueuedMessageIdsAtom)[messageId];
    holdEditingQueuedMessage(messageId);
    const releaseUnlessEditing = () => {
      deletingMessageIds.delete(messageId);
      if (!heldByEditor) releaseEditingQueuedMessage(messageId);
    };
    Dialog.confirm({
      title: "Delete pending task?",
      message: `“${pendingTask.title}” has not been sent yet and will be removed from the outbox.`,
      confirmText: "Delete",
      destructive: true,
      onCancel: releaseUnlessEditing,
      onConfirm: () => {
        const remove = () => removeThreadOutboxMessage(pendingTask.message);
        void (
          heldByEditor
            ? remove()
            : withThreadDismissal(pendingTask.key, remove, (removed) => removed)
        )
          .then((removed) => {
            if (!removed) return releaseUnlessEditing();
            deletingMessageIds.delete(messageId);
            releaseEditingQueuedMessage(messageId);
          })
          .catch((error) => {
            releaseUnlessEditing();
            Dialog.alert(
              "Could not delete pending task",
              error instanceof Error ? error.message : "The pending task could not be removed.",
            );
          });
      },
    });
  }, []);

  return { openPendingTask, confirmDeletePendingTask };
}
