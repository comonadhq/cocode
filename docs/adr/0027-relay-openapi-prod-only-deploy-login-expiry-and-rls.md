# 0027. Relay OpenAPI shares one environment bearer scheme, deploys prod-only, prunes expired CLI login codes, and enforces Postgres RLS

Status: Accepted
Date: 2026-12-01
Supersedes: none

## Context

Three issues affected the hosted relay contract, deployment surface, and PostgreSQL security posture on `main`:

1. `RelayServerGroup` and `SharedContextEnvironmentGroup` each defined a separate `HttpApiSecurity.http({ scheme: "bearer" })` instance under the key `environmentBearer`, causing `OpenApi.fromApi` to emit two conflicting `environmentBearer` security schemes and failing `/openapi.json` and `/docs` generation (`#68`).
2. `infra/relay/alchemy.run.ts` retained unused preview-stage deployment and tunnel-sweeper plumbing (`previewStages.ts`, `previewTunnelSweep.ts`) even though hosted relay stages run in `prod` only (`#59`).
3. `relay_cli_login_codes` had no scheduled expiry pruning, expired loopback exchanges left stored tokens in place until deletion, approval and token grant updates lacked an unexpired SQL compare-and-swap guard, and 11 non-shared-context relay tables plus `relay_migrations` did not enable PostgreSQL Row Level Security (`#55`).

## Decisions

### D1. Relay OpenAPI shares one `environmentBearer` security definition across environment groups

`packages/contracts/src/relayAuth.ts` exports a single `RelayEnvironmentBearerAuthorization` `HttpApiSecurity` definition and both `RelayEnvironmentAuth` (`packages/contracts/src/relay.ts`) and `SharedContextEnvironmentAuth` (`packages/contracts/src/sharedContextRelay.ts`) reference that same instance.
`OpenApi.fromApi(RelayHttpApi)` emits one `environmentBearer` security scheme and both `/openapi.json` and `/docs` return HTTP 200 while enforcing `environmentBearer` authentication on both groups.

[criterion:S1-API-1] `OpenApi.fromApi(RelayHttpApi)` emits one `environmentBearer` scheme shared by `RelayServerGroup` and `SharedContextEnvironmentGroup`, `/openapi.json` and `/docs` return HTTP 200, and both groups enforce `environmentBearer` authentication.

### D2. Relay deployment enforces prod-only stages without preview stages or sweepers

`infra/relay/src/previewStages.ts`, `infra/relay/src/previewTunnelSweep.ts`, and their tests are deleted, and `infra/relay/alchemy.run.ts` removes preview-stage wiring while keeping live `deploymentConfig.ts` helpers.
Non-prod stages stop with the prod-only message before provisioning `RelayHyperdrive`.

[criterion:S1-DEPLOY-1] Non-prod relay deploy stages fail with the prod-only message before provisioning, and preview-stage modules and sweeper wiring are removed while live `deploymentConfig.ts` helpers stay intact.

### D3. CLI login codes prune on cron, clear expired loopback tokens immediately, and guard approval and grant with an unexpired SQL CAS predicate

`packages/shared/src/auth/deviceCode.ts` (`redeemLoopbackCode`) transitions expired or already-consumed loopback codes through `consumed(record)` to clear stored tokens immediately while preserving live codes after a wrong PKCE verifier.
`infra/relay/src/auth/CliLogin.ts` validates text `expires_at_epoch_ms` values with the single safe pattern `^[0-9]{1,18}$` across both TypeScript parsing (`epoch`) and SQL predicates, clears expired loopback tokens on exchange, guards approval and token grants with `requireUnexpired: true` SQL CAS predicates, and exports `pruneExpiredCliLoginCodes`.
`pruneExpiredCliLoginCodes` deletes consumed rows, rows with `expires_at_epoch_ms <= now`, and malformed or bigint-overflow text values while keeping unexpired `pending`, `approved`, and `denied` rows.
`infra/relay/src/cron.ts` (`runRelayMaintenanceCron`) runs `pruneExpiredCliLoginCodes` as an independent concurrent maintenance job in `infra/relay/src/worker.ts` so sibling sweep failures cannot starve expiry cleanup.

[criterion:S1-CLI-1] Scheduled cron maintenance prunes expired, consumed, malformed, and bigint-overflow CLI login rows even when sibling maintenance sweeps fail, while keeping unexpired `denied` rows intact and recovering on the next tick after transient delete failures.

[criterion:S1-CLI-2] Exchanging an expired loopback code clears its stored tokens immediately and returns `invalid_grant`, while a wrong PKCE verifier on a live loopback code leaves the code redeemable.

[criterion:S1-CLI-3] Concurrent loopback or device redemptions and approvals enforce an unexpired SQL CAS predicate so at most one token grant succeeds and a cron-deleted row is never resurrected.

[criterion:S1-CLI-4] `expires_at_epoch_ms` validation uses one safe numeric predicate (`^[0-9]{1,18}$`) across SQL and TypeScript without bigint cast errors or table rewrites.

### D4. Every relay Postgres table and `relay_migrations` enables RLS without `FORCE` and without policies

All 11 remaining domain tables in `infra/relay/src/persistence/schema.ts` switch to `pgTable.withRLS`.
Migration `infra/relay/migrations/postgres/20261201140000_enable_relay_rls/migration.sql` sets `SET LOCAL lock_timeout = '10s'` and runs unqualified `ALTER TABLE "<name>" ENABLE ROW LEVEL SECURITY` for those 11 tables (no `FORCE ROW LEVEL SECURITY`, zero policies, no `public.` schema prefix).
`infra/relay/scripts/migrate-postgres.ts` enables RLS on `relay_migrations` in its bootstrap transaction on both fresh and upgraded databases.
The Worker connects as the table owner (`relforcerowsecurity = false`) so owner access continues unchanged while non-owner roles without `BYPASSRLS` see zero rows and fail writes with SQLSTATE `42501`.

[criterion:S1-RLS-1] Every table in `RelaySchema` and `relay_migrations` has `relrowsecurity = true`, `relforcerowsecurity = false`, and zero policies on fresh and upgraded databases, with zero `relfilenode` rewrites.

[criterion:S1-RLS-2] Migration SQL uses unqualified table names so a non-`public` `search_path` targets the active schema rather than a decoy `public` table.

[criterion:S1-RLS-3] On real PostgreSQL, the table owner reads and writes normally after migration while a non-owner role sees zero rows and fails writes with SQLSTATE `42501`.

#### Formal claim

[RelayCliLoginAndRls.tla](../../.astack/models/RelayCliLoginAndRls.tla) models CLI login code creation, approval, denial, token redemption, expired loopback cleanup, cron pruning under sibling sweep failures, and RLS migration across domain tables and `relay_migrations`.
The [config](../../.astack/models/RelayCliLoginAndRls.cfg) checks two codes (`c1`, `c2`), `MaxTime = 2`, and two table classes (`domain`, `migrations`).
It proves `TypeOK`, `AtMostOneGrant`, `NoExpiredGrant`, `NoTokensAfterConsumed`, `LiveDeniedSurvivesCron`, `LiveDeniedHasNoTokens`, `RlsIsolatesNonOwner`, and `RlsPreservesOwner` with no fairness assumption.
Omitting `hasTokens' = [hasTokens EXCEPT ![c] = FALSE]` in `RedeemExpiredLoopback` violates `NoTokensAfterConsumed`.

#### Category composition

`redeemLoopbackCode` maps `(LoginCodeRecord, verifier, nowEpochMs)` to a tagged redemption result carrying the next `LoginCodeRecord`, and `pollDeviceCode` maps `(LoginCodeRecord, nowEpochMs)` to `DevicePollResult`.
`pruneExpiredCliLoginCodes` and `runRelayMaintenanceCron` compose the relay maintenance effects without changing existing route contracts.
No custom composition operator, identity arrow, functor, or monad is declared; all eight category laws are inapplicable.

#### Implementation correspondence

- `RedeemExpiredLoopback` and `RedeemWrongVerifierLoopback` map to `redeemLoopbackCode` in [deviceCode.ts](../../packages/shared/src/auth/deviceCode.ts) and `exchange` in [CliLogin.ts](../../infra/relay/src/auth/CliLogin.ts).
- `ApproveDevice`, `DenyDevice`, and `RedeemGrant` map to `approveDevice`, `exchange`, and `transitionFrom(..., { requireUnexpired: true })` in [CliLogin.ts](../../infra/relay/src/auth/CliLogin.ts).
- `CronPrune` maps to `pruneExpiredCliLoginCodes` in [CliLogin.ts](../../infra/relay/src/auth/CliLogin.ts) wired through `runRelayMaintenanceCron` in [cron.ts](../../infra/relay/src/cron.ts) and [worker.ts](../../infra/relay/src/worker.ts).
- `ApplyRlsMigration` maps to [migration.sql](../../infra/relay/migrations/postgres/20261201140000_enable_relay_rls/migration.sql), [schema.ts](../../infra/relay/src/persistence/schema.ts), and [migrate-postgres.ts](../../infra/relay/scripts/migrate-postgres.ts).

#### Verification

The [controls matrix](../../.astack/relay-s1-controls.json) links `S1-API-1`, `S1-DEPLOY-1`, `S1-CLI-1` through `S1-CLI-4`, and `S1-RLS-1` through `S1-RLS-3` to focused tests in [relay.test.ts](../../packages/contracts/src/relay.test.ts), [Api.test.ts](../../infra/relay/src/http/Api.test.ts), [deploymentConfig.test.ts](../../infra/relay/src/deploymentConfig.test.ts), [deviceCode.test.ts](../../packages/shared/src/auth/deviceCode.test.ts), [CliLogin.test.ts](../../infra/relay/src/auth/CliLogin.test.ts), and [migrations.test.ts](../../infra/relay/src/persistence/migrations.test.ts).
Local PostgreSQL 17 verification (`relay_owner` vs `relay_anon`) additionally proves `S1-RLS-1` through `S1-RLS-3` against a real PostgreSQL engine.
Finite model checking and local database tests do not prove live hosted database credentials or Cloudflare deploy state; hosted rollout remains gated on owner approval.
