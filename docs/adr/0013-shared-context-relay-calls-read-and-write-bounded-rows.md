# 0013. Shared context relay calls read and write bounded rows

Status: Accepted
Date: 2026-11-14
Amended by: 0022

## Context

On 2026-11-14 the owner reported that the Supabase project used 1.3 TB of egress in 16 days.
All of it was shared pooler egress, which is the path from Hyperdrive to Postgres.
Hyperdrive analytics gave the same numbers: 360 GB on 11 November, 491 GB on 12 November and 400 GB on 13 November.
All of these bytes were in queries inside transactions.

A 90 second tail of the relay Worker showed three shared context calls from each of two environments.
`binding` came every few seconds and `pull` came every 5 seconds.
`claim` came every 6 to 12 seconds. The server canceled each `claim` at approximately 5 seconds of wall time, after approximately 2 seconds of CPU time.

The account had approximately 4,300 published source units and approximately 6,800 account revisions.

- `pull` read every row of the account change log on each call. Then it kept only the rows after the cursor.
- A day dream `claim` read every source unit two or three times. It also inserted a run input row for each source unit.
  Then it sent one statement for each skipped input and one statement for each deferred input.
  The server cancels a relay call after 5 seconds. So each claim stopped before it finished, and its transaction rolled back.
- The server asked for a claim again on the next 5 second tick, because a canceled claim gave it no due time.

### D1. Shared context relay calls stay inside fixed row and statement bounds

`pull` reads the witness row at the cursor revision and at most `limit + 1` rows after the cursor.
The primary key `(account_id, revision, seq)` serves both reads as index range scans.

`claim` reads the inputs of a run only when the run is live.
`pendingInputs` reads only the id columns.
The selection loop uses maps for the source units and the fragment groups of the run.
The loop collects the skipped, over budget and deferred inputs.
After the loop, `claim` sends each set as `inArray` statements of at most 1,000 ids.

After a claim that gives no claimed run, an environment asks again only when one of these is true:

- The day dream routine changed.
- A run waits, and the waiting runs or the projects that this environment links changed.
  A waiting run is compared by its id, its state and its joined requests.
  A claim changes the inputs of a run, so the input count and the change revision are not compared.
- The due time from the relay passed. With no due time, 15 minutes passed.
  While a run waits, at most 15 minutes passed, because the relay attaches new source units to a run only inside a claim.
  After held-by-other, 1 minute passed, because the relay and the server clocks can disagree on a lease.

After a failed claim call, an environment asks again after a retry delay.
The delay starts at 1 minute and doubles up to 60 minutes.
A claimed run clears the gate.

[criterion:SC-PULL-READS-BOUNDED] A caught-up `pull` reads the same number of rows for a short change log and for a long change log.

[criterion:SC-CLAIM-WRITES-BOUNDED] A `claim` sends the same run input statements for a backlog of 60 source units and for a backlog of 150.

[criterion:SC-ROUTINE-CLAIM-RETRY] After a failed claim, an environment asks again only after its retry delay, and the delay doubles. A waiting run whose input count changed does not make it ask again. A new linked project or a held-by-other answer does.

#### Formal claim

[SharedContextRelayLoad.tla](../../.astack/models/SharedContextRelayLoad.tla) models one account change log, one run backlog and the claim gate of one environment.
The [config](../../.astack/models/SharedContextRelayLoad.cfg) gives seven log rows, a page limit of two, a backlog of five and a batch size of five.
The retry delay starts at one tick and stops at four ticks. The horizon is eight ticks.

`Pull` reads the witness row and at most `Limit + 1` rows after the cursor.
`FailedClaim` sends `3 * Batches(Backlog) + 1` run input statements. It is enabled only when the time is at or after `askAfter`.
Each failed claim moves `askAfter` forward by `RetryDelay(failures)`.
`Tick` moves the time forward.

`PullReadsBounded` states that a pull reads at most `Limit + 2` rows.
`ClaimWritesBounded` states that a claim sends at most `3 * Batches(Backlog) + 1` statements.
`ClaimsWithinRetrySchedule` states that the environment sends at most four claims in eight ticks, which is the retry schedule.
A `FailedClaim` that ignores `askAfter`, as the old server did, violates `ClaimsWithinRetrySchedule`.
The safety model needs no fairness assumption.

#### Category composition

`ChangeLog` is the set of rows in `relay_sc_changes` for one account.
The artifact arrow `pull` maps `ChangeLog` and a cursor to a `PullPage`, which holds whole revisions after the cursor.
`RunBacklog` is the set of rows in `relay_sc_run_inputs` for the run that a claim selects.
The artifact arrow `claim` maps `RunBacklog` to a `ClaimedRun`, and it writes no follow-up run.

> Amended 2026-11-15: this line said that `claim` maps `RunBacklog` to a `ClaimedRun` "and a follow-up run".
> [ADR 0015](./0015-day-dream-works-through-recent-captures-in-bounded-passes.md) D1 replaces that run with a day dream pass, so a claim copies no input into another run.

`ClaimGate` is the state that an environment keeps after each claim.
The arrow `routineOnce` maps `ClaimGate` and the cached runs to one claim request or to no request.

`pull` and `claim` send statements to the database over the network, and both read the database clock.
`routineOnce` reads the clock and sends a claim request over the network.
`pull` and `claim` can fail with `SharedContextLedgerPersistenceError`, and a failure changes no row.
The contract declares no custom composition, identity operator, functor or monad.

#### Implementation correspondence

`Pull` maps to `pull` in [SharedContextLedger](../../infra/relay/src/sharedContext/SharedContextLedger.ts).
`FailedClaim` maps to `claim` in the same file and to `routineOnce` in [SharedContextWorkers](../../apps/server/src/sharedContext/SharedContextWorkers.ts).
`Batches` maps to `statementBatches`.
`askAfter`, `failures` and `RetryDelay` map to `ClaimGate.askAfterMs`, `ClaimGate.failures` and `claimRetryDelayMs`.
`nextClaimAskMs` and `observedForClaim` give the other reopen rules, which the model leaves out.

#### Verification

The [shared context matrix](../../.astack/shared-context-controls.json) links each criterion to its control.
The [ledger test](../../infra/relay/src/sharedContext/SharedContextLedger.test.ts) counts the data rows that the PGlite wire server returns, and it counts statements with a statement trigger.
Before the change, a caught-up pull read 58 rows for 50 log entries and 508 rows for 500.
A claim sent 13 deletes and 15 updates for 60 source units, and 80 deletes and 38 updates for 150.
After the change, both cases are equal.
The [worker test](../../apps/server/src/sharedContext/SharedContextWorkers.sync-upload.test.ts) failed before the change, because the server asked again on the next tick.

## Consequences

The bytes of a pull and the statements of a claim no longer grow with the change log or the backlog.
`claim` still reads every source unit of the account once to find eligibility. A later change can limit that read to the inputs that the claim examines.
The change log has no compaction, because `logFloor` never moves. It now costs storage only.
`snapshot` still reads every entity of the account for each page.

> Amended 2026-11-30: this line said "`snapshot` still reads every entity of the account for each page".
> [ADR 0022](./0022-shared-context-bounded-reads-and-quiet-heads.md) D1 and [ADR 0023](./0023-shared-context-utf16-keyset-order.md) D1 replace full-account scans with bounded SQL UTF-16 keyset seeks of at most 101 identity rows per 100-ref page, and [ADR 0022](./0022-shared-context-bounded-reads-and-quiet-heads.md) D2 extends `SharedContextRelayLoad.tla` with quiet `StageChunk` and `RenewClaim` actions that leave the account head fixed.

A "Run now" request reaches an environment that waits on its gate, because the new pending run changes the set of waiting runs.
A run that a claim cannot progress costs one claim for each environment every 15 minutes. One example is a run whose fragment group is not complete.
A claim that starts a run it cannot select reopens its own gate once, because the new run changes the waiting runs.
The gate compares the relay due time with the server clock, so clock skew can open it early on each tick until the due time. The old gate did the same.
