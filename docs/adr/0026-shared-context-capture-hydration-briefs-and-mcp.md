# 0026. Shared context fixes capture wiring, on-demand hydration, Day dream resilience, compact briefs and MCP authority

Status: Accepted
Date: 2026-12-01
Supersedes: none
Amends: 0015 D5

## Context

On `main`, six quality defects limited real shared-context usage across capture, hydration, Day dream, turn briefs, and MCP tools:

1. `server.ts` provided `SharedContextRuntime.layer` above `ProviderInstanceRegistryHydration.layer`, leaving `SourceCapture` as `Option.none()` for provider adapters, while `ClaudeAdapterV2` lacked native pre-truncation tool capture, `SharedContextCapture.ts` split fragments at 1 MiB UTF-16 instead of 256 KiB UTF-8, `classifySegment` downgraded quoted markers inside authored text, and interrupted streams risked losing pre-interrupt deltas across event pruning.
2. Cached source units with `maskedText: null` had no on-demand single-ref body fetch with CAS authority verification, and Day dream `routineOnce` cancelled every missing-body input as `cancelled/deleted` even when the source was live on the relay.
3. Day dream batches lacked bounded context records on claim/resume, failed entire batches when a single candidate was invalid across text-generation adapters, stopped a pass as `no-progress` after a terminal-failure batch even when eligible captures remained (ADR 0015 D5), and could miss legacy null-fingerprint corrections whose superseded record was tombstoned.
4. Turn briefs were restricted to six hardcoded providers (excluding Pi, Muse, fx, and ACP Registry), lacked default-branch proof for automatic Topic attachment, mixed retrieval into turn delivery deduplication while recording retrieval echo captures, and formatted verbose lines without prefix disambiguation.
5. `McpToolExposure` used a hardcoded `DIRECT_TOOLS` set omitting shared context, `cocode_shared_context_propose` accepted all 19 `UserControlCommand` variants without thread-only `EnabledWhen`, and destructive proposal approvals could not bind a freshly reviewed preview digest across mixed relay versions.

## Decisions

### D1. Capture wires below provider hydration with durable native dedup, interrupted-stream retention, typed provenance and 256 KiB UTF-8 fragments

`SharedContextRuntime.layerCapture` binds `SourceCapture` below `ProviderInstanceRegistryHydration.layer` in `server.ts` while sharing the exact same `SharedContextStore` instance with `SharedContextRuntime.layer` (`SC-CAPTURE-WIRED`).
SQLite migration `124_SharedContextS3CaptureAndDeliveries.ts` adds `shared_context_native_captures` (durable native capture markers scoped by `(account_id, thread_id, turn_item_id)`), `shared_context_pending_captures` (masked last committed pre-interrupt partial text for active items, cleared on settlement and empty on paused/gap stamps), and the partial index `shared_context_deliveries_sent_context`.

`ClaudeAdapterV2.settleToolCall` resolves the owning thread before lookup, keys subagent tool calls by `(threadId, nativeItemId)`, retries transient `SourceCaptureError` once before artifact reduction, and records through `SourceCapture.record` sharing one `(accountId, threadId, turnItemId)` settlement marker with committed fallback and ACP terminal capture so retries, restarts, and parent/subagent tool ID reuse emit at most one terminal capture per item while emitting zero captures for denied tools or post-interrupt late native arrivals.
`EventSink` preserves typed segments and subagent isolation, and `SharedContextCapturePolicy` persists masked pending text (or `{}` on gaps) in `shared_context_pending_captures` before advancing the capture cursor so ADR 0017's event-log prune floor remains intact while interrupted streams flush their exact pre-interrupt text under capture-time policy without retaining settled bodies or admitting post-boundary bytes.

`DispatchSegment` and `segmentClass` retain authored provenance even when user or tool text quotes injected guidance markers, while `TypedToolResult` and `observationOf` grant observation authority strictly to typed, successful observations (never failed commands or untyped tool text).
`planFragments` splits masked UTF-8 on code-point boundaries into fragments of at most `SOURCE_CHUNK_BYTES` (262,144 bytes), clips and preserves mask spans per fragment, caps kept fragments at `CAPTURE_MAX_FRAGMENTS` (8) with an explicit `cocode-truncated` gap, preserves deterministic fragment identity across partial-group retries, and keeps incomplete groups ineligible as complete evidence.

`capturedSpanMasker` is the only way that event, tool or import text enters the pending table or the upload queue. Capture uses it through `maskCapturedText`, and an import uses it in `bindGrant`. It masks credentials first, on the complete text, because a removal can take the name that marks a credential. Then it replaces each encoded file with `[encoded-file-removed]`. An encoded file is a base64 body of 60 characters or more in a data URL or after the signature of a picture, PDF, ZIP or gzip file. Two shapes with no signature also count, because a cut picture has none: an unbroken mixed base64 run of 512 characters, and 8 printed lines of one width. Lines that each have a slash and no plus sign stay, because they can be a list of paths. A certificate in PEM form with that many lines counts too. A file printed in lines continues through each line of the same width. Its short last line stays, because that line can look like a setting name. A shorter run with no signature stays. The rule does not recognize base64url, quoted-printable text, colored diffs, or a file that a tool prints as a pretty JSON array, as joined strings, in lines under 60 or over 200 characters, in lines with escaped slashes, or with a file name or author before each line. Capture keeps those, as it did before this rule. Before this rule, a screenshot in a tool result went to the account archive.
CoCode shortens a long tool result or file change before capture, so a cut can remove the first or the last line of a private key. The masking then walks away from the marker that is left, over each run of 40 or more base64 characters. A run that reads like a name or a path does not count. Two such runs belong to one key when at most one line break stands between them. The other text on their lines does not matter. The masking covers the block from the first to the last run. This includes the line numbers and the signs between them, as for a complete key. A shorter piece at either end counts only when the text around it has a known shape. The rule learns that shape from the other key lines and from the marker line. The block never leaves the JSON string that holds the marker. The rule does not find a piece from the middle of a key with no marker, a key in another encoding, or a PGP or SSH2 key block.
A mask can complete a second credential, so the detection repeats, at most eight times. A text that still changes then is covered whole. The store masks a stored text again before the upload, and a text that differs from its digest is rejected alone. Each fragment and each selected import range is masked again by itself, because its start and its end are cuts too.
The relay refuses an upload or a publication that its own masking changes. It masks a published text again on each read, so the account page and a sync also follow a newer rule. A server that reads one text on demand still checks the digest. It reports such a text as unavailable, and it asks again at the next read.
A selected text for a project memory hides what the message hides at that place. When the whole selection does not match, each line is compared alone. A line in the middle matches only whole words. The first and the last word can be a piece of a credential.
The local import preview keeps the reviewed file as it is, because a grant binds to its fingerprint. The preview text and the queued upload are masked. `bindGrant` masks the complete file and then cuts the selected lines, so a selection shows only what the preview of the complete file shows.

[criterion:SCO-S3-NO-ENCODED-FILES] Capture and import queue no encoded file that this rule recognizes, for a body of any size, and capture stores none in the pending table. This applies to committed, native, interrupted and notification text. Text that the rule does not match stays the same.

[criterion:SCO-S3-CUT-KEY] A private key that was cut at any place shows no key part in the upload queue or in a project memory, for each printed format in the test table. The relay refuses an unmasked upload, and a relay read masks a published text with the current rule. Text that only names a key marker, a long output with no key and a selection beside a credential stay the same.

[criterion:SCO-S3-STABLE-MASK] A second masking of masked text, of one of its fragments or of an import range changes nothing. The queued bytes thus match the digest in the manifest. The time of the masking grows with the length of the text and not with its square. A stored text that differs from its digest stops no other upload.

[criterion:IMPORT-RANGE-MASKED] The queued text of an imported line range hides each credential and each encoded file that the preview of the complete file hides, also when the range starts or ends inside one. Other lines stay the same.

[criterion:SC-CAPTURE-WIRED] The production server layer stack resolves `SourceCapture` to `Option.some` for provider adapters while sharing one `SharedContextStore` instance with `SharedContext` runtime services.

[criterion:SCO-S3-CAPTURE-DEDUP-RECOVERY] Durable native capture markers guarantee at most one terminal capture per logical item across write failures, restarts, and parent/subagent tool ID reuse while emitting no capture for denied tools.

[criterion:SCO-S3-INTERRUPTED-PRUNE] Interrupted streams retain their exact pre-interrupt committed text across ADR 0017 event pruning, terminal retry, late deltas, and subsequent runs without breaking the capture cursor floor.

[criterion:SCO-S3-PROVENANCE-BOUNDARY] Quoted markers retain their authored source class across settlement and replay, and only typed successful observations receive observation authority.

[criterion:SCO-S3-FRAGMENT-INTEGRITY] Masked UTF-8 fragments fit within 256 KiB on code-point boundaries with clipped mask ranges, deterministic retry identity, an 8-fragment cap leaving a `cocode-truncated` gap, and no complete evidence for incomplete groups.

#### Formal claim

`planFragments`, `segmentClass`, `observationOf`, and `maskCapturedText` are pure total functions in `packages/shared/src/sharedContext/capture.ts`.
SQLite transaction boundaries couple pending capture retention with cursor advancement and native capture markers with queued unit creation so ADR 0017's `PruneCaptureSafe` invariant remains preserved.

#### Category composition

`maskCapturedText` maps captured text to `MaskedText` with no encoded file body. It is `capturedSpanMasker` for the complete text.
`planFragments` maps `MaskedText` to bounded UTF-8 fragment plans with clipped masks and an optional truncation gap.
`segmentClass` maps `(SourceClass, DispatchSegment)` to `SourceClass`; `observationOf` maps `TypedToolResult` to `SourceClass | null`.

#### Implementation correspondence

Pure capture primitives live in [capture.ts](../../packages/shared/src/sharedContext/capture.ts).
SQLite migration 124 lives in [124_SharedContextS3CaptureAndDeliveries.ts](../../apps/server/src/persistence/Migrations/124_SharedContextS3CaptureAndDeliveries.ts).
Server wiring, settlement, and capture live in [runtimeLayer.ts](../../apps/server/src/sharedContext/runtimeLayer.ts), [server.ts](../../apps/server/src/server.ts), [SharedContextCapture.ts](../../apps/server/src/sharedContext/SharedContextCapture.ts), [SharedContextStore.ts](../../apps/server/src/sharedContext/SharedContextStore.ts), [EventSink.ts](../../apps/server/src/orchestration-v2/EventSink.ts), [ClaudeAdapterV2.ts](../../apps/server/src/orchestration-v2/Adapters/ClaudeAdapterV2.ts), [CodexAdapterV2.ts](../../apps/server/src/orchestration-v2/Adapters/CodexAdapterV2.ts), and [adapter.ts](../../packages/provider-acp/src/server/adapter.ts).

#### Verification

[capture.test.ts](../../packages/shared/src/sharedContext/capture.test.ts), [SharedContextCapture.test.ts](../../apps/server/src/sharedContext/SharedContextCapture.test.ts), [SharedContext.test.ts](../../apps/server/src/sharedContext/SharedContext.test.ts), [ClaudeAdapterV2.test.ts](../../apps/server/src/orchestration-v2/Adapters/ClaudeAdapterV2.test.ts), [CodexAdapterV2.test.ts](../../apps/server/src/orchestration-v2/Adapters/CodexAdapterV2.test.ts), and [reconcileV2PreviewMigration.test.ts](../../apps/server/src/persistence/reconcileV2PreviewMigration.test.ts) verify `SC-CAPTURE-WIRED`, `SCO-S3-CAPTURE-DEDUP-RECOVERY`, `SCO-S3-INTERRUPTED-PRUNE`, `SCO-S3-PROVENANCE-BOUNDARY`, `SCO-S3-NO-ENCODED-FILES`, and `SCO-S3-FRAGMENT-INTEGRITY`.
[SharedContextStore.test.ts](../../apps/server/src/sharedContext/SharedContextStore.test.ts), [SharedContextWorkers.sync-upload.test.ts](../../apps/server/src/sharedContext/SharedContextWorkers.sync-upload.test.ts), [SharedContextLedger.test.ts](../../infra/relay/src/sharedContext/SharedContextLedger.test.ts), and [sharedContextPage.test.ts](../../packages/client-runtime/src/relay/sharedContextPage.test.ts) also verify `SCO-S3-CUT-KEY` and `SCO-S3-STABLE-MASK`. [importArtifacts.test.ts](../../packages/shared/src/sharedContext/importArtifacts.test.ts) verifies `IMPORT-RANGE-MASKED`.

### D2. Single-ref CAS `sourceBody` hydration verifies authority, epoch, digest and byte bounds without moving the apply cursor

`BodyState` (`bodyStateOf`) separates present bodies, permanent size gaps (`> 262,144` UTF-8 bytes, issuing zero fetch requests), deleted/suppressed sources (`sourceDeletedBy`), and temporarily unhydrated bodies (`maskedText: null`).
When retrieval or Day dream needs a missing body, the server executes a single-ref `hydrate` read verified by `checkFetchedBody` (matching UTF-8 byte length, SHA-256 content digest, active epoch, and manifest witness) and persists it through transactional CAS `storeHydratedBody` gated on current row revision, absence of tombstone or suppression, unheld `deliveryGate`, non-ahead `knownHeadAhead`, matching `accountId`, `bindingId`, `epoch`, and `linkGeneration`.
Hydrating a body never advances the sync apply cursor; receiving a tombstone schedules sync reconciliation instead of storing stale bytes.

In `SharedContextWorkers.routineOnce`, a relay-selected Day dream input with a null body attempts single-ref hydration before settling: recovered bodies reach `DistillRunner`, transient missing bodies fail cleanly without falsely claiming deletion, and only a proven tombstone yields `cancelled/deleted`.
The relay also rejects worker-submitted `cancelled/deleted` outcomes for live non-deleted sources so stale workers cannot fabricate deletions, while preserving the 64 KiB and multi-fragment skip rules and mixed-release outcome decoders.

[criterion:SCO-S3-HYDRATE-AUTHORITY] Single-ref `sourceBody` storage and delivery require matching current row, epoch, account, suppression, and project link-generation authority at use and never advance the apply cursor.

[criterion:SCO-S3-HYDRATE-ANSWER] Single-ref `hydrate` verifies UTF-8 bytes, digest, and response epoch before refreshing the scoped cache, schedules sync on tombstone, serves verified 262,144-byte bodies, and marks 262,145-byte sources too large with zero fetches.

[criterion:SCO-S3-DAYDREAM-MISSING-BODY] Day dream recovers transient null bodies via single-ref hydration, labels only proven tombstones `cancelled/deleted`, preserves 64 KiB and multi-fragment skip rules, and stays compatible with old and new outcome decoders.

#### Formal claim

`bodyStateOf`, `sourceDeletedBy`, and `checkFetchedBody` are pure total functions.
`storeHydratedBody` executes as a single SQLite compare-and-swap transaction that never modifies `sync_cursor` and rejects writes on any authority, epoch, tombstone, suppression, or link-generation mismatch.

#### Category composition

`bodyStateOf` maps `CachedSource` to `BodyState`.
`hydrateSourceBody` maps `(Principal, SourceUnitId)` to a verified `BodyRead` without mutating the sync cursor.

#### Implementation correspondence

`BodyState`, `bodyStateOf`, and `sourceDeletedBy` live in [brief.ts](../../apps/server/src/sharedContext/brief.ts).
CAS verification and persistence live in [SharedContextStore.ts](../../apps/server/src/sharedContext/SharedContextStore.ts).
On-demand hydration and Day dream recovery live in [SharedContext.ts](../../apps/server/src/sharedContext/SharedContext.ts), [SharedContextWorkers.ts](../../apps/server/src/sharedContext/SharedContextWorkers.ts), and [SharedContextLedger.ts](../../infra/relay/src/sharedContext/SharedContextLedger.ts).

#### Verification

[SharedContextStore.test.ts](../../apps/server/src/sharedContext/SharedContextStore.test.ts), [SharedContext.test.ts](../../apps/server/src/sharedContext/SharedContext.test.ts), [SharedContextWorkers.sync-upload.test.ts](../../apps/server/src/sharedContext/SharedContextWorkers.sync-upload.test.ts), and [SharedContextLedger.test.ts](../../infra/relay/src/sharedContext/SharedContextLedger.test.ts) verify `SCO-S3-HYDRATE-AUTHORITY`, `SCO-S3-HYDRATE-ANSWER`, and `SCO-S3-DAYDREAM-MISSING-BODY`.

### D3. Day dream bounds context scope, isolates per-element validation, advances passes on terminal failures and preserves legacy corrections

Relay `claimBatch` and `resumeBatch` attach active, masked context records filtered strictly to the claimed batch's linked projects and selected Topics before ordering/limiting within `DAY_DREAM_CONTEXT_BOUNDS` (at most 48 records and 16 KiB UTF-8), reserving compact accepted-plan baselines so oversized plans never drop their `(recordId, revision)` or crowd out snapshots and memories.
Relay `hydrate` with `sourceBodies: "bounded"` checks active project links for the calling environment, and before model invocation `SharedContextWorkers` holds generation when local authority is unavailable and revalidates live relay `controls`, `run`, and project `link` authority so a link revoked mid-hydration cannot leak content into generation.

Every text-generation adapter used by Day dream (`CodexTextGeneration`, `ClaudeTextGeneration`, `provider-muse`, and `textGenerationOperations`) decodes the response envelope first and validates `candidates` element-by-element in `DistillRunner`, so one malformed candidate never discards valid sibling candidates sharing an input while a malformed envelope still settles through the whole-batch failure path.

Amending [ADR 0015](./0015-day-dream-works-through-recent-captures-in-bounded-passes.md) D5, `batchAdvancedPass` in `packages/shared/src/sharedContext/routine.ts` treats any committed batch with at least one terminal outcome (`processed`, `ineligible`, or `failed`) as advancing the pass, because failed inputs carry tonight's attempt row and leave tonight's pool.
Only a batch with zero terminal outcomes (all `cancelled`, which are not attempts) stops the pass as `no-progress` so cancelled inputs cannot spin the pass.
Publication enforces current claim ownership and claim epoch atomically with pass settlement, rejects stale claimants after lease expiry and takeover, and replays committed publication receipts idempotently.

`candidateFingerprintText` and `correctionFor` in `packages/shared/src/sharedContext/authority.ts` plus `recordFacts.ts` match explicit user corrections by scoped `claim_fingerprint`, superseded-record fingerprint, or legacy null-fingerprint `supersedes` ID even when the superseded record is tombstoned, while never letting an unrelated correction in the same scope block a new eligible memory.

[criterion:SCO-S3-DAYDREAM-CONTEXT-SCOPE] Day dream claims, resumes, and prompts receive only active masked context authorized for the batch's links and Topics within 48 records and 16 KiB, drop context whose link revokes during hydration, and preserve accepted-plan compatibility in both mixed-version directions.

[criterion:SCO-S3-DAYDREAM-ELEMENT-VALIDATION] Per-element candidate validation across every Day dream text-generation adapter preserves valid sibling candidates beside invalid elements while rejecting malformed envelopes through the whole-batch path.

[criterion:SCO-S3-PASS-ATOMIC-ADVANCE] Only the committed current claim advances a Day dream pass atomically once; terminal batch failures advance the pass without spinning, all-cancelled batches stop as `no-progress`, and stale or replayed publications preserve single-epoch settlement.

[criterion:SCO-S3-LEGACY-CORRECTION] Scoped fingerprint and legacy null-fingerprint `supersedes` correction matching agree between runner and relay, including tombstoned superseded targets, without letting unrelated corrections block eligible memories.

#### Formal claim

[SharedContextDayDreamPass.tla](../../.astack/models/SharedContextDayDreamPass.tla) amends ADR 0015's pass model with `Cancel` inputs, shared project overlap (`BInputs`), `batchEpoch`, per-environment `worker` claims, committed `receipts`, `ReplayPublish`, and `StalePublish`.
All fourteen invariants (`TypeOK`, `BatchesSpaced`, `DailyCap`, `RetryOncePerNight`, `TooLargeNeverInBatch`, `WindowRespected`, `ScopedBatch`, `OneLiveBatch`, `NoBatchAfterStop`, `NoBatchAfterBarren`, `NoWakeAfterEnd`, `OffSettles`, `OnePublishPerBatch`, `TerminalFailureAdvances`) hold across 1,716,275 distinct states (7,423,943 generated, depth 37, 0 errors).

Counting cancelled-only batches as progress (`pass' = pass` instead of `IF advanced THEN pass ELSE "stopped"` in `Publish`) produces an 8-state counterexample violating `NoBatchAfterBarren`.
Setting `pass' = "stopped"` unconditionally or reverting `terminal` to `inFlight \cap Fit` produces a 5-state counterexample violating `TerminalFailureAdvances` (which asserts against the committed `pass' = "stopped"` transition).
Removing the owner/epoch fence in `Publish` produces an 8-state counterexample violating `NoWakeAfterEnd`.

#### Category composition

`batchAdvancedPass` maps outcome counts to `boolean`.
`candidateFingerprintText` maps `ModelCandidate` to a normalized scoped fingerprint key; `correctionFor` maps `(CorrectionMatchCandidate, ReadonlyArray<CorrectionView>)` to `CorrectionView | null`.

#### Implementation correspondence

Shared primitives live in [routine.ts](../../packages/shared/src/sharedContext/routine.ts) and [authority.ts](../../packages/shared/src/sharedContext/authority.ts).
Relay pass, context, and correction logic live in [dayDreamPasses.ts](../../infra/relay/src/sharedContext/dayDreamPasses.ts), [recordFacts.ts](../../infra/relay/src/sharedContext/recordFacts.ts), and [SharedContextLedger.ts](../../infra/relay/src/sharedContext/SharedContextLedger.ts).
Server adapters and runner live in [textGenerationOperations.ts](../../packages/provider-core/src/server/textGenerationOperations.ts), [textGeneration.ts](../../packages/provider-muse/src/server/textGeneration.ts), [CodexTextGeneration.ts](../../apps/server/src/textGeneration/CodexTextGeneration.ts), [ClaudeTextGeneration.ts](../../apps/server/src/textGeneration/ClaudeTextGeneration.ts), [DistillRunner.ts](../../apps/server/src/sharedContext/DistillRunner.ts), and [SharedContextWorkers.ts](../../apps/server/src/sharedContext/SharedContextWorkers.ts).

#### Verification

[routine.test.ts](../../packages/shared/src/sharedContext/routine.test.ts), [authority.test.ts](../../packages/shared/src/sharedContext/authority.test.ts), [textGenerationOperations.test.ts](../../packages/provider-core/src/server/textGenerationOperations.test.ts), [textGeneration.test.ts](../../packages/provider-muse/src/server/textGeneration.test.ts), [DistillRunner.test.ts](../../apps/server/src/sharedContext/DistillRunner.test.ts), [SharedContextWorkers.sync-upload.test.ts](../../apps/server/src/sharedContext/SharedContextWorkers.sync-upload.test.ts), [SharedContextLedger.test.ts](../../infra/relay/src/sharedContext/SharedContextLedger.test.ts), and [shared-context-postgres.ts](../../infra/relay/scripts/shared-context-postgres.ts) verify all four criteria.

### D4. Turn briefs serve all ten built-in providers with strict Topic authority, separated delivery channels and compact disambiguated citations

`SharedContext` removes the six-driver allowlist so all ten built-in providers (including Pi, Muse, fx, and ACP Registry) receive briefs through their ordinary turn seam.
`resolveTopic` attaches a Topic only within the current account and linked shared project: explicit selection (when still eligible), else same-thread match, else a unique exact branch match strictly when the repository's `defaultBranch` is known and differs from the thread branch; missing default-branch proof, shared default branches, ambiguous branch matches, and stale explicit Topics fall back to `project-only`.
`contextKeyFor` includes `sharedProjectId`, `linkGeneration`, and resolved Topic so relinking or changing Topic refreshes delivery immediately.

`SharedContextStore` splits deliveries into `DeliveryChannel` (`"turn" | "retrieval"`), queries turn deduplication through `readLatestSentForContext` backed by Migration 124's partial index `shared_context_deliveries_sent_context`, and enforces a monotonic terminal `stale` barrier in `upsertDeliveryInTx` / `markThreadDeliveriesStale` so a late dispatch receipt completing after a provider reset cannot overwrite `stale` or suppress the next turn's brief.
`retrieve` records on the `"retrieval"` channel and emits zero `"echo"` captures.

`briefLines`, `selectLines`, `sourceCitations`, `boundSourceCitations`, and `resolveSourceCitation` format compact `BriefLine` entries with 12-hex source citation prefixes extended automatically on collision, persist displayed citation bindings on thread delivery receipts so deleted or suppressed sources can never silently retarget to a later colliding prefix, resolve citations unambiguously or return explicit `ambiguous-source` / `deleted`, and persist delivered refs strictly matching the exact UTF-8 bytes emitted inside the complete envelope budget.

[criterion:SCO-S3-TOPIC-AUTHORITY] Brief Topic attachment requires an eligible current-project Topic and a known non-default unique branch for foreign automatic matches, falling back to `project-only` otherwise and updating context on relink.

[criterion:SCO-S3-DELIVERY-RESET-RACE] Retrieval never replaces ordinary-turn delivery deduplication, monotonic `stale` barriers preserve provider resets across late callbacks, all ten built-in providers receive briefs, and retrieval emits zero echo captures.

[criterion:SCO-S3-BRIEF-RECEIPT] Compact `BriefLine` selection persists receipts matching exact delivered revisions within the full multibyte UTF-8 envelope budget and disambiguates colliding source citation prefixes without merging sources.

#### Formal claim

`resolveTopic`, `sourceCitations`, `resolveSourceCitation`, `briefLines`, `selectLines`, and `selectRetrieval` are pure total functions in `apps/server/src/sharedContext/brief.ts`.
`upsertDeliveryInTx` preserves the monotonic terminal state `stale` so no late callback can transition a reset delivery back to `delivered`.

#### Category composition

`resolveTopic` maps `TopicRequest` to `TopicAttachment`.
`selectLines` maps `(AuthorizedView, ContextBudget)` to `SelectedBrief`.
`resolveSourceCitation` maps `(string, ReadonlyArray<SourceCitationEntry>)` to `SourceCitationResolution`.

#### Implementation correspondence

Selection, Topic resolution, and citation disambiguation live in [brief.ts](../../apps/server/src/sharedContext/brief.ts).
Channel separation, monotonic reset barriers, and provider-wide dispatch live in [SharedContextStore.ts](../../apps/server/src/sharedContext/SharedContextStore.ts) and [SharedContext.ts](../../apps/server/src/sharedContext/SharedContext.ts).

#### Verification

[brief.test.ts](../../apps/server/src/sharedContext/brief.test.ts), [SharedContext.test.ts](../../apps/server/src/sharedContext/SharedContext.test.ts), and [SharedContextStore.test.ts](../../apps/server/src/sharedContext/SharedContextStore.test.ts) verify `SCO-S3-TOPIC-AUTHORITY`, `SCO-S3-DELIVERY-RESET-RACE`, and `SCO-S3-BRIEF-RECEIPT`.

### D5. Direct MCP annotations derive discovery without widening caller authority, narrow proposals to six commands and bind `reviewedPreviewDigest`

`McpToolExposure` replaces the hardcoded `DIRECT_TOOLS` set with `DirectTool = Context.Reference<boolean>` and `directToolNames`, so `cocode_shared_context_retrieve` and `cocode_shared_context_propose` appear directly alongside orchestrator and tool-search tools strictly for eligible CoCode thread callers.
Both tools declare `McpSchema.EnabledWhen = McpInvocation.hiddenFromOutsideClients` and route through `McpToolAccess.readsAsCaller`, hiding them from OAuth, peer-link, and detached callers on both direct invocation and generic `tool_call` while keeping `SharedContext.principal` authoritative on execution.

`AgentProposalCommand` narrows `cocode_shared_context_propose` to the six agent-proposable commands (`correct-memory`, `forget-memory`, `propose-plan`, `decide-plan-proposal`, `resolve-review`, `delete-scope` with non-archive `AgentDeletionScope`), rejecting archive deletion, direct-only commands, and self-approval at schema and runtime boundaries while `propose-control` adds optional `localProjectId` for relay scope checks and keeps legacy wire shapes decodable for older servers.

`DirectAccountControlEnvelope` and `OverviewCapabilities` add optional `reviewedPreviewDigest`.
When approving a pending destructive request whose stored digest is stale, capable relays (`capabilities.reviewedPreviewDigest === true`) verify the submitted `reviewedPreviewDigest` against the live recalculated preview under the control transaction and return `stale-preview` if the target changed again; legacy relays proceed only when the user reviewed the exact stored digest and otherwise disable confirmation with explicit disclosure and zero writes.
Client idempotency keys scope to `(command, reviewedPreviewDigest)` so retries reuse the same key while freshly reviewed digests mint a distinct key.

[criterion:SCO-S3-MCP-EXPOSURE-AUTH] `DirectTool` annotations expose `cocode_shared_context_retrieve` and 6-command `cocode_shared_context_propose` strictly to eligible CoCode thread callers across direct calls and `tool_call`, reject forbidden commands with zero writes, and keep legacy server `propose-control` wire shapes decodable.

[criterion:SCO-S3-REVIEWED-DIGEST] Destructive proposal approval binds the displayed `reviewedPreviewDigest`, exact pending request, actor, and scope under the relay control transaction, blocks stale approvals on legacy relays with zero writes, and scopes client idempotency keys per reviewed digest.

#### Formal claim

`AgentProposalCommand` and `AgentDeletionScope` statically exclude `account-archive`, direct-only controls, and self-approval tags from the MCP tool schema and service boundary.
`directToolNames` derives direct discovery strictly from `DirectTool` annotations without bypassing `EnabledWhen` or `readsAsCaller`.

#### Category composition

`directToolNames` maps a tool collection to `ReadonlySet<string>`.
`previewResult` in `sharedContextPanel.ts` maps `(PendingAction, AccountQueryResult, OverviewCapabilities)` to a guarded confirmation step.

#### Implementation correspondence

Wire schemas live in [sharedContext.ts](../../packages/contracts/src/sharedContext.ts).
MCP exposure, toolkits, and presentation live in [McpToolExposure.ts](../../apps/server/src/mcp/McpToolExposure.ts), [McpHttpServer.ts](../../apps/server/src/mcp/McpHttpServer.ts), [tools.ts](../../apps/server/src/mcp/toolkits/sharedContext/tools.ts), [handlers.ts](../../apps/server/src/mcp/toolkits/sharedContext/handlers.ts), [cocodeMcpToolPresentation.ts](../../packages/shared/src/cocodeMcpToolPresentation.ts), and [cocodeToolSummary.ts](../../packages/client-runtime/src/cocodeToolSummary.ts).
Relay and client `reviewedPreviewDigest` handling live in [SharedContextLedger.ts](../../infra/relay/src/sharedContext/SharedContextLedger.ts), [overviewRead.ts](../../infra/relay/src/sharedContext/overviewRead.ts), [managedRelay.ts](../../packages/client-runtime/src/relay/managedRelay.ts), [sharedContextState.ts](../../packages/client-runtime/src/relay/sharedContextState.ts), [sharedContextPanel.ts](../../packages/client-runtime/src/relay/sharedContextPanel.ts), [sharedContextFlow.ts](../../packages/client-runtime/src/relay/sharedContextFlow.ts), [useSharedContextFlow.ts](../../apps/web/src/components/settings/sharedContext/useSharedContextFlow.ts), and [screenState.ts](../../apps/mobile/src/features/settings/sharedContext/screenState.ts).

#### Verification

[sharedContext.test.ts](../../packages/contracts/src/sharedContext.test.ts), [McpHttpServer.test.ts](../../apps/server/src/mcp/McpHttpServer.test.ts), [SharedContext.test.ts](../../apps/server/src/sharedContext/SharedContext.test.ts), [SharedContextLedger.test.ts](../../infra/relay/src/sharedContext/SharedContextLedger.test.ts), [http.test.ts](../../infra/relay/src/sharedContext/http.test.ts), [sharedContextPanel.test.ts](../../packages/client-runtime/src/relay/sharedContextPanel.test.ts), [sharedContextFlow.test.ts](../../packages/client-runtime/src/relay/sharedContextFlow.test.ts), [sharedContextState.test.ts](../../packages/client-runtime/src/relay/sharedContextState.test.ts), [managedRelay.test.ts](../../packages/client-runtime/src/relay/managedRelay.test.ts), and [run.test.ts](../../evals/mcp-tool-use/run.test.ts) verify `SCO-S3-MCP-EXPOSURE-AUTH` and `SCO-S3-REVIEWED-DIGEST`.

## Domain and effects

Terms. none

Vocabulary follows [docs/internals/glossary.md](../internals/glossary.md).

```domain
context SharedContext
agg  DayDreamPass @ infra/relay/src/sharedContext/dayDreamPasses.ts: make
inv  DD1 DayDreamPass: terminal batch failures advance the pass once while cancelled-only batches stop without spinning and stale claims never commit
cap  RelayPassDb [network, clock] @ infra/relay/src/sharedContext/dayDreamPasses.ts: make(write)
cap  LocalSharedContext [network, clock] @ apps/server/src/sharedContext/SharedContext.ts: SharedContext(read)
step publishRun : PublicationEnvelope -> Eff<RelayPassDb.make, SharedContextLedgerPersistenceError, PublicationReceipt>
step retrieve : RetrievalQuery -> Eff<LocalSharedContext.SharedContext, SharedContextStoreError, RetrievalOutcome>
law  L1 DD1 cancelled-only batches stop the pass and prevent spinning   check: tla SharedContextDayDreamPass.NoBatchAfterBarren
law  L2 DD1 terminal failures advance the pass without premature stop   check: tla SharedContextDayDreamPass.TerminalFailureAdvances
law  L3 DD1 each batch commits under at most one claim epoch   check: tla SharedContextDayDreamPass.OnePublishPerBatch
rung R4
```

## Consequences

- Provider adapters receive the real `SourceCapture` service sharing one `SharedContextStore`, Claude captures native tool output before artifact reduction, and interrupted streams survive event pruning without violating ADR 0017.
- Missing cached source bodies recover on demand under strict CAS authority without moving the sync cursor, and Day dream no longer mislabels transient missing bodies as deleted.
- One malformed model candidate no longer discards valid sibling memories, and one failed Day dream batch no longer terminates the entire nightly pass while eligible captures remain.
- All ten built-in providers receive compact, disambiguated, Topic-safe turn briefs isolated from retrieval queries and protected against late reset callbacks.
- Agents discover shared-context MCP tools directly in eligible CoCode threads without exposing them to outside callers or granting archive/direct-control proposal authority, and users approve destructive proposals strictly against their freshly reviewed preview digest.

## Alternatives considered

- Keep `SharedContextRuntime.layer` above provider hydration and look up `SourceCapture` lazily through a global mutable ref. Rejected because splitting `layerCapture` below hydration keeps Effect dependency wiring explicit and statically verified.
- Bulk-rehydrate every `maskedText: null` source during background sync. Rejected because on-demand single-ref hydration avoids unnecessary relay egress while preserving bounded sync reads.
- Stop a Day dream pass whenever `processed === 0` (original ADR 0015 D5). Rejected because a single permanently failing batch starves unrelated eligible captures for the rest of the night even though failed inputs already leave tonight's pool.
- Silently drop `reviewedPreviewDigest` on legacy relays and approve against the stored digest. Rejected because approving against a stale unreviewed digest would delete scopes different from what the user confirmed.
