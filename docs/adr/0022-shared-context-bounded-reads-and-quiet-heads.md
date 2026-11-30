# 0022. Shared context relay reads stay bounded and quiet writes leave account heads fixed

Status: Accepted
Date: 2026-11-30
Supersedes: none
Amends: 0013 D1, 0014 D2, 0014 D3

## Context

Production relay queries read up to 73.65 MB per memory action under `FOR UPDATE`.
`SharedContextLedger.ts` loaded whole account sets through nine helpers (`allSources`, `allRecords`, `sourceFacts`, `snapshotRefs`, `deletionSelection`, `forgetPreview`, `workScopesFor`, `suppressionsFor` and `runsFor`).
Production `snapshot` pages also read 1.98 GB per hour across nine full-account scans per 100-ref page.
`stageChunk` and `renewClaim` also moved `relay_sc_account_heads.revision` and aborted active snapshots.

On the server, un-gated 5-second worker ticks retried pre-binding upload failures and unready routine ticks without exponential backoff.
`freshView` also lacked a persisted observed-head check after its wait budget expired.
On Web and Mobile clients, `Atom.setIdleTTL(0)` dropped cached account views on each unmount.
Page-wide `busy=true` locks stalled unrelated controls, and remote folder browse ran without debounce or target fencing.

## Decisions

### D1. Bounded relay reads and additive Postgres indexes replace full-account scans

`SharedContextLedger.ts` calls `accountSelections.ts` for targeted reads and `overviewRead.ts` for account overviews.
The change deletes all nine legacy full-account scan helpers.
`vite.config.ts` restricts imports of `accountSelections.ts` and `overviewRead.ts` to `SharedContextLedger.ts` and test files.

The additive Postgres migration `20261130120000_shared_context_bounded_reads` adds helper functions and bounded-read indexes across ten `relay_sc_*` tables.
`idx_relay_sc_deletions_target` indexes `sc_text_digest` of the deletion target so valid 4,096-byte thread IDs fit B-tree bounds.
Account-scoped GIN expression indexes (`sc_account_json_keys`) isolate copy and cover closure lookups per account.
Foreign accounts add no candidate rows or rechecks to those lookups.

Before hosted rollout, staging lock time on the largest `relay_sc_*` tables stays within a 2-second write-blocking cap.
Above that cap, rollout switches to reviewed concurrent index builds with `pg_index.indisvalid` checks.
Each `overview` read runs in one `REPEATABLE READ` transaction with at most four read statements after transaction setup.

[criterion:SCO-S1-MIGRATION-RECOVERY] The S1 migration rolls back atomically on mid-transaction failure and resumes with valid indexes. Old relay queries stay usable during expansion.

[criterion:SCO-S1-MIGRATION-LOCKS] The S1 migration locks `relay_sc_account_heads` before any other `relay_sc_*` table. Full staging lock time stays inside the 2-second cap.

[criterion:SCO-S1-COPY-FANOUT] Copy closure lookups return only account-local effects. Growing foreign copies from 50 to 5,000 adds zero foreign candidate rows or rechecks.

[criterion:SCO-S1-OVERVIEW-COHERENCE] Each `overview` runs in one `REPEATABLE READ` snapshot with at most four read statements. Counts, pending requests, projects, runs and sync state stay coherent.

#### Formal claim

In `SharedContextRelayLoad.tla`, `PullReadsBounded`, `ClaimWritesBounded`, `ClaimsWithinRetrySchedule` and `QuietWritesKeepHeadFixed` hold across 92,340 distinct states.
Two-size `WireDataRows` controls and PG17 `EXPLAIN (ANALYZE, BUFFERS)` prove constant reads across 50 and 500 unrelated entities and across 50 and 5,000 foreign copies.

#### Category composition

`accountSelections` maps an account ID and bounded target key to targeted rows over `relay_sc_*` tables.
`overviewRead` maps an account ID and mode to one `AccountOverview` inside one `REPEATABLE READ` transaction.
Both modules read the database over the network and fail with `SharedContextLedgerPersistenceError`.
The S1 proof links six exported code arrows: `overviewMode`, `jsonIdKey`, `authoritativeRunState`, `syncOnce`, `nextPartition` and `invalidatedBy`.
Each arrow belongs to one boundary and composes independently.

#### Implementation correspondence

[accountSelections.ts](../../infra/relay/src/sharedContext/accountSelections.ts) and [overviewRead.ts](../../infra/relay/src/sharedContext/overviewRead.ts) own the bounded queries.
The additive migration lives in [20261130120000_shared_context_bounded_reads](../../infra/relay/migrations/postgres/20261130120000_shared_context_bounded_reads/migration.sql), aligned with [schema.ts](../../infra/relay/src/sharedContext/schema.ts).

#### Verification

[migrations.test.ts](../../infra/relay/src/persistence/migrations.test.ts), [SharedContextLedger.test.ts](../../infra/relay/src/sharedContext/SharedContextLedger.test.ts) and [shared-context-postgres.ts](../../infra/relay/scripts/shared-context-postgres.ts) check `SCO-S1-MIGRATION-RECOVERY`, `SCO-S1-MIGRATION-LOCKS`, `SCO-S1-COPY-FANOUT` and `SCO-S1-OVERVIEW-COHERENCE`.

### D2. Quiet heads keep stage and lease renewal off the account head while authoritative leases govern runs

`stageChunk` commits staged source rows, chunks and reserved bytes atomically and calls `write.skipCommit()`.
`relay_sc_account_heads.revision` stays fixed, while fresh `overview` reads still expose current `stagedBytes`.
Pre-stage deletion previews reject with `stale-preview` when staged selection changed.

`renewClaim` writes only `relay_sc_runs.lease_expires_at` and calls `write.skipCommit()` when `RELAY_SC_QUIET_CLAIM_RENEWALS` is true.
During mixed-release rollout or pre-rollback drain, `RELAY_SC_QUIET_CLAIM_RENEWALS` defaults to false and dual-writes `state.leaseExpiresAt` so older relays share lease authority.
`claim`, `request-run-now`, `publishRun`, `overviewRead` and `dayDreamPasses.ts` always read `lease_expires_at` as authoritative.

[criterion:SCO-S1-QUIET-STAGE] `stageChunk` keeps the account head and active snapshots fixed and exposes live `stagedBytes` on overview. Failed writes roll back, and pre-stage delete previews go stale.

[criterion:SCO-S1-QUIET-LEASE] `renewClaim` keeps the account head and hydrated run JSON fixed. The `lease_expires_at` column governs resume, takeover, publication and expiry.

#### Formal claim

In [SharedContextRelayLoad.tla](../../.astack/models/SharedContextRelayLoad.tla), `StageChunk` and `RenewClaim` update `stagedBytes` and `leaseExpires` with `headRev' = headRev`.
`QuietWritesKeepHeadFixed` holds in every reachable state.
Mutating `StageChunk` to increment `headRev` violates `QuietWritesKeepHeadFixed` and `S1RelayLoad`.

#### Category composition

`stageChunk` maps staged chunk bytes to reserved storage without a new change-log head.
`renewClaim` maps a live claim token to an extended `lease_expires_at` value without a new account head.

#### Implementation correspondence

`stageChunk`, `renewClaim`, `claim`, `requestRunNow` and `publishRun` in [SharedContextLedger.ts](../../infra/relay/src/sharedContext/SharedContextLedger.ts) implement quiet heads.
`authoritativeRunState` in [dayDreamPasses.ts](../../infra/relay/src/sharedContext/dayDreamPasses.ts) projects the authoritative lease.

#### Verification

[SharedContextLedger.test.ts](../../infra/relay/src/sharedContext/SharedContextLedger.test.ts) checks `sco-s1-quiet-stage` and `sco-s1-quiet-lease`.
[SharedContextRelayLoad.tla](../../.astack/models/SharedContextRelayLoad.tla) and [SharedContextS1Perf.tla](../../.astack/models/SharedContextS1Perf.tla) prove `QuietWritesKeepHeadFixed`.

### D3. Server worker gates bound retries and freshView withholds stale records behind observed heads

`RetryGates` keys backoff by `(work, connectionStamp, accountId)`.
Pre-binding failures, unready routine ticks and full outages stay within 15 relay calls per hour after warm-up.
Partial outages where `binding` succeeds ahead of local cursor while `pull` fails stay within 15 probe cycles (31 calls) per hour under `SC-SYNC-BACKOFF`.
Real readiness or binding changes reopen the gate at once.

`renewClaim` retries transient errors inside the last confirmed lease without cancel of generation and stops at expiry or takeover.
`freshView` enforces an 800 ms turn wait budget and a 2,000 ms budget for `retrieve` and `propose`.
It persists observed `(epoch, head)` on the partition, serves scoped LRU cache reads, and withholds records when `observedHead > appliedCursor` in the active epoch.
`commitFencedDelivery` re-verifies active binding, epoch, cursor and observed head inside the delivery receipt transaction before releasing selected text.

[criterion:SCO-S1-FRESH-VIEW-RACE] `freshView` reads active binding, epoch, observed head and cache together. It withholds behind `observedHead` after the budget and isolates cancelled waiters.

[criterion:SCO-S1-RETRY-TRANSITION] `RetryGates` caps pre-binding upload failures, unready ticks and outages at 15 relay calls per hour. Real changes reopen the gate, and late failures stay fenced.

[criterion:SCO-S1-RENEW-RETRY] Claim renewal retries transient errors within the confirmed lease without cancel of generation. Renewal stops cleanly at expiry or takeover.

#### Formal claim

[SharedContextIdleSync.tla](../../.astack/models/SharedContextIdleSync.tla) splits `ConsumerSync` into `ConsumerObserve`, `ConsumerTimeout`, `ConsumerApply`, `ConsumerSelect` and fenced `ConsumerDeliver` under `epoch \in 1..MaxEpoch` with `RebindEpoch`.
`IdleCallsBounded`, `NoStaleDelivery` and `EventuallyCurrent` hold across 52,744 distinct states.
Replacing `FenceMatches` with `TRUE` in `ConsumerDeliver` violates `NoStaleDelivery` and `S1IdleSync`.

#### Category composition

`freshView` composes bounded `syncOnce`, scoped `cacheSnapshot` lookup and the `knownHeadAhead` guard.
`RetryGates` maps a gate key and failure outcome to the next eligible attempt time.

#### Implementation correspondence

`RetryGates` and lease-bounded renewal live in [SharedContextWorkers.ts](../../apps/server/src/sharedContext/SharedContextWorkers.ts).
`freshView` lives in [SharedContext.ts](../../apps/server/src/sharedContext/SharedContext.ts).
Scoped LRU reads live in [SharedContextStore.ts](../../apps/server/src/sharedContext/SharedContextStore.ts).

#### Verification

[SharedContext.test.ts](../../apps/server/src/sharedContext/SharedContext.test.ts), [SharedContextStore.test.ts](../../apps/server/src/sharedContext/SharedContextStore.test.ts) and [SharedContextWorkers.sync-upload.test.ts](../../apps/server/src/sharedContext/SharedContextWorkers.sync-upload.test.ts) check `sco-s1-fresh-view-race`, `sco-s1-scoped-cache-race`, `sco-s1-retry-transition` and `sco-s1-renew-retry`.

### D4. Session-partitioned client caches, row-level busy locks and debounced fenced browse cut UI stalls

Client account state replaces `Atom.setIdleTTL(0)` and module `WeakMap` caches with `sharedContextAccountCache.ts`.
The cache partitions by `(sessionEpoch, relayOrigin)` with a 10-minute idle TTL, 20-key LRU eviction and receipt-driven invalidation.
A `replayed` or `deletion-accepted` receipt invalidates all four resource families, including `imports`.
Cached Check results persist in `checksAtom` keyed by `(environmentId, kind, bindingStamp)` with monotonic `requestSeq` ordering and `SCP-CHECK-WINS` clock conversion.
Web and Mobile Settings use `accountAtom`, `pageAtom`, `createPageCache`, row-level `busyAtom` locks and 250 ms debounced fenced folder browse.
Web deletes `flushSync`, and Mobile uses windowed `SectionList` and real `useSharedContextEnvironments()`.

[criterion:SCO-S1-CACHE-SESSION] Account cache partitions by `(sessionEpoch, relayOrigin)`. Late replies, errors, receipts and busy releases affect only their original session, while same-session token refresh keeps flows open.

[criterion:SCO-S1-REPLAY-REFRESH] A `replayed` receipt invalidates all four families and advances generations. It reloads only mounted lists, marks unmounted keys stale and enforces 20-key LRU eviction.

[criterion:SCO-S1-CHECK-SCOPE] Cached checks scope to `(sessionEpoch, relayOrigin, environmentId, kind, bindingStamp)`. Stale bindings and out-of-order replies fail the gate, and `SCP-CHECK-WINS` clock skew rules hold.

[criterion:SCO-S1-BROWSE-TARGET] Remote folder browse debounces by 250 ms and cancels pending timers on target changes. Replies whose `(environmentId, input, openSessionId)` changed are discarded.

#### Formal claim

Cache isolation and browse fences rely on deterministic unit, state-stream, Chromium browser and Mobile tests rather than TLA+ models.
Read tickets and generation monotonicity make sure no pre-invalidation or pre-switch reply writes into a newer partition or generation.

#### Category composition

`nextPartition`, `acceptsRead`, `invalidatedBy`, `evictListKeys`, `checkWins` and `flowControlLocked` in `sharedContextAccountCache.ts` are pure total functions.
`createPageCache` memoizes derived page sections by input slice identity.

#### Implementation correspondence

Cache primitives live in [sharedContextAccountCache.ts](../../packages/client-runtime/src/relay/sharedContextAccountCache.ts) and [pageCache.ts](../../packages/client-runtime/src/relay/sharedContextPage/pageCache.ts).
Account state lives in [sharedContextState.ts](../../packages/client-runtime/src/relay/sharedContextState.ts).
Web and Mobile UIs live in [SharedContextSettingsPage.tsx](../../apps/web/src/components/settings/sharedContext/SharedContextSettingsPage.tsx), [SharedContextFlowDialog.tsx](../../apps/web/src/components/settings/sharedContext/SharedContextFlowDialog.tsx), [SettingsSharedContextRouteScreen.tsx](../../apps/mobile/src/features/settings/SettingsSharedContextRouteScreen.tsx) and [folderBrowse.ts](../../apps/mobile/src/features/settings/sharedContext/folderBrowse.ts).

#### Verification

[sharedContextAccountCache.test.ts](../../packages/client-runtime/src/relay/sharedContextAccountCache.test.ts), [sharedContextState.test.ts](../../packages/client-runtime/src/relay/sharedContextState.test.ts), [SharedContextPerformance.browser.test.tsx](../../apps/web/src/components/settings/sharedContext/SharedContextPerformance.browser.test.tsx) and [screenState.test.ts](../../apps/mobile/src/features/settings/sharedContext/screenState.test.ts) check `SCO-S1-CACHE-SESSION`, `SCO-S1-REPLAY-REFRESH`, `SCO-S1-CHECK-SCOPE` and `SCO-S1-BROWSE-TARGET`.

## Domain and effects

Terms. none

Vocabulary follows [docs/internals/glossary.md](../internals/glossary.md).

```domain
context SharedContext
agg  AccountHead @ infra/relay/src/sharedContext/SharedContextLedger.ts: AccountOverview
inv  QH1 AccountHead: quiet stage and lease renewal never advance the account head revision
inv  FV1 AccountHead: freshView never delivers cached records behind an observed head in the active epoch
cap  RelayDb [network, clock] @ infra/relay/src/sharedContext/SharedContextLedger.ts: readOverview(read), stageChunk(write), renewClaim(write)
cap  LocalSync [network, clock] @ apps/server/src/sharedContext/SharedContext.ts: freshView(read)
step readOverview : AccountId -> Eff<RelayDb.readOverview, SharedContextLedgerPersistenceError, AccountOverview>
step stageChunk : StageChunkInput -> Eff<RelayDb.stageChunk, SharedContextLedgerPersistenceError, StageChunkResult>
step renewClaim : RenewClaimInput -> Eff<RelayDb.renewClaim, SharedContextLedgerPersistenceError, RenewClaimResult>
step freshView : FreshViewRequest -> Eff<LocalSync.freshView, SharedContextError, FreshViewResult>
law  L1 QH1 stage and renew keep head fixed   check: tla SharedContextS1Perf.S1RelayLoad
law  L2 FV1 freshView withholds behind observed head   check: tla SharedContextS1Perf.S1IdleSync
rung R4
```

## Consequences

- Memory actions, overviews and snapshot pages stay constant as unrelated account history and foreign copy fanout grow.
- Active snapshots survive concurrent chunk stages and claim lease renewals without spurious `snapshot-changed` aborts.
- `claim` still scans eligible source units inside its pass window. A later change can bound that scan.
- Hosted rollout measures staging lock time under 2 seconds before it applies the transactional migration.

## Alternatives considered

- Maintain separate write-maintained `relay_sc_overview_counts` and `relay_sc_work_scopes` tables upfront. Rejected because indexed reads and `REPEATABLE READ` overviews meet the budget without extra write paths.
- Serve stale cached records tagged as stale when `freshView` times out behind an observed head. Rejected because stale delivery violates `NoStaleDelivery` and can resurrect forgotten memories in turn briefs.
- Keep `Atom.setIdleTTL(0)` and refresh only when account revision changes. Rejected because each navigation still paid a cold round-trip before cached data appeared.
