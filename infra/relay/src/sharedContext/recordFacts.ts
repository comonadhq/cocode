import * as Sc from "@cocode/contracts/sharedContext";
import { stableStringify } from "@cocode/shared/relaySigning";
import { and, eq, inArray, isNotNull, isNull, or, type SQL, sql } from "drizzle-orm";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as RelayDb from "../db.ts";
import type { SharedContextLedgerPersistenceError } from "./SharedContextLedger.ts";
import * as Tables from "./schema.ts";

export type PersistenceFailure = (
  operation: string,
) => (cause: unknown) => SharedContextLedgerPersistenceError;

interface AcceptedPlans {
  readonly refs: ReadonlyArray<typeof Tables.ClaimPlanRef.Type>;
  readonly records: ReadonlyArray<Sc.SharedRecord>;
}

export interface CandidateRecordsRequest {
  readonly kind: Sc.ModelCandidate["_tag"];
  readonly scope: Sc.RecordScope;
  readonly fingerprint: Sc.ContentDigest;
  readonly supersedes: Sc.RecordId | null;
}

const decodeRecords = Schema.decodeUnknownEffect(Schema.Array(Sc.SharedRecord));

const correctionCovers = (scope: Sc.RecordScope): SQL | undefined => {
  const Records = Tables.relayScRecords;
  const scopeTag = sql`${Records.body}->'scope'->>'_tag'`;
  switch (scope._tag) {
    case "personal":
      return isNull(Records.sharedProjectId);
    case "project":
      return or(
        isNull(Records.sharedProjectId),
        and(
          eq(Records.sharedProjectId, scope.sharedProjectId),
          sql`${scopeTag} IS DISTINCT FROM 'work'`,
        ),
      );
    case "work":
      return or(
        isNull(Records.sharedProjectId),
        and(
          eq(Records.sharedProjectId, scope.sharedProjectId),
          sql`(${scopeTag} IS DISTINCT FROM 'work' OR ${Records.body}->'scope'->>'workScopeId' = ${scope.workScopeId})`,
        ),
      );
    default: {
      const unhandled: never = scope;
      return unhandled;
    }
  }
};

export const make = Effect.fn("RecordFacts.make")(function* (failed: PersistenceFailure) {
  const db = yield* RelayDb.RelayDb;
  const Records = Tables.relayScRecords;
  const firstRecord = Effect.fn("relay.shared_context.record_by_key")(function* (
    operation: string,
    accountId: Sc.AccountId,
    where: SQL | undefined,
  ) {
    const rows = yield* db
      .select()
      .from(Records)
      .where(and(eq(Records.accountId, accountId), where))
      .orderBy(Records.recordId)
      .limit(1)
      .pipe(Effect.mapError(failed(`read-${operation}`)));
    const [record] = yield* decodeRecords(rows).pipe(Effect.mapError(failed(`parse-${operation}`)));
    return record ?? null;
  });
  return {
    acceptedPlans: Effect.fn("relay.shared_context.accepted_plans")(function* (
      accountId: Sc.AccountId,
      projects: ReadonlySet<Sc.SharedProjectId>,
    ) {
      if (projects.size === 0) return { refs: [], records: [] } satisfies AcceptedPlans;
      const rows = yield* db
        .select()
        .from(Records)
        .where(
          and(
            eq(Records.accountId, accountId),
            inArray(Records.sharedProjectId, [...projects]),
            eq(Records.kind, "accepted-plan"),
            eq(Records.state, "active"),
          ),
        )
        .orderBy(Records.recordId)
        .pipe(Effect.mapError(failed("read-accepted-plans")));
      const records = yield* decodeRecords(rows).pipe(
        Effect.mapError(failed("parse-accepted-plans")),
      );
      const refs = [...projects].sort().map((sharedProjectId) => {
        const record = records.find(
          ({ body }) => body._tag === "accepted-plan" && body.sharedProjectId === sharedProjectId,
        );
        return {
          sharedProjectId,
          accepted:
            record === undefined ? null : { recordId: record.recordId, revision: record.revision },
        };
      });
      return { refs, records } satisfies AcceptedPlans;
    }),
    forCandidate: Effect.fn("relay.shared_context.candidate_records")(function* (
      accountId: Sc.AccountId,
      request: CandidateRecordsRequest,
    ) {
      const project = request.scope._tag === "personal" ? null : request.scope.sharedProjectId;
      const isMemory = request.kind === "memory";
      const acceptedPlan =
        project === null
          ? null
          : yield* firstRecord(
              "candidate-plan",
              accountId,
              and(
                eq(Records.sharedProjectId, project),
                eq(Records.kind, "accepted-plan"),
                eq(Records.state, "active"),
              ),
            );
      const correction = isMemory
        ? yield* firstRecord(
            "candidate-correction",
            accountId,
            and(
              eq(Records.kind, "correction"),
              eq(Records.state, "active"),
              correctionCovers(request.scope),
            ),
          )
        : null;
      const correctedId =
        correction?.body._tag === "correction" ? correction.body.supersedes : null;
      const correctedMemory =
        correctedId === null
          ? null
          : yield* firstRecord(
              "corrected-memory",
              accountId,
              and(eq(Records.recordId, correctedId), isNotNull(Records.body)),
            );
      const stored =
        isMemory && request.supersedes !== null
          ? yield* firstRecord(
              "superseded-memory",
              accountId,
              and(
                eq(Records.recordId, request.supersedes),
                eq(Records.kind, "memory"),
                eq(Records.state, "active"),
              ),
            )
          : null;
      const superseded =
        stored?.body._tag === "memory" &&
        stableStringify(stored.body.scope) === stableStringify(request.scope)
          ? stored
          : null;
      const duplicate = isMemory
        ? yield* firstRecord(
            "duplicate-memory",
            accountId,
            and(
              eq(Records.claimFingerprint, request.fingerprint),
              eq(Records.kind, "memory"),
              eq(Records.state, "active"),
            ),
          )
        : null;
      return { acceptedPlan, correction, correctedMemory, superseded, duplicate };
    }),
  };
});

export type RecordFacts = Effect.Success<ReturnType<typeof make>>;
