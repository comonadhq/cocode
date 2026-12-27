import { RegistryContext } from "@effect/atom-react";
import { thrownErrorMessage } from "@cocode/client-runtime/errors";
import { threadHandoffClosesComposer } from "@cocode/client-runtime/state/peerLinks";
import type { EnvironmentThreadShell } from "@cocode/client-runtime/state/shell";
import {
  type AddedToDraft,
  canDeleteThreadAttachment,
  type DeletedThreadAttachments,
  deleteThreadAttachments,
  forksOf,
} from "@cocode/client-runtime/state/threadAttachments";
import { AuthOrchestrationOperateScope } from "@cocode/contracts/auth";
import type {
  ExecutionEnvironmentCapabilities,
  ScopedThreadRef,
} from "@cocode/contracts/environment";
import { isProviderNativeSubagentThread } from "@cocode/contracts/orchestrationV2";
import type { ThreadAttachmentEntry } from "@cocode/contracts/threadAttachments";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { Image } from "expo-image";
import { part, plural, useGT, useMessages } from "gt-react-native";
import { use } from "react";
import { AccessibilityInfo } from "react-native";

import * as Dialog from "../components/ui/Dialog";
import type { MarkedUpImage } from "../components/ui/FilePreviewModal.types";
import { shareLocalAttachment } from "../lib/attachmentDownload";
import {
  type OpenedAttachmentFile,
  prepareComposerAttachment,
  removePersistedComposerAttachmentFile,
} from "../lib/composerImages";
import { scopedThreadKey } from "../lib/scopedEntities";
import { useEnvironmentServerConfig, useQuietThreadShellSelector } from "./entities";
import { loadResizeImageAttachments } from "./preferences";
import { useEnvironmentConnection } from "./presentation";
import {
  getQueuedRunEdit,
  isQueuedRunEditSaving,
  keptQueuedEditAttachments,
  openDraftKey,
} from "./queued-run-edit";
import { useEnvironmentScope } from "./session";
import { addFilesToDraft } from "./threadAttachmentDraft";
import { environmentThreadShells, threadEnvironment } from "./threads";
import { getComposerDraftSnapshot } from "./use-composer-drafts";

export interface ThreadAttachmentAccess {
  readonly isSupported: boolean;
  readonly needsServerUpdate: boolean;
  readonly isConnected: boolean;
  readonly canDelete: boolean;
  readonly canAddToChat: boolean;
}

export const takesMessages = (
  thread: Pick<EnvironmentThreadShell, "source" | "handoff"> | null,
): boolean =>
  thread !== null &&
  !isProviderNativeSubagentThread(thread.source) &&
  !threadHandoffClosesComposer(thread.handoff);

export function threadAttachmentAccess(session: {
  readonly capabilities: Pick<ExecutionEnvironmentCapabilities, "threadAttachments"> | undefined;
  readonly isConnected: boolean;
  readonly mayOperate: boolean;
  readonly takesMessages: boolean;
}): ThreadAttachmentAccess {
  const { capabilities, isConnected } = session;
  const isSupported = capabilities?.threadAttachments === true;
  const canDelete = isSupported && isConnected && session.mayOperate;
  return {
    isSupported,
    needsServerUpdate: capabilities !== undefined && !isSupported,
    isConnected,
    canDelete,
    canAddToChat: canDelete && session.takesMessages,
  };
}

export function useThreadAttachmentAccess(ref: ScopedThreadRef | null): ThreadAttachmentAccess {
  const environmentId = ref?.environmentId ?? null;
  const serverConfig = useEnvironmentServerConfig(environmentId);
  const { connection } = useEnvironmentConnection(environmentId);
  return threadAttachmentAccess({
    capabilities: serverConfig?.environment.capabilities,
    isConnected: connection?.phase === "connected",
    mayOperate: useEnvironmentScope(environmentId, AuthOrchestrationOperateScope),
    takesMessages: useQuietThreadShellSelector(ref, takesMessages),
  });
}

type OpenFile<Item> = (item: Item, signal: AbortSignal) => Promise<OpenedAttachmentFile>;

function useAddFilesToDraft(ref: ScopedThreadRef | null) {
  const gt = useGT();
  const { canAddToChat } = useThreadAttachmentAccess(ref);
  const maxFileBytes = useEnvironmentServerConfig(ref?.environmentId ?? null)?.environment
    .capabilities.fileAttachments?.maxUploadBytes;
  return async <Item>(items: ReadonlyArray<Item>, openFile: OpenFile<Item>) => {
    const threadKey = ref && scopedThreadKey(ref.environmentId, ref.threadId);
    if (!threadKey || !canAddToChat || isQueuedRunEditSaving(threadKey)) {
      const result: AddedToDraft<Item> = { added: [], didNotFit: [], failed: items };
      return {
        result,
        isComplete: false,
        title: gt`Unable to add to chat`,
        summary: gt`The chat isn't ready to accept input right now.`,
      };
    }
    const edit = getQueuedRunEdit(threadKey);
    const draftKey = openDraftKey(threadKey, edit);
    const result: AddedToDraft<Item> = await addFilesToDraft({
      draftKey,
      items,
      load: async (item, signal) => {
        const resizeImages = await loadResizeImageAttachments();
        return prepareComposerAttachment(await openFile(item, signal), {
          maxFileBytes,
          resizeImages,
        });
      },
      keptAttachments: () =>
        edit === null
          ? []
          : keptQueuedEditAttachments(edit, getComposerDraftSnapshot(draftKey).context),
      removeFile: removePersistedComposerAttachmentFile,
    });
    const [added, didNotFit, failed] = [
      result.added.length,
      result.didNotFit.length,
      result.failed.length,
    ];
    const summary = [
      ...(added > 0 ? [gt`${{ added }} added.`] : []),
      ...(didNotFit > 0 ? [gt`${{ didNotFit }} did not fit in one message.`] : []),
      ...(failed > 0 ? [gt`${{ failed }} could not be added.`] : []),
    ].join(" ");
    return { result, isComplete: didNotFit + failed === 0, title: gt`Add to chat`, summary };
  };
}

export function useAddFilesToThreadChat(ref: ScopedThreadRef | null) {
  const addToDraft = useAddFilesToDraft(ref);
  return async <Item>(
    items: ReadonlyArray<Item>,
    openFile: OpenFile<Item>,
  ): Promise<AddedToDraft<Item>> => {
    const { result, isComplete, title, summary } = await addToDraft(items, openFile);
    if (isComplete) AccessibilityInfo.announceForAccessibility(summary);
    else Dialog.alert(title, summary);
    return result;
  };
}

export function useAddDrawingToThreadChat(ref: ScopedThreadRef) {
  const gt = useGT();
  const addToDraft = useAddFilesToDraft(ref);

  const askWhatNext = (reason: string, share: () => Promise<void>) =>
    new Promise<"try again" | "discard">((resolve) => {
      const ask = () =>
        Dialog.alert(gt`Your drawing is not in the chat`, reason, [
          { text: gt`Try again`, onPress: () => resolve("try again") },
          {
            text: gt`Share`,
            onPress: () =>
              void share().then(ask, () =>
                Dialog.alert(gt`Could not share file`, gt`Please try again.`, [
                  { text: gt`OK`, onPress: ask },
                ]),
              ),
          },
          {
            text: gt`Discard drawing`,
            style: "destructive",
            onPress: () => resolve("discard"),
          },
        ]);
      ask();
    });

  return async <Item>(item: Item, drawing: MarkedUpImage): Promise<AddedToDraft<Item>> => {
    const { dispose, sizeBytes: _sizeBytes, ...copy } = drawing;
    const share = () =>
      shareLocalAttachment({
        uri: copy.uri,
        attachment: { name: copy.name, mimeType: copy.mimeType },
        signal: new AbortController().signal,
      });
    const openCopy = async () => ({ ...copy, dispose: () => {} });
    const addOrAsk = async (): Promise<AddedToDraft<Item>> => {
      const { result, isComplete, summary } = await addToDraft([item], openCopy);
      if (isComplete) {
        AccessibilityInfo.announceForAccessibility(summary);
        return result;
      }
      return (await askWhatNext(summary, share)) === "discard" ? result : addOrAsk();
    };
    return addOrAsk().finally(dispose);
  };
}

type DeletionEntry = Pick<ThreadAttachmentEntry, "key" | "threadId" | "name" | "userFilePath"> &
  Partial<Pick<ThreadAttachmentEntry, "createdAt">>;

export function useDeleteThreadAttachments(ref: ScopedThreadRef | null) {
  const registry = use(RegistryContext);
  const gt = useGT();
  const messages = useMessages();

  const deletionWarning = (entries: ReadonlyArray<DeletionEntry>, keptOnDisk: number): string => {
    if (!ref) return "";
    const { environmentId, threadId } = ref;
    const count = entries.length;
    const isSingle = count === 1;
    const originals = entries.filter((entry) => entry.userFilePath !== undefined).length;
    const shells = registry.get(environmentThreadShells.environmentThreadsAtom(environmentId));
    const mayShowInForks = entries.some((entry) =>
      forksOf(shells, entry.threadId, entry.createdAt).some((fork) => fork !== threadId),
    );
    return [
      isSingle
        ? gt`It leaves this chat and CoCode's storage on this machine. You cannot undo this. The agent has already seen it.`
        : gt`They leave this chat and CoCode's storage on this machine. You cannot undo this. The agent has already seen them.`,
      ...(originals === 0
        ? []
        : isSingle
          ? [gt`The original file stays on your disk.`]
          : originals === count
            ? [gt`The original files stay on your disk.`]
            : [
                gt`${plural(
                  { count: originals },
                  {
                    one: part`${{ count: originals }} original file stays on your disk.`,
                    other: part`${{ count: originals }} original files stay on your disk.`,
                  },
                )}`,
              ]),
      ...(keptOnDisk === 0
        ? []
        : [
            gt`${plural(
              { count: keptOnDisk },
              {
                one: part`${{ count: keptOnDisk }} file is on your disk. CoCode does not delete it.`,
                other: part`${{ count: keptOnDisk }} files are on your disk. CoCode does not delete them.`,
              },
            )}`,
          ]),
      ...(mayShowInForks
        ? [
            isSingle
              ? gt`A fork that shows it loses it too.`
              : gt`A fork that shows them loses them too.`,
          ]
        : []),
    ].join(" ");
  };

  const reportKept = (result: DeletedThreadAttachments<DeletionEntry>) => {
    const deleted = result.deleted.length;
    const inUse = result.inUse.length;
    const notSent = result.notSent.length;
    const total = deleted + inUse + notSent + result.failed.length;
    if (total === 1 && inUse === 1) {
      Dialog.alert(gt`An agent is using this now. Try again when it finishes.`);
      return;
    }
    if (total === 1 && notSent === 1) {
      Dialog.alert(
        gt`This message did not reach the agent yet. Continue it or send it again first.`,
      );
      return;
    }
    const title =
      total === 1
        ? gt`Could not delete the attachment`
        : [
            gt`${{ deleted }} of ${{ total }} deleted.`,
            ...(inUse > 0
              ? [
                  gt`${plural(
                    { count: inUse },
                    {
                      one: part`${{ count: inUse }} is in use.`,
                      other: part`${{ count: inUse }} are in use.`,
                    },
                  )}`,
                ]
              : []),
            ...(notSent > 0 ? [gt`${{ count: notSent }} did not reach the agent yet.`] : []),
          ].join(" ");
    Dialog.alert(title, thrownErrorMessage(Option.getOrNull(result.error), messages) ?? undefined);
  };

  return async <Entry extends DeletionEntry>(
    selected: ReadonlyArray<Entry>,
    onConfirmed: () => void = () => {},
  ): Promise<ReadonlyArray<Entry>> => {
    if (!ref) return [];
    const entries = selected.filter(canDeleteThreadAttachment);
    const [first] = entries;
    if (first === undefined) {
      Dialog.alert(gt`This file is on your disk. CoCode does not delete it.`);
      return [];
    }
    const count = entries.length;
    const isConfirmed = await new Promise<boolean>((resolve) => {
      void Dialog.confirm({
        title:
          count === 1
            ? gt`Delete "${{ name: first.name }}"?`
            : gt`Delete ${{ count }} attachments?`,
        message: deletionWarning(entries, selected.length - count),
        confirmText: gt`Delete`,
        destructive: true,
        onConfirm: () => resolve(true),
        onCancel: () => resolve(false),
      });
    });
    if (!isConfirmed) return [];
    onConfirmed();
    const result = await Effect.runPromise(
      deleteThreadAttachments({
        entries,
        remove: (input) =>
          threadEnvironment.removeAttachments.run(registry, {
            environmentId: ref.environmentId,
            input,
          }),
      }),
    );
    if (result.deleted.length > 0) {
      await Promise.all([Image.clearMemoryCache(), Image.clearDiskCache()]);
    }
    if (result.deleted.length < count) reportKept(result);
    return result.deleted;
  };
}
