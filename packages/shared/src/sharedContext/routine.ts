import type { EnvironmentId, ProviderDriverKind } from "@cocode/contracts";
import { DistillRestriction } from "@cocode/contracts/sharedContext";
import type {
  ClaimEpoch,
  ContentDigest,
  DayDreamRunId,
  DistillBounds,
  DistillProfile,
  RoutineSchedule,
  RunPurpose,
  RunState,
  SourceUnitId,
} from "@cocode/contracts/sharedContext";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";

export const REQUIRED_DISTILL_RESTRICTIONS: ReadonlyArray<DistillRestriction> =
  DistillRestriction.literals;

export const DEFAULT_DISTILL_BOUNDS = Object.freeze({
  maxInputBytes: 65_536,
  maxOutputBytes: 16_384,
  timeoutMs: 120_000,
  maxParallel: 1,
  maxInputsPerRun: 32,
} satisfies DistillBounds);

const distillBoundKeys = [
  "maxInputBytes",
  "maxOutputBytes",
  "timeoutMs",
  "maxParallel",
  "maxInputsPerRun",
] as const;

export type DueDecision =
  | { readonly kind: "due"; readonly dueKey: string }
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
      ? { kind: "due", dueKey }
      : { kind: "not-due", nextDueAtEpochMs: dueAt };
  }
  const tomorrow = atLocalTime(parts.day + 1);
  return Option.isSome(tomorrow)
    ? { kind: "not-due", nextDueAtEpochMs: DateTime.toEpochMillis(tomorrow.value) }
    : { kind: "unavailable", reason: "invalid-time" };
};

export type ProfileIneligibility =
  | { readonly kind: "no-profile" }
  | { readonly kind: "unqualified" }
  | { readonly kind: "driver-mismatch" }
  | { readonly kind: "model-unavailable"; readonly model: string }
  | { readonly kind: "restriction-unenforced"; readonly restriction: DistillRestriction }
  | { readonly kind: "bound-unenforced"; readonly bound: keyof DistillBounds }
  | { readonly kind: "bound-exceeds-driver"; readonly bound: keyof DistillBounds };

export interface TrustedDistillQualification {
  readonly catalogEntry: string;
  readonly evidenceDigest: ContentDigest;
  readonly driver: ProviderDriverKind;
  readonly model: string;
  readonly bounds: DistillBounds;
  readonly evidenceKind: "qualification-run" | "synthetic-test";
}

export interface DriverDistillOffer {
  readonly driver: ProviderDriverKind;
  readonly availableModels: ReadonlySet<string>;
  readonly enforced: ReadonlySet<DistillRestriction>;
  readonly maxInputBytes: number;
  readonly maxOutputBytes?: number;
  readonly timeoutMs?: number;
  readonly maxParallel?: number;
  readonly maxInputsPerRun?: number;
  readonly trustedQualifications?: ReadonlyArray<TrustedDistillQualification>;
  readonly executionContext?: "production" | "test";
}

export type ProfileCheck =
  | { readonly kind: "eligible"; readonly bounds: DistillBounds }
  | {
      readonly kind: "ineligible";
      readonly reasons: readonly [ProfileIneligibility, ...ProfileIneligibility[]];
    };

export const checkProfile = (
  profile: DistillProfile | null,
  offer: DriverDistillOffer,
): ProfileCheck => {
  if (profile === null) return { kind: "ineligible", reasons: [{ kind: "no-profile" }] };
  const qualification = profile.qualification;
  const reasons: ProfileIneligibility[] = [];
  const qualified =
    qualification !== null &&
    offer.trustedQualifications?.some(
      (entry) =>
        entry.catalogEntry === qualification.catalogEntry &&
        entry.evidenceDigest === qualification.evidenceDigest &&
        entry.driver === profile.driver &&
        entry.model === profile.model &&
        distillBoundKeys.every((bound) => entry.bounds[bound] === profile.bounds[bound]) &&
        (offer.executionContext === "test" ||
          (entry.evidenceKind === "qualification-run" &&
            !/(?:^|[:/_.-])(?:test|fixture|synthetic)(?:$|[:/_.-])/i.test(entry.catalogEntry))),
    );
  if (!qualified) reasons.push({ kind: "unqualified" });
  if (profile.driver !== offer.driver) reasons.push({ kind: "driver-mismatch" });
  if (!offer.availableModels.has(profile.model))
    reasons.push({ kind: "model-unavailable", model: profile.model });
  for (const restriction of REQUIRED_DISTILL_RESTRICTIONS) {
    if (!offer.enforced.has(restriction))
      reasons.push({ kind: "restriction-unenforced", restriction });
  }
  for (const bound of distillBoundKeys) {
    const limit = offer[bound];
    if (limit === undefined || !Number.isSafeInteger(limit) || limit <= 0) {
      reasons.push({ kind: "bound-unenforced", bound });
    } else if (profile.bounds[bound] > limit) {
      reasons.push({ kind: "bound-exceeds-driver", bound });
    }
  }
  const [first, ...rest] = reasons;
  return first === undefined
    ? { kind: "eligible", bounds: profile.bounds }
    : { kind: "ineligible", reasons: [first, ...rest] };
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
