import type { EnvironmentId, ThreadId } from "@cocode/contracts/baseSchemas";
import * as Sc from "@cocode/contracts/sharedContext";
import { acceptsThreadCapturedUnit } from "@cocode/shared/sharedContext/capture";
import { eq } from "drizzle-orm";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as RelayDb from "../db.ts";
import type { PersistenceFailure } from "./recordFacts.ts";
import * as Tables from "./schema.ts";
import type { SharedContextLedgerPersistenceError } from "./SharedContextLedger.ts";

type Read<A> = Effect.Effect<A, SharedContextLedgerPersistenceError>;

export const THREAD_CAPTURE_RECENT_REENABLES_LIMIT = Sc.THREAD_CAPTURE_RECENT_REENABLES_LIMIT;
const THREAD_CAPTURE_REENABLES_MAX_BYTES = Sc.THREAD_CAPTURE_REENABLES_MAX_BYTES;
const utf8Encoder = new TextEncoder();

export interface ThreadCaptureWrite {
  readonly accountId: Sc.AccountId;
  readonly revision: Sc.AccountRevision;
  readonly changed: (ref: Sc.EntityRef) => Read<void>;
}

export type SetThreadCapture = Extract<
  Sc.DirectControlCommand,
  { readonly _tag: "set-thread-capture" }
>;

export type CaptureOrigin = Extract<Sc.SourceOrigin, { readonly _tag: "capture" }>;

export interface ThreadCapture {
  readonly set: (write: ThreadCaptureWrite, command: SetThreadCapture) => Read<Sc.ControlOutcome>;
  readonly overviewExclusions: (
    accountId: Sc.AccountId,
  ) => Read<ReadonlyArray<Sc.ThreadCaptureExclusion>>;
  readonly environmentPolicies: (
    accountId: Sc.AccountId,
    environmentId: EnvironmentId,
  ) => Read<ReadonlyArray<Sc.ThreadCapturePolicy>>;
  readonly policy: (
    accountId: Sc.AccountId,
    target: { readonly environmentId: EnvironmentId; readonly threadId: ThreadId },
  ) => Read<Sc.ThreadCapturePolicy | null>;
}

const decodePolicies = Schema.decodeUnknownEffect(Schema.Array(Sc.ThreadCapturePolicy));
const decodeExclusions = Schema.decodeUnknownEffect(Schema.Array(Sc.ThreadCaptureExclusion));
const decodeCountRows = Schema.decodeUnknownEffect(
  Schema.Tuple([Schema.Struct({ count: Schema.Number })]),
);

export const exclusionCapacityReached = (excludedThreads: number): boolean =>
  excludedThreads >= Sc.THREAD_CAPTURE_EXCLUSION_LIMIT;

export const fenceRejection = (
  policy: Sc.ThreadCapturePolicy | null,
  origin: CaptureOrigin,
): Sc.PublicationRejection | null =>
  acceptsThreadCapturedUnit({ policyRevision: origin.policyRevision, fence: policy })
    ? null
    : "capture-disabled-after-capture";

export const make = Effect.fn("ThreadCapture.make")(function* (failed: PersistenceFailure) {
  const db = yield* RelayDb.RelayDb;

  const policy = Effect.fn("relay.shared_context.thread_capture_policy")(function* (
    accountId: Sc.AccountId,
    target: { readonly environmentId: EnvironmentId; readonly threadId: ThreadId },
  ): Effect.fn.Return<Sc.ThreadCapturePolicy | null, SharedContextLedgerPersistenceError> {
    const rows = yield* db.$client
      .unsafe(
        `SELECT
           environment_id AS "environmentId",
           thread_id AS "threadId",
           excluded,
           changed_at::double precision AS "changedAt",
           last_excluded_at::double precision AS "lastExcludedAt"
         FROM relay_sc_thread_capture_policies
         WHERE account_id = $1
           AND environment_id = $2
           AND thread_key = sc_text_digest($3)
           AND thread_id = $3
         LIMIT 1`,
        [accountId, target.environmentId, target.threadId],
      )
      .pipe(
        Effect.mapError(failed("read-thread-capture-policy")),
        Effect.flatMap((raw) =>
          decodePolicies(raw).pipe(Effect.mapError(failed("parse-thread-capture-policy"))),
        ),
      );
    return rows[0] ?? null;
  });

  const overviewExclusions = Effect.fn("relay.shared_context.thread_capture_overview")(function* (
    accountId: Sc.AccountId,
  ): Effect.fn.Return<
    ReadonlyArray<Sc.ThreadCaptureExclusion>,
    SharedContextLedgerPersistenceError
  > {
    return yield* db.$client
      .unsafe(
        `SELECT
           environment_id AS "environmentId",
           thread_id AS "threadId",
           last_excluded_at::double precision AS "excludedAt"
         FROM relay_sc_thread_capture_policies
         WHERE account_id = $1 AND excluded
         ORDER BY changed_at DESC, environment_id ASC, thread_key ASC
         LIMIT $2::int`,
        [accountId, Sc.THREAD_CAPTURE_EXCLUSION_LIMIT],
      )
      .pipe(
        Effect.mapError(failed("read-thread-capture-exclusions")),
        Effect.flatMap((raw) =>
          decodeExclusions(raw).pipe(Effect.mapError(failed("parse-thread-capture-exclusions"))),
        ),
      );
  });

  const environmentPolicies = Effect.fn("relay.shared_context.thread_capture_env_policies")(
    function* (
      accountId: Sc.AccountId,
      environmentId: EnvironmentId,
    ): Effect.fn.Return<
      ReadonlyArray<Sc.ThreadCapturePolicy>,
      SharedContextLedgerPersistenceError
    > {
      const rows = yield* db.$client
        .unsafe(
          `(
             SELECT
               environment_id AS "environmentId",
               thread_id AS "threadId",
               excluded,
               changed_at::double precision AS "changedAt",
               last_excluded_at::double precision AS "lastExcludedAt"
             FROM relay_sc_thread_capture_policies
             WHERE account_id = $1 AND environment_id = $2 AND excluded = true
             ORDER BY changed_at DESC, thread_key ASC
             LIMIT $3::int
           )
           UNION ALL
           (
             SELECT
               environment_id AS "environmentId",
               thread_id AS "threadId",
               excluded,
               changed_at::double precision AS "changedAt",
               last_excluded_at::double precision AS "lastExcludedAt"
             FROM relay_sc_thread_capture_policies
             WHERE account_id = $1 AND environment_id = $2 AND excluded = false
             ORDER BY changed_at DESC, thread_key ASC
             LIMIT $4::int
           )`,
          [
            accountId,
            environmentId,
            Sc.THREAD_CAPTURE_EXCLUSION_LIMIT,
            THREAD_CAPTURE_RECENT_REENABLES_LIMIT,
          ],
        )
        .pipe(
          Effect.mapError(failed("read-thread-capture-env-policies")),
          Effect.flatMap((raw) =>
            decodePolicies(raw).pipe(Effect.mapError(failed("parse-thread-capture-env-policies"))),
          ),
        );
      // Active exclusions always stay intact; cap historical re-enables to a bounded UTF-8 wire budget.
      const kept: Array<Sc.ThreadCapturePolicy> = [];
      let reenableBytes = 0;
      for (const row of rows) {
        if (row.excluded) {
          kept.push(row);
          continue;
        }
        const entryBytes =
          utf8Encoder.encode(row.environmentId).byteLength +
          utf8Encoder.encode(row.threadId).byteLength +
          96;
        if (reenableBytes + entryBytes > THREAD_CAPTURE_REENABLES_MAX_BYTES) continue;
        reenableBytes += entryBytes;
        kept.push(row);
      }
      return kept;
    },
  );

  const set = Effect.fn("relay.shared_context.thread_capture_set")(function* (
    write: ThreadCaptureWrite,
    command: SetThreadCapture,
  ): Effect.fn.Return<Sc.ControlOutcome, SharedContextLedgerPersistenceError> {
    const existing = yield* policy(write.accountId, {
      environmentId: command.environmentId,
      threadId: command.threadId,
    });
    if (!command.enabled) {
      if (existing !== null && existing.excluded) {
        return { _tag: "applied", refs: [] };
      }
      const [counted] = yield* db.$client
        .unsafe(
          `SELECT count(*)::int AS count
           FROM relay_sc_thread_capture_policies
           WHERE account_id = $1 AND excluded`,
          [write.accountId],
        )
        .pipe(
          Effect.mapError(failed("count-thread-capture-exclusions")),
          Effect.flatMap((raw) =>
            decodeCountRows(raw).pipe(
              Effect.mapError(failed("parse-thread-capture-exclusion-count")),
            ),
          ),
        );
      if (exclusionCapacityReached(counted.count)) {
        return { _tag: "rejected", reason: "capacity" };
      }
      yield* db.$client
        .unsafe(
          `INSERT INTO relay_sc_thread_capture_policies (
             account_id,
             environment_id,
             thread_key,
             thread_id,
             excluded,
             changed_at,
             last_excluded_at
           )
           VALUES ($1, $2, sc_text_digest($3), $3, true, $4, $4)
           ON CONFLICT (account_id, environment_id, thread_key)
           DO UPDATE SET
             excluded = true,
             changed_at = EXCLUDED.changed_at,
             last_excluded_at = EXCLUDED.last_excluded_at`,
          [write.accountId, command.environmentId, command.threadId, write.revision],
        )
        .pipe(Effect.mapError(failed("disable-thread-capture")));
    } else {
      if (existing === null || !existing.excluded) {
        return { _tag: "applied", refs: [] };
      }
      yield* db.$client
        .unsafe(
          `UPDATE relay_sc_thread_capture_policies
           SET excluded = false, changed_at = $4
           WHERE account_id = $1
             AND environment_id = $2
             AND thread_key = sc_text_digest($3)
             AND thread_id = $3`,
          [write.accountId, command.environmentId, command.threadId, write.revision],
        )
        .pipe(Effect.mapError(failed("enable-thread-capture")));
    }
    yield* db
      .update(Tables.relayScAccountControls)
      .set({ changedAt: write.revision })
      .where(eq(Tables.relayScAccountControls.accountId, write.accountId))
      .pipe(Effect.mapError(failed("touch-controls-thread-capture")));
    yield* write.changed({ _tag: "controls" });
    return { _tag: "applied", refs: [{ _tag: "controls" }] };
  });

  return { set, overviewExclusions, environmentPolicies, policy } satisfies ThreadCapture;
});
