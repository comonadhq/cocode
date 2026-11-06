CREATE TABLE "relay_sc_account_controls" (
	"account_id" varchar(191) PRIMARY KEY,
	"controls" jsonb NOT NULL,
	"last_capture_disabled_at" bigint,
	"last_nightly_due_key" varchar(96),
	"changed_at" bigint NOT NULL
);
--> statement-breakpoint
ALTER TABLE "relay_sc_account_controls" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "relay_sc_account_heads" (
	"account_id" varchar(191) PRIMARY KEY,
	"revision" bigint DEFAULT 0 NOT NULL,
	"head_change_id" varchar(64),
	"epoch" integer DEFAULT 1 NOT NULL,
	"log_floor" bigint DEFAULT 0 NOT NULL,
	"recovery_hold" varchar(64),
	"enabled_at" varchar(64) NOT NULL,
	"updated_at" varchar(64) NOT NULL,
	CONSTRAINT "relay_sc_head_revision_nonnegative" CHECK ("revision" >= 0),
	CONSTRAINT "relay_sc_head_epoch_positive" CHECK ("epoch" > 0),
	CONSTRAINT "relay_sc_head_floor_valid" CHECK ("log_floor" >= 0 AND "log_floor" <= "revision")
);
--> statement-breakpoint
ALTER TABLE "relay_sc_account_heads" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "relay_sc_changes" (
	"account_id" varchar(191),
	"revision" bigint,
	"change_id" varchar(64) NOT NULL,
	"seq" integer,
	"epoch" integer NOT NULL,
	"ref" jsonb NOT NULL,
	CONSTRAINT "relay_sc_changes_pkey" PRIMARY KEY("account_id","revision","seq")
);
--> statement-breakpoint
ALTER TABLE "relay_sc_changes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "relay_sc_control_requests" (
	"account_id" varchar(191),
	"request_id" varchar(96),
	"environment_id" varchar(191) NOT NULL,
	"proposer" jsonb NOT NULL,
	"command" jsonb NOT NULL,
	"state" varchar(16) NOT NULL,
	"changed_at" bigint NOT NULL,
	CONSTRAINT "relay_sc_control_requests_pkey" PRIMARY KEY("account_id","request_id")
);
--> statement-breakpoint
ALTER TABLE "relay_sc_control_requests" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "relay_sc_deletions" (
	"account_id" varchar(191),
	"deletion_id" varchar(96),
	"scope" jsonb NOT NULL,
	"state" varchar(32) NOT NULL,
	"changed_at" bigint NOT NULL,
	CONSTRAINT "relay_sc_deletions_pkey" PRIMARY KEY("account_id","deletion_id")
);
--> statement-breakpoint
ALTER TABLE "relay_sc_deletions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "relay_sc_import_grants" (
	"account_id" varchar(191),
	"import_grant_id" varchar(96),
	"environment_id" varchar(191) NOT NULL,
	"binding_id" varchar(64) NOT NULL,
	"preview_id" varchar(96) NOT NULL,
	"root_id" varchar(96) NOT NULL,
	"shared_project_id" varchar(64) NOT NULL,
	"selections" jsonb NOT NULL,
	"generation" integer NOT NULL,
	"state" varchar(16) NOT NULL,
	"changed_at" bigint NOT NULL,
	CONSTRAINT "relay_sc_import_grants_pkey" PRIMARY KEY("account_id","import_grant_id")
);
--> statement-breakpoint
ALTER TABLE "relay_sc_import_grants" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "relay_sc_project_links" (
	"account_id" varchar(191),
	"environment_id" varchar(191),
	"local_project_id" varchar(191),
	"shared_project_id" varchar(64) NOT NULL,
	"generation" integer NOT NULL,
	"state" varchar(16) NOT NULL,
	"capture_enabled" boolean NOT NULL,
	"last_capture_disabled_at" bigint,
	"changed_at" bigint NOT NULL,
	CONSTRAINT "relay_sc_project_links_pkey" PRIMARY KEY("account_id","environment_id","local_project_id"),
	CONSTRAINT "relay_sc_link_generation_positive" CHECK ("generation" > 0)
);
--> statement-breakpoint
ALTER TABLE "relay_sc_project_links" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "relay_sc_receipts" (
	"account_id" varchar(191),
	"idempotency_key" varchar(128),
	"request_digest" varchar(64) NOT NULL,
	"receipt" jsonb NOT NULL,
	"account_revision" bigint NOT NULL,
	CONSTRAINT "relay_sc_receipts_pkey" PRIMARY KEY("account_id","idempotency_key")
);
--> statement-breakpoint
ALTER TABLE "relay_sc_receipts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "relay_sc_record_evidence" (
	"account_id" varchar(191),
	"record_id" varchar(96),
	"source_unit_id" varchar(96),
	CONSTRAINT "relay_sc_record_evidence_pkey" PRIMARY KEY("account_id","record_id","source_unit_id")
);
--> statement-breakpoint
ALTER TABLE "relay_sc_record_evidence" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "relay_sc_records" (
	"account_id" varchar(191),
	"record_id" varchar(96),
	"kind" varchar(32) NOT NULL,
	"revision" integer NOT NULL,
	"shared_project_id" varchar(64),
	"body" jsonb,
	"author" jsonb NOT NULL,
	"claim_fingerprint" varchar(64),
	"state" varchar(16) NOT NULL,
	"changed_at" bigint NOT NULL,
	CONSTRAINT "relay_sc_records_pkey" PRIMARY KEY("account_id","record_id"),
	CONSTRAINT "relay_sc_record_body_state" CHECK (("state" = 'deleted' AND "body" IS NULL) OR ("state" IN ('active', 'superseded') AND "body" IS NOT NULL AND "body"->>'_tag' = "kind"))
);
--> statement-breakpoint
ALTER TABLE "relay_sc_records" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "relay_sc_run_inputs" (
	"account_id" varchar(191),
	"run_id" varchar(96),
	"source_unit_id" varchar(96),
	"outcome" varchar(16),
	"outcome_reason" text,
	CONSTRAINT "relay_sc_run_inputs_pkey" PRIMARY KEY("account_id","run_id","source_unit_id")
);
--> statement-breakpoint
ALTER TABLE "relay_sc_run_inputs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "relay_sc_runs" (
	"account_id" varchar(191),
	"run_id" varchar(96),
	"purpose" varchar(32) NOT NULL,
	"due_key" varchar(96) NOT NULL,
	"state" jsonb NOT NULL,
	"claim_environment_id" varchar(191),
	"claim_credential_id" varchar(64),
	"claim_epoch" integer DEFAULT 0 NOT NULL,
	"claim_plan_refs" jsonb DEFAULT '[]' NOT NULL,
	"lease_expires_at" timestamp with time zone,
	"joined_requests" integer DEFAULT 0 NOT NULL,
	"changed_at" bigint NOT NULL,
	CONSTRAINT "relay_sc_runs_pkey" PRIMARY KEY("account_id","run_id")
);
--> statement-breakpoint
ALTER TABLE "relay_sc_runs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "relay_sc_shared_projects" (
	"account_id" varchar(191),
	"shared_project_id" varchar(64),
	"name" text NOT NULL,
	"deleted_at" bigint,
	"changed_at" bigint NOT NULL,
	CONSTRAINT "relay_sc_shared_projects_pkey" PRIMARY KEY("account_id","shared_project_id")
);
--> statement-breakpoint
ALTER TABLE "relay_sc_shared_projects" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "relay_sc_sources" (
	"account_id" varchar(191),
	"source_unit_id" varchar(96),
	"shared_project_id" varchar(64) NOT NULL,
	"stream_key" varchar(191) NOT NULL,
	"range_first" integer NOT NULL,
	"range_last" integer NOT NULL,
	"origin" jsonb NOT NULL,
	"manifest" jsonb NOT NULL,
	"state" varchar(16) NOT NULL,
	"byte_length" bigint NOT NULL,
	"published_at" bigint,
	"deleted_at" bigint,
	CONSTRAINT "relay_sc_sources_pkey" PRIMARY KEY("account_id","source_unit_id"),
	CONSTRAINT "relay_sc_source_range_valid" CHECK ("range_first" >= 0 AND "range_last" >= "range_first"),
	CONSTRAINT "relay_sc_source_size_nonnegative" CHECK ("byte_length" >= 0)
);
--> statement-breakpoint
ALTER TABLE "relay_sc_sources" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "relay_sc_staged_chunks" (
	"account_id" varchar(191),
	"source_unit_id" varchar(96),
	"chunk_index" integer,
	"digest" varchar(64) NOT NULL,
	"body" bytea NOT NULL,
	"environment_id" varchar(191) NOT NULL,
	"credential_id" varchar(64) NOT NULL,
	"staged_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "relay_sc_staged_chunks_pkey" PRIMARY KEY("account_id","source_unit_id","chunk_index"),
	CONSTRAINT "relay_sc_chunk_index_nonnegative" CHECK ("chunk_index" >= 0),
	CONSTRAINT "relay_sc_chunk_size_bounded" CHECK (octet_length("body") <= 262144)
);
--> statement-breakpoint
ALTER TABLE "relay_sc_staged_chunks" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "relay_sc_suppressions" (
	"account_id" varchar(191),
	"suppression_id" varchar(96),
	"record_id" varchar(96) NOT NULL,
	"record_revision" integer NOT NULL,
	"unit_ids" jsonb NOT NULL,
	"claim_fingerprint" varchar(64) NOT NULL,
	"state" varchar(16) NOT NULL,
	"changed_at" bigint NOT NULL,
	CONSTRAINT "relay_sc_suppressions_pkey" PRIMARY KEY("account_id","suppression_id")
);
--> statement-breakpoint
ALTER TABLE "relay_sc_suppressions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "relay_sc_unit_tombstones" (
	"account_id" varchar(191),
	"stream_key" varchar(191),
	"range_first" integer,
	"range_last" integer NOT NULL,
	"import_generation_floor" integer NOT NULL,
	"deletion_id" varchar(96),
	CONSTRAINT "relay_sc_unit_tombstones_pkey" PRIMARY KEY("account_id","stream_key","range_first","deletion_id")
);
--> statement-breakpoint
ALTER TABLE "relay_sc_unit_tombstones" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "relay_sc_usage" (
	"account_id" varchar(191) PRIMARY KEY,
	"stored_bytes" bigint DEFAULT 0 NOT NULL,
	"staged_bytes" bigint DEFAULT 0 NOT NULL,
	"limit_bytes" bigint,
	CONSTRAINT "relay_sc_usage_nonnegative" CHECK ("stored_bytes" >= 0 AND "staged_bytes" >= 0),
	CONSTRAINT "relay_sc_limit_positive" CHECK ("limit_bytes" IS NULL OR "limit_bytes" > 0)
);
--> statement-breakpoint
ALTER TABLE "relay_sc_usage" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "relay_environment_credentials" ADD COLUMN "user_id" varchar(191);--> statement-breakpoint
CREATE INDEX "idx_relay_sc_project_links_shared" ON "relay_sc_project_links" ("account_id","shared_project_id");--> statement-breakpoint
CREATE INDEX "idx_relay_sc_record_evidence_unit" ON "relay_sc_record_evidence" ("account_id","source_unit_id");--> statement-breakpoint
CREATE INDEX "idx_relay_sc_records_project_kind" ON "relay_sc_records" ("account_id","shared_project_id","kind");--> statement-breakpoint
CREATE INDEX "idx_relay_sc_run_inputs_unit" ON "relay_sc_run_inputs" ("account_id","source_unit_id");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_relay_sc_runs_due" ON "relay_sc_runs" ("account_id","purpose","due_key");--> statement-breakpoint
CREATE INDEX "idx_relay_sc_sources_stream" ON "relay_sc_sources" ("account_id","stream_key","range_first");--> statement-breakpoint
CREATE INDEX "idx_relay_sc_staged_chunks_age" ON "relay_sc_staged_chunks" ("staged_at");--> statement-breakpoint
ALTER TABLE "relay_sc_changes" ADD CONSTRAINT "relay_sc_changes_uFtV9ZWjZKFT_fkey" FOREIGN KEY ("account_id") REFERENCES "relay_sc_account_heads"("account_id");--> statement-breakpoint
ALTER TABLE "relay_sc_control_requests" ADD CONSTRAINT "relay_sc_control_requests_xAB0uHSM0BjG_fkey" FOREIGN KEY ("account_id") REFERENCES "relay_sc_account_heads"("account_id");--> statement-breakpoint
ALTER TABLE "relay_sc_deletions" ADD CONSTRAINT "relay_sc_deletions_HageVTFrADdF_fkey" FOREIGN KEY ("account_id") REFERENCES "relay_sc_account_heads"("account_id");--> statement-breakpoint
ALTER TABLE "relay_sc_import_grants" ADD CONSTRAINT "relay_sc_import_grants_WyohH2ofpgGR_fkey" FOREIGN KEY ("account_id") REFERENCES "relay_sc_account_heads"("account_id");--> statement-breakpoint
ALTER TABLE "relay_sc_project_links" ADD CONSTRAINT "relay_sc_project_links_RlfKmfj32uUv_fkey" FOREIGN KEY ("account_id") REFERENCES "relay_sc_account_heads"("account_id");--> statement-breakpoint
ALTER TABLE "relay_sc_receipts" ADD CONSTRAINT "relay_sc_receipts_c7pTsRolezlJ_fkey" FOREIGN KEY ("account_id") REFERENCES "relay_sc_account_heads"("account_id");--> statement-breakpoint
ALTER TABLE "relay_sc_record_evidence" ADD CONSTRAINT "relay_sc_record_evidence_yRX2rnMbI6q5_fkey" FOREIGN KEY ("account_id") REFERENCES "relay_sc_account_heads"("account_id");--> statement-breakpoint
ALTER TABLE "relay_sc_records" ADD CONSTRAINT "relay_sc_records_HzttcnREj55s_fkey" FOREIGN KEY ("account_id") REFERENCES "relay_sc_account_heads"("account_id");--> statement-breakpoint
ALTER TABLE "relay_sc_run_inputs" ADD CONSTRAINT "relay_sc_run_inputs_S1wymILggoe7_fkey" FOREIGN KEY ("account_id") REFERENCES "relay_sc_account_heads"("account_id");--> statement-breakpoint
ALTER TABLE "relay_sc_runs" ADD CONSTRAINT "relay_sc_runs_account_id_relay_sc_account_heads_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "relay_sc_account_heads"("account_id");--> statement-breakpoint
ALTER TABLE "relay_sc_shared_projects" ADD CONSTRAINT "relay_sc_shared_projects_nFA8onZYgTDm_fkey" FOREIGN KEY ("account_id") REFERENCES "relay_sc_account_heads"("account_id");--> statement-breakpoint
ALTER TABLE "relay_sc_sources" ADD CONSTRAINT "relay_sc_sources_SBgKUnMVyZkc_fkey" FOREIGN KEY ("account_id") REFERENCES "relay_sc_account_heads"("account_id");--> statement-breakpoint
ALTER TABLE "relay_sc_staged_chunks" ADD CONSTRAINT "relay_sc_staged_chunks_bxsOhhffh4KT_fkey" FOREIGN KEY ("account_id") REFERENCES "relay_sc_account_heads"("account_id");--> statement-breakpoint
ALTER TABLE "relay_sc_suppressions" ADD CONSTRAINT "relay_sc_suppressions_zpPeDq9lQARI_fkey" FOREIGN KEY ("account_id") REFERENCES "relay_sc_account_heads"("account_id");--> statement-breakpoint
ALTER TABLE "relay_sc_unit_tombstones" ADD CONSTRAINT "relay_sc_unit_tombstones_yJTKkDNQ4GIJ_fkey" FOREIGN KEY ("account_id") REFERENCES "relay_sc_account_heads"("account_id");