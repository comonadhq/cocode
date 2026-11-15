import { describe, expect, it } from "@effect/vitest";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import {
  AccountControlState,
  AccountOverview,
  AccountQueryResult,
  ControlOutcome,
  DayDreamPass,
  DayDreamRun,
  InputOutcome,
  UserControlCommand,
} from "./sharedContext.ts";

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

const releasedRun = {
  runId: "run-one",
  purpose: "day-dream",
  dueKey: "UTC:2026-11-15",
  state: { _tag: "published", publishedAt: 7 },
  inputCount: 1,
  joinedRequests: 0,
  inputOutcomes: [{ input: { sourceUnitId: "unit-one" }, outcome: "processed" }],
  requestedAt: "2026-11-15T02:00:00.000Z",
};
const releasedOutcome = {
  input: { sourceUnitId: "unit-two" },
  outcome: "failed",
  reason: "budget",
};
const releasedRunJoined = {
  _tag: "run-joined",
  runId: "run-one",
  state: { _tag: "pending", reason: "no-eligible-environment" },
};
const runningPass = {
  passId: "pass-one",
  purpose: "day-dream",
  dueKey: "UTC:2026-11-15",
  state: { _tag: "running" },
  requestedAt: "2026-11-15T02:00:00.000Z",
  total: 40,
  outcomes: { processed: 12, failed: 1, ineligible: 2, cancelled: 0 },
  batches: 3,
  joinedRequests: 1,
  nextBatchAt: "2026-11-15T02:03:00.000Z",
};

const releasedOverview = {
  accountId: "account-one",
  revision: 7,
  controls: {
    capturePaused: false,
    captureChangedAt: 1,
    routine: { enabled: true, schedule, profile: null, changedAt: 1 },
    exposures: [],
    providerRoots: [],
  },
  sharedProjects: [],
  links: [],
  environments: [],
  runs: [releasedRun],
  olderRunCount: 3,
  deletions: [],
  suppressions: [],
  pendingRequests: [],
  reviewItems: 0,
  usage: { storedBytes: 0, limitBytes: 1024, state: "ok" },
};
const batchLine = {
  runId: "run-one",
  dueKey: "UTC:2026-11-15",
  requestedAt: "2026-11-15T02:00:00.000Z",
  state: { _tag: "published", publishedAt: 7 },
  inputCount: 5,
  outcomes: { processed: 1, failed: 1, ineligible: 1, cancelled: 1 },
};

const batchRun = { ...releasedRun, passId: "pass-one" };
const tooLargeSkip = { ...releasedOutcome, outcome: "ineligible", detail: "too-large" };
const passRunJoined = { ...releasedRunJoined, passId: "pass-one" };
const passOverview = {
  ...releasedOverview,
  runs: [batchRun],
  passes: [runningPass],
  olderRunCountWithoutPass: 2,
};
const passDetail = { _tag: "pass", pass: runningPass, batches: [batchLine] };

describe("day dream wire compatibility", () => {
  it.each<readonly [string, Schema.ConstraintDecoder<unknown>, unknown, unknown]>([
    ["a v0.1.15 run decodes unchanged", DayDreamRun, releasedRun, releasedRun],
    ["a batch run keeps its pass id", DayDreamRun, batchRun, batchRun],
    ["a v0.1.15 input outcome decodes unchanged", InputOutcome, releasedOutcome, releasedOutcome],
    [
      "a too-large skip beside reason budget keeps its detail",
      InputOutcome,
      tooLargeSkip,
      tooLargeSkip,
    ],
    [
      "too-large beside another reason is rejected",
      InputOutcome,
      { ...tooLargeSkip, reason: "generation-failed" },
      "rejected",
    ],
    [
      "too-large beside a failed outcome is rejected",
      InputOutcome,
      { ...releasedOutcome, detail: "too-large" },
      "rejected",
    ],
    [
      "too-large with no reason is rejected",
      InputOutcome,
      { input: tooLargeSkip.input, outcome: "ineligible", detail: "too-large" },
      "rejected",
    ],
    [
      "a v0.1.15 run-joined decodes unchanged",
      ControlOutcome,
      releasedRunJoined,
      releasedRunJoined,
    ],
    ["a run-joined keeps its pass id", ControlOutcome, passRunJoined, passRunJoined],
    [
      "a running pass with a queued batch decodes unchanged",
      DayDreamPass,
      runningPass,
      runningPass,
    ],
    [
      "a v0.1.15 overview with no passes decodes unchanged",
      AccountOverview,
      releasedOverview,
      releasedOverview,
    ],
    [
      "an overview keeps its passes and its count of older runs without a pass",
      AccountOverview,
      passOverview,
      passOverview,
    ],
    ["a pass result keeps one line for each batch", AccountQueryResult, passDetail, passDetail],
  ])("[control:sc-pass-wire-expand] pass contract: %s", (_name, schema, payload, expected) => {
    const decoded = Schema.decodeUnknownOption(schema)(payload);
    expect(Option.getOrElse(decoded, () => "rejected")).toEqual(expected);
  });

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
