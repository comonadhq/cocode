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
Another account claims the credential when its link with that key is live, or was revoked at or after the credential was minted.
That account can have minted the credential and then unlinked.
When another account claims it, the credential keeps no account, and that environment needs a fresh link.
Revoked credentials keep no account, because no reader uses a revoked credential.
The migration never changes a credential that already has an account.
No code treats a credential with no account as bound.

[criterion:RELAY-LEGACY-CREDENTIAL-BACKFILL] After all relay migrations run, a live legacy credential gets the account of its only live link. That link has the same environment and key. No other account has a link with that key that is live, or that was revoked at or after the credential was minted. A credential with an account keeps it. Every other legacy credential keeps no account.

#### Formal claim

[CredentialBackfill.tla](../../.astack/models/CredentialBackfill.tla) models the credentials and links of one environment before and after the migration.
The [config](../../.astack/models/CredentialBackfill.cfg) gives two credentials, two accounts, and two keys.
The module gives two instants for mints and revocations.
`Backfill` runs at most twice, so the model also shows that a second run changes nothing.
`UniqueLiveLinkBinds`, `OtherLegacyStayUnbound`, and `OwnersNeverChange` state the criterion.
A `Backfill` that overwrites an existing account must violate `OwnersNeverChange`.
The safety model needs no fairness assumption.

#### Category composition

The artifact arrow `backfillCredentialUsers` maps the rows of `relay_environment_credentials` and `relay_environment_links` to the same rows with the backfilled accounts.
Links, keys, revocations, and credential hashes do not change.
It declares no custom composition, identity operator, functor, or monad.
All eight category laws are inapplicable.

#### Implementation correspondence

`Backfill` maps to the migration `UPDATE`, `linkLive` maps to its join, and `Claimants` maps to its `NOT EXISTS` clause.
The relay [migration runner](../../infra/relay/scripts/migrate-postgres.ts) applies each migration once, in name order, in one transaction.
The [control](../../infra/relay/src/environments/EnvironmentCredentials.bound.test.ts) writes legacy rows after the shared context migration in PGlite and then applies the rest.
It examines the account overview, `authenticateBound`, and the account of each credential.

#### Verification

The [matrix](../../.astack/credential-backfill-controls.json) links the criterion to that control.
Deleting any one clause of the `UPDATE` made the control fail, except the two environment id matches.
Those two deletions change no row while each environment has its own public keys, as in the fixture.
The model does not examine the SQL text, and PGlite is not the production Postgres.
