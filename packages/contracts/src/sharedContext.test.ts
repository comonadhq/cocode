import { describe, expect, it } from "@effect/vitest";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { IsoDateTime, NonNegativeInt, TrimmedNonEmptyString } from "./baseSchemas.ts";
import {
  AccountControlState,
  AccountId,
  AccountOverview,
  AccountQuery,
  AccountQueryResult,
  AccountRevision,
  ClaimResult,
  ContentDigest,
  ControlOutcome,
  ControlRequest,
  DayDreamPass,
  DayDreamRun,
  Deletion,
  DeletionPreview,
  DeletionScope,
  EnvironmentBindingView,
  InputOutcome,
  OVERVIEW_SUPPRESSION_LIMIT,
  OverviewCapabilities,
  ProjectLink,
  RecordRef,
  RenewClaimResult,
  SharedProject,
  Suppression,
  SuppressionsQuery,
  SuppressionsResult,
  UsageView,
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

const LegacyOverviewQuery = Schema.TaggedStruct("overview", {});

const LegacyAccountOverview = Schema.Struct({
  accountId: AccountId,
  revision: AccountRevision,
  controls: AccountControlState,
  sharedProjects: Schema.Array(SharedProject),
  links: Schema.Array(ProjectLink),
  environments: Schema.Array(EnvironmentBindingView),
  runs: Schema.Array(DayDreamRun),
  passes: Schema.optionalKey(Schema.Array(DayDreamPass)),
  olderRunCount: Schema.optionalKey(NonNegativeInt),
  olderRunCountWithoutPass: Schema.optionalKey(NonNegativeInt),
  dueNow: Schema.optionalKey(Schema.Struct({ dueKey: TrimmedNonEmptyString, dueAt: IsoDateTime })),
  readAt: Schema.optionalKey(IsoDateTime),
  deletions: Schema.Array(Deletion),
  suppressions: Schema.Array(Suppression),
  pendingRequests: Schema.Array(ControlRequest),
  reviewItems: NonNegativeInt,
  planProposals: Schema.optionalKey(NonNegativeInt),
  usage: UsageView,
  omitted: Schema.optionalKey(Schema.Struct({ deletions: NonNegativeInt })),
});

const LegacyDeletionPreview = Schema.Struct({
  scope: DeletionScope,
  unitCount: NonNegativeInt,
  derived: Schema.Array(
    Schema.Struct({
      record: RecordRef,
      outcome: Schema.Literals(["invalidated", "keeps-other-support"]),
    }),
  ),
  digest: ContentDigest,
});

const digest = "a".repeat(64);
const suppressionAt = (index: number) => ({
  suppressionId: `sup-${index}`,
  record: { recordId: `rec-${index}`, revision: 1 },
  units: [{ sourceUnitId: `unit-${index}` }],
  claimFingerprint: digest,
  state: "active" as const,
  changedAt: index,
});

const legacyOverviewWithDeletionsOmitted = {
  ...releasedOverview,
  omitted: { deletions: 2 },
};

const summaryOverview = {
  ...releasedOverview,
  capabilities: { summary: true, suppressionPages: true },
  omitted: { deletions: 0, suppressions: 3, runInputs: 12 },
};

const legacyDeletionPreview = {
  scope: { _tag: "account-archive" as const },
  unitCount: 4,
  derived: [{ record: { recordId: "rec-1", revision: 1 }, outcome: "invalidated" as const }],
  digest,
};

const cappedDeletionPreview = {
  ...legacyDeletionPreview,
  omitted: { derived: 42 },
};

describe("S1 expand-only wire compatibility", () => {
  it.each<readonly [string, Schema.ConstraintDecoder<unknown>, unknown, unknown]>([
    [
      "legacy overview query without summary decodes unchanged",
      AccountQuery,
      { _tag: "overview" },
      { _tag: "overview" },
    ],
    [
      "overview query with summary true preserves summary",
      AccountQuery,
      { _tag: "overview", summary: true },
      { _tag: "overview", summary: true },
    ],
    [
      "overview query with summary false preserves summary",
      AccountQuery,
      { _tag: "overview", summary: false },
      { _tag: "overview", summary: false },
    ],
    [
      "overview query with non-boolean summary is rejected",
      AccountQuery,
      { _tag: "overview", summary: "yes" },
      "rejected",
    ],
    [
      "old overview query decoder ignores summary",
      LegacyOverviewQuery,
      { _tag: "overview", summary: true },
      { _tag: "overview" },
    ],
    [
      "legacy overview without capabilities or omitted decodes unchanged",
      AccountOverview,
      releasedOverview,
      releasedOverview,
    ],
    [
      "legacy overview with omitted.deletions decodes unchanged",
      AccountOverview,
      legacyOverviewWithDeletionsOmitted,
      legacyOverviewWithDeletionsOmitted,
    ],
    [
      "summary overview keeps capabilities and omitted counts",
      AccountOverview,
      summaryOverview,
      summaryOverview,
    ],
    ["empty capabilities object decodes cleanly", OverviewCapabilities, {}, {}],
    [
      "partial capabilities object preserves present keys",
      OverviewCapabilities,
      { suppressionPages: true },
      { suppressionPages: true },
    ],
    [
      "capabilities rejects non-boolean flag",
      OverviewCapabilities,
      { summary: "true" },
      "rejected",
    ],
    [
      "omitted without required deletions is rejected",
      AccountOverview,
      { ...releasedOverview, omitted: { suppressions: 3 } },
      "rejected",
    ],
    [
      "omitted rejects negative suppression count",
      AccountOverview,
      { ...releasedOverview, omitted: { deletions: 0, suppressions: -1 } },
      "rejected",
    ],
    [
      "omitted rejects negative runInputs count",
      AccountOverview,
      { ...releasedOverview, omitted: { deletions: 0, runInputs: -1 } },
      "rejected",
    ],
    [
      "old overview decoder ignores capabilities, omitted.suppressions, and omitted.runInputs",
      LegacyAccountOverview,
      summaryOverview,
      { ...releasedOverview, omitted: { deletions: 0 } },
    ],
    [
      "environment binding view preserves optional bindingId",
      AccountOverview,
      {
        ...releasedOverview,
        environments: [
          {
            environmentId: "env-a",
            state: "bound",
            bindingId: "cred-1",
            lastSyncedRevision: null,
          },
        ],
      },
      {
        ...releasedOverview,
        environments: [
          {
            environmentId: "env-a",
            state: "bound",
            bindingId: "cred-1",
            lastSyncedRevision: null,
          },
        ],
      },
    ],
    [
      "records query result preserves optional accountRevision and decodes without it",
      AccountQueryResult,
      { _tag: "records", records: [], next: null, accountRevision: 4 },
      { _tag: "records", records: [], next: null, accountRevision: 4 },
    ],
    [
      "records query result preserves optional suppressions for displayed records",
      AccountQueryResult,
      {
        _tag: "records",
        records: [],
        next: null,
        accountRevision: 4,
        suppressions: [
          {
            suppressionId: "sup-51",
            record: { recordId: "rec-51", revision: 1 },
            units: [],
            claimFingerprint: "a".repeat(64),
            state: "active",
            changedAt: 4,
          },
        ],
      },
      {
        _tag: "records",
        records: [],
        next: null,
        accountRevision: 4,
        suppressions: [
          {
            suppressionId: "sup-51",
            record: { recordId: "rec-51", revision: 1 },
            units: [],
            claimFingerprint: "a".repeat(64),
            state: "active",
            changedAt: 4,
          },
        ],
      },
    ],
    [
      "day dream run preserves optional outcomeCounts in summary mode",
      DayDreamRun,
      {
        runId: "run-legacy",
        purpose: "day-dream",
        dueKey: "UTC:2026-11-30",
        state: { _tag: "published", publishedAt: 5 },
        inputCount: 3,
        joinedRequests: 0,
        outcomeCounts: { processed: 1, failed: 2, ineligible: 0, cancelled: 0 },
      },
      {
        runId: "run-legacy",
        purpose: "day-dream",
        dueKey: "UTC:2026-11-30",
        state: { _tag: "published", publishedAt: 5 },
        inputCount: 3,
        joinedRequests: 0,
        outcomeCounts: { processed: 1, failed: 2, ineligible: 0, cancelled: 0 },
      },
    ],
    [
      "claim and renew results preserve optional relayNow for clock-skew conversion",
      RenewClaimResult,
      {
        _tag: "renewed",
        leaseExpiresAt: "2026-11-30T15:03:00.000Z",
        relayNow: "2026-11-30T15:00:00.000Z",
      },
      {
        _tag: "renewed",
        leaseExpiresAt: "2026-11-30T15:03:00.000Z",
        relayNow: "2026-11-30T15:00:00.000Z",
      },
    ],
    [
      "claimed result preserves optional relayNow",
      ClaimResult,
      {
        _tag: "claimed",
        run: {
          runId: "run-skew",
          purpose: "day-dream",
          dueKey: "UTC:2026-11-30",
          state: {
            _tag: "claimed",
            environmentId: "env-a",
            claimEpoch: 1,
            leaseExpiresAt: "2026-11-30T15:03:00.000Z",
          },
          inputCount: 1,
          joinedRequests: 0,
        },
        claimEpoch: 1,
        leaseExpiresAt: "2026-11-30T15:03:00.000Z",
        relayNow: "2026-11-30T15:00:00.000Z",
        inputs: [],
        contextRecords: [],
      },
      {
        _tag: "claimed",
        run: {
          runId: "run-skew",
          purpose: "day-dream",
          dueKey: "UTC:2026-11-30",
          state: {
            _tag: "claimed",
            environmentId: "env-a",
            claimEpoch: 1,
            leaseExpiresAt: "2026-11-30T15:03:00.000Z",
          },
          inputCount: 1,
          joinedRequests: 0,
        },
        claimEpoch: 1,
        leaseExpiresAt: "2026-11-30T15:03:00.000Z",
        relayNow: "2026-11-30T15:00:00.000Z",
        inputs: [],
        contextRecords: [],
      },
    ],
    [
      "records query result without accountRevision decodes unchanged",
      AccountQueryResult,
      { _tag: "records", records: [], next: null },
      { _tag: "records", records: [], next: null },
    ],
  ])("[control:sco-s1-summary-detail-wire] %s", (_name, schema, payload, expected) => {
    const decoded = Schema.decodeUnknownOption(schema)(payload);
    expect(Option.getOrElse(decoded, () => "rejected")).toEqual(expected);
  });

  it.each<readonly [string, Schema.ConstraintDecoder<unknown>, unknown, unknown]>([
    [
      "first page query with after null and limit 1 decodes",
      SuppressionsQuery,
      { _tag: "suppressions", after: null, limit: 1 },
      { _tag: "suppressions", after: null, limit: 1 },
    ],
    [
      "cursor query with SuppressionId and max limit decodes",
      SuppressionsQuery,
      { _tag: "suppressions", after: "sup-50", limit: OVERVIEW_SUPPRESSION_LIMIT },
      { _tag: "suppressions", after: "sup-50", limit: OVERVIEW_SUPPRESSION_LIMIT },
    ],
    [
      "cursor query with afterChangedAt preserves boundary revision",
      SuppressionsQuery,
      {
        _tag: "suppressions",
        after: "sup-50",
        afterChangedAt: 3,
        limit: OVERVIEW_SUPPRESSION_LIMIT,
      },
      {
        _tag: "suppressions",
        after: "sup-50",
        afterChangedAt: 3,
        limit: OVERVIEW_SUPPRESSION_LIMIT,
      },
    ],
    [
      "cursor query rejects non-integer afterChangedAt",
      SuppressionsQuery,
      { _tag: "suppressions", after: "sup-50", afterChangedAt: -1, limit: 10 },
      "rejected",
    ],
    [
      "query rejects zero limit",
      SuppressionsQuery,
      { _tag: "suppressions", after: null, limit: 0 },
      "rejected",
    ],
    [
      "query rejects negative limit",
      SuppressionsQuery,
      { _tag: "suppressions", after: null, limit: -1 },
      "rejected",
    ],
    [
      "query rejects fractional limit",
      SuppressionsQuery,
      { _tag: "suppressions", after: null, limit: 1.5 },
      "rejected",
    ],
    [
      "query rejects limit above OVERVIEW_SUPPRESSION_LIMIT",
      SuppressionsQuery,
      { _tag: "suppressions", after: null, limit: OVERVIEW_SUPPRESSION_LIMIT + 1 },
      "rejected",
    ],
    [
      "query rejects empty after cursor",
      SuppressionsQuery,
      { _tag: "suppressions", after: "", limit: 10 },
      "rejected",
    ],
    [
      "query rejects whitespace after cursor",
      SuppressionsQuery,
      { _tag: "suppressions", after: "   ", limit: 10 },
      "rejected",
    ],
    [
      "query rejects missing after key",
      SuppressionsQuery,
      { _tag: "suppressions", limit: 10 },
      "rejected",
    ],
    [
      "empty suppressions result decodes",
      SuppressionsResult,
      { _tag: "suppressions", suppressions: [], next: null },
      { _tag: "suppressions", suppressions: [], next: null },
    ],
    [
      "max-sized suppressions result with next cursor decodes",
      SuppressionsResult,
      {
        _tag: "suppressions",
        suppressions: Array.from({ length: OVERVIEW_SUPPRESSION_LIMIT }, (_, index) =>
          suppressionAt(index + 1),
        ),
        next: `sup-${OVERVIEW_SUPPRESSION_LIMIT}`,
      },
      {
        _tag: "suppressions",
        suppressions: Array.from({ length: OVERVIEW_SUPPRESSION_LIMIT }, (_, index) =>
          suppressionAt(index + 1),
        ),
        next: `sup-${OVERVIEW_SUPPRESSION_LIMIT}`,
      },
    ],
    [
      "suppressions result exceeding OVERVIEW_SUPPRESSION_LIMIT is rejected",
      SuppressionsResult,
      {
        _tag: "suppressions",
        suppressions: Array.from({ length: OVERVIEW_SUPPRESSION_LIMIT + 1 }, (_, index) =>
          suppressionAt(index + 1),
        ),
        next: null,
      },
      "rejected",
    ],
    [
      "suppressions result rejects empty next cursor",
      SuppressionsResult,
      { _tag: "suppressions", suppressions: [], next: "" },
      "rejected",
    ],
    [
      "AccountQuery union accepts suppressions query",
      AccountQuery,
      { _tag: "suppressions", after: "sup-50", limit: OVERVIEW_SUPPRESSION_LIMIT },
      { _tag: "suppressions", after: "sup-50", limit: OVERVIEW_SUPPRESSION_LIMIT },
    ],
    [
      "AccountQueryResult union accepts suppressions result",
      AccountQueryResult,
      { _tag: "suppressions", suppressions: [suppressionAt(1)], next: "sup-1" },
      { _tag: "suppressions", suppressions: [suppressionAt(1)], next: "sup-1" },
    ],
  ])("[control:sco-s1-suppression-cursor-wire] %s", (_name, schema, payload, expected) => {
    const decoded = Schema.decodeUnknownOption(schema)(payload);
    expect(Option.getOrElse(decoded, () => "rejected")).toEqual(expected);
  });

  it.each<readonly [string, Schema.ConstraintDecoder<unknown>, unknown, unknown]>([
    [
      "legacy deletion preview without omitted decodes unchanged",
      DeletionPreview,
      legacyDeletionPreview,
      legacyDeletionPreview,
    ],
    [
      "deletion preview with omitted.derived 0 preserves omitted",
      DeletionPreview,
      { ...legacyDeletionPreview, omitted: { derived: 0 } },
      { ...legacyDeletionPreview, omitted: { derived: 0 } },
    ],
    [
      "deletion preview with omitted.derived preserves omitted",
      DeletionPreview,
      cappedDeletionPreview,
      cappedDeletionPreview,
    ],
    [
      "deletion preview rejects omitted without derived",
      DeletionPreview,
      { ...legacyDeletionPreview, omitted: {} },
      "rejected",
    ],
    [
      "deletion preview rejects negative omitted.derived",
      DeletionPreview,
      { ...legacyDeletionPreview, omitted: { derived: -1 } },
      "rejected",
    ],
    [
      "deletion preview rejects fractional omitted.derived",
      DeletionPreview,
      { ...legacyDeletionPreview, omitted: { derived: 1.5 } },
      "rejected",
    ],
    [
      "old deletion preview decoder ignores omitted.derived",
      LegacyDeletionPreview,
      cappedDeletionPreview,
      legacyDeletionPreview,
    ],
    [
      "deletion preview query accepts optional summary flag",
      AccountQuery,
      { _tag: "deletion-preview", scope: { _tag: "account-archive" }, summary: true },
      { _tag: "deletion-preview", scope: { _tag: "account-archive" }, summary: true },
    ],
    [
      "legacy deletion preview query without summary decodes unchanged",
      AccountQuery,
      { _tag: "deletion-preview", scope: { _tag: "account-archive" } },
      { _tag: "deletion-preview", scope: { _tag: "account-archive" } },
    ],
  ])("[control:sco-s1-preview-witness-wire] %s", (_name, schema, payload, expected) => {
    const decoded = Schema.decodeUnknownOption(schema)(payload);
    expect(Option.getOrElse(decoded, () => "rejected")).toEqual(expected);
  });
});
