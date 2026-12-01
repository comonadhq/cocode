import * as Sc from "@cocode/contracts/sharedContext";
import { stableStringify } from "@cocode/shared/relaySigning";
import type * as Authority from "@cocode/shared/sharedContext/authority";
import * as Routine from "@cocode/shared/sharedContext/routine";
import { and, asc, desc, eq, inArray, isNull, or, type SQL, sql } from "drizzle-orm";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Schema from "effect/Schema";

import * as RelayDb from "../db.ts";
import type { SharedContextLedgerPersistenceError } from "./SharedContextLedger.ts";
import * as Tables from "./schema.ts";

const utf16Key = (value: string): Uint8Array => {
  const bytes: number[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const unit = value.charCodeAt(index);
    if (unit < 0x80) bytes.push(unit);
    else if (unit < 0x800) bytes.push(0xc0 + (unit >> 6), 0x80 + (unit & 0x3f));
    else bytes.push(0xe0 + (unit >> 12), 0x80 + ((unit >> 6) & 0x3f), 0x80 + (unit & 0x3f));
  }
  return Uint8Array.from(bytes);
};

export type PersistenceFailure = (
  operation: string,
) => (cause: unknown) => SharedContextLedgerPersistenceError;

interface AcceptedPlans {
  readonly refs: ReadonlyArray<typeof Tables.ClaimPlanRef.Type>;
  readonly records: ReadonlyArray<Sc.SharedRecord>;
}

export interface DayDreamContextTopic {
  readonly sharedProjectId: Sc.SharedProjectId;
  readonly workScopeId: Sc.WorkScopeId;
}

export interface DayDreamContextRequest {
  readonly projects: ReadonlySet<Sc.SharedProjectId>;
  readonly acceptedPlans: ReadonlyArray<Sc.SharedRecord>;
  readonly workScopes: ReadonlyArray<DayDreamContextTopic>;
}

export interface CandidateRecordsRequest {
  readonly kind: Sc.ModelCandidate["_tag"];
  readonly scope: Sc.RecordScope;
  readonly fingerprint: Sc.ContentDigest;
  readonly supersedes: Sc.RecordId | null;
}

const decodeRecords = Schema.decodeUnknownEffect(Schema.Array(Sc.SharedRecord));
const CorrectionRow = Schema.Struct({
  recordId: Sc.RecordId,
  revision: Sc.RecordRevision,
  body: Sc.SharedRecordBody,
  changedAt: Sc.AccountRevision,
  claimFingerprint: Schema.NullOr(Sc.ContentDigest),
});
const decodeCorrectionRows = Schema.decodeUnknownEffect(Schema.Array(CorrectionRow));
const utf8Bytes = (text: string): number => new TextEncoder().encode(text).byteLength;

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

const correctionCoversRaw = (
  alias: string,
  scope: Sc.RecordScope,
  nextParam: (value: string) => string,
): string => {
  switch (scope._tag) {
    case "personal":
      return `${alias}.shared_project_id IS NULL`;
    case "project": {
      const project = nextParam(scope.sharedProjectId);
      return `(${alias}.shared_project_id IS NULL OR (${alias}.shared_project_id = ${project} AND (${alias}.body->'scope'->>'_tag') IS DISTINCT FROM 'work'))`;
    }
    case "work": {
      const project = nextParam(scope.sharedProjectId);
      const workScope = nextParam(scope.workScopeId);
      return `(${alias}.shared_project_id IS NULL OR (${alias}.shared_project_id = ${project} AND ((${alias}.body->'scope'->>'_tag') IS DISTINCT FROM 'work' OR ${alias}.body->'scope'->>'workScopeId' = ${workScope})))`;
    }
    default: {
      const unhandled: never = scope;
      return unhandled;
    }
  }
};

const toCorrectionCandidate = (
  row: typeof CorrectionRow.Type,
  supersededClaimFingerprint: Sc.ContentDigest | null,
): Authority.CorrectionMatchCandidate | null =>
  row.body._tag !== "correction"
    ? null
    : {
        ref: { recordId: row.recordId, revision: row.revision },
        scope: row.body.scope,
        changedAt: row.changedAt,
        statement: row.body.statement,
        claimFingerprint: row.claimFingerprint,
        supersedes: row.body.supersedes,
        supersededClaimFingerprint,
      };

export const make = Effect.fn("RecordFacts.make")(function* (failed: PersistenceFailure) {
  const db = yield* RelayDb.RelayDb;
  const Records = Tables.relayScRecords;
  const Suppressions = Tables.relayScSuppressions;
  // Separate NOT EXISTS predicates keep ADR 0009's record and fingerprint indexes independently usable.
  const unsuppressedRecord = sql`(
    NOT EXISTS (
      SELECT 1 FROM ${Suppressions}
      WHERE ${Suppressions.accountId} = ${Records.accountId}
        AND ${Suppressions.state} = 'active'
        AND ${Suppressions.recordId} = ${Records.recordId}
        AND ${Suppressions.recordRevision} = ${Records.revision}
    )
    AND (
      ${Records.claimFingerprint} IS NULL
      OR NOT EXISTS (
        SELECT 1 FROM ${Suppressions}
        WHERE ${Suppressions.accountId} = ${Records.accountId}
          AND ${Suppressions.state} = 'active'
          AND ${Suppressions.claimFingerprint} = ${Records.claimFingerprint}
      )
    )
  )`;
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
  const firstCorrection = Effect.fn("relay.shared_context.correction_by_key")(function* (
    operation: string,
    accountId: Sc.AccountId,
    where: SQL | undefined,
  ) {
    const rows = yield* db
      .select({
        recordId: Records.recordId,
        revision: Records.revision,
        body: Records.body,
        changedAt: Records.changedAt,
        claimFingerprint: Records.claimFingerprint,
      })
      .from(Records)
      .where(and(eq(Records.accountId, accountId), where))
      .orderBy(desc(Records.changedAt), asc(Records.recordId))
      .limit(1)
      .pipe(Effect.mapError(failed(`read-${operation}`)));
    const [row] = yield* decodeCorrectionRows(rows).pipe(
      Effect.mapError(failed(`parse-${operation}`)),
    );
    return row ?? null;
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
    dayDreamContext: Effect.fn("relay.shared_context.day_dream_context")(function* (
      accountId: Sc.AccountId,
      request: DayDreamContextRequest,
    ) {
      const { maxRecords, maxBytes } = Routine.DAY_DREAM_CONTEXT_BOUNDS;
      const included: Sc.SharedRecord[] = [];
      const seen = new Set<Sc.RecordId>();
      let totalBytes = 2;
      const serializedSize = (record: Sc.SharedRecord): number =>
        (included.length > 0 ? 1 : 0) + utf8Bytes(stableStringify(record));
      const tryAdd = (record: Sc.SharedRecord, reservedBytes = 0): boolean => {
        if (seen.has(record.recordId) || included.length >= maxRecords) return false;
        const size = serializedSize(record);
        if (totalBytes + size + reservedBytes > maxBytes) return false;
        seen.add(record.recordId);
        included.push(record);
        totalBytes += size;
        return true;
      };
      const compactPlanForBudget = (
        plan: Sc.SharedRecord,
        budgetBytes: number,
      ): Sc.SharedRecord | null => {
        if (plan.body._tag !== "accepted-plan") return null;
        if (serializedSize(plan) <= budgetBytes) return plan;
        const keptItems: Array<(typeof plan.body.items)[number]> = [];
        let candidate: Sc.SharedRecord = {
          ...plan,
          body: { ...plan.body, items: keptItems },
        };
        if (serializedSize(candidate) > budgetBytes) return null;
        for (const item of plan.body.items) {
          const nextItems = [...keptItems, item];
          const next: Sc.SharedRecord = { ...plan, body: { ...plan.body, items: nextItems } };
          if (serializedSize(next) > budgetBytes) break;
          keptItems.push(item);
          candidate = next;
        }
        return candidate;
      };
      const hasCapacity = () => included.length < maxRecords && totalBytes < maxBytes;
      const projectList = [...request.projects].sort();

      const eligiblePlans = request.acceptedPlans.filter(
        (plan) =>
          plan.body._tag === "accepted-plan" && request.projects.has(plan.body.sharedProjectId),
      );
      const minimalPlanBytes = eligiblePlans.map((plan) =>
        plan.body._tag !== "accepted-plan"
          ? 0
          : 1 + utf8Bytes(stableStringify({ ...plan, body: { ...plan.body, items: [] } })),
      );
      const perPlanCap = Math.floor(Math.floor(maxBytes / 2) / Math.max(1, eligiblePlans.length));
      for (const [index, plan] of eligiblePlans.entries()) {
        const reserveAfter = minimalPlanBytes
          .slice(index + 1)
          .reduce((sum, entry) => sum + entry, 0);
        const remainingForPlan = Math.min(perPlanCap, maxBytes - totalBytes - reserveAfter);
        const compacted = compactPlanForBudget(plan, remainingForPlan);
        if (compacted !== null) {
          tryAdd(compacted, reserveAfter);
        } else if (plan.body._tag === "accepted-plan") {
          const baseline: Sc.SharedRecord = { ...plan, body: { ...plan.body, items: [] } };
          tryAdd(baseline, reserveAfter);
        }
      }

      const uniqueTopics = new Map<string, DayDreamContextTopic>();
      for (const topic of request.workScopes) {
        if (!request.projects.has(topic.sharedProjectId)) continue;
        uniqueTopics.set(`${topic.sharedProjectId}\0${topic.workScopeId}`, topic);
      }
      const sortedTopics = [...uniqueTopics.values()].sort((left, right) =>
        left.sharedProjectId !== right.sharedProjectId
          ? left.sharedProjectId < right.sharedProjectId
            ? -1
            : 1
          : left.workScopeId < right.workScopeId
            ? -1
            : left.workScopeId > right.workScopeId
              ? 1
              : 0,
      );

      const scopedClauses = [sql`${Records.body}->'scope'->>'_tag' = 'personal'`];
      if (projectList.length > 0) {
        scopedClauses.push(
          sql`(${Records.body}->'scope'->>'_tag' = 'project' AND ${inArray(Records.sharedProjectId, projectList)})`,
        );
      }
      for (const topic of sortedTopics) {
        scopedClauses.push(
          sql`(${Records.body}->'scope'->>'_tag' = 'work' AND ${eq(Records.sharedProjectId, topic.sharedProjectId)} AND ${Records.body}->'scope'->>'workScopeId' = ${topic.workScopeId})`,
        );
      }
      const scopeFilter = or(...scopedClauses);

      if (hasCapacity()) {
        const rows = yield* db
          .select()
          .from(Records)
          .where(
            and(
              eq(Records.accountId, accountId),
              eq(Records.kind, "correction"),
              eq(Records.state, "active"),
              scopeFilter,
              unsuppressedRecord,
            ),
          )
          .orderBy(desc(Records.changedAt), asc(Records.recordId))
          .limit(maxRecords - included.length)
          .pipe(Effect.mapError(failed("read-context-corrections")));
        const corrections = yield* decodeRecords(rows).pipe(
          Effect.mapError(failed("parse-context-corrections")),
        );
        for (const record of corrections) {
          tryAdd(record);
        }
      }

      for (const topic of sortedTopics) {
        if (!hasCapacity()) break;
        const topicPredicate =
          utf8Bytes(topic.workScopeId) <= 512
            ? sql`octet_length(${Records.body}->'workScope'->>'workScopeId') <= 512 AND sc_utf16_key(${Records.body}->'workScope'->>'workScopeId') = decode(${Hex.encode(utf16Key(topic.workScopeId))}, 'hex')`
            : sql`octet_length(${Records.body}->'workScope'->>'workScopeId') > 512 AND ${Records.body}->'workScope'->>'workScopeId' = ${topic.workScopeId}`;
        const rows = yield* db
          .select()
          .from(Records)
          .where(
            and(
              eq(Records.accountId, accountId),
              eq(Records.sharedProjectId, topic.sharedProjectId),
              eq(Records.kind, "working-snapshot"),
              eq(Records.state, "active"),
              topicPredicate,
              unsuppressedRecord,
            ),
          )
          .orderBy(desc(Records.changedAt), asc(Records.recordId))
          .limit(1)
          .pipe(Effect.mapError(failed("read-context-snapshot")));
        const [snapshot] = yield* decodeRecords(rows).pipe(
          Effect.mapError(failed("parse-context-snapshot")),
        );
        if (snapshot !== undefined) tryAdd(snapshot);
      }

      if (hasCapacity()) {
        const rows = yield* db
          .select()
          .from(Records)
          .where(
            and(
              eq(Records.accountId, accountId),
              eq(Records.kind, "memory"),
              eq(Records.state, "active"),
              scopeFilter,
              unsuppressedRecord,
            ),
          )
          .orderBy(desc(Records.changedAt), asc(Records.recordId))
          .limit(maxRecords - included.length)
          .pipe(Effect.mapError(failed("read-context-memories")));
        const memories = yield* decodeRecords(rows).pipe(
          Effect.mapError(failed("parse-context-memories")),
        );
        for (const record of memories) {
          tryAdd(record);
        }
      }

      return included;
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
      const correctionsById = new Map<Sc.RecordId, Authority.CorrectionMatchCandidate>();
      if (isMemory) {
        const byFingerprint = yield* firstCorrection(
          "candidate-correction-fingerprint",
          accountId,
          and(
            eq(Records.kind, "correction"),
            eq(Records.state, "active"),
            eq(Records.claimFingerprint, request.fingerprint),
            correctionCovers(request.scope),
          ),
        );
        if (byFingerprint !== null) {
          const candidate = toCorrectionCandidate(byFingerprint, null);
          if (candidate !== null) correctionsById.set(byFingerprint.recordId, candidate);
        }
        if (request.supersedes !== null) {
          const bySupersedes = yield* firstCorrection(
            "candidate-correction-supersedes",
            accountId,
            and(
              eq(Records.kind, "correction"),
              eq(Records.state, "active"),
              sql`${Records.body}->>'supersedes' = ${request.supersedes}`,
              correctionCovers(request.scope),
            ),
          );
          if (bySupersedes !== null && !correctionsById.has(bySupersedes.recordId)) {
            const candidate = toCorrectionCandidate(bySupersedes, null);
            if (candidate !== null) correctionsById.set(bySupersedes.recordId, candidate);
          }
        }
        const params: string[] = [accountId, request.fingerprint];
        const nextParam = (value: string): string => {
          params.push(value);
          return `$${params.length}`;
        };
        const coversSql = correctionCoversRaw("c", request.scope, nextParam);
        const legacyRows = yield* db.$client
          .unsafe(
            `WITH RECURSIVE chain AS (
              SELECT
                c.account_id,
                c.record_id AS root_id,
                c.revision AS root_revision,
                c.body AS root_body,
                c.changed_at AS root_changed_at,
                c.claim_fingerprint AS root_fp,
                c.body->>'supersedes' AS next_id,
                0 AS depth
              FROM relay_sc_records c
              WHERE c.account_id = $1
                AND c.kind = 'correction'
                AND c.state = 'active'
                AND c.claim_fingerprint IS NULL
                AND c.body->>'supersedes' IS NOT NULL
                AND ${coversSql}
              UNION ALL
              SELECT
                ch.account_id,
                ch.root_id,
                ch.root_revision,
                ch.root_body,
                ch.root_changed_at,
                ch.root_fp,
                CASE
                  WHEN t.kind = 'correction' AND t.claim_fingerprint IS NULL THEN t.body->>'supersedes'
                  ELSE NULL
                END AS next_id,
                ch.depth + 1
              FROM chain ch
              INNER JOIN relay_sc_records t
                ON t.account_id = ch.account_id
               AND t.record_id = ch.next_id
              WHERE ch.depth < 8
                AND ch.next_id IS NOT NULL
                AND t.state <> 'deleted'
                AND (t.claim_fingerprint IS NULL OR t.claim_fingerprint <> $2)
            )
            SELECT
              ch.root_id AS "recordId",
              ch.root_revision AS "revision",
              ch.root_body AS "body",
              ch.root_changed_at::double precision AS "changedAt",
              ch.root_fp AS "claimFingerprint"
            FROM chain ch
            INNER JOIN relay_sc_records target
              ON target.account_id = ch.account_id
             AND target.record_id = ch.next_id
            WHERE ch.next_id IS NOT NULL
              AND target.state <> 'deleted'
              AND target.claim_fingerprint = $2
            ORDER BY ch.root_changed_at DESC, ch.root_id ASC
            LIMIT 1`,
            params,
          )
          .pipe(Effect.mapError(failed("read-candidate-correction-legacy")));
        const [legacy] = yield* decodeCorrectionRows(legacyRows).pipe(
          Effect.mapError(failed("parse-candidate-correction-legacy")),
        );
        if (legacy !== undefined && !correctionsById.has(legacy.recordId)) {
          const candidate = toCorrectionCandidate(legacy, request.fingerprint);
          if (candidate !== null) correctionsById.set(legacy.recordId, candidate);
        }
      }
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
      return {
        acceptedPlan,
        corrections: [...correctionsById.values()],
        superseded,
        duplicate,
      };
    }),
  };
});

export type RecordFacts = Effect.Success<ReturnType<typeof make>>;
