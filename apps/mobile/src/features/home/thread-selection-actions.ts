import type { EnvironmentThreadShell } from "@cocode/client-runtime/state/shell";
import { AuthOrchestrationOperateScope, type EnvironmentId } from "@cocode/contracts";
import { pinOrderKeyBetween } from "@cocode/shared/pinOrderKey";
import * as Dialog from "../../components/ui/Dialog";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentServerConfigsAtom } from "../../state/server";
import { readEnvironmentScope, readEnvironmentScopeDenied } from "../../state/session";
import { environmentThreadShells } from "../../state/threads";
import { queuedThreadKeysAtom } from "../../state/use-thread-outbox";
import { refreshArchivedThreadsForEnvironment } from "../archive/useArchivedThreadSnapshots";
import {
  formatThreadDeletionMessage,
  presentRetainedHistoryFollowUp,
  resolveMultiTargetLocalDeletionDisclosure,
  type LocalDeletionDisclosurePorts,
  type LocalDeletionDisclosureResolution,
} from "../cloud/localDeletionDisclosure";
import { openSharedContextDeleteHistoryFollowUp } from "../settings/sharedContext/globalFlow";
import {
  resolveBulkThreadActions,
  threadSelectionKey,
  type SelectionAction,
} from "../threads/threadSelection";
import { nextUndoSequence, showSelectionUndo, type UndoNotice } from "./thread-undo-notice";

export interface ThreadActionFeedback {
  readonly alert: (title: string, message: string) => void;
  readonly offerUndo: (notice: UndoNotice) => void;
  readonly refreshArchive: (environmentId: EnvironmentId) => void;
  readonly haptic: () => void;
}

function currentTargets(action: SelectionAction, selected: ReadonlyArray<EnvironmentThreadShell>) {
  const live = new Map(
    appAtomRegistry
      .get(environmentThreadShells.threadShellsAtom)
      .map((thread) => [threadSelectionKey(thread), thread]),
  );
  const threads = selected.map((thread) => live.get(threadSelectionKey(thread)) ?? thread);
  const configured = new Set(appAtomRegistry.get(environmentServerConfigsAtom).keys());
  const plan = resolveBulkThreadActions({
    threads,
    now: new Date().toISOString(),
    settlementEnvironmentIds: configured,
    snoozeEnvironmentIds: configured,
    pinningEnvironmentIds: configured,
    titleRegenerationEnvironmentIds: configured,
    canOperateEnvironment: (id) => readEnvironmentScope(id, AuthOrchestrationOperateScope),
    isTriageAllowed: (id) => !readEnvironmentScopeDenied(id, AuthOrchestrationOperateScope),
    queuedThreadKeys: appAtomRegistry.get(queuedThreadKeysAtom),
  });
  return plan[typeof action === "string" ? action : "snooze"];
}

export function firstPinKey() {
  let cursor: string | null = null;
  for (const shell of appAtomRegistry.get(environmentThreadShells.threadShellsAtom)) {
    if (shell.pinnedAt == null || shell.pinOrderKey == null) continue;
    if (cursor === null || shell.pinOrderKey < cursor) cursor = shell.pinOrderKey;
  }
  return cursor;
}

function pinOrderKeys(targets: ReadonlyArray<EnvironmentThreadShell>) {
  let cursor = firstPinKey();
  const keys = new Map<string, string>();
  for (let index = targets.length - 1; index >= 0; index--) {
    const thread = targets[index];
    if (thread === undefined) continue;
    const key = pinOrderKeyBetween(null, cursor);
    if (key === null) break;
    keys.set(threadSelectionKey(thread), key);
    cursor = key;
  }
  return keys;
}

const deletionTargets = (threads: ReadonlyArray<EnvironmentThreadShell>) =>
  threads.map(({ environmentId, id }) => ({
    kind: "thread" as const,
    environmentId,
    threadId: id,
  }));

export async function archiveDisclosure(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  disclosure: LocalDeletionDisclosurePorts,
): Promise<Pick<UndoNotice, "description" | "followUp">> {
  const { accountId, notice } = await resolveMultiTargetLocalDeletionDisclosure(
    deletionTargets(threads),
    disclosure,
  );
  if (notice.kind === "none") return {};
  if (notice.kind !== "retained" || accountId === null || notice.deleteHistory.length === 0) {
    return { description: notice.text };
  }
  return {
    description: notice.text,
    followUp: {
      label: "Review deletion",
      onPress: () => {
        if (disclosure.getActiveAccountId() !== accountId) return;
        openSharedContextDeleteHistoryFollowUp({ accountId, scopes: notice.deleteHistory });
      },
    },
  };
}

export async function applyThreadSelection(
  action: SelectionAction,
  selection: ReadonlyArray<EnvironmentThreadShell>,
  disclosure: LocalDeletionDisclosurePorts,
  haptic: () => void,
  run: (
    thread: EnvironmentThreadShell,
    feedback: ThreadActionFeedback,
    pinKey?: string,
  ) => Promise<boolean>,
) {
  const unique = [
    ...new Map(selection.map((thread) => [threadSelectionKey(thread), thread])).values(),
  ];
  const targets = currentTargets(action, unique);
  const completed = new Set<string>();
  let deletion: LocalDeletionDisclosureResolution | undefined;
  if (action === "delete" && targets.length > 0) {
    deletion = await resolveMultiTargetLocalDeletionDisclosure(
      deletionTargets(targets),
      disclosure,
    );
    const { notice, stale, accountId } = deletion;
    if (stale || disclosure.isCurrent?.() === false) return completed;
    const only = targets.length === 1 ? targets[0] : undefined;
    const confirmed = await new Promise<boolean>((resolve) => {
      Dialog.confirm({
        title: only ? "Delete thread?" : `Delete ${targets.length} threads?`,
        message: only
          ? formatThreadDeletionMessage(only.title, notice)
          : `These threads and their terminal history will be permanently deleted.${notice.kind === "none" ? "" : "\n" + notice.text}`,
        confirmText: "Delete",
        destructive: true,
        onCancel: () => resolve(false),
        onConfirm: () => resolve(true),
      });
    });
    if (
      !confirmed ||
      accountId !== disclosure.getActiveAccountId() ||
      disclosure.isCurrent?.() === false
    )
      return completed;
  }
  const eligible = action === "delete" ? currentTargets(action, targets) : targets;
  const sequence = nextUndoSequence();
  const order = action === "pin" ? pinOrderKeys(eligible) : undefined;
  const refresh = new Set<EnvironmentId>();
  if (eligible.length > 0) haptic();
  const results = await Promise.all(
    eligible.map(async (thread) => {
      const key = threadSelectionKey(thread);
      let failure: string | undefined;
      let undo: UndoNotice | undefined;
      const success = await run(
        thread,
        {
          alert: (_, message) => {
            failure ??= message;
          },
          offerUndo: (notice) => {
            undo = notice;
          },
          refreshArchive: (id) => refresh.add(id),
          haptic: () => {},
        },
        order?.get(key),
      ).catch((error: unknown) => {
        failure ??= error instanceof Error ? error.message : "The thread could not be updated.";
        return false;
      });
      return { key, thread, success, failure, undo };
    }),
  );
  for (const id of refresh) refreshArchivedThreadsForEnvironment(id);
  const succeeded = results.filter((item) => item.success);
  for (const item of succeeded) completed.add(item.key);
  const skipped = unique.length - completed.size;
  const failureTitle =
    skipped === 1 ? "Could not update thread" : `Could not update ${skipped} threads`;
  const failureMessage =
    results.find((result) => result.failure)?.failure ??
    "The action is no longer available for the selected threads.";
  if (deletion?.notice.kind === "retained" && disclosure.isCurrent?.() !== false) {
    const deleteHistory = deletion.notice.deleteHistory.filter(
      (scope) =>
        scope._tag === "thread-history" &&
        completed.has(scopedThreadKey(scope.environmentId, scope.threadId)),
    );
    const presented = presentRetainedHistoryFollowUp({
      notice: { ...deletion.notice, deleteHistory },
      accountId: deletion.accountId,
      getActiveAccountId: disclosure.getActiveAccountId,
      confirm: (request) =>
        Dialog.confirm(
          skipped === 0
            ? request
            : {
                ...request,
                message: `${failureTitle}. ${failureMessage}\n\n${request.message}`,
              },
        ),
      openPreview: openSharedContextDeleteHistoryFollowUp,
    });
    if (presented) return completed;
  }
  const detail =
    action === "archive" && succeeded.length > 0
      ? await archiveDisclosure(
          succeeded.map(({ thread }) => thread),
          disclosure,
        )
      : {};
  showSelectionUndo(
    succeeded.flatMap(({ undo }) => (undo ? [{ ...undo, ...detail }] : [])),
    sequence,
  );
  if (skipped > 0) Dialog.alert(failureTitle, failureMessage);
  return completed;
}
