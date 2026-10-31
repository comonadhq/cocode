CREATE TABLE "relay_mcp_client_snapshots" (
	"environment_id" varchar(191),
	"environment_public_key" text,
	"clients" jsonb NOT NULL,
	"generated_at" varchar(64) NOT NULL,
	"expires_at" varchar(64),
	"created_at" varchar(64) NOT NULL,
	"updated_at" varchar(64) NOT NULL,
	CONSTRAINT "relay_mcp_client_snapshots_pkey" PRIMARY KEY("environment_id","environment_public_key")
);
--> statement-breakpoint
ALTER TABLE "relay_mcp_client_snapshots" ENABLE ROW LEVEL SECURITY;
