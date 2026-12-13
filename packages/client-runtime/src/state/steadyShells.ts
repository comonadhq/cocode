// @effect-diagnostics globalTimers:off - The release timer runs in web and native clients, outside an Effect runtime.
import type {
  EnvironmentId,
  OrchestrationV2ShellSnapshot,
  ServerConfig,
  ThreadId,
} from "@cocode/contracts";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";

import { AVAILABLE_CONNECTION_STATE, type SupervisorConnectionState } from "../connection/model.ts";
import { type EnvironmentCatalogState, enabledEnvironmentIds } from "./connections.ts";
import { shellRuntime, threadRuntimeIsActive } from "./models.ts";
import { sameData } from "./sameData.ts";
import type { EnvironmentShellState, EnvironmentShellStatus } from "./shell.ts";
import { pendingSubagentRequestsByThread, sameQuietThread } from "./threadShell.ts";

const STEADY_SHELL_RELEASE_WINDOW_MS = 3_000;
const STEADY_SHELL_TRAILING_WINDOW_MS = 5_000;
export const SYNCING_SHOW_DELAY_MS = 180;

export interface SteadyShellInput {
  readonly environmentId: EnvironmentId;
  readonly snapshot: OrchestrationV2ShellSnapshot | null;
  /**
   * The snapshot's server sequence. It moves with new server data and with nothing else, and
   * it comes from the snapshot itself: a second atom could be one update behind the rows.
   */
  readonly serverSequence: number | null;
  readonly status: EnvironmentShellStatus;
  /** The shell state's generation: it grows with each server snapshot. */
  readonly generation: number;
  /**
   * The connection is opening or open, on any attempt, so fresh rows can come soon. Not while
   * a retry waits out its delay, the device is offline, or the host has not approved it.
   */
  readonly active: boolean;
  /** While a retry waits out its delay: when it connects again. Null otherwise. */
  readonly retryAt: number | null;
  /** How many times the user moved or removed a row of this environment. */
  readonly rowActions: number;
  /** The supervisor's `confirmedResumes`: it grows when the socket answers a resume probe. */
  readonly confirmedResumes: number;
}

/** Signals from outside the shells that decide when rows show. */
export interface SteadyShellSignals {
  /** Changes each time the app comes back from the background. */
  readonly foreground: number;
  /** Changes each time the user asks for the latest rows. */
  readonly requests: number;
  /** A list shows the rows. While none does, the rows show as they come. */
  readonly onScreen: boolean;
}

const NO_ENVIRONMENTS: ReadonlySet<EnvironmentId> = new Set();

const DEFAULT_SIGNALS: SteadyShellSignals = { foreground: 0, requests: 0, onScreen: true };

type SteadyShellMode = "following" | "waiting" | "parked";

type ThreadShell = OrchestrationV2ShellSnapshot["threads"][number];

interface HeldRows {
  readonly threads: ReadonlyMap<ThreadId, HeldRow>;
  readonly source: OrchestrationV2ShellSnapshot;
}

interface HeldRow {
  readonly shown: ThreadShell | null;
  readonly live: ThreadShell;
}

interface SteadyShell {
  readonly shown: OrchestrationV2ShellSnapshot | null;
  readonly shownSequence: number | null;
  readonly shownGeneration: number;
  readonly held: HeldRows | null;
  readonly mode: SteadyShellMode;
  readonly caughtUp: boolean;
  readonly unconfirmed: boolean;
  readonly rowActions: number;
  readonly confirmedResumes: number;
}

export interface SteadyShellsState {
  readonly shells: ReadonlyMap<EnvironmentId, SteadyShell>;
  /** When waiting rows show at the latest; null while none wait. */
  readonly releaseAt: number | null;
  /** When the rows of environments that missed the last update show at the latest. */
  readonly trailingAt: number | null;
  readonly foreground: number;
  readonly requests: number;
}

export const EMPTY_STEADY_SHELLS_STATE: SteadyShellsState = {
  shells: new Map(),
  releaseAt: null,
  trailingAt: null,
  foreground: 0,
  requests: 0,
};

function catchingUp(input: SteadyShellInput, deadline: number): boolean {
  return input.active || (input.retryAt !== null && input.retryAt <= deadline);
}

function sameShell(a: SteadyShell, b: SteadyShell): boolean {
  return (
    a.shown === b.shown &&
    a.shownSequence === b.shownSequence &&
    a.shownGeneration === b.shownGeneration &&
    a.held === b.held &&
    a.mode === b.mode &&
    a.caughtUp === b.caughtUp &&
    a.unconfirmed === b.unconfirmed &&
    a.rowActions === b.rowActions &&
    a.confirmedResumes === b.confirmedResumes
  );
}

interface ShellView {
  readonly shown: OrchestrationV2ShellSnapshot | null;
  readonly held: HeldRows | null;
}

function asksUser(shown: ThreadShell | undefined, live: ThreadShell): boolean {
  return (
    live.pendingRuntimeRequest !== null ||
    (shown !== undefined && shown.pendingRuntimeRequest !== null)
  );
}

function holdChangedRows(
  shown: OrchestrationV2ShellSnapshot | null,
  live: OrchestrationV2ShellSnapshot | null,
): ShellView {
  if (shown === null || live === null) return { shown: live, held: null };
  const before = new Map(shown.threads.map((thread) => [thread.id, thread]));
  const threads = new Map<ThreadId, HeldRow>();
  for (const thread of live.threads) {
    const previous = before.get(thread.id);
    if (
      previous === thread ||
      asksUser(previous, thread) ||
      (previous !== undefined &&
        sameQuietThread(previous, thread, threadRuntimeIsActive(shellRuntime(thread))))
    ) {
      continue;
    }
    threads.set(thread.id, { shown: previous ?? null, live: thread });
  }
  return showHeldRows(threads, live);
}

const urgentRowsShown = new WeakMap<
  OrchestrationV2ShellSnapshot,
  OrchestrationV2ShellSnapshot | null
>();

function showUrgentRows(
  shown: OrchestrationV2ShellSnapshot | null,
  live: OrchestrationV2ShellSnapshot | null,
): OrchestrationV2ShellSnapshot | null {
  if (shown === null || live === null || urgentRowsShown.get(live) === shown) return shown;
  const before = new Map(shown.threads.map((thread) => [thread.id, thread]));
  let kept = 0;
  let urgent = false;
  for (const thread of live.threads) {
    const previous = before.get(thread.id);
    if (previous !== undefined) kept += 1;
    urgent ||=
      previous !== thread &&
      asksUser(previous, thread) &&
      (previous === undefined || !sameData(previous, thread));
  }
  const next = urgent || kept < shown.threads.length ? holdChangedRows(shown, live).shown : shown;
  urgentRowsShown.set(live, next);
  return next;
}

function showHeldRows(
  held: ReadonlyMap<ThreadId, HeldRow>,
  live: OrchestrationV2ShellSnapshot | null,
): ShellView {
  if (live === null) return { shown: live, held: null };
  const threads = new Map<ThreadId, HeldRow>();
  const rows: Array<ThreadShell> = [];
  let rolledUp: ReadonlyMap<ThreadId, unknown> | undefined;
  for (const thread of live.threads) {
    const hold = held.get(thread.id);
    if (
      hold === undefined ||
      (hold.live !== thread && !sameData(hold.live, thread)) ||
      (hold.shown === null &&
        (rolledUp ??= pendingSubagentRequestsByThread(live.threads)).has(thread.id))
    ) {
      rows.push(thread);
      continue;
    }
    threads.set(thread.id, hold.live === thread ? hold : { shown: hold.shown, live: thread });
    if (hold.shown !== null) rows.push(hold.shown);
  }
  return threads.size === 0
    ? { shown: live, held: null }
    : { shown: { ...live, threads: rows }, held: { threads, source: live } };
}

/**
 * Decides which snapshot of each environment a list shows. After a resume or reconnect, rows
 * show in one update once no catching-up environment owes rows or the window ends, the rest in
 * a trailing update, and complete requests and removals at once. A socket read live at a resume
 * owes rows until it answers its probe or its replacement synchronizes. Returns `previous` if same.
 */
export function stepSteadyShells(
  previous: SteadyShellsState,
  inputs: ReadonlyArray<SteadyShellInput>,
  now: number,
  signals: SteadyShellSignals = DEFAULT_SIGNALS,
): SteadyShellsState {
  const resumed = signals.foreground !== previous.foreground;
  const requested = signals.requests !== previous.requests;
  const releaseBy = (resumed ? null : previous.releaseAt) ?? now + STEADY_SHELL_RELEASE_WINDOW_MS;
  const trailingBy = resumed ? null : previous.trailingAt;
  const shells = new Map<EnvironmentId, SteadyShell>();
  const put = (environmentId: EnvironmentId, next: SteadyShell) => {
    const current = previous.shells.get(environmentId);
    shells.set(environmentId, current !== undefined && sameShell(current, next) ? current : next);
  };
  const show = (
    input: SteadyShellInput,
    rest: Omit<
      SteadyShell,
      "shown" | "shownSequence" | "shownGeneration" | "held" | "confirmedResumes"
    >,
    view: ShellView = { shown: input.snapshot, held: null },
  ): SteadyShell => ({
    ...view,
    shownSequence: input.serverSequence,
    shownGeneration: input.generation,
    confirmedResumes: input.confirmedResumes,
    ...rest,
  });
  const ready = new Set<EnvironmentId>();
  const held = new Set<EnvironmentId>();
  let waitingRows = false;
  let owed = false;
  let trailingOwed = false;

  for (const input of inputs) {
    const current = previous.shells.get(input.environmentId);
    if (current === undefined) {
      const mode = input.status === "live" ? "following" : "waiting";
      owed ||= mode === "waiting" && catchingUp(input, releaseBy);
      put(
        input.environmentId,
        show(input, { mode, caughtUp: false, unconfirmed: false, rowActions: input.rowActions }),
      );
      continue;
    }
    const newSnapshot = input.generation > current.shownGeneration;
    const unconfirmed =
      input.status === "live" &&
      input.confirmedResumes === current.confirmedResumes &&
      (resumed ? input.active : current.unconfirmed);
    const live = input.status === "live" && !unconfirmed;
    const caughtUp = input.status === "synchronizing" && (current.caughtUp || newSnapshot);
    const isReady = live || caughtUp;
    const complete = input.status !== "synchronizing" || caughtUp;
    const local =
      current.shown === null || (input.serverSequence === current.shownSequence && !newSnapshot);
    let mode: SteadyShellMode = resumed ? "waiting" : current.mode;
    if (mode === "following" && !isReady) mode = "waiting";
    const late = mode === "parked" && live;
    if (late) mode = "following";
    const userActed = input.rowActions !== current.rowActions;
    const rowActions = live ? input.rowActions : current.rowActions;

    let next: SteadyShell;
    if (userActed) {
      if (live) mode = "following";
      next = show(input, { mode, caughtUp, unconfirmed, rowActions });
    } else if (late && !local && signals.onScreen) {
      next = show(
        input,
        { mode, caughtUp, unconfirmed, rowActions },
        holdChangedRows(current.shown, input.snapshot),
      );
    } else if (local || (mode === "following" && live)) {
      const view =
        current.held === null || !signals.onScreen
          ? undefined
          : current.held.source === input.snapshot
            ? { shown: current.shown, held: current.held }
            : showHeldRows(current.held.threads, input.snapshot);
      next = show(input, { mode, caughtUp, unconfirmed, rowActions }, view);
      waitingRows ||= mode === "waiting" && next.held !== null;
    } else if (!signals.onScreen && complete) {
      mode = isReady ? "following" : "waiting";
      next = show(input, { mode, caughtUp, unconfirmed, rowActions });
    } else {
      held.add(input.environmentId);
      waitingRows ||= mode === "waiting" && complete;
      next = {
        ...current,
        shown: complete ? showUrgentRows(current.shown, input.snapshot) : current.shown,
        mode,
        caughtUp,
        unconfirmed,
        confirmedResumes: input.confirmedResumes,
      };
    }
    if (isReady) ready.add(input.environmentId);
    owed ||= mode === "waiting" && !isReady && catchingUp(input, releaseBy);
    trailingOwed ||=
      mode === "parked" && !isReady && trailingBy !== null && catchingUp(input, trailingBy);
    put(input.environmentId, next);
  }

  let releaseAt = waitingRows ? releaseBy : null;
  let trailingAt = trailingBy;
  const final = requested || (trailingBy !== null && (!trailingOwed || now >= trailingBy));
  if (final || (waitingRows && (!owed || now >= releaseBy))) {
    releaseAt = null;
    trailingAt = null;
    for (const input of inputs) {
      const shell = shells.get(input.environmentId);
      if (shell === undefined) continue;
      const rowActions = input.status === "live" ? input.rowActions : shell.rowActions;
      if (shell.mode === "following") {
        if (shell.held !== null && input.status === "live") {
          const { mode, caughtUp, unconfirmed } = shell;
          put(input.environmentId, show(input, { mode, caughtUp, unconfirmed, rowActions }));
        }
        continue;
      }
      const isReady = ready.has(input.environmentId);
      const mode: SteadyShellMode = isReady ? "following" : final ? "waiting" : "parked";
      if (mode === "parked") trailingAt = trailingBy ?? now + STEADY_SHELL_TRAILING_WINDOW_MS;
      const rest = { mode, caughtUp: shell.caughtUp, unconfirmed: shell.unconfirmed };
      const complete = isReady || input.status !== "synchronizing";
      put(
        input.environmentId,
        (held.has(input.environmentId) || shell.held !== null) && complete
          ? show(input, { ...rest, rowActions })
          : { ...shell, ...rest },
      );
    }
  }

  const unchanged =
    releaseAt === previous.releaseAt &&
    trailingAt === previous.trailingAt &&
    signals.foreground === previous.foreground &&
    signals.requests === previous.requests &&
    shells.size === previous.shells.size &&
    [...shells].every(([environmentId, shell]) => previous.shells.get(environmentId) === shell);
  return unchanged
    ? previous
    : {
        shells,
        releaseAt,
        trailingAt,
        foreground: signals.foreground,
        requests: signals.requests,
      };
}

function activeConnection(connection: SupervisorConnectionState, alwaysOn: boolean): boolean {
  if (connection === AVAILABLE_CONNECTION_STATE) return alwaysOn;
  if (connection.lastFailure?.reason === "approval-pending") return false;
  return connection.phase === "connected" || (connection.phase === "connecting" && alwaysOn);
}

function checkingIn(connection: SupervisorConnectionState): boolean {
  return (
    connection.phase === "connected" ||
    (connection.phase === "connecting" &&
      connection.attempt <= 1 &&
      connection.lastFailure?.reason !== "approval-pending")
  );
}

function refreshing(connection: SupervisorConnectionState): boolean {
  return (
    connection.phase === "connected" ||
    ((connection.phase === "connecting" || connection.phase === "backoff") &&
      connection.lastFailure?.reason !== "approval-pending")
  );
}

function retryingAt(connection: SupervisorConnectionState): number | null {
  return connection.phase === "backoff" && connection.lastFailure?.reason !== "approval-pending"
    ? connection.retryAt
    : null;
}

/**
 * Snapshots for lists that arrange threads across environments; see `stepSteadyShells`.
 * Point reads (a thread's own shell, route checks) keep the live snapshot, where a row
 * that the server just sent must not look missing.
 */
export function createSteadyShellAtoms<E>(input: {
  readonly catalogValueAtom: Atom.Atom<EnvironmentCatalogState>;
  readonly snapshotAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<OrchestrationV2ShellSnapshot | null>;
  readonly shellStateAtom: (environmentId: EnvironmentId) => Atom.Atom<EnvironmentShellState>;
  readonly rowActionsAtom: (environmentId: EnvironmentId) => Atom.Atom<number>;
  readonly connectionStateAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<AsyncResult.AsyncResult<SupervisorConnectionState, E>>;
  readonly serverConfigValueAtom: (environmentId: EnvironmentId) => Atom.Atom<ServerConfig | null>;
  /** Counts returns of the app from the background. Without it, there are none. */
  readonly foregroundAtom?: Atom.Atom<number>;
  /** Whether a list shows the rows. Without it, one always does. */
  readonly onScreenAtom?: Atom.Atom<boolean>;
}) {
  const connectionAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) =>
      AsyncResult.getOrElse(
        get(input.connectionStateAtom(environmentId)),
        () => AVAILABLE_CONNECTION_STATE,
      ),
    ),
  );
  const alwaysOnAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => get(input.serverConfigValueAtom(environmentId))?.environment.alwaysOn),
  );
  const now = () => {
    // @effect-diagnostics-next-line globalDate:off - The release window is wall-clock time.
    return Date.now();
  };
  const latestRequestsAtom = Atom.make(0).pipe(
    Atom.keepAlive,
    Atom.withLabel("steady-shells-latest-requests"),
  );
  let state = EMPTY_STEADY_SHELLS_STATE;
  const stateAtom = Atom.make((get) => {
    const inputs: Array<SteadyShellInput> = [];
    for (const environmentId of enabledEnvironmentIds(get(input.catalogValueAtom))) {
      const snapshot = get(input.snapshotAtom(environmentId));
      const shell = get(input.shellStateAtom(environmentId));
      const connection = get(connectionAtom(environmentId));
      const alwaysOn = get(alwaysOnAtom(environmentId)) !== false;
      inputs.push({
        environmentId,
        snapshot,
        serverSequence: snapshot?.snapshotSequence ?? null,
        status: shell.status,
        generation: shell.generation,
        active: activeConnection(connection, alwaysOn),
        retryAt: alwaysOn ? retryingAt(connection) : null,
        rowActions: get(input.rowActionsAtom(environmentId)),
        confirmedResumes: connection.confirmedResumes ?? 0,
      });
    }
    state = stepSteadyShells(state, inputs, now(), {
      foreground: input.foregroundAtom === undefined ? 0 : get(input.foregroundAtom),
      requests: get(latestRequestsAtom),
      onScreen: input.onScreenAtom === undefined ? true : get(input.onScreenAtom),
    });
    const wakeAt = Math.min(state.releaseAt ?? Infinity, state.trailingAt ?? Infinity);
    if (wakeAt !== Infinity) {
      const timer = setTimeout(() => get.refreshSelf(), Math.max(0, wakeAt - now()));
      get.addFinalizer(() => clearTimeout(timer));
    }
    return state;
  }).pipe(Atom.withLabel("steady-shells"));

  const snapshotAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make(
      (get): OrchestrationV2ShellSnapshot | null =>
        get(stateAtom).shells.get(environmentId)?.shown ?? null,
    ).pipe(Atom.withLabel(`steady-shell-snapshot:${environmentId}`)),
  );

  const holdingEnvironmentIdsAtom = Atom.make((get): ReadonlySet<EnvironmentId> => {
    const { shells } = get(stateAtom);
    const held = new Set<EnvironmentId>();
    for (const id of enabledEnvironmentIds(get(input.catalogValueAtom))) {
      if (shells.get(id)?.shown !== get(input.snapshotAtom(id))) held.add(id);
    }
    const previous = Option.getOrNull(get.self<ReadonlySet<EnvironmentId>>());
    return previous !== null &&
      previous.size === held.size &&
      [...held].every((id) => previous.has(id))
      ? previous
      : held;
  }).pipe(Atom.withLabel("steady-shells-holding-environments"));

  const checkingInAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => checkingIn(get(connectionAtom(environmentId)))),
  );
  const staleRows = (get: Atom.AtomContext, environmentId: EnvironmentId): boolean => {
    const shell = get(stateAtom).shells.get(environmentId);
    if (shell === undefined || shell.shown === null) return false;
    const { status, error } = get(input.shellStateAtom(environmentId));
    return (
      (status === "cached" && Option.isNone(error)) ||
      shell.unconfirmed ||
      (status === "synchronizing" && !shell.caughtUp) ||
      shell.shown !== get(input.snapshotAtom(environmentId))
    );
  };
  const delayedEnvironmentIdsAtom = (
    label: string,
    matches: (get: Atom.AtomContext, environmentId: EnvironmentId) => boolean,
  ) => {
    const since = new Map<EnvironmentId, number>();
    return Atom.make((get): ReadonlySet<EnvironmentId> => {
      const at = now();
      const matched = new Set<EnvironmentId>();
      const ids = new Set<EnvironmentId>();
      let wakeAt = Infinity;
      for (const environmentId of enabledEnvironmentIds(get(input.catalogValueAtom))) {
        if (!matches(get, environmentId)) continue;
        matched.add(environmentId);
        const start = since.get(environmentId) ?? at;
        since.set(environmentId, start);
        const showAt = start + SYNCING_SHOW_DELAY_MS;
        if (at >= showAt) ids.add(environmentId);
        else wakeAt = Math.min(wakeAt, showAt);
      }
      for (const environmentId of since.keys()) {
        if (!matched.has(environmentId)) since.delete(environmentId);
      }
      if (wakeAt !== Infinity) {
        const timer = setTimeout(() => get.refreshSelf(), wakeAt - at);
        get.addFinalizer(() => clearTimeout(timer));
      }
      if (ids.size === 0) return NO_ENVIRONMENTS;
      const previous = Option.getOrNull(get.self<ReadonlySet<EnvironmentId>>());
      return previous !== null &&
        previous.size === ids.size &&
        [...ids].every((id) => previous.has(id))
        ? previous
        : ids;
    }).pipe(Atom.withLabel(label));
  };

  const staleRowEnvironmentIdsAtom = delayedEnvironmentIdsAtom(
    "steady-shells-stale-row-environments",
    (get, environmentId) =>
      refreshing(get(connectionAtom(environmentId))) && staleRows(get, environmentId),
  );
  const syncingEnvironmentIdsAtom = delayedEnvironmentIdsAtom(
    "steady-shells-syncing-environments",
    (get, environmentId) => get(checkingInAtom(environmentId)) && staleRows(get, environmentId),
  );

  const unconfirmedAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make(
      (get) =>
        get(stateAtom).shells.get(environmentId)?.unconfirmed === true &&
        get(checkingInAtom(environmentId)),
    ).pipe(Atom.withLabel(`steady-shells-unconfirmed:${environmentId}`)),
  );

  return {
    /** The snapshot a thread list shows for an environment. */
    snapshotAtom,
    holdingEnvironmentIdsAtom,
    /** Add one to show every environment's latest rows now, for an action that plans from them. */
    latestRequestsAtom,
    staleRowEnvironmentIdsAtom,
    syncingEnvironmentIdsAtom,
    unconfirmedAtom,
  };
}
