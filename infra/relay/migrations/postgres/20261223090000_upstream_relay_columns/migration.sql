SET LOCAL lock_timeout = '10s';
--> statement-breakpoint
ALTER TABLE "relay_host_requests" ADD COLUMN "network_digest" varchar(64);
--> statement-breakpoint
ALTER TABLE "relay_managed_endpoint_allocations" ADD COLUMN "connector_token" text;
--> statement-breakpoint
ALTER TABLE "relay_agent_activity_rows" ADD COLUMN "proof_window_start" integer;
--> statement-breakpoint
ALTER TABLE "relay_agent_activity_rows" ADD COLUMN "proof_jtis" text[];
--> statement-breakpoint
ALTER TABLE "relay_agent_activity_rows" ADD COLUMN "previous_proof_jtis" text[];
