import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    ALTER TABLE shared_context_cache ADD COLUMN scope_project_id TEXT AS (
      coalesce(json_extract(entity_json, '$.manifest.sharedProjectId'),
               json_extract(entity_json, '$.record.body.workScope.sharedProjectId'))
    ) VIRTUAL
  `;
  yield* sql`
    ALTER TABLE shared_context_cache ADD COLUMN scope_environment_id TEXT AS (
      coalesce(json_extract(entity_json, '$.manifest.workScope.environmentId'),
               json_extract(entity_json, '$.record.body.workScope.environmentId'))
    ) VIRTUAL
  `;
  yield* sql`
    ALTER TABLE shared_context_cache ADD COLUMN scope_thread_id TEXT AS (
      coalesce(json_extract(entity_json, '$.manifest.workScope.threadId'),
               json_extract(entity_json, '$.record.body.workScope.threadId'))
    ) VIRTUAL
  `;
  yield* sql`
    ALTER TABLE shared_context_cache ADD COLUMN scope_branch TEXT AS (
      coalesce(json_extract(entity_json, '$.manifest.workScope.branch'),
               json_extract(entity_json, '$.record.body.workScope.branch'))
    ) VIRTUAL
  `;
  yield* sql`
    CREATE INDEX shared_context_cache_topic_thread
    ON shared_context_cache(account_id, scope_project_id, scope_environment_id, scope_thread_id)
    WHERE scope_project_id IS NOT NULL
  `;
  yield* sql`
    CREATE INDEX shared_context_cache_topic_branch
    ON shared_context_cache(account_id, scope_project_id, scope_branch)
    WHERE scope_branch IS NOT NULL
  `;
});
