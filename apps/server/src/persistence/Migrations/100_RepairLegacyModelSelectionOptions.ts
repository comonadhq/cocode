import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import type * as Statement from "effect/sql/Statement";

const repairModelSelectionOptions = Effect.fn("repairLegacyModelSelectionOptions")(function* (
  events: "unversioned" | "versioned",
) {
  const sql = yield* SqlClient.SqlClient;
  const restoreArray = (
    table: "projection_threads" | "projection_projects" | "orchestration_events",
    column: "model_selection_json" | "default_model_selection_json" | "payload_json",
    path: "$.options" | "$.modelSelection.options" | "$.defaultModelSelection.options",
    eligible: Statement.Fragment = sql`1`,
  ) => {
    const payload = sql.literal(column);
    const arrayText = sql`CASE WHEN json_valid(${payload}) THEN
      CASE WHEN json_type(${payload}, ${path}) = 'text' THEN json_extract(${payload}, ${path}) END
    END`;
    return sql`
      UPDATE ${sql.literal(table)}
      SET ${payload} = json_set(${payload}, ${path}, json(${arrayText}))
      WHERE ${eligible}
        AND CASE WHEN json_valid(${arrayText}) THEN
          json_type(${arrayText}) = 'array'
          AND NOT EXISTS (
            SELECT 1 FROM json_each(${arrayText}) AS option
            WHERE CASE WHEN option.type = 'object' THEN
              json_type(option.value, '$.id') IS NOT 'text'
              OR COALESCE(json_type(option.value, '$.value'), '') NOT IN ('text', 'true', 'false')
              ELSE 1 END
          )
        END
    `;
  };

  yield* restoreArray("projection_threads", "model_selection_json", "$.options");
  yield* restoreArray("projection_projects", "default_model_selection_json", "$.options");

  const legacy = events === "unversioned" ? sql`1` : sql`application_event_version = 1`;
  yield* restoreArray(
    "orchestration_events",
    "payload_json",
    "$.modelSelection.options",
    sql`aggregate_kind = 'thread' AND ${legacy} AND event_type IN (
      'thread.created', 'thread.meta-updated', 'thread.turn-start-requested'
    )`,
  );

  const legacyProject =
    events === "unversioned"
      ? legacy
      : sql`(${legacy} OR (
          application_event_version = 2 AND event_type = 'project.created'
          AND event_id = 'migration:39:project:' || stream_id || ':baseline'
        ))`;
  yield* restoreArray(
    "orchestration_events",
    "payload_json",
    "$.defaultModelSelection.options",
    sql`aggregate_kind = 'project' AND ${legacyProject}
      AND event_type IN ('project.created', 'project.meta-updated')`,
  );
});

export const repairUnversionedModelSelectionOptions = repairModelSelectionOptions("unversioned");

export default repairModelSelectionOptions("versioned");
