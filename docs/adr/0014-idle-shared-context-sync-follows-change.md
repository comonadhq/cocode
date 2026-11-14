# 0014. Idle shared context sync follows change, and the relay records each machine's sync cursor

Status: Accepted
Date: 2026-11-14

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
Both paths write only when the row is missing, holds another binding or epoch, or holds a lower revision.
So each binding writes at most once for each new revision.
A failed or conflicting write never fails the `pull` or the `binding` call.

A snapshot writes no row. Its pages show what the relay served, and the machine can stop before it applies the last page.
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
A snapshot stores no cursor.
A row from another binding or another epoch, or a row of a revoked or relink-required environment, gives no `sync` key.
A write failure changes no `pull` result and no `binding` result.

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
`BindingQuery` and `EnvironmentBindingView.sync` are in [sharedContext.ts](../../packages/contracts/src/sharedContext.ts).
The `binding` endpoint in [sharedContextRelay.ts](../../packages/contracts/src/sharedContextRelay.ts) takes `BindingQuery` as its query.
`binding` in [SharedContextRelayClient](../../apps/server/src/sharedContext/SharedContextRelayClient.ts) sends the applied cursor.

#### Verification

The [shared context matrix](../../.astack/shared-context-controls.json) links each criterion to its control.
Real Postgres tests run both commit orders for monotonicity and run concurrent pulls with one credential.
A PGlite test drops the table and shows that the pull still succeeds.
A ledger test reads the overview across a restore and across a relink.
A statement trigger counts one write for ten caught-up pulls.
A ledger test sends a cursor with the head epoch and revision and another `changeId` on `binding` and on `pull`. Neither call writes a row.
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
The delay starts at 1 minute and doubles up to 60 minutes, as the failed claim retry of ADR 0013 does.
`SyncCadence.wake` stays the seam for a later push from the relay.

With no change, the background sends approximately 12 relay calls each hour at the 300 s cap.
The jitter can shorten a delay to 240 s, so an idle hour after warm-up sends at most 15 calls.

#### Formal claim

[SharedContextIdleSync.tla](../../.astack/models/SharedContextIdleSync.tla) models the account head, the cursor of one machine, the next probe time and the count of quiet probes.
The [config](../../.astack/models/SharedContextIdleSync.cfg) scales the cap to five ticks of 5 s, with a jitter of one tick at the cap.
It allows two publications and a horizon of 20 ticks.

`Tick` moves the time forward. When the probe is due, it runs `Probe`.
`Probe` runs `Pull` when the cursor is behind the head. Otherwise it counts a quiet call and doubles the delay up to the cap.

`ConsumerSync` is an on-demand sync. It pulls when the cursor is behind, and it resets the delay only when it applied changes.
`Publish` moves the head of the account.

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
`Pull` maps to `pull`, and `Publish` maps to `publish`, in [SharedContextLedger](../../infra/relay/src/sharedContext/SharedContextLedger.ts).
`ConsumerSync` maps to `syncOnce`, which `synchronize` in [SharedContext.ts](../../apps/server/src/sharedContext/SharedContext.ts) calls with no cadence gate.
The model leaves out capture, upload and the routine.

#### Verification

Worker tests on a test clock fix the jitter at its two ends and count relay calls over one idle hour.
They cover a change on another machine, an upload after a capture at the maximum delay, each on-demand outcome and each failure kind.
They also cover a held upload and a held publication over one hour, and a new connection stamp.
A test at the maximum delay shows that an on-demand sync calls the relay at once.

### D3. The settings page shows each machine's sync state on open as a received time

Each environment row shows its sync state on open from `EnvironmentBindingView.sync`, with no Check.
The row shows a time, such as "Received 4 min ago", as of `overview.readAt`.
It shows no change count, because staged chunks also move the head and the user cannot see them.
The page model holds `EnvironmentSync` as a discriminated union of unknown, current, behind, held and unreachable.
Held and unreachable show only after a Check, with the time of that Check.
A Check that reads after the received time wins at any revision.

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
The v0.1.13 page model runs on new overview fixtures and never shows a machine as in sync that is not.
A new page model reads an old overview and shows unknown.

### D4. The relay answers a claim without the claim gate marker with nothing due

A server with the claim gate of ADR 0013 sends `claimGate: true` in each `ClaimRequest`.
The relay answers a claim without the marker with `nothing-due` and a `nextDueAt` one day after the relay time.
It answers before it reads any account row.
Day dream goes back on only after this relay deploys.

#### Formal claim

A claim without the marker reads no account row and changes no row.
A claim with the marker gets the same result as a claim before this change.

#### Category composition

The artifact arrow `claim` maps a `ClaimRequest` to a `ClaimResult`.
It maps a request without the marker to `nothing-due`, and it maps a request with the marker as ADR 0013 states.

#### Implementation correspondence

`claim` in [SharedContextLedger](../../infra/relay/src/sharedContext/SharedContextLedger.ts) reads the marker before any account row.
`routineOnce` in [SharedContextWorkers](../../apps/server/src/sharedContext/SharedContextWorkers.ts) sends it.
`ClaimRequest.claimGate` is in [sharedContext.ts](../../packages/contracts/src/sharedContext.ts).

#### Verification

A ledger test sends a claim with no marker. It reads no source row and returns nothing due.
A v0.1.14 claim body decodes.
The worker control `sc-routine-enabled-claim` asserts that the relay receives exactly `{ purpose: "day-dream", claimGate: true }`.
So a server that leaves out the marker fails that control.

## Consequences

Every wire change only expands. Old relays ignore the new keys, and old clients and servers decode the new payloads.
The hosted migration adds one table and rewrites none. The old Worker runs on the migrated schema.
A merge to main deploys the relay and the migration, so the merge waits for the owner.

A machine that has no new work learns of a change from another machine within approximately 300 s, unless a turn syncs first.
The cursor write runs inside the `pull` transaction, so concurrent pulls with one credential can conflict. The write never fails the pull.
Old servers report their cursor only on `pull`, so a caught-up old server can show behind until its next pull.
Servers that send no marker get no day dream claim. A release must carry the marker to desktop and CLI servers.
