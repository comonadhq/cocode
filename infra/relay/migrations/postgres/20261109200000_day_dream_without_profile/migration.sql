UPDATE "relay_sc_account_controls"
SET "controls" = jsonb_set("controls", '{routine,profile}', 'null'::jsonb)
WHERE "controls" -> 'routine' -> 'profile' IS DISTINCT FROM 'null'::jsonb;
--> statement-breakpoint
UPDATE "relay_sc_runs" AS r
SET "state" = jsonb_set(
  r."state",
  '{reason}',
  CASE
    WHEN (c."controls" -> 'routine' ->> 'enabled')::boolean THEN '"no-eligible-environment"'::jsonb
    ELSE '"routine-disabled"'::jsonb
  END
)
FROM "relay_sc_account_controls" AS c
WHERE c."account_id" = r."account_id"
  AND r."state" ->> '_tag' = 'pending'
  AND r."state" ->> 'reason' IN ('no-profile', 'unqualified-profile');
