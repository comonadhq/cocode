import { makeThreadShellFixture } from "../../test-fixtures";
import { managedRelaySessionAtom } from "@cocode/client-runtime/relay";
import type { EnvironmentThreadShell } from "@cocode/client-runtime/state/shell";
import { AuthOrchestrationOperateScope } from "@cocode/contracts/auth";
import { EnvironmentId, ProjectId, RunId, ThreadId } from "@cocode/contracts/baseSchemas";
import { ProviderInstanceId } from "@cocode/contracts/providerInstance";
import type { ThreadTitleRegenerationOutcome } from "@cocode/contracts/threadTitle";
import { AccountId, type DeletionScope } from "@cocode/contracts/sharedContext";
import { SharedContextLocalDeletionResult } from "@cocode/contracts/sharedContextRpc";
import * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const decodeLocalDeletion = Schema.decodeSync(SharedContextLocalDeletionResult);

const state = vi.hoisted(() => ({
  connectedEnvironmentIds: [] as EnvironmentId[],
  pendingOrder: null as object | null,
  dropBusy: false,
  holdingEnvironmentIds: new Set<EnvironmentId>(),
  heldReplay: false,
  failedAction: null as string | null,
  failedThread: "",
  failureMessage: "Server rejected action",
  offline: new Set<string>(),
  clearedDrafts: new Set<string>(),
  confirmation: vi.fn<() => void>(),
  titleOutcome: null as ThreadTitleRegenerationOutcome | null,
  archivedRefreshes: [] as string[],
  archiveActionCompleted: new Set<(outcome: "failed" | "refreshed") => void>(),
  scopes: new Map<string, Set<string>>(),
  /** Environments of which a launch has only what the last one stored. */
  configUnread: new Set<string>(),
  shells: [] as EnvironmentThreadShell[],
  requests: [] as {
    action: string;
    environmentId: string;
    input: { threadId: string; orderKey?: string; snoozedUntil?: string; reason?: string };
  }[],
  dialogs: [] as {
    title?: string;
    message: string;
    onConfirm: () => void;
    onCancel?: () => void;
  }[],
  alerts: [] as {
    title: string;
    buttons?: { text: string; onPress?: () => void }[];
  }[],
  afterRequest: undefined as (() => void) | undefined,
  unsettleValue: undefined as unknown,
  heldActions: new Map<string, Promise<void>>(),
  activeAccountId: null as AccountId | null,
  localDeletionHandler: (async () =>
    AsyncResult.failure(Cause.fail(new Error("unavailable")))) as (request: {
    readonly environmentId: EnvironmentId;
    readonly input: {
      readonly kind: "thread" | "project";
      readonly threadId?: ThreadId;
      readonly projectId?: ProjectId;
      readonly accountId?: AccountId;
    };
  }) => Promise<AsyncResult.AsyncResult<SharedContextLocalDeletionResult, unknown>>,
  followUpPreviews: [] as {
    readonly accountId: AccountId;
    readonly scopes: ReadonlyArray<DeletionScope>;
  }[],
}));

vi.mock("gt-react-native", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react-native")>();
  return { ...gt, useMessages: () => gt.mSource };
});
vi.mock("react", () => ({
  useCallback: (callback: unknown) => callback,
  useRef: (current: unknown) => ({ current }),
}));
vi.mock("../../lib/useStableCallback", () => ({
  useStableCallback: (callback: unknown) => callback,
}));
vi.mock("react-native", () => ({
  Alert: {
    alert: (title: string, _message: string, buttons?: { text: string; onPress?: () => void }[]) =>
      state.alerts.push({ title, buttons }),
  },
}));
vi.mock("expo-haptics", () => ({
  impactAsync: async () => {},
  ImpactFeedbackStyle: { Light: "light" },
}));
vi.mock("../../components/ui/Dialog", () => ({
  alert: (title: string, _message: string, buttons?: { text: string; onPress?: () => void }[]) => {
    state.alerts.push({ title, buttons });
    for (const complete of state.archiveActionCompleted) complete("failed");
  },
  confirm: (dialog: { message: string; onConfirm: () => void }) => {
    state.dialogs.push(dialog);
    state.confirmation();
  },
}));
vi.mock("../archive/useArchivedThreadSnapshots", () => ({
  refreshArchivedThreadsForEnvironment: (environmentId: string) => {
    state.archivedRefreshes.push(environmentId);
    for (const complete of state.archiveActionCompleted) complete("refreshed");
  },
}));
vi.mock("../../state/use-composer-drafts", () => ({
  clearComposerDraft: (key: string) => state.clearedDrafts.add(key),
}));
vi.mock("../../state/session", () => ({
  // A session is read later still than the config.
  readEnvironmentScope: (environmentId: string, scope: string) =>
    !state.offline.has(environmentId) &&
    !state.configUnread.has(environmentId) &&
    state.scopes.get(environmentId)?.has(scope) === true,
  readEnvironmentScopeDenied: (environmentId: string, scope: string) =>
    state.scopes.get(environmentId)?.has(scope) !== true,
}));
vi.mock("../../state/presentation", () => ({
  connectedEnvironmentIdsAtom: "connected-environments",
}));
vi.mock("../../state/server", () => ({
  environmentServerConfigsAtom: "server-configs",
}));
vi.mock("../cloud/sharedContextState", () => ({
  sharedContextLocal: {
    localDeletion: (request: Parameters<typeof state.localDeletionHandler>[0]) =>
      state.localDeletionHandler(request),
  },
}));
vi.mock("../settings/sharedContext/globalFlow", () => ({
  openSharedContextDeleteHistoryFollowUp: (request: {
    readonly accountId: AccountId;
    readonly scopes: ReadonlyArray<DeletionScope>;
  }) => {
    state.followUpPreviews.push(request);
  },
}));
vi.mock("../../state/startup-shells", () => ({
  startupListSettingsAtom: "startup-list-settings",
}));
vi.mock("../../state/atom-registry", () => ({
  appAtomRegistry: {
    set: (_atom: string, value: boolean) => {
      state.dropBusy = value;
    },
    get: (atom: unknown) =>
      atom === managedRelaySessionAtom
        ? state.activeAccountId === null
          ? null
          : { accountId: state.activeAccountId }
        : atom === "connected-environments"
          ? state.connectedEnvironmentIds
          : atom === "thread-drop-busy"
            ? state.dropBusy
            : atom === "steady-shells-holding-ids"
              ? state.holdingEnvironmentIds
              : atom === "thread-shells"
                ? state.shells
                : atom === "queued-thread-keys" || atom === "pending-sync"
                  ? new Set<string>()
                  : new Map(
                      (atom === "startup-list-settings"
                        ? [...state.configUnread]
                        : [...state.scopes.keys()].filter((id) => !state.configUnread.has(id))
                      ).map((environmentId) => [
                        environmentId,
                        {
                          environment: {
                            capabilities: {
                              threadSettlement: true,
                              threadSnooze: true,
                              threadPinning: true,
                              threadPinReorder: true,
                              threadTitleRegeneration: true,
                            },
                          },
                        },
                      ]),
                    ),
  },
}));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (command: unknown) => command,
}));
vi.mock("../../state/use-thread-outbox", () => ({ queuedThreadKeysAtom: "queued-thread-keys" }));
vi.mock("../../state/thread-order", () => ({
  threadDropBusyAtom: "thread-drop-busy",
  getPendingThreadOrder: () => state.pendingOrder,
  beginPendingThreadOrder: () => {
    state.pendingOrder = {};
    return {
      isPending: () => state.pendingOrder !== null,
      complete: () => {
        state.pendingOrder = null;
      },
      cancel: () => {
        state.pendingOrder = null;
      },
    };
  },
}));
vi.mock("../../state/threads", () => ({
  environmentThreadShells: { threadShellsAtom: "thread-shells" },
  showLatestThreadRows: () => {
    if (!state.heldReplay) state.holdingEnvironmentIds.clear();
  },
  steadyNavigationThreadShellsAtom: "thread-shells",
  steadyShellsHoldingEnvironmentIdsAtom: "steady-shells-holding-ids",
  threadEnvironment: {
    pendingSyncAtom: () => "pending-sync",
    ...Object.fromEntries(
      [
        "archive",
        "unarchive",
        "delete",
        "settle",
        "unsettle",
        "snooze",
        "unsnooze",
        "pin",
        "unpin",
        "reorderPin",
        "reorderActive",
        "updateMetadata",
        "regenerateTitle",
        "markUnread",
      ].map((action) => [
        action,
        async (request: {
          environmentId: string;
          input: { threadId: string; orderKey?: string };
        }) => {
          state.requests.push({ action, ...request });
          await (state.heldActions.get(`${action}:${request.input.threadId}`) ??
            state.heldActions.get(action));
          if (!state.scopes.get(request.environmentId)?.has(AuthOrchestrationOperateScope)) {
            return AsyncResult.failure(Cause.fail(new Error("Thread operation denied")));
          }
          if (action === state.failedAction || request.input.threadId === state.failedThread)
            return AsyncResult.failure(Cause.fail(new Error(state.failureMessage)));
          state.afterRequest?.();
          return AsyncResult.success(
            action === "regenerateTitle"
              ? state.titleOutcome
              : action === "unsettle"
                ? state.unsettleValue
                : undefined,
          );
        },
      ]),
    ),
  },
}));

import { dismissThreadUndoNotice, readThreadUndoNotice } from "./thread-undo-notice";
import { useThreadListActions } from "./useThreadListActions";

const primaryEnvironmentId = EnvironmentId.make("primary");
const otherEnvironmentId = EnvironmentId.make("other");

function makeThread(input: Partial<EnvironmentThreadShell> = {}): EnvironmentThreadShell {
  return makeThreadShellFixture({
    id: ThreadId.make("thread"),
    title: "Thread",
    environmentId: primaryEnvironmentId,
    projectId: ProjectId.make("project"),
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "model" },
    ...input,
  });
}

const mutationCases = [
  ["archiveThread", "archive"],
  ["settleThread", "settle"],
  ["unsettleThread", "unsettle"],
  ["snoozeThread", "snooze"],
  ["unsnoozeThread", "unsnooze"],
  ["pinThread", "pin"],
  ["unpinThread", "unpin"],
  ["regenerateThreadTitle", "regenerateTitle"],
] as const;

beforeEach(() => {
  state.connectedEnvironmentIds = [primaryEnvironmentId, otherEnvironmentId];
  state.failedAction = null;
  state.failedThread = "";
  state.failureMessage = "Server rejected action";
  state.offline.clear();
  state.clearedDrafts.clear();
  state.confirmation.mockReset();
  state.titleOutcome = null;
  state.archivedRefreshes = [];
  state.archiveActionCompleted.clear();
  state.pendingOrder = null;
  state.dropBusy = false;
  state.holdingEnvironmentIds.clear();
  state.heldReplay = false;
  state.scopes = new Map([
    [primaryEnvironmentId, new Set([AuthOrchestrationOperateScope])],
    [otherEnvironmentId, new Set<string>()],
  ]);
  state.configUnread = new Set();
  state.requests = [];
  state.shells = [];
  state.dialogs = [];
  state.alerts = [];
  state.afterRequest = undefined;
  state.unsettleValue = undefined;
  state.heldActions = new Map();
  state.activeAccountId = AccountId.make("account-a");
  state.localDeletionHandler = async () =>
    AsyncResult.failure(Cause.fail(new Error("unavailable")));
  state.followUpPreviews = [];
});

afterEach(() => {
  dismissThreadUndoNotice();
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("thread list operation permissions", () => {
  it.each(mutationCases)("%s requires the target environment's permission", async (handler) => {
    await useThreadListActions()[handler](
      makeThread({ environmentId: otherEnvironmentId }),
      "2099-01-01T00:00:00.000Z",
    );

    expect(state.requests).toEqual([]);
  });

  it("[control:sc-localdelete-mobile-entry] rechecks permission after a retained delete confirmation", async () => {
    await useThreadListActions().confirmDeleteThread(makeThread());
    const confirm = state.dialogs[0]?.onConfirm;
    expect(state.dialogs[0]?.message).toContain(
      "Shared history can stay in your account archive. Manage it under Devices and sync, History.",
    );
    if (confirm === undefined) throw new Error("Delete confirmation is missing");
    state.scopes.get(primaryEnvironmentId)?.clear();

    await confirm();

    expect(state.requests).toEqual([]);
  });
});

describe("thread actions before a launch has read the config", () => {
  const until = "2099-01-01T00:00:00.000Z";
  const actionsSent = () => state.requests.map(({ action }) => action);

  it("settles, snoozes and undoes both by what the last launch stored", async () => {
    state.configUnread.add(primaryEnvironmentId);
    const actions = useThreadListActions();
    const thread = makeThread();
    expect(await actions.settleThread(thread)).toBe(true);
    expect(await actions.unsettleThread(thread)).toBe(true);
    expect(await actions.snoozeThread(thread, until)).toBe(true);
    expect(await actions.unsnoozeThread(thread)).toBe(true);
    expect(await actions.settleThreads([thread])).toBe(1);
    expect(await actions.unsettleThreads([thread])).toBe(1);
    expect(await actions.snoozeThreads([thread], until)).toBe(1);
    expect(await actions.unsnoozeThreads([thread])).toBe(1);
    const triage = ["settle", "unsettle", "snooze", "unsnooze"];
    expect(actionsSent()).toEqual([...triage, ...triage]);
    expect(state.alerts).toEqual([]);

    // The others can need more of the server than that.
    expect(await actions.pinThread(thread)).toBe(false);
    expect(await actions.setThreadAutoSettle(thread, false)).toBe(false);
    expect(await actions.regenerateThreadTitle(thread)).toBe(false);
    expect(actionsSent()).toHaveLength(8);
    expect(state.alerts).toHaveLength(3);
  });

  it("refuses both for an environment that nothing is known about", async () => {
    state.scopes.delete(primaryEnvironmentId);
    vi.spyOn(state.scopes, "get").mockReturnValue(new Set([AuthOrchestrationOperateScope]));
    const actions = useThreadListActions();
    expect(await actions.settleThread(makeThread())).toBe(false);
    expect(await actions.snoozeThread(makeThread(), until)).toBe(false);
    expect(state.requests).toEqual([]);
    expect(state.alerts).toHaveLength(2);
  });
});

describe("pinned thread operation permissions", () => {
  it("[control:sync-fix-50632] moves past a stale read-only neighbor and refuses writes to stale rows", async () => {
    const moved = makeThread({ pinnedAt: "2026-09-02T00:00:00.000Z", pinOrderKey: "m" });
    state.shells = [
      moved,
      makeThread({
        id: ThreadId.make("other-thread"),
        environmentId: otherEnvironmentId,
        pinnedAt: "2026-09-02T00:00:00.000Z",
        pinOrderKey: "g",
      }),
    ];

    state.heldReplay = true;
    state.holdingEnvironmentIds.add(primaryEnvironmentId);
    expect(await useThreadListActions().moveThread(moved, "up")).toBe(false);
    expect(state.requests).toEqual([]);
    state.holdingEnvironmentIds = new Set([otherEnvironmentId]);

    expect(await useThreadListActions().moveThread(moved, "up")).toBe(true);
    expect(state.requests).toEqual([
      expect.objectContaining({ action: "reorderPin", environmentId: primaryEnvironmentId }),
    ]);
  });
});

describe("thread reorder connection availability", () => {
  it("returns a pinned thread to auto-sorted Active without writing an order key", async () => {
    const thread = makeThread({ pinnedAt: "2026-09-02T00:00:00.000Z", pinOrderKey: "m" });
    state.shells = [thread];

    expect(
      await useThreadListActions().moveThread(
        thread,
        { section: "active", targetId: null, placement: "before" },
        { skipActiveReorder: true },
      ),
    ).toBe(true);
    expect(state.requests).toEqual([
      {
        action: "unpin",
        environmentId: primaryEnvironmentId,
        input: { threadId: thread.id },
      },
    ]);
  });

  const offlineNeighborCase = (pinnedAt: string | null) => {
    const moved = makeThread({ pinnedAt });
    state.shells = [
      moved,
      makeThread({
        id: ThreadId.make("offline-neighbor"),
        environmentId: otherEnvironmentId,
        createdAt: "2026-09-02T00:00:00.000Z",
        pinnedAt,
      }),
    ];
    state.scopes.get(otherEnvironmentId)?.add(AuthOrchestrationOperateScope);
    state.connectedEnvironmentIds = [primaryEnvironmentId];
    return moved;
  };

  it("rejects pinned materialization involving a cached capable offline neighbor", async () => {
    const moved = offlineNeighborCase("2026-09-02T00:00:00.000Z");

    const { moveThread } = useThreadListActions();
    expect(await moveThread(moved, "up")).toBe(false);
    expect(state.requests).toEqual([]);

    state.connectedEnvironmentIds = [primaryEnvironmentId, otherEnvironmentId];
    state.heldReplay = true;
    state.holdingEnvironmentIds.add(otherEnvironmentId);
    expect(await moveThread(moved, "up")).toBe(false);
    expect(state.requests).toEqual([]);
    state.heldReplay = false;
    expect(await moveThread(moved, "up")).toBe(true);
    expect(state.requests).toHaveLength(2);
    expect(new Set(state.requests.map(({ environmentId }) => environmentId))).toEqual(
      new Set([primaryEnvironmentId, otherEnvironmentId]),
    );
  });

  it("moves an active thread past a cached offline neighbor by writing only itself", async () => {
    const moved = offlineNeighborCase(null);

    expect(await useThreadListActions().moveThread(moved, "up")).toBe(true);
    expect(state.requests).toEqual([
      expect.objectContaining({ action: "reorderActive", environmentId: primaryEnvironmentId }),
    ]);
  });
});

describe("thread action undo", () => {
  it("rejects a concurrent archive request without sending another mutation", async () => {
    const actions = useThreadListActions();
    const thread = makeThread();
    const first = actions.archiveThread(thread);
    expect(await actions.archiveThread(thread)).toBe(false);
    expect(await first).toBe(true);
    expect(state.requests.map(({ action }) => action)).toEqual(["archive"]);
    expect(state.archivedRefreshes).toEqual([primaryEnvironmentId]);
  });

  it("[control:compat-undo] keeps Settle Undo after a denied archive", async () => {
    const actions = useThreadListActions();
    const thread = makeThread();
    expect(await actions.settleThread(thread)).toBe(true);
    const previous = readThreadUndoNotice();
    if (previous === null) throw new Error("Settle Undo is missing");

    const archiveReply = Promise.withResolvers<void>();
    state.heldActions.set("archive", archiveReply.promise);
    const attempt = actions.archiveThread(thread);
    state.scopes.get(primaryEnvironmentId)?.clear();
    archiveReply.resolve();

    expect(await attempt).toBe(false);
    expect(readThreadUndoNotice()).toBe(previous);
    expect(state.archivedRefreshes).toEqual([]);
    expect(state.alerts.at(-1)?.title).toBe("Could not archive thread");

    state.scopes.set(primaryEnvironmentId, new Set([AuthOrchestrationOperateScope]));
    expect(await actions.archiveThread(thread)).toBe(true);
    expect(readThreadUndoNotice()?.action).toBe("Archived");
    await previous.undo();
    expect(state.requests.map(({ action }) => action)).toEqual(["settle", "archive", "archive"]);
  });

  it("clears Archive Undo only after a successful delete in its own environment", async () => {
    const actions = useThreadListActions();
    const thread = makeThread();
    expect(await actions.archiveThread(thread)).toBe(true);
    const previous = readThreadUndoNotice();
    if (previous === null) throw new Error("Archive Undo is missing");

    const confirmDelete = async (target: EnvironmentThreadShell) => {
      await actions.confirmDeleteThread(target);
      const confirm = state.dialogs.at(-1)?.onConfirm;
      if (confirm === undefined) throw new Error("Delete confirmation is missing");
      const completed = Promise.withResolvers<"failed" | "refreshed">();
      state.archiveActionCompleted.add(completed.resolve);
      try {
        confirm();
        return await completed.promise;
      } finally {
        state.archiveActionCompleted.delete(completed.resolve);
      }
    };

    state.scopes.set(otherEnvironmentId, new Set([AuthOrchestrationOperateScope]));
    expect(await confirmDelete(makeThread({ environmentId: otherEnvironmentId }))).toBe(
      "refreshed",
    );
    expect(readThreadUndoNotice()).toBe(previous);

    state.failedAction = "delete";
    expect(await confirmDelete(thread)).toBe("failed");
    expect(readThreadUndoNotice()).toBe(previous);

    state.failedAction = null;
    expect(await confirmDelete(thread)).toBe("refreshed");
    expect(readThreadUndoNotice()).toBeNull();
    await previous.undo();
    expect(state.requests).toEqual([
      { action: "archive", environmentId: primaryEnvironmentId, input: { threadId: thread.id } },
      { action: "delete", environmentId: otherEnvironmentId, input: { threadId: thread.id } },
      { action: "delete", environmentId: primaryEnvironmentId, input: { threadId: thread.id } },
      { action: "delete", environmentId: primaryEnvironmentId, input: { threadId: thread.id } },
    ]);
  });

  it.each([
    ["settleThread", "after the launch"],
    ["settleThread", "before the config is read"],
    ["settleThreads", "before the config is read"],
  ] as const)("restores pin placement and snooze after %s, only once, %s", async (settle, when) => {
    if (when !== "after the launch") state.configUnread.add(primaryEnvironmentId);
    const thread = makeThread({
      pinnedAt: "2026-09-02T00:00:00.000Z",
      pinOrderKey: "m",
      snoozedUntil: "2099-01-01T09:00:00.000Z",
    });
    const actions = useThreadListActions();
    if (settle === "settleThread") expect(await actions.settleThread(thread)).toBe(true);
    else expect(await actions.settleThreads([thread])).toBe(1);
    const undo = readThreadUndoNotice()!.undo;
    expect(readThreadUndoNotice()?.action).toBe("Settled");
    await undo();
    await undo();
    expect(state.requests.map(({ action }) => action)).toEqual([
      "settle",
      "unsettle",
      "pin",
      "snooze",
    ]);
    expect(state.requests[2]?.input).toEqual({ threadId: thread.id, orderKey: "m" });
    expect(state.requests[3]?.input).toEqual({
      threadId: thread.id,
      snoozedUntil: thread.snoozedUntil,
    });
    expect(readThreadUndoNotice()).toBeNull();
  });

  // regression: #21401 restore archive and thread action undo
  it("wakes a snoozed thread through the undo action", async () => {
    const thread = makeThread();
    await useThreadListActions().snoozeThread(thread, "2099-01-01T09:00:00.000Z");
    expect(readThreadUndoNotice()?.action).toBe("Snoozed");
    await readThreadUndoNotice()!.undo();
    expect(state.requests.at(-1)).toMatchObject({
      action: "unsnooze",
      environmentId: thread.environmentId,
      input: { threadId: thread.id, reason: "user" },
    });
  });

  it.each([null, "2099-01-01T09:00:00.000Z", "2000-01-01T09:00:00.000Z"])(
    "restores an unpinned thread's previous position and unexpired snooze (%s)",
    async (snoozedUntil) => {
      const thread = makeThread({
        pinnedAt: "2026-09-02T00:00:00.000Z",
        pinOrderKey: "m",
        snoozedUntil,
      });
      await useThreadListActions().unpinThread(thread);
      expect(readThreadUndoNotice()?.action).toBe("Unpinned");
      await readThreadUndoNotice()!.undo();
      // 2099 is the unexpired case; 2000 has long passed.
      const restoresSnooze = snoozedUntil === "2099-01-01T09:00:00.000Z";
      expect(state.requests.map(({ action }) => action)).toEqual(
        restoresSnooze ? ["unpin", "pin", "snooze"] : ["unpin", "pin"],
      );
      expect(state.requests[1]).toMatchObject({
        action: "pin",
        input: { threadId: thread.id, orderKey: "m" },
      });
      if (restoresSnooze) {
        expect(state.requests[2]).toMatchObject({
          action: "snooze",
          environmentId: thread.environmentId,
          input: { threadId: thread.id, snoozedUntil },
        });
      }
    },
  );

  // regression: #21401 restore archive and thread action undo
  it("does not offer undo for a failed action", async () => {
    state.failedAction = "settle";
    expect(await useThreadListActions().settleThread(makeThread())).toBe(false);
    expect(readThreadUndoNotice()).toBeNull();
  });

  // regression: #21401 restore archive and thread action undo
  it("expires undo after five seconds", async () => {
    vi.useFakeTimers();
    await useThreadListActions().unpinThread(makeThread());
    const undo = readThreadUndoNotice()!.undo;
    vi.advanceTimersByTime(5_000);
    expect(readThreadUndoNotice()).toBeNull();
    await undo();
    expect(state.requests.map(({ action }) => action)).toEqual(["unpin"]);
  });

  // regression: #21401 restore archive and thread action undo
  it("[control:sc-localdelete-mobile-archive] discloses shared retention without an archive confirmation", async () => {
    expect(await useThreadListActions().archiveThread(makeThread())).toBe(true);
    expect(state.requests.map(({ action }) => action)).toEqual(["archive"]);
    expect(state.archivedRefreshes).toEqual([primaryEnvironmentId]);
    expect(state.dialogs).toEqual([]);
    const notice = readThreadUndoNotice();
    expect(notice).toMatchObject({
      action: "Archived",
      description:
        "Shared history can stay in your account archive. Manage it under Devices and sync, History.",
    });
    if (notice === null) throw new Error("Archive result notice is missing");
    await notice.undo();
    expect(state.requests.map(({ action }) => action)).toEqual(["archive", "unarchive"]);
  });

  it("[control:sco-s2-localdelete-unknown-mobile-actions] [control:sco-s2-localdelete-target-mobile-actions] omits verified zero disclosure, ignores stale target/account replies, and offers follow-up preview on retained history", async () => {
    const actions = useThreadListActions();
    const threadA = makeThread({ id: ThreadId.make("thread-a"), title: "Thread A" });
    const threadB = makeThread({ id: ThreadId.make("thread-b"), title: "Thread B" });

    // Verified no-shared-history omits disclosure on archive and delete.
    state.localDeletionHandler = async () =>
      AsyncResult.success(
        decodeLocalDeletion({
          kind: "no-shared-history",
          verified: true,
          accountId: AccountId.make("account-a"),
        }),
      );
    expect(await actions.archiveThread(threadA)).toBe(true);
    expect(readThreadUndoNotice()?.description).toBeUndefined();
    await actions.confirmDeleteThread(threadA);
    expect(state.dialogs.at(-1)?.message).toBe(
      "“Thread A” will be permanently deleted, including its terminal history.",
    );

    // Target switch mid-flight drops the superseded thread's late dialog.
    state.dialogs = [];
    const replyA = Promise.withResolvers<AsyncResult.Success<SharedContextLocalDeletionResult>>();
    const replyB = Promise.withResolvers<AsyncResult.Success<SharedContextLocalDeletionResult>>();
    state.localDeletionHandler = ({ input }) =>
      input.threadId === threadA.id ? replyA.promise : replyB.promise;
    const pendingA = actions.confirmDeleteThread(threadA);
    const pendingB = actions.confirmDeleteThread(threadB);
    replyB.resolve(
      AsyncResult.success(
        decodeLocalDeletion({
          kind: "no-shared-history",
          verified: true,
          accountId: AccountId.make("account-a"),
        }),
      ),
    );
    replyA.resolve(
      AsyncResult.success(
        decodeLocalDeletion({
          kind: "shared-history-retained",
          deletionControl: "account-controls",
          accountId: AccountId.make("account-a"),
          projects: [],
        }),
      ),
    );
    await Promise.all([pendingA, pendingB]);
    expect(state.dialogs).toHaveLength(1);
    expect(state.dialogs[0]?.message).toContain("Thread B");

    // Retained history: shows retained copy, never auto-deletes shared history, cancel = 0 previews, confirm = exact thread scope preview.
    state.dialogs = [];
    state.localDeletionHandler = async () =>
      AsyncResult.success(
        decodeLocalDeletion({
          kind: "shared-history-retained",
          deletionControl: "account-controls",
          accountId: AccountId.make("account-a"),
          projects: [],
        }),
      );
    await actions.confirmDeleteThread(threadA);
    expect(state.dialogs).toHaveLength(1);
    expect(state.dialogs[0]?.message).toContain(
      "This shared history stays in your account archive.",
    );
    const followUp = Promise.withResolvers<void>();
    state.confirmation.mockImplementationOnce(followUp.resolve);
    const confirm = state.dialogs[0]?.onConfirm;
    if (!confirm) throw new Error("Delete confirmation is missing");
    confirm();
    await followUp.promise;
    expect(state.followUpPreviews).toEqual([]);
    expect(state.dialogs).toHaveLength(2);
    expect(state.dialogs[1]?.title).toBe("Shared history kept");
    state.dialogs[1]?.onCancel?.();
    expect(state.followUpPreviews).toEqual([]);
    const preview = state.dialogs[1]?.onConfirm;
    if (!preview) throw new Error("History confirmation is missing");
    preview();
    expect(state.followUpPreviews).toEqual([
      {
        accountId: AccountId.make("account-a"),
        scopes: [
          {
            _tag: "thread-history",
            environmentId: primaryEnvironmentId,
            threadId: threadA.id,
            throughUnit: null,
          },
        ],
      },
    ]);
  });
});

describe("thread archive guard", () => {
  it("keeps active provider runs out of the archive", async () => {
    const thread = makeThread({
      runtime: {
        status: "running",
        activeRunId: RunId.make("active-run"),
        providerInstanceId: ProviderInstanceId.make("codex"),
        providerName: "codex",
        lastError: null,
        updatedAt: "2026-09-02T00:00:00.000Z",
      },
    });
    expect(await useThreadListActions().archiveThread(thread)).toBe(false);
    expect(state.requests).toEqual([]);
    expect(state.archivedRefreshes).toEqual([]);
    expect(state.alerts.at(-1)?.title).toBe("Could not archive thread");

    state.shells = [thread];
    expect(await useThreadListActions().archiveThread(makeThread())).toBe(false);
    expect(state.requests).toEqual([]);
  });
});

describe("selected threads", () => {
  const first = makeThread({ id: ThreadId.make("a") });
  const second = makeThread({ id: ThreadId.make("b") });
  const other = makeThread({ id: first.id, environmentId: otherEnvironmentId });

  it("[control:sync-ios-undo] settles eligible threads once and undoes only the changes that are still current", async () => {
    const actions = useThreadListActions();
    const snoozedUntil = "2099-01-01T09:00:00.000Z";
    state.shells = [first, { ...second, snoozedUntil }, other];
    const result = await actions.settleThreads([first, other, second, first]);
    expect(result).toBe(2);
    expect(state.requests.map(({ action, input }) => [action, input.threadId])).toEqual([
      ["settle", "a"],
      ["settle", "b"],
    ]);
    expect(state.alerts).toHaveLength(1);
    const notice = readThreadUndoNotice();
    expect(notice).toMatchObject({ action: "Settled", count: 2 });
    await actions.unsettleThread(first);
    state.requests = [];
    await notice?.undo();
    await notice?.undo();
    expect(
      state.requests.map(({ action, input }) => [action, input.threadId, input.snoozedUntil]),
    ).toEqual([
      ["unsettle", "b", undefined],
      ["snooze", "b", snoozedUntil],
    ]);
  });

  it("queues offline triage, leaves failed rows out of Undo, and blocks offline writes", async () => {
    const actions = useThreadListActions();
    state.offline.add(primaryEnvironmentId);
    state.connectedEnvironmentIds = [];
    state.failedThread = "b";
    expect(await actions.settleThreads([first, second])).toBe(1);
    state.unsettleValue = { cancelledOnDevice: true };
    await readThreadUndoNotice()?.undo();
    expect(await actions.pinThreads([first])).toBe(0);
    expect(state.requests.map(({ action, input }) => [action, input.threadId])).toEqual([
      ["settle", "a"],
      ["settle", "b"],
      ["unsettle", "a"],
    ]);
  });

  it("[control:sync-ios-bulk-49756-d7da05] restores a prior snooze and wakes a newly snoozed thread", async () => {
    const actions = useThreadListActions();
    const prior = "2099-01-01T09:00:00.000Z";
    await actions.snoozeThreads(
      [{ ...first, snoozedUntil: prior }, second],
      "2099-01-03T09:00:00.000Z",
    );
    state.requests = [];
    await readThreadUndoNotice()?.undo();
    expect(
      state.requests.map(({ action, input }) => [action, input.threadId, input.snoozedUntil]),
    ).toEqual([
      ["snooze", "a", prior],
      ["unsnooze", "b", undefined],
    ]);
  });

  it("[control:sync-ios-bulk-49756-56efa7] restores only snoozes that still apply after a question arrives", async () => {
    const prior = "2099-01-01T09:00:00.000Z";
    await useThreadListActions().snoozeThreads(
      [
        makeThread({
          id: ThreadId.make("existing"),
          snoozedUntil: prior,
          snoozedAt: "2026-04-10T09:00:00.000Z",
          hasPendingUserInput: true,
          pendingUserInputAt: "2026-04-10T09:00:00.000Z",
        }),
        makeThread({
          id: ThreadId.make("new"),
          snoozedUntil: prior,
          snoozedAt: "2026-04-10T09:00:00.000Z",
          hasPendingUserInput: true,
          pendingUserInputAt: "2026-04-10T10:00:00.000Z",
        }),
      ],
      "2099-01-03T09:00:00.000Z",
    );
    state.requests = [];
    await readThreadUndoNotice()?.undo();
    expect(
      state.requests.map(({ action, input }) => [action, input.threadId, input.snoozedUntil]),
    ).toEqual([
      ["snooze", "existing", prior],
      ["unsnooze", "new", undefined],
    ]);
  });

  it.each([
    {
      message: "Thread a snooze wake time 2099-01-01T09:00:00.000Z is not in the future.",
      expired: true,
    },
    { message: "Network error", expired: false },
  ])(
    "wakes a thread only if the server rejected the old deadline, expired=$expired",
    async ({ message, expired }) => {
      const actions = useThreadListActions();
      await actions.snoozeThreads(
        [{ ...first, snoozedUntil: "2099-01-01T09:00:00.000Z" }],
        "2099-01-03T09:00:00.000Z",
      );
      state.requests = [];
      state.failedAction = "snooze";
      state.failureMessage = message;
      await readThreadUndoNotice()?.undo();
      expect(state.requests.map(({ action }) => action)).toEqual(
        expired ? ["snooze", "unsnooze"] : ["snooze"],
      );
      expect(state.alerts.map(({ title }) => title)).toEqual(
        expired ? [] : ["Could not restore snooze"],
      );
    },
  );

  it("keeps a newer single undo when a batch finishes later", async () => {
    const actions = useThreadListActions();
    const held = Promise.withResolvers<void>();
    state.heldActions.set("settle", held.promise);
    const pending = actions.settleThreads([first, second]);
    state.scopes.get(otherEnvironmentId)?.add(AuthOrchestrationOperateScope);
    await actions.snoozeThread(other, "2099-01-02T00:00:00.000Z");
    held.resolve();
    await pending;
    expect(readThreadUndoNotice()?.action).toBe("Snoozed");
  });

  it("keeps a newer batch undo when a single request finishes later", async () => {
    const actions = useThreadListActions();
    const held = Promise.withResolvers<void>();
    state.heldActions.set("settle", held.promise);
    state.scopes.get(otherEnvironmentId)?.add(AuthOrchestrationOperateScope);
    const pending = actions.settleThread(other);
    await actions.snoozeThreads([first, second], "2099-01-02T00:00:00.000Z");
    held.resolve();
    await pending;
    expect(readThreadUndoNotice()).toMatchObject({ action: "Snoozed", count: 2 });
  });

  it("retains each successful result if another command rejects", async () => {
    const actions = useThreadListActions();
    const failed = Promise.withResolvers<void>();
    state.heldActions.set("regenerateTitle:b", failed.promise);
    const pending = actions.regenerateThreadTitles([first, second]);
    failed.reject(new Error("Disconnected"));
    expect(await pending).toBe(1);
    expect(state.alerts).toEqual([{ title: "Could not regenerate title", buttons: undefined }]);
    state.heldActions.clear();
    expect(await actions.regenerateThreadTitles([second])).toBe(1);
  });

  it("[control:sync-ios-access] cancels deletion and rechecks access before clearing only successfully deleted drafts", async () => {
    const actions = useThreadListActions();
    state.scopes.get(otherEnvironmentId)?.add(AuthOrchestrationOperateScope);
    const targets = [first, second, other];
    const confirm = async (cancel: boolean) => {
      const ready = Promise.withResolvers<void>();
      const settled = Promise.withResolvers<ReadonlySet<string>>();
      state.confirmation.mockImplementationOnce(ready.resolve);
      actions.confirmDeleteThreads(targets, undefined, settled.resolve);
      await ready.promise;
      const dialog = state.dialogs.at(-1);
      expect(dialog?.message).toContain("Shared history");
      if (cancel) dialog?.onCancel?.();
      else {
        state.scopes.get(otherEnvironmentId)?.clear();
        state.failedThread = "b";
        dialog?.onConfirm();
        dialog?.onConfirm();
      }
      return [...(await settled.promise)];
    };
    expect(await confirm(true)).toEqual([]);
    expect(state.requests).toEqual([]);
    expect(await confirm(false)).toEqual(["primary:a"]);
    expect(state.requests.map(({ input }) => input.threadId)).toEqual(["a", "b"]);
    expect([...state.clearedDrafts]).toEqual(["primary:a"]);
    expect(state.archivedRefreshes).toEqual([primaryEnvironmentId]);
  });

  it("ignores another bulk delete until the open confirmation is answered", async () => {
    const actions = useThreadListActions();
    const request = async () => {
      const ready = Promise.withResolvers<void>();
      state.confirmation.mockImplementationOnce(ready.resolve);
      const settled = vi.fn<(keys: ReadonlySet<string>) => void>();
      actions.confirmDeleteThreads([first], undefined, settled);
      await ready.promise;
      return settled;
    };
    const opened = await request();

    const repeated = vi.fn<(keys: ReadonlySet<string>) => void>();
    actions.confirmDeleteThreads([second], undefined, repeated);
    expect(repeated).toHaveBeenCalledExactlyOnceWith(new Set());
    expect(state.dialogs).toHaveLength(1);
    expect(opened).not.toHaveBeenCalled();

    state.dialogs[0]?.onCancel?.();
    expect(opened).toHaveBeenCalledExactlyOnceWith(new Set());
    await request();
    expect(state.dialogs).toHaveLength(2);
  });

  it("leaves threads that are already unpinned or settled alone", async () => {
    const actions = useThreadListActions();
    const pinnedAt = "2026-09-02T00:00:00.000Z";
    const pinned = { ...second, pinnedAt, pinOrderKey: "b" };
    state.shells = [first, pinned];
    expect(await actions.unpinThreads([{ ...first, pinnedAt, pinOrderKey: "a" }, pinned])).toBe(1);
    await readThreadUndoNotice()?.undo();
    expect(state.requests.map(({ action, input }) => [action, input])).toEqual([
      ["unpin", { threadId: "b" }],
      ["pin", { threadId: "b", orderKey: "b" }],
    ]);

    state.requests = [];
    state.shells = [{ ...first, settledOverride: "settled", settledAt: pinnedAt }];
    expect(await actions.settleThreads([first])).toBe(0);
    expect(state.requests).toEqual([]);
    expect(readThreadUndoNotice()).toBeNull();
  });

  it("does not pin a thread again after a later snooze", async () => {
    const actions = useThreadListActions();
    const pinnedAt = "2026-09-02T00:00:00.000Z";
    await actions.unpinThreads([
      { ...first, pinnedAt, pinOrderKey: "a" },
      { ...second, pinnedAt, pinOrderKey: "b" },
    ]);
    const unpinned = readThreadUndoNotice();
    const held = Promise.withResolvers<void>();
    state.heldActions.set("snooze:a", held.promise);
    const snoozing = actions.snoozeThreads([first], "2099-01-02T00:00:00.000Z");
    state.requests = [];
    await unpinned?.undo();
    expect(state.requests.map(({ action, input }) => [action, input.threadId])).toEqual([
      ["pin", "b"],
    ]);
    held.resolve();
    expect(await snoozing).toBe(1);
  });

  it("marks only finished threads it may change as unread", async () => {
    const actions = useThreadListActions();
    const latestRun = {
      runId: RunId.make("run-done"),
      status: "completed" as const,
      requestedAt: "2026-06-01T23:50:00.000Z",
      startedAt: "2026-06-01T23:50:00.000Z",
      completedAt: "2026-06-01T23:55:00.000Z",
      assistantMessageId: null,
    };
    const finished = { ...first, latestRun };
    expect(await actions.markThreadsUnread([finished, second, { ...other, latestRun }])).toBe(1);
    expect(state.requests.map(({ action, input }) => [action, input.threadId])).toEqual([
      ["markUnread", "a"],
    ]);
    expect(state.alerts.map(({ title }) => title)).toEqual(["Could not mark thread unread"]);

    state.failedAction = "markUnread";
    expect(await actions.markThreadsUnread([finished])).toBe(0);
    expect(state.alerts).toHaveLength(2);
  });

  it("limits deletion previews to successful threads in the confirming account", async () => {
    const actions = useThreadListActions();
    const queries: string[] = [];
    state.localDeletionHandler = async ({ input }) => {
      queries.push(`${input.accountId}:${input.threadId}`);
      return AsyncResult.success(
        decodeLocalDeletion({
          kind: "shared-history-retained",
          deletionControl: "account-controls",
          accountId: input.accountId,
          projects: [],
        }),
      );
    };
    const confirm = async () => {
      const ready = Promise.withResolvers<void>();
      const settled = Promise.withResolvers<ReadonlySet<string>>();
      state.confirmation.mockImplementationOnce(ready.resolve);
      actions.confirmDeleteThreads([first, second], undefined, settled.resolve);
      await ready.promise;
      state.dialogs.at(-1)?.onConfirm();
      return settled.promise;
    };
    state.failedThread = "b";
    expect([...(await confirm())]).toEqual(["primary:a"]);
    expect(state.dialogs.at(-1)?.title).toBe("Shared history kept");
    expect(state.dialogs.at(-1)?.message).toContain("Server rejected action");
    expect(state.alerts).toEqual([]);
    state.dialogs.at(-1)?.onConfirm();
    expect(state.followUpPreviews).toEqual([
      {
        accountId: AccountId.make("account-a"),
        scopes: [
          {
            _tag: "thread-history",
            environmentId: primaryEnvironmentId,
            threadId: first.id,
            throughUnit: null,
          },
        ],
      },
    ]);
    state.dialogs = [];
    state.afterRequest = () => {
      state.activeAccountId = AccountId.make("account-b");
    };
    expect([...(await confirm())]).toEqual(["primary:a"]);
    expect(queries).toEqual(["account-a:a", "account-a:b", "account-a:a", "account-a:b"]);
    expect(state.dialogs.map((dialog) => dialog.title)).toEqual(["Delete 2 threads?"]);
  });

  it("keeps both retained history targets on a single archive notice and restores both", async () => {
    state.localDeletionHandler = async () =>
      AsyncResult.success(
        decodeLocalDeletion({
          kind: "shared-history-retained",
          deletionControl: "account-controls",
          accountId: AccountId.make("account-a"),
          projects: [],
        }),
      );
    const actions = useThreadListActions();
    expect(await actions.archiveThreads([first, second])).toBe(2);
    expect(state.archivedRefreshes).toEqual([primaryEnvironmentId]);
    const notice = readThreadUndoNotice();
    notice?.followUp?.onPress();
    expect(state.followUpPreviews[0]?.scopes).toEqual(
      [first, second].map((thread) => ({
        _tag: "thread-history",
        environmentId: primaryEnvironmentId,
        threadId: thread.id,
        throughUnit: null,
      })),
    );
    await notice?.undo();
    expect(state.requests.map(({ action, input }) => [action, input.threadId])).toEqual([
      ["archive", "a"],
      ["archive", "b"],
      ["unarchive", "a"],
      ["unarchive", "b"],
    ]);
  });

  it("pins in list order and restores those keys after unpinning", async () => {
    const actions = useThreadListActions();
    await actions.pinThreads([first, second]);
    expect(state.requests.map(({ input }) => input)).toEqual([
      { threadId: "a", orderKey: "h" },
      { threadId: "b", orderKey: "n" },
    ]);
    const pinnedAt = "2026-09-02T00:00:00.000Z";
    state.shells = [
      { ...first, pinnedAt, pinOrderKey: "h" },
      { ...second, pinnedAt, pinOrderKey: "n" },
    ];
    await actions.unpinThreads([first, second]);
    state.requests = [];
    await readThreadUndoNotice()?.undo();
    expect(state.requests.map(({ input }) => input)).toEqual([
      { threadId: "a", orderKey: "h" },
      { threadId: "b", orderKey: "n" },
    ]);
  });
});
