# 0014. Idle shared context sync follows change, and the relay records each machine's sync cursor

Status: Accepted
Date: 2026-11-14
Amended by: 0022, 0024

## Context

[ADR 0013](./0013-shared-context-relay-calls-read-and-write-bounded-rows.md) bounds the rows of each `pull` and each `claim`.
After that fix, an idle environment still sends 36 `binding` calls and 12 `pull` calls each minute.
The scheduler ticks every 5 s. On each tick, sync, upload and the routine each call `binding`, and sync calls `pull`.

`planSync` returns a pull even when the binding head equals the local cursor.
A held upload stages every chunk again on each tick. A held day dream publication tries again on each tick.

Turns, `retrieve`, `propose`, status and imports sync on demand before they read the cache.
So the background loop is not the path that keeps a brief fresh.

The settings page shows the sync state of a machine only after the user presses Check.
The relay keeps no position for a machine, so the overview always returns `lastSyncedRevision: null`.
The v0.1.13 page model shows "In sync with your account." from `lastSyncedRevision` with no epoch or binding check.

Each page open sends 3 relay queries. The overview and the records query read every record of the account with its body.
Each environment receives every change of its account, also for shared projects that it does not link.

The owner turned day dream off on 2026-11-14. The relay cannot tell which servers have the claim gate of ADR 0013.

### D1. The relay stores the sync cursor that each machine sends

A machine sends its applied `SyncCursor` in each `pull` request.
A new server also sends it on `binding`, in the optional query key `cursor`, as the JSON text of a `SyncCursor`.
The contract type `BindingQuery` holds that key.
The relay writes the cursor to the table `relay_sc_environment_sync`, which the hosted migration `20261114160000_shared_context_environment_sync` adds.
The table has one row for each account and environment. It holds the binding id, the epoch, the revision and the relay time of the write.

`binding` writes the cursor only when it equals the epoch, the revision and the `headChangeId` of the head that `binding` reads.
So `binding` reads no change log row.
`pull` writes the cursor only after its witness check passes.
That check refuses a cursor whose `changeId` differs from the change log row at its revision.
`binding` runs in a REPEATABLE READ transaction, as `pull` does. The cursor write waits at most 100 ms for a row lock.

Both paths write only when the row is missing, holds another binding or epoch, or holds a lower revision.
So each binding writes at most once for each new revision.
A failed or conflicting write never fails the `pull` or the `binding` call. The relay logs it.
When a lower cursor commits first, the relay drops a concurrent higher write.
The stored revision then stays lower until the next `pull` or `binding` writes again, but it never goes down.

A completed snapshot writes no row. Its pages show what the relay served, and the machine can stop before it applies the last page.
After a snapshot applies, the probe delay resets. The next probe sends the applied cursor on `binding`, or on `pull` when the head moved.
An old server sends the applied cursor on its next `pull`.

The overview returns the row in the new optional key `EnvironmentBindingView.sync`, as `revision` and `receivedAt`.
It returns the key only for a bound environment whose live credential is the row's binding and whose epoch is the head epoch.
Every other row reads as unknown. `lastSyncedRevision` stays null, so old clients keep a true display.

The relay does not record the revision that it served. A served revision can be one that the machine never applied.

#### Formal claim

For one binding and one epoch, the stored revision never decreases.
`binding` stores only a cursor equal to the head that it read. `pull` stores only a cursor that passed its witness check.
So each stored cursor names the change that the relay log holds at its revision.
The stored revision is at most the account head of that epoch.
A completed snapshot stores no cursor.
A row from another binding or another epoch, or a row of a revoked or relink-required environment, gives no `sync` key.
A write failure changes no `pull` result and no `binding` result.
A dropped write leaves the stored revision below the machine's cursor until the next write, and no write lowers it.

#### Category composition

`SyncCursor` is the position that a machine applied. `EnvironmentSyncRow` is the row of `relay_sc_environment_sync` for one environment.
The artifact arrow `pull` maps a `SyncCursor` to a `PullResult`, and it writes the cursor to `EnvironmentSyncRow`.
The artifact arrow `binding` maps a `BindingQuery` with an optional `SyncCursor` to a `BindingView`. It writes the cursor only at the head.
The overview reads `EnvironmentSyncRow` and maps it to the optional `sync` key of `EnvironmentBindingView`.
The arrows `syncTick` and `syncOnce` belong to D2, and the arrow `claim` belongs to D4.

`pull`, `binding` and `claim` send statements to the database over the network and read the relay clock.
`syncTick` and `syncOnce` read the clock and call the relay over the network.
The contract declares no custom composition, identity operator, functor or monad.

#### Implementation correspondence

`pull` and `binding` in [SharedContextLedger](../../infra/relay/src/sharedContext/SharedContextLedger.ts) write the row.
The overview branch of `query` in the same file reads it.
The relay table is `relayScEnvironmentSync` in [schema.ts](../../infra/relay/src/sharedContext/schema.ts).
The [hosted migration](../../infra/relay/migrations/postgres/20261114160000_shared_context_environment_sync/migration.sql) adds the table and enables row level security.
`BindingQuery` and `EnvironmentBindingView.sync` are in [sharedContext.ts](../../packages/contracts/src/sharedContext.ts).
The `binding` endpoint in [sharedContextRelay.ts](../../packages/contracts/src/sharedContextRelay.ts) takes `BindingQuery` as its query.
`binding` in [SharedContextRelayClient](../../apps/server/src/sharedContext/SharedContextRelayClient.ts) sends the applied cursor.

#### Verification

The [shared context matrix](../../.astack/shared-context-controls.json) links each criterion to its control.
[shared-context-postgres.ts](../../infra/relay/scripts/shared-context-postgres.ts) runs both commit orders on real Postgres and runs concurrent pulls with one credential.
A PGlite test drops the table and shows that the pull still succeeds.
A ledger test reads the overview across a restore and across a relink.
A statement trigger counts one write for ten caught-up pulls.
A ledger test sends a cursor with the head epoch and revision and another `changeId` on `binding`, and `binding` writes no row.
`pull` refuses such a cursor with a recovery hold before it stores a cursor. The control `sc-restore-lineage` in shared-context-postgres.ts asserts that hold.
A ledger test completes a snapshot and finds no row. The next `binding` with the snapshot cursor writes it.

### D2. Idle sync calls the relay only for change

Each worker calls the relay only when it has local work.
Upload calls the relay only when an upload waits. The routine calls `binding` only after its claim gate of ADR 0013 opens.
Sync skips `pull` when the partition is current after the binding observation, so epoch, head and `headChangeId` equal the cursor.

The background probe keeps a `ProbeCadence` in memory, so a restart probes at once.
The delay starts at 5 s and doubles to 300 s, with 20% jitter.
Only a successful apply or a local capture resets the delay. A new connection stamp makes the next tick probe.

A transport error, a 5xx answer, `snapshot-changed`, `protocol-error`, a revoked binding and a relink back off.
An on-demand sync that applied changes resets the delay. An unchanged or failed on-demand sync leaves it.

A held or rejected upload does not wake the cadence, and it does not stage its chunks again on each tick.
A held upload and a held day dream publication try again after a delay.
An upload or a publication that the relay refuses, or whose call fails, also waits for that delay. A call that cannot reach the relay sets no delay.
The delay starts at 1 minute and doubles up to 60 minutes, as the failed claim retry of ADR 0013 does.
`wakeProbe` computes a `ProbeCadence` that is due now. `syncTick` writes it to the `SyncCadence` state after a new connection stamp or a local capture. A later push from the relay can write it in the same way.

With no change, the background sends approximately 12 relay calls each hour at the 300 s cap.
The jitter can shorten a delay to 240 s, so an idle hour after warm-up sends at most 15 calls.

#### Formal claim

[SharedContextIdleSync.tla](../../.astack/models/SharedContextIdleSync.tla) models the account head, the cursor of one machine, the next probe time and the count of quiet probes.
The [config](../../.astack/models/SharedContextIdleSync.cfg) scales the cap to five ticks of 5 s, with a jitter of one tick at the cap.
It allows two publications and a horizon of 20 ticks.

`Tick` moves the time forward. When the probe is due, it runs `Probe`.
`Probe` runs `Pull` when the cursor is behind the head. Otherwise it counts a quiet call and doubles the delay up to the cap.

`ConsumerSync` is an on-demand sync. It pulls when the cursor is behind, and it resets the delay only when it applied changes.

> Amended 2026-11-30: [ADR 0022](./0022-shared-context-bounded-reads-and-quiet-heads.md) D3 splits `ConsumerSync` in `SharedContextIdleSync.tla` into `ConsumerObserve`, `ConsumerTimeout`, `ConsumerApply` and `ConsumerDeliver` under an active epoch so `freshView` withholds records whenever an observed head is ahead of the applied cursor after the wait budget expires.
> `Publish` moves the head of the account.

`IdleCallsBounded` states that the quiet calls since the last applied change are at most two plus one call for each shortest jittered delay.
`NoStaleDelivery` states that an on-demand sync delivers no revision behind the head that it observed.
`EventuallyCurrent` states that the cursor reaches the head and stays there, under weak fairness of `Tick`.
A `Tick` that probes on each tick violates `IdleCallsBounded`.
A `Probe` that skips `Pull` while the cursor is behind violates `EventuallyCurrent`.

#### Category composition

`ProbeCadence` holds the next probe time and the count of quiet probes.
The background arrow `syncTick` maps `ProbeCadence` to the next `ProbeCadence`.
When the probe is due, it calls `syncOnce` one time. Otherwise it makes no relay call.
The arrow `syncOnce` maps the local `PartitionState` to a `SyncStep`, and it reads no `ProbeCadence` gate.
So each on-demand caller reaches the relay at once.
`syncOnce` composes the D1 arrows `binding` and `pull` in this order, and it calls `pull` only when the observation shows the cursor behind.
A `SyncStep` that applied changes resets `ProbeCadence`, from the background or on demand.

#### Implementation correspondence

`Tick` maps to the `shared-context-sync` source in `layerWorker` in [runtimeLayer.ts](../../apps/server/src/sharedContext/runtimeLayer.ts).
`Probe` maps to `syncTick` in [SharedContextWorkers](../../apps/server/src/sharedContext/SharedContextWorkers.ts) and to `planSync` in [sync.ts](../../apps/server/src/sharedContext/sync.ts).
`nextProbe` and `wakeProbe` in sync.ts compute each `ProbeCadence`, and the `SyncCadence` service in SharedContextWorkers holds it.
`holdRetry` and `waitingRetry` in SharedContextWorkers hold the upload and publication delays.
`Pull` maps to `pull`, and `Publish` maps to `publish`, in [SharedContextLedger](../../infra/relay/src/sharedContext/SharedContextLedger.ts).
`ConsumerSync` maps to `syncOnce`, which `synchronize` in [SharedContext.ts](../../apps/server/src/sharedContext/SharedContext.ts) calls with no cadence gate.
The model leaves out capture, upload and the routine.

#### Verification

Worker tests on a test clock fix the jitter at its two ends and count relay calls over one idle hour.
They cover a change on another machine, an upload after a capture at the maximum delay, each on-demand outcome and each failure kind.
They also cover a held, rejected or failed upload and a held or failed publication over one hour, and a new connection stamp.
A test at the maximum delay shows that an on-demand sync calls the relay at once.

### D3. The settings page shows each machine's sync state on open as a received time

Each environment row shows its sync state on open from `EnvironmentBindingView.sync`, with no Check.
The row shows a time, such as "Received 4 min ago", as of `overview.readAt`.
It shows no change count, because staged chunks also move the head and the user cannot see them.

> Note 2026-11-30: [ADR 0022](./0022-shared-context-bounded-reads-and-quiet-heads.md) D2 keeps staged chunks and lease renewals off the account head, while `SCP-SYNC-COUNT` still hides raw revision deltas because internal account changes do not map one-to-one to visible user items.
> The page model holds `EnvironmentSync` as a discriminated union of unknown, current, behind, held and unreachable.
> Held and unreachable show only after a Check, with the time of that Check.
> A Check that reads after the received time wins at any revision.

#### Formal claim

Each `EnvironmentSync` member maps to one predicate on data that the client has.
A missing `sync` key gives unknown. A stored revision at or above the overview revision gives current, and a lower one gives behind.
Relative times use `overview.readAt` as the present time.

#### Category composition

The page model maps an `EnvironmentBindingView`, the overview revision and an optional Check result to one `EnvironmentSync`.
The map is pure and total, and its switch ends in a `never` check.

#### Implementation correspondence

`EnvironmentSync` and `UsageAmount` are in [model.ts](../../packages/client-runtime/src/relay/sharedContextPage/model.ts).
`buildEnvironments` in [environments.ts](../../packages/client-runtime/src/relay/sharedContextPage/environments.ts) builds each environment row.

#### Verification

A page model table test covers each union member with negative rows, and a test with 10 minutes of clock skew covers the time.
The control `sc-synced-binding-rows` asserts that `lastSyncedRevision` stays null. The v0.1.13 page model writes its overview sync text only from that key, so it cannot show a false sync.
The PR evidence records a one-off run of the v0.1.13 page model on new overview fixtures, which showed no false sync.
A new page model reads an old overview and shows unknown.

### D4. The relay answers a claim without the claim gate marker with nothing due

A server with the claim gate of ADR 0013 sends `claimGate: true` in each `ClaimRequest`.
The relay answers a claim without the marker with `nothing-due` and a `nextDueAt` one day after the relay time.
It answers before it reads any account row.

A v0.1.14 server has only the older due-time gate (`DueClaims`) and sends no marker. With a pending run, it sends a `binding` call and an unmarked claim on each tick.
The relay logs "relay shared context claim without claim gate" for each unmarked claim, so the day dream canary leaves those claims out.

Day dream goes back on only after this relay deploys and Hyperdrive result bytes stay under 2 GB each day for 2 days.
A 24 hour canary follows. The owner turns day dream off again when that window reaches 5 GB of Hyperdrive result bytes or 60 marked claims.

> Note 2026-11-15: [ADR 0015](./0015-day-dream-works-through-recent-captures-in-bounded-passes.md) D4 replaces these canary limits with 60 claimed batches, 400 claim calls and 5 GB in 24 hours.

#### Formal claim

A claim without the marker reads no account row and changes no row. It writes one log line.
A claim with the marker gets the same result as a claim before this change, and it writes no such log line.

#### Category composition

The artifact arrow `claim` maps a `ClaimRequest` to a `ClaimResult`.
It maps a request without the marker to `nothing-due`, and it maps a request with the marker as ADR 0013 states.

#### Implementation correspondence

`claim` in [SharedContextLedger](../../infra/relay/src/sharedContext/SharedContextLedger.ts) reads the marker before any account row.
`routineOnce` in [SharedContextWorkers](../../apps/server/src/sharedContext/SharedContextWorkers.ts) sends it.
`ClaimRequest.claimGate` is in [sharedContext.ts](../../packages/contracts/src/sharedContext.ts).

#### Verification

A ledger test sends v0.1.13 and v0.1.14 claim bodies with no marker. Each reads one row, returns nothing due and writes one log line.
The same test sends a marked claim, which writes no log line.
The worker control `sc-routine-enabled-claim` asserts that the relay receives exactly `{ purpose: "day-dream", claimGate: true }`.
So a server that leaves out the marker fails that control.

### D5. The relay reads bounded rows for the shared context page

`records` pages in SQL by keyset on `record_id`, and a project filter keeps the account-scope records.
`overview` reads no record body. It counts review items and plan proposals in SQL, and it counts the inputs of each listed run in SQL.
It lists the 20 newest runs and the 50 newest deletions. The new optional key `AccountOverview.omitted` counts the deletions that it leaves out.

Control lists stay uncapped until paging exists, so every item that a control acts on stays on the page.
The overview still returns the input outcomes of each listed run, because v0.1.13 and v0.1.14 clients compute run status from them.
Those outcomes stay until those clients go.

The account query has a new variant `record-ids`, which takes 1 to 50 record ids. It returns the active records of the account with those ids, in the existing `records` result.
The page sends it for the memories that review items on a records page contest and that the page does not hold.
The records page size equals that cap, so one query covers each page.

An old relay rejects `record-ids` with an empty 400. The page then keeps its review items and shows no current memory.
After any other failure, the records list still loads, and each review item says "Current memory could not load."

The page reads the overview, the records and the imports separately.
After the overview loads, a filter or a records page sends one `records` query and at most one `record-ids` query.
A revision check before each read is not enough, because the first read of each page open stays unbounded.

#### Formal claim

A `records` query reads at most `min(limit, 500) + 1` record rows.
A `record-ids` query reads at most one row for each asked id, so at most 50 rows.

`overview` reads no record body. Its rows from each table that grows with the account are equal for 50 and 500 rows.
Those tables are records, deletions, runs, deleted shared projects and run inputs with no outcome.
Keyset pages return the same records and `next` as the old filter.
These claims rest on data row controls at two account sizes, not on the model.

#### Category composition

`AccountQuery` is the query that a trusted client sends, and `AccountQueryResult` is its answer.
The artifact arrow `query` of SharedContextLedger maps an `AccountQuery` to an `AccountQueryResult`, and it reads the database over the network.
Its `records`, `record-ids` and `overview` variants are independent reads, and none of them composes with the D1 arrows.

#### Implementation correspondence

The `query` branches in [SharedContextLedger](../../infra/relay/src/sharedContext/SharedContextLedger.ts) read the rows, with the caps `OVERVIEW_RUN_LIMIT` and `OVERVIEW_DELETION_LIMIT`.
`AccountQuery`, `RECORD_IDS_LIMIT` and `AccountOverview.omitted` are in [sharedContext.ts](../../packages/contracts/src/sharedContext.ts).
[sharedContextState.ts](../../packages/client-runtime/src/relay/sharedContextState.ts) sends the page queries.

#### Verification

Data row tests of the ledger read pages at 49, 50, 51 and 500 records, and each of those tables at 50 and 500 rows.
A `record-ids` data row test reads only the asked active records of the account.
One seed runs through the keyset page and the old filter over both scopes, every kind and the limit edges.
Client-runtime tests count the queries of a page open, a filter change and a records page, and run each `record-ids` failure.

### D6. Each environment receives the whole account, and its agents read only its linked projects

`pull` and `snapshot` send each environment every change of its account.
So the local cache of each environment holds the shared context of every shared project in the account.
A brief, `retrieve` and `propose` read only personal records and the shared projects that a project on that environment links.
The Environments section of the settings page states both facts.

Linked-project sync, where an environment receives only its linked shared projects, waits for a later plan.
It needs a backfill protocol for a project that links later.

#### Formal claim

`authorizeView` returns personal records and the records of the shared project that the project of the caller links.
It returns no record of another shared project and no work that the caller did not attach.
A later link needs no backfill, because the local cache already holds the whole account.

#### Category composition

`authorizeView` maps a `CacheSnapshot` and a `ViewRequest` to a `ViewOutcome`. It is pure.
The D1 arrows `binding` and `pull` fill the cache for the whole account, and `authorizeView` filters it for each caller.

#### Implementation correspondence

`authorizeView` is in [brief.ts](../../apps/server/src/sharedContext/brief.ts).
`prepareTurnContext`, `retrieve` and `propose` in [SharedContext.ts](../../apps/server/src/sharedContext/SharedContext.ts) call it.
`buildEnvironments` in [environments.ts](../../packages/client-runtime/src/relay/sharedContextPage/environments.ts) writes the Environments section text.

#### Verification

The control `sc-scope-visible-ids` in [brief.test.ts](../../apps/server/src/sharedContext/brief.test.ts) keeps personal records across projects.
It also leaves out the records of another shared project and work that the caller did not attach.

## Consequences

Every wire change only expands. Old relays ignore the new keys, and old clients and servers decode the new payloads.
The hosted migration `20261114160000_shared_context_environment_sync` adds one table and rewrites none. The old Worker runs on the migrated schema.
A merge to main deploys the relay and the migration, so the merge waits for the owner.

A machine with no new work and no turn learns of a change from another machine within 365 s.
That bound is the 300 s cap, the 20% jitter and one 5 s tick.
The cursor write runs inside the `pull` and `binding` transactions, so concurrent calls with one credential can conflict. The write never fails the call.
Old servers report their cursor only on `pull`, so a caught-up old server can show behind until its next pull.
Servers that send no marker get no day dream claim. A release must carry the marker to desktop and CLI servers.
The overview reads the input outcomes of 20 runs until old clients go.

> Amended 2026-11-30: [ADR 0024](./0024-shared-context-summary-overview-and-suppression-pages.md) D1 and D3 keep legacy overviews intact for old clients while letting `summary: true` clients cap suppressions at 50, omit run input outcomes, load `overview` and `records` in parallel, and defer `import-grants` and older suppressions until disclosed.
> Each local cache grows with the whole account, not with the projects that its environment links.
