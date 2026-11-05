import type { EnvironmentId, ProviderDriverKind } from "@cocode/contracts";
import { DistillRestriction } from "@cocode/contracts/sharedContext";
import type {
  ClaimEpoch,
  DayDreamRunId,
  DistillBounds,
  DistillProfile,
  RoutineSchedule,
  RunPurpose,
  RunState,
  SourceUnitId,
} from "@cocode/contracts/sharedContext";

import { notImplemented } from "./sketchTodo.ts";

export const REQUIRED_DISTILL_RESTRICTIONS: ReadonlyArray<DistillRestriction> =
  DistillRestriction.literals;

export type DueDecision =
  | { readonly kind: "due"; readonly dueKey: string }
  | { readonly kind: "not-due"; readonly nextDueAtEpochMs: number };

export const nightlyDue = (
  _schedule: RoutineSchedule,
  _input: { readonly nowEpochMs: number; readonly lastDueKey: string | null },
): DueDecision => notImplemented("nightlyDue");

export type ProfileIneligibility =
  | { readonly kind: "no-profile" }
  | { readonly kind: "unqualified" }
  | { readonly kind: "driver-mismatch" }
  | { readonly kind: "model-unavailable"; readonly model: string }
  | { readonly kind: "restriction-unenforced"; readonly restriction: DistillRestriction }
  | { readonly kind: "bound-exceeds-driver"; readonly bound: keyof DistillBounds };

export interface DriverDistillOffer {
  readonly driver: ProviderDriverKind;
  readonly availableModels: ReadonlySet<string>;
  readonly enforced: ReadonlySet<DistillRestriction>;
  readonly maxInputBytes: number;
}

export type ProfileCheck =
  | { readonly kind: "eligible"; readonly bounds: DistillBounds }
  | {
      readonly kind: "ineligible";
      readonly reasons: readonly [ProfileIneligibility, ...ProfileIneligibility[]];
    };

export const checkProfile = (
  _profile: DistillProfile | null,
  _offer: DriverDistillOffer,
): ProfileCheck => notImplemented("checkProfile");

export type FenceDecision =
  | { readonly kind: "allowed" }
  | {
      readonly kind: "fenced";
      readonly reason: "not-claimed" | "reassigned" | "expired" | "routine-disabled" | "cancelled";
    };

export const fencePublication = (
  _run: { readonly state: RunState; readonly routineEnabled: boolean },
  _attempt: { readonly environmentId: EnvironmentId; readonly claimEpoch: ClaimEpoch },
  _relayNowEpochMs: number,
): FenceDecision => notImplemented("fencePublication");

export interface ActiveRunView {
  readonly runId: DayDreamRunId;
  readonly purpose: RunPurpose;
  readonly state: RunState;
  readonly inputs: ReadonlySet<SourceUnitId>;
}

export type RunRequestPlan =
  | { readonly kind: "join"; readonly runId: DayDreamRunId }
  | { readonly kind: "start" };

export const joinOrStart = (
  _active: ReadonlyArray<ActiveRunView>,
  _request: { readonly purpose: RunPurpose },
): RunRequestPlan => notImplemented("joinOrStart");
