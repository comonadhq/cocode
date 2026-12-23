import type { EnvironmentId } from "@cocode/contracts/baseSchemas";
import type {
  ClaimEpoch,
  DayDreamRunId,
  PassState,
  RoutineSchedule,
  RunPurpose,
  RunState,
  SharedProjectId,
  SourceUnitId,
  SourceUnitManifest,
  WorkScope,
  WorkScopeId,
} from "@cocode/contracts/sharedContext";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";

export const DAY_DREAM_BOUNDS = Object.freeze({
  maxInputBytes: 65_536,
  maxOutputBytes: 16_384,
  timeoutMs: 180_000,
  maxInputsPerRun: 32,
});

export const DAY_DREAM_CONTEXT_BOUNDS = Object.freeze({
  maxRecords: 48,
  maxBytes: 16_384,
});

export const DAY_DREAM_PACE = Object.freeze({
  minBatchGapMs: 60_000,
  maxBatchesPerDay: 60,
  dayMs: 86_400_000,
  windowMs: 7 * 86_400_000,
  poolPageSize: 64,
  skipAttachLimit: 64,
});

export type BatchStarts = {
  readonly count: number;
  readonly firstEpochMs: number;
  readonly lastEpochMs: number;
} | null;

export type PaceDecision =
  | { readonly kind: "open" }
  | { readonly kind: "wait"; readonly untilEpochMs: number };

export const paceGate = (starts: BatchStarts, nowEpochMs: number): PaceDecision => {
  if (starts === null) return { kind: "open" };
  const afterGap = starts.lastEpochMs + DAY_DREAM_PACE.minBatchGapMs;
  const afterCap =
    starts.count < DAY_DREAM_PACE.maxBatchesPerDay
      ? nowEpochMs
      : starts.firstEpochMs + DAY_DREAM_PACE.dayMs;
  const untilEpochMs = Math.max(afterGap, afterCap);
  return untilEpochMs > nowEpochMs ? { kind: "wait", untilEpochMs } : { kind: "open" };
};

export interface BatchLoad {
  readonly inputs: number;
  readonly textBytes: number;
}

export const EMPTY_BATCH_LOAD: BatchLoad = Object.freeze({ inputs: 0, textBytes: 0 });

export const fitsBatch = (load: BatchLoad, capture: BatchLoad): boolean =>
  capture.inputs <= 1 &&
  load.inputs + capture.inputs <= DAY_DREAM_BOUNDS.maxInputsPerRun &&
  load.textBytes + capture.textBytes <= DAY_DREAM_BOUNDS.maxInputBytes;

export interface PoolCandidate {
  readonly sourceUnitId: SourceUnitId;
  readonly byteLength: number;
  readonly workScopeId: WorkScopeId | null;
  readonly workScope: WorkScope | null;
}

const sameView = (left: WorkScope | null, right: WorkScope | null): boolean =>
  left === null || right === null
    ? left === right
    : sameWorkScope(left, right) && left.label === right.label;

export const planBatch = (
  carried: ReadonlyArray<PoolCandidate>,
  page: ReadonlyArray<PoolCandidate>,
): ReadonlyArray<PoolCandidate> => {
  const selected: PoolCandidate[] = [];
  const views = new Map<WorkScopeId, WorkScope | null>();
  let load = EMPTY_BATCH_LOAD;
  for (const candidate of [...carried, ...page]) {
    const capture = { inputs: 1, textBytes: candidate.byteLength };
    if (!fitsBatch(load, capture)) continue;
    if (candidate.workScopeId !== null) {
      const scopeView = views.get(candidate.workScopeId);
      if (scopeView !== undefined && !sameView(scopeView, candidate.workScope)) continue;
      views.set(candidate.workScopeId, candidate.workScope);
    }
    selected.push(candidate);
    load = { inputs: load.inputs + 1, textBytes: load.textBytes + capture.textBytes };
  }
  return selected;
};

export interface HeldInput extends PoolCandidate {
  readonly sharedProjectId: SharedProjectId;
  readonly standing: "eligible" | "deleted" | "suppressed";
}

export interface ReclaimPlan {
  readonly carry: ReadonlyArray<PoolCandidate>;
  readonly release: ReadonlyArray<SourceUnitId>;
  readonly settle: ReadonlyArray<{
    readonly sourceUnitId: SourceUnitId;
    readonly standing: "deleted" | "suppressed";
  }>;
}

export const planReclaim = (
  held: ReadonlyArray<HeldInput>,
  projects: ReadonlySet<SharedProjectId>,
): ReclaimPlan => {
  const carry: PoolCandidate[] = [];
  const release: SourceUnitId[] = [];
  const settle: ReclaimPlan["settle"][number][] = [];
  for (const input of held) {
    switch (input.standing) {
      case "eligible":
        if (projects.has(input.sharedProjectId)) carry.push(input);
        else release.push(input.sourceUnitId);
        break;
      case "deleted":
      case "suppressed":
        settle.push({ sourceUnitId: input.sourceUnitId, standing: input.standing });
        break;
      default: {
        const unhandled: never = input.standing;
        return unhandled;
      }
    }
  }
  return { carry, release, settle };
};

const WORK_SCOPE_IDENTITY = [
  "workScopeId",
  "sharedProjectId",
  "environmentId",
  "threadId",
  "branch",
] as const;

export type WorkScopeIdentity = Pick<WorkScope, (typeof WORK_SCOPE_IDENTITY)[number]>;

export const sameWorkScope = (left: WorkScopeIdentity, right: WorkScopeIdentity): boolean =>
  WORK_SCOPE_IDENTITY.every((key) => left[key] === right[key]);

export const workScopeIdentityOf = (manifest: SourceUnitManifest): WorkScopeIdentity | null => {
  const scope = manifest.workScope;
  if (scope !== undefined)
    return {
      workScopeId: scope.workScopeId,
      sharedProjectId: scope.sharedProjectId,
      environmentId: scope.environmentId,
      threadId: scope.threadId,
      branch: scope.branch,
    };
  if (manifest.workScopeId === undefined) return null;
  return {
    workScopeId: manifest.workScopeId,
    sharedProjectId: manifest.sharedProjectId,
    environmentId: manifest.origin.environmentId,
    threadId: manifest.origin._tag === "capture" ? manifest.origin.threadId : null,
    branch: null,
  };
};

interface ScheduledSlot {
  readonly dueKey: string;
  readonly atEpochMs: number;
}

const slotOfDay = (
  schedule: RoutineSchedule,
  nowEpochMs: number,
  dayOffset: number,
): ScheduledSlot | null => {
  const now = DateTime.makeZoned(nowEpochMs, { timeZone: schedule.timeZone });
  const [hour, minute] = schedule.localTime.split(":").map(Number);
  if (Option.isNone(now) || hour === undefined || minute === undefined) return null;
  const today = DateTime.toParts(now.value);
  const day = DateTime.toPartsUtc(
    DateTime.makeUnsafe(Date.UTC(today.year, today.month - 1, today.day + dayOffset)),
  );
  const slot = DateTime.makeZoned(
    { year: day.year, month: day.month, day: day.day, hour, minute, second: 0, millisecond: 0 },
    { timeZone: schedule.timeZone, adjustForTimeZone: true, disambiguation: "compatible" },
  );
  if (Option.isNone(slot)) return null;
  return {
    dueKey: `${schedule.timeZone}:${String(day.year).padStart(4, "0")}-${String(day.month).padStart(2, "0")}-${String(day.day).padStart(2, "0")}`,
    atEpochMs: DateTime.toEpochMillis(slot.value),
  };
};

export const nightKeyAt = (schedule: RoutineSchedule, nowEpochMs: number): string | null => {
  const today = slotOfDay(schedule, nowEpochMs, 0);
  if (today === null) return null;
  return nowEpochMs >= today.atEpochMs
    ? today.dueKey
    : (slotOfDay(schedule, nowEpochMs, -1)?.dueKey ?? null);
};

export const witnessAtTurnOn = (schedule: RoutineSchedule, nowEpochMs: number): string | null => {
  const today = slotOfDay(schedule, nowEpochMs, 0);
  return today !== null && nowEpochMs >= today.atEpochMs ? today.dueKey : null;
};

/** A batch advances its pass when any selected input settled terminally; cancelled inputs remain eligible and do not count as progress. */
export const batchAdvancedPass = (outcomes: {
  readonly processed: number;
  readonly failed?: number;
  readonly ineligible?: number;
  readonly cancelled?: number;
}): boolean => outcomes.processed + (outcomes.failed ?? 0) + (outcomes.ineligible ?? 0) > 0;

export type PassEvent =
  | {
      readonly kind: "batch-published";
      readonly processed: number;
      readonly failed?: number;
      readonly ineligible?: number;
      readonly cancelled?: number;
    }
  | { readonly kind: "pool-empty" }
  | { readonly kind: "next-night" }
  | { readonly kind: "routine-disabled" };

const passEndAfter = (event: PassEvent): PassState | null => {
  switch (event.kind) {
    case "batch-published":
      return batchAdvancedPass(event) ? null : { _tag: "stopped", reason: "no-progress" };
    case "pool-empty":
      return { _tag: "done" };
    case "next-night":
      return { _tag: "stopped", reason: "replaced" };
    case "routine-disabled":
      return { _tag: "cancelled" };
    default: {
      const unhandled: never = event;
      return unhandled;
    }
  }
};

export const nextPassState = (state: PassState, event: PassEvent): PassState => {
  switch (state._tag) {
    case "running":
      return passEndAfter(event) ?? state;
    case "done":
    case "stopped":
    case "cancelled":
      return state;
    default: {
      const unhandled: never = state;
      return unhandled;
    }
  }
};

export type DueDecision =
  | { readonly kind: "due"; readonly dueKey: string; readonly dueAtEpochMs: number }
  | { readonly kind: "not-due"; readonly nextDueAtEpochMs: number }
  | { readonly kind: "unavailable"; readonly reason: "invalid-time" };

export const nightlyDue = (
  schedule: RoutineSchedule,
  input: { readonly nowEpochMs: number; readonly lastDueKey: string | null },
): DueDecision => {
  const today = slotOfDay(schedule, input.nowEpochMs, 0);
  if (today === null) return { kind: "unavailable", reason: "invalid-time" };
  if (input.lastDueKey !== today.dueKey) {
    return input.nowEpochMs >= today.atEpochMs
      ? { kind: "due", dueKey: today.dueKey, dueAtEpochMs: today.atEpochMs }
      : { kind: "not-due", nextDueAtEpochMs: today.atEpochMs };
  }
  const tomorrow = slotOfDay(schedule, input.nowEpochMs, 1);
  return tomorrow === null
    ? { kind: "unavailable", reason: "invalid-time" }
    : { kind: "not-due", nextDueAtEpochMs: tomorrow.atEpochMs };
};

export type FenceDecision =
  | { readonly kind: "allowed" }
  | {
      readonly kind: "fenced";
      readonly reason:
        | "not-claimed"
        | "reassigned"
        | "expired"
        | "routine-disabled"
        | "cancelled"
        | "invalid-clock";
    };

export const fencePublication = (
  run: { readonly state: RunState; readonly routineEnabled: boolean },
  attempt: { readonly environmentId: EnvironmentId; readonly claimEpoch: ClaimEpoch },
  relayNowEpochMs: number,
): FenceDecision => {
  if (run.state._tag === "cancelled") return { kind: "fenced", reason: "cancelled" };
  if (!run.routineEnabled) return { kind: "fenced", reason: "routine-disabled" };
  switch (run.state._tag) {
    case "pending":
    case "published":
      return { kind: "fenced", reason: "not-claimed" };
    case "claimed": {
      if (
        run.state.environmentId !== attempt.environmentId ||
        run.state.claimEpoch !== attempt.claimEpoch
      ) {
        return { kind: "fenced", reason: "reassigned" };
      }
      const expiry = Date.parse(run.state.leaseExpiresAt);
      if (!Number.isFinite(relayNowEpochMs) || !Number.isFinite(expiry))
        return { kind: "fenced", reason: "invalid-clock" };
      return relayNowEpochMs < expiry ? { kind: "allowed" } : { kind: "fenced", reason: "expired" };
    }
    default: {
      const unhandled: never = run.state;
      return unhandled;
    }
  }
};

export interface ActiveRunView {
  readonly runId: DayDreamRunId;
  readonly purpose: RunPurpose;
  readonly state: RunState;
  readonly inputs: ReadonlySet<SourceUnitId>;
}

export type RunRequestPlan =
  | {
      readonly kind: "join";
      readonly runId: DayDreamRunId;
      readonly followUpInputs: ReadonlyArray<SourceUnitId> | null;
    }
  | { readonly kind: "start" };

export const joinOrStart = (
  active: ReadonlyArray<ActiveRunView>,
  request: { readonly purpose: RunPurpose; readonly inputs?: ReadonlySet<SourceUnitId> },
): RunRequestPlan => {
  const open = active
    .filter((run) => {
      if (run.purpose !== request.purpose) return false;
      switch (run.state._tag) {
        case "pending":
        case "claimed":
          return true;
        case "published":
        case "cancelled":
          return false;
        default: {
          const unhandled: never = run.state;
          return unhandled;
        }
      }
    })
    .sort((left, right) => (left.runId < right.runId ? -1 : left.runId > right.runId ? 1 : 0));
  const current = open[0];
  if (current === undefined) return { kind: "start" };
  return {
    kind: "join",
    runId: current.runId,
    followUpInputs:
      request.inputs === undefined
        ? null
        : [...request.inputs].filter((input) => !current.inputs.has(input)).sort(),
  };
};
