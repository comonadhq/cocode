SET LOCAL lock_timeout = '10s';
--> statement-breakpoint
ALTER TABLE "relay_mobile_devices" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "relay_live_activities" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "relay_environment_links" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "relay_managed_endpoint_allocations" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "relay_upstream_api_pauses" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "relay_managed_tunnel_limits" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "relay_environment_credentials" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "relay_agent_activity_rows" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "relay_delivery_attempts" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "relay_cli_login_codes" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "relay_dpop_proofs" ENABLE ROW LEVEL SECURITY;
