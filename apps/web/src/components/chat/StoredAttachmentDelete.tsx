import { thrownErrorMessage } from "@cocode/client-runtime/errors";
import { squashAtomCommandFailure } from "@cocode/client-runtime/state/runtime";
import { threadAttachmentRemovals } from "@cocode/client-runtime/state/threadAttachments";
import { AuthOrchestrationOperateScope } from "@cocode/contracts/auth";
import { OrchestrationV2DispatchCommandError } from "@cocode/contracts/orchestrationV2";
import type { ThreadAttachmentEntry } from "@cocode/contracts/threadAttachments";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import { part, plural, T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { readThreadShells } from "../../state/entities";
import { useEnvironmentConnected } from "../../state/environments";
import { useEnvironmentScope } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { stackedThreadToast, toastManager } from "../ui/toast";
import type { StoredAttachment } from "./ExpandedImagePreview";

const isDispatchError = Schema.is(OrchestrationV2DispatchCommandError);

const countForksWith = ({ environmentId, entry }: StoredAttachment) =>
  readThreadShells().filter(
    (shell) =>
      shell.environmentId === environmentId &&
      shell.lineage.sideChat !== true &&
      shell.forkedFrom?.type === "run" &&
      shell.forkedFrom.threadId === entry.threadId &&
      shell.createdAt >= DateTime.formatIso(entry.createdAt),
  ).length;

const keepsFileOnDisk = ({ key, userFilePath }: ThreadAttachmentEntry) =>
  key.startsWith("tool-image:") && userFilePath !== undefined;

interface DeleteQuestion {
  readonly stored: StoredAttachment;
  readonly forks: number;
}

export function useStoredAttachmentDelete(
  stored: StoredAttachment | undefined,
  onDeleted: (stored: StoredAttachment) => void,
) {
  const gt = useGT();
  const m = useMessages();
  const environmentId = stored?.environmentId ?? null;
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const connected = useEnvironmentConnected(environmentId);
  const removeAttachments = useAtomCommand(threadEnvironment.removeAttachments, {
    reportFailure: false,
  });
  const [question, setQuestion] = useState<DeleteQuestion | null>(null);
  const [deleting, setDeleting] = useState(false);

  const ask = () => {
    if (stored === undefined) return;
    if (threadAttachmentRemovals([stored.entry]).length === 0) {
      toastManager.add({
        type: "info",
        title: gt`This file is on your disk. CoCode does not delete it.`,
      });
      return;
    }
    setQuestion({ stored, forks: countForksWith(stored) });
  };
  const confirm = async ({ stored: asked }: DeleteQuestion) => {
    const [removal] = threadAttachmentRemovals([asked.entry]);
    if (removal === undefined) return;
    setQuestion(null);
    setDeleting(true);
    const result = await removeAttachments({
      environmentId: asked.environmentId,
      input: removal,
    });
    setDeleting(false);
    if (result._tag === "Success") {
      onDeleted(asked);
      return;
    }
    const error = squashAtomCommandFailure(result);
    const isInUse = isDispatchError(error) && error.attachmentsInUse !== undefined;
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: isInUse
          ? gt`An agent is using this now. Try again when it finishes.`
          : gt`Could not delete the attachment`,
        ...(isInUse ? {} : { description: thrownErrorMessage(error, m) }),
      }),
    );
  };
  return {
    canDelete: stored !== undefined && canOperate,
    disabled: !connected || deleting,
    isDeleting: deleting,
    ask,
    dialog: (
      <DeleteStoredAttachmentDialog
        question={question}
        onCancel={() => setQuestion(null)}
        onConfirm={(asked) => void confirm(asked)}
      />
    ),
  };
}

function DeleteStoredAttachmentDialog({
  question,
  onCancel,
  onConfirm,
}: {
  readonly question: DeleteQuestion | null;
  readonly onCancel: () => void;
  readonly onConfirm: (question: DeleteQuestion) => void;
}) {
  const gt = useGT();
  return (
    <AlertDialog
      open={question !== null}
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
    >
      <AlertDialogPopup overMedia>
        {question ? (
          <>
            <AlertDialogHeader>
              <AlertDialogTitle>
                {gt`Delete "${{ title: question.stored.entry.name }}"?`}
              </AlertDialogTitle>
              <AlertDialogDescription>
                {[
                  gt`It leaves this chat and CoCode's storage on this machine. You cannot undo this. The agent has already seen it.`,
                  keepsFileOnDisk(question.stored.entry)
                    ? gt`The original file stays on your disk.`
                    : null,
                  question.forks > 0
                    ? gt`${plural(
                        { count: question.forks },
                        {
                          one: part`It also leaves ${{ count: question.forks }} fork of this thread.`,
                          other: part`It also leaves ${{ count: question.forks }} forks of this thread.`,
                        },
                      )}`
                    : null,
                ]
                  .filter(Boolean)
                  .join(" ")}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogClose render={<Button variant="outline" />}>
                <T>Cancel</T>
              </AlertDialogClose>
              <Button variant="destructive" onClick={() => onConfirm(question)}>
                {gt`Delete`}
              </Button>
            </AlertDialogFooter>
          </>
        ) : null}
      </AlertDialogPopup>
    </AlertDialog>
  );
}
