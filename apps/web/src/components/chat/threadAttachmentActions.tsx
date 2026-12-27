import { RegistryContext } from "@effect/atom-react";
import { thrownErrorMessage } from "@cocode/client-runtime/errors";
import { previewFileMimeType } from "@cocode/client-runtime/state/attachments";
import { squashAtomCommandFailure } from "@cocode/client-runtime/state/runtime";
import {
  addThreadAttachmentsToDraft,
  type AddedToDraft,
  canDeleteThreadAttachment,
  deleteThreadAttachments,
  forksMadeAfter,
} from "@cocode/client-runtime/state/threadAttachments";
import { AuthOrchestrationOperateScope } from "@cocode/contracts/auth";
import type { EnvironmentId } from "@cocode/contracts/baseSchemas";
import type { ScopedThreadRef } from "@cocode/contracts/environment";
import type { ThreadAttachmentEntry } from "@cocode/contracts/threadAttachments";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { part, plural, T, useGT, useMessages } from "gt-react";
import { type ComponentProps, type RefObject, useContext } from "react";

import { resolveAssetUrl } from "~/assets/assetUrls";
import type { ComposerHandleRef } from "~/composerHandleContext";
import { useStableCallback } from "~/hooks/useStableCallback";
import { useRightPanelStore } from "~/rightPanelStore";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { assetEnvironment } from "~/state/assets";
import { readEnvironmentScope, readPreparedConnection } from "~/state/session";
import { environmentThreadShells, threadEnvironment } from "~/state/threads";
import { useAtomQueryRunner } from "~/state/use-atom-query-runner";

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
import { toastManager } from "../ui/toast";
import { storedAttachmentFileName, storedAttachmentItem } from "./ExpandedImagePreview";
import { pendingDraftWork } from "./pendingDraftWork";
import { invalidatePendingSubmit } from "./preparingComposerImages";
import { prepareDraftFile } from "./useComposerAttachmentIntake";

class AttachmentUnreadable extends Schema.TaggedError<AttachmentUnreadable>()(
  "AttachmentUnreadable",
  { cause: Schema.Defect() },
) {}

export type AddAttachmentsToChat = (
  entries: ReadonlyArray<ThreadAttachmentEntry>,
) => Promise<AddedToDraft<ThreadAttachmentEntry> | null>;

function useAttachmentBlob() {
  const gt = useGT();
  const createAssetUrl = useAtomQueryRunner(assetEnvironment.createUrl, {
    reportFailure: false,
    refresh: true,
  });
  return async (environmentId: EnvironmentId, entry: ThreadAttachmentEntry, download = false) => {
    const asset = entry.asset;
    const resource =
      download &&
      (asset._tag === "attachment" ||
        asset._tag === "media-file" ||
        asset._tag === "draft-workspace-file")
        ? { ...asset, disposition: "attachment" as const }
        : asset;
    const minted = await createAssetUrl({ environmentId, input: { resource } });
    if (minted._tag === "Failure") throw squashAtomCommandFailure(minted);
    const connection = readPreparedConnection(environmentId);
    const url = connection && resolveAssetUrl(connection.httpBaseUrl, minted.value.relativeUrl);
    const response = url ? await fetch(url) : null;
    if (!response?.ok) throw new Error(gt`The attachment is unavailable.`);
    return response.blob();
  };
}

export function useDownloadAttachments() {
  const gt = useGT();
  const readBlob = useAttachmentBlob();
  return useStableCallback(
    async (environmentId: EnvironmentId, entries: ReadonlyArray<ThreadAttachmentEntry>) => {
      for (const entry of entries) {
        try {
          const url = URL.createObjectURL(await readBlob(environmentId, entry, true));
          setTimeout(() => URL.revokeObjectURL(url), 30000);
          const anchor = document.createElement("a");
          anchor.href = url;
          anchor.download = storedAttachmentFileName(entry);
          anchor.click();
        } catch {
          toastManager.add({
            type: "error",
            title: gt`Could not download ${{ name: entry.name }}`,
          });
        }
      }
    },
  );
}

export function useAddAttachmentsToChat(input: {
  readonly environmentId: EnvironmentId;
  readonly routeThreadKey: string;
  readonly currentRouteThreadKeyRef: RefObject<string | null>;
  readonly composerRef: ComposerHandleRef;
  readonly enabled: boolean;
}): AddAttachmentsToChat {
  const { environmentId, routeThreadKey, currentRouteThreadKeyRef, composerRef, enabled } = input;
  const gt = useGT();
  const readBlob = useAttachmentBlob();
  const load = async (entry: ThreadAttachmentEntry) => {
    const blob = await readBlob(environmentId, entry);
    const type =
      entry.kind === "image" || entry.kind === "video"
        ? previewFileMimeType({
            kind: entry.kind,
            reportedType: blob.type,
            head: new Uint8Array(await blob.slice(0, 12).arrayBuffer()),
          })
        : (entry.mimeType ?? blob.type);
    const { actionsSource } = storedAttachmentItem({ environmentId, entry, detail: "" });
    const name = actionsSource?.name ?? entry.name;
    const prepared = await prepareDraftFile(new File([blob], name, { type }));
    if (prepared === null) throw new Error("A message cannot carry this file.");
    return prepared;
  };
  return useStableCallback(async (entries) => {
    const composer = composerRef.current;
    if (!enabled || !composer?.acceptsNewAttachments) {
      toastManager.add({
        type: "error",
        title: gt`Unable to add to chat`,
        description: gt`The chat isn't ready to accept input right now.`,
      });
      return null;
    }
    const draftKey = composer.getAttachmentTargetKey();
    const isOpen = () =>
      currentRouteThreadKeyRef.current === routeThreadKey &&
      composerRef.current?.getAttachmentTargetKey() === draftKey &&
      readEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
    pendingDraftWork.begin(draftKey);
    const result = await Effect.runPromise(
      addThreadAttachmentsToDraft({
        items: entries,
        load: (entry) =>
          Effect.tryPromise({
            try: () => load(entry),
            catch: (cause) => new AttachmentUnreadable({ cause }),
          }),
        draft: {
          isOpen,
          files: () => composerRef.current?.reservedAttachments() ?? [],
          attach: (file) => composerRef.current?.attachPrepared(file) === true,
        },
      }),
    ).finally(() => pendingDraftWork.end(draftKey));
    if (result.added.length === 0) invalidatePendingSubmit(draftKey);
    const [added, didNotFit, failed] = [
      result.added.length,
      result.didNotFit.length,
      result.failed.length,
    ];
    if (!isOpen()) {
      if (added < entries.length) {
        toastManager.add({
          type: "info",
          title: gt`${{ added }} of ${{ total: entries.length }} added to chat`,
          description: gt`You left the message before all files were ready.`,
        });
      }
      return result;
    }
    toastManager.add({
      type: didNotFit + failed > 0 ? "warning" : "success",
      title: [
        gt`${{ added }} added.`,
        ...(didNotFit > 0 ? [gt`${{ didNotFit }} did not fit in one message.`] : []),
        ...(failed > 0 ? [gt`${{ failed }} could not be added.`] : []),
      ].join(" "),
    });
    return result;
  });
}

export function useDeleteAttachments() {
  const registry = useContext(RegistryContext);
  const gt = useGT();
  const m = useMessages();
  return async (environmentId: EnvironmentId, entries: ReadonlyArray<ThreadAttachmentEntry>) => {
    const { deleted, inUse, notSent, failed, error } = await Effect.runPromise(
      deleteThreadAttachments({
        entries,
        remove: (input) =>
          threadEnvironment.removeAttachments.run(registry, { environmentId, input }),
      }),
    );
    useRightPanelStore.getState().closeDeletedAttachments(
      environmentId,
      deleted.map((entry) => entry.key),
    );
    const refused = inUse.length + notSent.length;
    const total = deleted.length + refused + failed.length;
    if (total === 1 && refused === 1) {
      toastManager.add({
        type: "warning",
        title:
          notSent.length === 1
            ? gt`This message did not reach the agent yet. Continue it or send it again first.`
            : gt`An agent is using this now. Try again when it finishes.`,
      });
    } else if (refused + failed.length > 0) {
      const reason = thrownErrorMessage(Option.getOrNull(error), m);
      toastManager.add({
        type: failed.length > 0 ? "error" : "warning",
        title:
          total === 1
            ? gt`Could not delete the attachment`
            : [
                gt`${{ deleted: deleted.length }} of ${{ total }} deleted.`,
                ...(inUse.length > 0
                  ? [
                      gt`${plural(
                        { count: inUse.length },
                        {
                          one: part`${{ count: inUse.length }} is in use.`,
                          other: part`${{ count: inUse.length }} are in use.`,
                        },
                      )}`,
                    ]
                  : []),
                ...(notSent.length > 0
                  ? [gt`${{ count: notSent.length }} did not reach the agent yet.`]
                  : []),
              ].join(" "),
        ...(reason ? { description: reason } : {}),
      });
    }
    return deleted;
  };
}

export interface AttachmentDeleteRequest {
  readonly entries: ReadonlyArray<ThreadAttachmentEntry>;
  readonly keptOnDisk: number;
  readonly mayShowInForks: boolean;
}

export function attachmentDeleteRequest(
  { environmentId, threadId }: ScopedThreadRef,
  selected: ReadonlyArray<ThreadAttachmentEntry>,
): AttachmentDeleteRequest {
  const entries = selected.filter(canDeleteThreadAttachment);
  const shells = appAtomRegistry.get(environmentThreadShells.environmentThreadsAtom(environmentId));
  return {
    entries,
    keptOnDisk: selected.length - entries.length,
    mayShowInForks: forksMadeAfter(shells, entries).some((fork) => fork !== threadId),
  };
}

export function DeleteAttachmentsDialog(props: {
  readonly request: AttachmentDeleteRequest;
  readonly open: boolean;
  readonly overMedia?: boolean;
  readonly finalFocus?: ComponentProps<typeof AlertDialogPopup>["finalFocus"];
  readonly onClose: () => void;
  readonly onConfirm: () => void;
}) {
  const { entries, mayShowInForks, keptOnDisk } = props.request;
  const gt = useGT();
  const count = entries.length;
  const single = count === 1 ? entries[0] : undefined;
  const originals = entries.filter((entry) => entry.userFilePath !== undefined).length;
  return (
    <AlertDialog open={props.open} onOpenChange={(open) => !open && props.onClose()}>
      <AlertDialogPopup overMedia={props.overMedia === true} finalFocus={props.finalFocus}>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {single ? gt`Delete "${{ name: single.name }}"?` : gt`Delete ${{ count }} attachments?`}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {[
              single
                ? gt`It leaves this chat and CoCode's storage on this machine. You cannot undo this. The agent has already seen it.`
                : gt`They leave this chat and CoCode's storage on this machine. You cannot undo this. The agent has already seen them.`,
              ...(originals > 0
                ? [
                    single
                      ? gt`The original file stays on your disk.`
                      : originals === count
                        ? gt`The original files stay on your disk.`
                        : gt`${plural(
                            { count: originals },
                            {
                              one: part`${{ count: originals }} original file stays on your disk.`,
                              other: part`${{ count: originals }} original files stay on your disk.`,
                            },
                          )}`,
                  ]
                : []),
              ...(keptOnDisk > 0
                ? [
                    gt`${plural(
                      { count: keptOnDisk },
                      {
                        one: part`${{ count: keptOnDisk }} file is on your disk. CoCode does not delete it.`,
                        other: part`${{ count: keptOnDisk }} files are on your disk. CoCode does not delete them.`,
                      },
                    )}`,
                  ]
                : []),
              ...(mayShowInForks
                ? [
                    single
                      ? gt`A fork that shows it loses it too.`
                      : gt`A fork that shows them loses them too.`,
                  ]
                : []),
            ].join(" ")}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogClose render={<Button variant="outline" />}>
            <T>Cancel</T>
          </AlertDialogClose>
          <Button variant="destructive" onClick={props.onConfirm}>
            <T>Delete</T>
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}
