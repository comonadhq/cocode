import { EnvironmentId } from "@cocode/contracts";
import {
  ClaimEpoch,
  DayDreamRunId,
  RoutineSchedule,
  RunState,
  SourceUnitId,
} from "@cocode/contracts/sharedContext";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { fencePublication, joinOrStart, nightlyDue, type ActiveRunView } from "./routine.ts";

const decodeRoutineSchedule = Schema.decodeSync(RoutineSchedule);
const decodeRunState = Schema.decodeSync(RunState);
const decodeClaimEpoch = Schema.decodeSync(ClaimEpoch);
const decodeEnvironmentId = Schema.decodeSync(EnvironmentId);
const decodeSourceUnitId = Schema.decodeSync(SourceUnitId);
const decodeRunId = Schema.decodeSync(DayDreamRunId);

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
      dueAtEpochMs: Date.parse("2026-03-08T07:30:00Z"),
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
      dueAtEpochMs: Date.parse("2026-11-01T05:30:00Z"),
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
      dueAtEpochMs: Date.parse("2026-11-04T18:30:00Z"),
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
        { ...run, state: { _tag: "pending", reason: "no-eligible-environment" } },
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
