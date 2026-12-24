import { EnvironmentId } from "@cocode/contracts/baseSchemas";
import {
  ClaimEpoch,
  DayDreamRunId,
  type PassState,
  RoutineSchedule,
  RunState,
  SharedProjectId,
  SourceUnitId,
  SourceUnitManifest,
  WorkScope,
  WorkScopeId,
} from "@cocode/contracts/sharedContext";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  batchAdvancedPass,
  DAY_DREAM_BOUNDS,
  DAY_DREAM_CONTEXT_BOUNDS,
  DAY_DREAM_PACE,
  EMPTY_BATCH_LOAD,
  fencePublication,
  fitsBatch,
  joinOrStart,
  nextPassState,
  nightKeyAt,
  nightlyDue,
  paceGate,
  planBatch,
  planReclaim,
  sameWorkScope,
  witnessAtTurnOn,
  workScopeIdentityOf,
  type ActiveRunView,
  type BatchLoad,
  type BatchStarts,
  type HeldInput,
  type PaceDecision,
  type PassEvent,
  type PoolCandidate,
} from "./routine.ts";

const decodeRoutineSchedule = Schema.decodeSync(RoutineSchedule);
const decodeRunState = Schema.decodeSync(RunState);
const decodeClaimEpoch = Schema.decodeSync(ClaimEpoch);
const decodeEnvironmentId = Schema.decodeSync(EnvironmentId);
const decodeSourceUnitId = Schema.decodeSync(SourceUnitId);
const decodeRunId = Schema.decodeSync(DayDreamRunId);
const decodeProjectId = Schema.decodeSync(SharedProjectId);
const decodeWorkScopeId = Schema.decodeSync(WorkScopeId);
const decodeWorkScope = Schema.decodeSync(WorkScope);
const decodeManifest = Schema.decodeUnknownSync(SourceUnitManifest);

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

const view = (
  workScopeId: string,
  label: string,
  identity: { readonly threadId?: string; readonly branch?: string } = {},
): WorkScope =>
  decodeWorkScope({
    workScopeId,
    sharedProjectId: "project-a",
    environmentId: "environment-a",
    threadId: identity.threadId ?? "thread-a",
    branch: identity.branch ?? "main",
    label,
  });

const candidate = (id: string, byteLength: number, workScope: WorkScope | null = null) =>
  ({
    sourceUnitId: decodeSourceUnitId(id),
    byteLength,
    workScopeId: workScope?.workScopeId ?? null,
    workScope,
  }) satisfies PoolCandidate;

const held = (id: string, project: string, standing: HeldInput["standing"]): HeldInput => ({
  ...candidate(id, 100),
  sharedProjectId: decodeProjectId(project),
  standing,
});

const manifest = (scopeFields: Record<string, unknown>) =>
  decodeManifest({
    sourceUnitId: "source-a",
    sharedProjectId: "project-a",
    streamKey: "stream-a",
    range: { first: 0, last: 0 },
    origin: {
      _tag: "capture",
      environmentId: "environment-a",
      bindingId: "binding-a",
      localProjectId: "local-a",
      threadId: "thread-a",
      linkGeneration: 1,
      policyRevision: 1,
    },
    sourceClass: "owner-input",
    ...scopeFields,
    gaps: [],
    masking: [],
    chunks: [{ index: 0, digest: "a".repeat(64), byteLength: 10 }],
    contentDigest: "a".repeat(64),
    byteLength: 10,
  });

describe("day dream pass rules", () => {
  const now = Date.parse("2026-11-16T12:00:00Z");
  const { minBatchGapMs, maxBatchesPerDay, dayMs } = DAY_DREAM_PACE;
  const hourAgo = now - 3_600_000;

  it.each<{ name: string; starts: BatchStarts; expected: PaceDecision }>([
    {
      name: "opens with no batch start in the last day",
      starts: null,
      expected: { kind: "open" },
    },
    {
      name: "waits 1 ms when the last batch started 59.999 s ago",
      starts: {
        count: 1,
        firstEpochMs: now - minBatchGapMs + 1,
        lastEpochMs: now - minBatchGapMs + 1,
      },
      expected: { kind: "wait", untilEpochMs: now + 1 },
    },
    {
      name: "opens when the last batch started 60 s ago",
      starts: { count: 1, firstEpochMs: now - minBatchGapMs, lastEpochMs: now - minBatchGapMs },
      expected: { kind: "open" },
    },
    {
      name: "opens at 59 starts in the last day",
      starts: { count: maxBatchesPerDay - 1, firstEpochMs: hourAgo, lastEpochMs: hourAgo },
      expected: { kind: "open" },
    },
    {
      name: "waits for the oldest start to leave the day at 60 starts",
      starts: { count: maxBatchesPerDay, firstEpochMs: hourAgo, lastEpochMs: hourAgo },
      expected: { kind: "wait", untilEpochMs: hourAgo + dayMs },
    },
    {
      name: "opens when the oldest of 60 starts is 24 h old",
      starts: { count: maxBatchesPerDay, firstEpochMs: now - dayMs, lastEpochMs: hourAgo },
      expected: { kind: "open" },
    },
    {
      name: "waits for the gap when the gap ends after the cap",
      starts: {
        count: maxBatchesPerDay,
        firstEpochMs: now - dayMs + 30_000,
        lastEpochMs: now - 10_000,
      },
      expected: { kind: "wait", untilEpochMs: now - 10_000 + minBatchGapMs },
    },
  ])("paceGate $name", ({ starts, expected }) => {
    expect(paceGate(starts, now)).toEqual(expected);
  });

  const { maxInputBytes, maxInputsPerRun } = DAY_DREAM_BOUNDS;

  it.each<{ name: string; load: BatchLoad; capture: BatchLoad; expected: boolean }>([
    {
      name: "fits one capture of 65,536 bytes",
      load: EMPTY_BATCH_LOAD,
      capture: { inputs: 1, textBytes: maxInputBytes },
      expected: true,
    },
    {
      name: "refuses a capture that takes the batch to 65,537 bytes",
      load: { inputs: 1, textBytes: 1 },
      capture: { inputs: 1, textBytes: maxInputBytes },
      expected: false,
    },
    {
      name: "fits the 32nd input",
      load: { inputs: maxInputsPerRun - 1, textBytes: 100 },
      capture: { inputs: 1, textBytes: 100 },
      expected: true,
    },
    {
      name: "refuses the 33rd input",
      load: { inputs: maxInputsPerRun, textBytes: 100 },
      capture: { inputs: 1, textBytes: 100 },
      expected: false,
    },
    {
      name: "refuses a capture with two fragments",
      load: EMPTY_BATCH_LOAD,
      capture: { inputs: 2, textBytes: 100 },
      expected: false,
    },
  ])("fitsBatch $name", ({ load, capture, expected }) => {
    expect(fitsBatch(load, capture)).toBe(expected);
  });

  const threadA = view("work-a", "Thread A");
  const renamed = view("work-a", "Thread A renamed");
  const otherScope = view("work-b", "Thread B");

  it.each<{
    name: string;
    carried: ReadonlyArray<PoolCandidate>;
    page: ReadonlyArray<PoolCandidate>;
    expected: ReadonlyArray<string>;
  }>([
    {
      name: "keeps the newest-first order and fits a later capture after one that does not fit",
      carried: [],
      page: [candidate("new", 40_000), candidate("middle", 30_000), candidate("old", 20_000)],
      expected: ["new", "old"],
    },
    {
      name: "takes the carried inputs before the page",
      carried: [candidate("carried", 60_000)],
      page: [candidate("page-large", 10_000), candidate("page-small", 5_000)],
      expected: ["carried", "page-small"],
    },
    {
      name: "stops at 32 inputs",
      carried: [],
      page: Array.from({ length: maxInputsPerRun + 1 }, (_, index) =>
        candidate(`input-${index}`, 10),
      ),
      expected: Array.from({ length: maxInputsPerRun }, (_, index) => `input-${index}`),
    },
    {
      name: "keeps one view of a renamed work scope",
      carried: [],
      page: [
        candidate("first", 10, threadA),
        candidate("renamed", 10, renamed),
        candidate("same-label", 10, threadA),
      ],
      expected: ["first", "same-label"],
    },
    {
      name: "keeps one view for each of two work scopes",
      carried: [],
      page: [candidate("scope-a", 10, threadA), candidate("scope-b", 10, otherScope)],
      expected: ["scope-a", "scope-b"],
    },
    {
      name: "keeps a capture with no view out of a work scope that has a view",
      carried: [],
      page: [
        candidate("with-view", 10, threadA),
        { ...candidate("no-view", 10), workScopeId: decodeWorkScopeId("work-a") },
      ],
      expected: ["with-view"],
    },
  ])("planBatch $name", ({ carried, page, expected }) => {
    expect(planBatch(carried, page).map((input) => input.sourceUnitId)).toEqual(expected);
  });

  const linkedA = held("linked-a", "project-a", "eligible");
  const linkedB = held("linked-b", "project-a", "eligible");
  const unlinked = held("unlinked", "project-b", "eligible");

  it.each<{
    name: string;
    inputs: ReadonlyArray<HeldInput>;
    projects: ReadonlyArray<string>;
    expected: ReturnType<typeof planReclaim>;
  }>([
    {
      name: "carries every input when the new holder links all projects",
      inputs: [linkedA, linkedB],
      projects: ["project-a"],
      expected: { carry: [linkedA, linkedB], release: [], settle: [] },
    },
    {
      name: "carries linked inputs and releases the others",
      inputs: [linkedA, unlinked],
      projects: ["project-a"],
      expected: { carry: [linkedA], release: [unlinked.sourceUnitId], settle: [] },
    },
    {
      name: "releases every input when the new holder links no project",
      inputs: [linkedA, unlinked],
      projects: ["project-c"],
      expected: { carry: [], release: [linkedA.sourceUnitId, unlinked.sourceUnitId], settle: [] },
    },
    {
      name: "settles deleted and suppressed inputs in any project",
      inputs: [
        held("deleted", "project-a", "deleted"),
        held("suppressed", "project-b", "suppressed"),
      ],
      projects: ["project-a"],
      expected: {
        carry: [],
        release: [],
        settle: [
          { sourceUnitId: decodeSourceUnitId("deleted"), standing: "deleted" },
          { sourceUnitId: decodeSourceUnitId("suppressed"), standing: "suppressed" },
        ],
      },
    },
  ])("planReclaim $name", ({ inputs, projects, expected }) => {
    expect(
      planReclaim(inputs, new Set(projects.map((project) => decodeProjectId(project)))),
    ).toEqual(expected);
  });

  it.each<{ name: string; right: WorkScope; expected: boolean }>([
    { name: "matches a renamed thread", right: renamed, expected: true },
    {
      name: "refuses another branch",
      right: view("work-a", "Thread A", { branch: "release" }),
      expected: false,
    },
    {
      name: "refuses another thread",
      right: view("work-a", "Thread A", { threadId: "thread-b" }),
      expected: false,
    },
  ])("sameWorkScope $name", ({ right, expected }) => {
    expect(sameWorkScope(threadA, right)).toBe(expected);
  });

  it("workScopeIdentityOf reads the view, derives a viewless scope, and has no scope without an id", () => {
    const identity = {
      workScopeId: "work-a",
      sharedProjectId: "project-a",
      environmentId: "environment-a",
      threadId: "thread-a",
    };
    expect(
      workScopeIdentityOf(
        manifest({
          workScopeId: "work-a",
          workScope: { ...identity, branch: "main", label: "Thread A" },
        }),
      ),
    ).toEqual({ ...identity, branch: "main" });
    expect(workScopeIdentityOf(manifest({ workScopeId: "work-a" }))).toEqual({
      ...identity,
      branch: null,
    });
    expect(workScopeIdentityOf(manifest({}))).toBeNull();
  });

  const utcNight = decodeRoutineSchedule({ localTime: "02:00", timeZone: "UTC" });

  it.each<{ name: string; schedule: RoutineSchedule; at: string; expected: string }>([
    {
      name: "keeps the previous night 1 ms before the slot",
      schedule: utcNight,
      at: "2026-12-01T01:59:59.999Z",
      expected: "UTC:2026-11-30",
    },
    {
      name: "starts the night at the slot",
      schedule: utcNight,
      at: "2026-12-01T02:00:00Z",
      expected: "UTC:2026-12-01",
    },
    {
      name: "uses the local date of a zone ahead of UTC",
      schedule: decodeRoutineSchedule({ localTime: "00:30", timeZone: "Asia/Tokyo" }),
      at: "2026-11-15T16:00:00Z",
      expected: "Asia/Tokyo:2026-11-16",
    },
    {
      name: "uses the local date of a zone behind UTC",
      schedule: decodeRoutineSchedule({ localTime: "00:30", timeZone: "America/Los_Angeles" }),
      at: "2026-11-16T01:00:00Z",
      expected: "America/Los_Angeles:2026-11-15",
    },
  ])("nightKeyAt $name", ({ schedule, at, expected }) => {
    expect(nightKeyAt(schedule, Date.parse(at))).toBe(expected);
  });

  it.each<{
    name: string;
    schedule: RoutineSchedule;
    at: string;
    witness: string | null;
    nextDueAt: string;
  }>([
    {
      name: "leaves today's slot due before it",
      schedule: utcNight,
      at: "2026-11-16T01:59:59.999Z",
      witness: null,
      nextDueAt: "2026-11-16T02:00:00Z",
    },
    {
      name: "moves the first pass to the next slot at the slot",
      schedule: utcNight,
      at: "2026-11-16T02:00:00Z",
      witness: "UTC:2026-11-16",
      nextDueAt: "2026-11-17T02:00:00Z",
    },
    {
      name: "moves the first pass to the next slot after the slot",
      schedule: utcNight,
      at: "2026-11-16T07:00:00Z",
      witness: "UTC:2026-11-16",
      nextDueAt: "2026-11-17T02:00:00Z",
    },
    {
      name: "moves the first pass after a schedule change to another zone past its slot",
      schedule: decodeRoutineSchedule({ localTime: "02:00", timeZone: "Asia/Tokyo" }),
      at: "2026-11-16T07:00:00Z",
      witness: "Asia/Tokyo:2026-11-16",
      nextDueAt: "2026-11-16T17:00:00Z",
    },
  ])("witnessAtTurnOn $name", ({ schedule, at, witness, nextDueAt }) => {
    const nowEpochMs = Date.parse(at);
    const written = witnessAtTurnOn(schedule, nowEpochMs);
    expect(written).toBe(witness);
    expect(nightlyDue(schedule, { nowEpochMs, lastDueKey: written })).toEqual({
      kind: "not-due",
      nextDueAtEpochMs: Date.parse(nextDueAt),
    });
  });

  it.each<{ name: string; state: PassState; event: PassEvent; expected: PassState }>([
    {
      name: "keeps a pass running after a batch that processed an input",
      state: { _tag: "running" },
      event: { kind: "batch-published", processed: 1 },
      expected: { _tag: "running" },
    },
    {
      name: "stops a pass after a batch that processed nothing",
      state: { _tag: "running" },
      event: { kind: "batch-published", processed: 0 },
      expected: { _tag: "stopped", reason: "no-progress" },
    },
    {
      name: "ends a pass as done when its pool is empty",
      state: { _tag: "running" },
      event: { kind: "pool-empty" },
      expected: { _tag: "done" },
    },
    {
      name: "replaces a pass at the next night",
      state: { _tag: "running" },
      event: { kind: "next-night" },
      expected: { _tag: "stopped", reason: "replaced" },
    },
    {
      name: "cancels a pass when Day dream turns off",
      state: { _tag: "running" },
      event: { kind: "routine-disabled" },
      expected: { _tag: "cancelled" },
    },
    {
      name: "keeps a cancelled pass cancelled after a late batch",
      state: { _tag: "cancelled" },
      event: { kind: "batch-published", processed: 3 },
      expected: { _tag: "cancelled" },
    },
    {
      name: "keeps a running pass open when failed or ineligible inputs settled terminally",
      state: { _tag: "running" },
      event: { kind: "batch-published", processed: 0, failed: 2, ineligible: 0, cancelled: 0 },
      expected: { _tag: "running" },
    },
    {
      name: "stops a running pass when only cancelled inputs were reported",
      state: { _tag: "running" },
      event: { kind: "batch-published", processed: 0, failed: 0, ineligible: 0, cancelled: 3 },
      expected: { _tag: "stopped", reason: "no-progress" },
    },
    {
      name: "keeps a stopped pass stopped when Day dream turns off",
      state: { _tag: "stopped", reason: "no-progress" },
      event: { kind: "routine-disabled" },
      expected: { _tag: "stopped", reason: "no-progress" },
    },
  ])("nextPassState $name", ({ state, event, expected }) => {
    expect(nextPassState(state, event)).toEqual(expected);
  });

  it("batchAdvancedPass counts terminal outcomes without letting cancellations spin a pass [control:sco-s3-pass-atomic-advance]", () => {
    expect(DAY_DREAM_CONTEXT_BOUNDS).toEqual({ maxRecords: 48, maxBytes: 16_384 });
    expect([
      batchAdvancedPass({ processed: 1, failed: 0, ineligible: 0, cancelled: 0 }),
      batchAdvancedPass({ processed: 0, failed: 1, ineligible: 0, cancelled: 0 }),
      batchAdvancedPass({ processed: 0, failed: 0, ineligible: 1, cancelled: 0 }),
      batchAdvancedPass({ processed: 0, failed: 0, ineligible: 0, cancelled: 2 }),
      batchAdvancedPass({ processed: 0, failed: 0, ineligible: 0, cancelled: 0 }),
    ]).toEqual([true, true, true, false, false]);
  });
});
