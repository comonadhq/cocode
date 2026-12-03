SET LOCAL lock_timeout = '10s';
--> statement-breakpoint
LOCK TABLE "relay_sc_account_heads" IN SHARE ROW EXCLUSIVE MODE;
--> statement-breakpoint
CREATE TABLE "relay_sc_batch_receipts" (
  "account_id" varchar(191) NOT NULL REFERENCES "relay_sc_account_heads"("account_id"),
  "idempotency_key" varchar(128) NOT NULL,
  "request_digest" varchar(64) NOT NULL,
  "receipt" jsonb NOT NULL,
  "account_revision" bigint NOT NULL,
  PRIMARY KEY ("account_id", "idempotency_key"),
  CONSTRAINT "relay_sc_batch_receipts_revision_positive" CHECK ("account_revision" > 0),
  CONSTRAINT "relay_sc_batch_receipts_digest_len" CHECK (char_length("request_digest") = 64),
  CONSTRAINT "relay_sc_batch_receipts_outcome_tag" CHECK (("receipt"->'outcome'->>'_tag') IN ('batch', 'rejected'))
);
--> statement-breakpoint
ALTER TABLE "relay_sc_batch_receipts" ENABLE ROW LEVEL SECURITY;
