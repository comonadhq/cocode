# 0025. Shared context adds direct controls, per-thread capture exclusion and three in-memory views

Status: Accepted
Date: 2026-11-30
Supersedes: none
Amends: 0007 D1

## Context

On `main`, `/settings/shared-context` stacked nine sections vertically with `workScope` labels calling Topics "Task", no user documentation, and no in-context controls from threads, project settings, environment settings, settings search, or the command palette.
Users also had no way to pause capture for a single thread without pausing capture for the entire project link or account, and no way to rename a shared project.
Meanwhile, `OrchestrationV2ThreadShell` omitted guest-share expiry, and `localDeletionEffect` could report `no-shared-history` from an unsynced local cache.

Any new wire control or policy must stay expand-only for mixed client, server, and relay releases, keep direct user controls out of agent proposals, and prevent legacy servers that ignore thread exclusions from leaking excluded-interval units after re-enable.

## Decisions

### D1. Direct-only user controls handle project rename and per-thread capture outside agent proposals

`DirectControlCommand` adds two direct-only account commands: `rename-shared-project` and `set-thread-capture`.
Both commands exist only in `DirectAccountControlEnvelope` (decoded on the trusted user account control route) and never enter `UserControlCommand`, `ProposableControlCommand`, `ControlRequest.command`, `AccountOverview.pendingRequests`, or MCP proposal schemas.
Environment credentials and cross-account targets are rejected before any write.

`rename-shared-project` enforces optimistic concurrency through `expectedChangedAt`, masks credentials in the new name, preserves idempotent replay and conflict semantics, rejects deleted shared projects without resurrection, and emits the existing `shared-project` ref.
Unlinking a local project (`unlink-project`) remains non-destructive and explicitly directs users to `Devices and sync → History` (`delete-scope`) to remove retained memories.

[criterion:SCO-S2-DIRECT-AUTH] `rename-shared-project` and `set-thread-capture` require trusted user authority and in-account targets on the direct control route. Direct-only tags cannot enter `ProposableControlCommand`, `ControlRequest`, or `pendingRequests`, and old overview schemas keep decoding.

[criterion:SCO-S2-RENAME-CAS] `rename-shared-project` enforces `expectedChangedAt` CAS, masks secrets, returns one idempotent effect on replay, rejects conflicting reuse and deleted projects, and keeps `unlink-project` non-destructive.

#### Formal claim

Type separation between `ProposableControlCommand` and `DirectControlCommand` plus schema decoding at the HTTP and ledger boundaries guarantee that no agent proposal or environment publication can construct or persist either direct-only command.

#### Category composition

`renameSharedProject` maps `(AccountId, RenameSharedProjectCommand)` to a `ControlReceipt` under the account head lock.
`DirectAccountControlEnvelope` extends `ControlEnvelope` strictly on the trusted user control endpoint.

#### Implementation correspondence

`DirectControlCommand`, `DirectAccountControlEnvelope` and `OverviewCapabilities` live in [sharedContext.ts](../../packages/contracts/src/sharedContext.ts).
Relay decoding and command execution live in [http.ts](../../infra/relay/src/sharedContext/http.ts) and [SharedContextLedger.ts](../../infra/relay/src/sharedContext/SharedContextLedger.ts).

#### Verification

[sharedContext.test.ts](../../packages/contracts/src/sharedContext.test.ts), [http.test.ts](../../infra/relay/src/sharedContext/http.test.ts), [SharedContextLedger.test.ts](../../infra/relay/src/sharedContext/SharedContextLedger.test.ts) and [shared-context-postgres.ts](../../infra/relay/scripts/shared-context-postgres.ts) check `SCO-S2-DIRECT-AUTH` and `SCO-S2-RENAME-CAS`.

### D2. Per-thread capture exclusion enforces a monotonic fence across stage, publish, sync and rollback

The additive Postgres migration `20261130160000_shared_context_thread_capture_policies` adds `relay_sc_thread_capture_policies` with row-level security enabled, a SHA-256 `thread_key` (`sc_text_digest(thread_id)`) supporting 4,096-byte thread IDs (`THREAD_CAPTURE_MAX_THREAD_ID_BYTES = 4_096`), monotonic revision checks (`last_excluded_at > 0`, `changed_at >= last_excluded_at`, `NOT excluded OR changed_at = last_excluded_at`), a partial active-exclusion index, and a 500 active-exclusion cap (`THREAD_CAPTURE_EXCLUSION_LIMIT`).
Disabling a thread records `excluded = true` with `changed_at = last_excluded_at = revision`.
Re-enabling sets `excluded = false` and advances `changed_at = revision` while keeping the row as a durable fence; duplicate same-state commands (`set-thread-capture` for an already-enabled or already-excluded thread) are no-ops that do not advance `changed_at`.

Relay `stageChunk`, relay `publish`, and server `uploadRejection` share one predicate (`acceptsThreadCapturedUnit`):

`policy is absent OR (NOT excluded AND policyRevision > lastExcludedAt AND policyRevision >= changedAt)`

The `policyRevision >= changedAt` term blocks legacy producers that do not read `threadCapturePolicies` from uploading units captured during an exclusion window after the thread is re-enabled.
When `stageChunk` rejects an item whose historical fence rolled out of the server's hydrated slice, the relay returns a terminal per-item `rejection: "capture-disabled-after-capture"` so the server settles that item without stalling unrelated uploads in the same batch.
Hydrating `controls` returns only the authenticated environment's active exclusions plus at most 200 recent re-enables (`THREAD_CAPTURE_RECENT_REENABLES_LIMIT`) within a 256 KiB UTF-8 byte budget (`THREAD_CAPTURE_REENABLES_MAX_BYTES`), while relay upload checks always query the full policy table by primary key so historical fences never expire.
Policy-only mutations advance `controlsChangedAt` so synced environments observe them immediately.
`RELAY_SC_THREAD_CAPTURE_EXCLUSION=false` is the supported rollback path once any exclusion exists (never downgrade to a pre-fence relay or admit uploads on an empty pre-policy backup without reconciling fences first); as defense in depth, servers keep `recovery-hold` active whenever a pre-fence relay omits `threadCapturePolicies` or a restored backup empties the policy table, drops a locally known exclusion, or regresses a known exclusion or fence to an older lineage. When a cached fence leaves `controls.threadCapturePolicies` (for example, a re-enable fence evicted by newer re-enables during recovery or ordinary sync), `applySyncPage` atomically settles queued captures and removes unread capture headers rejected by that fence in the same transaction, `captureOnce` serializes through `ReconciliationGate`, and `commitCapture` checks both live and bounded dropped fences so in-flight captures cannot escape settlement.
`Devices and sync → History` also lists active `excludedThreads` (including deleted threads) with a capability-gated re-enable control so users can always inspect and free exclusion slots.

`RELAY_SC_THREAD_CAPTURE_EXCLUSION` gates new writes and the `overview.capabilities.threadCaptureExclusion` flag during staged rollout, while existing policy rows stay enforced on all uploads and already-excluded threads keep rendering as paused even if the flag is rolled back.
`SharedContextStatusInput.threadId` asks a server for server-attested `threadCapture` proof (including `bindingId` and `epoch`); clients show local capture confirmed stopped only when the current environment, server-attested binding, account and applied revision match the exclusion revision.
On an unsupported response after a relay downgrade, clients clear stale `threadCaptureExclusion` and `renameSharedProject` capabilities.

[criterion:SCO-S2-CAPTURE-COMMIT] Disabling at 499 active exclusions commits at most 500 exclusions with exact capacity, replay, rollback, and re-enable slot release.

[criterion:SCO-S2-CAPTURE-SYNC] Thread-policy-only changes advance `controls` sync revisions, hydrate only to the authenticated environment, persist atomically, and reject stale post-restore replies.

[criterion:SCO-S2-CAPTURE-STAGE-RACE] Both `stageChunk` and `publish` enforce `acceptsThreadCapturedUnit`, rejecting pre-exclusion staged units and legacy excluded-interval units while accepting post-enable units.

[criterion:SCO-S2-CAPTURE-ROLLBACK] Rolling back `RELAY_SC_THREAD_CAPTURE_EXCLUSION` hides new writes while keeping existing policy rows enforced on uploads, and pre-policy restore holds uploads in `recovery-hold` until verified snapshot recovery.

[criterion:SCO-S2-CAPTURE-HISTORY-SIZE] `hydrateOne("controls")` bounds per-environment policy payload size across repeated 500-thread disable/enable cycles while database lookups retain every historical fence.

[criterion:SCO-S2-CAPTURE-CONFIRMATION] Clients gate thread capture on `capabilities.threadCaptureExclusion`, clear stale capabilities on relay downgrade, and confirm local stop only from matching environment, binding, account, and exclusion revision status proof.

#### Formal claim

[SharedContextThreadCapture.tla](../../.astack/models/SharedContextThreadCapture.tla) models two threads, `MaxRev = 4`, `MaxExclusions = 1`, current and legacy producers, both relay checks (`Stage` and `Publish`), `RestoreRollback`, `RestorePrePolicyBackup` (relay policy loss), `RestoreOlderReenableBackup` (older re-enable row regression), `RestoreOlderExcludedBackup` (older active-exclusion regression), `ReconcileRestoredFences`, and `SyncCurrentServer` recovery guarded against fence loss and lineage regression.
`PolicyMonotonic`, `ExclusionCapHolds`, `NoStageWhileExcluded`, `NoPublishWhileExcluded`, `NoUploadDuringRecoveryHold` and `NoExcludedIntervalLeak` hold across 168,318 distinct states (853,678 generated, depth 13, 0 errors).
In [SharedContextS2Clarity.tla](../../.astack/models/SharedContextS2Clarity.tla), `S2ThreadCapture` and `S2Page` hold across 224,107 distinct states (1,764,525 generated, depth 25, 0 errors).

Removing the `policyRev >= changedAt` guard in `LegacyStage` in `SharedContextThreadCapture.tla` produces a counterexample where a legacy producer captures during an exclusion window and stages that unit after re-enable, violating `NoExcludedIntervalLeak` and `S2ThreadCapture`.
Removing the `recoveryHold` fence-loss guard in `SyncCurrentServer` lets a pre-policy backup restore reopen uploads for an excluded thread, violating `NoStageWhileExcluded` and `S2ThreadCapture`.

#### Category composition

`acceptsThreadCapturedUnit` is a pure predicate from `(ThreadCaptureFence | null, number)` to `boolean` shared by server and relay.
`decideCapture` maps a `CapturePolicyView` (including per-thread exclusion) to a `CaptureDecision`.
`fenceRejection` maps a policy row and capture origin to `null | "capture-disabled-after-capture"`.
`threadCaptureState` maps `(overview, thread, status)` to a discriminated `ThreadCaptureState`.

#### Implementation correspondence

The shared predicate lives in [capture.ts](../../packages/shared/src/sharedContext/capture.ts).
The DDL migration lives in [20261130160000_shared_context_thread_capture_policies](../../infra/relay/migrations/postgres/20261130160000_shared_context_thread_capture_policies/migration.sql) and [schema.ts](../../infra/relay/src/sharedContext/schema.ts).
Relay enforcement lives in [threadCapture.ts](../../infra/relay/src/sharedContext/threadCapture.ts), [SharedContextLedger.ts](../../infra/relay/src/sharedContext/SharedContextLedger.ts) and [overviewRead.ts](../../infra/relay/src/sharedContext/overviewRead.ts).
Server sync, capture, rollback hold and status proof live in [SharedContextCapturePolicy.ts](../../apps/server/src/sharedContext/SharedContextCapturePolicy.ts), [SharedContextStore.ts](../../apps/server/src/sharedContext/SharedContextStore.ts), [SharedContextWorkers.ts](../../apps/server/src/sharedContext/SharedContextWorkers.ts) and [SharedContext.ts](../../apps/server/src/sharedContext/SharedContext.ts).
Client confirmation and capability downgrade live in [inContext.ts](../../packages/client-runtime/src/relay/sharedContextPage/inContext.ts), [managedRelay.ts](../../packages/client-runtime/src/relay/managedRelay.ts) and [sharedContextState.ts](../../packages/client-runtime/src/relay/sharedContextState.ts).

#### Verification

[migrations.test.ts](../../infra/relay/src/persistence/migrations.test.ts), [SharedContextLedger.test.ts](../../infra/relay/src/sharedContext/SharedContextLedger.test.ts), [shared-context-postgres.ts](../../infra/relay/scripts/shared-context-postgres.ts), [capture.test.ts](../../packages/shared/src/sharedContext/capture.test.ts), [SharedContext.test.ts](../../apps/server/src/sharedContext/SharedContext.test.ts), [SharedContextStore.test.ts](../../apps/server/src/sharedContext/SharedContextStore.test.ts), [SharedContextWorkers.sync-upload.test.ts](../../apps/server/src/sharedContext/SharedContextWorkers.sync-upload.test.ts), [managedRelay.test.ts](../../packages/client-runtime/src/relay/managedRelay.test.ts), [sharedContextState.test.ts](../../packages/client-runtime/src/relay/sharedContextState.test.ts), [sharedContextPage.test.ts](../../packages/client-runtime/src/relay/sharedContextPage.test.ts) and [SharedContextInContext.browser.test.tsx](../../apps/web/src/components/settings/sharedContext/SharedContextInContext.browser.test.tsx) check all six capture criteria.

### D3. In-context controls, live guest-share expiry and verified local deletion notices align Web, Desktop and Mobile

Thread, Project, and Environment in-context controls read `accountAtom` (`SharedContextAccountOverview`) only and never mount records, imports, or suppressions lists.
Thread controls distinguish account/link inherited capture pause, per-thread capture exclusion, and independent brief delivery.

`OrchestrationV2ThreadShell` and `EnvironmentThreadShell` project optional `guestShareExpiresAt: NullOr(IsoDateTime)`.
Web, Desktop, and Mobile compute active guest-share state from `guestShareExpiresAt > now` at render time, schedule one timer at expiry, and refresh on foreground (`visibilitychange` / `AppState`), while server-side execution remains authoritative.
Legacy shells omitting `guestShareExpiresAt` render neutral unknown state instead of falsely claiming no guest share.

`SharedContextLocalDeletionResult` adds optional `verified: boolean` and `accountId`.
`localDeletionEffect` filters cached origins and links by this server's `environmentId`, excludes rejected outbox uploads from retained history, and reports `verified: true` only when no other unresolved account partition exists and a bounded live `relay.binding` check confirms the active partition is at the current `epoch`, `head`, and `headChangeId`.
`localDeletionNotice` suppresses disclosure only on a verified `no-shared-history` reply for the active account and requires a matching `accountId` before offering follow-up shared deletion; RPC denial, timeout, unsupported methods, or unverified/legacy replies fall back to a neutral disclosure without blocking local deletion, and follow-up shared deletion always opens a fresh confirmed preview for the displayed target in the active account.

[criterion:SCO-S2-INHERITED-CAPTURE] Thread and project surfaces distinguish effective capture from thread exclusion and independent brief delivery; re-enabling a thread changes only that thread's policy while account or link pause remains in effect.

[criterion:SCO-S2-GUEST-EXPIRY] `guestShareExpiresAt` projects live guest-share activity across expiry, renewal, revocation, foreground resume, and legacy shells while server-side audience governs delivery.

[criterion:SCO-S2-LOCALDELETE-UNKNOWN] Local archive and deletion proceed after their own permission check and show neutral disclosure whenever shared retention is unverified, failed, denied, or unsynced.

[criterion:SCO-S2-LOCALDELETE-TARGET] Delayed or cross-account retention replies cannot authorize deletion; follow-up deletion targets the active account and displayed scopes through a fresh preview, and cancelling writes nothing.

#### Formal claim

`isGuestShareActive`, `threadControls`, `projectControls`, `environmentControls` and `localDeletionNotice` are pure total functions over overview, shell and RPC replies.
Every destructive follow-up still routes through `createFlow` and fresh relay `deletion-preview` digest confirmation.

#### Category composition

`threadControls`, `projectControls` and `environmentControls` map `AccountSurfaceView` and local target metadata to pure control descriptors.
`localDeletionNotice` maps `(LocalDeletionTarget, LocalDeletionAnswer, AccountId | null)` to a discriminated `LocalDeletionNotice`.

#### Implementation correspondence

Shell projection lives in [orchestrationV2.ts](../../packages/contracts/src/orchestrationV2.ts), [ProjectionStore.ts](../../apps/server/src/orchestration-v2/ProjectionStore.ts) and [models.ts](../../packages/client-runtime/src/state/models.ts).
Server deletion verification lives in [SharedContext.ts](../../apps/server/src/sharedContext/SharedContext.ts) and [SharedContextStore.ts](../../apps/server/src/sharedContext/SharedContextStore.ts).
Shared models live in [inContext.ts](../../packages/client-runtime/src/relay/sharedContextPage/inContext.ts), mounted across Web ([SharedContextThreadControls.tsx](../../apps/web/src/components/settings/sharedContext/SharedContextThreadControls.tsx), [SharedContextProjectSection.tsx](../../apps/web/src/components/settings/sharedContext/SharedContextProjectSection.tsx), [SharedContextEnvironmentSummary.tsx](../../apps/web/src/components/settings/sharedContext/SharedContextEnvironmentSummary.tsx), [localDeletionDisclosure.ts](../../apps/web/src/cloud/localDeletionDisclosure.ts)) and Mobile ([SharedContextThreadSection.tsx](../../apps/mobile/src/features/settings/sharedContext/SharedContextThreadSection.tsx), [SharedContextProjectSection.tsx](../../apps/mobile/src/features/settings/sharedContext/SharedContextProjectSection.tsx), [SharedContextEnvironmentSection.tsx](../../apps/mobile/src/features/settings/sharedContext/SharedContextEnvironmentSection.tsx), [localDeletionDisclosure.ts](../../apps/mobile/src/features/cloud/localDeletionDisclosure.ts), [guestShareExpiry.ts](../../apps/mobile/src/features/settings/sharedContext/guestShareExpiry.ts)).

#### Verification

[ProjectionStore.test.ts](../../apps/server/src/orchestration-v2/ProjectionStore.test.ts), [ShellStream.test.ts](../../apps/server/src/orchestration-v2/ShellStream.test.ts), [SharedContext.test.ts](../../apps/server/src/sharedContext/SharedContext.test.ts), [sharedContextPage.test.ts](../../packages/client-runtime/src/relay/sharedContextPage.test.ts), [SharedContextInContext.browser.test.tsx](../../apps/web/src/components/settings/sharedContext/SharedContextInContext.browser.test.tsx), [localDeletionDisclosure.test.ts](../../apps/mobile/src/features/cloud/localDeletionDisclosure.test.ts), [useThreadListActions.test.ts](../../apps/mobile/src/features/home/useThreadListActions.test.ts) and [guestShareExpiry.test.ts](../../apps/mobile/src/features/settings/sharedContext/guestShareExpiry.test.ts) verify all four criteria.

### D4. Three in-memory Settings views, one-shot focus handoff and Topic vocabulary unify every surface

`/settings/shared-context` partitions all nine sections across three in-memory views in `PAGE_VIEWS`: `Overview and memories` (`summary`, `attention`, `records`), `Sources and Day dream` (`projects`, `imports`, `dayDream`), and `Devices and sync` (`environments`, `destinations`, `history`).
A compile-time check (`EVERY_SECTION_IN_ONE_VIEW`) proves every `SectionKey` belongs to exactly one view.
View selection lives strictly in React state with zero URL view state, amending [ADR 0007](./0007-the-shared-context-page-keeps-no-state-in-the-url.md) D1.
Each view mounts only its own lazy list queries (`records` on overview, `imports` on sources, `suppressions` on devices when disclosed).

Settings search and Command Palette entries navigate to `/settings/shared-context` and pass their target through an in-memory one-shot session-scoped focus handoff (`requestFocus`, `consumeFocus`, `clearFocus`).
Superseded, cancelled, unmounted, or cross-session handoffs cannot move focus on a later visit.

`VOCABULARY` defines eight canonical terms and explainers (`Shared context`, `Day dream`, `Topic`, `Memory`, `Your memory`, `Suggestion`, `Capture`, `Brief delivery`).
Work-scope UI labels rename from "Task" to **Topic**, `docs/internals/glossary.md` defines **Topic** (`_Avoid_: Task, ticket. _Code_: workScope`), and [docs/user/shared-context.md](../user/shared-context.md) ships the user guide verified against `VOCABULARY`.

[criterion:SCO-S2-FOCUS-HANDOFF] Settings search and Command Palette handoffs select the intended view and section once in the active session, keep zero view state in the URL, and discard superseded, cancelled, or cross-session handoffs on Web, Desktop, and iOS.

[criterion:SCP-VOCAB] Every `VOCABULARY` term and explainer matches `docs/user/shared-context.md`, work-scope UI and user docs use Topic instead of Task, and `docs/internals/glossary.md` defines Topic.

#### Formal claim

[SharedContextPage.tla](../../.astack/models/SharedContextPage.tla) extends the ADR 0007 model with `view \in {"overview", "sources", "devices"}`, `SwitchView`, `RequestFocus`, `CancelFocus` and `ConsumeFocus`.
All seven original invariants plus `ViewNeverInUrl`, `OffPageViewReset` and `NoStaleFocusMove` hold across 55,789 distinct states (686,740 generated, depth 25, 0 errors).
Removing the session equality check in `ConsumeFocus` produces a 5-state counterexample violating `NoStaleFocusMove`.

#### Category composition

`buildView` maps `ViewInputs` to one `PageModel` (`tabs` + discriminated `ViewBody`) without reading the URL or clock.
`requestFocus`, `consumeFocus` and `clearFocus` form a single-slot in-memory handoff channel scoped to `sessionKey`.

#### Implementation correspondence

View partitioning, focus handoff and vocabulary live in [views.ts](../../packages/client-runtime/src/relay/sharedContextPage/views.ts) and [vocabulary.ts](../../packages/client-runtime/src/relay/sharedContextPage/vocabulary.ts).
Web and Mobile 3-view screens, search, and palette live in [SharedContextSettingsPage.tsx](../../apps/web/src/components/settings/sharedContext/SharedContextSettingsPage.tsx), [settingsSearch.ts](../../apps/web/src/components/settings/settingsSearch.ts), [CommandPaletteSharedContextItems.tsx](../../apps/web/src/components/CommandPaletteSharedContextItems.tsx), [SettingsSharedContextRouteScreen.tsx](../../apps/mobile/src/features/settings/SettingsSharedContextRouteScreen.tsx), [settings-search.ts](../../apps/mobile/src/features/settings/settings-search.ts) and [CommandPalette.tsx](../../apps/mobile/src/features/keyboard/CommandPalette.tsx).
User documentation lives in [docs/user/shared-context.md](../user/shared-context.md), linked from [docs/user/README.md](../user/README.md).

#### Verification

[sharedContextPage.test.ts](../../packages/client-runtime/src/relay/sharedContextPage.test.ts), [SharedContextSettingsPage.browser.test.tsx](../../apps/web/src/components/settings/sharedContext/SharedContextSettingsPage.browser.test.tsx) and [screenState.test.ts](../../apps/mobile/src/features/settings/sharedContext/screenState.test.ts) check `SCO-S2-FOCUS-HANDOFF` and `SCP-VOCAB`.

## Domain and effects

Terms. none

Vocabulary follows [docs/internals/glossary.md](../internals/glossary.md), which defines **Topic** (`_Avoid_: Task, ticket. _Code_: workScope`).

```domain
context SharedContext
agg  ThreadCapturePolicy @ infra/relay/src/sharedContext/threadCapture.ts: ThreadCapture
inv  TC1 ThreadCapturePolicy: excluded threads and legacy excluded-interval units never publish and active exclusions stay within 500
inv  PG1 ThreadCapturePolicy: three-view navigation and one-shot focus handoff keep view state out of the URL and isolate sessions
cap  RelayPolicyDb [network, clock] @ infra/relay/src/sharedContext/threadCapture.ts: make(write)
cap  LocalCapture [network, clock] @ apps/server/src/sharedContext/SharedContext.ts: SharedContext(read)
step setThreadCapture : SetThreadCapture -> Eff<RelayPolicyDb.make, SharedContextLedgerPersistenceError, ControlReceipt>
step status : SharedContextStatusInput -> Eff<LocalCapture.SharedContext, SharedContextError, SharedContextStatusResult>
law  L1 TC1 thread capture exclusion fence blocks excluded and legacy interval units   check: tla SharedContextS2Clarity.S2ThreadCapture
law  L2 PG1 three-view page and one-shot focus handoff preserve URL and session isolation   check: tla SharedContextS2Clarity.S2Page
rung R4
```

## Consequences

- Agents can never propose project renames or per-thread capture policy changes, and old overview decoders stay compatible.
- Legacy servers that ignore `threadCapturePolicies` cannot leak units captured during an exclusion window after re-enable.
- Per-environment policy hydration stays bounded to active exclusions plus 200 recent re-enables, while database fences stay complete across unlimited cycles.
- Settings search, Command Palette, Thread details, Project settings, and Environment settings expose coherent Shared context controls across Web, Desktop, and Mobile without putting view state in URLs.

## Alternatives considered

- Enforce only `policyRevision > lastExcludedAt` (without `>= changedAt`) like project links. Rejected because legacy servers ignore thread exclusions and could upload units stamped during the excluded window after re-enable.
- Expose `/settings/shared-context/<view>` URL sub-routes. Rejected because ADR 0007 keeps Shared context page state out of the URL across Web and Mobile.
- Delete retained shared-project memories automatically on `unlink-project`. Rejected because unlinking a local folder is reversible while archive deletion requires explicit preview confirmation.
