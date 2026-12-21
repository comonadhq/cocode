BEGIN;

CREATE SCHEMA IF NOT EXISTS cocode_private;
REVOKE ALL ON SCHEMA cocode_private FROM PUBLIC;

CREATE OR REPLACE FUNCTION cocode_private.verified_host_digests(account_id uuid)
RETURNS TABLE (digest text)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ''
-- PostgreSQL raises an error if row security applies to the function owner.
SET row_security = off
AS $sql$
  -- Match JavaScript trim().toLowerCase(). PGlite lacks ICU, so ASCII uses the C collation.
  WITH eligible AS (
    SELECT btrim(u.email,
      U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF'
    ) AS address
    FROM auth.users AS u
    WHERE u.id = account_id
      AND u.email IS NOT NULL
      AND u.email_confirmed_at IS NOT NULL
      AND u.deleted_at IS NULL
      AND (u.banned_until IS NULL OR u.banned_until <= now())
  ), normalized AS (
    SELECT CASE WHEN octet_length(address) = length(address)
      THEN lower(address COLLATE pg_catalog."C")
      ELSE lower(address COLLATE pg_catalog."unicode") COLLATE pg_catalog."C"
    END AS address
    FROM eligible
  )
  SELECT translate(encode(sha256(convert_to(
    'cocode-host-request-address-v1:' || address, 'UTF8'
  )), 'base64'), '+/=', '-_')
  FROM normalized
$sql$;

REVOKE ALL ON FUNCTION cocode_private.verified_host_digests(uuid) FROM PUBLIC;
GRANT USAGE ON SCHEMA cocode_private TO cocode_relay;
GRANT EXECUTE ON FUNCTION cocode_private.verified_host_digests(uuid) TO cocode_relay;

COMMIT;
