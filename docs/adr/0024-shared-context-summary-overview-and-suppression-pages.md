# 0024. Shared context overview summary mode caps suppressions and run details for capable clients

Status: Accepted
Date: 2026-11-30
Supersedes: none
Amends: 0014 D5

## Context

`overview` previously returned every suppression in the account and every input outcome array for the 20 newest Day dream runs on each page open.
Old clients compute run status from those input outcomes and expect all suppressions in `overview.suppressions` so every Undo control stays reachable (`SCP-CAP-REACH`).
`account-archive` deletion previews also returned every derived record ID in one payload.
Settings also loaded `overview`, `records` and `import-grants` sequentially or eagerly even when import approvals stayed closed.

## Decisions

### D1. Opt-in overview summary mode and capability-gated suppression pages preserve legacy clients

`AccountQuery` (`_tag: "overview"`) accepts an optional `summary?: boolean` flag.
Legacy queries without `summary` and queries with `summary: false` return the full suppression list and full run input outcomes unchanged.
Queries with `summary: true` return the newest 50 suppressions (`OVERVIEW_SUPPRESSION_LIMIT`) and count omitted rows in `omitted.suppressions`.
They also omit run input detail arrays, count them in `omitted.runInputs`, and advertise `capabilities: { summary: true, suppressionPages: true }`.

A standalone `suppressions` query (`_tag: "suppressions"`, `after`, `afterChangedAt`, `limit`) pages older rows by `(changed_at DESC, suppression_id ASC)` through a two-branch `UNION ALL` seek on `idx_relay_sc_suppressions_recent`.
When a cursor boundary disappears or moves via reversal (`changedAt` mismatch), the relay returns `{ _tag: "not-found" }`.
The client then resets to page 1 and coherently refreshes `overview` and `suppressions`.
Clients send `suppressions` queries only when `capabilities.suppressionPages === true`.
On an unsupported-query response after a relay rollback, the client clears stale `suppressionPages` capability and reloads `overview` to restore the legacy list.
Clients fetch full Day dream run input outcomes on demand through the existing `run` query.

[criterion:SCO-S1-SUPPRESSION-CURSOR] Summary and older suppression pages share `(changed_at DESC, suppression_id ASC)` order and isolate cross-account boundary IDs. Boundary reversal and `{ _tag: "not-found" }` trigger coherent refresh, and every Undo stays reachable.

[criterion:SCO-S1-SUMMARY-DETAIL] Legacy and `summary: false` overviews keep full lists and run inputs. `summary: true` caps suppressions at 50, omits run inputs for `query(run)`, and sends zero `suppressions` queries to old relays.

#### Formal claim

When `summary` is absent or false, `overview` returns the complete legacy payload.
When `summary` is true, draining `suppressions` pages in `(changed_at DESC, suppression_id ASC)` order yields every suppression of that account once with no cross-account boundary leakage.

#### Category composition

`overviewRead` maps `(AccountId, OverviewMode)` to `AccountOverview`.
`suppressionsPage` maps `(AccountId, SuppressionId | null, number)` to `SuppressionsResult | { _tag: "not-found" }`.

#### Implementation correspondence

`OverviewCapabilities`, `OVERVIEW_SUPPRESSION_LIMIT`, `SuppressionsQuery` and `SuppressionsResult` live in [sharedContext.ts](../../packages/contracts/src/sharedContext.ts).
Relay reads live in [overviewRead.ts](../../infra/relay/src/sharedContext/overviewRead.ts), [SharedContextLedger.ts](../../infra/relay/src/sharedContext/SharedContextLedger.ts) and [http.ts](../../infra/relay/src/sharedContext/http.ts).
Client capability checks and cursor recovery live in [managedRelay.ts](../../packages/client-runtime/src/relay/managedRelay.ts) and [sharedContextState.ts](../../packages/client-runtime/src/relay/sharedContextState.ts).

#### Verification

[sharedContext.test.ts](../../packages/contracts/src/sharedContext.test.ts), [SharedContextLedger.test.ts](../../infra/relay/src/sharedContext/SharedContextLedger.test.ts), [http.test.ts](../../infra/relay/src/sharedContext/http.test.ts), [managedRelay.test.ts](../../packages/client-runtime/src/relay/managedRelay.test.ts), [sharedContextState.test.ts](../../packages/client-runtime/src/relay/sharedContextState.test.ts), [SharedContextPerformance.browser.test.tsx](../../apps/web/src/components/settings/sharedContext/SharedContextPerformance.browser.test.tsx) and [screenState.test.ts](../../apps/mobile/src/features/settings/sharedContext/screenState.test.ts) check `SCO-S1-SUPPRESSION-CURSOR` and `SCO-S1-SUMMARY-DETAIL`.

### D2. Account-archive previews cap displayed derived records at 200 while digesting the full selection

`account-archive` deletion previews cap displayed `derived` items at 200 with `omitted.derived` only when the client sends `summary: true`.
Legacy callers omitting `summary` receive complete `derived` disclosure with the same full-selection `previewDigest`.
The confirmation `previewDigest` still binds the full selection (every derived record and total).
If a hidden 201st record changes at the same count, confirmation fails with `stale-preview` and deletes zero rows.
Web and Mobile flows show `omitted.derived` on page 1 of multi-page preview text.
They also batch preview memory name lookups into one `record-ids` query of at most 20 IDs.

[criterion:SCO-S1-PREVIEW-WITNESS] `account-archive` previews cap display at 200 with `omitted.derived` and bind the full selection in `previewDigest`. Tail replacement or incompatible digests fail with `stale-preview`, and Web and Mobile disclose omitted items on page 1.

#### Formal claim

Any change to a derived record in the deletion closure changes `previewDigest` even when that record sits past the 200-item display cap.

#### Category composition

`deletionPreview` maps an account and `DeletionScope` to a `DeletionPreview` carrying `derived`, `omitted.derived` and `previewDigest`.

#### Implementation correspondence

`deletionPreview` and digest checks live in [accountSelections.ts](../../infra/relay/src/sharedContext/accountSelections.ts) and [SharedContextLedger.ts](../../infra/relay/src/sharedContext/SharedContextLedger.ts).
Client preview batching and disclosure live in [sharedContextFlow.ts](../../packages/client-runtime/src/relay/sharedContextFlow.ts), [SharedContextFlowDialog.tsx](../../apps/web/src/components/settings/sharedContext/SharedContextFlowDialog.tsx) and [SharedContextFlowSheet.tsx](../../apps/mobile/src/features/settings/sharedContext/SharedContextFlowSheet.tsx).

#### Verification

[sharedContext.test.ts](../../packages/contracts/src/sharedContext.test.ts), [SharedContextLedger.test.ts](../../infra/relay/src/sharedContext/SharedContextLedger.test.ts), [sharedContextFlow.test.ts](../../packages/client-runtime/src/relay/sharedContextFlow.test.ts), [SharedContextPerformance.browser.test.tsx](../../apps/web/src/components/settings/sharedContext/SharedContextPerformance.browser.test.tsx) and [screenState.test.ts](../../apps/mobile/src/features/settings/sharedContext/screenState.test.ts) check `SCO-S1-PREVIEW-WITNESS`.

### D3. Settings loads overview and records in parallel and defers import-grants until disclosed

Opening `/settings/shared-context` starts `overview` and `records` in parallel instead of sequentially.
It defers `import-grants` until the user opens `"Show import approvals"` and defers `suppressions` until `"Show older suppressions"` opens.
Destination controls (`SharedContextDestinationControl`) and Settings entry links mount `accountAtom` alone with zero list queries.
Wave and `accountRevision` coherence pairs `overview` with `records` and catches external same-count cold straddles.
A failed reload releases the row lock and leaves a retry path on Web and Mobile.

[criterion:SCO-S1-PARALLEL-LISTS] Settings loads `overview` and `records` in parallel with lazy `import-grants` and keeps counts and lists coherent across mutations. A failed reload releases the row lock and leaves a retry path on Web and Mobile.

#### Formal claim

Each ready page view pairs `records` with an `overview` from the same wave and matching review and plan counts.
Otherwise the records section shows a loading or failure row while the overview stays usable.

#### Category composition

`pageAtom` composes `overviewFetchAtom`, `recordsFetchAtom` and lazy `importsFetchAtom` and `suppressionsFetchAtom` under one `PartitionState` wave counter.

#### Implementation correspondence

`createSharedContextAccountManager` in [sharedContextState.ts](../../packages/client-runtime/src/relay/sharedContextState.ts) coordinates parallel fetch waves and coherence retries.
Collapsed import disclosure and capability-gated suppression pages live in Web [SharedContextSections.tsx](../../apps/web/src/components/settings/sharedContext/SharedContextSections.tsx) and Mobile [SharedContextSections.tsx](../../apps/mobile/src/features/settings/sharedContext/SharedContextSections.tsx).

#### Verification

[sharedContextState.test.ts](../../packages/client-runtime/src/relay/sharedContextState.test.ts), [SharedContextPerformance.browser.test.tsx](../../apps/web/src/components/settings/sharedContext/SharedContextPerformance.browser.test.tsx) and [screenState.test.ts](../../apps/mobile/src/features/settings/sharedContext/screenState.test.ts) check `SCO-S1-PARALLEL-LISTS`.

## Domain and effects

Terms. none

Vocabulary follows [docs/internals/glossary.md](../internals/glossary.md).

```domain
context SharedContext
agg  OverviewSummary @ infra/relay/src/sharedContext/overviewRead.ts: AccountOverview
inv  SD1 OverviewSummary: summary mode caps suppressions at 50 and omits run input outcomes only when summary is true
inv  PW1 OverviewSummary: account-archive previewDigest binds every derived record past the 200-item display cap
cap  OverviewDb [network] @ infra/relay/src/sharedContext/overviewRead.ts: readSummary(read), pageSuppressions(read)
step readSummary : OverviewQuery -> Eff<OverviewDb.readSummary, SharedContextLedgerPersistenceError, AccountOverview>
step pageSuppressions : SuppressionsQuery -> Eff<OverviewDb.pageSuppressions, SharedContextLedgerPersistenceError, SuppressionsResult>
law  L1 SD1 expand-only overview summary and suppression page contracts type-check across clients and relay   check: tsc
law  L2 PW1 deletion preview schema carries optional omitted derived counts without breaking legacy decoders   check: tsc
rung R3
```

## Consequences

- Page open drops from three sequential or eager queries to two parallel queries (`overview` and `records`) with bounded payloads.
- Old clients and old relays keep compatibility without breaking `SCP-CAP-REACH` or run status labels.
- Clients fetch individual Day dream run details through `query(run)` when the user opens `"Input outcomes"`.

## Alternatives considered

- Cap `overview.suppressions` and strip run input outcomes for all clients. Rejected because pre-upgrade clients lack suppression pages and run detail queries, so Undo controls and run status labels can break.
- Keep eager `import-grants` on every Settings open until S2 ships the three-view layout. Rejected because it keeps an unneeded third relay query on every page open in S1.
