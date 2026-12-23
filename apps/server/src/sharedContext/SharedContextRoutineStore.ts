import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { ProjectId, type EnvironmentId } from "@cocode/contracts/baseSchemas";
import {
  AccountId,
  BindingId,
  ClaimEpoch,
  DayDreamRunId,
  EvidenceRef,
  PublicationEnvelope,
  AccountControlState,
  type DayDreamRun,
  type SharedProjectId,
  HydratedEntity,
} from "@cocode/contracts/sharedContext";
import { entityKey } from "./sync.ts";
import { SharedContextStoreError } from "./SharedContextTypes.ts";

export const RoutineJournal = Schema.Struct({
  accountId: AccountId,
  bindingId: BindingId,
  runId: DayDreamRunId,
  claimEpoch: ClaimEpoch,
  inputs: Schema.Array(EvidenceRef),
  result: Schema.NullOr(PublicationEnvelope),
});
export type RoutineJournal = typeof RoutineJournal.Type;

export class SharedContextRoutineStore extends Context.Service<
  SharedContextRoutineStore,
  {
    readonly read: (
      accountId: AccountId,
    ) => Effect.Effect<RoutineJournal | null, SharedContextStoreError>;
    readonly controls: (
      accountId: AccountId,
    ) => Effect.Effect<AccountControlState | null, SharedContextStoreError>;
    readonly runs: (
      accountId: AccountId,
    ) => Effect.Effect<ReadonlyArray<DayDreamRun>, SharedContextStoreError>;
    readonly linkedProjects: (
      accountId: AccountId,
      environmentId: EnvironmentId,
    ) => Effect.Effect<ReadonlyArray<SharedProjectId>, SharedContextStoreError>;
    readonly begin: (journal: RoutineJournal) => Effect.Effect<boolean, SharedContextStoreError>;
    readonly complete: (journal: RoutineJournal) => Effect.Effect<boolean, SharedContextStoreError>;
    readonly clear: (journal: RoutineJournal) => Effect.Effect<void, SharedContextStoreError>;
  }
>()("cocode/sharedContext/SharedContextRoutineStore") {}

const encode = Schema.encodeEffect(Schema.fromJsonString(RoutineJournal));
const decodeRows = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ journal_json: Schema.fromJsonString(RoutineJournal) })),
);
const decodeEntities = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ entity_json: Schema.fromJsonString(HydratedEntity) })),
);
const runKeyPrefix = entityKey({ _tag: "run", runId: DayDreamRunId.make("_") }).replace(
  /"_"\]$/,
  "%",
);
const linkKeyPrefix = (environmentId: EnvironmentId) =>
  entityKey({ _tag: "link", environmentId, localProjectId: ProjectId.make("_") }).replace(
    /"_"\]$/,
    "%",
  );
const decodeWritten = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ account_id: AccountId })),
);
const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return SharedContextRoutineStore.of({
    read: Effect.fn("SharedContextRoutineStore.read")(
      function* (accountId) {
        const rows = yield* decodeRows(
          yield* sql`SELECT journal_json FROM shared_context_routine_journal WHERE account_id = ${accountId}`,
        );
        const journal = rows[0]?.journal_json ?? null;
        if (journal !== null && journal.accountId !== accountId)
          return yield* new SharedContextStoreError({
            operation: "readRoutine",
            cause: "Routine journal account differs from its partition.",
          });
        return journal;
      },
      Effect.mapError((cause) => new SharedContextStoreError({ operation: "readRoutine", cause })),
    ),
    controls: Effect.fn("SharedContextRoutineStore.controls")(
      function* (accountId) {
        const rows = yield* decodeEntities(
          yield* sql`SELECT entity_json FROM shared_context_cache WHERE account_id = ${accountId} AND entity_key = ${entityKey({ _tag: "controls" })}`,
        );
        const entity = rows[0]?.entity_json;
        return entity?._tag === "controls" ? entity.controls : null;
      },
      Effect.mapError(
        (cause) => new SharedContextStoreError({ operation: "routineControls", cause }),
      ),
    ),
    runs: Effect.fn("SharedContextRoutineStore.runs")(
      function* (accountId) {
        const rows = yield* decodeEntities(
          yield* sql`SELECT entity_json FROM shared_context_cache WHERE account_id = ${accountId} AND entity_key LIKE ${runKeyPrefix}`,
        );
        return rows.flatMap(({ entity_json }) =>
          entity_json._tag === "run" ? [entity_json.run] : [],
        );
      },
      Effect.mapError((cause) => new SharedContextStoreError({ operation: "routineRuns", cause })),
    ),
    linkedProjects: Effect.fn("SharedContextRoutineStore.linkedProjects")(
      function* (accountId, environmentId) {
        const rows = yield* decodeEntities(
          yield* sql`SELECT entity_json FROM shared_context_cache WHERE account_id = ${accountId} AND entity_key LIKE ${linkKeyPrefix(environmentId)}`,
        );
        return rows
          .flatMap(({ entity_json }) =>
            entity_json._tag === "link" &&
            entity_json.link.environmentId === environmentId &&
            entity_json.link.state === "active"
              ? [entity_json.link.sharedProjectId]
              : [],
          )
          .toSorted();
      },
      Effect.mapError((cause) => new SharedContextStoreError({ operation: "routineLinks", cause })),
    ),
    begin: Effect.fn("SharedContextRoutineStore.begin")(
      function* (journal) {
        const json = yield* encode(journal);
        const rows =
          yield* sql`INSERT INTO shared_context_routine_journal (account_id, journal_json) VALUES (${journal.accountId}, ${json}) ON CONFLICT (account_id) DO NOTHING RETURNING account_id`;
        return rows.length === 1;
      },
      Effect.mapError((cause) => new SharedContextStoreError({ operation: "beginRoutine", cause })),
    ),
    complete: Effect.fn("SharedContextRoutineStore.complete")(
      function* (journal) {
        if (journal.result === null) return false;
        const json = yield* encode(journal);
        const rows = yield* sql.withTransaction(
          sql`UPDATE shared_context_routine_journal SET journal_json = ${json}
          WHERE account_id = ${journal.accountId}
            AND json_extract(journal_json, '$.bindingId') = ${journal.bindingId}
            AND json_extract(journal_json, '$.runId') = ${journal.runId}
            AND json_extract(journal_json, '$.claimEpoch') = ${journal.claimEpoch}
            AND json_extract(journal_json, '$.inputs') = json_extract(${json}, '$.inputs')
            AND json_extract(journal_json, '$.result') IS NULL
          RETURNING account_id`.pipe(Effect.flatMap(decodeWritten)),
        );
        return rows.length === 1;
      },
      Effect.mapError(
        (cause) => new SharedContextStoreError({ operation: "completeRoutine", cause }),
      ),
    ),
    clear: Effect.fn("SharedContextRoutineStore.clear")(
      function* (journal) {
        yield* sql`DELETE FROM shared_context_routine_journal WHERE account_id = ${journal.accountId} AND json_extract(journal_json, '$.bindingId') = ${journal.bindingId} AND json_extract(journal_json, '$.runId') = ${journal.runId} AND json_extract(journal_json, '$.claimEpoch') = ${journal.claimEpoch}`;
      },
      Effect.mapError((cause) => new SharedContextStoreError({ operation: "clearRoutine", cause })),
    ),
  });
});
export const layer = Layer.effect(SharedContextRoutineStore, make);
