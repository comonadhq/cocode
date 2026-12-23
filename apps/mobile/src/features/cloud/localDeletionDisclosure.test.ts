import type { SharedContextPage } from "@cocode/client-runtime/relay";
import { LOCAL_DELETION_NOTICE } from "@cocode/client-runtime/state/projects";
import { EnvironmentId, ProjectId, ThreadId } from "@cocode/contracts/baseSchemas";
import { AccountId, type DeletionScope } from "@cocode/contracts/sharedContext";
import { SharedContextLocalDeletionResult } from "@cocode/contracts/sharedContextRpc";
import * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import type { ConfirmDialogRequest } from "../../components/ui/Dialog.types";
import {
  applyLocalDeletionDisclosureToProjectMessage,
  formatThreadDeletionMessage,
  presentRetainedHistoryFollowUp,
  resolveLocalDeletionDisclosure,
  resolveMultiTargetLocalDeletionDisclosure,
} from "./localDeletionDisclosure";

const decodeLocalDeletion = Schema.decodeSync(SharedContextLocalDeletionResult);
const envA = EnvironmentId.make("env-a");
const envB = EnvironmentId.make("env-b");
const projectA = ProjectId.make("proj-a");
const projectB = ProjectId.make("proj-b");
const threadA = ThreadId.make("thread-a");
const accountA = AccountId.make("account-a");
const accountB = AccountId.make("account-b");

const threadTarget: SharedContextPage.LocalDeletionTarget = {
  kind: "thread",
  environmentId: envA,
  threadId: threadA,
};

const projectTargetA: SharedContextPage.LocalDeletionTarget = {
  kind: "project",
  environmentId: envA,
  projectId: projectA,
};

const projectTargetB: SharedContextPage.LocalDeletionTarget = {
  kind: "project",
  environmentId: envB,
  projectId: projectB,
};

describe("verified local deletion disclosure", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("[control:sco-s2-localdelete-unknown-mobile] falls back to neutral disclosure without blocking on RPC failure, denial, timeout, or unverified reply", async () => {
    vi.useFakeTimers();

    // RPC failure (e.g. permission denied or unsupported method) -> neutral notice, never throws.
    const denied = await resolveLocalDeletionDisclosure(threadTarget, {
      query: async () => AsyncResult.failure(Cause.fail(new Error("Permission denied"))),
      getActiveAccountId: () => accountA,
    });
    expect(denied.stale).toBe(false);
    expect(denied.notice).toEqual({
      kind: "neutral",
      text: "Shared history can stay in your account archive. Manage it under Devices and sync, History.",
    });

    // Thrown error -> neutral notice.
    const thrown = await resolveLocalDeletionDisclosure(threadTarget, {
      query: async () => {
        throw new Error("socket closed");
      },
      getActiveAccountId: () => accountA,
    });
    expect(thrown.notice.kind).toBe("neutral");

    // Hung RPC hits timeout -> neutral notice without blocking local deletion.
    const hanging = resolveLocalDeletionDisclosure(threadTarget, {
      query: () => new Promise(() => {}),
      getActiveAccountId: () => accountA,
      timeoutMs: 200,
    });
    await vi.advanceTimersByTimeAsync(200);
    const timedOut = await hanging;
    expect(timedOut.stale).toBe(false);
    expect(timedOut.notice.kind).toBe("neutral");

    // Unverified zero answer -> neutral notice.
    const unverified = await resolveLocalDeletionDisclosure(threadTarget, {
      query: async () =>
        AsyncResult.success(
          decodeLocalDeletion({ kind: "no-shared-history", verified: false, accountId: accountA }),
        ),
      getActiveAccountId: () => accountA,
    });
    expect(unverified.notice.kind).toBe("neutral");

    // Verified zero answer for active account -> omits shared-history disclosure.
    const verifiedNone = await resolveLocalDeletionDisclosure(threadTarget, {
      query: async () =>
        AsyncResult.success(
          decodeLocalDeletion({ kind: "no-shared-history", verified: true, accountId: accountA }),
        ),
      getActiveAccountId: () => accountA,
    });
    expect(verifiedNone.notice).toEqual({ kind: "none" });
    expect(formatThreadDeletionMessage("Fix bug", verifiedNone.notice)).toBe(
      "“Fix bug” will be permanently deleted, including its terminal history.",
    );
    expect(
      applyLocalDeletionDisclosureToProjectMessage(
        `Remove project?\n${LOCAL_DELETION_NOTICE}\nCannot be undone.`,
        verifiedNone.notice,
      ),
    ).toBe("Remove project?\nCannot be undone.");
  });

  it("[control:sco-s2-localdelete-target-mobile] drops stale cross-account replies, preserves exact multi-project scopes, and cancel leaves 0 relay mutations", async () => {
    // 1. Account switches mid-flight -> late reply for account-a is discarded as stale neutral.
    let activeAccount: AccountId | null = accountA;
    const inflight = Promise.withResolvers<AsyncResult.Success<SharedContextLocalDeletionResult>>();
    const pending = resolveLocalDeletionDisclosure(projectTargetA, {
      query: () => inflight.promise,
      getActiveAccountId: () => activeAccount,
    });
    activeAccount = accountB;
    inflight.resolve(
      AsyncResult.success(
        decodeLocalDeletion({
          kind: "shared-history-retained",
          deletionControl: "account-controls",
          accountId: accountA,
          projects: [{ sharedProjectId: "sp-a", sourceUnits: 4 }],
        }),
      ),
    );
    const crossAccount = await pending;
    expect(crossAccount.stale).toBe(true);
    expect(crossAccount.accountId).toBe(accountB);
    expect(crossAccount.notice.kind).toBe("neutral");

    // 2. Multi-checkout project removal aggregates and deduplicates every retained shared project scope.
    activeAccount = accountA;
    const multi = await resolveMultiTargetLocalDeletionDisclosure(
      [projectTargetA, projectTargetB],
      {
        query: async ({ environmentId }) =>
          AsyncResult.success(
            decodeLocalDeletion(
              environmentId === envA
                ? {
                    kind: "shared-history-retained",
                    deletionControl: "account-controls",
                    accountId: accountA,
                    projects: [
                      { sharedProjectId: "sp-1", sourceUnits: 2 },
                      { sharedProjectId: "sp-2", sourceUnits: 1 },
                    ],
                  }
                : {
                    kind: "shared-history-retained",
                    deletionControl: "account-controls",
                    accountId: accountA,
                    projects: [
                      { sharedProjectId: "sp-2", sourceUnits: 3 },
                      { sharedProjectId: "sp-3", sourceUnits: 1 },
                    ],
                  },
            ),
          ),
        getActiveAccountId: () => activeAccount,
      },
    );
    expect(multi.stale).toBe(false);
    expect(multi.notice).toEqual({
      kind: "retained",
      text: "This shared history stays in your account archive.",
      deleteHistory: [
        { _tag: "shared-project", sharedProjectId: "sp-1" },
        { _tag: "shared-project", sharedProjectId: "sp-2" },
        { _tag: "shared-project", sharedProjectId: "sp-3" },
      ],
    });

    // 3. Follow-up dialog: cancel opens 0 previews / 0 mutations; confirm preserves exact scopes; account switch blocks stale confirm.
    const dialogs: Array<ConfirmDialogRequest> = [];
    const opened: Array<{
      readonly accountId: AccountId;
      readonly scopes: ReadonlyArray<DeletionScope>;
    }> = [];
    expect(
      presentRetainedHistoryFollowUp({
        notice: multi.notice,
        accountId: multi.accountId,
        getActiveAccountId: () => activeAccount,
        confirm: (request) => dialogs.push(request),
        openPreview: (request) => opened.push(request),
      }),
    ).toBe(true);
    expect(dialogs).toHaveLength(1);
    dialogs[0]!.onCancel?.();
    expect(opened).toEqual([]);

    // Confirming while still on accountA opens exact scopes.
    dialogs[0]!.onConfirm();
    expect(opened).toEqual([
      {
        accountId: accountA,
        scopes: [
          { _tag: "shared-project", sharedProjectId: "sp-1" },
          { _tag: "shared-project", sharedProjectId: "sp-2" },
          { _tag: "shared-project", sharedProjectId: "sp-3" },
        ],
      },
    ]);

    // Switching account before confirming a retained dialog drops it cleanly.
    activeAccount = accountB;
    dialogs[0]!.onConfirm();
    expect(opened).toHaveLength(1);
  });
});
