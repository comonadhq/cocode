import { IsoDateTime } from "@cocode/contracts/baseSchemas";
import * as Sc from "@cocode/contracts/sharedContext";
import * as Routine from "@cocode/shared/sharedContext/routine";
import { and, eq } from "drizzle-orm";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as RelayDb from "../db.ts";
import { authoritativeRunState } from "./dayDreamPasses.ts";
import type { PersistenceFailure } from "./recordFacts.ts";
import { type AccountLedgerError, SharedContextRecoveryHold } from "./SharedContextLedger.ts";
import * as Tables from "./schema.ts";

export type OverviewMode =
  | { readonly kind: "legacy" }
  | { readonly kind: "summary"; readonly suppressionLimit: typeof Sc.OVERVIEW_SUPPRESSION_LIMIT };

export const OVERVIEW_STATEMENT_BUDGET = 4;
const OVERVIEW_RUN_LIMIT = 20;
const OVERVIEW_DELETION_LIMIT = 50;
const OVERVIEW_PASS_LIMIT = 20;

export const overviewMode = (query: Extract<Sc.AccountQuery, { readonly _tag: "overview" }>) =>
  query.summary === true
    ? ({
        kind: "summary",
        suppressionLimit: Sc.OVERVIEW_SUPPRESSION_LIMIT,
      } as const satisfies OverviewMode)
    : ({ kind: "legacy" } as const satisfies OverviewMode);

const CoreHead = Schema.Struct({
  revision: Sc.AccountRevision,
  epoch: Sc.SyncEpoch,
  recoveryHold: Schema.NullOr(
    Schema.Literals(["restore-epoch-unverified", "deletion-state-unverified"]),
  ),
});

const CoreControls = Schema.Struct({
  controls: Sc.AccountControlState,
  lastNightlyDueKey: Schema.NullOr(Schema.String),
});

const CoreUsage = Schema.Struct({
  storedBytes: Schema.Number,
  stagedBytes: Schema.Number,
  limitBytes: Schema.NullOr(Schema.Number),
});

const CoreEnvironmentLink = Schema.Struct({
  environmentId: Schema.String,
  environmentPublicKey: Schema.String,
  revokedAt: Schema.NullOr(Schema.String),
});

const CoreEnvironmentCredential = Schema.Struct({
  credentialId: Schema.String,
  environmentId: Schema.String,
  environmentPublicKey: Schema.String,
  revokedAt: Schema.NullOr(Schema.String),
});

const CoreEnvironmentSync = Schema.Struct({
  environmentId: Schema.String,
  bindingId: Schema.String,
  epoch: Schema.Number,
  revision: Schema.Number,
  receivedAt: Schema.String,
});

const CoreSuppressionRow = Schema.Struct({
  suppressionId: Schema.String,
  recordId: Schema.String,
  recordRevision: Schema.Number,
  unitIds: Schema.Array(Sc.SourceUnitId),
  claimFingerprint: Schema.String,
  state: Schema.Literals(["active", "reversed"]),
  changedAt: Schema.Number,
});

const CoreDeletionRow = Schema.Struct({
  deletionId: Schema.String,
  scope: Schema.Unknown,
  state: Schema.String,
  changedAt: Schema.Number,
  projectName: Schema.NullOr(Schema.String),
});

const CorePayload = Schema.Struct({
  head: Schema.NullOr(CoreHead),
  controls: Schema.NullOr(CoreControls),
  usage: Schema.NullOr(CoreUsage),
  readAt: IsoDateTime,
  sharedProjects: Schema.Array(Schema.Unknown),
  links: Schema.Array(Schema.Unknown),
  pendingRequests: Schema.Array(Schema.Unknown),
  reviewItems: Schema.Number,
  planProposals: Schema.Number,
  environmentLinks: Schema.Array(CoreEnvironmentLink),
  environmentCredentials: Schema.Array(CoreEnvironmentCredential),
  environmentSync: Schema.Array(CoreEnvironmentSync),
  deletions: Schema.Array(CoreDeletionRow),
  deletionsTotal: Schema.Number,
  suppressions: Schema.Array(CoreSuppressionRow),
  suppressionsTotal: Schema.Number,
  excludedThreads: Schema.Array(Sc.ThreadCaptureExclusion),
  batchControlReady: Schema.Boolean,
});
const decodeCoreRows = Schema.decodeUnknownEffect(
  Schema.Tuple([Schema.Struct({ payload: CorePayload })]),
);

const StoredRunRow = Schema.Struct({
  runId: Sc.DayDreamRun.fields.runId,
  purpose: Sc.DayDreamRun.fields.purpose,
  dueKey: Sc.DayDreamRun.fields.dueKey,
  state: Sc.DayDreamRun.fields.state,
  joinedRequests: Sc.DayDreamRun.fields.joinedRequests,
  leaseExpiresAt: Schema.NullOr(Schema.String),
  changedAt: Sc.AccountRevision,
  requestedAt: Schema.NullOr(IsoDateTime),
  passId: Schema.NullOr(Sc.DayDreamPassId),
});

const ResolvedRunInputRow = Schema.Struct({
  runId: Schema.String,
  sourceUnitId: Sc.SourceUnitId,
  outcome: Schema.NullOr(Schema.Literals(["processed", "failed", "ineligible", "cancelled"])),
  outcomeReason: Schema.NullOr(Schema.String),
  outcomeDetail: Schema.NullOr(Schema.String),
});

const RunsPayload = Schema.Struct({
  runs: Schema.Array(StoredRunRow),
  runsTotal: Schema.Number,
  runsTotalWithoutPass: Schema.Number,
  inputCounts: Schema.Array(
    Schema.Struct({
      runId: Schema.String,
      total: Schema.Number,
      processed: Schema.Number,
      failed: Schema.Number,
      ineligible: Schema.Number,
      cancelled: Schema.Number,
    }),
  ),
  resolvedInputCount: Schema.Number,
  resolvedInputs: Schema.Array(ResolvedRunInputRow),
});
const decodeRunsRows = Schema.decodeUnknownEffect(
  Schema.Tuple([Schema.Struct({ payload: RunsPayload })]),
);

const StoredPassRow = Schema.Struct({
  passId: Sc.DayDreamPass.fields.passId,
  purpose: Sc.DayDreamPass.fields.purpose,
  dueKey: Sc.DayDreamPass.fields.dueKey,
  state: Sc.DayDreamPass.fields.state,
  requestedAt: Sc.DayDreamPass.fields.requestedAt,
  total: Sc.DayDreamPass.fields.total,
  joinedRequests: Sc.DayDreamPass.fields.joinedRequests,
});

const OpenBatchRow = Schema.Struct({
  runId: Sc.DayDreamRunId,
  state: Sc.RunState,
  leaseExpiresAt: Schema.NullOr(Schema.String),
});

const PassTallyRow = Schema.Struct({
  passId: Sc.DayDreamPassId,
  batches: Schema.Number,
  outcomes: Sc.PassOutcomeCounts,
});

const PaceRow = Schema.Struct({
  count: Schema.Number,
  firstMs: Schema.NullOr(Schema.Number),
  lastMs: Schema.NullOr(Schema.Number),
  nowMs: Schema.Number,
});

const PassesPayload = Schema.Struct({
  passes: Schema.Array(StoredPassRow),
  tallies: Schema.Array(PassTallyRow),
  openBatch: Schema.NullOr(OpenBatchRow),
  pace: PaceRow,
});
const decodePassesRows = Schema.decodeUnknownEffect(
  Schema.Tuple([Schema.Struct({ payload: PassesPayload })]),
);

const decodeDueHit = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ hit: Schema.Number })),
);
const decodeSharedProjects = Schema.decodeUnknownEffect(Schema.Array(Sc.SharedProject));
const decodeProjectLinks = Schema.decodeUnknownEffect(Schema.Array(Sc.ProjectLink));
const decodePendingRequests = Schema.decodeUnknownEffect(Schema.Array(Sc.ControlRequest));
const decodeDeletions = Schema.decodeUnknownEffect(Schema.Array(Sc.Deletion));
const decodeSuppressions = Schema.decodeUnknownEffect(Schema.Array(Sc.Suppression));
const decodeEnvironments = Schema.decodeUnknownEffect(Schema.Array(Sc.EnvironmentBindingView));
const decodeDayDreamRun = Schema.decodeUnknownEffect(Sc.DayDreamRun);
const decodeCoreSuppressionRows = Schema.decodeUnknownEffect(Schema.Array(CoreSuppressionRow));
const decodeAccountOverview = Schema.decodeUnknownEffect(Sc.AccountOverview);

const NO_OUTCOMES: Sc.PassOutcomeCounts = { processed: 0, failed: 0, ineligible: 0, cancelled: 0 };

const currentPendingReason = (controls: Sc.AccountControlState): Sc.RunPendingReason =>
  controls.routine.enabled ? "no-eligible-environment" : "routine-disabled";

const withPendingReason = (state: Sc.RunState, reason: Sc.RunPendingReason): Sc.RunState =>
  state._tag === "pending" ? { _tag: "pending", reason } : state;

const isoAt = (epochMs: number) => DateTime.formatIso(DateTime.makeUnsafe(epochMs));

const inputOutcomeOf = (input: typeof ResolvedRunInputRow.Type) =>
  input.outcome === null
    ? []
    : [
        {
          input: { sourceUnitId: input.sourceUnitId },
          outcome: input.outcome,
          ...(input.outcomeReason === null ? {} : { reason: input.outcomeReason }),
          ...(input.outcomeDetail === null ? {} : { detail: input.outcomeDetail }),
        },
      ];

export interface OverviewRead {
  readonly read: (
    accountId: Sc.AccountId,
    mode: OverviewMode,
  ) => Effect.Effect<
    Extract<Sc.AccountQueryResult, { readonly _tag: "overview" | "not-enabled" }>,
    AccountLedgerError
  >;
  readonly suppressions: (
    accountId: Sc.AccountId,
    query: Sc.SuppressionsQuery,
  ) => Effect.Effect<
    Extract<Sc.AccountQueryResult, { readonly _tag: "suppressions" | "not-enabled" | "not-found" }>,
    AccountLedgerError
  >;
}

export interface OverviewReadOptions {
  readonly threadCaptureExclusion?: boolean;
  readonly batchControl?: boolean;
}

export const make = Effect.fn("OverviewRead.make")(function* (
  failed: PersistenceFailure,
  options?: OverviewReadOptions,
) {
  const db = yield* RelayDb.RelayDb;
  const transactions = yield* RelayDb.RelayTransactions;
  const Suppressions = Tables.relayScSuppressions;
  const threadCaptureExclusion = options?.threadCaptureExclusion ?? false;
  const batchControlOverride = options?.batchControl;

  const read = Effect.fn("relay.shared_context.overview_read")(function* (
    accountId: Sc.AccountId,
    mode: OverviewMode,
  ): Effect.fn.Return<
    Extract<Sc.AccountQueryResult, { readonly _tag: "overview" | "not-enabled" }>,
    AccountLedgerError
  > {
    const isSummary = mode.kind === "summary";
    const suppressionLimit = isSummary ? mode.suppressionLimit : null;

    return yield* transactions
      .withTransaction(
        Effect.gen(function* (): Effect.fn.Return<
          Extract<Sc.AccountQueryResult, { readonly _tag: "overview" | "not-enabled" }>,
          AccountLedgerError | import("effect/sql/SqlError").SqlError
        > {
          yield* db.$client.unsafe("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");

          // Statement 1: Core account state, lists, environments, deletions and suppressions from one snapshot.
          const [coreRow] = yield* db.$client
            .unsafe(
              `WITH
                head_row AS (
                  SELECT revision::double precision AS revision, epoch, recovery_hold AS "recoveryHold"
                  FROM relay_sc_account_heads WHERE account_id = $1 LIMIT 1
                ),
                ctrl_row AS (
                  SELECT controls, last_nightly_due_key AS "lastNightlyDueKey"
                  FROM relay_sc_account_controls WHERE account_id = $1 LIMIT 1
                ),
                usage_row AS (
                  SELECT
                    stored_bytes::double precision AS "storedBytes",
                    staged_bytes::double precision AS "stagedBytes",
                    limit_bytes::double precision AS "limitBytes"
                  FROM relay_sc_usage WHERE account_id = $1 LIMIT 1
                ),
                del_page AS (
                  SELECT d.deletion_id, d.scope, d.state, d.changed_at,
                    CASE WHEN d.scope->>'_tag' = 'shared-project'
                      THEN (SELECT sp.name FROM relay_sc_shared_projects sp
                            WHERE sp.account_id = $1 AND sp.shared_project_id = d.scope->>'sharedProjectId'
                            LIMIT 1)
                      ELSE NULL
                    END AS project_name
                  FROM relay_sc_deletions d
                  WHERE d.account_id = $1
                  ORDER BY d.changed_at DESC, d.deletion_id ASC
                  LIMIT $2::int
                ),
                sup_page AS (
                  SELECT suppression_id, record_id, record_revision, unit_ids, claim_fingerprint, state, changed_at
                  FROM relay_sc_suppressions
                  WHERE account_id = $1
                  ORDER BY changed_at DESC, suppression_id ASC
                  LIMIT $3::int
                )
              SELECT jsonb_build_object(
                'head', (SELECT to_jsonb(h) FROM head_row h),
                'controls', (SELECT to_jsonb(c) FROM ctrl_row c),
                'usage', (SELECT to_jsonb(u) FROM usage_row u),
                'readAt', to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
                'sharedProjects', COALESCE((
                  SELECT jsonb_agg(jsonb_build_object(
                    'sharedProjectId', shared_project_id,
                    'name', name,
                    'changedAt', changed_at::double precision
                  ))
                  FROM relay_sc_shared_projects
                  WHERE account_id = $1 AND deleted_at IS NULL
                ), '[]'::jsonb),
                'links', COALESCE((
                  SELECT jsonb_agg(jsonb_build_object(
                    'environmentId', environment_id,
                    'localProjectId', local_project_id,
                    'sharedProjectId', shared_project_id,
                    'generation', generation,
                    'state', state,
                    'captureEnabled', capture_enabled,
                    'captureChangedAt', changed_at::double precision
                  ))
                  FROM relay_sc_project_links
                  WHERE account_id = $1
                ), '[]'::jsonb),
                'pendingRequests', COALESCE((
                  SELECT jsonb_agg(jsonb_build_object(
                    'requestId', request_id,
                    'environmentId', environment_id,
                    'proposer', proposer,
                    'command', command,
                    'state', state,
                    'changedAt', changed_at::double precision
                  ) ORDER BY changed_at ASC, request_id ASC)
                  FROM relay_sc_control_requests
                  WHERE account_id = $1 AND state = 'pending'
                ), '[]'::jsonb),
                'reviewItems', (
                  SELECT count(*)::int FROM relay_sc_records
                  WHERE account_id = $1 AND state = 'active' AND kind = 'review-item'
                ),
                'planProposals', (
                  SELECT count(*)::int FROM relay_sc_records
                  WHERE account_id = $1 AND state = 'active' AND kind = 'plan-proposal'
                ),
                'environmentLinks', COALESCE((
                  SELECT jsonb_agg(jsonb_build_object(
                    'environmentId', environment_id,
                    'environmentPublicKey', environment_public_key,
                    'revokedAt', revoked_at
                  ) ORDER BY environment_id ASC)
                  FROM relay_environment_links
                  WHERE user_id = $1
                ), '[]'::jsonb),
                'environmentCredentials', COALESCE((
                  SELECT jsonb_agg(jsonb_build_object(
                    'credentialId', credential_id,
                    'environmentId', environment_id,
                    'environmentPublicKey', environment_public_key,
                    'revokedAt', revoked_at
                  ))
                  FROM relay_environment_credentials
                  WHERE user_id = $1
                ), '[]'::jsonb),
                'environmentSync', COALESCE((
                  SELECT jsonb_agg(jsonb_build_object(
                    'environmentId', environment_id,
                    'bindingId', binding_id,
                    'epoch', epoch,
                    'revision', revision::double precision,
                    'receivedAt', received_at
                  ))
                  FROM relay_sc_environment_sync
                  WHERE account_id = $1
                ), '[]'::jsonb),
                'deletions', COALESCE((
                  SELECT jsonb_agg(jsonb_build_object(
                    'deletionId', deletion_id,
                    'scope', scope,
                    'state', state,
                    'changedAt', changed_at::double precision,
                    'projectName', project_name
                  ) ORDER BY changed_at DESC, deletion_id ASC)
                  FROM del_page
                ), '[]'::jsonb),
                'deletionsTotal', (SELECT count(*)::int FROM relay_sc_deletions WHERE account_id = $1),
                'suppressions', COALESCE((
                  SELECT jsonb_agg(jsonb_build_object(
                    'suppressionId', suppression_id,
                    'recordId', record_id,
                    'recordRevision', record_revision,
                    'unitIds', unit_ids,
                    'claimFingerprint', claim_fingerprint,
                    'state', state,
                    'changedAt', changed_at::double precision
                  ) ORDER BY changed_at DESC, suppression_id ASC)
                  FROM sup_page
                ), '[]'::jsonb),
                'suppressionsTotal', (SELECT count(*)::int FROM relay_sc_suppressions WHERE account_id = $1),
                'excludedThreads', COALESCE((
                  SELECT jsonb_agg(jsonb_build_object(
                    'environmentId', environment_id,
                    'threadId', thread_id,
                    'excludedAt', last_excluded_at::double precision
                  ) ORDER BY changed_at DESC, environment_id ASC, thread_key ASC)
                  FROM (
                    SELECT environment_id, thread_id, last_excluded_at, changed_at, thread_key
                    FROM relay_sc_thread_capture_policies
                    WHERE account_id = $1 AND excluded
                    ORDER BY changed_at DESC, environment_id ASC, thread_key ASC
                    LIMIT $4::int
                  ) excluded_page
                ), '[]'::jsonb),
                'batchControlReady', to_regclass('relay_sc_batch_receipts') IS NOT NULL
              ) AS payload`,
              [
                accountId,
                OVERVIEW_DELETION_LIMIT,
                suppressionLimit,
                Sc.THREAD_CAPTURE_EXCLUSION_LIMIT,
              ],
            )
            .pipe(
              Effect.mapError(failed("read-overview-core")),
              Effect.flatMap((rows) =>
                decodeCoreRows(rows).pipe(Effect.mapError(failed("parse-overview-core"))),
              ),
            );

          const core = coreRow.payload;
          if (core.head?.recoveryHold !== null && core.head?.recoveryHold !== undefined) {
            return yield* new SharedContextRecoveryHold({
              accountId,
              reason: core.head.recoveryHold,
            });
          }
          if (core.head === null || core.controls === null) {
            return { _tag: "not-enabled" };
          }
          if (core.usage === null) {
            return yield* failed("read-usage")("usage missing");
          }

          // Statement 2: Recent runs, run totals, per-run input counts, and (legacy-only) resolved outcomes.
          const [runsRow] = yield* db.$client
            .unsafe(
              `WITH
                listed_runs AS (
                  SELECT run_id, purpose, due_key, state, joined_requests, lease_expires_at,
                    changed_at, requested_at, pass_id
                  FROM relay_sc_runs
                  WHERE account_id = $1
                    AND (pass_id IS NULL OR (state->>'_tag') IS DISTINCT FROM 'pending')
                  ORDER BY requested_at DESC NULLS LAST, changed_at DESC, run_id ASC
                  LIMIT $2
                ),
                totals AS (
                  SELECT
                    count(*)::int AS total,
                    (count(*) FILTER (WHERE pass_id IS NULL))::int AS total_without_pass
                  FROM relay_sc_runs
                  WHERE account_id = $1
                    AND (pass_id IS NULL OR (state->>'_tag') IS DISTINCT FROM 'pending')
                )
              SELECT jsonb_build_object(
                'runs', COALESCE((
                  SELECT jsonb_agg(jsonb_build_object(
                    'runId', run_id,
                    'purpose', purpose,
                    'dueKey', due_key,
                    'state', state,
                    'joinedRequests', joined_requests,
                    'leaseExpiresAt', CASE WHEN lease_expires_at IS NULL THEN NULL
                      ELSE to_char(lease_expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') END,
                    'changedAt', changed_at::double precision,
                    'requestedAt', requested_at,
                    'passId', pass_id
                  ) ORDER BY requested_at DESC NULLS LAST, changed_at DESC, run_id ASC)
                  FROM listed_runs
                ), '[]'::jsonb),
                'runsTotal', (SELECT total FROM totals),
                'runsTotalWithoutPass', (SELECT total_without_pass FROM totals),
                'inputCounts', COALESCE((
                  SELECT jsonb_agg(jsonb_build_object(
                    'runId', ri.run_id,
                    'total', ri.total,
                    'processed', ri.processed,
                    'failed', ri.failed,
                    'ineligible', ri.ineligible,
                    'cancelled', ri.cancelled
                  ))
                  FROM (
                    SELECT
                      run_id,
                      count(*)::int AS total,
                      (count(*) FILTER (WHERE outcome = 'processed'))::int AS processed,
                      (count(*) FILTER (WHERE outcome = 'failed'))::int AS failed,
                      (count(*) FILTER (WHERE outcome = 'ineligible'))::int AS ineligible,
                      (count(*) FILTER (WHERE outcome = 'cancelled'))::int AS cancelled
                    FROM relay_sc_run_inputs
                    WHERE account_id = $1 AND run_id IN (SELECT run_id FROM listed_runs)
                    GROUP BY run_id
                  ) ri
                ), '[]'::jsonb),
                'resolvedInputCount', (
                  SELECT count(*)::int
                  FROM relay_sc_run_inputs
                  WHERE account_id = $1
                    AND run_id IN (SELECT run_id FROM listed_runs)
                    AND outcome IS NOT NULL
                ),
                'resolvedInputs', CASE WHEN $3::boolean THEN '[]'::jsonb ELSE COALESCE((
                  SELECT jsonb_agg(jsonb_build_object(
                    'runId', run_id,
                    'sourceUnitId', source_unit_id,
                    'outcome', outcome,
                    'outcomeReason', outcome_reason,
                    'outcomeDetail', outcome_detail
                  ) ORDER BY source_unit_id ASC)
                  FROM relay_sc_run_inputs
                  WHERE account_id = $1
                    AND run_id IN (SELECT run_id FROM listed_runs)
                    AND outcome IS NOT NULL
                ), '[]'::jsonb) END
              ) AS payload`,
              [accountId, OVERVIEW_RUN_LIMIT, isSummary],
            )
            .pipe(
              Effect.mapError(failed("read-overview-runs")),
              Effect.flatMap((rows) =>
                decodeRunsRows(rows).pipe(Effect.mapError(failed("parse-overview-runs"))),
              ),
            );
          const runsData = runsRow.payload;

          // Statement 3: Recent passes, per-pass outcome tallies, running open batch (with lease column) and 24h pace starts.
          const [passesRow] = yield* db.$client
            .unsafe(
              `WITH
                listed_passes AS (
                  SELECT pass_id, purpose, due_key, state, requested_at, total, joined_requests
                  FROM relay_sc_passes
                  WHERE account_id = $1
                  ORDER BY requested_at DESC, pass_id ASC
                  LIMIT $2
                ),
                running_pass AS (
                  SELECT pass_id FROM listed_passes WHERE state->>'_tag' = 'running' LIMIT 1
                ),
                open_batch AS (
                  SELECT r.run_id, r.state,
                    CASE WHEN r.lease_expires_at IS NULL THEN NULL
                      ELSE to_char(r.lease_expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') END AS lease_expires_at
                  FROM relay_sc_runs r
                  WHERE r.account_id = $1
                    AND r.pass_id = (SELECT pass_id FROM running_pass)
                    AND r.state->>'_tag' IN ('pending', 'claimed')
                  LIMIT 1
                ),
                pace AS (
                  SELECT
                    count(*)::int AS count,
                    floor(extract(epoch FROM min(started_at)) * 1000)::float8 AS first_ms,
                    floor(extract(epoch FROM max(started_at)) * 1000)::float8 AS last_ms,
                    floor(extract(epoch FROM $3::timestamptz) * 1000)::float8 AS now_ms
                  FROM relay_sc_runs
                  WHERE account_id = $1 AND started_at > $3::timestamptz - interval '24 hours'
                )
              SELECT jsonb_build_object(
                'passes', COALESCE((
                  SELECT jsonb_agg(jsonb_build_object(
                    'passId', pass_id,
                    'purpose', purpose,
                    'dueKey', due_key,
                    'state', state,
                    'requestedAt', requested_at,
                    'total', total,
                    'joinedRequests', joined_requests
                  ) ORDER BY requested_at DESC, pass_id ASC)
                  FROM listed_passes
                ), '[]'::jsonb),
                'tallies', COALESCE((
                  SELECT jsonb_agg(jsonb_build_object(
                    'passId', t.pass_id,
                    'batches', t.batches,
                    'outcomes', jsonb_build_object(
                      'processed', t.processed,
                      'failed', t.failed,
                      'ineligible', t.ineligible,
                      'cancelled', t.cancelled
                    )
                  ))
                  FROM (
                    SELECT
                      r.pass_id,
                      count(DISTINCT r.run_id)::int AS batches,
                      (count(*) FILTER (WHERE ri.outcome = 'processed'))::int AS processed,
                      (count(*) FILTER (WHERE ri.outcome = 'failed'))::int AS failed,
                      (count(*) FILTER (WHERE ri.outcome = 'ineligible'))::int AS ineligible,
                      (count(*) FILTER (WHERE ri.outcome = 'cancelled'))::int AS cancelled
                    FROM relay_sc_runs r
                    LEFT JOIN relay_sc_run_inputs ri
                      ON ri.account_id = r.account_id AND ri.run_id = r.run_id
                    WHERE r.account_id = $1 AND r.pass_id IN (SELECT pass_id FROM listed_passes)
                    GROUP BY r.pass_id
                  ) t
                ), '[]'::jsonb),
                'openBatch', (
                  SELECT jsonb_build_object(
                    'runId', run_id,
                    'state', state,
                    'leaseExpiresAt', lease_expires_at
                  ) FROM open_batch
                ),
                'pace', (
                  SELECT jsonb_build_object(
                    'count', count,
                    'firstMs', first_ms,
                    'lastMs', last_ms,
                    'nowMs', now_ms
                  ) FROM pace
                )
              ) AS payload`,
              [accountId, OVERVIEW_PASS_LIMIT, core.readAt],
            )
            .pipe(
              Effect.mapError(failed("read-overview-passes")),
              Effect.flatMap((rows) =>
                decodePassesRows(rows).pipe(Effect.mapError(failed("parse-overview-passes"))),
              ),
            );
          const passesData = passesRow.payload;

          const controls = core.controls.controls;
          const pendingReason = currentPendingReason(controls);

          // Optional Statement 4 (only when nightly routine is enabled and due): check existing due run.
          const due = controls.routine.enabled
            ? Routine.nightlyDue(controls.routine.schedule, {
                nowEpochMs: Date.parse(core.readAt),
                lastDueKey: core.controls.lastNightlyDueKey,
              })
            : null;
          let dueRunExists = false;
          if (due?.kind === "due") {
            const hitRows = yield* db.$client
              .unsafe(
                `SELECT 1 AS hit FROM relay_sc_runs WHERE account_id = $1 AND due_key = $2 LIMIT 1`,
                [accountId, due.dueKey],
              )
              .pipe(
                Effect.mapError(failed("read-due-run")),
                Effect.flatMap((rows) =>
                  decodeDueHit(rows).pipe(Effect.mapError(failed("parse-due-run"))),
                ),
              );
            dueRunExists = hitRows.length > 0;
          }

          // Assemble overview from the snapshot rows.
          const sharedProjects = yield* decodeSharedProjects(core.sharedProjects).pipe(
            Effect.mapError(failed("parse-projects")),
          );
          const links = yield* decodeProjectLinks(core.links).pipe(
            Effect.mapError(failed("parse-project-links")),
          );
          const pendingRequests = yield* decodePendingRequests(core.pendingRequests).pipe(
            Effect.mapError(failed("parse-pending-requests")),
          );
          const deletions = yield* decodeDeletions(
            core.deletions.map(({ projectName, ...deletion }) =>
              projectName === null ? deletion : { ...deletion, label: projectName },
            ),
          ).pipe(Effect.mapError(failed("parse-deletions")));
          const suppressions = yield* decodeSuppressions(
            core.suppressions.map((row) => ({
              ...row,
              record: { recordId: row.recordId, revision: row.recordRevision },
              units: row.unitIds.map((sourceUnitId) => ({ sourceUnitId })),
            })),
          ).pipe(Effect.mapError(failed("parse-suppressions")));

          const inputSummaryByRun = new Map(
            runsData.inputCounts.map((entry) => [entry.runId, entry]),
          );
          const runs = yield* Effect.forEach(runsData.runs, (row) => {
            const state = withPendingReason(
              authoritativeRunState({ state: row.state, leaseExpiresAt: row.leaseExpiresAt }),
              pendingReason,
            );
            const summary = inputSummaryByRun.get(row.runId);
            return decodeDayDreamRun({
              runId: row.runId,
              purpose: row.purpose,
              dueKey: row.dueKey,
              state,
              joinedRequests: row.joinedRequests,
              changedAt: row.changedAt,
              ...(row.requestedAt === null ? {} : { requestedAt: row.requestedAt }),
              ...(row.passId === null ? {} : { passId: row.passId }),
              inputCount: summary?.total ?? 0,
              ...(isSummary
                ? {
                    outcomeCounts: {
                      processed: summary?.processed ?? 0,
                      failed: summary?.failed ?? 0,
                      ineligible: summary?.ineligible ?? 0,
                      cancelled: summary?.cancelled ?? 0,
                    },
                  }
                : {
                    inputOutcomes: runsData.resolvedInputs.flatMap((input) =>
                      input.runId === row.runId ? inputOutcomeOf(input) : [],
                    ),
                  }),
            }).pipe(Effect.mapError(failed("parse-run")));
          });

          const paceStarts: Routine.BatchStarts =
            passesData.pace.firstMs === null || passesData.pace.lastMs === null
              ? null
              : {
                  count: passesData.pace.count,
                  firstEpochMs: passesData.pace.firstMs,
                  lastEpochMs: passesData.pace.lastMs,
                };
          const paceGate = Routine.paceGate(paceStarts, passesData.pace.nowMs);
          const runningPass = passesData.passes.find((pass) => pass.state._tag === "running");
          const openBatchView =
            passesData.openBatch === null
              ? undefined
              : {
                  runId: passesData.openBatch.runId,
                  state: withPendingReason(
                    authoritativeRunState({
                      state: passesData.openBatch.state,
                      leaseExpiresAt: passesData.openBatch.leaseExpiresAt,
                    }),
                    pendingReason,
                  ),
                };
          const runningExtra =
            runningPass === undefined
              ? undefined
              : {
                  ...(openBatchView === undefined ? {} : { openBatch: openBatchView }),
                  ...(pendingReason === "routine-disabled"
                    ? {}
                    : {
                        nextBatchAt: isoAt(
                          paceGate.kind === "wait" ? paceGate.untilEpochMs : passesData.pace.nowMs,
                        ),
                      }),
                };
          const tallyByPass = new Map(passesData.tallies.map((t) => [t.passId, t]));
          const passViews: ReadonlyArray<Sc.DayDreamPass> = passesData.passes.map((pass) => {
            const tally = tallyByPass.get(pass.passId);
            return {
              ...pass,
              outcomes: tally?.outcomes ?? NO_OUTCOMES,
              batches: tally?.batches ?? 0,
              ...(pass === runningPass ? runningExtra : undefined),
            };
          });

          const openBatchHeld =
            openBatchView?.state._tag === "claimed" &&
            Date.parse(openBatchView.state.leaseExpiresAt) > Date.parse(core.readAt);
          const nightlyStartHeld = openBatchHeld || paceGate.kind === "wait";
          const dueNow =
            due?.kind === "due" && !dueRunExists && !nightlyStartHeld
              ? {
                  dueNow: {
                    dueKey: due.dueKey,
                    dueAt: isoAt(due.dueAtEpochMs),
                  },
                }
              : {};

          const environments = yield* decodeEnvironments(
            core.environmentLinks.map((row) => {
              const liveBindings = core.environmentCredentials
                .filter(
                  (credential) =>
                    credential.environmentId === row.environmentId &&
                    credential.environmentPublicKey === row.environmentPublicKey &&
                    credential.revokedAt === null,
                )
                .toSorted((left, right) =>
                  left.credentialId < right.credentialId
                    ? -1
                    : left.credentialId > right.credentialId
                      ? 1
                      : 0,
                );
              const synced =
                row.revokedAt === null
                  ? core.environmentSync.find(
                      (sync) =>
                        sync.environmentId === row.environmentId &&
                        sync.epoch === core.head!.epoch &&
                        liveBindings.some(
                          (credential) => credential.credentialId === sync.bindingId,
                        ),
                    )
                  : undefined;
              const activeBindingId =
                row.revokedAt === null
                  ? (synced?.bindingId ?? liveBindings[0]?.credentialId)
                  : undefined;
              return {
                environmentId: row.environmentId,
                state:
                  row.revokedAt !== null
                    ? "revoked"
                    : liveBindings.length > 0
                      ? "bound"
                      : "relink-required",
                ...(activeBindingId === undefined ? {} : { bindingId: activeBindingId }),
                lastSyncedRevision: null,
                ...(synced === undefined
                  ? {}
                  : { sync: { revision: synced.revision, receivedAt: synced.receivedAt } }),
              };
            }),
          ).pipe(Effect.mapError(failed("parse-account-environments")));

          const measured = core.usage;
          const totalUsed = measured.storedBytes + measured.stagedBytes;
          const overview = yield* decodeAccountOverview({
            accountId,
            revision: core.head.revision,
            controls,
            sharedProjects,
            links,
            environments,
            runs,
            passes: passViews,
            olderRunCount: Math.max(0, runsData.runsTotal - runs.length),
            olderRunCountWithoutPass: Math.max(
              0,
              runsData.runsTotalWithoutPass -
                runsData.runs.filter((row) => row.passId === null).length,
            ),
            ...dueNow,
            readAt: core.readAt,
            deletions,
            omitted: {
              deletions: Math.max(0, core.deletionsTotal - deletions.length),
              ...(isSummary
                ? {
                    suppressions: Math.max(0, core.suppressionsTotal - suppressions.length),
                    runInputs: runsData.resolvedInputCount,
                  }
                : {}),
            },
            ...(isSummary || core.excludedThreads.length > 0
              ? { excludedThreads: core.excludedThreads }
              : {}),
            ...(isSummary
              ? {
                  capabilities: {
                    summary: true,
                    suppressionPages: true,
                    renameSharedProject: true,
                    ...(threadCaptureExclusion ? { threadCaptureExclusion: true } : {}),
                    reviewedPreviewDigest: true,
                    ...(batchControlOverride !== false && core.batchControlReady
                      ? { batchControl: true }
                      : {}),
                  },
                }
              : {}),
            suppressions,
            pendingRequests,
            reviewItems: core.reviewItems,
            planProposals: core.planProposals,
            usage: {
              storedBytes: totalUsed,
              limitBytes: measured.limitBytes,
              state:
                measured.limitBytes === null || totalUsed >= measured.limitBytes
                  ? "uploads-paused"
                  : totalUsed >= measured.limitBytes * 0.8
                    ? "near-limit"
                    : "ok",
            },
          }).pipe(Effect.mapError(failed("parse-overview")));

          return { _tag: "overview", overview };
        }),
      )
      .pipe(
        Effect.catchTags({
          SqlError: (cause) => Effect.fail(failed("overview-transaction")(cause)),
        }),
      );
  });

  const suppressions = Effect.fn("relay.shared_context.overview_suppressions")(function* (
    accountId: Sc.AccountId,
    query: Sc.SuppressionsQuery,
  ): Effect.fn.Return<
    Extract<Sc.AccountQueryResult, { readonly _tag: "suppressions" | "not-enabled" | "not-found" }>,
    AccountLedgerError
  > {
    const pageSize = Math.min(Math.max(query.limit, 1), Sc.OVERVIEW_SUPPRESSION_LIMIT);
    return yield* transactions
      .withTransaction(
        Effect.gen(function* (): Effect.fn.Return<
          Extract<
            Sc.AccountQueryResult,
            { readonly _tag: "suppressions" | "not-enabled" | "not-found" }
          >,
          AccountLedgerError | import("effect/sql/SqlError").SqlError
        > {
          yield* db.$client.unsafe("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
          const [head] = yield* db
            .select({ recoveryHold: Tables.relayScAccountHeads.recoveryHold })
            .from(Tables.relayScAccountHeads)
            .where(eq(Tables.relayScAccountHeads.accountId, accountId))
            .limit(1)
            .pipe(Effect.mapError(failed("read-suppressions-head")));
          if (head?.recoveryHold !== null && head?.recoveryHold !== undefined) {
            return yield* new SharedContextRecoveryHold({
              accountId,
              reason: head.recoveryHold,
            });
          }
          const [ctrl] = yield* db
            .select({ accountId: Tables.relayScAccountControls.accountId })
            .from(Tables.relayScAccountControls)
            .where(eq(Tables.relayScAccountControls.accountId, accountId))
            .limit(1)
            .pipe(Effect.mapError(failed("read-suppressions-controls")));
          if (head === undefined || ctrl === undefined) return { _tag: "not-enabled" };

          let boundary: { readonly changedAt: number; readonly suppressionId: string } | null =
            null;
          if (query.after !== null) {
            const [cursorRow] = yield* db
              .select({
                changedAt: Suppressions.changedAt,
                suppressionId: Suppressions.suppressionId,
              })
              .from(Suppressions)
              .where(
                and(
                  eq(Suppressions.accountId, accountId),
                  eq(Suppressions.suppressionId, query.after),
                ),
              )
              .limit(1)
              .pipe(Effect.mapError(failed("read-suppression-cursor")));
            if (
              cursorRow === undefined ||
              (query.afterChangedAt !== undefined && cursorRow.changedAt !== query.afterChangedAt)
            )
              return { _tag: "not-found" };
            boundary = cursorRow;
          }

          const fetchLimit = pageSize + 1;
          const rawRows =
            boundary === null
              ? yield* db.$client
                  .unsafe(
                    `SELECT
                       suppression_id AS "suppressionId",
                       record_id AS "recordId",
                       record_revision AS "recordRevision",
                       unit_ids AS "unitIds",
                       claim_fingerprint AS "claimFingerprint",
                       state,
                       changed_at::double precision AS "changedAt"
                     FROM relay_sc_suppressions
                     WHERE account_id = $1
                     ORDER BY changed_at DESC, suppression_id ASC
                     LIMIT $2`,
                    [accountId, fetchLimit],
                  )
                  .pipe(Effect.mapError(failed("read-suppressions-page")))
              : yield* db.$client
                  .unsafe(
                    `SELECT * FROM (
                       (
                         SELECT
                           suppression_id AS "suppressionId",
                           record_id AS "recordId",
                           record_revision AS "recordRevision",
                           unit_ids AS "unitIds",
                           claim_fingerprint AS "claimFingerprint",
                           state,
                           changed_at::double precision AS "changedAt"
                         FROM relay_sc_suppressions
                         WHERE account_id = $1
                           AND changed_at = $2
                           AND suppression_id > $3
                         ORDER BY suppression_id ASC
                         LIMIT $4
                       )
                       UNION ALL
                       (
                         SELECT
                           suppression_id AS "suppressionId",
                           record_id AS "recordId",
                           record_revision AS "recordRevision",
                           unit_ids AS "unitIds",
                           claim_fingerprint AS "claimFingerprint",
                           state,
                           changed_at::double precision AS "changedAt"
                         FROM relay_sc_suppressions
                         WHERE account_id = $1
                           AND changed_at < $2
                         ORDER BY changed_at DESC, suppression_id ASC
                         LIMIT $4
                       )
                     ) AS page
                     ORDER BY "changedAt" DESC, "suppressionId" ASC
                     LIMIT $4`,
                    [accountId, boundary.changedAt, boundary.suppressionId, fetchLimit],
                  )
                  .pipe(Effect.mapError(failed("read-suppressions-page")));

          const decodedRows = yield* decodeCoreSuppressionRows(rawRows).pipe(
            Effect.mapError(failed("parse-suppression")),
          );
          const page = yield* decodeSuppressions(
            decodedRows.slice(0, pageSize).map((row) => ({
              suppressionId: row.suppressionId,
              record: { recordId: row.recordId, revision: row.recordRevision },
              units: row.unitIds.map((sourceUnitId) => ({ sourceUnitId })),
              claimFingerprint: row.claimFingerprint,
              state: row.state,
              changedAt: row.changedAt,
            })),
          ).pipe(Effect.mapError(failed("parse-suppression")));
          return {
            _tag: "suppressions",
            suppressions: page,
            next: decodedRows.length > pageSize ? (page.at(-1)?.suppressionId ?? null) : null,
          };
        }),
      )
      .pipe(
        Effect.catchTags({
          SqlError: (cause) => Effect.fail(failed("suppressions-transaction")(cause)),
        }),
      );
  });

  return { read, suppressions } satisfies OverviewRead;
});
