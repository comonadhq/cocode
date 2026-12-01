SET LOCAL lock_timeout = '10s';
--> statement-breakpoint
LOCK TABLE "relay_sc_account_heads" IN SHARE ROW EXCLUSIVE MODE;
--> statement-breakpoint
CREATE TABLE "relay_sc_thread_capture_policies" (
  "account_id" varchar(191) NOT NULL REFERENCES "relay_sc_account_heads"("account_id"),
  "environment_id" varchar(191) NOT NULL,
  "thread_key" bytea NOT NULL,
  "thread_id" text NOT NULL,
  "excluded" boolean NOT NULL,
  "changed_at" bigint NOT NULL,
  "last_excluded_at" bigint NOT NULL,
  PRIMARY KEY ("account_id", "environment_id", "thread_key"),
  CONSTRAINT "relay_sc_thread_capture_policies_key_len" CHECK (octet_length("thread_key") = 32),
  CONSTRAINT "relay_sc_thread_capture_policies_key_digest" CHECK ("thread_key" = sc_text_digest("thread_id")),
  CONSTRAINT "relay_sc_thread_capture_policies_revisions" CHECK ("last_excluded_at" > 0 AND "changed_at" >= "last_excluded_at"),
  CONSTRAINT "relay_sc_thread_capture_policies_excluded_rev" CHECK (NOT "excluded" OR "changed_at" = "last_excluded_at")
);
--> statement-breakpoint
ALTER TABLE "relay_sc_thread_capture_policies" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE INDEX "idx_relay_sc_thread_capture_policies_excluded"
  ON "relay_sc_thread_capture_policies" ("account_id", "changed_at" DESC, "environment_id", "thread_key")
  WHERE "excluded";
--> statement-breakpoint
CREATE INDEX "idx_relay_sc_thread_capture_policies_env_recent"
  ON "relay_sc_thread_capture_policies" ("account_id", "environment_id", "excluded", "changed_at" DESC, "thread_key");
