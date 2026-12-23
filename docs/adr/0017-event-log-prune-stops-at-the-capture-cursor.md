# 0017. The event log prune stops at the capture cursor

Status: Accepted
Date: 2026-11-20

## Context

The orchestration event log grew without limit. The 6 hour compaction pass read every event and every receipt, and it deleted only superseded keyed rows.
On one install the log held 670,453 events in a 4.60 GB file. Most of these events were history that the projections already covered.

Upstream replaced compaction with a prune of covered events in commit `550c5fa34b`. CoCode ports that prune and adds two of its own rules.
Shared-context capture reads the log from its own cursor, so the prune must not delete an event that capture did not read.
The doctor keeps its projection check, which upstream removed.

[EventLogPrune.tla](../../.astack/models/EventLogPrune.tla) models one stream with a capture cursor, the prune mark, the published boundary and one client that resumes.
Its [config](../../.astack/models/EventLogPrune.cfg) allows 4 events, and event 2 is an imported legacy v1 event.
The model treats projections as current at every append, because `EventSink` commits events and projections in one transaction.

### D1. A prune pass deletes covered events through the mark of the previous pass once that mark is a day old

`pruneEventStore` replaces `compactEventStore`. A pass that finds no mark writes the mark at the head and deletes no v2 event.
When the mark is at least `RETAINED_EVENT_HISTORY` (1 day) old, a pass prunes through it. Then the pass writes a new mark at the head.
So the log always keeps the last 24 to 48 hours.

The event sink also deletes `provider-session.updated` rows that a newer row of the same session replaces. It deletes them in the transaction that inserts the newer row.
A client that resumes reads the newer row, so it gets the current session state. Capture does not read this event type.

A pass keeps v1 rows, `thread.created`, `run.updated` rows with status `running` and the newest row of each stream. It also keeps the rows referenced by a live receipt's `[first_event_sequence, result_sequence]` range and each prompt anchor that a kept row references.
The legacy pass deletes the v1 events and the receipts of threads that the importer finished via the partial legacy-receipt index. V2 receipt pruning (`thread.visit` at 1 day, other v2 receipts at 30 days) and atomic bounded replay are governed by [ADR 0029](./0029-event-log-receipt-pruning-and-cross-server-fork-issue-scope.md).

[criterion:PRUNE-RETAINED-DAY] No pass deletes a covered event before the mark is a day old. The first due pass deletes the covered events through the mark.

[criterion:PRUNE-ANCHORS] A pass keeps the prompt anchor that a kept stream head or a row appended during the pass references.

#### Formal claim

`PruneFirstMark` writes the first mark and deletes nothing. `PruneAge` makes the mark due. `PrunePublish` takes the through value from the mark and moves the mark to the head.
`PruneDelete` deletes the rows at or below the through value, except the head of the stream. The anchor rule is not in the model. The tests prove it.

#### Category composition

The arrow `tightestPruneLimit` maps the prune limits (mark, projections, capture cursor) to one `PruneBound` and its sequence. It is a pure function.
The arrow `prunePass` maps the event log and the metadata rows to a pruned log and a pass summary. It composes `tightestPruneLimit` with the paged delete and the legacy pass.
Equality of two logs compares the set of kept sequences.

The follow-up change proof links eight code arrows. ADR 0017 gives `tightestPruneLimit`, and ADR 0018 gives `findUnpinnedUses`. ADR 0004 D35 gives `projectScope`, and ADR 0019 gives `toServer`. ADR 0020 gives `approveConnectDevice` for `approve` and `exchangeBootstrap` for `check`. ADR 0021 gives `fromDocument` for `decide` and `managedCapabilityDenial` for `offer`. Each arrow belongs to one record, and no arrow composes with an arrow of another record.

#### Implementation correspondence

`pruneEventStore`, `pruneEvents`, `readPromptReferences` and `pruneImportedLegacyHistory` in [ProjectionMaintenance.ts](../../apps/server/src/orchestration-v2/ProjectionMaintenance.ts) implement `prunePass`.
`EVENT_LOG_PRUNE_MARK` and `EVENT_LOG_PRUNED_THROUGH` in [OrchestrationEventStore.ts](../../apps/server/src/persistence/OrchestrationEventStore.ts) name the two metadata rows.
[DatabaseStorage.ts](../../apps/server/src/persistence/DatabaseStorage.ts) runs a paced pass every 6 hours at 10% duty and logs the summary when the pass deletes rows.

#### Verification

[ProjectionMaintenance.test.ts](../../apps/server/src/orchestration-v2/ProjectionMaintenance.test.ts) runs the passes on `TestClock`.
The retained day test fails against `compactEventStore`, because compaction deletes a row on the first pass.
On a copy of the live database, one unpaced pass deleted 662,455 events in 32.5 seconds, and `verify` passed before and after the pass.
The freelist then held 3.00 GB. After `VACUUM`, the file was 1.56 GB.

The combined follow-up model `.astack/models/FollowupsR7.tla`, with `.astack/models/FollowupsR7.cfg`, holds this record's model as one branch. Its controls link through `.astack/integration-controls.json`.

### D2. Both prune passes stop below the shared-context capture cursor

The pass reads `shared_context_capture_cursor` in its read-only bounds statement. The covered event pass prunes through the lowest of the mark, the projection sequence and the capture cursor minus 1.
The legacy pass deletes only through the lower of the head and the capture cursor minus 1. The event at the cursor stays, which keeps one row that capture already read.

The cursor only increases, so a value that the pass read early stays a safe floor. If capture stalls, the prune stops at the cursor and the log grows again. Capture misses no event.
A missing cursor row reads as 0, so the pass deletes no event. A database without the cursor table fails the pass, and the doctor reports a compaction error.

[criterion:PRUNE-CAPTURE-FLOOR] After two passes, every event at or after the capture cursor stays, also an imported v1 event. The pruned-through boundary is the cursor minus 1.

[criterion:PRUNE-MISSING-CURSOR] A pass deletes no event when the capture cursor row is missing.

#### Formal claim

`PruneCaptureSafe` states that every event at or after the capture cursor is in the log.
`PrunePublish` takes the through value as `PruneMin(PruneMin(pruneState.mark, pruneState.head), pruneState.cursor - 1)`. When the mutation drops the cursor term, TLC finds a trace that violates `PruneCaptureSafe`.
`PruneLegacy` takes its bound as `PruneMin(pruneState.head, pruneState.cursor - 1)`. When a mutation drops the cursor term there, TLC also finds a violation.

#### Category composition

`tightestPruneLimit` returns `capture-cursor` as its `PruneBound` when the cursor minus 1 is lower than the mark and the projection sequence.
`prunePass` passes the same floor to the legacy pass. So both passes of `prunePass` share one floor, and the summary names the bound that stopped the pass.

#### Implementation correspondence

The `capture_cursor` column of the bounds statement and `tightestPruneLimit` in [ProjectionMaintenance.ts](../../apps/server/src/orchestration-v2/ProjectionMaintenance.ts) implement the floor.
`Math.min(head, captureCursor - 1)` bounds the legacy pass. The pass summary field `boundedBy` names the bound.

#### Verification

The capture floor test seeds v2 events, an imported v1 event after the cursor and a cursor below the mark. It fails with the floor removed from either pass.
The missing cursor test deletes the cursor row and fails with the floor removed from either pass. TLC passes the positive model with 41,134 distinct states.

### D3. A resume from a cursor below the pruned boundary loads a snapshot

A pass writes `event-log-pruned-through` before it deletes rows. A thread or shell resume from a cursor below that boundary loads a snapshot, because a replay from that cursor misses deleted events.
Both resumes check the boundary again after the replay read, because a pass can publish and delete during the read.
A cursor at its own head still replays, so an idle client does not download a snapshot. The HTTP `resumeFrom` route uses the same shell check.

[criterion:PRUNE-RESUME-SNAPSHOT] A thread or shell resume below the pruned boundary, also one where the boundary moves during the replay read, loads a snapshot.

[criterion:PRUNE-RESUME-AT-HEAD] A thread or shell resume from its own head below the pruned boundary replays and loads no snapshot.

#### Formal claim

`PruneResumeStart`, `PruneResumeRead` and `PruneResumeFinish` model the check, the read and the check after the read.
`PruneReplayComplete` states that a replay never misses a v2 event. When the mutation drops the check after the read, TLC violates `PruneReplayComplete`.
`PruneBoundaryCovers` states that each deleted v2 event is at or below the published boundary.

#### Category composition

The arrow `resume` maps a client cursor, the stream head and the boundary to a snapshot or to a replay. It reads the boundary that `prunePass` writes.

#### Implementation correspondence

`prunedThroughSequence` in [OrchestrationEventStore.ts](../../apps/server/src/persistence/OrchestrationEventStore.ts) reads the boundary.
`canResumeShellFrom` in [ShellStream.ts](../../apps/server/src/orchestration-v2/ShellStream.ts) and the thread and shell resumes in [ws.ts](../../apps/server/src/ws.ts) implement `resume`.

#### Verification

[ws.test.ts](../../apps/server/src/ws.test.ts) holds the three resume controls for thread and shell. The two snapshot controls fail on the code before this change, because the resume replays partial history.

### D4. The doctor keeps its verify gate, and only a test oracle rebuilds projections

Production never rebuilds projections from the log, and after a prune that rebuild is wrong.
So `rebuild` moved to [ProjectionReplay.ts](../../apps/server/src/orchestration-v2/testkit/ProjectionReplay.ts), with the migration 094 title repair. Its `verify` is the production `verify`.
The doctor runs `verify` before and after the prune and refuses to vacuum when either fails. Upstream removed this gate. CoCode keeps it, so an upstream sync conflicts in `DatabaseMaintenance.ts`.

`verify` stays valid after a prune. It reads only `thread.created` rows, the newest sequence and the projections, and the prune keeps those rows.

[criterion:PRUNE-DOCTOR-GATE] The doctor does not prune or vacuum a database when its projections fail `verify`.

#### Formal claim

The model does not hold the doctor. The gate is a guard before `prunePass`: when `verify` is false, no prune step and no `VACUUM` step runs.

#### Category composition

The arrow `verify` maps a database to a projection verification. The doctor composes `verify`, then `prunePass`, then `verify`, then `VACUUM`, and it stops at the first `verify` that is not valid.

#### Implementation correspondence

`compact` in [DatabaseMaintenance.ts](../../apps/server/src/persistence/DatabaseMaintenance.ts) holds the gate. `ProjectionMaintenanceV2Shape` has `verify` and `pruneEventStore` and no `rebuild`.

#### Verification

The doctor gate test in [DatabaseMaintenance.test.ts](../../apps/server/src/persistence/DatabaseMaintenance.test.ts) adds events that the projections do not cover. Without the first gate, the test fails, because the prune deletes 2 of the 3 events.

## Consequences

- The prune is permanent. After the first due pass, the projections are the only record of covered history. A build before this change replays partial history to a cursor below the boundary.
- The release feed never moves back. After a release, only a newer release that ships before the first due pass stops the prune on desktop and CLI installs.
- On the measured copy, the first due pass deletes approximately 650k rows. Paced at 10% duty, it takes approximately 5.4 minutes. The file shrinks by 4 MiB each minute, or at once through the doctor or Settings > Maintenance.
- An idle hour reads only the small tail of partial-indexed receipts because [ADR 0029](./0029-event-log-receipt-pruning-and-cross-server-fork-issue-scope.md) indexes legacy and v2 receipt tiers separately and prunes expired v2 receipts and covered `shared_context_capture_headers` rows (`sequence <= captureCursor` when `captureCursor > 0`).
- A command retry within its receipt retention window replays its exact `[first_event_sequence, result_sequence]` range atomically via `EventSink.readCommandReplay`, and retries of expired receipts stay safe as documented in [ADR 0029](./0029-event-log-receipt-pruning-and-cross-server-fork-issue-scope.md).
