SET LOCAL lock_timeout = '10s';--> statement-breakpoint
LOCK TABLE "relay_sc_account_heads" IN SHARE ROW EXCLUSIVE MODE;--> statement-breakpoint
CREATE TABLE "relay_sc_passes" (
	"account_id" varchar(191),
	"pass_id" varchar(96),
	"purpose" varchar(32) NOT NULL,
	"due_key" varchar(96) NOT NULL,
	"night_key" varchar(96) NOT NULL,
	"window_from" timestamp with time zone NOT NULL,
	"window_to" timestamp with time zone NOT NULL,
	"total" integer NOT NULL,
	"state" jsonb NOT NULL,
	"joined_requests" integer DEFAULT 0 NOT NULL,
	"requested_at" varchar(64) NOT NULL,
	"changed_at" bigint NOT NULL,
	CONSTRAINT "relay_sc_passes_pkey" PRIMARY KEY("account_id","pass_id"),
	CONSTRAINT "relay_sc_pass_total_nonnegative" CHECK ("total" >= 0)
);
--> statement-breakpoint
ALTER TABLE "relay_sc_passes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "relay_sc_run_inputs" ADD COLUMN "outcome_detail" varchar(16);--> statement-breakpoint
ALTER TABLE "relay_sc_runs" ADD COLUMN "pass_id" varchar(96);--> statement-breakpoint
ALTER TABLE "relay_sc_runs" ADD COLUMN "started_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "relay_sc_sources" ADD COLUMN "published_time" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "idx_relay_sc_passes_due" ON "relay_sc_passes" ("account_id","purpose","due_key");--> statement-breakpoint
CREATE INDEX "idx_relay_sc_passes_night" ON "relay_sc_passes" ("account_id","night_key");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_relay_sc_passes_running" ON "relay_sc_passes" ("account_id") WHERE "state"->>'_tag' = 'running';--> statement-breakpoint
ALTER TABLE "relay_sc_passes" ADD CONSTRAINT "relay_sc_passes_T61E0G4BzowL_fkey" FOREIGN KEY ("account_id") REFERENCES "relay_sc_account_heads"("account_id");