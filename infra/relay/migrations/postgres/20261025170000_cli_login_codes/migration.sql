CREATE TABLE "relay_cli_login_codes" (
	"code_hash" varchar(64) PRIMARY KEY,
	"kind" varchar(16) NOT NULL,
	"user_code" varchar(16),
	"code_challenge" text,
	"status" varchar(16) NOT NULL,
	"user_id" varchar(64),
	"access_token" text,
	"refresh_token" text,
	"expires_in" integer,
	"expires_at_epoch_ms" varchar(32) NOT NULL,
	"poll_interval_seconds" integer NOT NULL,
	"next_poll_at_epoch_ms" varchar(32)
);
--> statement-breakpoint
CREATE INDEX "idx_relay_cli_login_codes_user_code" ON "relay_cli_login_codes" ("user_code");
--> statement-breakpoint
CREATE INDEX "idx_relay_cli_login_codes_expires_at" ON "relay_cli_login_codes" ("expires_at_epoch_ms");
