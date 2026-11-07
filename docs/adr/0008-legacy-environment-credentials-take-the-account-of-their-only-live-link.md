# 0008. Legacy environment credentials take the account of their only live link

Status: Accepted
Date: 2026-11-07

## Context

Before the shared context relay deploy on 2026-11-06, the relay minted environment credentials with no account.
The shared context migration added a nullable `user_id` column to `relay_environment_credentials` and set no value.
The relay accepts a shared context binding only for a credential whose account has a live link with the same environment and public key.
So every environment linked before that deploy showed "Needs relink", and its server did not synchronize shared context.
[ADR 0003 D1](./0003-shared-context-uses-account-authority-through-the-relay.md) requires a fresh binding for an ambiguous legacy credential.

A link request proves that the environment holds its public key for the account that sends the request.
Each new credential revokes the earlier live credentials for the same environment and key.
An unlink revokes only the link of the caller, so the credential stays live while another account has a live link.
A server with a legacy credential never received a binding, so it holds no shared context partition.
Its next sync after the backfill creates the partition, and the user does nothing.

### D1. A migration gives each legacy credential the account of its only live link

The [backfill migration](../../infra/relay/migrations/postgres/20261107213229_backfill_environment_credential_users/migration.sql) changes only live credentials with no account.
It sets the account of the only live link with the same environment and public key.
Another account claims the credential when it has a link on the same environment with any key.
That link must be live, or its revocation must be at most 10 minutes before the mint of the credential, or later.
The account that minted the credential can be that other account.
It can unlink after the mint.
It can also link the environment again with a new key after the mint.
The link upsert keeps one row for each account and environment, so that row then shows only the new key.
The new credential revokes only the credentials with the new key, so the old credential stays live.
The minting account can also unlink during its own link request.
Before shared context, that request wrote the link and minted the credential in two separate statements.
When an unlink by the same account committed between them, its revocation shows a few milliseconds before the mint.
The 10 minute margin covers that race.
An unrelated unlink in that window only makes the environment need a fresh link.
The relay writes each time as ISO 8601 text in UTC, so the migration casts both times to `timestamptz` before it compares them.
When another account claims it, the credential keeps no account, and that environment needs a fresh link.
Revoked credentials keep no account, because no reader uses a revoked credential.
The migration never changes a credential that already has an account.
No code treats a credential with no account as bound.

[criterion:RELAY-LEGACY-CREDENTIAL-BACKFILL] After all relay migrations run, a live legacy credential gets the account of its only live link. That link has the same environment and key. No other account has a live link on that environment with any key. No other account has a link on that environment with a revocation at most 10 minutes before the mint of the credential, or later. A credential with an account keeps it. Every other legacy credential keeps no account.

#### Formal claim

[CredentialBackfill.tla](../../.astack/models/CredentialBackfill.tla) models the credentials and links of one environment before and after the migration.
The [config](../../.astack/models/CredentialBackfill.cfg) gives two credentials, two accounts, and two keys.
The module gives three instants for mints and revocations.
`UnlinkRaceMargin` is one instant and stands for the 10 minute margin.
So a revocation one instant before the mint counts, and a revocation two instants before the mint does not.
`Backfill` runs at most twice, so the model also shows that a second run changes nothing.
`Claimants` counts every account with a link on the environment, whatever its key.
`UniqueLiveLinkBinds`, `OtherLegacyStayUnbound`, and `OwnersNeverChange` state the criterion with `Claimants`.
`Backfill` states the rule in the shape of the SQL, so the invariants also make sure that the two forms agree.
A `Backfill` that ignores the link of another account with another key must violate `OtherLegacyStayUnbound`.
A `Backfill` without `UnlinkRaceMargin` also violates `OtherLegacyStayUnbound`.
The safety model needs no fairness assumption.

#### Category composition

The artifact arrow `backfillCredentialUsers` maps the rows of `relay_environment_credentials` and `relay_environment_links` to the same rows with the backfilled accounts.
Links, keys, revocations, and credential hashes do not change.
It declares no custom composition, identity operator, functor, or monad.
All eight category laws are inapplicable.

#### Implementation correspondence

`Backfill` maps to the migration `UPDATE`. Its `LinkBinds` predicate maps to the join and the `NOT EXISTS` clause.
`UnlinkRaceMargin` maps to `interval '10 minutes'`.
The relay [migration runner](../../infra/relay/scripts/migrate-postgres.ts) applies each migration once, in name order, in one transaction.
The [control](../../infra/relay/src/environments/EnvironmentCredentials.bound.test.ts) writes legacy rows after the shared context migration in PGlite and then applies the rest.
It examines the account overview, `authenticateBound`, and the account of each credential.

#### Verification

The [matrix](../../.astack/credential-backfill-controls.json) links the criterion to that control.
Deleting any one clause of the `UPDATE`, or the margin, makes the control fail.
In the fixture, one server key has links under two environment ids, as after a new environment id file.
It also has a credential whose account has no link, so an overwrite of that account changes a row.
It also has an account that unlinked 3 milliseconds before the mint of its credential, while another account keeps a live link with the same key.
The model does not examine the SQL text, and PGlite is not the production Postgres.
