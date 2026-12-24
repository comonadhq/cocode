# 0004. The upstream integration preserves fork contracts

Status: Accepted
Date: 2026-11-06
Amended by: [0039](./0039-a-record-owns-its-attachments-and-a-delete-rewrites-it-first.md)

## Context

CoCode imports selected upstream behavior through renamed snapshots and a three-way merge.
The fork also owns questionnaire, account, and shared-context behavior absent from upstream.
This decision states the contracts that later integrations must preserve.

Upstream reuses migration numbers 77 to 80 for other operations.
Upstream batches and truncates wire projections for clients.
Questionnaire and shared-context code exists only in CoCode, so a textual merge cannot show that it survives.
[ADR 0001](./0001-questionnaire-identities-and-wording.md) and [ADR 0003](./0003-shared-context-uses-account-authority-through-the-relay.md) already govern those paths.

## Decisions

### D1. Installed migration identities never change

Installed databases hold migrations 77 to 93.
These include the fork migrations and previously imported operations.
Each upstream operation that collides takes a later unique number.
Installed names, numbers, and files stay as they are.

[criterion:INT-MIGRATION-IDENTITY] Migration IDs 77 to 93 keep their installed names and files, and every upstream operation takes a later unique ID.

[criterion:INT-ISSUE-BINDING] The schema allows at most one tracker binding per project. An issue write requires a granted scope and a matching project binding.
Removing a thread's issue link requires thread authority and a unique match to its stored identity. The current tracker binding can differ or be absent.

### D2. One event transaction owns events, headers, and receipts

`EventSinkV2` commits accepted event and effect batches with their projections and eligible capture headers in one transaction.
The questionnaire transition guard runs inside that transaction.
`commitCommand` also commits the accepted command receipt.
`writeWithEffects` does not require a command receipt.
`dispatchWithReceiptEffect` records a receipt for an accepted no-op command without event or effect batches.
Published events, cancellation signals, and effect execution run only after that commit.

A command ID commits once and replays its receipt.
Event and effect batches can each be empty, independently.
No rule requires an outbox row for each event.
Only eligible capture sources need capture headers.
Eligibility requires a known server identity, an active account partition, a classified capture source, and an existing thread.

Wire batching and projection truncation serve clients only.
Capture reads the original persisted events after a durable cursor.

[criterion:INT-EVENT-SOURCE] Accepted event batches and their required eligible capture headers commit together. Capture reads untruncated persisted source after its durable cursor.

[criterion:INT-COMMIT-LIFECYCLE] One thread owns each command ID. Empty commits obey the same rule. Events, receipts, and effects commit atomically. Publication follows commit.

### D3. Existing questionnaire and shared-context decisions continue to govern

ADR 0001 D1 and ADR 0003 D1 to D4 stay in force.
Option identity, wording, answer delivery, and cancellation ownership stay separate for each caller.
Account binding, exact grants, source capture, and publication fences stay as ADR 0003 states.
An upstream replacement for these paths needs a new ADR first.

[criterion:INT-QUESTIONNAIRE-LIFECYCLE] Only the caller that owns a pending request can cancel it. Answers retain option identity. Terminal cancellation rejects later answers, and stale cleanup preserves answers.

Fresh ordinary turns omit earlier transcript context.
They still include a shared brief when the user enabled shared context and its account binding and byte budget permit delivery.

[criterion:INT-FRESH-CONTEXT] A fresh ordinary turn omits the earlier transcript and retains its eligible opt-in shared brief.

### D4. Selection is a separate artifact relation

Only audit rows that the owner accepted enter the branch.
Skipped and deferred rows stay out, and so do the excluded vendor integrations.
Covered behavior remains in the fork without another import.
The selection relation claims nothing about application behavior.
Behavior claims come from D1 to D3 and from the existing gates.

[criterion:INT-SELECTION] Accepted audit rows enter the branch, and excluded rows and vendor integrations stay out.

Release smoke tests rebuild the lockfile.
The runtime's prerelease range can select a version that violates its preset's exact peer.
The workspace pins the existing compatible pair at that runtime consumer and keeps strict peer validation.

[criterion:INT-RELEASE-PEERS] A fresh release graph uses the selected compatible runtime peer pair.

#### Formal claim

The root model selects one finite branch, as the shared-context model does.
Six branches keep the shared-context models and invariant names unchanged.
Thirteen branches state integration contracts.

- The model fixes 17 installed identities in slots 77 to 93.
  It assigns upstream operation 96 to CoCode slot 94.
- Commit: two command IDs, two threads, one receipt-free append transaction, one open transaction, and counts to two.
- Capture: two events, three wire forms, and one durable cursor.
- Questionnaire: two requests with two owners and two options, where labels can collide.
- Selection: five audit decisions, one pinned preset, and two observed unenv candidates.
  Release resolution admits only the compatible pair.
- Context: four policy booleans and two preparation phases for an ordinary prompt.
- Devices: four IDs, primary and full-grid subsets, one platform flag, and success or failure after pending discovery.
- Tool schemas: two value shapes and independent optional, nullable, nested, and JSON fallback flags.
- PR size: zero to two records, test membership, eleven boundary line counts, stream completion, process failure, and label publication.
- MCP approval: two environments, three scopes, two session epochs, explicit access choice, and managed or local routing.
- MCP setup: two environments, a destination captured on click, clipboard success or failure, and external app opening.
- Notebook layout: one output, a cache or default estimate, and hidden, pending, or measured phases.
  Height levels are 0 collapsed, 1 short, 2 estimate, and 3 tall.

[criterion:INT-NOTEBOOK-RESERVE] A pending iframe retains its reserved height. A measured iframe uses the latest natural body height, including shrink.

The notebook branch states a separate client layout contract.
The artifact selection relation does not establish that contract.
`Mount` uses the cached height, or level 2 when the cache has no value.
`Measure` replaces the height with any natural level, including a smaller value.
`Unmount` caches the current height for the next mount.
The natural height denotes the latest measurement that the iframe supplies.
`NotebookPendingReserve` and `NotebookMeasuredNaturalHeight` state these finite safety claims.
The branch does not establish scrolling, iframe limits, CSS pixels, or asynchronous DOM timing.

These safety claims need no fairness or temporal property.
The branches do not interleave.

The commit branch tracks accepted command commits separately from event, header, and effect batches.
The batch-presence flags vary independently, except that a required capture header needs an eligible event batch.
Counts represent abstract batches, not row cardinalities.
The model compares each persisted batch with its accepted requirement.

Receipt presence corresponds to an accepted command commit, including an empty commit.
The separate append transaction creates no command receipt.
The model includes accepted commands only. Rejected receipt paths remain outside this branch.
The model hides uncommitted reservation rows because the SQL transaction does not expose them.

#### Category composition

The carrier is an artifact preservation contract.
Its objects name existing methods' input and successful output contracts.
It declares no custom composite, identity operator, functor, or monad.
All eight law statuses therefore remain not applicable.
The contract does not prove Effect's own sequencing laws.

The arrows are `commitCommand`, `writeWithEffects`, `enqueue`, and `signalCancellations`.
D34 adds the round 7 arrows `migrationEntries`, `authenticate`, and `processExitOr`.
D35 and ADRs 0017 to 0021 add eight follow-up arrows. ADR 0017 gives `tightestPruneLimit`, and ADR 0018 gives `findUnpinnedUses`. ADR 0004 D35 gives `projectScope`, and ADR 0019 gives `toServer`. ADR 0020 gives `approveConnectDevice` for `approve` and `exchangeBootstrap` for `check`. ADR 0021 gives `fromDocument` for `decide` and `managedCapabilityDenial` for `offer`. Each arrow belongs to one record, and no arrow composes with an arrow of another record.
`commitCommand` accepts a command request and returns its receipt, stored events, and commit outcome.
`writeWithEffects` accepts events and effects, then returns stored events.
Both methods read SQL, write SQL, and read timestamps.

`enqueue` accepts pending effects and returns void after SQL writes and clock reads.
`signalCancellations` accepts effect IDs and returns void after in-memory wakeups.
Those wakeups introduce no filesystem, network, spawn, clock, or environment effect.

`commitCommand` reserves its receipt before the event guard and finalizes that receipt inside the same transaction.
`writeWithEffects` guards and appends accepted events, stamps eligible headers, and enqueues requested effects in one transaction.
Its transaction requires no command receipt.
After commit, the server publishes events, signals cancellations, and runs effects.
Equality compares the event log, capture headers, receipts, outbox rows, delivered answers, and cancellation outcomes.

For notebook output, `NotebookPreview` passes its cached or default height estimate to `DocumentPages` as `initialOutputHeight: number`.
`DocumentPages` initializes its height state once, then replaces that state with body measurements.
DOM observation and React state updates retain their current owners.
This parameter handoff adds no composition operator, identity operator, functor, monad, or law witness.
The existing typed witness covers the persistence arrows.
The notebook browser control exercises the existing component seam.
Notebook equality compares rendered content, reserved mount height, measured natural height, and mounted iframe count.
The finite model covers only the two height observations.

`checkRequestDpopProof` maps a request and proof expectations to a thumbprint and an Effect that consumes the proof.
The check reads the clock and verifies request binding.
`verifyRequestDpopProof` runs the check and then consumes the proof before it returns the thumbprint.
Consumption writes to the secret store. The token endpoint uses the check result.
Observable equality compares the authorization result and replay writes.
The artifact relation uses no custom composition laws.

#### Implementation correspondence

`NotebookPreview` and `DocumentPages` correspond to notebook `Mount` through the initial height parameter.
`DocumentPages` corresponds to notebook `Measure` through its load and resize callbacks.
`NotebookPreview` corresponds to notebook `Unmount` through its departing-output height cache.
The model abstracts wrapper borders, actual pixel values, content bytes, browser scheduling, and interactions between outputs.

The workspace overrides correspond to `ResolveReleasePeers`.
The release smoke script validates a fresh resolution against real package metadata with strict peer validation.

`commitCommand` corresponds to `Commit` for an accepted command batch.
`dispatchWithReceiptEffect` corresponds to that action for an empty command batch.
`writeWithEffects` corresponds to `Commit` for the separate append batch.
`Commit` requires each requested event or effect batch and each required eligible header before it persists their accepted counts together.
It also persists a receipt for command batches.

`ReceiptMatchesCommit` compares receipts with command commit counts, including empty commands.
`EffectsCommitWithEvents` compares committed effects with requested effects. It does not compare effect rows with event rows.
`HeadersCommitWithEvents` compares committed eligible headers with required eligible headers.
`EventsCommitWithBatch` compares committed events with accepted event batches.

`stampCaptureHeader` corresponds to `StageHeader`, and `enqueue` corresponds to `StageEffect`.
`notifyAvailable` corresponds to `PublishEffect` for a newly committed outbox batch.
The model does not represent individual cancellation status changes.
The `signalCancellations` implementation control verifies publication after those changes commit.

`captureOnce` corresponds to `Capture`.
`migrationManifest` corresponds to `AssignUpstream`.
`guardQuestionnaireTransitions` corresponds to `Answer`, and `QuestionnaireService` corresponds to `Cancel`.
The pending guard in `Answer` rejects a request that cancellation already closed.
The pending guard in `Cancel` preserves an answer that committed first.

`startWithHandoffs` corresponds to `PrepareTurn` for an ordinary prompt.
That relation abstracts exact binding and byte-budget checks as eligibility booleans.
`rewriteTree` and `findTrackingViolations` correspond to `ImportRow`.
The models hide SQL locks, projection encoding, provider behavior, and byte content.
The authority branches preserve account decisions without proving cryptographic primitives.

#### Verification

The model is [.astack/models/UpstreamIntegration.tla](../../.astack/models/UpstreamIntegration.tla).
Its configuration is [.astack/models/UpstreamIntegration.cfg](../../.astack/models/UpstreamIntegration.cfg).
The [.astack/integration-controls.json](../../.astack/integration-controls.json) matrix links each criterion to real controls.

The migration control parses the registry and pins the installed files.
The selection control runs the tracking and rename gates.
The capture control runs provider batching, observes omitted wire output, and compares the original persisted output with captured source.
The commit controls exercise rollback, command ownership, provider batches, and cancellation after commit.
The questionnaire controls exercise per-caller cancellation and both terminal-state directions.

The fresh-context control compares the exact provider message with the shared brief and without earlier transcript content.
Existing account and budget controls cover the eligibility decisions that the context model abstracts.
Existing relay controls check exact account binding, claim fences, cursor order, restore lineage, and affected PostgreSQL roles.
The relay migration test compares the migrated table set and private-table RLS with the current schema.

The notebook branch is [.astack/models/IntegrationNotebookReserve.tla](../../.astack/models/IntegrationNotebookReserve.tla).
The marked [notebook reserve control](../../apps/web/src/components/files/NotebookPreview.browser.test.tsx) compares actual placeholder and mounted iframe heights.
The existing [attachment browser case](../../apps/web/src/components/files/AttachmentFilePreview.browser.test.tsx) checks scrolling, the final output, and reverse scrolling.
That case also retains its sixteen-frame limit.
These browser controls establish separate implementation evidence.

The negative control removes the capture-header guard from `Commit` and must violate `HeadersCommitWithEvents`.
The model does not establish code correspondence or all upstream behavior.
The independent branches do not establish cross-branch interleavings.
Bulk selected code and read-only dependency references carry selection relations only.
Native clients and external services need separate runtime verification.

### D5. Available simulators do not need a previous boot

The device hub's primary inventory excludes iOS simulators without usage timestamps.
DeviceHubOperations supplements that inventory from the existing serve-sim full catalog when iOS is available.
It retains primary descriptors, adds missing iOS simulators, and excludes other catalog platforms.
A failed full-catalog request returns a typed discovery failure.
DeviceService preserves its prior catalog and reports the failed host.
Discovery does not close a session or change its owner.

[criterion:INT-DEVICE-DISCOVERY] Successful discovery includes unused available iOS simulators and retains primary devices. A catalog failure preserves prior devices and reports failure.

`DeviceOperations.list` returns a typed Effect of the host catalog or DeviceOperationError.
The adapter parses vendor fields at the HTTP edge.
Its network reads introduce no device boot or session cancellation.
The existing Android path retains its command effect.
This operation uses Effect's existing sequencing and declares no new algebraic operator.

`Discover` models the primary catalog union with the full catalog's iOS subset when the host supports iOS.
`DiscoveryFailed` models the unchanged catalog with a failed phase.
`AvailableIosListed`, `HubEntriesRetained`, `OnlyAvailablePlatformsListed`, and `DiscoveryFailurePreservesCatalog` state those finite safety claims.
The branch assumes a coherent vendor snapshot and abstracts HTTP decoding failures as the failed phase.
It makes no claim about native UI behavior or the AgentDevice ownership lock.
The device adapter control exercises the real typed list interface.

### D6. Advertised tool schemas preserve explicit nullable values

Effect uses one direct null alternative to encode an optional property's omission.
A nullable value has a separate null alternative.
Compaction removes one omission alternative and retains explicit null, including after union flattening.
Required-property membership stays unchanged.

[criterion:INT-TOOL-SCHEMA] Advertised tool schemas preserve explicit null and required membership while removing omission markers and JSON-string fallbacks.

The pure `advertisedJsonSchema` transformation maps `Tool.Any` to its advertised input schema.
It declares no new composition operator or effects.
Equality compares accepted value alternatives and required membership.
The existing artifact carrier and inapplicable law statuses still apply.

`compact` corresponds to `RemoveOmission` and `CompactSchema`.
`SchemaNullPreserved`, `SchemaValuesPreserved`, and `SchemaRequiredPreserved` compare the resulting property with its input contract.
The branch represents optionality and nullability independently, including flat and nested nullable alternatives.
It hides JSON encoding, arbitrary recursive schemas, and decoder implementation.
The marked schema control compares the real advertised output and the decoder's nullable distinction.
The branch makes no claim about model behavior.

### D7. Review size uses complete counts from trusted code

The size workflow consumes every Git numstat record without buffering the complete output.
It waits for successful process completion before using the accumulated count.
Mixed changes exclude test lines, and changes with only test lines use their full count.
Process failure prevents label publication.

[criterion:INT-PR-SIZE] Size labels use complete diff counts and retain mixed and test-only classification. Failed or partial Git output cannot publish a label.

`sumNumstat` maps Git arguments to `Promise<number>` and rejects a failed process.
It reads repository data through a child process.
The pure `resolveSizeLabel` maps complete counts to a label name.
Label publication then writes GitHub metadata.
No new composition operator, functor, or monad is declared.

`ReadAll` and `ReadNonTest` represent incremental accumulation.
`FinishAll` and `FinishNonTest` require complete input before classification.
`FailSize` represents process rejection, and `PublishSize` represents the selected label.
The four size invariants compare prefixes, completion, failure, and the final result.
The branch abstracts parsed row contributions and does not establish Git correctness or operating-system memory bounds.
The marked control executes the embedded script with real subprocess output above the previous buffer limit.
It also checks mixed changes, test-only changes, empty output, and failed output before any label API call.

The `pull_request_target` job executes the base workflow and reads PR commits only as passive Git data.
It does not install or execute PR code.
A workflow repair in a PR takes effect only after the default branch receives it.
This trust boundary remains unchanged.

### D8. Upstream MCP onboarding uses the fork's existing authority

The existing Outside agents page owns setup guides, reachable addresses, grants, and revocation.
It also owns upstream app handoffs, rather than adding a second wizard.
Cloud apps receive an internet route. Local commands can use the selected environment's other routes.
A handoff copies its URL or message before opening the app.
It carries no pairing code or access token.

[criterion:INT-MCP-SETUP] App handoffs keep their selected environment. A failed clipboard write prevents the app from opening.

Account approval uses the existing Supabase account and relay DPoP authorization service.
The server sends an app sign-in to hosted consent only when the current connector owns its exact HTTPS issuer.
The link must remain active. Peer links keep the local pairing page.
Hosted consent requires an explicit access choice.

Every approval keeps the destination environment's scope limits and session-bound CSRF proof.
The local page remains available as the code fallback.
A failed request keeps account recovery.
When the environment address is known, it also keeps the code fallback.

[criterion:INT-MCP-APPROVAL] Hosted routing requires the current managed origin. Approval requires a matching environment, fresh session proof, and all granted scopes.

`mcpClientHandoff` maps a guide and MCP URL to a setup action or absence.
The guide's `handOff` handler adds clipboard and external app effects.
`ownsManagedOrigin` reads link state and the running connector's hostname.
`authorizationPage` validates the OAuth request and selects its consent page inside the OAuth service.
The HTTP handler decodes input and maps the resulting redirect or error.

`callConnectMcpApproval` maps an environment and approval call to an Effect with a typed unavailable error.
It authorizes that environment, signs the exact HTTP request, and decodes the response.

It renews a rejected credential through the existing authorization service.
Its result names the renewed destination.
A refused browser-session decision reloads consent under the current credential without another decision request.
The client clears its access choice and pairing text before the next user decision.
`approvingSession` and `approve` enforce the environment's grant limits.

These arrows add network, credential-store reads, and client state effects at existing service edges.
Their observable equality compares the selected destination, copied text, CSRF binding, granted scopes, metadata, and grant lifetime.
This change declares no custom composite, functor, or monad. Their laws remain not applicable.

`Route`, `Load`, `Choose`, `SwitchSession`, and `Approve` represent the consent protocol.
The model compares held scopes, selected environment, session epoch, and explicit choice before approval.
`Load` replaces the session-bound details and clears the choice after renewal.
Focused transport and browser controls exercise refusal, detail refresh, and a new explicit choice.
The model does not establish HTTP failure detection or eventual user approval.
`Begin`, `Copy`, and `Open` represent app setup. `SwitchEnvironment` cannot retarget a pending handoff.
The implementation controls exercise real OAuth HTTP routes, signed relay request fixtures, and browser interactions.
The model abstracts cryptographic proof validation and third-party app behavior.

### D9. Token exchange leaves replay state untouched

The token endpoint checks the DPoP proof and uses its key thumbprint for the issued credential.
The bootstrap credential has its own consumption and expiry rules.
Protected requests require a fresh proof and record its replay marker before they proceed.

[criterion:INT-DPOP-REPLAY] Token exchanges leave replay state untouched. Protected requests consume a valid proof before they proceed.

#### Formal claim

The model has two routes and one proof.
The proof can be valid or invalid, and a replay marker can already exist.
The exchange action preserves the marker count.
The protected action adds one marker only when the proof passes and has no marker.

#### Implementation correspondence

`checkRequestDpopProof` corresponds to `CheckProof`.
The token handler corresponds to `Exchange`.
`verifyRequestDpopProof` consumes the proof on the protected route.
The model abstracts signature validation and bootstrap credential availability.

#### Verification

[IntegrationDpop](../../.astack/models/IntegrationDpop.tla) runs in [UpstreamIntegration.cfg](../../.astack/models/UpstreamIntegration.cfg).
The [control matrix](../../.astack/integration-controls.json) links an HTTP exchange test.
The test checks acceptance, refusal, and the replay store writes.

### D10. Saved credentials keep their destination

The settings service clears a kept Simlock token when its gateway origin changes.
It also clears a kept text generator key when the endpoint or API kind changes.
Model discovery uses the same text generator rule for unsaved settings.
A newly entered credential can replace the cleared value.
An explicit secret reference in a device credential check requires settings and provider permission.

[criterion:INT-CREDENTIAL-DESTINATION] A changed endpoint cannot inherit a saved credential. An explicit device credential reference requires both grants.

#### Formal claim

The model has two endpoints and separate save, list, and probe operations.
It distinguishes a redaction marker, a saved reference, a new reference, an entered credential, and no credential.
The model hides reference resolution and HTTP status codes.

#### Category composition

`withoutRedirectedSettingsCredentials` maps saved and proposed settings to adjusted settings without effects.
The settings service persists that result inside its existing write lock.
`clientRpcRequiredScopes` maps a method and payload to the required scopes without effects.
The RPC service makes sure the scopes permit access before it resolves a reference or sends a request.
Equality compares the credential sent or stored, its destination, and refusal.
The contract adds no composition operator, functor, or monad.

#### Implementation correspondence

The saved settings check and model discovery map to `ResolveDestination`.
An explicitly named reference in a device identity check maps to the probe action.
Credential authority maps to `Authorize`.
The entered credential grant does not infer authority to resolve a named secret.

#### Verification

[IntegrationCredentialDestination](../../.astack/models/IntegrationCredentialDestination.tla) models the destination and scope rules.
The [control matrix](../../.astack/integration-controls.json) links model discovery, saved settings, and RPC tests.

### D11. Recover queued-input indexing and admit updates before switching

The migration loader uses a guarded index build if migration 90 is pending.
Migration 96 replaces the original index on an installed database.
The read predicate matches the guarded index and legacy rows remain stored.
The installed migration source and ledger entry keep their identity.

[criterion:INT-QUEUED-INDEX-REPAIR] The index repair preserves existing rows and returns only valid queued input.

Ordinary CLI updates use the same staged database preflight as the background service update.
Only a ready reply for the target version and launcher protocol permits a switch.
An older runtime can use its own pre-upgrade database backup if it rejects the current database.

[criterion:INT-CLI-UPDATE-PREFLIGHT] The installed launcher keeps its target until the staged runtime confirms database compatibility.

The Windows uninstaller reports scheduled cleanup after the detached shell starts.

[criterion:INT-UNINSTALL-SPAWN] Failure to start the cleanup shell becomes an uninstall error.

#### Formal claim

Two index states can require repair. One lacks an index and the other has the original index.
The model admits five bounded payload identities and an exact queued input read.
The update branch has one staged runtime and three preflight replies.
The model treats loss of the preflight process as an unavailable reply.
The uninstall branch has one detached shell and a spawn or error result.

#### Category composition

`runMigrations` maps the recorded migration history to an extended history inside the migration transaction.
`runStagedServicePreflight` maps a staged runtime and database path to readiness or a typed failure.
The update pipeline sequences that process and read-only database check before `repointLauncher`.
Equality compares the retained history, rows, query result, and launcher target.
The contract adds no composition operator, functor, or monad.

#### Implementation correspondence

`runMigrations` and the migration 96 effect map to `RepairIndex`.
The indexed read maps to `ReadQueuedInput`.
`runStagedServicePreflight` maps to `CheckStagedRuntime`.
`repointLauncher` maps to `PublishLauncher`.
`awaitDetachedSpawn` allows `ReportUninstallScheduled` when the shell starts.
The model abstracts SQLite transactions and subprocess execution.

#### Verification

[IntegrationRuntimeRecovery](../../.astack/models/IntegrationRuntimeRecovery.tla) models both paths.
The [control matrix](../../.astack/integration-controls.json) links migration and CLI tests.

### D12. Enforce authority at each execution boundary

MCP HTTP admits the request origin before authentication and CORS.
An originless client still needs authentication.
An admitted browser preflight receives headers without running authentication.
An unsettled launch retry retains its project and workspace and uses the current mode ceiling.
A settled receipt can return the accepted result without dispatching again.

[criterion:INT-MCP-ORIGIN] A refused browser origin receives no CORS headers and does not reach authentication.

[criterion:INT-MCP-LAUNCH-RETRY] A launch retry keeps its accepted workspace identity and obeys the current mode ceiling.

Devin plan approval uses the answerable permission options.
Cursor only loads project settings in unrestricted full access.
Fx applies the native mode required by the runtime policy.
Claude investigation reads user settings.
OpenCode native slash commands preserve arguments and file parts.

[criterion:INT-PROVIDER-APPROVAL] An approval can select only an available allowed option. Project settings require the applicable runtime policy.

Stopping an ACP runtime cancels the active MCP response readers that it owns.
Both SSE and JSON release the reader when its consumer stops.

[criterion:INT-MCP-STOP] An interrupted response releases its body. Only its runtime can stop it.

When SQLite locks a settlement write, the worker parks the settlement under the existing claim.
The worker can admit other work between scheduled attempts.
Recovering a settlement does not repeat the provider start.

[criterion:INT-EFFECT-SETTLEMENT] Recovering a locked settlement retains the claim and the outcome of the executed work.

#### Formal claim

The branches model five origins, two response owners, and two transport formats.
Retry inputs carry three identity or policy facts and one receipt flag.
Provider approval uses four bounded native options and one setting-source flag.
The settlement branch uses one claim, one execution result, and one lock flag.

#### Category composition

The transport checks origin before the authentication effect.
Launch retry reads the accepted identity and current policy before the command dispatch effect.
The provider adapter maps an advertised permission request to an allowed option or cancellation.
The MCP response stream scopes the reader to the call.
The effect worker retains the settlement decision across database writes.
Equality compares admission, selected option, reader ownership, and the persisted result.
The contract adds no composition operator, functor, or monad.

#### Implementation correspondence

`layerMcpOrigin` maps to `AdmitOrigin`.
`launch` maps to `RetryLaunch`.
`selectPermissionOption` maps to `SelectApproval`.
`cursorAllowsProjectSettings` maps to `LoadWorkspaceSettings`.
`responsePayloads` scopes the reader for `StopResponse`.
`settleClaim` maps to `WriteSettlement`.

#### Verification

[IntegrationDeferredBoundaries](../../.astack/models/IntegrationDeferredBoundaries.tla) models the owner and admission rules.
The [control matrix](../../.astack/integration-controls.json) links runtime and transport regression tests.
The model does not establish CORS parsing, readiness timing, or provider protocol translation.

### D13. Recover the work that still belongs to a user

Exhausted provider starts settle only the current starting attempt that the request owns.
A start with an unknown or accepted result allows only a settlement retry.
Each effect worker admits at most 64 active or parked claims.

[criterion:INT-START-ATTEMPT] A failed start cannot settle a replacement attempt or resubmit a started turn.

ACP edit recovery prepares the new native session with conversation text retained by CoCode.
The fresh-context boundary excludes earlier history.
Antigravity child work uses the native session recorded for its attempt when that identity is available.

[criterion:INT-RETAINED-HISTORY] A replaced provider session receives eligible retained context without replaying removed or fresh-excluded history.

Web and mobile restore files from unanswered cancelled or expired questions before they prune the old question draft.
Web also restores locally saved image data.
An answered question keeps its normal cleanup path.

[criterion:INT-QUESTION-ATTACHMENTS] Cancelling or expiring a question transfers its files before it removes their former draft.

Threads and coordinators process their own reactions in order.
Another key can proceed while a locked key waits.
Each reactive scope admits bounded work and waits when it has no free slot.

[criterion:INT-KEYED-REACTIONS] Thread and coordinator reactions retain per-key order and bounded admission.

#### Formal claim

The model uses two attempt identities, two native sessions, and one example question attachment.
Attempt and session states represent recorded ownership.
The question state compares transfer and pruning order.
The reaction state uses three jobs across two keys and a capacity of two.

#### Category composition

The effect worker passes the target attempt to the existing start service.
The start service applies its ownership guard before it writes terminal state.
The turn start service builds a retained handoff before it invokes the replacement session.
Question resolution transfers draft ownership before it releases unused attachments.
Equality compares attempt identity, retained history membership, and attachment ownership.
The contract adds no composition operator, functor, or monad.

#### Implementation correspondence

Provider start settlement maps to `SettleStartFailure`.
Provider handoff maps to `ReplayRetainedHistory`.
Returning an unanswered question draft maps to `RestoreQuestionAttachment`.
Pruning the source draft maps to `PruneQuestionAttachment`.
The bounded keyed runner maps to `AdmitKeyedJob` and `FinishKeyedJob`.

#### Verification

[IntegrationRetainedWork](../../.astack/models/IntegrationRetainedWork.tla) models ownership at those transitions.
The [control matrix](../../.astack/integration-controls.json) links provider replay, attempt, and both client tests.

### D14. Each product action retains its approved identity

A per-file pull request read keeps its environment, host, review revision, and file.
The paired host head checks reject a source change during the read.
The result has a two MiB limit and goes to its own file cache.

[criterion:INT-PULL-REQUEST-FILE] An on-demand file patch comes from its expected review revision and fits the response limit.

Resume uses recorded provider acceptance and native session identity.
The provider start service can resubmit an unsent prompt.
An unknown send result permits only the matching native session to resume.
A missing Claude conversation invalidates the failed session load.
The next ordinary prompt can carry files from a refused prompt on the same provider.
A file reserved by an accepted or uncertain attempt stays with that attempt.

[criterion:INT-NATIVE-RESUME] An unknown start does not resubmit a prompt. It resumes only the matching native session.

Stock theme adoption records an explicit choice.
Clearing the environment preference restores theme inheritance.
Imported seeds initialize the palette and preserve explicit roles and variants.

[criterion:INT-THEME-SELECTION] Choosing the stock palette keeps an explicit setting distinct from inheritance.

#### Formal claim

The model uses two review heads, three acceptance outcomes, two session-match states, and three theme preferences.
It abstracts the network, the provider protocol, and palette generation.

#### Category composition

The file diff service compares the review head before and after the host read.
The provider start service maps acceptance evidence to a native resume, prompt replay, handoff, or refusal.
The theme service maps the explicit stock or inherited choice to the saved preference.
Equality compares the file cache identity, provider start disposition, and theme preference.
The contract adds no composition operator, functor, or monad.

#### Implementation correspondence

The pull request file read maps to `ServeFilePatch`.
The manual continuation decision maps to `ResumeStoppedTurn`.
The refused attachment selection maps to `CarryRefusedAttachment`.
The explicit stock setting and clear command map to `SetThemePreference`.

#### Verification

[IntegrationDeferredProducts](../../.astack/models/IntegrationDeferredProducts.tla) models the identity rules.
The [control matrix](../../.astack/integration-controls.json) links the provider, review, and palette tests.

### D15. Retain files until the last reference ends

A queued edit records file cleanup with its committed edit.
A live descendant keeps ownership of inherited files even after deletion of earlier owners.
A message, an answer or a launch that names a file of another thread gets its own copy of that file.
The messages, answers, tool results, MCP App documents and pending guest messages of all threads decide who holds a file.
The file ID does not decide it, because long thread IDs share its prefix.
The same rule holds for a saved browser screenshot, which the tool result of its agent names by its file name.
A reply only shows the screenshot, so it does not keep the file.
When no other record holds the screenshot, a removal also takes it out of the replies and tool rows of all other threads.
Both changes are in one commit.
The right `orchestration:operate` covers each thread of the environment, so the rewrite needs no other right.
An ID in a tool result does not prove ownership.
A removal deletes such a file only when the server made it for that thread or for its fork source.
For a provider subagent, a file of its parent thread also counts.
A cleanup takes an ID only in its stored spelling, and it never takes the ID of a pending upload.
Only the deletion of a thread still finds the pages, recordings and app documents of that thread by the file ID.
Cleanup keeps a file while another live thread or a live fork shows it, also when both threads held it before this rule.
An attachment lock protects both admission of a new reference and cleanup of the same file.
A receipt replay adds no reference.

[criterion:INT-ATTACHMENT-LIFETIME] Cleanup preserves files in live projections and files reserved for an accepted command.

Cursor resumes a saved checkpoint through the provider SDK.
It resends the original prompt only when the SDK proves the stopped prompt was dropped.

[criterion:INT-CURSOR-CHECKPOINT] A native Cursor resume requires a checkpoint. Replay requires evidence of a dropped prompt.

#### Formal claim

The model has one file, an original thread, two descendant threads, one concurrent sender, and three checkpoint outcomes.
One reservation models exclusive access during verification and publication.

#### Category composition

A command acquires its attachment locks before verifying storage and publishing the reference.
The cleanup effect acquires the same locks before reading live owners and removing files.
The provider adapter maps checkpoint evidence to SDK resume, original prompt replay, or refusal.
These operations use the existing Effect composition. Equality compares file IDs and provider conversation IDs.

#### Implementation correspondence

The locked admission maps to `ReserveAttachment` and `CommitAttachment`.
The projection owner lookup and cleanup map to `RemoveAttachment`.
The Cursor adapter start maps to `RunCursorResume`.

#### Verification

[IntegrationDeferredProducts](../../.astack/models/IntegrationDeferredProducts.tla) states both invariants.
The [control matrix](../../.astack/integration-controls.json) links the concurrent command, descendant, and provider tests.

### D16. Keep appearance assets and Claude routing within their scope

An uploaded wallpaper uses its authenticated owner and asset ID.
A published wallpaper uses its selected theme revision.
The client applies a response only when it still matches the selected environment and theme.
A saved custom theme takes precedence over a published theme with the same ID.

[criterion:INT-WALLPAPER-IDENTITY] An image can display only for its selected owner or revision and current client selection.

Claude text generation accepts routing and limit settings from the selected provider instance.
The request keeps CoCode's tool and hook policy.
Routing environment values use a scoped private file.

[criterion:INT-CLAUDE-TEXT-ROUTING] A provider instance supplies routing settings without granting text generation extra tools.

#### Formal claim

The model uses one selected wallpaper, three identity comparisons, and the presence of routing and tool settings.
It abstracts credential values, image decoding, storage quotas, and retry delay.

#### Category composition

The HTTP handler checks the environment grant before it reads the identified file.
The client checks the same selection before it displays the response.
The Claude request projects eligible instance fields into the existing settings type.
Equality compares the asset identity and instance selection.
The contract uses existing Effect sequencing.

#### Implementation correspondence

The wallpaper store and published theme service map to `ReadWallpaper`.
The client display maps to `ShowWallpaper`.
The Claude subprocess settings map to `ApplyRouting`.

#### Verification

[IntegrationDeferredProducts](../../.astack/models/IntegrationDeferredProducts.tla) models the two checks.
The [control matrix](../../.astack/integration-controls.json) links the authenticated HTTP, browser, and provider tests.

### D17. Keep the first complete version during concurrent installs

An installer validates its extracted runtime before publication.
Each installer stages the runtime beside its final version directory.
The first completed move wins.
The other installer can use that validated runtime.
A lock protects replacement of an incomplete prior installation.

[criterion:INT-INSTALL-PUBLICATION] Concurrent publication retains the first complete version.

#### Formal claim

Two installers can stage one version.
The model treats filesystem publication as one operation.
It abstracts downloads and recovery of incomplete versions.

#### Category composition

Archive validation supplies a staged runtime to publication.
Publication supplies the final version path to link setup.
Equality compares versions and the publisher of the complete runtime.
The contract uses shell sequencing with no new composition operator.

#### Implementation correspondence

Staging maps to `StageRuntime`.
Moving the staged runtime to the versions directory maps to `PublishRuntime`.

#### Verification

[IntegrationDeferredProducts](../../.astack/models/IntegrationDeferredProducts.tla) retains the first publisher.
The [control matrix](../../.astack/integration-controls.json) links the two-installer test.

### D18. Bound reads without discarding their evidence

A transcript certificate uses the stored messages and owning project.
A recovered import can repair runtime metadata.
The count reports only newly created threads.

[criterion:INT-TRANSCRIPT-CERTIFICATION] The source transcript is marked complete only when its owning thread retains its messages.

Browser watches belong to a Chromium document.
A title update uses the current navigation and load result.

[criterion:INT-CURRENT-BROWSER-TITLE] An earlier load cannot publish a stale success title over the current page state.

Bounded timeline and summary reads keep live work and requested history.
Message ordinal lookups use the decoded message IDs.
The work output classification is derived from its existing payload and maintained by SQLite.
The bounded thread snapshot also reports stored conversation eligibility for compaction.

[criterion:INT-BOUNDED-PROJECTION-READS] The selected read preserves matching items, counts, and live work.

Branch totals reuse a complete set of untracked roots from Git status.
A partial status retains the separate scan.

[criterion:INT-GIT-ROOT-EVIDENCE] An empty complete status is sufficient to skip the separate scan.

Claude uses reported native model routes only for a matching provider instance and launch configuration.

[criterion:INT-CLAUDE-REPORTED-ROUTE] A reported route stays bound to the effective settings that produced it.

#### Formal claim

The model checks one candidate for each read through finite presence and identity states.
SQL plans and measured performance belong to the linked execution controls.

#### Category composition

The importer compares retained history before it records the input source.
The browser compares navigation identity before publication.
The projection service reads the requested window and retained live items.
The Git and provider adapters apply current evidence before selecting a shortcut or route.
These operations use existing Effect sequencing.
Equality compares message content, revisions, root sets, and provider settings.

#### Implementation correspondence

The importer maps to `CertifyImport`.
The browser load report maps to `PublishTitle`.
Timeline pages map to `ReadProjection`.
Branch totals map to `SkipUntrackedScan`.
The Claude route selection maps to `UseReportedRoute`.

#### Verification

[IntegrationDeferredReads](../../.astack/models/IntegrationDeferredReads.tla) records the evidence invariants.
The [control matrix](../../.astack/integration-controls.json) links the importer, Chromium, projection, Git, and provider tests.

### D19. Scope delivery to its current owner

An automatic pairing code binds the peer-link purpose and selected access.
It is usable once and lives in the issuing environment's process.
Users can still paste an ordinary pairing code.

[criterion:INT-PEER-LINK-CODE] A request spends an automatic code only for peer linking at its chosen access.

A draft and queued message can hold the same environment attachment transfer.
The remaining holder keeps an in-flight upload when another holder leaves.

[criterion:INT-ATTACHMENT-UPLOADS] Removing one holder leaves the shared transfer active for other holders.

Mobile claim ownership uses the environment and thread.
A blocked thread leaves independent threads free to send.
A replacement worker waits for the old claim's cancellation.

[criterion:INT-MOBILE-OUTBOX-CLAIMS] A thread holds at most one send claim across worker replacement.

The Cursor SDK keeps its Resume action with its analytics dispatcher disabled.
The tracking test calls the installed SDK against a loopback backend.

#### Formal claim

The delivery model covers one pairing code, two holders of an upload, and two independently scoped claims.

#### Category composition

The pairing store checks identity before consuming the code.
The transfer registry applies holder changes to one upload state.
The outbox acquires each thread's claim before it prepares the send.
Equality compares the purpose and access level, upload key, and scoped thread.
The contract uses existing sequencing and declares no new operator.

#### Implementation correspondence

Pairing grant consumption maps to `ConsumePeerCode`.
The upload registry release maps to `ReleaseTransfer`.
The outbox worker's claim maps to `ClaimThread`.

#### Verification

[IntegrationDeferredDelivery](../../.astack/models/IntegrationDeferredDelivery.tla) models those transitions.
The [control matrix](../../.astack/integration-controls.json) links the platform, provider, and scope tests.

### D20. Apply recovery to the intended record

Migration 100 restores legacy model option arrays affected by the SQLite engine.
It keeps migration 026's file and installed identity.
Fresh upgrades repair the output of 026 within its transaction.
Imported transcripts count retained records against their parser budget.

[criterion:INT-LEGACY-MODEL-OPTIONS] Repair recognizes the encoded array and preserves unrelated values.

A provider retry keeps its original time limit.
A user Stop retains its outcome.
A fresh startup retry uses a new native identity after it closes the failed startup.

[criterion:INT-PROVIDER-RETRY-RESULT] An expired retry cannot overwrite an earlier user Stop.

A question answer keeps the selected annotation and environment file identity.
Paste order follows the captured input order.
A stale editor keeps a finalized stash image.

[criterion:INT-SCOPED-ANSWER-CONTEXT] An accepted answer retains the chosen environment and annotation text.

Reply labels keep complete Unicode characters.
A horizontal rule keeps its blank line.
A streamed reply keeps one Markdown document when its heading anchors depend on that document.

[criterion:INT-MARKUP-BOUNDARIES] Serialization preserves character, rule, and heading boundaries.

#### Formal claim

The model uses one option value, retry outcome, answer and markup boundary.
It abstracts selected syntax and provider timing.

#### Category composition

Migration repair maps valid encoded option arrays to their canonical type.
Retry settlement combines elapsed time and the recorded Stop.
The composer maps scoped input to the serialized answer.
The editor preserves source offsets and document-scope headings.
Equality compares options, outcomes, attachment destinations, and source boundaries.

#### Implementation correspondence

Option repair maps to `RepairLegacyOptions`.
Retry deadline settlement maps to `SettleRetryDeadline`.
Question serialization maps to `SendScopedAnswer`.
Streamed Markdown splitting and editor serialization map to `RenderMarkup`.

#### Verification

[IntegrationPromptAndRecovery](../../.astack/models/IntegrationPromptAndRecovery.tla) records those invariants.
The [control matrix](../../.astack/integration-controls.json) links migration, provider, and client tests.

### D21. Keep the owner of each service operation

MCP tool discovery uses the invocation's thread identity and grants.
The schema sent to Gemini changes enum advertising.
The checked handler decodes the original contract.
The built-in scratch workspace has a reserved path.

[criterion:INT-MCP-THREAD-DISCOVERY] Discovery requires the same caller identity as the tool.
[criterion:INT-MCP-SCHEMA-PROFILES] The client profile preserves the original wire validation.
[criterion:INT-MCP-RESERVED-PROJECT] The service protects the reserved project before deletion.

Task views redact webhook credentials and keep exact project and task filters.
Registrations sign the admitted callback set.
List tools clamp positive limits to their page caps.

[criterion:INT-MCP-TASK-VIEWS] A view stays within scope and never exposes a webhook URL.
[criterion:INT-MCP-REGISTERED-CALLBACKS] Authorization uses a registered redirect.
[criterion:INT-MCP-LIST-LIMITS] List sizes never exceed their positive request or the tool's cap.

Device captures use the existing thread capability and exact session.
The capture includes a complete framed image.
Android native builds select an existing SDK root.

[criterion:INT-REMOTE-DEVICE-SCREENSHOT] Only a complete frame from an authorized device session is published.
[criterion:INT-ANDROID-SDK-SELECTION] A selected SDK provides executable platform tools.

Claude workspace updates use the requested directory and its latest provider revision.
A committed rename checks the current title, provider instance, and native session before it runs.
The next turn reconciles a title when the live process was lost.

[criterion:INT-PROVIDER-WORKSPACE-SKILLS] A skill reply belongs to its current workspace revision.
[criterion:INT-PROVIDER-CURRENT-TITLE] A rename applies to the matching live native thread.

Worktree recovery completes initialized blank submodules after another clone fails.
An existing owned checkout keeps its index and files.
The caller still receives the original clone failure.

[criterion:INT-GIT-OWNED-SUBMODULES] Recovery may complete a blank clone and preserves an owned checkout.

#### Formal claim

The model checks scope, callback and page bounds, provider revision and native session identity, and ownership of Git checkouts.
It covers one operation in one environment.

#### Category composition

An authenticated caller and scoped resource determine whether a checked effect may run.
List arguments compose with their cap after decoding.
Provider results compose with the current workspace revision or live session.
Git recovery applies to the blank ownership state.
Equality observes scope, file identity, page size, workspace revision, and destination session.

#### Implementation correspondence

The [service integration model](../../.astack/models/IntegrationDeferredServices.tla) names the operations.
The [control matrix](../../.astack/integration-controls.json) links the code's checked examples.

### D22. Apply deferred operations to the current owner

Run effects and delegated waits keep their attempt, provider process, and thread ownership.
Git restores apply to child checkpoints explicitly. Sparse setup can read a tracked manifest outside the checkout.
Pull request edits separate the visible pending state from the saved host answer.
Remote access still uses the issued environment and its authenticated address.
The native viewer accepts presentation callbacks only for its current revision.
A one-time scheduled task retires after its own provider run completes.
A Pi handoff keeps the last confirmed native file.
Linux builds use strong ELF requirements to select the Debian glibc floor.

[criterion:INT-RUN-PROCESS-OWNERSHIP] A provider process may settle its own attempt. A handoff preserves the run and Stop authority.
[criterion:INT-DELEGATED-RUN-WAIT] A delegated follow-up waits for its own actionable background work.
[criterion:INT-CHILD-CHECKPOINT-OWNERSHIP] A submodule restore requires its own checkpoint. Ordinary Git status and review reads preserve that scope.
[criterion:INT-PR-EDIT-SETTLEMENT] An optimistic pull request edit holds server state separately and hides a refused edit after settlement.
[criterion:INT-REMOTE-ENVIRONMENT-BINDING] A fallback address can forward a request only through the same granted environment.
[criterion:INT-DESKTOP-PREVIEW-CLOSE] Closing a browser preview waits for its unload signal or its bounded fallback.
[criterion:INT-NATIVE-VIEWER-REVISION] Only the current native viewer accepts its callback. A finished viewer can reopen.
[criterion:INT-LOCAL-USAGE-IDENTITY] Local transcript usage deduplicates repeated records and reads of one physical directory.
[criterion:INT-CLIENT-DRAFT-SELECTION] A draft retains its supported user choice when the environment changes.
[criterion:INT-CLIENT-FILE-IDENTITY] A valid worktree file wins over a project fallback for the same link.
[criterion:INT-SCHEDULED-COMPLETION] A spent one-time schedule retires only when the matching run completes.
[criterion:INT-PI-CONFIRMED-SESSION] A Pi continuation records a replacement session file only after confirmation from its current process.
[criterion:INT-SPARSE-GITLINK-IDENTITY] A requested sparse submodule uses a matching tracked Git link and the committed manifest when needed.
[criterion:INT-LINUX-GLIBC-COMPATIBILITY] Linux package validation uses strong glibc requirements. Weak requirements do not raise the floor.

#### Formal claim

The model checks identity, selected state, and terminal conditions before each effect.
It models one operation at a time.
Interrupted operations can preserve their last confirmed state.

#### Category composition

A persisted identity and its current owner determine an effect's destination.
An optimistic view composes with the saved host result until its write settles.
Git restore composes an installed checkpoint with the exact child repository.
Package metadata uses the maximum strong requirement.
Equality observes the environment, session, checkpoint, host result, and package floor.

#### Implementation correspondence

The [client and worktree model](../../.astack/models/IntegrationDeferredClientWork.tla) names the actions.
The [control matrix](../../.astack/integration-controls.json) links the checked examples.

### D23. Match runtime effects to the current input

Linux process launch enters the working directory in the child or a launch worker.
Windows workers serialize native starts across pools.
The release workflow checks the signed archive for the architecture in the publication plan.

[criterion:INT-NATIVE-CWD-ISOLATION] Working directory checks can proceed off the caller thread.
[criterion:INT-WINDOWS-NATIVE-PIPE-OWNERSHIP] Concurrent worker pools cannot share one start's native pipes.
[criterion:INT-UPDATE-MANIFEST-ARCHIVE] Updater metadata describes the published signed archive.

Codex MCP forms keep the thread owner and the current user decision.
Grok steering records whether native delivery failed or its outcome is unknown.
Grok finishes the foreground turn while the owned shell continues.
OpenCode records and releases explicit waits for owned background shells.
Claude sends Monitor lines to the child and routes later completion and schedule events separately.

[criterion:INT-CODEX-ELICITATION-OWNER] The accepted form uses the current thread's explicit choice.
[criterion:INT-NATIVE-STEERING-ACK] Unknown delivery cannot start a duplicate send.
[criterion:INT-GROK-FOREGROUND-BOUNDARY] Background work can continue after the foreground ends.
[criterion:INT-OPENCODE-SCOPED-WAIT] An explicit wait covers owned running work.
[criterion:INT-CLAUDE-MONITOR-BOUNDARY] A Monitor line cannot trigger delivery to the parent.

Checkpoints reuse Git blobs only if the file and its conversion rules still match after staging.
The command output reader checks the legacy writer and record shape before decoding it.
Terminal redraw tracks display columns and UTF-16 storage separately.

[criterion:INT-CHECKPOINT-BLOB-EVIDENCE] A checkpoint describes the latest recorded file state.
[criterion:INT-OUTPUT-LEGACY-SOURCE] Literal command output survives live delivery and replay.
[criterion:INT-OUTPUT-UNICODE-CELL] An overwrite covers both columns of a wide character.

The mobile client separates notification readiness from background activity registration.
The native token and current permission feed device registration.
The relay reports the resulting delivery state without reading the token into the response.
Idle branch discovery bounds each sweep. Direct refresh remains immediate.

[criterion:INT-DEVICE-PUSH-READINESS] Notifications require permission and an accepted push token.
[criterion:INT-IDLE-PULL-REQUEST-SWEEP] A sweep checks up to four due branches and keeps the latest ownership.

The [runtime model](../../.astack/models/IntegrationDeferredRuntime.tla) describes these transitions.
The [controls](../../.astack/integration-controls.json) link them to implementation fixtures.

### D24. Bind supplemental nightly effects to their source

An environment identifies its owned relay process by birth record.
SSH uses the current boot owner and preserves a validated newer archive.
Issue reads keep the bound host, port, repository and environment.
Thread reads use the selected environment's existing permission.

[criterion:INT-RELAY-ORPHAN-BIRTH] Recovery can stop only the recorded relay child.
[criterion:INT-SSH-RUNNING-OWNER] A lower version cannot replace a newer live archive.
[criterion:INT-BOUND-NIGHTLY-ISSUE-READ] A read uses the bound environment and source authority.
An update-ordered page selects the newest eligible issues. The candidate read includes each issue at the cutoff. The issue number breaks ties between equal update times.

Thread launch applies the selected project's workspace default to omitted input.
Explicit branch ownership is checked before admission and by Git while creating the branch.
Git status keeps the detailed subscriber's current totals.
The delegation service returns the admitted child handle when its wait ends.

[criterion:INT-WORKTREE-PLACEMENT-OWNER] The requested strategy and branch determine placement.
[criterion:INT-GIT-DETAILED-STATUS] A detailed reply contains current totals.
[criterion:INT-DELEGATE-BOUNDED-HANDLE] A completed or expired wait keeps one accepted child.

One-time codes accept display separators before matching the issued value.
The launcher's child owns its shutdown deadline.
CLI hints preserve the selected home.
Doctor compares the current records before removing an older database.

[criterion:INT-ONE-TIME-PAIRING-FORMAT] Grouped codes retain the same grant and scope.
[criterion:INT-CLI-OWNED-SHUTDOWN] Forced shutdown only follows a signal to the owned child.
[criterion:INT-CLI-HINT-ENVIRONMENT] A suggested command uses the requested home.
[criterion:INT-VERIFIED-LEGACY-BACKUP] Every active record survives an offered deletion.

The Issues route listens for its own keyboard command.
A retained element rectangle requires the same viewport.
Access settings refresh WSL when mounted, while Search uses its freshness window.
Android detection selects a directory that contains the SDK tools.

[criterion:INT-ISSUES-PANEL-SHORTCUT] The active Issues route owns its shortcut.
[criterion:INT-ANDROID-SDK-ROOT] The selected root contains the SDK tools.
[criterion:INT-NATIVE-PREVIEW-RECT] A fallback rectangle belongs to the retained viewport.
[criterion:INT-WSL-ACCESS-FRESHNESS] Access visits revalidate the available distributions.

A successful mid-turn delivery appears in the thread and uses a durable citation identity.
The MCP reader keeps its cancellation lifecycle and parses each chunk with a bounded overlap.
Document, provider and suspended link effects retain their exact content and owner.

[criterion:INT-DELIVERED-MIDTURN-MESSAGE] Only completed valid results appear as delivered Markdown.
[criterion:INT-CHUNKED-MCP-READER] Only new input and the separator overlap are scanned.
[criterion:INT-NATIVE-ADMITTED-CONTENT] Extracted and delivered content uses the admitted source.
[criterion:INT-DECLINED-LINK-OWNER] Closing a thread dismisses its waiting card without a wake.

The [supplemental model](../../.astack/models/IntegrationNightlySupplement.tla) checks these boundaries.
The [test controls](../../.astack/integration-controls.json) bind selected concrete cases.

### D25. Preserve ownership at native and viewport boundaries

Thread find paints the current and nearby matches. The counter retains all matches.
Pi uses the stored session with the matching historical boundary.
Cursor uses its current stored agent and the matching checkpoint.

[criterion:INT-THREAD-FIND-WINDOW] Render work follows the viewport and current match.
[criterion:INT-PI-NATIVE-HISTORY] A fork uses the proven historical store.
[criterion:INT-CURSOR-NATIVE-HISTORY] Rewind uses the exact native checkpoint.

The workspace watcher starts away from the JavaScript thread.
A full disk pauses the claimed service before a new start.
Sharing settings select an enabled WSL backend.
Dev Serve clears a root only when the current target still belongs to the acquired route.

[criterion:INT-SEARCH-WATCH-INDEPENDENCE] Other workspaces can search during watcher startup.
[criterion:INT-SERVICE-DISK-ADMISSION] The owner resumes after storage recovery.
[criterion:INT-WSL-BACKEND-CHOICE] The backend follows current availability.
[criterion:INT-DEV-SERVE-OWNER] Cleanup uses the acquired route's exact target.

Guest uploads keep their own copy and may derive text before the message is admitted.
The mobile composer exposes the next-send compaction choice for eligible ordinary sends.
A file preview keeps absolute selection offsets through virtualization.
A diff occurrence has one fold identity and retains its original file path.

[criterion:INT-GUEST-DOCUMENT-OWNERSHIP] Pre-admission cancellation cleans both files.
[criterion:INT-MOBILE-OSC-COMPACT] Queued and ordinary composer states keep their existing actions.
[criterion:INT-PREVIEW-SELECTION-OFFSETS] Copy preserves source offsets and line endings.
[criterion:INT-DIFF-BLOCK-IDENTITY] Folding one occurrence leaves the others open.

The [quality model](../../.astack/models/IntegrationDeferredQuality.tla) checks these boundaries.
The [test controls](../../.astack/integration-controls.json) bind the concrete cases.

### D26. Preserve the current destination and the result of admitted work

The POSIX installer publishes an absolute command and can recognize a legacy owned symlink.
Routine copies keep their completion icon and error path.
The mobile composer and list derive status, permissions and Undo from the same scoped thread.

An explicit model selection takes precedence over a seed.
Matching traits belong to the provider instance and model that supplied them.
Composer uploads use a current snapshot. The message retains its media during projection.

Prose after a list gets the Markdown separator.
A Linear reference retains the one issue read that verified its workspace.
A failed usage read can keep the earlier same-login value and timestamp.

[criterion:INT-COMPAT-POSIX-LAUNCHER] An owned or empty command slot can launch the exact absolute executable.
[criterion:INT-COMPAT-SHELL-PUBLICATION] The shell test observes publication before asserting the new PATH.
[criterion:INT-COMPAT-FEEDBACK] A copy retains its completion signal and a failure retains its explanation.
[criterion:INT-COMPAT-QUESTION-STOP] An interruptible scoped run keeps its permitted Stop action while the card expands.
[criterion:INT-COMPAT-THREAD-SYNC] The header and inspector derive the status from the same scoped thread snapshot.
[criterion:INT-COMPAT-UNDO-CLAIM] A denied operation preserves the exact previous Undo claim.
[criterion:INT-COMPAT-ROW-LABEL] A spoken row label uses the thread's own status and time display.
[criterion:INT-COMPAT-DRAFT-DESTINATION] A moved draft without an explicit pick uses the destination default.
[criterion:INT-COMPAT-SETTINGS-TRAITS] A settings pick keeps options only with their exact model and provider instance.
[criterion:INT-COMPAT-COMPOSER-TRAITS] A started thread uses the saved model unless a current explicit choice supersedes it.
[criterion:INT-COMPAT-UPLOAD-OWNERSHIP] A stale upload can refresh without submitting against a replaced draft.
[criterion:INT-COMPAT-MEDIA-PROJECTION] The stored message replaces the pending anchor without dropping its local preview.
[criterion:INT-COMPAT-COMPOSER-LIST] The Markdown separator keeps prose outside the list and preserves explicit empty paragraphs.
[criterion:INT-COMPAT-LINEAR-READ] A verified Linear link returns its admitted read under the same invocation.
[criterion:INT-COMPAT-LIST-TRANSITION] An old slide completion cannot change a recycled list row.
[criterion:INT-COMPAT-STORED-USAGE] A refused usage read reuses an earlier value only after exact identity matches.

The [compatibility model](../../.astack/models/IntegrationCompatibility.tla) checks these boundaries.
The [test controls](../../.astack/integration-controls.json) bind the concrete cases.

### D27. Preserve local identities and operate on admitted work

Issue listing uses the account only for personal filters.
Provider startup waits for server readiness. Worktree preparation uses one command reservation and its stored run.
Local usage retention applies the current policy to cached history.

The mobile composer keeps its editor and shell controls when revealing the model toolbar.
The feed displays admitted work. The header reports reconnect attempts and the offline action stays accessible.
The editor and image projection keep the dimensions for their scoped content.

Catalog checks regenerate source keys offline and compare every installed language.
Platform paths keep their native identities, and nested dialogs return control to their parent.

[criterion:INT-SELECTED-LATIN-NAMES] Generated names keep supported Latin letters together after folding.
[criterion:INT-SELECTED-REVIEW-REACTIONS] A review summary offers reactions only when the provider supports them.
[criterion:INT-SELECTED-RETENTION] A scan can discard old local usage only under its current finite policy.
[criterion:INT-SELECTED-COMPOSER-PLACEMENT] Composer controls retain their tab and keyboard clearance as the editor changes form.
[criterion:INT-SELECTED-IMAGE-SIZE] An image can keep its known dimensions across the same scoped handoff.
[criterion:INT-SELECTED-LOCALE] A language installation uses its current catalog and complete source keys.
[criterion:INT-SELECTED-DIFF-PATH] The diff action targets a path in its workspace and preserves literal POSIX filename characters.
[criterion:INT-SELECTED-ACCOUNT-MODAL] Escape closes the active account dialog and leaves its parent Settings dialog open.
[criterion:INT-SELECTED-STARTUP-EXIT] The mobile fixture reports the observed server exit before it starts Metro.
[criterion:INT-SELECTED-PROVIDER-READY] Startup can overlap independent work and waits for prerequisites before publishing readiness.
[criterion:INT-SELECTED-ISSUE-LIST] All Issues uses no account read. A personal listing uses its admitted viewer.
[criterion:INT-SELECTED-PENDING-FEED] Only a dispatched or accepted turn can reserve pending feed rows.
[criterion:INT-SELECTED-CONNECTION-STATUS] The header reports reconnection while the offline pill keeps its recovery action.
[criterion:INT-SELECTED-LAUNCH-SETUP] An admitted owner schedules the stored workspace once before assembling the full reply.

The [follow-up model](../../.astack/models/IntegrationSelectedFollowup.tla) checks these boundaries.
The [test controls](../../.astack/integration-controls.json) bind the concrete cases.

### D28. Preserve the destination of input and the scope of reads

The code view uses the vendor's controlled fold event for Find.
The editor keeps focus after it receives a click or keyboard action.
The vendor patch retains the parser exports and literal filename handling that CoCode uses.

The catalog checker requires a successful parse as well as the current keys.
MCP accepts one encoded object and keeps the compact object schema.
The relay reads aggregate activity for an available live card.

[criterion:INT-VIEWER-FOLD] A managed code view finds folded rows and reveals their matching range.
[criterion:INT-VIEWER-TYPING] Typing returns to the file after the user focuses its editor.
[criterion:INT-VIEWER-HIT] A click beside the open Find control reaches the underlying code.
[criterion:INT-VIEWER-CATALOG-PARSE] Source parse errors deny a generated catalog even when its keys and exit code match.
[criterion:INT-VIEWER-DELEGATE] The MCP decoder recovers one valid quoted target while advertising the object contract.
[criterion:INT-VIEWER-ACTIVITY] A delivery bundle reads aggregate activity only when a live iOS card needs it.

The [viewer and transport model](../../.astack/models/IntegrationViewerBoundaries.tla) checks these boundaries.
The [test controls](../../.astack/integration-controls.json) bind the concrete cases.

### D29. Use English source messages and preserve scoped paths

Web, desktop and mobile resolve their interface copy in English.
The English catalog check rejects extra interface catalogs.
The previous mobile language link opens General.

Pairing links use a reachable HTTP origin for the serving environment.
Issue filter retries keep completed and active reads.
The sidebar gives its visible title to assistive tools.

The owned desktop route can request plain frames.
Icon browsing filters image candidates before the result limit.

[criterion:INT-ROUTE-PAIRING] A browser shares the serving environment's reachable HTTP origin.
[criterion:INT-ROUTE-ISSUE-RETRY] A filter retry starts read work only for a failed repository.
[criterion:INT-ROUTE-SIDEBAR-TITLE] The sidebar exposes the drawn title to assistive technology.
[criterion:INT-ROUTE-LOCAL-SOCKET] Plain frames require the owned and authenticated local desktop connection.
[criterion:INT-ROUTE-ICON-BROWSE] Browse filters images before the cap. A typed query keeps its ranking and fallback.
[criterion:INT-ROUTE-ENGLISH] The interface resolves English source text when preferences contain a previous language.

The [scoped routes model](../../.astack/models/IntegrationScopedRoutes.tla) checks these boundaries.
The [test controls](../../.astack/integration-controls.json) bind the concrete cases.

### D30. Keep native presentation scoped to its owner

Worktree setup follows its launch. The image preview keeps a sibling accessible when one page fails.
Android follows its keyboard, navigation area and environment state.
The clock uses the current device settings. The Android widget keeps anonymous account positions.
A thread feed reuses live pane measurements when its layout and environment match.

[criterion:INT-NATIVE-SETUP] Worktree setup follows its recorded launch and retains one recovery action.
[criterion:INT-NATIVE-GALLERY] A gallery page failure leaves the other pages available.
[criterion:INT-NATIVE-ANDROID-CONTROLS] Android controls follow their owning environment and input surface.
[criterion:INT-NATIVE-TIME] Message time uses the current zone and supported device hour cycle.
[criterion:INT-NATIVE-WIDGET] The Android widget keeps anonymous account positions.
[criterion:INT-NATIVE-VIEWPORT] A reopened thread reuses measured geometry only within the same split layout and environment.
[criterion:INT-NATIVE-KEYBOARD] Android closes a menu when its keyboard hides.

The [native use model](../../.astack/models/IntegrationNativeUse.tla) checks the bounded states.
The [test controls](../../.astack/integration-controls.json) bind the concrete cases.

### D31. Keep thread controls and styles with their owners

Theme CSS uses the existing environment theme permission and style limits.
Draft stashes keep captured records until a destination accepts them.
A visit can clear a badge. The underlying run retains its result.

Project settings show device preferences as read-only.
Thread pins allocate implicit order when the owning server commits them.
The queue and diff controls preserve the accepted target and the reader choice.
Dictation belongs to the original draft until the user finishes or discards it.

[criterion:INT-CONTROL-THEME] Theme styles keep local resources bounded and light and dark palettes distinct.
[criterion:INT-CONTROL-STASH] A blocked draft restore keeps its machine records in the stash.
[criterion:INT-CONTROL-VISIT] A synced visit clears the sidebar badge and keeps the failed run.
[criterion:INT-CONTROL-DEVICE] Device scope owns device preferences. Project headers protect active thread controls.
[criterion:INT-CONTROL-PIN] Concurrent implicit pins receive distinct committed keys ahead of the older pin.
[criterion:INT-CONTROL-STEER] The alternate queue edit action requires the accepted live target and capability.
[criterion:INT-CONTROL-VIEWED] A link reveal or manual choice can open a file marked Viewed.
[criterion:INT-CONTROL-DICTATE] A dictation recording keeps its original draft and becomes unusable when that draft is discarded.

The [thread controls model](../../.astack/models/IntegrationThreadControls.tla) checks these states.
The [test controls](../../.astack/integration-controls.json) bind the concrete cases.

### D32. Keep launches, documents and file operations in scope

A new prompted MCP thread commits with its first run.
Sidebar menus preserve their input source. Regenerating titles get one visible pass when motion is allowed.
GitLab merge requests accept a description from standard input.
HTML measurements stay with their environment and width. A service worker uses the preview identity.
An image refusal retains a recovery draft. Native drag requires a readable file on the desktop host.

[criterion:INT-OWNED-LAUNCH] A prompted MCP thread and its first run share one commit.
[criterion:INT-OWNED-MENU] Sidebar menus follow their input source. The title indicator glimmers once.
[criterion:INT-OWNED-MR] The GitLab CLI gets the exact readable description through its input pipe.
[criterion:INT-OWNED-FRAME] An HTML frame retains height for the same environment, attachment and pane width.
[criterion:INT-OWNED-WORKER] The preview page and its service worker use the same browser identity.
[criterion:INT-OWNED-RECOVER] An image-only send failure keeps newer text. Definite refusal and uncertain delivery keep their distinct outcomes.
[criterion:INT-OWNED-DRAG] A host file drag requires the current app frame, local ownership and read permission.

The [owned operations model](../../.astack/models/IntegrationOwnedOperations.tla) checks these states.
The [test controls](../../.astack/integration-controls.json) bind the concrete cases.

### D33. Keep platform operations with the current owner

A download acts on the current feed offer. Activation keeps the downloaded version.
SSH, WSL and Windows discovery validate the selected runtime and preserve the launcher owner.
Scenario project mutations use the current server session.
Client read-ahead warms the current review. Saved display data requires current authorization before actions.
Answer edits update the composer, and a failed document uses its original upload scope.
A successful one-time task is spent at its scheduled instant. Codex text generation uses the existing client identity.
Git review reads share current discovery and follow the current checkout.

[criterion:INT-PLAT-UPDATE] Update staging requires Maintain and records no telemetry. Install uses the downloaded revision.
[criterion:INT-PLAT-SCENARIO] Scenario project mutations share the owning server session and preserve authorization.
[criterion:INT-PLAT-SSH] SSH accepts a valid release mirror and checks the runtime identity.
[criterion:INT-PLAT-PATH] Windows discovery keeps editor order and reads provider installations from the current PATH.
[criterion:INT-PLAT-WSL] WSL reuses the runtime version check and hands off its current listener.
[criterion:INT-PLAT-LAUNCHER] Packaged startup refreshes the managed launcher and preserves an external launcher.
[criterion:INT-PLAT-RENDER] Sidebar changes update affected rows. Answer draft subscriptions stay in the composer.
[criterion:INT-PLAT-REVIEW] Review read-ahead is scoped by host, environment and revision. Saved display data cannot authorize a mutation.
[criterion:INT-PLAT-RETRY] A failed document shows the existing Retry action in the owning composer.
[criterion:INT-PLAT-TASK] A successful manual run before its scheduled instant keeps the one-time task.
[criterion:INT-PLAT-TEXT] Codex text generation uses CoCode's existing identity and respects the provider override.
[criterion:INT-PLAT-LAYOUT] Review discovery shares live work and follows the current checkout root and branch.

The [platform operations model](../../.astack/models/IntegrationPlatformOperations.tla) checks these states.
The [test controls](../../.astack/integration-controls.json) bind the concrete cases.

### D34. Round 7 keeps installed state and bounds link renewal

Installed databases hold migrations 1 to 100. The round 7 upstream operations take ids 101 to 105 in upstream order.
A peer link session renews while the link is used. Each renewal sets the expiry to 30 days from now, at most once a day. Other MCP client sessions keep their expiry.
The selected snapshot leaves out translations, Android tunnel files, AUR packaging, upstream relay monitoring and the Windows service task.
An ACP agent that exits before a write fails each pending request with its exit status before termination callbacks run.

[criterion:INT-R7-MIGRATION-IDENTITY] Migration ids 94 to 100 keep their installed names and files, and the round 7 operations take ids 101 to 105 in order.
[criterion:INT-R7-PEER-RENEWAL] A used peer link session renews to 30 days from now at most once a day. Other MCP client sessions keep their expiry.
[criterion:INT-R7-SELECTION] Excluded upstream paths stay out of the selected snapshot.
[criterion:INT-R7-ACP-EXIT] A write to an exited ACP agent fails pending requests with the process exit before onTermination runs.

#### Formal claim

The model assigns each pending upstream operation the next free id above the installed range.
It renews only the peer link session, only on use, and never past 30 days from the current day.
It selects only taken upstream paths, so an excluded path never enters the snapshot.

#### Category composition

`migrationEntries` maps the installed registry to the extended registry and keeps each installed pair.
`authenticate` maps a used session to a renewed session only when the session is a peer link.
`processExitOr` maps a write failure to the process exit error when the process has exited.
Equality observes registry pairs, session expiry and the selected path set.

#### Implementation correspondence

The [round 7 model](../../.astack/models/IntegrationRound7.tla) names the actions AssignUpstream, UsePeer, UseOther, Tick and Select.
Its [configuration](../../.astack/models/IntegrationRound7.cfg) lists the checked invariants.
The [test controls](../../.astack/integration-controls.json) link each criterion to its test.

#### Verification

The migration control pins installed ids and file digests and checks the order of ids 101 to 105.
The renewal control checks a peer link renewal and an unchanged outside client.
The selection control checks that excluded paths are absent.
The ACP control fails a request with the exit status before onTermination.

### D35. A fork files new issues in its own repository

A fork's issue bindings put the repository that its `origin` remote names first, when origin is on the primary's server. The primary repository follows.
A tracker bound in Settings still leads. The first binding is the default for `create_issue` and for key-only issue tools.
Another binding needs an explicit scope. An unknown scope fails and names the project's scopes.
A key with a team prefix, such as ENG-7, goes to a bound standalone tracker or fails. It never goes to a Git host. A number key still uses the first binding.

Upstream keeps the primary binding first, so a later sync must not bring that order back.
The project identity keeps its primary remote. Project keys, pull request discovery and shared-context keys do not move.
An origin on another server (or a fork whose origin server cannot be proven) gets no automatic new-issue default and fails closed with `scope-required` on omitted new-issue scope, as governed by [ADR 0029](./0029-event-log-receipt-pruning-and-cross-server-fork-issue-scope.md).

[criterion:INT-ISSUE-DEFAULT-ORIGIN] A fork with origin on the primary's server files new issues and resolves key-only references in its origin repository.
[criterion:INT-ISSUE-EXPLICIT-SCOPE] `create_issue` files in another binding only when its scope names that binding. An unknown scope fails and names the project's scopes.

#### Formal claim

The model builds the binding order for a project, then resolves one request. With no request, the target is the Settings tracker, else the origin fork, else the primary repository.
A named request files in that binding when the project has it. Otherwise the service refuses the request.
The primary-first order in `IssueDefaultBind` violates `IssueDefaultOwnRepository`. [IssueDefaultBinding.tla](../../.astack/models/IssueDefaultBinding.tla) · [IssueDefaultBinding.cfg](../../.astack/models/IssueDefaultBinding.cfg)

#### Category composition

`issueBindings` maps a repository identity to an ordered list of bindings, with origin before the primary repository.
`projectScope` maps a project and an optional scope to one binding. That binding is the head of the list, or the one whose scope equals the name without case.
`requireProjectScope` composes the caller's project with `projectScope`. It maps only the unavailable error to the project-not-found error.
Equality compares the tracker, host and scope of the selected binding.

#### Implementation correspondence

`IssueDefaultBind` maps to `issueBindings` in the [source-control definition](../../packages/source-control-core/src/shared/definition.ts) and to `resolveProjectTracker`, which puts the Settings tracker first.
`IssueDefaultResolve` maps to `IssueService.projectScope` and to the `create_issue` [handler](../../apps/server/src/mcp/toolkits/issues/handlers.ts), which passes `scope`.
`ThreadIssueService` passes no scope, so a link by key follows the default.

#### Verification

The default-origin control resolves a fork and expects the origin scope. On main it got the primary scope.
The explicit-scope control files through the real issue service at the MCP tool. A call with no scope files in the fork. A call with the upstream scope files in the upstream repository.
In that control, an unknown scope fails with both scopes named.

A client-runtime row pins the origin-first order. TLC passes the model, and the primary-first mutation violates `IssueDefaultOwnRepository`.

The combined follow-up model `.astack/models/FollowupsR7.tla`, with `.astack/models/FollowupsR7.cfg`, holds this record's model as one branch. Its controls link through `.astack/integration-controls.json`.

### D36. The December 2026 round keeps fork code that upstream retired

Upstream removed code that its own providers no longer use. CoCode's Grok provider still uses the ACP process groups, the replay-idle load and the `_meta` options.
So these parts stay in `packages/provider-acp`, and a later sync must not take their removal while CoCode ships that provider.

Upstream caches the address digests of an account to save calls to its sign-in vendor. CoCode reads one local SQL function for them.
A cache would keep access for a removed account, so the `relay_host_request_addresses` table stays out.

The rename rules exempt one Cursor SDK patch by its file name. A new SDK version needs the new name in `scripts/cocode-rename.rules.json`, or the rename corrupts the minified patch.
Upstream patches do not disable the analytics of the SDK, so each new version also needs that change.

The server stores at most 128 Ki characters of one tool text and marks the cut in that text. Capture reads the stored form. The Claude, Codex and ACP adapters capture the full output before that point.

Node 26.13 built Linux arm64 programs that fail on 16 and 64 KiB pages, so the build injected the bundle into a copy of Node. With Node 26.15.1 that injection breaks the lookup of `napi_` symbols, and Node's own builder is correct.
Upstream retired the injection, and CoCode does too. The page check stays and guards each Node update.

Upstream operations 170 to 181 are CoCode migrations 175 to 186. The control of installed migrations compares their bodies without import lines, because upstream removed the contracts barrel.

#### Formal claim

[UpstreamSyncR9.tla](../../.astack/models/UpstreamSyncR9.tla) appends the operations in two actions. `AppendReadIndexes` adds 175 to 184. `AppendSearchRefresh` adds the new search triggers at 185 and the refresh at 186.
`InstalledIdentitiesStable` holds in each state. `TriggersPrecedeRefresh` states that the refresh runs only after the triggers exist, because the refresh writes through them.
[LinuxCliArchive.tla](../../.astack/models/LinuxCliArchive.tla) covers the arm64 archive. `PublishedLoads` and `PublishedFitsPages` hold for both Node versions, and `CurrentNodePublishes` says that Node 26.15 never stops a release.
`ExcludedArtifactsStayOut` comes from the shared selection model. Its [config](../../.astack/models/UpstreamSyncR9.cfg) names these invariants.

#### Category composition

`findTrackingViolations` maps repository files to vendor findings. It is a pure function, and it composes with no other arrow of this record.
`assertLinuxArm64PageCompatibility` maps the bytes of a program to a verdict. It is pure too, and it composes with no other arrow.
Equality compares the lists of findings and the migration registry by value.

#### Implementation correspondence

`migrationManifest` in [Migrations.ts](../../apps/server/src/persistence/Migrations.ts) corresponds to `AppendReadIndexes` and `AppendSearchRefresh`.
`selectParts` in the [sync skill](../../.agents/skills/sync-upstream/scripts/selection.mjs) corresponds to the actions of the selection model.

#### Verification

The migration control hashes each installed body. The value comes from the files of f3c01d3202, before this round.
On a copy of a live database, the twelve operations ran, and a second start had nothing to do.
The [contract](../../.astack/upstream-sync-r9-contract.md) states the criteria, and the [controls](../../.astack/upstream-sync-r9-controls.json) link each one to its tests.

### D37. The desktop network setting wins over CoCode Connect

While CoCode Connect is on, upstream opens a server that nobody gave a host to on the LAN and Tailscale addresses of its machine.
Upstream ignores the host that the desktop app sends, so the server also opens there while **Network access** is off.
Direct connections use plain HTTP, and the user turned network access off. So an open port there is a surprise.

CoCode counts the host of the desktop app as a chosen host. With **Network access** off, that server accepts connections only on loopback, also while CoCode Connect is on.
Other devices then use the Connect tunnel, or Tailscale Serve when the user turns on **Tailscale HTTPS**.
A service or a CLI server with no chosen host keeps the upstream behavior. A later sync must not bring the upstream rule back.
`cocode status` reads the host of the running server, so it shows the local network as off for such a desktop app.

The WSL backend is outside this decision. It always binds the interfaces of its distro. CoCode does not ship a Windows app.

#### Formal claim

[DesktopNetworkAccess.tla](../../.astack/models/DesktopNetworkAccess.tla) starts one server and then turns CoCode Connect on and off. Its [config](../../.astack/models/DesktopNetworkAccess.cfg) names the invariants.
`OffStaysOnLoopback` holds in each state. `DefaultHostOpens` states that a server with no chosen host still opens while Connect is on.

#### Category composition

`resolveServerConfig` maps flags, environment and desktop values to one server configuration. It composes with no other arrow of this record.
Equality compares the configuration by value.

#### Implementation correspondence

`resolveServerConfig` in [config.ts](../../apps/server/src/cli/config.ts) corresponds to `Resolve`.
The `tunnelWanted` subscription in [DirectEndpoints.ts](../../apps/server/src/environment/DirectEndpoints.ts) corresponds to `Connect`.

#### Verification

The desktop control resolves the host that the desktop app sends. Before this change, it got `loopbackByDefault`.
The `loopbackByDefault` rows of the service test keep the upstream behavior for a server with no chosen host.
The [contract](../../.astack/upstream-sync-r9-contract.md) states the criterion, and the [controls](../../.astack/upstream-sync-r9-controls.json) link it to its test.

## Alternatives considered

- Merge upstream history directly. Renamed identifiers and earlier exclusions return.
- Copy the codemod result over the fork. The copy removes fork-only questionnaire and shared-context code.
- Stamp capture headers after commit. An event can exist with no header.
- Reuse upstream migration numbers. Installed databases can skip or misread the fork operations.

## Consequences

The merge cannot change an installed migration, so each upstream operation needs a new ID.
Capture stays behind the durable cursor, so event pruning remains deferred.
Each later change to a protected path names the criterion and model reference that it serves.
