import type { EnvironmentId } from "@cocode/contracts";
import type {
  ClaimEpoch,
  DayDreamRunId,
  RoutineSchedule,
  RunPurpose,
  RunState,
  SourceUnitId,
} from "@cocode/contracts/sharedContext";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";

export const DAY_DREAM_BOUNDS = Object.freeze({
  maxInputBytes: 65_536,
  maxOutputBytes: 16_384,
  timeoutMs: 180_000,
  maxInputsPerRun: 32,
});

export type DueDecision =
  | { readonly kind: "due"; readonly dueKey: string; readonly dueAtEpochMs: number }
  | { readonly kind: "not-due"; readonly nextDueAtEpochMs: number }
  | { readonly kind: "unavailable"; readonly reason: "invalid-time" };

export const nightlyDue = (
  schedule: RoutineSchedule,
  input: { readonly nowEpochMs: number; readonly lastDueKey: string | null },
): DueDecision => {
  const now = DateTime.makeZoned(input.nowEpochMs, { timeZone: schedule.timeZone });
  const [hour, minute] = schedule.localTime.split(":").map(Number);
  if (Option.isNone(now) || hour === undefined || minute === undefined) {
    return { kind: "unavailable", reason: "invalid-time" };
  }
  const parts = DateTime.toParts(now.value);
  const atLocalTime = (day: number) =>
    DateTime.makeZoned(
      {
        year: parts.year,
        month: parts.month,
        day,
        hour,
        minute,
        second: 0,
        millisecond: 0,
      },
      { timeZone: schedule.timeZone, adjustForTimeZone: true, disambiguation: "compatible" },
    );
  const today = atLocalTime(parts.day);
  if (Option.isNone(today)) return { kind: "unavailable", reason: "invalid-time" };
  const dueKey = `${schedule.timeZone}:${String(parts.year).padStart(4, "0")}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")}`;
  if (input.lastDueKey !== dueKey) {
    const dueAt = DateTime.toEpochMillis(today.value);
    return input.nowEpochMs >= dueAt
      ? { kind: "due", dueKey, dueAtEpochMs: dueAt }
      : { kind: "not-due", nextDueAtEpochMs: dueAt };
  }
  const tomorrow = atLocalTime(parts.day + 1);
  return Option.isSome(tomorrow)
    ? { kind: "not-due", nextDueAtEpochMs: DateTime.toEpochMillis(tomorrow.value) }
    : { kind: "unavailable", reason: "invalid-time" };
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
