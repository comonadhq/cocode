UPDATE "relay_environment_credentials" AS c
SET "user_id" = l."user_id"
FROM "relay_environment_links" AS l
WHERE c."user_id" IS NULL
  AND c."revoked_at" IS NULL
  AND l."environment_id" = c."environment_id"
  AND l."environment_public_key" = c."environment_public_key"
  AND l."revoked_at" IS NULL
  AND NOT EXISTS (
    SELECT 1
    FROM "relay_environment_links" AS other
    WHERE other."environment_id" = c."environment_id"
      AND other."user_id" <> l."user_id"
      AND (
        other."revoked_at" IS NULL
        OR other."revoked_at"::timestamptz >= c."created_at"::timestamptz - interval '10 minutes'
      )
  );
