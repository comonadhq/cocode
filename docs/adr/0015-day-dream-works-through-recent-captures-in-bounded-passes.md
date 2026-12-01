# 0015. Day dream works through recent captures in bounded passes

Status: Accepted
Date: 2026-11-15
Amended by: 0026

## Context

[ADR 0013](./0013-shared-context-relay-calls-read-and-write-bounded-rows.md) bounds the statements of a day dream `claim`.
[ADR 0014](./0014-idle-shared-context-sync-follows-change.md) D4 refuses each claim that has no claim gate marker.
The owner turned day dream off after the egress incident, and it stays off until this change deploys.

Before this change, a `claim` reads every source unit of the account and every run input with no outcome.
It copies each input that it does not select into a follow-up run, so the backlog moves from run to run.
A failed input comes back on each claim, and nothing limits how often batches start.
A run publication reads every run of the account, and it reads every record once for each candidate.
A claim renewal reads every run. Day dream adds runs and records each night, so each of these reads grows with account age.

One active day of captures can need more batches than an account can afford in one day.
So day dream must choose which captures it processes, and it must stop when it makes no progress.

[SharedContextDayDreamPass.tla](../../.astack/models/SharedContextDayDreamPass.tla) models one account with two environments.
Environment e1 links the inputs a and f, and e2 links the others.
Its [config](../../.astack/models/SharedContextDayDreamPass.cfg) has two fit inputs, one input that always fails, one too-large input and one input from outside the window.

In the config, a batch holds at most 2 inputs. Batches start at least 1 tick apart, and at most 2 start in any 3 ticks.
A night is 3 ticks, the horizon is 6 ticks and the model allows 3 passes.
So the cap binds before the gap. The model has no liveness property, because the tick always reaches the horizon.

The four artifact arrows below read the relay clock and send statements to the database over the network.
None of them calls another, and the contract declares no custom composition, identity operator, functor or monad.

### D1. A day dream pass is the unit of one nightly or Run now request, and its batches are day dream runs

The relay stores each pass in the new table `relay_sc_passes`.
A pass row holds its purpose, due key, night key, window, total and state.
The window is the 7 days before the pass started, and it does not move.
The total, M, counts the captures that the pass can select when it starts. Too-large, runtime and echo captures do not count.
The state is a `PassState`: running, done, stopped with the reason no-progress or replaced, or cancelled.

Each day dream batch is a `relay_sc_runs` row with the pass id and its start time. It holds at most 32 selected inputs.
The relay never stores the pool. No claim copies backlog rows into another run.

#### Formal claim

The model holds at most one pass and one open batch at a time, as the relay does under the account head lock.
`OneLiveBatch` states that a held batch holds at least one input.
`NoBatchAfterStop` states that only a running pass has a held batch.
The batch rows of the model are the attempt rows that the night rule of D5 reads.

#### Category composition

The artifact arrow `control` maps a `ControlEnvelope` to a `ControlReceipt`. Its `request-run-now` command starts a pass or joins the running pass.
The artifact arrow `claim` maps a `ClaimRequest` to a `ClaimResult`. A `claimed` result holds one batch of the running pass.

The artifact arrow `publish` maps a `PublicationEnvelope` with a `run-result` batch to a `PublicationReceipt`. It writes the batch outcomes and then settles the pass.
The artifact arrow `query` maps an `AccountQuery` to an `AccountQueryResult`. It reads passes and batches and writes no row.

#### Implementation correspondence

`relayScPasses` in [schema.ts](../../infra/relay/src/sharedContext/schema.ts) declares the pass table, and `relayScRuns` gains `passId` and `startedAt`.
`DayDreamPassId`, `PassState`, `DayDreamPass` and `DayDreamRun.passId` are in [sharedContext.ts](../../packages/contracts/src/sharedContext.ts).
The pass module `infra/relay/src/sharedContext/dayDreamPasses.ts` owns pass rows. `claim`, `publish`, `control` and `query` in [SharedContextLedger](../../infra/relay/src/sharedContext/SharedContextLedger.ts) call it.
`StartPass` maps to the nightly start inside `claim`, and `RunNow` maps to `request-run-now` through `control`.

#### Verification

The control `sc-pass-no-backlog-copy` counts the run input statements of a claim with 100 too-large sources beside 150 eligible ones.
TLC finds no violation of `OneLiveBatch` and `NoBatchAfterStop` in the positive model.

### D2. A pass selects recent captures, newest first, from a bounded page

A claim reads at most 64 pool rows in SQL.
The pool holds published captures whose relay publish time is in the pass window, in the projects that the environment of the claim links.
It leaves out suppressed captures, captures with a terminal outcome and captures that a batch of tonight attempted.

The page puts the inputs that no batch tried before the inputs that failed on an earlier night.
Inside each group, it orders by publish time, newest first, and then by source unit id.
So the daily cap spends on fresh captures, and the window drops the old tail. An input that fails each night cannot block each pass for 7 days.

The relay writes `relay_sc_sources.published_time` when a source unit publishes.
The migration backfills older rows with the last staged time of their chunks.
That time is a lower bound of the real publish time, so an old capture can look older than it is, but never newer.

#### Formal claim

`WindowRespected` states that no batch row holds a capture from outside the window.
`Pool(e)` leaves out captures that e does not link, captures that are done and captures with an attempt row for the pass night.
A claim picks any subset of the pool, so the model covers every order. The newest-first order rests on its ledger control.

#### Category composition

The pool is a bounded SQL page that only `claim` reads, and it is not an object of any arrow.
`publish` writes the outcomes that take an input out of the pool. `control` and `query` read and write no pool row.

#### Implementation correspondence

`poolPage` in `dayDreamPasses.ts` reads the page, and `Pool(e)` in the model maps to it.
`idx_relay_sc_sources_published_time` serves the window, and `publishSource` in SharedContextLedger writes `published_time`.

#### Verification

`sc-pass-window` selects captures published 6 days and exactly 7 days before the pass start, and never one from 8 days before.
`sc-pass-newest-first` shows that the first batch after a failed night selects untried captures, newest first.
The mutation that removes the window filter from `Selectable` violates `WindowRespected`.

### D3. A capture over 64 KiB is skipped once as too large

A capture with more than 65,536 bytes of text, or with more than one fragment, gets the outcome ineligible with reason `budget` and detail `too-large`.
That outcome is terminal, so no later pass selects the capture.
A claim attaches these skip rows also when it selects no input, with at most 64 skip rows in each claim.
The page says that the capture is too large to process.

#### Formal claim

`TooLargeNeverInBatch` states that no batch row holds a too-large capture.
A claim that selects a batch adds the too-large captures of its environment to the skipped set, and no action removes one.
`sc-pass-too-large-only` proves the case where a claim selects nothing.

#### Category composition

`claim` writes the skip rows beside its batch, and `publish` never changes a terminal skip.
`query` returns the detail in `InputOutcome.detail`, and `control` does not read it.

#### Implementation correspondence

`InputOutcome.detail` is in `sharedContext.ts`, and `relay_sc_run_inputs.outcome_detail` stores it.
`Selectable` in the model maps to the size and fragment filter of `poolPage`.

#### Verification

`sc-pass-too-large-terminal` records a 70,000-byte capture and a 2-fragment capture once over two nights.
`sc-pass-too-large-only` gives one skip when the window holds only a too-large capture.
The mutation that removes the size filter from `Selectable` violates `TooLargeNeverInBatch`.

### D4. Batches of one account start at least 60 s apart, and at most 60 start in any 24 hours

The relay derives the pace from the start times of batches, and it stores no counter.
Before the account lock, a claim reads one aggregate row over the batch starts of the last 24 hours.
When the pace allows no batch yet, the claim answers `nothing-due` with `nextDueAt` and reads no other row.
Under the account lock, the claim reads the aggregate again, because two environments can pass the first check at once.
A v0.1.15 server already waits for `nextDueAt`, so it needs no change.

A batch costs a server about two claim calls.
So the canary after turn-on allows 60 claimed batches, 400 claim calls and 5 GB of Hyperdrive result bytes in 24 hours.
These limits replace the canary limits of ADR 0014 D4. Day dream goes off when a window passes one of them.

#### Formal claim

`BatchesSpaced` states that two batch starts are at least `Gap` apart.
`DailyCap` states that at most `Cap` batches start in any window of `DayLen` ticks.
`EarlyGate(e)` is the check before the lock, and `Claim(e)` reads `PaceOpen` again.
A `Claim` without that check violates `BatchesSpaced`. A `PaceOpen` without the cap violates `DailyCap`.

#### Category composition

Only `claim` starts a batch. `query` reads the pace for the overview, and `publish` and `control` write no batch start.
A Run now through `control` that finds a running pass joins it and starts no batch.

#### Implementation correspondence

`paceGate` in `packages/shared/src/sharedContext/routine.ts` decides the pace from `BatchStarts`.
`pace` and `claim` in `dayDreamPasses.ts` read the aggregate through `idx_relay_sc_runs_started`.

#### Verification

`sc-pass-cadence` answers a claim 10 s after a batch start with the start time plus 60 s, and reads one data row.
`sc-pass-daily-cap` seeds 60 starts in the last 24 hours. `sc-pass-pace-race` runs two environments past the early gate on real Postgres.
The shared table tests cover 59 and 60 s and 59 and 60 batches.

### D5. A pass ends as done, stopped or cancelled, and an ending pass settles its open batch

A pass ends as done when its pool is empty.
It ends as stopped with no-progress when a published batch processed nothing, and as stopped with replaced when the next night's pass starts.
It ends as cancelled when day dream turns off. A pass at the daily cap waits, and the next night's pass replaces it.

> Amended 2026-12-01: [ADR 0026](./0026-shared-context-capture-hydration-briefs-and-mcp.md) D3 refines `no-progress` via `batchAdvancedPass`: any committed batch with at least one terminal outcome (`processed`, `ineligible`, or `failed`) advances the pass because failed inputs carry tonight's attempt row and leave tonight's pool. Only a batch with zero terminal outcomes (all `cancelled`) stops the pass with `no-progress` so cancelled inputs cannot spin the pass. [SharedContextDayDreamPass.tla](../../.astack/models/SharedContextDayDreamPass.tla) extends the pass model with `Cancel` inputs, shared `BInputs`, `batchEpoch`, `worker` claims, committed `receipts`, `ReplayPublish`, `StalePublish`, `OnePublishPerBatch`, and `TerminalFailureAdvances` (1,716,275 distinct states, depth 37, 0 errors).

A failed input comes back once for each night key.
An attempted row in a batch of any pass with the same night key keeps the input out of the pool. A Run now pass on that night uses the same night key.
A cancelled outcome is not an attempt.

An ending pass leaves no pending or claimed batch.
A done pass publishes its Run now wake batch with no selected input, so old clients show "Completed". That batch can hold the last skip page of the pass.
A replaced pass cancels its pending wake batch, and its expired batch gives each unresolved input failed with reason `timeout`.
Turn-off gives each unresolved input cancelled with reason `disabled`.
A claim that writes nothing skips its commit, so it makes no new account revision.

#### Formal claim

`NoBatchAfterBarren` states that no batch starts in a pass after a batch of that pass processed nothing.
`RetryOncePerNight` states that each input has at most one attempt row for each night.
`NoWakeAfterEnd` states that only a running pass keeps a wake batch.
`OffSettles` states that day dream off leaves no held batch, no open batch and no wake batch.

`TurnOff` deletes the attempt rows of the open batch, because a cancelled outcome is not an attempt.
`TurnOn` writes the nightly witness. No invariant covers the return of a cancelled input on the same night, so a ledger control carries it.

#### Category composition

`publish` settles the pass after it writes the outcomes of a batch.
`claim` ends a pass as done or replaced. `control` with `set-routine` ends it as cancelled.
`query` reads the pass state and writes nothing.

#### Implementation correspondence

`nextPassState` in `routine.ts` decides each transition, and `endPass` in `dayDreamPasses.ts` settles the open batch.
`settle` runs from `publish`, and `cancel` runs from `set-routine` through `control`.
`Publish`, `Claim`, `StartPass` and `TurnOff` in the model map to these paths.

#### Verification

`sc-pass-stop-no-progress`, `sc-pass-replaced` and `sc-pass-turnoff` cover each end state.
`sc-pass-failed-once-per-night` and `sc-pass-cancelled-not-attempt` cover the night rule.
`sc-pass-runnow-empty` and `sc-pass-claim-writes-nothing` cover the settled wake batch and the skipped commit.
The mutation no-stop violates `NoBatchAfterBarren`, and keyed-by-pass violates `RetryOncePerNight`.
The mutation done-keeps-wake violates `NoWakeAfterEnd`, and off-keeps-batch violates `OffSettles`.

### D6. An environment that takes over an expired batch gets only inputs of projects that it links

When the lease of a batch runs out, the next claim takes the batch over.
The new holder keeps only the published, unsuppressed inputs of projects that it links.
The relay settles deleted inputs as cancelled and suppressed inputs as ineligible.
It deletes the rows of the other inputs, so they go back to tonight's pool.

When the new holder keeps no input, the relay cancels the batch and the claim reads a fresh page.
A reclaimed batch keeps its start time and moves to the next claim epoch.
So a late renewal of the old holder is fenced as reassigned, and a late publication fails as a stale claim.

#### Formal claim

`ScopedBatch` states that a held batch holds only inputs of projects that its holder links.
`Reclaim(e)` carries the intersection of the batch and `Linked(e)`, and it deletes the rows of the other inputs.
A `Reclaim` that carries every input violates `ScopedBatch`.

#### Category composition

`claim` takes over the batch. `publish` from the old holder fails with `stale-claim`.
`control` and `query` take no part in a takeover.

#### Implementation correspondence

`planReclaim` in `routine.ts` splits held inputs into carry, settle and release. `takeOver`, `heldInputs` and `releaseHeld` in `dayDreamPasses.ts` apply that split.

#### Verification

`sc-pass-reclaim-scoped` binds two environments with different links and lets the lease of the first run out.

### D7. The relay and the server use one input budget and compare work scope identity

`fitsBatch` decides the input budget from manifest byte lengths and the input count: 64 KiB of capture text and 32 inputs.
The relay selects with it, and the server distills with it. So the server never marks a selected input ineligible for budget.
A batch holds one work scope view for each work scope.
The relay and the server compare work scope identity with `sameWorkScope`: work scope id, shared project, environment, thread and branch.
They do not compare the label, so a renamed thread does not fail a batch.
The relay stores a working snapshot with the work scope of a batch input, which is the view that the model saw.

#### Formal claim

The model leaves out the budget and work scopes.
One pure function decides the fit on both sides, so the relay and the server agree on each input of a batch.
`sameWorkScope` is an equivalence over identity tuples, and it ignores the label.

#### Category composition

`claim` selects inputs with `fitsBatch`, and `publish` compares the support of each candidate with `sameWorkScope`.
`control` and `query` do not read the budget.

#### Implementation correspondence

`fitsBatch`, `planBatch`, `sameWorkScope` and `workScopeIdentityOf` are in `routine.ts`.
`DistillRunner` in [DistillRunner.ts](../../apps/server/src/sharedContext/DistillRunner.ts) and `publish` in SharedContextLedger call them.

#### Verification

`sc-budget-shared` sends 10 inputs with 65,343 text bytes to the server, and all 10 reach the model.
`sc-workscope-rename` and `sc-workscope-rename-relay` give one work scope two labels on the server and on the relay.

### D8. Claim, publish, renewal, Run now and hydrate-run read bounded rows

Runs come by primary key through `runById`.
Records come by key for each candidate through `recordFacts.forCandidate`, at most 5 rows, and accepted plans through `recordFacts.acceptedPlans`.
Evidence comes by id and by covered stream prefix through `evidenceFacts.read`.
A publication reads evidence only for the unresolved inputs of its batch and for the evidence of its candidates.
It follows copied sources through 2 levels and 96 copied sources at most. It takes 32 copied sources and 32 copied memories at most from each source that it reads.
Each read source that copies other sources first gets an equal share of the 96. The walk then gives the rest in turns to the read sources that still need more.
The relay treats a source with more copies, and each copied source past these limits, as suppressed. So it refuses each candidate that depends on such a source.
The publication reads project links by key, with one row at most for each project of its sources and candidates.
The same read returns suppression membership, not suppression rows. It gives one row at most for each read source, copy target, copied memory or candidate claim that an active suppression names.
The keyed record reads run in the publish transaction, so a later candidate sees what an earlier one wrote.
A partial index on the claim fingerprint of active records keeps the duplicate lookup bounded in database work.

`sourceFacts` and `allRecords` stay only for page actions outside this ADR.
Set-routine reads only the open runs. The source deletion run lookup still reads every run of the account.
A follow-up plan bounds the `snapshot` page reads, the head moves of `stageChunk` and change log compaction.
It also bounds the source-publish deletions read, that run lookup, those page actions and the covered prefix read of a working snapshot.
The overview suppression list and the project link read of a claim, which exist on main, also go to that plan.

#### Formal claim

A claim, a publication, a renewal, a Run now and a hydrate of one run each read a fixed number of rows.
That number does not depend on the count of sources, records or runs of the account.
A working snapshot publication also reads the covered prefix of each stream, so that part grows with the covered units.
The model leaves out rows. Data row controls at two account sizes carry this claim, as in ADR 0013.

#### Category composition

`claim`, `publish` and `control` read runs by key and records by key.
`renewClaim` and `hydrate` read one run by key and at most 96 input rows. `query` reads passes as D9 states.

#### Implementation correspondence

`runById` in SharedContextLedger serves `publish`, `renewClaim` and `hydrate`.
`recordFacts.ts` and `evidenceFacts.ts` in `infra/relay/src/sharedContext/` hold the keyed reads.

#### Verification

`sc-pass-claim-reads-bounded` and `sc-runnow-reads-bounded` read equal rows at 60 and 600 sources, 50 and 500 records and 50 and 500 runs.
`sc-pass-publish-reads-bounded` adds 50 and 500 stream units and 50 and 500 forgotten memories. It also compares a disconnected, a skipped and a cited echo over 60 and 600 sources of copy ancestry.
It also repeats 50 and 500 active suppressions of one claim, one source and one memory, and reverses one of each.
It also compares a copy hub of 57 and 597 sources and a copy fan of 128 and 1024 sources. It adds 5 and 50 unlinked project links.
An honest echo of one copy publishes beside a wide sibling.
`sc-renew-reads-bounded` reads equal rows at 50 and 500 runs.

### D9. The page shows one row for each pass and opens at once

The overview returns the passes in the new optional key `AccountOverview.passes`.
A new client hides the runs that carry a pass id, and it shows one row for each pass with "N of M processed".
A pass with no live batch shows "Queued". A pass with a live batch names the environment that holds it.

While a pass runs, "Day dream is running" replaces Run now. Run now during a pass joins it.
A running pass can have no batch. Then Run now adds one pending wake batch, and run-joined returns its run id.
The `passes` key holds the 20 newest passes at most.
Input outcomes sends the new `pass` query, which returns one line for each batch. The older-runs note counts no hidden batch.

Settings > Shared context opens at once like its sibling pages.
It shows the last overview of the app session and refreshes it in the background, with no page loading row.

When day dream turns on, or its schedule changes, after the slot of that day, the relay writes the nightly witness.
So the first pass starts at the next slot. Run now still starts a pass at once.

#### Formal claim

The page model maps an overview and an optional pass detail to rows. The map is pure and total over `PassState`.
A pass row shows "Queued" only for a running pass with no held batch.
`TurnOn` writes the nightly witness, so `StartPass` waits for the next night. No invariant covers that wait.

#### Category composition

`query` maps the `overview` and `pass` variants of `AccountQuery` to `AccountQueryResult`.
`control` maps `set-routine` to a `ControlReceipt` and writes the witness. `claim` and `publish` change the rows that the page reads.

#### Implementation correspondence

`buildEnvironments` and the run rows in `packages/client-runtime/src/relay/sharedContextPage/` build the pass rows.
`sharedContextState.ts` in `packages/client-runtime/src/relay/` keeps the last overview of the app session. `witnessAtTurnOn` in `routine.ts` computes the witness.

#### Verification

`sc-pass-page-row` and `sc-page-open-instant` run in client-runtime, and captures on web and iOS show both.
`sc-overview-reads-bounded` reads equal rows at 5 and 50 batches. `sc-pass-query-bounded` reads one data row for each batch line and equal rows beside them.
`sc-pass-runnow-join` covers Run now on a pass with no batch.
`sc-pass-turn-on-witness` and `sc-pass-schedule-change` cover the witness.

### D10. The wire only expands, the overview leaves out waiting pass batches, and day dream goes off before a relay rollback

`AccountOverview.passes`, `DayDreamRun.passId`, `InputOutcome.detail` and `run-joined.passId` are optional keys.
The `pass` query and its result are new variants that only new clients send. No existing union gains a literal.

The overview leaves out a pass batch that waits.
v0.1.13 and v0.1.14 clients show a cause for each pending run. For a paced batch, that cause is false.
The overview sends `dueNow` only when the pace is open and no batch of the running pass holds a live lease.
A running pass carries `nextBatchAt`, the pace time, only while day dream is on.
Pull and hydrate still carry the batch, so servers still wake.
v0.1.13 and v0.1.14 servers get nothing due through the claim gate of ADR 0014 D4. v0.1.15 servers ignore the new keys.

The migration ships in two folders.
The first adds the pass table with its indexes, including one running pass for each account, and the new columns.
The second backfills `published_time` and builds the indexes on the existing tables.
It deploys with day dream off, after a read-only count of fewer than 50,000 sources.

Day dream goes off before any relay rollback.
The old claim builds a run over all history, with no window and no cap, which repeats the egress incident.

#### Formal claim

Old decoders accept every payload that an old client can receive, because each new key is optional and no existing literals schema gains a value.
Only new clients send the new `pass` variants.
The overview of a running pass holds no pending batch of that pass.
After a relay rollback, an old relay refuses the `pass` query, and a new client shows the batch runs of the overview as before. The model leaves out the wire.

#### Category composition

`query` returns the overview with the new keys. `control` returns `run-joined` with its pass id.
`claim` returns `claimed` with a run that carries its pass id. `publish` accepts outcomes with no new key.

#### Implementation correspondence

The new keys and variants are in `sharedContext.ts`. The overview branch of `query` in SharedContextLedger leaves out each pending pass batch.
The two migration folders are under `infra/relay/migrations/postgres/`.

#### Verification

The v0.1.13, v0.1.14 and v0.1.15 page models run on four pass fixtures and assert exact titles and labels. The PR records that run.
`sc-migration-additive` checks the added tables and columns, that no table is rewritten, the backfill for each account and that old-shape inserts succeed.
The real Postgres 17 script applies both folders, and the PR records the ledger tests on the migrated schema.
Each folder first sets a 10 s lock timeout and locks the account heads. So a long read stops the migration, and writes do not wait long.
The [shared context matrix](../../.astack/shared-context-controls.json) links each criterion to its control.

## Consequences

An account starts at most 60 batches a day. So in a busy week, day dream skips the older captures, and the page shows "N of M processed".
A v0.1.15 server can still drop the tail of a batch as ineligible for budget, because it budgets on the encoded prompt. That input comes back the next night.

The cancelled follow-up runs from before this change stay as they are. They leave the 20-run overview after 20 new batches.
Day dream writes up to 60 runs a day, so claim, publish, renewal, Run now and hydrate-run read runs by key or by pass.
The source deletion run lookup still reads every run, and the follow-up plan bounds it.

## Alternatives considered

- The run is the pass, and batches are claim epochs. Rejected because each batch publication changes the pass, so each environment hydrates every input of it.
- Due keys with no pass row. Rejected because nothing then holds M, the stop reason or the night key.
- Read the pool oldest first. Rejected because the cap then spends on captures that are 6 or 7 days old.
- Raise the cap, or leave out large capture classes. Rejected because of the model and Hyperdrive cost, and because it hides real captures.
- Process all history slowly. Rejected because the backlog grows faster than the cap.
- Take only captures after turn-on. Rejected because day dream then ignores the work of the days before turn-on.
- Cut a capture to 64 KB, with a mark at the cut. Rejected because a cut capture can drop the evidence that a memory needs.
- Stop only when a batch processes nothing. Rejected because an input that fails then returns on each batch of the night.
- Keep a loading row until the relay answers. Rejected because the sibling settings pages open at once.
