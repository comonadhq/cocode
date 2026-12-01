import { type EnvironmentId, NonNegativeInt } from "@cocode/contracts";
import * as Sc from "@cocode/contracts/sharedContext";
import { stableStringify } from "@cocode/shared/relaySigning";
import * as Routine from "@cocode/shared/sharedContext/routine";
import { and, desc, eq, getColumns, gte, inArray, isNull, lte, type SQL, sql } from "drizzle-orm";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as RelayDb from "../db.ts";
import type { PersistenceFailure, RecordFacts } from "./recordFacts.ts";
import type { SharedContextLedgerPersistenceError } from "./SharedContextLedger.ts";
import * as Tables from "./schema.ts";

const Sources = Tables.relayScSources;
const RunInputs = Tables.relayScRunInputs;
const Runs = Tables.relayScRuns;
const Passes = Tables.relayScPasses;
const Suppressions = Tables.relayScSuppressions;

type RunRow = typeof Tables.relayScRuns.$inferSelect;
type Persisted<A> = Effect.Effect<A, SharedContextLedgerPersistenceError>;
type EndedPassState = Exclude<Sc.PassState, { readonly _tag: "running" }>;
type InputSettlement = Pick<
  typeof Tables.relayScRunInputs.$inferInsert,
  "outcome" | "outcomeReason" | "outcomeDetail"
>;

interface PassWrite {
  readonly accountId: Sc.AccountId;
  readonly revision: Sc.AccountRevision;
  readonly relayNowIso: string;
  readonly changed: (ref: Sc.EntityRef) => Persisted<void>;
  readonly skipCommit: () => void;
}

interface ClaimScope {
  readonly environmentId: EnvironmentId;
  readonly credentialId: string;
  readonly projects: ReadonlySet<Sc.SharedProjectId>;
  readonly linkedProjects: ReadonlySet<Sc.SharedProjectId>;
  readonly schedule: Sc.RoutineSchedule;
}

interface RequestScope {
  readonly schedule: Sc.RoutineSchedule;
  readonly linkedProjects: ReadonlySet<Sc.SharedProjectId>;
  readonly pendingReason: Sc.RunPendingReason;
}

interface RoutineSetting {
  readonly enabled: boolean;
  readonly schedule: Sc.RoutineSchedule;
}

const routineChange = (
  before: RoutineSetting,
  after: RoutineSetting,
): "disabled" | "enabled" | "rescheduled" | "unchanged" => {
  if (!after.enabled) return "disabled";
  if (!before.enabled) return "enabled";
  return before.schedule.localTime === after.schedule.localTime &&
    before.schedule.timeZone === after.schedule.timeZone
    ? "unchanged"
    : "rescheduled";
};

type PassClaim =
  | {
      readonly _tag: "claimed";
      readonly row: RunRow;
      readonly inputs: ReadonlyArray<Sc.EvidenceRef>;
      readonly contextRecords: ReadonlyArray<Sc.SharedRecord>;
      readonly claimEpoch: Sc.ClaimEpoch;
      readonly leaseExpiresAt: string;
    }
  | Extract<Sc.ClaimResult, { readonly _tag: "held-by-other" | "nothing-due" }>;

const StoredPass = Schema.Struct({
  passId: Sc.DayDreamPassId,
  dueKey: Schema.String,
  nightKey: Schema.String,
  windowFrom: Schema.String,
  windowTo: Schema.String,
  state: Sc.PassState,
});
type StoredPass = typeof StoredPass.Type;
const decodeStoredPasses = Schema.decodeUnknownEffect(Schema.Array(StoredPass));

const StoredBatch = Schema.Struct({
  runId: Sc.DayDreamRunId,
  state: Sc.RunState,
  claimCredentialId: Schema.NullOr(Schema.String),
  claimEpoch: NonNegativeInt,
  claimPlanRefs: Schema.Array(Tables.ClaimPlanRef),
});
const decodeStoredBatch = Schema.decodeUnknownEffect(StoredBatch);
const decodeOpenRuns = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      runId: Sc.DayDreamRunId,
      passId: Schema.NullOr(Sc.DayDreamPassId),
      state: Sc.RunState,
    }),
  ),
);

interface OpenBatch {
  readonly row: RunRow;
  readonly view: typeof StoredBatch.Type;
}

interface OpenPass {
  readonly pass: StoredPass;
  readonly batch: OpenBatch | null;
}

const PoolRow = Schema.Struct({
  sourceUnitId: Sc.SourceUnitId,
  sharedProjectId: Sc.SharedProjectId,
  byteLength: Schema.Number,
  workScopeId: Schema.NullOr(Sc.WorkScopeId),
  workScope: Schema.NullOr(Sc.WorkScope),
});
const decodePoolRows = Schema.decodeUnknownEffect(Schema.Array(PoolRow));
const decodeHeldRows = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      ...PoolRow.fields,
      standing: Schema.Literals(["eligible", "deleted", "suppressed"]),
    }),
  ),
);
const SkipKind = Schema.Literals(["runtime", "echo", "unknown", "too-large"]);
const decodeSkipRows = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ sourceUnitId: Sc.SourceUnitId, skip: SkipKind })),
);
const decodePaceRows = Schema.decodeUnknownEffect(
  Schema.Tuple([
    Schema.Struct({
      count: Schema.Number,
      firstMs: Schema.NullOr(Schema.Number),
      lastMs: Schema.NullOr(Schema.Number),
      nowMs: Schema.Number,
    }),
  ]),
);
const decodeCountRows = Schema.decodeUnknownEffect(
  Schema.Tuple([Schema.Struct({ count: Schema.Number })]),
);
const decodeOutcomeCounts = Schema.decodeUnknownEffect(Schema.Tuple([Sc.PassOutcomeCounts]));
const decodeClaimEpoch = Schema.decodeEffect(Sc.ClaimEpoch);
const decodeRunId = Schema.decodeEffect(Sc.DayDreamRunId);
const decodePassId = Schema.decodeEffect(Sc.DayDreamPassId);

const OVERVIEW_PASS_LIMIT = 20;
const ListedPass = Schema.Struct({
  passId: Sc.DayDreamPass.fields.passId,
  purpose: Sc.DayDreamPass.fields.purpose,
  dueKey: Sc.DayDreamPass.fields.dueKey,
  state: Sc.DayDreamPass.fields.state,
  requestedAt: Sc.DayDreamPass.fields.requestedAt,
  total: Sc.DayDreamPass.fields.total,
  joinedRequests: Sc.DayDreamPass.fields.joinedRequests,
});
const decodeListedPasses = Schema.decodeUnknownEffect(Schema.Array(ListedPass));
const decodePassTallies = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      passId: Sc.DayDreamPassId,
      batches: Sc.DayDreamPass.fields.batches,
      outcomes: Sc.PassOutcomeCounts,
    }),
  ),
);
const decodeOpenBatches = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      runId: Sc.DayDreamRunId,
      state: Sc.RunState,
      leaseExpiresAt: Schema.NullOr(Schema.String),
    }),
  ),
);
const decodeBatchLines = Schema.decodeUnknownEffect(Schema.Array(Sc.DayDreamBatchLine));

const formatIsoLease = (value: string): string => {
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? value : DateTime.formatIso(DateTime.makeUnsafe(parsed));
};

export const authoritativeLease = (
  leaseColumn: string | null | undefined,
  stateLease: string,
): string =>
  leaseColumn === null || leaseColumn === undefined ? stateLease : formatIsoLease(leaseColumn);

export const authoritativeRunState = (row: {
  readonly state: Sc.RunState;
  readonly leaseExpiresAt: string | null | undefined;
}): Sc.RunState =>
  row.state._tag === "claimed" && row.leaseExpiresAt !== null && row.leaseExpiresAt !== undefined
    ? {
        ...row.state,
        leaseExpiresAt: formatIsoLease(row.leaseExpiresAt) as typeof row.state.leaseExpiresAt,
      }
    : row.state;

const tallyOf = (outcome: keyof Sc.PassOutcomeCounts) =>
  sql`(count(*) FILTER (WHERE ${RunInputs.outcome} = ${outcome}))::int`;
const outcomeTally = {
  processed: tallyOf("processed"),
  failed: tallyOf("failed"),
  ineligible: tallyOf("ineligible"),
  cancelled: tallyOf("cancelled"),
};
const NO_OUTCOMES: Sc.PassOutcomeCounts = { processed: 0, failed: 0, ineligible: 0, cancelled: 0 };

const withPendingReason = (state: Sc.RunState, reason: Sc.RunPendingReason): Sc.RunState =>
  state._tag === "pending" ? { _tag: "pending", reason } : state;

const skipSettlement = (skip: typeof SkipKind.Type): InputSettlement => {
  switch (skip) {
    case "runtime":
      return { outcome: "ineligible", outcomeReason: "runtime-origin", outcomeDetail: null };
    case "echo":
      return { outcome: "ineligible", outcomeReason: "echo-origin", outcomeDetail: null };
    case "unknown":
      return { outcome: "failed", outcomeReason: "unavailable", outcomeDetail: null };
    case "too-large":
      return { outcome: "ineligible", outcomeReason: "budget", outcomeDetail: "too-large" };
  }
};

const planPage = (page: ReadonlyArray<typeof PoolRow.Type>) => {
  const rows = new Map(page.map((row) => [row.sourceUnitId, row]));
  return Routine.planBatch([], page).flatMap(({ sourceUnitId }) => {
    const row = rows.get(sourceUnitId);
    return row === undefined ? [] : [row];
  });
};

const isoAt = (epochMs: number) => DateTime.formatIso(DateTime.makeUnsafe(epochMs));

const nothingDue = (nextDueAtEpochMs: number | null): PassClaim =>
  nextDueAtEpochMs === null
    ? { _tag: "nothing-due" }
    : { _tag: "nothing-due", nextDueAt: isoAt(nextDueAtEpochMs) };

const suppressedSource = sql`EXISTS (SELECT 1 FROM ${Suppressions} WHERE ${Suppressions.state} = 'active' AND sc_account_json_keys(${Suppressions.accountId}, ${Suppressions.unitIds}, NULL) && ARRAY[${Sources.accountId} || chr(31) || ${Sources.sourceUnitId}] AND ${Suppressions.accountId} || '' = ${Sources.accountId})`;
const settledSource = sql`EXISTS (SELECT 1 FROM ${RunInputs} WHERE ${RunInputs.accountId} = ${Sources.accountId} AND ${RunInputs.sourceUnitId} = ${Sources.sourceUnitId} AND (${RunInputs.outcome} = 'processed' OR (${RunInputs.outcome} = 'ineligible' AND (${RunInputs.outcomeReason} IN ('runtime-origin', 'echo-origin') OR ${RunInputs.outcomeDetail} = 'too-large'))))`;
const attemptedSource = sql`EXISTS (SELECT 1 FROM ${RunInputs} WHERE ${RunInputs.accountId} = ${Sources.accountId} AND ${RunInputs.sourceUnitId} = ${Sources.sourceUnitId} AND ${RunInputs.outcome} IN ('failed', 'ineligible'))`;
const attemptedOnNight = (nightKey: string) =>
  sql`EXISTS (SELECT 1 FROM ${RunInputs} INNER JOIN ${Runs} ON ${Runs.accountId} = ${RunInputs.accountId} AND ${Runs.runId} = ${RunInputs.runId} INNER JOIN ${Passes} ON ${Passes.accountId} = ${Runs.accountId} AND ${Passes.passId} = ${Runs.passId} WHERE ${RunInputs.accountId} = ${Sources.accountId} AND ${RunInputs.sourceUnitId} = ${Sources.sourceUnitId} AND ${Passes.nightKey} = ${nightKey} AND (${RunInputs.outcome} IS NULL OR ${RunInputs.outcome} IN ('failed', 'ineligible')))`;
const runtimeSource = sql`${Sources.manifest}->>'sourceClass' = 'runtime-guidance'`;
const echoSource = sql`(${Sources.manifest}->>'sourceClass' = 'echo' OR jsonb_array_length(coalesce(${Sources.manifest}->'copiedFrom', '[]'::jsonb)) > 0 OR jsonb_array_length(coalesce(${Sources.manifest}->'copiedSources', '[]'::jsonb)) > 0)`;
const unknownSource = sql`${Sources.manifest}->>'sourceClass' = 'unknown'`;
const tooLargeSource = sql`(${Sources.byteLength} > ${Routine.DAY_DREAM_BOUNDS.maxInputBytes} OR coalesce((${Sources.manifest}->'fragment'->>'count')::int, 1) > 1)`;
const skippedSource = sql`(${runtimeSource} OR ${echoSource} OR ${unknownSource} OR ${tooLargeSource})`;

const unsettledInWindow = (
  accountId: Sc.AccountId,
  pass: Pick<StoredPass, "windowFrom" | "windowTo" | "nightKey">,
  projects: ReadonlySet<Sc.SharedProjectId>,
) =>
  and(
    eq(Sources.accountId, accountId),
    eq(Sources.state, "published"),
    gte(Sources.publishedTime, pass.windowFrom),
    lte(Sources.publishedTime, pass.windowTo),
    inArray(Sources.sharedProjectId, [...projects]),
    sql`NOT ${suppressedSource}`,
    sql`NOT ${settledSource}`,
    sql`NOT ${attemptedOnNight(pass.nightKey)}`,
  );

const poolColumns = {
  sourceUnitId: Sources.sourceUnitId,
  sharedProjectId: Sources.sharedProjectId,
  byteLength: Sources.byteLength,
  workScopeId: sql`${Sources.manifest}->'workScopeId'`,
  workScope: sql`${Sources.manifest}->'workScope'`,
};

export const make = Effect.fn("DayDreamPasses.make")(function* (
  failed: PersistenceFailure,
  recordFacts: RecordFacts,
) {
  const db = yield* RelayDb.RelayDb;
  const random = yield* SecureRandom.SecureRandom;

  const runKey = (accountId: Sc.AccountId, runId: string) =>
    and(eq(Runs.accountId, accountId), eq(Runs.runId, runId));
  const passKey = (accountId: Sc.AccountId, passId: Sc.DayDreamPassId) =>
    and(eq(Passes.accountId, accountId), eq(Passes.passId, passId));

  const readBatchStarts = Effect.fn("relay.shared_context.pass_batch_starts")(function* (
    accountId: Sc.AccountId,
    now: SQL,
  ) {
    const rows = yield* db
      .select({
        count: sql`count(*)::int`,
        firstMs: sql`floor(extract(epoch FROM min(${Runs.startedAt})) * 1000)::float8`,
        lastMs: sql`floor(extract(epoch FROM max(${Runs.startedAt})) * 1000)::float8`,
        nowMs: sql`floor(extract(epoch FROM ${now}) * 1000)::float8`,
      })
      .from(Runs)
      .where(
        and(eq(Runs.accountId, accountId), sql`${Runs.startedAt} > ${now} - interval '24 hours'`),
      )
      .pipe(
        Effect.mapError(failed("read-batch-starts")),
        Effect.flatMap((rows) =>
          decodePaceRows(rows).pipe(Effect.mapError(failed("parse-batch-starts"))),
        ),
      );
    const [{ count, firstMs, lastMs, nowMs }] = rows;
    const starts: Routine.BatchStarts =
      firstMs === null || lastMs === null
        ? null
        : { count, firstEpochMs: firstMs, lastEpochMs: lastMs };
    return { starts, nowMs };
  });

  const readOpen = Effect.fn("relay.shared_context.pass_open")(function* (accountId: Sc.AccountId) {
    const [pass] = yield* db
      .select()
      .from(Passes)
      .where(and(eq(Passes.accountId, accountId), sql`${Passes.state}->>'_tag' = 'running'`))
      .limit(1)
      .pipe(
        Effect.mapError(failed("read-open-pass")),
        Effect.flatMap((rows) =>
          decodeStoredPasses(rows).pipe(Effect.mapError(failed("parse-pass"))),
        ),
      );
    if (pass === undefined) return null;
    const [row] = yield* db
      .select()
      .from(Runs)
      .where(
        and(
          eq(Runs.accountId, accountId),
          eq(Runs.passId, pass.passId),
          sql`${Runs.state}->>'_tag' IN ('pending', 'claimed')`,
        ),
      )
      .limit(1)
      .pipe(Effect.mapError(failed("read-open-batch")));
    if (row === undefined) return { pass, batch: null } satisfies OpenPass;
    const view = yield* decodeStoredBatch(row).pipe(Effect.mapError(failed("parse-open-batch")));
    return { pass, batch: { row, view } } satisfies OpenPass;
  });

  const countSelectable = Effect.fn("relay.shared_context.pass_total")(function* (
    accountId: Sc.AccountId,
    pass: Pick<StoredPass, "windowFrom" | "windowTo" | "nightKey">,
    projects: ReadonlySet<Sc.SharedProjectId>,
  ) {
    if (projects.size === 0) return 0;
    const [{ count }] = yield* db
      .select({ count: sql`count(*)::int` })
      .from(Sources)
      .where(and(unsettledInWindow(accountId, pass, projects), sql`NOT ${skippedSource}`))
      .pipe(
        Effect.mapError(failed("count-pass-pool")),
        Effect.flatMap((rows) =>
          decodeCountRows(rows).pipe(Effect.mapError(failed("parse-pass-pool-count"))),
        ),
      );
    return count;
  });

  const startPass = Effect.fn("relay.shared_context.pass_start")(function* (
    write: PassWrite,
    input: {
      readonly dueKey: string;
      readonly nightKey: string;
      readonly linkedProjects: ReadonlySet<Sc.SharedProjectId>;
    },
  ) {
    const passId = yield* random
      .uuidV4()
      .pipe(Effect.flatMap(decodePassId), Effect.mapError(failed("pass-identity")));
    const window = {
      windowFrom: isoAt(Date.parse(write.relayNowIso) - Routine.DAY_DREAM_PACE.windowMs),
      windowTo: write.relayNowIso,
      nightKey: input.nightKey,
    };
    const total = yield* countSelectable(write.accountId, window, input.linkedProjects);
    const rows = yield* db
      .insert(Passes)
      .values({
        accountId: write.accountId,
        passId,
        purpose: "day-dream",
        dueKey: input.dueKey,
        ...window,
        total,
        state: { _tag: "running" },
        requestedAt: write.relayNowIso,
        changedAt: write.revision,
      })
      .onConflictDoNothing({ target: [Passes.accountId, Passes.purpose, Passes.dueKey] })
      .returning()
      .pipe(
        Effect.mapError(failed("start-pass")),
        Effect.flatMap((rows) =>
          decodeStoredPasses(rows).pipe(Effect.mapError(failed("parse-pass"))),
        ),
      );
    const [pass] = rows;
    if (pass !== undefined) yield* write.changed({ _tag: "controls" });
    return pass ?? null;
  });

  const insertBatch = Effect.fn("relay.shared_context.pass_insert_batch")(function* (
    write: PassWrite,
    pass: StoredPass,
    state: Sc.RunState,
  ) {
    const runId = yield* random
      .uuidV4()
      .pipe(Effect.flatMap(decodeRunId), Effect.mapError(failed("run-identity")));
    const insert = (dueKey: string) =>
      db
        .insert(Runs)
        .values({
          accountId: write.accountId,
          runId,
          purpose: "day-dream",
          dueKey,
          state,
          changedAt: write.revision,
          requestedAt: write.relayNowIso,
          passId: pass.passId,
        })
        .onConflictDoNothing()
        .returning()
        .pipe(Effect.mapError(failed("create-batch")));
    const inserted = yield* insert(pass.dueKey);
    const [row] =
      inserted.length > 0 ? inserted : yield* insert(`followup:${pass.passId}:${write.revision}`);
    if (row === undefined) return yield* failed("create-batch")("batch due key taken");
    yield* write.changed({ _tag: "run", runId });
    return { row, runId };
  });

  const settleUnresolved = (
    write: PassWrite,
    runId: Sc.DayDreamRunId,
    settlement: InputSettlement,
  ) =>
    db
      .update(RunInputs)
      .set(settlement)
      .where(
        and(
          eq(RunInputs.accountId, write.accountId),
          eq(RunInputs.runId, runId),
          isNull(RunInputs.outcome),
        ),
      )
      .returning({ sourceUnitId: RunInputs.sourceUnitId })
      .pipe(Effect.mapError(failed("settle-batch-inputs")));

  const closeBatch = Effect.fn("relay.shared_context.pass_close_batch")(function* (
    write: PassWrite,
    runId: Sc.DayDreamRunId,
    state: Sc.RunState,
  ) {
    yield* db
      .update(Runs)
      .set({
        state,
        claimEnvironmentId: null,
        claimCredentialId: null,
        leaseExpiresAt: null,
        changedAt: write.revision,
      })
      .where(runKey(write.accountId, runId))
      .pipe(Effect.mapError(failed("close-batch")));
    yield* write.changed({ _tag: "run", runId });
  });

  const cancelBatch = Effect.fn("relay.shared_context.pass_cancel_batch")(function* (
    write: PassWrite,
    runId: Sc.DayDreamRunId,
  ) {
    const remaining = yield* settleUnresolved(write, runId, {
      outcome: "cancelled",
      outcomeReason: "disabled",
      outcomeDetail: null,
    });
    yield* closeBatch(write, runId, { _tag: "cancelled", remainingInputs: remaining.length });
  });

  const wakeBatch = Effect.fn("relay.shared_context.pass_wake_batch")(function* (
    write: PassWrite,
    runId: Sc.DayDreamRunId,
  ) {
    yield* db
      .update(Runs)
      .set({ changedAt: write.revision })
      .where(runKey(write.accountId, runId))
      .pipe(Effect.mapError(failed("enable-run")));
    yield* write.changed({ _tag: "run", runId });
  });

  const openRuns = Effect.fn("relay.shared_context.pass_open_runs")(function* (
    accountId: Sc.AccountId,
  ) {
    const rows = yield* db
      .select({ runId: Runs.runId, passId: Runs.passId, state: Runs.state })
      .from(Runs)
      .where(
        and(
          eq(Runs.accountId, accountId),
          sql`coalesce(${Runs.state}->>'_tag', '') NOT IN ('published', 'cancelled')`,
        ),
      )
      .orderBy(Runs.runId)
      .pipe(Effect.mapError(failed("read-open-runs")));
    return yield* decodeOpenRuns(rows).pipe(Effect.mapError(failed("parse-run")));
  });

  const endPass = Effect.fn("relay.shared_context.pass_end")(function* (
    write: PassWrite,
    open: OpenPass,
    state: EndedPassState,
  ) {
    const runId = open.batch?.view.runId;
    if (runId !== undefined) {
      switch (state._tag) {
        case "done":
          yield* closeBatch(write, runId, { _tag: "published", publishedAt: write.revision });
          break;
        case "stopped":
          yield* settleUnresolved(write, runId, {
            outcome: "failed",
            outcomeReason: "timeout",
            outcomeDetail: null,
          });
          yield* closeBatch(write, runId, { _tag: "cancelled", remainingInputs: 0 });
          break;
        case "cancelled":
          yield* cancelBatch(write, runId);
          break;
        default: {
          const unhandled: never = state;
          return unhandled;
        }
      }
    }
    yield* db
      .update(Passes)
      .set({ state, changedAt: write.revision })
      .where(passKey(write.accountId, open.pass.passId))
      .pipe(Effect.mapError(failed("end-pass")));
    yield* write.changed({ _tag: "controls" });
  });

  const endAfter = Effect.fn("relay.shared_context.pass_end_after")(function* (
    write: PassWrite,
    open: OpenPass,
    event: Routine.PassEvent,
  ) {
    const next = Routine.nextPassState(open.pass.state, event);
    if (next._tag !== "running") yield* endPass(write, open, next);
  });

  const readNightlyWitness = Effect.fn("relay.shared_context.pass_nightly_witness")(function* (
    accountId: Sc.AccountId,
  ) {
    const [row] = yield* db
      .select({ lastDueKey: Tables.relayScAccountControls.lastNightlyDueKey })
      .from(Tables.relayScAccountControls)
      .where(eq(Tables.relayScAccountControls.accountId, accountId))
      .pipe(Effect.mapError(failed("read-schedule-witness")));
    return row?.lastDueKey ?? null;
  });

  const recordNightlyWitness = Effect.fn("relay.shared_context.pass_record_witness")(function* (
    write: PassWrite,
    dueKey: string,
  ) {
    yield* db
      .update(Tables.relayScAccountControls)
      .set({ lastNightlyDueKey: dueKey, changedAt: write.revision })
      .where(eq(Tables.relayScAccountControls.accountId, write.accountId))
      .pipe(Effect.mapError(failed("record-schedule-witness")));
    yield* write.changed({ _tag: "controls" });
  });

  const heldInputs = Effect.fn("relay.shared_context.pass_held_inputs")(function* (
    accountId: Sc.AccountId,
    runId: Sc.DayDreamRunId,
  ) {
    const rows = yield* db
      .select({
        ...poolColumns,
        standing: sql`CASE WHEN ${Sources.state} <> 'published' THEN 'deleted' WHEN ${suppressedSource} THEN 'suppressed' ELSE 'eligible' END`,
      })
      .from(RunInputs)
      .innerJoin(
        Sources,
        and(
          eq(Sources.accountId, RunInputs.accountId),
          eq(Sources.sourceUnitId, RunInputs.sourceUnitId),
        ),
      )
      .where(
        and(
          eq(RunInputs.accountId, accountId),
          eq(RunInputs.runId, runId),
          isNull(RunInputs.outcome),
        ),
      )
      .orderBy(RunInputs.sourceUnitId)
      .pipe(Effect.mapError(failed("read-held-inputs")));
    return yield* decodeHeldRows(rows).pipe(Effect.mapError(failed("parse-held-inputs")));
  });

  const releaseHeld = Effect.fn("relay.shared_context.pass_release_held")(function* (
    write: PassWrite,
    runId: Sc.DayDreamRunId,
    plan: Routine.ReclaimPlan,
  ) {
    for (const standing of ["deleted", "suppressed"] as const) {
      const ids = plan.settle
        .filter((input) => input.standing === standing)
        .map((input) => input.sourceUnitId);
      if (ids.length === 0) continue;
      yield* db
        .update(RunInputs)
        .set(
          standing === "deleted"
            ? { outcome: "cancelled", outcomeReason: "deleted" }
            : { outcome: "ineligible", outcomeReason: "suppressed" },
        )
        .where(
          and(
            eq(RunInputs.accountId, write.accountId),
            eq(RunInputs.runId, runId),
            inArray(RunInputs.sourceUnitId, ids),
            isNull(RunInputs.outcome),
          ),
        )
        .pipe(Effect.mapError(failed("settle-held-inputs")));
    }
    if (plan.release.length > 0)
      yield* db
        .delete(RunInputs)
        .where(
          and(
            eq(RunInputs.accountId, write.accountId),
            eq(RunInputs.runId, runId),
            inArray(RunInputs.sourceUnitId, [...plan.release]),
            isNull(RunInputs.outcome),
          ),
        )
        .pipe(Effect.mapError(failed("release-held-inputs")));
    if (plan.carry.length === 0)
      yield* closeBatch(write, runId, { _tag: "cancelled", remainingInputs: 0 });
    else if (plan.settle.length > 0 || plan.release.length > 0)
      yield* write.changed({ _tag: "run", runId });
  });

  const takeOver = Effect.fn("relay.shared_context.pass_take_over")(function* (
    write: PassWrite,
    batch: OpenBatch | null,
    projects: ReadonlySet<Sc.SharedProjectId>,
  ) {
    if (batch === null || batch.view.state._tag !== "claimed") return { batch, carried: [] };
    const held = yield* heldInputs(write.accountId, batch.view.runId);
    const plan = Routine.planReclaim(held, projects);
    yield* releaseHeld(write, batch.view.runId, plan);
    return plan.carry.length > 0
      ? { batch, carried: held.filter((input) => plan.carry.includes(input)) }
      : { batch: null, carried: [] };
  });

  const poolPage = Effect.fn("relay.shared_context.pass_pool_page")(function* (
    accountId: Sc.AccountId,
    pass: StoredPass,
    projects: ReadonlySet<Sc.SharedProjectId>,
  ) {
    const rows = yield* db
      .select(poolColumns)
      .from(Sources)
      .where(and(unsettledInWindow(accountId, pass, projects), sql`NOT ${skippedSource}`))
      .orderBy(attemptedSource, desc(Sources.publishedTime), Sources.sourceUnitId)
      .limit(Routine.DAY_DREAM_PACE.poolPageSize)
      .pipe(Effect.mapError(failed("read-pass-pool")));
    return yield* decodePoolRows(rows).pipe(Effect.mapError(failed("parse-pass-pool")));
  });

  const skipPage = Effect.fn("relay.shared_context.pass_skip_page")(function* (
    accountId: Sc.AccountId,
    pass: StoredPass,
    projects: ReadonlySet<Sc.SharedProjectId>,
  ) {
    const rows = yield* db
      .select({
        sourceUnitId: Sources.sourceUnitId,
        skip: sql`CASE WHEN ${runtimeSource} THEN 'runtime' WHEN ${echoSource} THEN 'echo' WHEN ${tooLargeSource} THEN 'too-large' ELSE 'unknown' END`,
      })
      .from(Sources)
      .where(and(unsettledInWindow(accountId, pass, projects), skippedSource))
      .orderBy(desc(Sources.publishedTime), Sources.sourceUnitId)
      .limit(Routine.DAY_DREAM_PACE.skipAttachLimit)
      .pipe(Effect.mapError(failed("read-pass-skips")));
    return yield* decodeSkipRows(rows).pipe(Effect.mapError(failed("parse-pass-skips")));
  });

  const attachSkips = Effect.fn("relay.shared_context.pass_attach_skips")(function* (
    write: PassWrite,
    runId: Sc.DayDreamRunId,
    skips: Effect.Success<ReturnType<typeof skipPage>>,
  ) {
    if (skips.length === 0) return;
    yield* db
      .insert(RunInputs)
      .values(
        skips.map(({ sourceUnitId, skip }) => ({
          accountId: write.accountId,
          runId,
          sourceUnitId,
          ...skipSettlement(skip),
        })),
      )
      .onConflictDoNothing()
      .pipe(Effect.mapError(failed("attach-pass-skips")));
    yield* write.changed({ _tag: "run", runId });
  });

  const poolHasMore = Effect.fn("relay.shared_context.pass_pool_has_more")(function* (
    accountId: Sc.AccountId,
    pass: StoredPass,
    linkedProjects: ReadonlySet<Sc.SharedProjectId>,
  ) {
    if (linkedProjects.size === 0) return false;
    const rows = yield* db
      .select({ sourceUnitId: Sources.sourceUnitId })
      .from(Sources)
      .where(and(unsettledInWindow(accountId, pass, linkedProjects), sql`NOT ${skippedSource}`))
      .limit(1)
      .pipe(Effect.mapError(failed("read-pass-pool-rest")));
    return rows.length > 0;
  });

  const claimBatch = Effect.fn("relay.shared_context.pass_claim_batch")(function* (
    write: PassWrite,
    input: {
      readonly pass: StoredPass;
      readonly batch: OpenBatch | null;
      readonly selected: ReadonlyArray<typeof PoolRow.Type>;
      readonly scope: ClaimScope;
    },
  ) {
    const { pass, scope, selected } = input;
    const batch =
      input.batch === null
        ? yield* insertBatch(write, pass, { _tag: "pending", reason: "no-eligible-environment" })
        : { row: input.batch.row, runId: input.batch.view.runId };
    const { row, runId } = batch;
    yield* db
      .insert(RunInputs)
      .values(
        selected.map(({ sourceUnitId }) => ({ accountId: write.accountId, runId, sourceUnitId })),
      )
      .onConflictDoNothing()
      .pipe(Effect.mapError(failed("select-batch-inputs")));
    if (input.batch === null || input.batch.view.state._tag === "pending")
      yield* attachSkips(write, runId, yield* skipPage(write.accountId, pass, scope.projects));
    const batchProjects = new Set(selected.map((candidate) => candidate.sharedProjectId));
    const plans = yield* recordFacts.acceptedPlans(write.accountId, batchProjects);
    const workScopes = selected.flatMap((candidate) => {
      const workScopeId = candidate.workScope?.workScopeId ?? candidate.workScopeId;
      return workScopeId === null || workScopeId === undefined
        ? []
        : [{ sharedProjectId: candidate.sharedProjectId, workScopeId }];
    });
    const contextRecords = yield* recordFacts.dayDreamContext(write.accountId, {
      projects: batchProjects,
      acceptedPlans: plans.records,
      workScopes,
    });
    const claimEpoch = yield* decodeClaimEpoch(row.claimEpoch + 1).pipe(
      Effect.mapError(failed("claim-epoch")),
    );
    const leaseExpiresAt = isoAt(
      Date.parse(write.relayNowIso) + Routine.DAY_DREAM_BOUNDS.timeoutMs,
    );
    const [claimed] = yield* db
      .update(Runs)
      .set({
        state: { _tag: "claimed", environmentId: scope.environmentId, claimEpoch, leaseExpiresAt },
        claimEnvironmentId: scope.environmentId,
        claimCredentialId: scope.credentialId,
        claimEpoch,
        claimPlanRefs: plans.refs,
        leaseExpiresAt,
        startedAt: sql`coalesce(${Runs.startedAt}, ${write.relayNowIso}::timestamptz)`,
        changedAt: write.revision,
      })
      .where(runKey(write.accountId, runId))
      .returning()
      .pipe(Effect.mapError(failed("claim-batch")));
    if (claimed === undefined) return yield* failed("claim-batch")("batch missing");
    yield* write.changed({ _tag: "run", runId });
    return {
      _tag: "claimed",
      row: claimed,
      inputs: selected
        .map(({ sourceUnitId }) => ({ sourceUnitId }))
        .sort((left, right) =>
          left.sourceUnitId < right.sourceUnitId
            ? -1
            : left.sourceUnitId > right.sourceUnitId
              ? 1
              : 0,
        ),
      contextRecords,
      claimEpoch,
      leaseExpiresAt,
    } satisfies PassClaim;
  });

  const resumeBatch = Effect.fn("relay.shared_context.pass_resume_batch")(function* (
    accountId: Sc.AccountId,
    batch: OpenBatch,
    state: Extract<Sc.RunState, { readonly _tag: "claimed" }>,
    authorizedProjects: ReadonlySet<Sc.SharedProjectId>,
  ) {
    const rows = yield* db
      .select(poolColumns)
      .from(RunInputs)
      .innerJoin(
        Sources,
        and(
          eq(Sources.accountId, RunInputs.accountId),
          eq(Sources.sourceUnitId, RunInputs.sourceUnitId),
        ),
      )
      .where(
        and(
          eq(RunInputs.accountId, accountId),
          eq(RunInputs.runId, batch.view.runId),
          isNull(RunInputs.outcome),
        ),
      )
      .orderBy(RunInputs.sourceUnitId)
      .pipe(
        Effect.mapError(failed("read-held-inputs")),
        Effect.flatMap((held) =>
          decodePoolRows(held).pipe(Effect.mapError(failed("parse-held-inputs"))),
        ),
      );
    const inputs = rows.map(({ sourceUnitId }) => ({ sourceUnitId }));
    const baseline = batch.view.claimPlanRefs;
    const baselineProjects = new Set(baseline.map((entry) => entry.sharedProjectId));
    const plans = yield* recordFacts.acceptedPlans(accountId, baselineProjects);
    if (stableStringify(baseline) !== stableStringify(plans.refs))
      return { _tag: "nothing-due" } satisfies PassClaim;
    const allowedProjects = new Set(
      [...baselineProjects].filter((projectId) => authorizedProjects.has(projectId)),
    );
    const workScopes = rows.flatMap((candidate) => {
      if (!allowedProjects.has(candidate.sharedProjectId)) return [];
      const workScopeId = candidate.workScope?.workScopeId ?? candidate.workScopeId;
      return workScopeId === null || workScopeId === undefined
        ? []
        : [{ sharedProjectId: candidate.sharedProjectId, workScopeId }];
    });
    const contextRecords = yield* recordFacts.dayDreamContext(accountId, {
      projects: allowedProjects,
      acceptedPlans: plans.records.filter(
        (record) =>
          record.body._tag === "accepted-plan" && allowedProjects.has(record.body.sharedProjectId),
      ),
      workScopes,
    });
    return {
      _tag: "claimed",
      row: batch.row,
      inputs,
      contextRecords,
      claimEpoch: state.claimEpoch,
      leaseExpiresAt: authoritativeLease(batch.row.leaseExpiresAt, state.leaseExpiresAt),
    } satisfies PassClaim;
  });

  const claimUnder = Effect.fn("relay.shared_context.pass_claim_under_lock")(function* (
    write: PassWrite,
    scope: ClaimScope,
  ) {
    const nowEpochMs = Date.parse(write.relayNowIso);
    const { starts } = yield* readBatchStarts(
      write.accountId,
      sql`${write.relayNowIso}::timestamptz`,
    );
    const pace = Routine.paceGate(starts, nowEpochMs);
    if (pace.kind === "wait") return nothingDue(pace.untilEpochMs);
    let open = yield* readOpen(write.accountId);
    const live = open?.batch;
    if (
      live !== undefined &&
      live !== null &&
      live.view.state._tag === "claimed" &&
      Date.parse(authoritativeLease(live.row.leaseExpiresAt, live.view.state.leaseExpiresAt)) >
        nowEpochMs
    )
      return live.view.state.environmentId !== scope.environmentId ||
        live.view.claimCredentialId !== scope.credentialId
        ? ({ _tag: "held-by-other", runId: live.view.runId } satisfies PassClaim)
        : yield* resumeBatch(write.accountId, live, live.view.state, scope.projects);
    const lastDueKey = yield* readNightlyWitness(write.accountId);
    const due = Routine.nightlyDue(scope.schedule, { nowEpochMs, lastDueKey });
    const next = Routine.nightlyDue(scope.schedule, {
      nowEpochMs,
      lastDueKey: due.kind === "due" ? due.dueKey : lastDueKey,
    });
    const nextDueAtEpochMs = next.kind === "not-due" ? next.nextDueAtEpochMs : null;
    if (due.kind === "due") {
      yield* recordNightlyWitness(write, due.dueKey);
      if (open === null || open.pass.nightKey !== due.dueKey) {
        if (open !== null) yield* endAfter(write, open, { kind: "next-night" });
        const pass = yield* startPass(write, {
          dueKey: due.dueKey,
          nightKey: due.dueKey,
          linkedProjects: scope.linkedProjects,
        });
        open = pass === null ? null : { pass, batch: null };
      }
    }
    if (open === null) return nothingDue(nextDueAtEpochMs);
    const held = yield* takeOver(write, open.batch, scope.projects);
    const selected =
      held.carried.length > 0
        ? held.carried
        : planPage(yield* poolPage(write.accountId, open.pass, scope.projects));
    if (selected.length > 0)
      return yield* claimBatch(write, { pass: open.pass, batch: held.batch, selected, scope });
    const current: OpenPass = { pass: open.pass, batch: held.batch };
    const skips = yield* skipPage(write.accountId, open.pass, scope.projects);
    const ends = !(yield* poolHasMore(write.accountId, open.pass, scope.linkedProjects));
    if (skips.length > 0) {
      const runId =
        ends && current.batch !== null
          ? current.batch.view.runId
          : (yield* insertBatch(write, open.pass, {
              _tag: "published",
              publishedAt: write.revision,
            })).runId;
      yield* attachSkips(write, runId, skips);
    }
    if (ends) yield* endAfter(write, current, { kind: "pool-empty" });
    return nothingDue(nextDueAtEpochMs);
  });

  const runningView = Effect.fn("relay.shared_context.pass_running_view")(function* (
    accountId: Sc.AccountId,
    passId: Sc.DayDreamPassId,
    now: SQL,
    pendingReason: Sc.RunPendingReason,
  ) {
    const [open] = yield* db
      .select({ runId: Runs.runId, state: Runs.state, leaseExpiresAt: Runs.leaseExpiresAt })
      .from(Runs)
      .where(
        and(
          eq(Runs.accountId, accountId),
          eq(Runs.passId, passId),
          sql`${Runs.state}->>'_tag' IN ('pending', 'claimed')`,
        ),
      )
      .limit(1)
      .pipe(
        Effect.mapError(failed("read-open-batch")),
        Effect.flatMap((rows) =>
          decodeOpenBatches(rows).pipe(Effect.mapError(failed("parse-open-batch"))),
        ),
      );
    const openBatch =
      open === undefined
        ? {}
        : {
            openBatch: {
              runId: open.runId,
              state: withPendingReason(authoritativeRunState(open), pendingReason),
            },
          };
    if (pendingReason === "routine-disabled") return openBatch;
    const { starts, nowMs } = yield* readBatchStarts(accountId, now);
    const pace = Routine.paceGate(starts, nowMs);
    return {
      ...openBatch,
      nextBatchAt: isoAt(pace.kind === "wait" ? pace.untilEpochMs : nowMs),
    };
  });

  const passViews = Effect.fn("relay.shared_context.pass_views")(function* (
    accountId: Sc.AccountId,
    passes: ReadonlyArray<typeof ListedPass.Type>,
    now: SQL,
    pendingReason: Sc.RunPendingReason,
  ) {
    if (passes.length === 0) return [];
    const tallies = yield* db
      .select({
        passId: Runs.passId,
        batches: sql`count(DISTINCT ${Runs.runId})::int`,
        outcomes: outcomeTally,
      })
      .from(Runs)
      .leftJoin(
        RunInputs,
        and(eq(RunInputs.accountId, Runs.accountId), eq(RunInputs.runId, Runs.runId)),
      )
      .where(
        and(
          eq(Runs.accountId, accountId),
          inArray(
            Runs.passId,
            passes.map((pass) => pass.passId),
          ),
        ),
      )
      .groupBy(Runs.passId)
      .pipe(
        Effect.mapError(failed("read-pass-tallies")),
        Effect.flatMap((rows) =>
          decodePassTallies(rows).pipe(Effect.mapError(failed("parse-pass-tallies"))),
        ),
      );
    const running = passes.find((pass) => pass.state._tag === "running");
    const live =
      running === undefined
        ? undefined
        : yield* runningView(accountId, running.passId, now, pendingReason);
    return passes.map((pass): Sc.DayDreamPass => {
      const tally = tallies.find((row) => row.passId === pass.passId);
      return {
        ...pass,
        outcomes: tally?.outcomes ?? NO_OUTCOMES,
        batches: tally?.batches ?? 0,
        ...(pass === running ? live : undefined),
      };
    });
  });

  return {
    pace: Effect.fn("relay.shared_context.pass_pace")(function* (accountId: Sc.AccountId) {
      const { starts, nowMs } = yield* readBatchStarts(accountId, sql`statement_timestamp()`);
      return Routine.paceGate(starts, nowMs);
    }),
    nightlyStartHeld: Effect.fn("relay.shared_context.pass_nightly_start_held")(function* (
      accountId: Sc.AccountId,
      read: { readonly readAt: string; readonly passes: ReadonlyArray<Sc.DayDreamPass> },
    ) {
      const batch = read.passes.find((pass) => pass.state._tag === "running")?.openBatch;
      if (
        batch?.state._tag === "claimed" &&
        Date.parse(batch.state.leaseExpiresAt) > Date.parse(read.readAt)
      )
        return true;
      const { starts, nowMs } = yield* readBatchStarts(accountId, sql`${read.readAt}::timestamptz`);
      return Routine.paceGate(starts, nowMs).kind === "wait";
    }),
    claim: Effect.fn("relay.shared_context.pass_claim")(function* (
      write: PassWrite,
      scope: ClaimScope,
    ) {
      let wrote = false;
      const result = yield* claimUnder(
        {
          ...write,
          changed: (ref) =>
            Effect.suspend(() => {
              wrote = true;
              return write.changed(ref);
            }),
        },
        scope,
      );
      if (!wrote) write.skipCommit();
      return result;
    }),
    settle: Effect.fn("relay.shared_context.pass_settle")(function* (
      write: PassWrite,
      runId: Sc.DayDreamRunId,
    ) {
      const [pass] = yield* db
        .select(getColumns(Passes))
        .from(Passes)
        .innerJoin(Runs, and(eq(Runs.accountId, Passes.accountId), eq(Runs.passId, Passes.passId)))
        .where(runKey(write.accountId, runId))
        .limit(1)
        .pipe(
          Effect.mapError(failed("read-batch-pass")),
          Effect.flatMap((rows) =>
            decodeStoredPasses(rows).pipe(Effect.mapError(failed("parse-pass"))),
          ),
        );
      if (pass === undefined) return;
      const [outcomes] = yield* db
        .select(outcomeTally)
        .from(RunInputs)
        .where(and(eq(RunInputs.accountId, write.accountId), eq(RunInputs.runId, runId)))
        .pipe(
          Effect.mapError(failed("count-outcomes")),
          Effect.flatMap((rows) =>
            decodeOutcomeCounts(rows).pipe(Effect.mapError(failed("parse-outcomes"))),
          ),
        );
      yield* endAfter(write, { pass, batch: null }, { kind: "batch-published", ...outcomes });
    }),
    request: Effect.fn("relay.shared_context.pass_request")(function* (
      write: PassWrite,
      scope: RequestScope,
    ) {
      const pending: Sc.RunState = { _tag: "pending", reason: scope.pendingReason };
      const open = yield* readOpen(write.accountId);
      if (open !== null) {
        yield* db
          .update(Passes)
          .set({ joinedRequests: sql`${Passes.joinedRequests} + 1`, changedAt: write.revision })
          .where(passKey(write.accountId, open.pass.passId))
          .pipe(Effect.mapError(failed("join-pass")));
        yield* write.changed({ _tag: "controls" });
        if (open.batch === null)
          return {
            passId: open.pass.passId,
            row: (yield* insertBatch(write, open.pass, pending)).row,
          };
        const [joined] = yield* db
          .update(Runs)
          .set({ joinedRequests: sql`${Runs.joinedRequests} + 1`, changedAt: write.revision })
          .where(runKey(write.accountId, open.batch.view.runId))
          .returning()
          .pipe(Effect.mapError(failed("join-batch")));
        if (joined === undefined) return yield* failed("join-batch")("batch missing");
        const runId = yield* decodeRunId(joined.runId).pipe(Effect.mapError(failed("parse-batch")));
        yield* write.changed({ _tag: "run", runId });
        return { passId: open.pass.passId, row: joined };
      }
      const dueKey = `manual:${write.revision}`;
      const pass = yield* startPass(write, {
        dueKey,
        nightKey: Routine.nightKeyAt(scope.schedule, Date.parse(write.relayNowIso)) ?? dueKey,
        linkedProjects: scope.linkedProjects,
      });
      if (pass === null) return yield* failed("start-pass")("pass due key taken");
      return { passId: pass.passId, row: (yield* insertBatch(write, pass, pending)).row };
    }),
    setRoutine: Effect.fn("relay.shared_context.pass_set_routine")(function* (
      write: PassWrite,
      before: RoutineSetting,
      after: RoutineSetting,
    ) {
      const change = routineChange(before, after);
      if (change === "unchanged") return;
      const nowEpochMs = Date.parse(write.relayNowIso);
      const open = yield* readOpen(write.accountId);
      const ended: Routine.PassEvent | null =
        change === "disabled"
          ? { kind: "routine-disabled" }
          : change === "enabled" &&
              open?.pass.nightKey !== Routine.nightKeyAt(after.schedule, nowEpochMs)
            ? { kind: "next-night" }
            : null;
      if (open !== null && ended !== null) yield* endAfter(write, open, ended);
      const kept = ended === null ? open?.pass.passId : undefined;
      for (const run of yield* openRuns(write.accountId)) {
        if (run.passId !== kept) yield* cancelBatch(write, run.runId);
        else if (change === "enabled" && run.state._tag === "pending")
          yield* wakeBatch(write, run.runId);
      }
      if (change === "disabled") return;
      const witness = Routine.witnessAtTurnOn(after.schedule, nowEpochMs);
      if (witness !== null) yield* recordNightlyWitness(write, witness);
    }),
    list: Effect.fn("relay.shared_context.pass_list")(function* (
      accountId: Sc.AccountId,
      read: { readonly readAt: string; readonly pendingReason: Sc.RunPendingReason },
    ) {
      const passes = yield* db
        .select()
        .from(Passes)
        .where(eq(Passes.accountId, accountId))
        .orderBy(desc(Passes.requestedAt), Passes.passId)
        .limit(OVERVIEW_PASS_LIMIT)
        .pipe(
          Effect.mapError(failed("read-passes")),
          Effect.flatMap((rows) =>
            decodeListedPasses(rows).pipe(Effect.mapError(failed("parse-passes"))),
          ),
        );
      return yield* passViews(
        accountId,
        passes,
        sql`${read.readAt}::timestamptz`,
        read.pendingReason,
      );
    }),
    detail: Effect.fn("relay.shared_context.pass_detail")(function* (
      accountId: Sc.AccountId,
      passId: Sc.DayDreamPassId,
      pendingReason: Sc.RunPendingReason,
    ) {
      const stored = yield* db
        .select()
        .from(Passes)
        .where(passKey(accountId, passId))
        .limit(1)
        .pipe(
          Effect.mapError(failed("read-pass")),
          Effect.flatMap((rows) =>
            decodeListedPasses(rows).pipe(Effect.mapError(failed("parse-pass"))),
          ),
        );
      const [pass] = yield* passViews(accountId, stored, sql`statement_timestamp()`, pendingReason);
      if (pass === undefined) return null;
      const lines = yield* db
        .select({
          runId: Runs.runId,
          dueKey: Runs.dueKey,
          requestedAt: Runs.requestedAt,
          state: Runs.state,
          leaseExpiresAt: Runs.leaseExpiresAt,
          inputCount: sql`count(${RunInputs.sourceUnitId})::int`,
          outcomes: outcomeTally,
        })
        .from(Runs)
        .leftJoin(
          RunInputs,
          and(eq(RunInputs.accountId, Runs.accountId), eq(RunInputs.runId, Runs.runId)),
        )
        .where(and(eq(Runs.accountId, accountId), eq(Runs.passId, passId)))
        .groupBy(Runs.accountId, Runs.runId)
        .orderBy(sql`${Runs.requestedAt} desc nulls last`, Runs.runId)
        .pipe(
          Effect.mapError(failed("read-pass-batches")),
          Effect.flatMap((rows) =>
            decodeBatchLines(
              rows.map(({ requestedAt, leaseExpiresAt, state, ...line }) => ({
                ...line,
                state:
                  state._tag === "claimed" && leaseExpiresAt !== null
                    ? { ...state, leaseExpiresAt: formatIsoLease(leaseExpiresAt) }
                    : state,
                ...(requestedAt === null ? {} : { requestedAt }),
              })),
            ).pipe(Effect.mapError(failed("parse-pass-batches"))),
          ),
        );
      return {
        pass,
        batches: lines.map((line): Sc.DayDreamBatchLine => ({
          ...line,
          state: withPendingReason(line.state, pendingReason),
        })),
      };
    }),
  };
});
