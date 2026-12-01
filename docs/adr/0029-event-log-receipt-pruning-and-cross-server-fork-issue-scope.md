# 0029. Tiered event-log receipt pruning, deterministic test waits, and cross-server fork issue scope

Status: Accepted
Date: 2026-12-01
Supersedes: none

## Context

Three server reliability and safety constraints span persistence, orchestration, test verification, and source-control issue routing:

1. Retaining every v2 command receipt permanently pinned covered events indefinitely, accumulated tens of thousands of `thread.visit` receipts, left `shared_context_capture_headers` unbounded, and scanned every receipt row during legacy pruning ([ADR 0017](./0017-event-log-prune-stops-at-the-capture-cursor.md)). Once v2 receipts prune, command replay must stay atomic against concurrent pruning, reused command IDs must never replay prior generations' events, and deterministic command IDs must remain safe after receipt expiry.
2. Server orchestration tests that read projections immediately after `worker.drain()` race forked stream reactions (`Orchestrator.handleRunUpdate`, `deliverDeferredSteers`, `settlesChildWork`) or suffer subscribe gaps when forking `orchestrator.streamDomainEvents`, passing only when the Effect scheduler happens to yield.
3. Cross-server forks (or forks whose `origin` server cannot be proven) previously received no origin issue binding and silently targeted the upstream primary repository when callers omitted `scope` on `create_issue` or `WorkflowForge.issues.create` ([ADR 0004](./0004-upstream-integration-preserves-fork-contracts.md) D35).

## Decisions

### D1. Tiered v2 receipt retention pairs with `first_event_sequence` replay bounds, atomic `EventSink.readCommandReplay`, and safe `submitRunOutput` replay

Migration `125_ReceiptRetentionAndLegacyIndex` adds nullable `first_event_sequence` to `orchestration_command_receipts` and backfills `MIN(event.sequence)` for accepted non-legacy receipts (`NULL` for zero-event, rejected, and legacy receipts).
`EventSink.readCommandReplay` reads the receipt and its exact `[first_event_sequence, result_sequence]` events inside a single read-only SQLite transaction, returning `Option.none()` when pruned and `[]` when `first_event_sequence` is `NULL` or rejected; reservation-collision replays in `commitCommand` bound `readByCommandId` to the same range.
`ThreadManagementService.submitRunOutput` resolves replays from `orchestrator.readCommandReplay(input.commandId)` and returns a retry error rather than dispatching a substitute `value: null`.

`planPrunePass` and `pruneEventStore` in [ProjectionMaintenance.ts](../../apps/server/src/orchestration-v2/ProjectionMaintenance.ts) prune `thread.visit` receipts older than 1 day (`RETAINED_EVENT_HISTORY`) and other v2 receipts older than 30 days (`RETAINED_RECEIPT_HISTORY`) with `result_sequence <= min(head, projections, captureCursor)` (when `captureCursor > 0`), deleting with generation-exact CAS (`command_id`, `accepted_at`, `result_sequence`, `rowid`) while excluding receipts owned by unsettled `orchestration_v2_effect_outbox` (`pending`/`running`), `scheduled_task_webhook_pending` (`pending`/`dispatching`/`running`), or `orchestration_v2_projection_runtime_requests` (`pending`) rows.
Event pruning pins only rows falling inside a live receipt's `[first_event_sequence, result_sequence]` range while preserving v1 rows, `thread.created`, running `run.updated`, stream heads, active prompt anchors, and `verify()`.

Deterministic command-ID audit after 30-day receipt expiry:

| Deterministic command ID family                                                       | Secondary guard beyond receipt dedupe                                                                                                    |
| ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `checkpoint.capture` (`CheckpointCaptureService`)                                     | `currentRun.checkpointId !== null && !legacyWaiting` re-checked under `threadCommands.withLock` plus unsettled outbox receipt protection |
| `provider-turn.start` (`ProviderTurnStartService`)                                    | Active attempt/turn state and unsettled outbox receipt protection                                                                        |
| `scheduled-task-webhook` (`ScheduledTaskService`)                                     | `scheduled_task_webhook_pending` deduplication and unsettled webhook receipt protection                                                  |
| `command:unread-steer:*` / `command:deferred-steer:*` / `command:runtime-reconcile:*` | Guarded by live run/turn-item status predicates before dispatch                                                                          |

[criterion:S3-PRUNE-1] `EventSink.readCommandReplay` executes inside one read-only transaction and never observes a receipt whose events were concurrently pruned or a partial replay across connections.

[criterion:S3-PRUNE-2] `ThreadManagementService.submitRunOutput` replays from `orchestrator.readCommandReplay` and never dispatches a substitute `value: null` when a receipt is pruned mid-call.

[criterion:S3-PRUNE-3] Migration 125 backfills exact `first_event_sequence` across receipt kinds (`NULL` for zero-event/rejected/legacy), and reusing a pruned command ID replays only the current receipt generation's `[first_event_sequence, result_sequence]` events across restart and reservation collisions.

[criterion:S3-PRUNE-4] `planPrunePass` and `pruneCommandReceipts` enforce 1-day `thread.visit` and 30-day other v2 receipt cutoffs within sequence bounds, protect unsettled outbox/webhook/runtime-request receipts, preserve reinserted generations via CAS, and resume cleanly after interruption.

[criterion:S3-PRUNE-5] Live event anchors (`thread.created`, running runs, stream heads, prompt anchors), `verify()`, prompt reads, and thread/shell resume across the pruned boundary stay intact after receipt and event pruning.

[criterion:S3-PRUNE-6] Late retries of deterministic command IDs (`checkpoint.capture`, `provider-turn.start`, and unsettled scheduled webhooks) after receipt expiry and restart produce zero duplicate side effects.

### D2. Partial receipt indexes replace full receipt scans, and capture headers prune inclusively through a positive capture cursor

Migration `125_ReceiptRetentionAndLegacyIndex` adds three mutually disjoint partial indexes on `orchestration_command_receipts`: `idx_orch_command_receipts_legacy_thread(command_type)` (`command_type = 'legacy' AND aggregate_kind = 'thread'`), `idx_orch_command_receipts_v2_visits(accepted_at)` (`command_type = 'thread.visit'`), and `idx_orch_command_receipts_v2_other(accepted_at)` (`command_type NOT IN ('legacy', 'thread.visit')`).
`pruneImportedLegacyHistory` uses `INDEXED BY idx_orch_command_receipts_legacy_thread`, and `pruneCaptureHeaders` deletes `shared_context_capture_headers` where `sequence <= captureCursor` only when `captureCursor > 0` (deleting zero rows when the cursor is missing or `0`, leaving headers `> captureCursor` and pending captures intact).

[criterion:S3-PRUNE-7] `pruneCaptureHeaders` deletes `shared_context_capture_headers` rows with `sequence <= captureCursor` when `captureCursor > 0`, deletes zero rows when the cursor is missing or `0`, and preserves headers above the cursor and pending captures.

[criterion:S3-PRUNE-8] Legacy and v2 receipt prune queries plan through their partial indexes with zero table scans or temporary B-trees, and disposable real-database measurement confirms index usage, row reduction, and `verify().valid === true`.

### D3. Forked-reaction server tests await durable events or producer-owned `Deferred`s under `PreventSchedulerYield: true`

[OrchestratorScenario.ts](../../apps/server/src/orchestration-v2/testkit/OrchestratorScenario.ts) provides `awaitStoredEvent`, which streams from `eventSink.stream({ afterSequence, eventType, threadId })` (subscribing before replaying `> afterSequence`) so tests wait deterministically for forked-reaction writes without subscribe gaps, sleeps, polling, or production-code changes.
Milestones that do not emit a stored event synchronize through a producer-owned `Deferred` or queue consumer.
Fixed scenarios run under both `Scheduler.PreventSchedulerYield: false` and `true` applied outside layer setup.

[criterion:S3-SCHED-1] `awaitStoredEvent` handles both already-committed and forked stored events without subscribe gaps, non-event milestones use producer-owned `Deferred`s, and fixed server tests pass under both default and `Scheduler.PreventSchedulerYield: true` modes outside layer construction with zero production changes.

### D4. Cross-server and unproven forks fail closed on omitted new-issue scope

[definition.ts](../../packages/source-control-core/src/shared/definition.ts) exposes `newIssueDefault` on repository issue resolution so cross-server and unproven forks explicitly report `"scope-required"` instead of inheriting the upstream primary binding.
`IssueService.newIssueScope` checks Settings bindings first (which remain the default when explicitly configured), allows proven same-server origin defaults, and fails closed with `IssueScopeRequiredError` listing usable scopes whenever `scope` is omitted on a cross-server or unproven fork.
Both MCP `create_issue` ([handlers.ts](../../apps/server/src/mcp/toolkits/issues/handlers.ts)) and `WorkflowForge.issues.create` ([WorkflowForge.ts](../../apps/server/src/workflows/WorkflowForge.ts)) route through `IssueService.newIssueScope`, while `IssueService.projectScope` stays unchanged for issue reads and key-only links.

[criterion:S3-ISSUE-1] Cross-server and unproven forks fail closed with `scope-required` listing usable scopes when `newIssueScope` omits `scope`, while explicit scopes, Settings bindings, proven same-server forks, and key-only `projectScope` reads keep their contracts.

[criterion:S3-ISSUE-2] MCP `create_issue` and `WorkflowForge.issues.create` both fail closed on omitted scope for cross-server forks, file upstream on explicit upstream scope, honor Settings bindings, and preserve key-only reads.

#### Proof contract

[EventPruneAndForkIssues.tla](../../.astack/models/EventPruneAndForkIssues.tla) ([config](../../.astack/models/EventPruneAndForkIssues.cfg)) models tiered v2 receipt pruning (`planPrunePass`), unsettled-work receipt protection, generation-exact CAS deletion, bounded atomic command replay (`readCommandReplay`), `submitRunOutput` replay safety, inclusive positive-cursor capture-header pruning, deterministic test waits (`awaitStoredEvent`), and cross-server fork new-issue scope resolution (`makeSourceControlDefinitionRegistry` / `newIssueScope`), verifying `TypeOK`, `ReplayAtomicAndBounded`, `ProtectedReceiptNeverPruned`, `CaptureHeadersRespectCursor`, `SubmitOutputNeverSubstitutesNull`, and `CrossServerForkNeverAutoTargetsUpstream` with no category laws declared.
The [controls matrix](../../.astack/s3-server-controls.json) links all eleven criteria to their persistence, migration, orchestration, retry, testkit, issue-service, and MCP controls.
