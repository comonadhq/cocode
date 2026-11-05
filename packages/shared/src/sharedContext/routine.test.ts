import { EnvironmentId, ProviderDriverKind } from "@cocode/contracts";
import {
  ClaimEpoch,
  DayDreamRunId,
  DistillProfile,
  RoutineSchedule,
  RunState,
  SourceUnitId,
} from "@cocode/contracts/sharedContext";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  checkProfile,
  DEFAULT_DISTILL_BOUNDS,
  fencePublication,
  joinOrStart,
  nightlyDue,
  REQUIRED_DISTILL_RESTRICTIONS,
  type ActiveRunView,
  type DriverDistillOffer,
} from "./routine.ts";

const decodeDistillProfile = Schema.decodeSync(DistillProfile);
const decodeRoutineSchedule = Schema.decodeSync(RoutineSchedule);
const decodeDriverKind = Schema.decodeSync(ProviderDriverKind);
const decodeRunState = Schema.decodeSync(RunState);
const decodeClaimEpoch = Schema.decodeSync(ClaimEpoch);
const decodeEnvironmentId = Schema.decodeSync(EnvironmentId);
const decodeSourceUnitId = Schema.decodeSync(SourceUnitId);
const decodeRunId = Schema.decodeSync(DayDreamRunId);

const syntheticQualifiedFixture = () => {
  const profile = decodeDistillProfile({
    driver: "codex",
    model: "fixture-exact-model",
    bounds: DEFAULT_DISTILL_BOUNDS,
    qualification: {
      catalogEntry: "test:synthetic-shared-context-v1",
      evidenceDigest: "0".repeat(64),
    },
  });
  if (profile.qualification === null) throw new Error("Fixture qualification is missing");
  const offer = {
    driver: profile.driver,
    availableModels: new Set([profile.model, "fixture-fallback-model"]),
    enforced: new Set(REQUIRED_DISTILL_RESTRICTIONS),
    ...DEFAULT_DISTILL_BOUNDS,
    trustedQualifications: [
      {
        ...profile.qualification,
        driver: profile.driver,
        model: profile.model,
        bounds: profile.bounds,
        evidenceKind: "synthetic-test",
      },
    ],
    executionContext: "test",
  } satisfies DriverDistillOffer;
  return { profile, offer };
};

describe("shared context routine policy", () => {
  it("[control:sc-schedule-timezone] runs once per local date across skipped and repeated wall-clock times", () => {
    const spring = decodeRoutineSchedule({
      localTime: "02:30",
      timeZone: "America/New_York",
    });
    const autumn = decodeRoutineSchedule({
      localTime: "01:30",
      timeZone: "America/New_York",
    });
    expect(
      nightlyDue(spring, { nowEpochMs: Date.parse("2026-03-08T07:29:00Z"), lastDueKey: null }),
    ).toEqual({
      kind: "not-due",
      nextDueAtEpochMs: Date.parse("2026-03-08T07:30:00Z"),
    });
    expect(
      nightlyDue(spring, { nowEpochMs: Date.parse("2026-03-08T07:30:00Z"), lastDueKey: null }),
    ).toEqual({
      kind: "due",
      dueKey: "America/New_York:2026-03-08",
    });
    expect(
      nightlyDue(spring, {
        nowEpochMs: Date.parse("2026-03-08T08:00:00Z"),
        lastDueKey: "America/New_York:2026-03-08",
      }),
    ).toEqual({
      kind: "not-due",
      nextDueAtEpochMs: Date.parse("2026-03-09T06:30:00Z"),
    });
    expect(
      nightlyDue(autumn, { nowEpochMs: Date.parse("2026-11-01T05:30:00Z"), lastDueKey: null }),
    ).toEqual({
      kind: "due",
      dueKey: "America/New_York:2026-11-01",
    });
    expect(
      nightlyDue(autumn, {
        nowEpochMs: Date.parse("2026-11-01T06:30:00Z"),
        lastDueKey: "America/New_York:2026-11-01",
      }),
    ).toEqual({
      kind: "not-due",
      nextDueAtEpochMs: Date.parse("2026-11-02T06:30:00Z"),
    });
    const quarterHour = decodeRoutineSchedule({
      localTime: "00:15",
      timeZone: "Asia/Kathmandu",
    });
    expect(
      nightlyDue(quarterHour, { nowEpochMs: Date.parse("2026-11-04T18:30:00Z"), lastDueKey: null }),
    ).toEqual({
      kind: "due",
      dueKey: "Asia/Kathmandu:2026-11-05",
    });
  });

  it("[control:sc-runner-qualification-required] holds missing profiles and unqualified models with a synthetic positive control", () => {
    const { profile, offer } = syntheticQualifiedFixture();
    expect(checkProfile(null, offer)).toEqual({
      kind: "ineligible",
      reasons: [{ kind: "no-profile" }],
    });
    expect(checkProfile({ ...profile, qualification: null }, offer)).toEqual({
      kind: "ineligible",
      reasons: [{ kind: "unqualified" }],
    });
    expect(checkProfile(profile, offer)).toEqual({
      kind: "eligible",
      bounds: DEFAULT_DISTILL_BOUNDS,
    });
  });

  it("[control:sc-runner-qualification-exact] rejects synthetic production IDs and qualifications that do not match exact profile settings", () => {
    const { profile, offer } = syntheticQualifiedFixture();
    expect(checkProfile(profile, { ...offer, executionContext: "production" })).toEqual({
      kind: "ineligible",
      reasons: [{ kind: "unqualified" }],
    });
    const defaultProduction: DriverDistillOffer = {
      driver: offer.driver,
      availableModels: offer.availableModels,
      enforced: offer.enforced,
      ...DEFAULT_DISTILL_BOUNDS,
      trustedQualifications: offer.trustedQualifications,
    };
    expect(checkProfile(profile, defaultProduction)).toEqual({
      kind: "ineligible",
      reasons: [{ kind: "unqualified" }],
    });
    expect(checkProfile(profile, { ...offer, trustedQualifications: [] })).toEqual({
      kind: "ineligible",
      reasons: [{ kind: "unqualified" }],
    });
    expect(
      checkProfile(profile, {
        ...offer,
        executionContext: "production",
        trustedQualifications: offer.trustedQualifications.map((entry) => ({
          ...entry,
          evidenceKind: "qualification-run",
        })),
      }),
    ).toEqual({ kind: "ineligible", reasons: [{ kind: "unqualified" }] });
    for (const changed of [
      { ...profile, model: "fixture-fallback-model" },
      {
        ...profile,
        qualification: {
          catalogEntry: "test:synthetic-shared-context-v1",
          evidenceDigest: "1".repeat(64),
        },
      },
      {
        ...profile,
        bounds: { ...profile.bounds, maxOutputBytes: profile.bounds.maxOutputBytes - 1 },
      },
    ]) {
      expect(checkProfile(decodeDistillProfile(changed), offer)).toEqual({
        kind: "ineligible",
        reasons: [{ kind: "unqualified" }],
      });
    }
  });

  it("[control:sc-runner-offer-fence] refuses a different driver, unavailable exact model, or unenforced restriction", () => {
    const { profile, offer } = syntheticQualifiedFixture();
    expect(
      checkProfile(profile, {
        ...offer,
        driver: decodeDriverKind("cursor"),
      }),
    ).toEqual({ kind: "ineligible", reasons: [{ kind: "driver-mismatch" }] });
    expect(
      checkProfile(profile, { ...offer, availableModels: new Set(["fixture-fallback-model"]) }),
    ).toEqual({
      kind: "ineligible",
      reasons: [{ kind: "model-unavailable", model: "fixture-exact-model" }],
    });
    expect(
      checkProfile(profile, {
        ...offer,
        enforced: new Set(
          REQUIRED_DISTILL_RESTRICTIONS.filter((restriction) => restriction !== "no-mcp"),
        ),
      }),
    ).toEqual({
      kind: "ineligible",
      reasons: [{ kind: "restriction-unenforced", restriction: "no-mcp" }],
    });
  });

  it("[control:sc-runner-offer-bounds] refuses missing limits and every configured bound above the driver limit", () => {
    const { profile, offer } = syntheticQualifiedFixture();
    const incomplete: DriverDistillOffer = {
      driver: offer.driver,
      availableModels: offer.availableModels,
      enforced: offer.enforced,
      maxInputBytes: offer.maxInputBytes,
      trustedQualifications: offer.trustedQualifications,
      executionContext: "test",
    };
    expect(checkProfile(profile, incomplete)).toEqual({
      kind: "ineligible",
      reasons: [
        { kind: "bound-unenforced", bound: "maxOutputBytes" },
        { kind: "bound-unenforced", bound: "timeoutMs" },
        { kind: "bound-unenforced", bound: "maxParallel" },
        { kind: "bound-unenforced", bound: "maxInputsPerRun" },
      ],
    });
    for (const bound of [
      "maxInputBytes",
      "maxOutputBytes",
      "timeoutMs",
      "maxParallel",
      "maxInputsPerRun",
    ] as const) {
      const bounds = { ...profile.bounds, [bound]: profile.bounds[bound] + 1 };
      expect(
        checkProfile(
          { ...profile, bounds },
          {
            ...offer,
            trustedQualifications: offer.trustedQualifications.map((entry) => ({
              ...entry,
              bounds,
            })),
          },
        ),
      ).toEqual({ kind: "ineligible", reasons: [{ kind: "bound-exceeds-driver", bound }] });
    }
    expect(checkProfile(profile, { ...offer, maxInputBytes: Number.POSITIVE_INFINITY })).toEqual({
      kind: "ineligible",
      reasons: [{ kind: "bound-unenforced", bound: "maxInputBytes" }],
    });
  });

  it("[control:sc-claim-authority-clock] [control:sc-fence-controls] fences stale attempts at relay expiry, reassignment, disablement, and cancellation", () => {
    const state = decodeRunState({
      _tag: "claimed",
      environmentId: "environment-a",
      claimEpoch: 2,
      leaseExpiresAt: "2026-11-05T12:00:00Z",
    });
    if (state._tag !== "claimed") throw new Error("Fixture claim is missing");
    const run = { state, routineEnabled: true };
    const attempt = { environmentId: state.environmentId, claimEpoch: state.claimEpoch };
    const beforeExpiry = Date.parse("2026-11-05T11:59:59Z");

    expect(fencePublication(run, attempt, beforeExpiry)).toEqual({ kind: "allowed" });
    expect(fencePublication(run, attempt, Date.parse("2026-11-05T12:00:00Z"))).toEqual({
      kind: "fenced",
      reason: "expired",
    });
    expect(
      fencePublication(run, { ...attempt, claimEpoch: decodeClaimEpoch(1) }, beforeExpiry),
    ).toEqual({ kind: "fenced", reason: "reassigned" });
    expect(
      fencePublication(
        run,
        { ...attempt, environmentId: decodeEnvironmentId("environment-b") },
        beforeExpiry,
      ),
    ).toEqual({ kind: "fenced", reason: "reassigned" });
    expect(fencePublication({ ...run, routineEnabled: false }, attempt, beforeExpiry)).toEqual({
      kind: "fenced",
      reason: "routine-disabled",
    });
    expect(
      fencePublication(
        { ...run, state: { _tag: "cancelled", remainingInputs: 1 } },
        attempt,
        beforeExpiry,
      ),
    ).toEqual({ kind: "fenced", reason: "cancelled" });
    expect(
      fencePublication(
        { ...run, state: { _tag: "pending", reason: "no-profile" } },
        attempt,
        beforeExpiry,
      ),
    ).toEqual({ kind: "fenced", reason: "not-claimed" });
  });

  it("[control:sc-overlap-join] joins overlapping Run now work and reports changed inputs for a later batch", () => {
    const input = decodeSourceUnitId("input-a");
    const changed = decodeSourceUnitId("input-a-revision-2");
    const run = {
      runId: decodeRunId("run-a"),
      purpose: "day-dream",
      state: decodeRunState({
        _tag: "pending",
        reason: "no-eligible-environment",
      }),
      inputs: new Set([input]),
    } satisfies ActiveRunView;
    expect(joinOrStart([run], { purpose: "day-dream", inputs: new Set([input]) })).toEqual({
      kind: "join",
      runId: "run-a",
      followUpInputs: [],
    });
    expect(joinOrStart([run], { purpose: "day-dream", inputs: new Set([input, changed]) })).toEqual(
      { kind: "join", runId: "run-a", followUpInputs: ["input-a-revision-2"] },
    );
    expect(joinOrStart([run], { purpose: "day-dream" })).toEqual({
      kind: "join",
      runId: "run-a",
      followUpInputs: null,
    });
    expect(
      joinOrStart([{ ...run, state: { _tag: "cancelled", remainingInputs: 1 } }], {
        purpose: "day-dream",
      }),
    ).toEqual({ kind: "start" });
    expect(joinOrStart([], { purpose: "day-dream" })).toEqual({ kind: "start" });
  });
});
