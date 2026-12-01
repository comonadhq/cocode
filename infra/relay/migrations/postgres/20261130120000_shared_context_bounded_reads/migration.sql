CREATE OR REPLACE FUNCTION sc_code_unit_key(unit integer) RETURNS bytea
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
  SELECT CASE
    WHEN unit < 128 THEN pg_catalog.set_byte(pg_catalog.decode('00', 'hex'), 0, unit)
    WHEN unit < 2048 THEN pg_catalog.set_byte(
      pg_catalog.set_byte(pg_catalog.decode('0000', 'hex'), 0, 192 + unit / 64),
      1,
      128 + unit % 64
    )
    ELSE pg_catalog.set_byte(
      pg_catalog.set_byte(
        pg_catalog.set_byte(pg_catalog.decode('000000', 'hex'), 0, 224 + unit / 4096),
        1,
        128 + (unit / 64) % 64
      ),
      2,
      128 + unit % 64
    )
  END
$$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION sc_utf16_key(value text) RETURNS bytea
LANGUAGE plpgsql IMMUTABLE STRICT PARALLEL SAFE AS $$
DECLARE
  result bytea := ''::bytea;
  cp integer;
  unit integer;
BEGIN
  FOR offset_idx IN 1..pg_catalog.char_length(value) LOOP
    cp := pg_catalog.ascii(pg_catalog.substr(value, offset_idx, 1));
    IF cp < 65536 THEN
      IF cp < 128 THEN
        result := result || pg_catalog.set_byte(pg_catalog.decode('00', 'hex'), 0, cp);
      ELSIF cp < 2048 THEN
        result := result || pg_catalog.set_byte(
          pg_catalog.set_byte(pg_catalog.decode('0000', 'hex'), 0, 192 + cp / 64),
          1,
          128 + cp % 64
        );
      ELSE
        result := result || pg_catalog.set_byte(
          pg_catalog.set_byte(
            pg_catalog.set_byte(pg_catalog.decode('000000', 'hex'), 0, 224 + cp / 4096),
            1,
            128 + (cp / 64) % 64
          ),
          2,
          128 + cp % 64
        );
      END IF;
    ELSE
      unit := 55296 + ((cp - 65536) / 1024);
      result := result || pg_catalog.set_byte(
        pg_catalog.set_byte(
          pg_catalog.set_byte(pg_catalog.decode('000000', 'hex'), 0, 224 + unit / 4096),
          1,
          128 + (unit / 64) % 64
        ),
        2,
        128 + unit % 64
      );
      unit := 56320 + ((cp - 65536) % 1024);
      result := result || pg_catalog.set_byte(
        pg_catalog.set_byte(
          pg_catalog.set_byte(pg_catalog.decode('000000', 'hex'), 0, 224 + unit / 4096),
          1,
          128 + (unit / 64) % 64
        ),
        2,
        128 + unit % 64
      );
    END IF;
  END LOOP;
  RETURN result;
END
$$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION sc_json_id_key(value text) RETURNS bytea
LANGUAGE plpgsql IMMUTABLE STRICT PARALLEL SAFE AS $$
DECLARE
  json_text text := pg_catalog.to_json(value)::text;
  result bytea := ''::bytea;
  cp integer;
  unit integer;
BEGIN
  FOR offset_idx IN 1..pg_catalog.char_length(json_text) LOOP
    cp := pg_catalog.ascii(pg_catalog.substr(json_text, offset_idx, 1));
    IF cp < 65536 THEN
      IF cp < 128 THEN
        result := result || pg_catalog.set_byte(pg_catalog.decode('00', 'hex'), 0, cp);
      ELSIF cp < 2048 THEN
        result := result || pg_catalog.set_byte(
          pg_catalog.set_byte(pg_catalog.decode('0000', 'hex'), 0, 192 + cp / 64),
          1,
          128 + cp % 64
        );
      ELSE
        result := result || pg_catalog.set_byte(
          pg_catalog.set_byte(
            pg_catalog.set_byte(pg_catalog.decode('000000', 'hex'), 0, 224 + cp / 4096),
            1,
            128 + (cp / 64) % 64
          ),
          2,
          128 + cp % 64
        );
      END IF;
    ELSE
      unit := 55296 + ((cp - 65536) / 1024);
      result := result || pg_catalog.set_byte(
        pg_catalog.set_byte(
          pg_catalog.set_byte(pg_catalog.decode('000000', 'hex'), 0, 224 + unit / 4096),
          1,
          128 + (unit / 64) % 64
        ),
        2,
        128 + unit % 64
      );
      unit := 56320 + ((cp - 65536) % 1024);
      result := result || pg_catalog.set_byte(
        pg_catalog.set_byte(
          pg_catalog.set_byte(pg_catalog.decode('000000', 'hex'), 0, 224 + unit / 4096),
          1,
          128 + (unit / 64) % 64
        ),
        2,
        128 + unit % 64
      );
    END IF;
  END LOOP;
  RETURN result;
END
$$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION sc_text_digest(value text) RETURNS bytea
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
  SELECT pg_catalog.sha256(pg_catalog.convert_to(value, 'UTF8'))
$$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION sc_account_json_keys(account_id text, items jsonb, field text) RETURNS text[]
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT COALESCE(
    ARRAY(
      SELECT scoped_key
      FROM (
        SELECT DISTINCT account_id || pg_catalog.chr(31) || key_val AS scoped_key
        FROM (
          SELECT CASE
            WHEN field IS NULL THEN
              CASE WHEN pg_catalog.jsonb_typeof(elem) = 'string' THEN elem #>> '{}' ELSE NULL END
            ELSE elem ->> field
          END AS key_val
          FROM pg_catalog.jsonb_array_elements(
            CASE
              WHEN account_id IS NOT NULL AND items IS NOT NULL AND pg_catalog.jsonb_typeof(items) = 'array'
              THEN items
              ELSE '[]'::jsonb
            END
          ) AS elem
        ) AS extracted
        WHERE key_val IS NOT NULL
      ) AS deduped
      ORDER BY scoped_key COLLATE "C"
    ),
    ARRAY[]::text[]
  )
$$;--> statement-breakpoint
SET LOCAL lock_timeout = '10s';--> statement-breakpoint
LOCK TABLE "relay_sc_account_heads" IN SHARE ROW EXCLUSIVE MODE;--> statement-breakpoint
CREATE INDEX "idx_relay_sc_records_active_kind" ON "relay_sc_records" ("account_id","kind","record_id") WHERE "state" = 'active';--> statement-breakpoint
CREATE INDEX "idx_relay_sc_records_snapshot_topic" ON "relay_sc_records" ("account_id","shared_project_id",sc_utf16_key("body"->'workScope'->>'workScopeId'),"changed_at" DESC,"record_id") WHERE "kind" = 'working-snapshot' AND "state" = 'active' AND octet_length("body"->'workScope'->>'workScopeId') <= 512;--> statement-breakpoint
CREATE INDEX "idx_relay_sc_records_snapshot_topic_overflow" ON "relay_sc_records" ("account_id","shared_project_id","changed_at" DESC,"record_id") WHERE "kind" = 'working-snapshot' AND "state" = 'active' AND octet_length("body"->'workScope'->>'workScopeId') > 512;--> statement-breakpoint
CREATE INDEX "idx_relay_sc_records_snapshot_covers" ON "relay_sc_records" USING gin (sc_account_json_keys("account_id","body"->'covers','streamKey')) WITH (fastupdate = off) WHERE "kind" = 'working-snapshot' AND "body" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "idx_relay_sc_records_snapshot_plan" ON "relay_sc_records" ("account_id",("body"->'acceptedPlan'->>'recordId'),"record_id") WHERE "kind" = 'working-snapshot' AND "body" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "idx_relay_sc_records_correction_target" ON "relay_sc_records" ("account_id",("body"->>'supersedes')) WHERE "kind" = 'correction' AND "state" = 'active';--> statement-breakpoint
CREATE INDEX "idx_relay_sc_records_review_contests" ON "relay_sc_records" ("account_id",("body"->'contests'->>'recordId'),"record_id") WHERE "kind" = 'review-item' AND "state" = 'active';--> statement-breakpoint
CREATE INDEX "idx_relay_sc_sources_capture_thread" ON "relay_sc_sources" ("account_id",("origin"->>'environmentId'),sc_text_digest("origin"->>'threadId'),"range_first","source_unit_id") WHERE "origin"->>'_tag' = 'capture' AND "state" <> 'deleted';--> statement-breakpoint
CREATE INDEX "idx_relay_sc_sources_project" ON "relay_sc_sources" ("account_id","shared_project_id","source_unit_id") WHERE "state" <> 'deleted';--> statement-breakpoint
CREATE INDEX "idx_relay_sc_sources_import_grant" ON "relay_sc_sources" ("account_id",("origin"->>'importGrantId')) WHERE "origin"->>'_tag' = 'import';--> statement-breakpoint
CREATE INDEX "idx_relay_sc_sources_staging_environment" ON "relay_sc_sources" ("account_id",("origin"->>'environmentId')) WHERE "state" = 'staging';--> statement-breakpoint
CREATE INDEX "idx_relay_sc_sources_copied_units" ON "relay_sc_sources" USING gin (sc_account_json_keys("account_id","manifest"->'copiedSources','sourceUnitId')) WITH (fastupdate = off) WHERE "manifest" ? 'copiedSources';--> statement-breakpoint
CREATE INDEX "idx_relay_sc_sources_copied_records" ON "relay_sc_sources" USING gin (sc_account_json_keys("account_id","manifest"->'copiedFrom','recordId')) WITH (fastupdate = off) WHERE "manifest" ? 'copiedFrom';--> statement-breakpoint
CREATE INDEX "idx_relay_sc_sources_fragment" ON "relay_sc_sources" ("account_id","shared_project_id","stream_key",("manifest"->'fragment'->>'group'),"source_unit_id") WHERE "manifest" ? 'fragment';--> statement-breakpoint
CREATE INDEX "idx_relay_sc_sources_topic" ON "relay_sc_sources" ("account_id","shared_project_id",sc_utf16_key("manifest"->'workScope'->>'workScopeId'),"published_at" DESC,"source_unit_id") WHERE "state" = 'published' AND "origin"->>'_tag' = 'capture' AND "manifest" ? 'workScope' AND "manifest"->>'sourceClass' NOT IN ('runtime-guidance','echo','unknown') AND COALESCE("manifest"->'copiedFrom','[]'::jsonb) = '[]'::jsonb AND COALESCE("manifest"->'copiedSources','[]'::jsonb) = '[]'::jsonb AND octet_length("manifest"->'workScope'->>'workScopeId') <= 512;--> statement-breakpoint
CREATE INDEX "idx_relay_sc_sources_topic_overflow" ON "relay_sc_sources" ("account_id","shared_project_id","published_at" DESC,"source_unit_id") WHERE "state" = 'published' AND "origin"->>'_tag' = 'capture' AND "manifest" ? 'workScope' AND "manifest"->>'sourceClass' NOT IN ('runtime-guidance','echo','unknown') AND COALESCE("manifest"->'copiedFrom','[]'::jsonb) = '[]'::jsonb AND COALESCE("manifest"->'copiedSources','[]'::jsonb) = '[]'::jsonb AND octet_length("manifest"->'workScope'->>'workScopeId') > 512;--> statement-breakpoint
CREATE INDEX "idx_relay_sc_suppressions_recent" ON "relay_sc_suppressions" ("account_id","changed_at" DESC,"suppression_id");--> statement-breakpoint
CREATE INDEX "idx_relay_sc_suppressions_record" ON "relay_sc_suppressions" ("account_id","record_id","record_revision","suppression_id") WHERE "state" = 'active';--> statement-breakpoint
CREATE INDEX "idx_relay_sc_suppressions_active_fingerprint" ON "relay_sc_suppressions" ("account_id","claim_fingerprint") WHERE "state" = 'active';--> statement-breakpoint
CREATE INDEX "idx_relay_sc_suppressions_account_units" ON "relay_sc_suppressions" USING gin (sc_account_json_keys("account_id","unit_ids",NULL)) WITH (fastupdate = off) WHERE "state" = 'active';--> statement-breakpoint
CREATE INDEX "idx_relay_sc_deletions_recent" ON "relay_sc_deletions" ("account_id","changed_at" DESC,"deletion_id");--> statement-breakpoint
CREATE INDEX "idx_relay_sc_deletions_target" ON "relay_sc_deletions" ("account_id",("scope"->>'_tag'),sc_text_digest(COALESCE("scope"->>'sharedProjectId',"scope"->>'threadId',"scope"->>'recordId','')),"changed_at" DESC);--> statement-breakpoint
CREATE INDEX "idx_relay_sc_deletions_source_units" ON "relay_sc_deletions" USING gin (sc_account_json_keys("account_id","scope"->'sourceUnitIds',NULL)) WITH (fastupdate = off) WHERE "scope"->>'_tag' = 'source-units';--> statement-breakpoint
CREATE INDEX "idx_relay_sc_control_requests_pending" ON "relay_sc_control_requests" ("account_id","changed_at","request_id") WHERE "state" = 'pending';--> statement-breakpoint
CREATE INDEX "idx_relay_sc_import_grants_environment" ON "relay_sc_import_grants" ("account_id","environment_id","import_grant_id");--> statement-breakpoint
CREATE INDEX "idx_relay_sc_import_grants_preview" ON "relay_sc_import_grants" ("account_id","environment_id","preview_id","import_grant_id");--> statement-breakpoint
CREATE INDEX "idx_relay_sc_staged_chunks_environment" ON "relay_sc_staged_chunks" ("account_id","environment_id","staged_at");--> statement-breakpoint
CREATE INDEX "idx_relay_sc_shared_projects_active" ON "relay_sc_shared_projects" ("account_id","shared_project_id") WHERE "deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX "idx_relay_sc_runs_overview" ON "relay_sc_runs" ("account_id","requested_at" DESC NULLS LAST,"changed_at" DESC,"run_id","pass_id") WHERE "pass_id" IS NULL OR ("state"->>'_tag') IS DISTINCT FROM 'pending';--> statement-breakpoint
CREATE INDEX "idx_relay_sc_passes_overview" ON "relay_sc_passes" ("account_id","requested_at" DESC,"pass_id");--> statement-breakpoint
CREATE INDEX "idx_relay_sc_unit_tombstones_range" ON "relay_sc_unit_tombstones" ("account_id","stream_key","range_last","range_first","import_generation_floor");--> statement-breakpoint
CREATE INDEX "idx_relay_sc_snap_records" ON "relay_sc_records" ("account_id",sc_json_id_key("record_id"));--> statement-breakpoint
CREATE INDEX "idx_relay_sc_snap_sources" ON "relay_sc_sources" ("account_id",sc_json_id_key("source_unit_id")) WHERE "state" <> 'staging';--> statement-breakpoint
CREATE INDEX "idx_relay_sc_snap_projects" ON "relay_sc_shared_projects" ("account_id",sc_json_id_key("shared_project_id"));--> statement-breakpoint
CREATE INDEX "idx_relay_sc_snap_links" ON "relay_sc_project_links" (sc_text_digest("account_id"),sc_json_id_key("environment_id"),sc_json_id_key("local_project_id"));--> statement-breakpoint
CREATE INDEX "idx_relay_sc_snap_suppressions" ON "relay_sc_suppressions" ("account_id",sc_json_id_key("suppression_id"));--> statement-breakpoint
CREATE INDEX "idx_relay_sc_snap_deletions" ON "relay_sc_deletions" ("account_id",sc_json_id_key("deletion_id"));--> statement-breakpoint
CREATE INDEX "idx_relay_sc_snap_grants" ON "relay_sc_import_grants" ("account_id",sc_json_id_key("import_grant_id"));--> statement-breakpoint
CREATE INDEX "idx_relay_sc_snap_requests" ON "relay_sc_control_requests" ("account_id",sc_json_id_key("request_id"));--> statement-breakpoint
CREATE INDEX "idx_relay_sc_snap_runs" ON "relay_sc_runs" ("account_id",sc_json_id_key("run_id"));
