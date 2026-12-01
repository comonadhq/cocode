import { makeThreadShellFixture } from "../../test-fixtures";
import { managedRelaySessionAtom } from "@cocode/client-runtime/relay";
import type { EnvironmentThreadShell } from "@cocode/client-runtime/state/shell";
import {
  AuthOrchestrationOperateScope,
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type ThreadTitleRegenerationOutcome,
} from "@cocode/contracts";
import { AccountId, type DeletionScope } from "@cocode/contracts/sharedContext";
import { SharedContextLocalDeletionResult } from "@cocode/contracts/sharedContextRpc";
import * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const decodeLocalDeletion = Schema.decodeSync(SharedContextLocalDeletionResult);

const state = vi.hoisted(() => ({
  connectedEnvironmentIds: [] as EnvironmentId[],
  pendingOrder: null as object | null,
  dropBusy: false,
  holdingRows: false,
  failedAction: null as string | null,
  titleOutcome: null as ThreadTitleRegenerationOutcome | null,
  archivedRefreshes: [] as string[],
  archiveActionCompleted: new Set<(outcome: "failed" | "refreshed") => void>(),
  scopes: new Map<string, Set<string>>(),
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
  confirm: (dialog: { message: string; onConfirm: () => void }) => state.dialogs.push(dialog),
}));
vi.mock("../archive/useArchivedThreadSnapshots", () => ({
  refreshArchivedThreadsForEnvironment: (environmentId: string) => {
    state.archivedRefreshes.push(environmentId);
    for (const complete of state.archiveActionCompleted) complete("refreshed");
  },
}));
vi.mock("../../state/session", () => ({
  readEnvironmentScope: (environmentId: string, scope: string) =>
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
            : atom === "steady-shells-holding"
              ? state.holdingRows
              : atom === "thread-shells"
                ? state.shells
                : atom === "queued-thread-keys" || atom === "pending-sync"
                  ? new Set<string>()
                  : new Map(
                      [...state.scopes.keys()].map((environmentId) => [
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
  steadyNavigationThreadShellsAtom: "thread-shells",
  steadyShellsHoldingAtom: "steady-shells-holding",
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
      ].map((action) => [
        action,
        async (request: {
          environmentId: string;
          input: { threadId: string; orderKey?: string };
        }) => {
          state.requests.push({ action, ...request });
          await state.heldActions.get(action);
          if (!state.scopes.get(request.environmentId)?.has(AuthOrchestrationOperateScope)) {
            return AsyncResult.failure(Cause.fail(new Error("Thread operation denied")));
          }
          if (action === state.failedAction)
            return AsyncResult.failure(Cause.fail(new Error("Server rejected action")));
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
  state.titleOutcome = null;
  state.archivedRefreshes = [];
  state.archiveActionCompleted.clear();
  state.pendingOrder = null;
  state.dropBusy = false;
  state.holdingRows = false;
  state.scopes = new Map([
    [primaryEnvironmentId, new Set([AuthOrchestrationOperateScope])],
    [otherEnvironmentId, new Set<string>()],
  ]);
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

it("reports a failed title generation as unsuccessful and allows another request", async () => {
  const actions = useThreadListActions();
  const thread = makeThread();
  state.titleOutcome = { status: "failed", message: "Model unavailable" };
  expect(await actions.regenerateThreadTitle(thread)).toBe(false);

  state.titleOutcome = { status: "renamed" };
  expect(await actions.regenerateThreadTitle(thread)).toBe(true);
});

describe("thread list operation permissions", () => {
  it.each(mutationCases)(
    "%s rejects a retained callback after its environment loses permission",
    async (handler) => {
      const actions = useThreadListActions();
      state.scopes.get(primaryEnvironmentId)!.clear();

      await actions[handler](makeThread(), "2099-01-01T00:00:00.000Z");

      expect(state.requests).toEqual([]);
    },
  );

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

describe("pinned thread operation permissions", () => {
  it("checks every materialization target before writing any keys", async () => {
    const moved = makeThread({ pinnedAt: "2026-09-02T00:00:00.000Z" });
    state.shells = [
      moved,
      makeThread({
        id: ThreadId.make("other-thread"),
        environmentId: otherEnvironmentId,
        pinnedAt: "2026-09-02T00:00:00.000Z",
        createdAt: "2026-09-02T00:00:00.000Z",
      }),
    ];

    expect(await useThreadListActions().moveThread(moved, "up")).toBe(false);
    expect(state.requests).toEqual([]);
  });

  it("moves a keyed thread past a read-only neighbor without writing that neighbor", async () => {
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

    state.holdingRows = true;
    expect(await useThreadListActions().moveThread(moved, "up")).toBe(false);
    expect(state.requests).toEqual([]);
    state.holdingRows = false;

    expect(await useThreadListActions().moveThread(moved, "up")).toBe(true);
    expect(state.requests).toEqual([
      expect.objectContaining({ action: "reorderPin", environmentId: primaryEnvironmentId }),
    ]);
  });

  it("rechecks permission between materialization writes", async () => {
    const moved = makeThread({ pinnedAt: "2026-09-02T00:00:00.000Z" });
    state.shells = [
      moved,
      makeThread({
        id: ThreadId.make("other-thread"),
        pinnedAt: "2026-09-02T00:00:00.000Z",
        createdAt: "2026-09-02T00:00:00.000Z",
      }),
    ];
    state.afterRequest = () => state.scopes.get(primaryEnvironmentId)!.clear();

    expect(await useThreadListActions().moveThread(moved, "up")).toBe(false);
    expect(state.requests).toHaveLength(1);
  });
});

describe("thread reorder connection availability", () => {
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

  it.each(["active", "pinned"] as const)(
    "uses the latest connection state in a retained %s move callback",
    async (section) => {
      const moved = makeThread({
        pinnedAt: section === "pinned" ? "2026-09-02T00:00:00.000Z" : null,
        pinOrderKey: section === "pinned" ? "m" : null,
        activeOrderKey: section === "active" ? "m" : null,
      });
      state.shells = [
        moved,
        makeThread({
          id: ThreadId.make("offline-neighbor"),
          environmentId: otherEnvironmentId,
          pinnedAt: moved.pinnedAt,
          pinOrderKey: section === "pinned" ? "g" : null,
          activeOrderKey: section === "active" ? "g" : null,
        }),
      ];
      const { moveThread } = useThreadListActions();
      state.connectedEnvironmentIds = [];

      expect(await moveThread(moved, "up")).toBe(false);
      expect(state.requests).toEqual([]);

      state.connectedEnvironmentIds = [primaryEnvironmentId];

      expect(await moveThread(moved, "up")).toBe(true);
      expect(state.requests).toEqual([
        expect.objectContaining({
          action: section === "pinned" ? "reorderPin" : "reorderActive",
          environmentId: primaryEnvironmentId,
        }),
      ]);
    },
  );
});

describe("thread action undo", () => {
  it.each([
    ["settleThread", "settle", "Settled", "unsettle"],
    ["snoozeThread", "snooze", "Snoozed", "unsnooze"],
  ] as const)(
    "%s keeps the successful request's undo when a duplicate is rejected",
    async (handler, action, notice, inverse) => {
      const actions = useThreadListActions();
      const thread = makeThread();
      const first = actions[handler](thread, "2099-01-01T09:00:00.000Z");

      expect(await actions[handler](thread, "2099-01-01T09:00:00.000Z")).toBe(false);
      expect(await first).toBe(true);
      expect(state.requests.map(({ action }) => action)).toEqual([action]);
      expect(readThreadUndoNotice()?.action).toBe(notice);
      await readThreadUndoNotice()!.undo();
      expect(state.requests.map(({ action }) => action)).toEqual([action, inverse]);
    },
  );

  it("re-snoozes a thread whose queued snooze an offline settle replaced", async () => {
    const snoozedUntil = "2099-01-01T09:00:00.000Z";
    const thread = makeThread({ pinnedAt: "2026-01-01T00:00:00.000Z", snoozedUntil });
    state.shells = [thread];
    await useThreadListActions().settleThread(thread);
    // Cancelling the queued settle also drops the snooze it replaced on the device.
    state.shells = [{ ...thread, snoozedUntil: null }];
    state.unsettleValue = { sequence: 0, cancelledOnDevice: true };
    await readThreadUndoNotice()!.undo();
    expect(state.requests.map(({ action }) => action)).toEqual(["settle", "unsettle", "snooze"]);
    expect(state.requests[2]?.input.snoozedUntil).toBe(snoozedUntil);
  });

  it("keeps the latest unpin undo after concurrent unpin requests", async () => {
    const actions = useThreadListActions();
    const thread = makeThread();
    expect(await Promise.all([actions.unpinThread(thread), actions.unpinThread(thread)])).toEqual([
      true,
      true,
    ]);
    expect(readThreadUndoNotice()?.action).toBe("Unpinned");
    await readThreadUndoNotice()!.undo();
    expect(state.requests.map(({ action }) => action)).toEqual(["unpin", "unpin", "pin"]);
  });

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

  it("sends a different action while one is pending for the same thread", async () => {
    const actions = useThreadListActions();
    const thread = makeThread();
    const settleResponse = Promise.withResolvers<void>();
    state.heldActions.set("settle", settleResponse.promise);

    const pending = [
      actions.settleThread(thread),
      actions.unsettleThread(thread),
      actions.settleThread(thread),
    ];
    settleResponse.resolve();

    expect(await Promise.all(pending)).toEqual([true, true, true]);
    expect(state.requests.map(({ action }) => action)).toEqual(["settle", "unsettle", "settle"]);
  });

  it("restores pin placement and snooze after settling, only once", async () => {
    const thread = makeThread({
      pinnedAt: "2026-09-02T00:00:00.000Z",
      pinOrderKey: "m",
      snoozedUntil: "2099-01-01T09:00:00.000Z",
    });
    expect(await useThreadListActions().settleThread(thread)).toBe(true);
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

  it.each(["settleThread", "unpinThread"] as const)(
    "%s plans its undo from the live row when the list holds an older one",
    async (handler) => {
      const held = makeThread({ pinnedAt: "2026-09-02T00:00:00.000Z", pinOrderKey: "m" });
      const live = makeThread({
        pinnedAt: "2026-09-02T00:00:00.000Z",
        pinOrderKey: "t",
        snoozedUntil: "2099-01-01T09:00:00.000Z",
      });
      state.shells = [live];
      await useThreadListActions()[handler](held);
      await readThreadUndoNotice()!.undo();
      expect(state.requests.slice(-2)).toMatchObject([
        { action: "pin", input: { threadId: live.id, orderKey: "t" } },
        { action: "snooze", input: { threadId: live.id, snoozedUntil: live.snoozedUntil } },
      ]);
    },
  );

  // regression: #21401 restore archive and thread action undo
  it("does not restore snooze if undoing an unpin fails", async () => {
    const thread = makeThread({
      pinnedAt: "2026-09-02T00:00:00.000Z",
      snoozedUntil: "2099-01-01T09:00:00.000Z",
    });
    await useThreadListActions().unpinThread(thread);
    state.failedAction = "pin";
    await readThreadUndoNotice()!.undo();
    expect(state.requests.map(({ action }) => action)).toEqual(["unpin", "pin"]);
  });

  it("invalidates a retained undo when another hook pins the thread", async () => {
    const thread = makeThread();
    await useThreadListActions().unpinThread(thread);
    const undo = readThreadUndoNotice()!.undo;
    await useThreadListActions().pinThread(thread);
    await undo();
    expect(state.requests.map(({ action }) => action)).toEqual(["unpin", "pin"]);
    expect(readThreadUndoNotice()).toBeNull();
  });

  // regression: #21401 restore archive and thread action undo
  it("does not offer undo for a failed action", async () => {
    state.failedAction = "settle";
    expect(await useThreadListActions().settleThread(makeThread())).toBe(false);
    expect(readThreadUndoNotice()).toBeNull();
  });

  it("stops restoring after a failed inverse command", async () => {
    const thread = makeThread({
      pinnedAt: "2026-09-02T00:00:00.000Z",
      snoozedUntil: "2099-01-01T09:00:00.000Z",
    });
    await useThreadListActions().settleThread(thread);
    state.failedAction = "unsettle";
    await readThreadUndoNotice()!.undo();
    expect(state.requests.map(({ action }) => action)).toEqual(["settle", "unsettle"]);
    expect(state.alerts.at(-1)?.title).toBe("Could not un-settle thread");
  });

  it("rechecks the destination permission before undoing", async () => {
    await useThreadListActions().unpinThread(makeThread());
    state.scopes.get(primaryEnvironmentId)!.clear();
    await readThreadUndoNotice()!.undo();
    expect(state.requests.map(({ action }) => action)).toEqual(["unpin"]);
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
    const completed = Promise.withResolvers<void>();
    const onRefreshed = () => completed.resolve();
    state.archiveActionCompleted.add(onRefreshed);
    state.dialogs[0]!.onConfirm();
    await completed.promise;
    state.archiveActionCompleted.delete(onRefreshed);
    await Promise.resolve();
    await Promise.resolve();
    expect(state.followUpPreviews).toEqual([]);
    expect(state.dialogs).toHaveLength(2);
    expect(state.dialogs[1]?.title).toBe("Shared history kept");
    state.dialogs[1]?.onCancel?.();
    expect(state.followUpPreviews).toEqual([]);
    state.dialogs[1]!.onConfirm();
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
