CREATE TABLE "relay_sc_environment_sync" (
	"account_id" varchar(191),
	"environment_id" varchar(191),
	"binding_id" varchar(64) NOT NULL,
	"epoch" integer NOT NULL,
	"revision" bigint NOT NULL,
	"received_at" varchar(64) NOT NULL,
	CONSTRAINT "relay_sc_environment_sync_pkey" PRIMARY KEY("account_id","environment_id")
);
--> statement-breakpoint
ALTER TABLE "relay_sc_environment_sync" ENABLE ROW LEVEL SECURITY;