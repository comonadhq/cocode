# 0009. Nested relay queries come from the query builder

Status: Accepted
Date: 2026-11-08

## Context

In production the relay Worker gets its database from `Drizzle.Postgres` in `@alchemy.run/drizzle` ([worker.ts](../../infra/relay/src/worker.ts)).
That database is a proxy chain. A query that starts from it records each call and replays the chain when the relay runs the query.
The proxy replays a chain only when it is a direct argument of a call.
When a query from that database sits inside another query, for example in `exists()`, `notExists()`, `inArray()` or a `sql` template, Drizzle renders it as empty text.

Postgres then gets text such as `or (not exists )`. It reads `exists` as a column name and fails with 42703 `column "exists" does not exist`.

The relay tests use a plain Drizzle database on PGlite ([test kit](../../infra/relay/src/persistence/pgliteRelayDb.testkit.ts)), which renders nested queries correctly.
So a unit test that passes does not show that the Worker sends the nested query.

The defect reached the relay two times.
`EnvironmentCredentials.revokeForEnvironmentPublicKey` built its `notExists()` subquery from the relay database until upstream #4692 changed it to `QueryBuilder`.
`McpClientSnapshots` had the defect from PR 48 until this decision.
Its prune failed on each 5-minute cron, 288 times each day, and each environment unlink failed and rolled back.
`DeliveryAttempts.pruneExpired` never had the defect. It used `QueryBuilder`, a code comment and a proxy test from its first version.

### D1. A nested relay query is built with QueryBuilder

A relay query that sits inside another query is built with `new QueryBuilder()` from `drizzle-orm/pg-core`, never from the relay database or a transaction handle.
The outer query still runs on the relay database.
A test of a nested query runs the service method on the real `Drizzle.Postgres` proxy and examines the SQL in the failed query error.
A plain PGlite test alone does not prove a nested query.

[criterion:RELAY-NESTED-QUERY-RENDERS] Each relay statement that nests a query sends the full nested query from the Worker's proxied database. The MCP client snapshot prune and the unlink removal send the live link subquery. That subquery correlates on environment id and public key and keeps only unrevoked links.

#### Formal claim

[McpSnapshotCleanup.tla](../../.astack/models/McpSnapshotCleanup.tla) models the MCP client snapshots and the links of a set of environments, with one link for each environment.
The [config](../../.astack/models/McpSnapshotCleanup.cfg) gives two environments.
`Prune` keeps a snapshot only when its clients have time left and its environment has a live link.
`Unlink` revokes the link and removes its snapshot in one step, as the unlink transaction does.
`Relink` makes a revoked link live again.

A publish has two steps, as in the relay.
`Authenticate` examines the live link when the request starts. `Insert` writes the snapshot later and does not examine the link again.
So an unlink can come between them and leave a snapshot for the revoked key.

`UnlinkRemovesSnapshot` states that the unlink step leaves no snapshot for its key.
`PruneLeavesOnlyHeldSnapshots` states that the next prune removes each snapshot that no live link holds, including a late insert.
A `Prune` that deletes nothing, which is what the empty nested query caused, must violate `PruneLeavesOnlyHeldSnapshots`.
The safety model needs no fairness assumption.

#### Category composition

`SnapshotRows` are the rows of `relay_mcp_client_snapshots`.
The artifact arrow `prune` maps `SnapshotRows` to `PrunedSnapshotRows`.
`PrunedSnapshotRows` hold no snapshot whose clients have no time left, and no snapshot whose key no live link holds.
The artifact arrow `removeUnlinked` maps `SnapshotRows` to `UnlinkedKeyFreeRows`.
`UnlinkedKeyFreeRows` hold no snapshot for the unlinked environment key while no live link holds that key.

`prune` reads the clock, and both arrows send their statement to the database over the network.
Each arrow can fail with `McpClientSnapshotPersistenceError`.
Links do not change.
The arrows declare no custom composition, identity operator, functor, or monad.
All eight category laws are inapplicable.

#### Implementation correspondence

`Prune` maps to `McpClientSnapshots.prune`, which the Worker cron runs every 5 minutes.
`Unlink` maps to `revokeEnvironmentLinkRecord` in the relay API, which calls `McpClientSnapshots.removeUnlinked` in the unlink transaction.
`Authenticate` maps to `EnvironmentCredentials.authenticate`, `Insert` maps to `McpClientSnapshots.publish`, and `Relink` maps to `EnvironmentLinks.upsert`.
The live link predicate of `Prune` and `Unlink` maps to the `liveLinkHoldsSnapshotKey` subquery.

#### Verification

The [matrix](../../.astack/relay-nested-query-controls.json) links the criterion to the [control](../../infra/relay/src/mcpClients/McpClientSnapshots.test.ts).
The control runs `prune` and `removeUnlinked` on the real proxy with a closed port and examines the SQL that each one sends.
With the nested query built on the relay database, both cases send `(not exists )` and fail.

## Consequences

A new nested relay query needs `QueryBuilder` and a proxy control.
The PGlite test kit still uses a plain database. So only the proxy controls in `DeliveryAttempts.test.ts` and `McpClientSnapshots.test.ts` see this defect class.
