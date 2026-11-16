SET LOCAL lock_timeout = '10s';--> statement-breakpoint
LOCK TABLE "relay_sc_account_heads" IN SHARE ROW EXCLUSIVE MODE;--> statement-breakpoint
UPDATE "relay_sc_sources" AS "s"
SET "published_time" = "c"."last_staged"
FROM (
  SELECT "account_id", "source_unit_id", max("staged_at") AS "last_staged"
  FROM "relay_sc_staged_chunks"
  GROUP BY "account_id", "source_unit_id"
) AS "c"
WHERE "c"."account_id" = "s"."account_id"
  AND "c"."source_unit_id" = "s"."source_unit_id";
--> statement-breakpoint
CREATE INDEX "idx_relay_sc_records_fingerprint" ON "relay_sc_records" ("account_id","claim_fingerprint") WHERE "state" = 'active';--> statement-breakpoint
CREATE INDEX "idx_relay_sc_runs_pass" ON "relay_sc_runs" ("account_id","pass_id");--> statement-breakpoint
CREATE INDEX "idx_relay_sc_runs_started" ON "relay_sc_runs" ("account_id","started_at");--> statement-breakpoint
CREATE INDEX "idx_relay_sc_runs_open" ON "relay_sc_runs" ("account_id") WHERE "state"->>'_tag' IN ('pending', 'claimed');--> statement-breakpoint
CREATE INDEX "idx_relay_sc_sources_published_time" ON "relay_sc_sources" ("account_id","published_time") WHERE "state" = 'published';--> statement-breakpoint
CREATE INDEX "idx_relay_sc_suppressions_active_units" ON "relay_sc_suppressions" USING gin ("unit_ids" jsonb_path_ops) WHERE "state" = 'active';