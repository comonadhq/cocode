# 0027. Relay OpenAPI auth, prod-only deploy, CLI login expiry, and Postgres RLS

Status: Accepted
Date: 2026-12-01
Supersedes: none

## Context

The hosted relay carries four durable constraints across its HTTP contract, Cloudflare deployment, CLI OAuth table, and PostgreSQL schema:

1. `OpenApi.fromApi` rejects duplicate `HttpApiSecurity` definitions registered under the same scheme key across groups.
2. The hosted relay provisions a single production Hyperdrive and Postgres database; preview stages have no backing database.
3. `relay_cli_login_codes` stores short-lived bearer tokens alongside a text `expires_at_epoch_ms` column that cannot undergo a table-rewriting `ALTER COLUMN TYPE` in production.
4. Relay Postgres tables are queried exclusively by the Worker connecting as the table owner, so non-owner roles must default-deny without adding per-table policies that block owner queries.

## Decisions

### D1. Environment API groups share one `environmentBearer` security instance

`RelayEnvironmentAuth` and `SharedContextEnvironmentAuth` both reference the single `RelayEnvironmentBearerAuthorization` definition exported from [relayAuth.ts](../../packages/contracts/src/relayAuth.ts) so OpenAPI generation emits one `environmentBearer` scheme and `/openapi.json` and `/docs` stay valid.

[criterion:S1-API-1] `OpenApi.fromApi(RelayHttpApi)` emits one `environmentBearer` scheme shared by `RelayServerGroup` and `SharedContextEnvironmentGroup`, `/openapi.json` and `/docs` return HTTP 200, and both groups enforce `environmentBearer` authentication.

### D2. Relay deployment accepts only `prod` and keeps no preview stages

`infra/relay/alchemy.run.ts` deploys `prod` only and stops non-prod stages before provisioning `RelayHyperdrive`, without preview-stage or preview-tunnel sweeper modules.

[criterion:S1-DEPLOY-1] Non-prod relay deploy stages fail with the prod-only message before provisioning, and preview-stage modules and sweeper wiring are removed while live `deploymentConfig.ts` helpers stay intact.

### D3. CLI login codes validate expiry safely in place, scrub expired loopback tokens, and prune independently

`expires_at_epoch_ms` stays a text column validated with a planner-safe `CASE WHEN ... ~ '^[0-9]{1,16}$'` predicate bounded by `Number.MAX_SAFE_INTEGER` (`9007199254740991`) across TypeScript and SQL to avoid a locking table rewrite, predicate-reordered bigint casts, or JS/SQL safe-integer drift.
Expired loopback exchanges transition through `consumed` immediately so stored tokens are scrubbed even before cron runs, while a wrong PKCE verifier on a live code leaves it redeemable.
Approvals, denials, and token grants lock the row in a materialized CTE and compare `expires_at_epoch_ms` against the caller clock plus elapsed PostgreSQL lock-wait time (`clock_timestamp() - statement_timestamp()`) so at most one session is issued, lock waits past expiry never commit, and deleted rows are never resurrected.
`runRelayMaintenanceCron` runs `pruneExpiredCliLoginCodes` independently of sibling sweeps, deleting expired, consumed, unsafe-integer, and malformed rows while keeping unexpired `denied` rows so polling clients receive `access_denied`.

[criterion:S1-CLI-1] Scheduled cron maintenance prunes expired, consumed, malformed, and overflow CLI login rows even when sibling maintenance sweeps fail, while keeping unexpired `denied` rows intact and recovering on the next tick after transient delete failures.

[criterion:S1-CLI-2] Exchanging an expired loopback code clears its stored tokens immediately and returns `invalid_grant`, while a wrong PKCE verifier on a live loopback code leaves the code redeemable.

[criterion:S1-CLI-3] Concurrent loopback or device redemptions and approvals enforce an unexpired SQL CAS predicate so at most one token grant succeeds and a cron-deleted row is never resurrected.

[criterion:S1-CLI-4] `expires_at_epoch_ms` validation uses one planner-safe numeric predicate (`^[0-9]{1,16}$` and `<= Number.MAX_SAFE_INTEGER`) across SQL and TypeScript without bigint cast errors or table rewrites.

### D4. Every relay table and `relay_migrations` enables unforced policy-free RLS

Every table in [schema.ts](../../infra/relay/src/persistence/schema.ts) uses `pgTable.withRLS`, and [migration.sql](../../infra/relay/migrations/postgres/20261201140000_enable_relay_rls/migration.sql) enables RLS using unqualified table names under `SET LOCAL lock_timeout = '10s'` with no `FORCE ROW LEVEL SECURITY` and zero policies.
Unqualified names respect non-`public` `search_path` schemas, while unforced policy-free RLS keeps table-owner Worker access unaffected and denies non-owner roles without `BYPASSRLS`.
[migrate-postgres.ts](../../infra/relay/scripts/migrate-postgres.ts) checks `pg_class.relrowsecurity` in `current_schema()` and runs the `relay_migrations` bootstrap DDL under `SET LOCAL lock_timeout = '10s'` only when needed, avoiding repeated `AccessExclusiveLock` acquisition on subsequent deploys and keeping SQL migrations runnable in test fixtures without `relay_migrations`.

[criterion:S1-RLS-1] Every table in `RelaySchema` and `relay_migrations` has `relrowsecurity = true`, `relforcerowsecurity = false`, and zero policies on fresh and upgraded databases, with zero `relfilenode` rewrites.

[criterion:S1-RLS-2] Migration SQL uses unqualified table names so a non-`public` `search_path` targets the active schema rather than a decoy `public` table.

[criterion:S1-RLS-3] On real PostgreSQL, the table owner reads and writes normally after migration while a non-owner role sees zero rows and fails writes with SQLSTATE `42501`.

#### Proof contract

[RelayCliLoginAndRls.tla](../../.astack/models/RelayCliLoginAndRls.tla) ([config](../../.astack/models/RelayCliLoginAndRls.cfg)) models CLI login transitions (`redeemLoopbackCode`, `pollDeviceCode`, `pruneExpiredCliLoginCodes`, `runRelayMaintenanceCron`) and owner vs. non-owner RLS access across `domain` and `migrations` tables, verifying `NoTokensAfterConsumed`, `AtMostOneGrant`, `NoExpiredGrant`, `LiveDeniedSurvivesCron`, `RlsIsolatesNonOwner`, and `RlsPreservesOwner` with no category laws declared.
The [controls matrix](../../.astack/relay-s1-controls.json) links all nine criteria to their tests; finite model checking and local Postgres tests do not verify live hosted database credentials or Cloudflare deploy state.
