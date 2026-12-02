# 0034. Shared context batch controls, union-closure bulk forget, and mobile triage swipes

Status: Accepted
Date: 2026-12-02

## Context

Shared context controls previously ran one item per request under `withAccountWrite` (`SharedContextLedger.ts`), reloaded overview and records after each mutation (`sharedContextState.ts`), and opened confirmation modals on single review accepts (`records.ts`). Clearing dozens of suggestions, pending requests, or memories required repetitive round trips and modal clicks, while mobile lacked swipe triage and loaded-page bulk actions (`#110`).

Adding batch mutations introduces four structural constraints across the relay, sync, and clients:

1. Pre-batch relays must keep decoding legacy single-control receipts (`relay_sc_receipts`) cleanly during rolling deploys and rollbacks without encountering unknown `"batch"` outcomes.
2. Batch approval of `pendingRequests` must never bypass per-item `reviewedPreviewDigest` verification (ADR 0026) for destructive `delete-scope` or `forget-memory` requests.
3. Bulk forgetting multiple memories must compute collateral impact over the union of all targets' evidence copy closures so a third memory that loses all support across the combined set is reported accurately, while still inserting one per-memory suppression row so later Undo of one memory never re-exposes another still-forgotten memory's evidence.
4. Clients must preserve idempotency keys and ordered payloads across lost replies, restarts, and relay downgrades without mistaking a downgraded relay's unsupported reply for proof that an earlier committed batch did not run, and without leaking selection or pending state across accounts or URLs (ADR 0007).

## Decisions

### D1. Direct-only `batch-control` contract and migration-gated capability

- [criterion:B02-BATCH-CONTRACT] `packages/contracts/src/sharedContext.ts` adds `BatchControl` (`_tag: "batch-control"`, 1 to `BATCH_CONTROL_ITEM_LIMIT = 50` items) as a direct-only member of `DirectAccountControlCommand`, excluded from `UserControlCommand`, `ProposableControlCommand`, `AgentProposalCommand`, and `ControlRequest`. Each item is one of `correct-memory`, `resolve-review`, `decide-proposal`, `decide-control-request`, or `forget-memories` (1 to `FORGET_BATCH_LIMIT = 50` records with one `previewDigest`). `ControlOutcome` adds a positional `batch` outcome (`items[i]`), `ControlRejection` adds `"requires-reviewed-digest"`, `AccountQuery` / `AccountQueryResult` add `forget-batch-preview`, and `OverviewCapabilities` adds optional `batchControl` while preserving legacy overview decoding.
- [criterion:B02-BATCH-ROLLOUT] `overviewRead.ts` checks `to_regclass('relay_sc_batch_receipts') IS NOT NULL` inside `readOverviewCore` (zero extra SQL round trips) and advertises `capabilities.batchControl: true` only when the receipt table exists and is usable. When unmigrated or disabled, `batch-control` returns `{ _tag: "rejected", reason: "not-enabled" }` without advancing account revision, `forget-batch-preview` returns `{ _tag: "not-enabled" }`, and legacy single controls continue normally.

### D2. Atomic relay execution, isolated RLS batch receipts, and sync convergence

- [criterion:B02-BATCH-RELAY] `SharedContextLedger.applyControl` executes `batch-control` under one `withAccountWrite` lock and one account revision. Items execute best-effort in order with positional `items[i]` outcomes; rejected items leave zero effects. Accepting a pending `delete-scope` or `forget-memory` request inside a batch is refused before any row write with `{ _tag: "rejected", reason: "requires-reviewed-digest" }`, while bulk rejecting destructive requests settles the requests without touching target records. `recovery-hold` blocks batch writes.
- [criterion:B02-BATCH-COMMIT] Records, suppressions, change-log entries, the account head revision, and the receipt row in `relay_sc_batch_receipts` commit inside one Postgres transaction. Any mid-commit database failure rolls back all writes atomically so retrying with the original key succeeds cleanly.
- [criterion:B02-BATCH-AUTH] Batch controls and `forget-batch-preview` require authenticated account-user authority on the account HTTP routes and are rejected on environment publish. `relay_sc_batch_receipts` enables PostgreSQL Row Level Security (`ENABLE ROW LEVEL SECURITY`) with zero permissive policies for `anon` or `authenticated`, verified against PostgreSQL 17 affected roles (`42501` on writes, zero visible rows).
- [criterion:B02-BATCH-SYNC] A 50-item batch that emits more than 100 change refs in one revision converges environments cleanly via the existing `snapshot-required` (`revision-too-large`) snapshot + hydrate recovery path.

### D3. Union-closure `forget-batch-preview` and shared-evidence Undo safety

- [criterion:B02-FORGET-UNDO] `accountSelections.forgetBatch` deduplicates identical target refs, rejects duplicate IDs with conflicting revisions, expands the forward copy closure once over the union of targets, computes collateral via `Authority.planForgetBatch` excluding all selected targets, and binds target refs, union units, and collateral to one deterministic digest. `forget-memories` validates the digest and active-suppression state under lock and applies all targets or none, inserting at most one suppression row per target scoped to that target's own copy closure so undoing one memory keeps shared evidence suppressed for any other still-forgotten memory.

### D4. Client reconciliation, session isolation, web multi-select, and mobile swipe triage

- [criterion:B02-BATCH-RECONCILE] `sharedContextState.ts` persists pending `batch-control` `(idempotencyKey, ordered command)` entries in a scoped `PendingBatchStore` (`localStorage` on web, `expo-secure-store` on mobile) before wire dispatch. Replaying the same ordered command after a lost reply or restart reuses the original key and triggers one refresh wave on settlement; changed-payload reuse preserves the cross-store `idempotency-conflict` contract without corrupting the stored entry. When a downgraded relay returns `unavailable` (HTTP 400) or `not-enabled`, `capabilities.batchControl` clears immediately, and any earlier ambiguous attempt remains unresolved (`unresolvedDowngrade: true`) until replayed against an upgraded relay.
- [criterion:B02-BATCH-SESSION] Pending batches, late replies, and selection state stay strictly isolated per `(accountId, relayOrigin)` session partition across `A -> B -> A` account switches, with zero selection state in URLs (ADR 0007).
- [criterion:B02-BATCH-CLIENT-WEB] `sharedContextBatch.ts` (`recordBatchActions`, `reconcileSelectionAfterReceipt`) and `SharedContextSettingsPage.tsx` gate multi-select checkboxes and contextual batch toolbars on `capabilities.batchControl === true`, scope `Select all` to loaded rows (max 50), block bulk approval of destructive or review-required requests while allowing bulk rejection, open union-closure `alertdialog` previews for bulk Forget, keep only rejected items selected after partial batch receipts, and make single review-item and plan-proposal accepts one-tap without confirmation modals.
- [criterion:B02-BATCH-MOBILE] `SettingsSharedContextRouteScreen.tsx`, `SharedContextSections.tsx`, and `SharedContextSwipeableRow.tsx` wrap triage rows in `ReanimatedSwipeable` gated by `SwipeableScrollGateProvider` and `useSwipeableScrollGate`. Right swipe triggers modal-free accept (omitted on destructive or review-required requests), left swipe triggers dismiss or reject, `Keep current` stays on row controls, loaded-page multi-select clears on filter, page, view, or account changes, and `MOBILE_LOCK_POLICY = "every-flow-row"` holds across swipes and batch actions.

## Formal claim and verification

[SharedContextBatchControl.tla](../../.astack/models/SharedContextBatchControl.tla) and [SharedContextBatchControl.cfg](../../.astack/models/SharedContextBatchControl.cfg) check three safety invariants across bounded batch submission, destructive request approval refusal, atomic mid-commit rollback, union-closure forget with shared-evidence Undo, cross-store idempotency conflict, relay downgrade/upgrade reconciliation, and `A -> B -> A` account switching:

- `TypeOK`
- `NoBatchDestructiveApproval`
- `BatchForgetAtomicAndReplaySafe`

Controls are linked in [.astack/shared-context-controls.json](../../.astack/shared-context-controls.json) and verified by contract tests (`packages/contracts/src/sharedContext.test.ts`), authority tests (`packages/shared/src/sharedContext/authority.test.ts`), relay migration, ledger, HTTP, and PostgreSQL 17 RLS tests (`infra/relay/`), client-runtime tests (`packages/client-runtime/src/relay/`), web browser tests (`apps/web/src/components/settings/sharedContext/SharedContextSettingsPage.browser.test.tsx`), and mobile unit tests (`apps/mobile/src/features/settings/sharedContext/screenState.test.ts`).
