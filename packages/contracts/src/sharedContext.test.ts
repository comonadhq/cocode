import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import { AccountControlState, DayDreamRun, UserControlCommand } from "./sharedContext.ts";

const decodeCommand = Schema.decodeUnknownSync(UserControlCommand);
const encodeCommand = Schema.encodeSync(UserControlCommand);
const decodeControls = Schema.decodeUnknownSync(AccountControlState);
const decodeRun = Schema.decodeUnknownSync(DayDreamRun);

const schedule = { localTime: "02:00", timeZone: "UTC" };
const oldProfile = {
  driver: "pi",
  model: "cocode-local/tiny-model",
  bounds: {
    maxInputBytes: 65_536,
    maxOutputBytes: 16_384,
    timeoutMs: 120_000,
    maxParallel: 1,
    maxInputsPerRun: 32,
  },
  qualification: null,
};

describe("day dream wire compatibility", () => {
  it.each([
    ["an old model profile", { profile: oldProfile }],
    ["null", { profile: null }],
    ["no profile key", {}],
  ])(
    "[control:sc-rollout-retired-profile] set-routine with %s decodes and is sent with a null profile",
    (_name, profile) => {
      const command = decodeCommand({ _tag: "set-routine", enabled: true, schedule, ...profile });
      expect(encodeCommand(command)).toEqual({
        _tag: "set-routine",
        enabled: true,
        schedule,
        profile: null,
      });
    },
  );

  it("[control:sc-rollout-old-controls] routine controls from an old relay keep decoding with no model profile", () => {
    const controls = decodeControls({
      capturePaused: false,
      captureChangedAt: 1,
      routine: { enabled: true, schedule, profile: oldProfile, changedAt: 1 },
      exposures: [],
      providerRoots: [],
    });
    expect(controls.routine).toEqual({ enabled: true, schedule, profile: null, changedAt: 1 });
  });

  it.each(["no-profile", "unqualified-profile"])(
    "[control:sc-rollout-retired-pending-reason] a run held with the retired %s reason waits for an eligible environment",
    (reason) => {
      const run = decodeRun({
        runId: "run-one",
        purpose: "day-dream",
        dueKey: "manual:1",
        state: { _tag: "pending", reason },
        inputCount: 0,
        joinedRequests: 1,
      });
      expect(run.state).toEqual({ _tag: "pending", reason: "no-eligible-environment" });
    },
  );
});
