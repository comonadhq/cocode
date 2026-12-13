import { managedRelaySessionAtom } from "@cocode/client-runtime/relay";
import type { ThreadMoveDestination } from "../threads/threadOrder";
import type { EnvironmentThreadShell } from "@cocode/client-runtime/state/shell";
import * as ThreadUndo from "@cocode/client-runtime/state/thread-undo";
import type { SelectionAction } from "../threads/threadSelection";
import {
  applyThreadSelection,
  archiveDisclosure,
  firstPinKey,
  type ThreadActionFeedback,
} from "./thread-selection-actions";
import { nextUndoSequence, showThreadUndoNotice } from "./thread-undo-notice";
import { canSnooze, effectiveSnoozed } from "@cocode/client-runtime/state/thread-settled";
import { AuthOrchestrationOperateScope } from "@cocode/contracts";
import { AccountId } from "@cocode/contracts/sharedContext";
import * as Cause from "effect/Cause";
import * as Haptics from "expo-haptics";
import { useRef } from "react";

import { withThreadDismissal } from "./thread-dismissal";
import * as Dialog from "../../components/ui/Dialog";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { refreshArchivedThreadsForEnvironment } from "../archive/useArchivedThreadSnapshots";
import {
  formatThreadDeletionMessage,
  presentRetainedHistoryFollowUp,
  resolveLocalDeletionDisclosure,
  type LocalDeletionDisclosurePorts,
} from "../cloud/localDeletionDisclosure";
import { sharedContextLocal } from "../cloud/sharedContextState";
import { openSharedContextDeleteHistoryFollowUp } from "../settings/sharedContext/globalFlow";
import { pinOrderKeyBetween } from "@cocode/shared/pinOrderKey";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentServerConfigsAtom } from "../../state/server";
import { connectedEnvironmentIdsAtom } from "../../state/presentation";
import { readEnvironmentScope, readEnvironmentScopeDenied } from "../../state/session";
import { clearComposerDraft } from "../../state/use-composer-drafts";
import {
  environmentThreadShells,
  showLatestThreadRows,
  steadyNavigationThreadShellsAtom,
  steadyShellsHoldingEnvironmentIdsAtom,
  threadEnvironment,
} from "../../state/threads";
import { queuedThreadKeysAtom } from "../../state/use-thread-outbox";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  beginPendingThreadOrder,
  getPendingThreadOrder,
  threadDropBusyAtom,
} from "../../state/thread-order";
import {
  createPendingThreadOrder,
  createThreadMovePlanner,
  threadDropLifecycle,
} from "../threads/threadOrder";
import { getThreadListV2OrderedSection } from "../threads/threadListV2";
import { threadCanArchive } from "./threadArchive";
import { resolveThreadTitleRename } from "../threads/thread-title-rename";
import { useStableCallback } from "../../lib/useStableCallback";

function environmentConfigLoaded(environmentId: EnvironmentThreadShell["environmentId"]) {
  return appAtomRegistry.get(environmentServerConfigsAtom).has(environmentId);
}

function environmentSupportsAutoSettleOptOut(
  environmentId: EnvironmentThreadShell["environmentId"],
) {
  return (
    appAtomRegistry.get(environmentServerConfigsAtom).get(environmentId)?.environment.capabilities
      .threadAutoSettleOptOut === true
  );
}

type ThreadListAction = "archive" | "unarchive" | "delete" | "settle" | "unsettle";

const ACTION_VERBS: Record<ThreadListAction, string> = {
  archive: "archived",
  unarchive: "unarchived",
  delete: "deleted",
  settle: "settled",
  unsettle: "un-settled",
};

function actionFailureMessage(action: ThreadListAction, cause: Cause.Cause<unknown>): string {
  const error = Cause.squash(cause);
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message;
  }
  return `The thread could not be ${ACTION_VERBS[action]}.`;
}

function selectionHaptic(): void {
  void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
}

function singleAction(): ThreadActionFeedback {
  const sequence = nextUndoSequence();
  return {
    alert: Dialog.alert,
    offerUndo: (notice) => showThreadUndoNotice(notice, sequence),
    refreshArchive: refreshArchivedThreadsForEnvironment,
    haptic: selectionHaptic,
  };
}

function undoPlan(action: "settle" | "snooze" | "unpin", thread: EnvironmentThreadShell) {
  const snoozedUntil = effectiveSnoozed(thread, { now: new Date().toISOString() })
    ? thread.snoozedUntil
    : null;
  return ThreadUndo.planThreadUndo(action, { ...thread, snoozedUntil });
}

function actionFailureTitle(action: ThreadListAction): string {
  if (action === "archive") return "Could not archive thread";
  if (action === "unarchive") return "Could not unarchive thread";
  if (action === "settle") return "Could not settle thread";
  if (action === "unsettle") return "Could not un-settle thread";
  return "Could not delete thread";
}

/**
 * Settle, snooze and their undo queue while the environment is offline, so `triage` allows them
 * until the host has answered without the scope.
 */
function checkThreadOperationPermission(
  thread: EnvironmentThreadShell,
  title: string,
  triage = false,
): boolean {
  if (
    triage
      ? !readEnvironmentScopeDenied(thread.environmentId, AuthOrchestrationOperateScope)
      : readEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope)
  ) {
    return true;
  }
  Dialog.alert(title, "This connection cannot change threads.");
  return false;
}

function liveThread(thread: EnvironmentThreadShell): EnvironmentThreadShell {
  return (
    appAtomRegistry
      .get(environmentThreadShells.threadShellsAtom)
      .find((row) => row.id === thread.id && row.environmentId === thread.environmentId) ?? thread
  );
}

function useThreadActionExecutor(
  onCompleted?: (action: ThreadListAction, thread: EnvironmentThreadShell) => void,
) {
  const archiveMutation = useAtomCommand(threadEnvironment.archive, { reportFailure: false });
  const unarchiveMutation = useAtomCommand(threadEnvironment.unarchive, { reportFailure: false });
  const deleteMutation = useAtomCommand(threadEnvironment.delete, { reportFailure: false });
  const settleMutation = useAtomCommand(threadEnvironment.settle, { reportFailure: false });
  const unsettleMutation = useAtomCommand(threadEnvironment.unsettle, { reportFailure: false });
  const latestPendingActions = useRef(new Map<string, { readonly action: ThreadListAction }>());

  const executeAction = async (
    action: ThreadListAction,
    thread: EnvironmentThreadShell,
    options: {
      readonly onStarted?: () => void;
      readonly restoreUnsettledAt?: string | null | undefined;
      readonly onSucceeded?: ((value: unknown) => void) | undefined;
      readonly feedback?: ThreadActionFeedback;
    } = {},
  ) => {
    const { onStarted, restoreUnsettledAt, onSucceeded, feedback = singleAction() } = options;
    const triage = action === "settle" || action === "unsettle";
    if (!checkThreadOperationPermission(thread, actionFailureTitle(action), triage)) return false;
    const key = scopedThreadKey(thread.environmentId, thread.id);
    if (latestPendingActions.current.get(key)?.action === action) {
      return false;
    }

    const pending = { action };
    latestPendingActions.current.set(key, pending);
    const execute = async () => {
      feedback.haptic();
      if (
        (action === "settle" || action === "unsettle") &&
        !environmentConfigLoaded(thread.environmentId)
      ) {
        feedback.alert(
          actionFailureTitle(action),
          "This environment's server does not support settling yet. Update the server to use Settle.",
        );
        return false;
      }
      if (action === "archive" && !threadCanArchive(thread.runtime)) {
        feedback.alert(
          actionFailureTitle(action),
          "This thread is working. Interrupt it first, then try again.",
        );
        return false;
      }
      if (action === "unsettle") ThreadUndo.invalidate("settle", key);
      if (action === "unarchive") ThreadUndo.invalidate("archive", key);
      onStarted?.();
      const result = await withThreadDismissal(
        key,
        async () =>
          action === "unsettle"
            ? // reason "user" pins the thread active: auto-settle stays
              // suppressed until real activity clears the pin server-side.
              await unsettleMutation({
                environmentId: thread.environmentId,
                input: {
                  threadId: thread.id,
                  reason: "user",
                  ...(restoreUnsettledAt === undefined ? {} : { restoreUnsettledAt }),
                },
              })
            : await (
                action === "settle"
                  ? settleMutation
                  : action === "archive"
                    ? archiveMutation
                    : action === "unarchive"
                      ? unarchiveMutation
                      : deleteMutation
              )({
                environmentId: thread.environmentId,
                input: { threadId: thread.id },
              }),
        (result) => result._tag === "Success",
      );
      if (result._tag === "Failure") {
        feedback.alert(actionFailureTitle(action), actionFailureMessage(action, result.cause));
        return false;
      }
      if (action === "delete") ThreadUndo.invalidate("archive", key);
      onSucceeded?.(result.value);
      if (action === "archive" || action === "delete") {
        for (const kind of ["settle", "snooze", "pin"]) ThreadUndo.invalidate(kind, key);
      }
      if (action === "archive" || action === "unarchive" || action === "delete") {
        feedback.refreshArchive(thread.environmentId);
      }
      if (action === "delete") clearComposerDraft(key);
      onCompleted?.(action, thread);
      return true;
    };
    return execute().finally(() => {
      if (latestPendingActions.current.get(key) === pending)
        latestPendingActions.current.delete(key);
    });
  };

  return executeAction;
}

function readActiveAccountId(): AccountId | null {
  const accountId = appAtomRegistry.get(managedRelaySessionAtom)?.accountId;
  return accountId ? AccountId.make(accountId) : null;
}

// Hookless use* functions skip compilation, leaving their returned handlers unstable.
async function confirmThreadDeletion(
  executeAction: (action: ThreadListAction, thread: EnvironmentThreadShell) => Promise<boolean>,
  queryLocalDeletion: LocalDeletionDisclosurePorts["query"],
  confirmSeqRef: { current: number },
  thread: EnvironmentThreadShell,
): Promise<void> {
  if (!checkThreadOperationPermission(thread, actionFailureTitle("delete"))) return;
  const seq = ++confirmSeqRef.current;
  const isCurrent = () => confirmSeqRef.current === seq;
  const resolution = await resolveLocalDeletionDisclosure(
    { kind: "thread", environmentId: thread.environmentId, threadId: thread.id },
    {
      query: queryLocalDeletion,
      getActiveAccountId: readActiveAccountId,
      isCurrent,
    },
  );
  if (!isCurrent()) return;
  if (!checkThreadOperationPermission(thread, actionFailureTitle("delete"))) return;
  const title = "Delete thread?";
  const message = formatThreadDeletionMessage(thread.title, resolution.notice);
  Dialog.confirm({
    title,
    message,
    confirmText: "Delete",
    destructive: true,
    onConfirm: () => {
      void executeAction("delete", thread).then((deleted) => {
        if (!deleted) return;
        presentRetainedHistoryFollowUp({
          notice: resolution.notice,
          accountId: resolution.accountId,
          getActiveAccountId: readActiveAccountId,
          confirm: Dialog.confirm,
          openPreview: openSharedContextDeleteHistoryFollowUp,
        });
      });
    },
  });
}

export function useThreadListActions(): {
  readonly applySelection: (
    action: SelectionAction,
    threads: ReadonlyArray<EnvironmentThreadShell>,
  ) => Promise<ReadonlySet<string>>;
  readonly archiveThread: (thread: EnvironmentThreadShell) => Promise<boolean>;
  readonly confirmDeleteThread: (thread: EnvironmentThreadShell) => Promise<void>;
  readonly settleThread: (thread: EnvironmentThreadShell) => Promise<boolean>;
  readonly snoozeThread: (thread: EnvironmentThreadShell, snoozedUntil: string) => Promise<boolean>;
  readonly unsnoozeThread: (thread: EnvironmentThreadShell) => Promise<boolean>;
  readonly unsettleThread: (thread: EnvironmentThreadShell) => Promise<boolean>;
  readonly pinThread: (thread: EnvironmentThreadShell) => Promise<boolean>;
  readonly unpinThread: (thread: EnvironmentThreadShell) => Promise<boolean>;
  readonly setThreadAutoSettle: (
    thread: EnvironmentThreadShell,
    enabled: boolean,
  ) => Promise<boolean>;
  readonly moveThread: (
    thread: EnvironmentThreadShell,
    direction: ThreadMoveDestination,
    options?: { readonly skipActiveReorder?: boolean },
  ) => Promise<boolean>;
  readonly renameThread: (thread: EnvironmentThreadShell) => void;
  readonly regenerateThreadTitle: (thread: EnvironmentThreadShell) => Promise<boolean>;
} {
  const executeAction = useThreadActionExecutor();
  const queryLocalDeletion = useAtomCommand(sharedContextLocal.localDeletion, {
    reportFailure: false,
  });
  const deleteConfirmSeq = useRef(0);
  const archiveDisclosureSeq = useRef(0);
  const applyingSelection = useRef(false);
  const markUnread = useAtomCommand(threadEnvironment.markUnread, { reportFailure: false });
  const snoozeMutation = useAtomCommand(threadEnvironment.snooze, { reportFailure: false });
  const unsnoozeMutation = useAtomCommand(threadEnvironment.unsnooze, { reportFailure: false });
  const pinMutation = useAtomCommand(threadEnvironment.pin, { reportFailure: false });
  const unpinMutation = useAtomCommand(threadEnvironment.unpin, { reportFailure: false });
  const setAutoSettleMutation = useAtomCommand(threadEnvironment.setAutoSettle, {
    reportFailure: false,
  });
  const updateThreadMetadata = useAtomCommand(threadEnvironment.updateMetadata, {
    reportFailure: false,
  });
  const regenerateTitle = useAtomCommand(threadEnvironment.regenerateTitle, {
    reportFailure: false,
  });
  const snoozeInFlightThreadKeys = useRef(new Set<string>());
  const titleRegenerationInFlightThreadKeys = useRef(new Set<string>());

  const archiveThread = async (thread: EnvironmentThreadShell, batch?: ThreadActionFeedback) => {
    const feedback = batch ?? singleAction();
    if (!(await executeAction("archive", thread, { feedback }))) return false;
    const claim = ThreadUndo.begin("archive", scopedThreadKey(thread.environmentId, thread.id));
    const seq = batch === undefined ? ++archiveDisclosureSeq.current : undefined;
    const detail =
      batch === undefined
        ? await archiveDisclosure([thread], {
            query: queryLocalDeletion,
            getActiveAccountId: readActiveAccountId,
            isCurrent: () => archiveDisclosureSeq.current === seq && claim.isCurrent(),
          })
        : {};
    if (!claim.isCurrent()) return true;
    feedback.offerUndo({
      action: "Archived",
      ...detail,
      claim,
      undo: async () => {
        await executeAction("unarchive", thread);
      },
    });
    return true;
  };
  const offerUndo = (
    thread: EnvironmentThreadShell,
    action: "Settled" | "Snoozed" | "Unpinned",
    claim: ReturnType<typeof ThreadUndo.begin>,
    plan: ThreadUndo.ThreadUndoPlan,
    feedback: ThreadActionFeedback,
  ) =>
    feedback.offerUndo({
      action,
      claim,
      undo: async () => {
        try {
          let cancelledOnDevice = false;
          await ThreadUndo.executeThreadUndo(
            plan,
            async (step) => {
              if (
                cancelledOnDevice &&
                !ThreadUndo.restoresAfterDeviceCancel(
                  step,
                  appAtomRegistry
                    .get(environmentThreadShells.threadShellsAtom)
                    .find(
                      (shell) =>
                        shell.environmentId === thread.environmentId && shell.id === thread.id,
                    ),
                )
              ) {
                return true;
              }
              switch (step.action) {
                case "unsettle":
                  return unsettleThread(thread, step.restoreUnsettledAt, (value) => {
                    cancelledOnDevice = ThreadUndo.cancelledOnDevice(value);
                  });
                case "unsnooze":
                  return unsnoozeThread(thread);
                case "pin":
                  return pinThread(thread, step.orderKey);
                case "reorderActive": {
                  const result = await reorderActiveMutation({
                    environmentId: thread.environmentId,
                    input: { threadId: thread.id, orderKey: step.orderKey },
                  });
                  if (result._tag === "Failure") throw Cause.squash(result.cause);
                  return true;
                }
                case "snooze": {
                  if (Date.parse(step.snoozedUntil) <= Date.now()) {
                    return action === "Snoozed" ? unsnoozeThread(thread) : true;
                  }
                  const failureTitle =
                    action === "Unpinned"
                      ? "Could not undo unpin"
                      : action === "Snoozed"
                        ? "Could not undo snooze"
                        : "Could not undo settle";
                  if (!checkThreadOperationPermission(thread, failureTitle, true)) return false;
                  const result = await snoozeMutation({
                    environmentId: thread.environmentId,
                    input: { threadId: thread.id, snoozedUntil: step.snoozedUntil },
                  });
                  if (result._tag === "Failure") {
                    const error = Cause.squash(result.cause);
                    if (error instanceof Error && /is not in the future/i.test(error.message)) {
                      return action === "Snoozed" ? unsnoozeThread(thread) : true;
                    }
                    Dialog.alert(
                      "Could not restore snooze",
                      error instanceof Error ? error.message : "The thread could not be snoozed.",
                    );
                    return false;
                  }
                  return true;
                }
              }
            },
            (result) => result,
          );
        } catch (error) {
          Dialog.alert(
            "Could not undo thread action",
            error instanceof Error ? error.message : "Try again.",
          );
        }
      },
    });
  const settleThread = async (thread: EnvironmentThreadShell, feedback = singleAction()) => {
    const key = scopedThreadKey(thread.environmentId, thread.id);
    const plan = undoPlan("settle", thread);
    let claim: ReturnType<typeof ThreadUndo.begin> | undefined;
    const succeeded = await executeAction("settle", thread, {
      feedback,
      onStarted: () => {
        ThreadUndo.invalidate("pin", key);
        ThreadUndo.invalidate("snooze", key);
        claim = ThreadUndo.begin("settle", key);
      },
    });
    if (claim) {
      if (succeeded) offerUndo(thread, "Settled", claim, plan, feedback);
      else claim.finish();
    }
    return succeeded;
  };
  const snoozeThread = async (
    thread: EnvironmentThreadShell,
    snoozedUntil: string,
    feedback = singleAction(),
  ) => {
    if (!checkThreadOperationPermission(thread, "Could not snooze thread", true)) {
      return false;
    }
    const key = scopedThreadKey(thread.environmentId, thread.id);
    if (snoozeInFlightThreadKeys.current.has(key)) {
      return false;
    }
    snoozeInFlightThreadKeys.current.add(key);
    const snooze = async () => {
      if (!environmentConfigLoaded(thread.environmentId)) {
        feedback.alert(
          "Could not snooze thread",
          "This environment's server does not support snoozing yet. Update the server to use Snooze.",
        );
        return false;
      }
      if (!canSnooze(thread, { now: new Date().toISOString() })) {
        feedback.alert(
          "Could not snooze thread",
          thread.hasPendingApprovals || thread.pendingSubagentRequest != null
            ? "This thread is waiting on you. Respond to the pending request before snoozing it."
            : "This thread is still starting a turn. Try again once it's running.",
        );
        return false;
      }

      feedback.haptic();
      ThreadUndo.invalidate("pin", key);
      ThreadUndo.invalidate("settle", key);
      const claim = ThreadUndo.begin("snooze", key);
      const result = await withThreadDismissal(
        key,
        () =>
          snoozeMutation({
            environmentId: thread.environmentId,
            input: {
              threadId: thread.id,
              snoozedUntil,
            },
          }),
        (result) => result._tag === "Success",
      );
      if (result._tag === "Failure") {
        claim.finish();
        const error = Cause.squash(result.cause);
        feedback.alert(
          "Could not snooze thread",
          error instanceof Error && error.message.trim().length > 0
            ? error.message
            : "The thread could not be snoozed.",
        );
        return false;
      }
      offerUndo(thread, "Snoozed", claim, undoPlan("snooze", thread), feedback);
      return true;
    };
    return snooze().finally(() => {
      snoozeInFlightThreadKeys.current.delete(key);
    });
  };
  const unsnoozeThread = async (thread: EnvironmentThreadShell, feedback = singleAction()) => {
    if (!checkThreadOperationPermission(thread, "Could not wake thread", true)) {
      return false;
    }
    const key = scopedThreadKey(thread.environmentId, thread.id);
    if (snoozeInFlightThreadKeys.current.has(key)) {
      return false;
    }
    snoozeInFlightThreadKeys.current.add(key);
    const wake = async () => {
      if (!environmentConfigLoaded(thread.environmentId)) {
        feedback.alert(
          "Could not wake thread",
          "This environment's server does not support snoozing yet. Update the server to wake this thread.",
        );
        return false;
      }

      feedback.haptic();
      ThreadUndo.invalidate("snooze", key);
      const result = await withThreadDismissal(
        key,
        () =>
          unsnoozeMutation({
            environmentId: thread.environmentId,
            input: { threadId: thread.id, reason: "user" },
          }),
        (result) => result._tag === "Success",
      );
      if (result._tag === "Failure") {
        const error = Cause.squash(result.cause);
        feedback.alert(
          "Could not wake thread",
          error instanceof Error && error.message.trim().length > 0
            ? error.message
            : "The thread could not be woken.",
        );
        return false;
      }
      return true;
    };
    return wake().finally(() => {
      snoozeInFlightThreadKeys.current.delete(key);
    });
  };
  const unsettleThread = async (
    thread: EnvironmentThreadShell,
    restoreUnsettledAt?: string | null,
    onSucceeded?: (value: unknown) => void,
  ) => (await executeAction("unsettle", thread, { restoreUnsettledAt, onSucceeded })) === true;
  const pinThread = async (
    thread: EnvironmentThreadShell,
    restoreOrderKey?: string,
    feedback = singleAction(),
  ) => {
    if (!checkThreadOperationPermission(thread, "Could not pin thread")) return false;
    if (!environmentConfigLoaded(thread.environmentId)) {
      feedback.alert(
        "Could not pin thread",
        "This environment's server does not support pinning yet. Update the server to use Pin.",
      );
      return false;
    }
    feedback.haptic();
    const orderKey = restoreOrderKey ?? pinOrderKeyBetween(null, firstPinKey()) ?? undefined;
    ThreadUndo.invalidate("pin", scopedThreadKey(thread.environmentId, thread.id));
    // Pinning clears snooze, so older Settled or Snoozed undos would fight this pin.
    ThreadUndo.invalidate("settle", scopedThreadKey(thread.environmentId, thread.id));
    ThreadUndo.invalidate("snooze", scopedThreadKey(thread.environmentId, thread.id));
    const result = await withThreadDismissal(
      scopedThreadKey(thread.environmentId, thread.id),
      () =>
        pinMutation({
          environmentId: thread.environmentId,
          input: { threadId: thread.id, ...(orderKey !== undefined ? { orderKey } : {}) },
        }),
      (result) => result._tag === "Success",
    );
    if (result._tag === "Failure") {
      const error = Cause.squash(result.cause);
      feedback.alert(
        "Could not pin thread",
        error instanceof Error && error.message.trim().length > 0
          ? error.message
          : "The thread could not be pinned.",
      );
      return false;
    }
    return true;
  };
  const unpinThread = async (thread: EnvironmentThreadShell, feedback = singleAction()) => {
    if (!checkThreadOperationPermission(thread, "Could not unpin thread")) return false;
    if (!environmentConfigLoaded(thread.environmentId)) {
      feedback.alert(
        "Could not unpin thread",
        "This environment's server does not support pinning yet. Update the server to use Pin.",
      );
      return false;
    }
    feedback.haptic();
    const plan = undoPlan("unpin", thread);
    const claim = ThreadUndo.begin("pin", scopedThreadKey(thread.environmentId, thread.id));
    const result = await withThreadDismissal(
      scopedThreadKey(thread.environmentId, thread.id),
      () =>
        unpinMutation({
          environmentId: thread.environmentId,
          input: { threadId: thread.id },
        }),
      (result) => result._tag === "Success",
    );
    if (result._tag === "Failure") {
      claim.finish();
      const error = Cause.squash(result.cause);
      feedback.alert(
        "Could not unpin thread",
        error instanceof Error && error.message.trim().length > 0
          ? error.message
          : "The thread could not be unpinned.",
      );
      return false;
    }
    offerUndo(thread, "Unpinned", claim, plan, feedback);
    return true;
  };
  const setThreadAutoSettle = async (thread: EnvironmentThreadShell, enabled: boolean) => {
    if (!environmentSupportsAutoSettleOptOut(thread.environmentId)) {
      Dialog.alert(
        "Could not update auto-settle",
        "This environment's server does not support turning auto-settle off per thread yet. Update the server to use it.",
      );
      return false;
    }
    selectionHaptic();
    const result = await setAutoSettleMutation({
      environmentId: thread.environmentId,
      input: { threadId: thread.id, enabled },
    });
    if (result._tag === "Failure") {
      const error = Cause.squash(result.cause);
      Dialog.alert(
        "Could not update auto-settle",
        error instanceof Error && error.message.trim().length > 0
          ? error.message
          : "The auto-settle setting could not be changed.",
      );
      return false;
    }
    return true;
  };
  const regenerateThreadTitle = async (
    thread: EnvironmentThreadShell,
    feedback = singleAction(),
  ) => {
    if (!checkThreadOperationPermission(thread, "Could not regenerate title")) return false;
    const key = scopedThreadKey(thread.environmentId, thread.id);
    if (thread.titleRegeneration != null || titleRegenerationInFlightThreadKeys.current.has(key)) {
      return false;
    }
    if (!environmentConfigLoaded(thread.environmentId)) {
      feedback.alert(
        "Could not regenerate title",
        "This environment's server does not support title regeneration yet. Update the server to regenerate thread titles.",
      );
      return false;
    }

    titleRegenerationInFlightThreadKeys.current.add(key);
    const regenerate = async () => {
      feedback.haptic();
      const result = await regenerateTitle({
        environmentId: thread.environmentId,
        input: { threadId: thread.id },
      });
      if (result._tag === "Failure") {
        const error = Cause.squash(result.cause);
        feedback.alert(
          "Could not regenerate title",
          error instanceof Error && error.message.trim().length > 0
            ? error.message
            : "The thread title could not be regenerated.",
        );
        return false;
      }
      if (result.value?.status === "failed") {
        feedback.alert(
          "Could not regenerate title",
          result.value.message ?? "The thread title could not be regenerated.",
        );
        return false;
      }
      return true;
    };
    return regenerate().finally(() => {
      titleRegenerationInFlightThreadKeys.current.delete(key);
    });
  };
  const renameThread = (thread: EnvironmentThreadShell) => {
    const commit = (title: string) => {
      const resolution = resolveThreadTitleRename({ title, originalTitle: thread.title });
      if (resolution.action === "reject-empty") {
        Dialog.alert("Could not rename thread", "Thread title cannot be empty.");
        return;
      }
      if (resolution.action === "noop") return;
      selectionHaptic();
      void updateThreadMetadata({
        environmentId: thread.environmentId,
        input: { threadId: thread.id, title: resolution.title },
      }).then((result) => {
        if (result._tag === "Success") return;
        const error = Cause.squash(result.cause);
        Dialog.alert(
          "Could not rename thread",
          error instanceof Error && error.message.trim().length > 0
            ? error.message
            : "The thread could not be renamed.",
        );
      });
    };

    Dialog.prompt({
      title: "Rename thread",
      initialValue: thread.title,
      confirmText: "Rename",
      onConfirm: commit,
    });
  };

  // Plan against the complete section so filtering does not change a move.
  const reorderPinnedMutation = useAtomCommand(threadEnvironment.reorderPin, {
    reportFailure: false,
  });
  const reorderActiveMutation = useAtomCommand(threadEnvironment.reorderActive, {
    reportFailure: false,
  });
  const moveThread = async (
    thread: EnvironmentThreadShell,
    direction: ThreadMoveDestination,
    options?: { readonly skipActiveReorder?: boolean },
  ) => {
    if (!checkThreadOperationPermission(thread, "Could not move thread")) return false;
    if (getPendingThreadOrder() !== null || appAtomRegistry.get(threadDropBusyAtom)) return false;
    if (appAtomRegistry.get(steadyShellsHoldingEnvironmentIdsAtom).size > 0) showLatestThreadRows();
    const holdingEnvironmentIds = appAtomRegistry.get(steadyShellsHoldingEnvironmentIdsAtom);
    if (holdingEnvironmentIds.has(thread.environmentId)) return false;
    const shells = appAtomRegistry.get(steadyNavigationThreadShellsAtom);
    const current = shells.find(
      (row) => row.id === thread.id && row.environmentId === thread.environmentId,
    );
    if (!current || current.archivedAt !== null) return false;
    thread = current;
    const section =
      typeof direction === "object" && direction.section !== undefined
        ? direction.section
        : thread.pinnedAt != null
          ? "pinned"
          : "active";
    if (section === "settled") {
      if (!environmentConfigLoaded(thread.environmentId)) return false;
      appAtomRegistry.set(threadDropBusyAtom, true);
      const settled = await settleThread(thread);
      appAtomRegistry.set(threadDropBusyAtom, false);
      return settled;
    }
    const configs = appAtomRegistry.get(environmentServerConfigsAtom);
    const connectedEnvironmentIds = new Set(appAtomRegistry.get(connectedEnvironmentIdsAtom));

    if (!connectedEnvironmentIds.has(thread.environmentId)) return false;

    if (!configs.has(thread.environmentId)) {
      Dialog.alert(
        "Could not move thread",
        "This environment's server does not support reordering these threads. Update the server to arrange them.",
      );
      return false;
    }
    const now = new Date().toISOString();
    const lifecycle = threadDropLifecycle(thread, section, now);
    const returnToActive = async () =>
      (!lifecycle.unpin || (await unpinThread(thread))) &&
      (!lifecycle.unsettle || (await unsettleThread(thread))) &&
      (!lifecycle.unsnooze || (await unsnoozeThread(thread)));
    if (section === "active" && options?.skipActiveReorder === true) {
      if (!lifecycle.unpin && !lifecycle.unsettle && !lifecycle.unsnooze) return false;
      appAtomRegistry.set(threadDropBusyAtom, true);
      return returnToActive().finally(() => {
        appAtomRegistry.set(threadDropBusyAtom, false);
      });
    }
    const ordered = getThreadListV2OrderedSection({
      threads: shells,
      section,
      now,
      queuedThreadKeys: appAtomRegistry.get(queuedThreadKeysAtom),
      settlementEnvironmentIds: new Set(configs.keys()),
      snoozeEnvironmentIds: new Set(configs.keys()),
    });
    const assignments = createThreadMovePlanner({
      allThreads: shells,
      ordered,
      section,
      reorderableEnvironmentIds: new Set(
        [...configs.keys()].filter(
          (environmentId) =>
            connectedEnvironmentIds.has(environmentId) && !holdingEnvironmentIds.has(environmentId),
        ),
      ),
    })(scopedThreadKey(thread.environmentId, thread.id), direction);
    if (assignments === null) return false;
    const crossSection = !ordered.some(
      (row) => row.id === thread.id && row.environmentId === thread.environmentId,
    );
    const shellByKey = new Map(
      shells.map((shell) => [scopedThreadKey(shell.environmentId, shell.id), shell]),
    );
    for (const assignment of assignments) {
      const target = shellByKey.get(assignment.id);
      if (target && !checkThreadOperationPermission(target, "Could not move thread")) return false;
    }
    selectionHaptic();
    appAtomRegistry.set(threadDropBusyAtom, true);
    const pending = crossSection
      ? null
      : beginPendingThreadOrder(
          createPendingThreadOrder({
            section,
            ordered,
            movedId: scopedThreadKey(thread.environmentId, thread.id),
            direction,
            assignments,
          }),
        );
    const reorder = section === "pinned" ? reorderPinnedMutation : reorderActiveMutation;
    const moved = await (async () => {
      if (crossSection) {
        if (section === "pinned") {
          const orderKey = assignments.find(
            ({ id }) => id === scopedThreadKey(thread.environmentId, thread.id),
          )?.orderKey;
          // Same as pinThread: older Unpinned, Settled, or Snoozed undos would fight this pin.
          ThreadUndo.invalidate("pin", scopedThreadKey(thread.environmentId, thread.id));
          ThreadUndo.invalidate("settle", scopedThreadKey(thread.environmentId, thread.id));
          ThreadUndo.invalidate("snooze", scopedThreadKey(thread.environmentId, thread.id));
          const result = await pinMutation({
            environmentId: thread.environmentId,
            input: { threadId: thread.id, ...(orderKey === undefined ? {} : { orderKey }) },
          });
          if (result._tag === "Failure") {
            Dialog.alert("Could not pin thread", String(Cause.squash(result.cause)));
            return false;
          }
        } else if (!(await returnToActive())) {
          return false;
        }
      }
      for (const assignment of assignments) {
        if (
          crossSection &&
          section === "pinned" &&
          thread.pinnedAt == null &&
          assignment.id === scopedThreadKey(thread.environmentId, thread.id)
        )
          continue;
        if (pending !== null && !pending.isPending()) return false;
        const target = shellByKey.get(assignment.id);
        if (target === undefined) continue;
        if (!checkThreadOperationPermission(target, "Could not move thread")) return false;
        ThreadUndo.invalidate("pin", scopedThreadKey(target.environmentId, target.id));
        const result = await reorder({
          environmentId: target.environmentId,
          input: { threadId: target.id, orderKey: assignment.orderKey },
        });
        if (result._tag === "Failure") {
          const error = Cause.squash(result.cause);
          Dialog.alert(
            "Could not move thread",
            error instanceof Error && error.message.trim().length > 0
              ? error.message
              : "The thread could not be moved.",
          );
          return false;
        }
      }
      pending?.complete();
      return true;
    })();
    if (!moved) pending?.cancel();
    appAtomRegistry.set(threadDropBusyAtom, false);
    return moved;
  };

  const confirmDeleteThread = (thread: EnvironmentThreadShell) =>
    confirmThreadDeletion(executeAction, queryLocalDeletion, deleteConfirmSeq, thread);

  const applySelection = async (
    action: SelectionAction,
    threads: ReadonlyArray<EnvironmentThreadShell>,
  ) => {
    if (applyingSelection.current) return new Set<string>();
    applyingSelection.current = true;
    const seq = action === "delete" ? ++deleteConfirmSeq.current : undefined;
    return applyThreadSelection(
      action,
      threads,
      {
        query: queryLocalDeletion,
        getActiveAccountId: readActiveAccountId,
        isCurrent: () => seq === undefined || seq === deleteConfirmSeq.current,
      },
      selectionHaptic,
      async (thread, feedback, pinKey) => {
        if (typeof action !== "string") return snoozeThread(thread, action.snoozedUntil, feedback);
        switch (action) {
          case "settle":
            return settleThread(thread, feedback);
          case "unsettle":
          case "delete":
            return executeAction(action, thread, { feedback });
          case "archive":
            return archiveThread(thread, feedback);
          case "unsnooze":
            return unsnoozeThread(thread, feedback);
          case "pin":
            return pinThread(thread, pinKey, feedback);
          case "unpin":
            return unpinThread(thread, feedback);
          case "regenerateTitle":
            return regenerateThreadTitle(thread, feedback);
          case "markUnread": {
            const result = await markUnread({
              environmentId: thread.environmentId,
              input: { threadId: thread.id },
            });
            if (result._tag === "Success") return true;
            const error = Cause.squash(result.cause);
            feedback.alert(
              "Could not mark thread unread",
              error instanceof Error ? error.message : "Try again.",
            );
            return false;
          }
          default: {
            const unexpected: never = action;
            return unexpected;
          }
        }
      },
    ).finally(() => {
      applyingSelection.current = false;
    });
  };

  // Stable, so a list that re-renders does not re-render every row these reach.
  // `moveThread` looks up its own row, and refuses while a list holds older rows.
  return {
    applySelection: useStableCallback(applySelection),
    archiveThread: useStableCallback((thread: EnvironmentThreadShell) =>
      archiveThread(liveThread(thread)),
    ),
    confirmDeleteThread: useStableCallback((thread: EnvironmentThreadShell) =>
      confirmDeleteThread(liveThread(thread)),
    ),
    settleThread: useStableCallback((thread: EnvironmentThreadShell) =>
      settleThread(liveThread(thread)),
    ),
    snoozeThread: useStableCallback((thread: EnvironmentThreadShell, snoozedUntil: string) =>
      snoozeThread(liveThread(thread), snoozedUntil),
    ),
    unsnoozeThread: useStableCallback((thread: EnvironmentThreadShell) =>
      unsnoozeThread(liveThread(thread)),
    ),
    unsettleThread: useStableCallback((thread: EnvironmentThreadShell) =>
      unsettleThread(liveThread(thread)),
    ),
    pinThread: useStableCallback((thread: EnvironmentThreadShell) => pinThread(liveThread(thread))),
    unpinThread: useStableCallback((thread: EnvironmentThreadShell) =>
      unpinThread(liveThread(thread)),
    ),
    setThreadAutoSettle: useStableCallback((thread: EnvironmentThreadShell, enabled: boolean) =>
      setThreadAutoSettle(liveThread(thread), enabled),
    ),
    moveThread: useStableCallback(moveThread),
    renameThread: useStableCallback((thread: EnvironmentThreadShell) =>
      renameThread(liveThread(thread)),
    ),
    regenerateThreadTitle: useStableCallback((thread: EnvironmentThreadShell) =>
      regenerateThreadTitle(liveThread(thread)),
    ),
  };
}

export function useArchivedThreadListActions(
  onCompleted: (thread: EnvironmentThreadShell) => void,
): {
  readonly unarchiveThread: (thread: EnvironmentThreadShell) => void;
  readonly confirmDeleteThread: (thread: EnvironmentThreadShell) => Promise<void>;
} {
  const handleCompleted = (_action: ThreadListAction, thread: EnvironmentThreadShell) => {
    onCompleted(thread);
  };
  const executeAction = useThreadActionExecutor(handleCompleted);
  const queryLocalDeletion = useAtomCommand(sharedContextLocal.localDeletion, {
    reportFailure: false,
  });
  const deleteConfirmSeq = useRef(0);
  const unarchiveThread = (thread: EnvironmentThreadShell) => {
    void executeAction("unarchive", thread);
  };
  const confirmDeleteThread = (thread: EnvironmentThreadShell) =>
    confirmThreadDeletion(executeAction, queryLocalDeletion, deleteConfirmSeq, thread);

  return { unarchiveThread, confirmDeleteThread };
}
