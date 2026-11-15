import * as Sc from "@cocode/contracts/sharedContext";
import { and, eq, inArray } from "drizzle-orm";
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

const decodeRecords = Schema.decodeUnknownEffect(Schema.Array(Sc.SharedRecord));

export const make = Effect.fn("RecordFacts.make")(function* (failed: PersistenceFailure) {
  const db = yield* RelayDb.RelayDb;
  const Records = Tables.relayScRecords;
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
  };
});

export type RecordFacts = Effect.Success<ReturnType<typeof make>>;
