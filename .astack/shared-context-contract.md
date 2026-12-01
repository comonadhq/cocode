# Shared context contract

This contract records the accepted shared-context behavior for executable traceability.
[ADR 0003](../docs/adr/0003-shared-context-uses-account-authority-through-the-relay.md) records its ownership and architectural reasons.
[ADR 0011](../docs/adr/0011-day-dream-uses-each-environments-text-generation-model.md) records how day dream picks its model.
[ADR 0014](../docs/adr/0014-idle-shared-context-sync-follows-change.md) records idle sync, the sync cursor, the claim gate marker, the bounded page reads and the whole-account copy.
[ADR 0015](../docs/adr/0015-day-dream-works-through-recent-captures-in-bounded-passes.md) records how day dream works through recent captures in bounded passes.
The criterion matrix must link every criterion to an implementation control.

## Account authority

[criterion:SC-ACCOUNT] Every access derives account scope from authenticated authority before it reads or writes shared data.

[criterion:SC-BINDING] An environment credential requires an exact active account binding. Missing or ambiguous bindings reject access.

[criterion:SC-SWITCH] Account changes and observed revocation hold the old account's queue, cache, claims, and automatic delivery.
An offline network failure remains distinct from lost authority.

[criterion:SC-USERONLY] Trusted account clients own corrections, accepted plans, deletion, links, import selection, exposure, and capture or routine settings.
Agents and routines can propose these actions. A request field cannot create user authority.

[criterion:SC-ACK] Plan acceptance binds the authenticated user, exact proposal revision, decision, and authorized scope.
Generic agent answers cannot approve plans.

[criterion:SC-AUDIENCE] New retrieval tools serve eligible CoCode thread callers only.
OAuth and peer MCP callers receive explicit unavailability.

[criterion:SC-NOENV] Account controls reach the relay directly when all environments are offline.
Returning environments reconcile deletion, revocation, routine disablement, and account capture pause before automatic use.

[criterion:SC-EXPOSED] Active guest shares and webhook tasks exclude automatic briefs and retrieval unless the owner explicitly opts in.
The current setting governs execution. Context already delivered remains outside recall.

Account authentication protects protocol authority. It cannot stop another process that already controls the same operating-system account and its credentials.
CLI-linked environments can hold Supabase session credentials. The shared-context interface does not claim resistance to their theft.
Day dream starts its model in an empty temporary directory with masked source text.
Some agent runners keep read-only command access there, as ADR 0011 records. Their output still needs schema and evidence checks before publication.

## Sources and portable records

[criterion:SC-CAPTURE] Enabled capture preserves available conversation and tool content before lossy handoff rendering.
Coverage identifies unavailable upstream content and masked ranges.

[criterion:SC-IMPORT] Historical content requires a separate preview and selection.
Resume does not import the paused interval or rewritten historical content automatically.

[criterion:SC-RELINK] Queued sources keep their capture-time account, target, and link generation. Relinking cannot move them silently.

[criterion:SC-SECRET] Detected and explicitly marked credentials become typed masks before upload, model input, briefs, or automatic retrieval.
Surrounding eligible content remains available. The interface states detection limits and cannot promise perfect removal.

[criterion:SC-ECHO] Delivered briefs and retrieval copies retain their source identities and revisions.
These copies cannot establish independent evidence. Known copies follow the source's suppression and deletion state.

[criterion:SC-RUNTIME] Known source-provider runtime instructions cannot become portable directives.
Unknown and mixed origin need explicit eligibility outcomes. Message roles or model rewriting alone cannot prove separation.

[criterion:SC-SCOPE] Personal, shared-project, and work scopes remain distinct.
Confirmed local links grant project access. Repository similarity supplies suggestions only.

[criterion:SC-AUTHOR] Sources retain actual authorship independently of message roles and later thread or task changes.
Owner input and observed repository facts can support clear automatic updates within scope.
Guest, webhook, agent, external, and imported derived claims alone wait for review.
An observed file proves its contents, not each assertion's authority.

[criterion:SC-CLASSIFY] Personal scope requires an owner-authored general preference. Project statements and uncertain scope cannot become personal memory automatically.

[criterion:SC-AUTHORITY] Explicit corrections survive model guesses and stale updates. Uncertain conflicts keep their sources for review.

[criterion:SC-DISPUTE] Clear contrary evidence opens a review item while the correction stays authoritative.
A guess without new evidence does not create a dispute.

[criterion:SC-PLAN] Only the trusted user action can change accepted goals or planned work.
Routines create proposals or update evidence-backed progress.

[criterion:SC-PROGRESS] Completion distinguishes observed checks, repository state, and agent self-report. Self-report alone cannot become verified completion.

[criterion:SC-SCAN] Explicit provider scans discover memories, plans, and project references with versioned format coverage and volume outcomes.
Unsupported artifacts remain visible.

[criterion:SC-SCANROOT] Scans use bounded read-only access within selected canonical roots.
Authentication stores, runtime configuration, nested links, and referenced paths cannot expand ingestion authority.
Unstable, unreadable, and malformed sources produce explicit outcomes without provider writes or process execution.

[criterion:SC-SCANTRUST] Discovered project references remain suggestions. Import selection grants neither a project link nor plan approval.
Native memory and plan assertions retain derived or unknown authority.

[criterion:SC-SCANREPLAY] Selection binds the immutable reviewed revision, fingerprint, ranges, root, target, and user actor.
Changed files require the reviewed bytes or a new preview. Stable receipts prevent unchanged duplicate imports.
Deletion requires a separate authorized import generation before reimport.

## Delivery

[criterion:SC-BRIEF] New sessions and provider switches receive a small historical brief with applicable memories, accepted-plan references, work state, and evidence links.
Full history stays retrievable on demand.

[criterion:SC-FRESH] Selection uses the relevant snapshot, current structured records, and bounded recent eligible sources without another model call.
Coverage identifies snapshot revisions, unsummarized ranges, staleness, omissions, and missing content.

[criterion:SC-WORKSCOPE] A new destination starts with project context and work choices.
Only explicit selection or one exact unambiguous branch match can attach a work snapshot within the same account and shared project.
Missing or ambiguous identity cannot select the newest work scope or merge several scopes.

[criterion:SC-REFRESH] Relevant changes refresh at eligible turn boundaries without replacing an active turn's context.
Native commands retain their syntax. Observed provider resets require reconsideration of delivery.

[criterion:SC-REVALIDATE] Deferred delivery checks current controls, active links, and scope again. Its receipt names the actual delivered revisions.

[criterion:SC-BUDGET] Budgets include content, coverage, source markers, and envelope overhead.
Mandatory content that cannot fit produces explicit unavailability outside the provider payload.

[criterion:SC-PROVIDERS] Each provider uses its ordinary-turn delivery seam and declares scoped-retrieval and restoration limits.
OpenCode covers both generations. External OpenCode servers do not gain automatic MCP attachment.
Opaque native compaction has no unsupported restoration promise. Antigravity does not gain managed compaction.

[criterion:SC-OFFLINE] Eligible cached context remains usable with an explicit stale indication during network failure.
Local work queues durably. A missing cache cannot establish a complete handoff.

## Synchronization, routines, and deletion

[criterion:SC-CURSOR] A per-account head lock serializes revision assignment through commit.
The same transaction writes the change reference. Local apply and its cursor commit together.

[criterion:SC-DUPLICATE] Stable source identities and publication receipts prevent duplicate logical effects after retries or lost responses.

[criterion:SC-ATOMIC] A publication's declared effects, per-input outcomes, and receipt commit as one unit.

[criterion:SC-PARTIAL] Body content remains unpublished until all bounded chunks and manifest integrity agree.

[criterion:SC-RECONCILE] Fresh authority, active links, controls, and expected versions govern queued publication after reconnection.
Stale results cannot replace corrections or accepted plans.

[criterion:SC-PURGELOG] Change entries contain references and revisions, without archived bodies.
Hydration reads current eligible content under current controls. Reconciliation cannot expose unchecked intermediate content as fresh.

[criterion:SC-HORIZON] A cursor before the retained floor requires a consistent snapshot and matching change position.
The implementation declares its log-retention policy before release.

[criterion:SC-RESTORE] Restore changes the sync epoch and requires reconciliation.
Automatic use stays held until deletion and control recovery is established.

[criterion:SC-SYNC-IDLE] An idle environment with day dream on and no waiting run sends at most 15 relay calls each hour.
This starts 10 minutes after the server starts, and both scheduler sources count.

[criterion:SC-SYNC-LIVE] A revision that another machine publishes reaches this machine within 365 s with no turn on this machine.

[criterion:SC-SYNC-WAKE] A committed capture uploads by the next scheduler tick, at any probe delay.
It also uploads by that tick when another machine moved the head first.

[criterion:SC-SYNC-TURN] An on-demand sync that applied changes resets the probe delay. An unchanged or failed on-demand sync leaves it.

[criterion:SC-SYNC-BACKOFF] Only an applied change resets the probe delay.
A transport error, a 5xx answer, `snapshot-changed`, `protocol-error`, a revoked binding and a relink back off.
A pull that reconciles with no new revision is not a change.

[criterion:SC-SYNC-HELD] A held or rejected upload does not wake the probe, and it does not stage its chunks again on each tick.

[criterion:SC-SYNC-RELINK] A new connection stamp makes the next tick probe.

[criterion:SC-SCHEDULE] Explicitly configured day dream becomes due nightly in the persistent account timezone and supports Run now.
Missing eligible environments leave a visible pending reason.
A nightly run that is due before any environment starts it shows its due time.

[criterion:SC-CLAIM] Shared authority controls claim expiry and rejects stale generations. Recovery can repeat computation.
An environment asks for a claim only when its model is ready and a run can be due.
A whole batch that publication rejects for a reason other than a stale claim or disablement fails every selected input once. It calls the model no second time under that claim.

[criterion:SC-ROUTINE-HELD] A held or failed day dream publication tries again after a doubling delay, not on each tick.

[criterion:SC-OVERLAP] Nightly and manual requests share publication authority for overlapping unchanged work with the same purpose.

[criterion:SC-FENCE] Publication rechecks claim, input eligibility, versions, controls, links, and routine enablement.
Disablement revokes publication rights. Capture pause does not disable a separately enabled routine.
That routine still processes the eligible captures published in the 7 days before each day dream pass starts.

[criterion:SC-COVERAGE] Per-input identities, revisions, and outcomes cover late completion and later turns independently of the model summary.
Routine output cannot authorize itself as new evidence.

[criterion:SC-RUNNER] Day dream runs on an environment with that environment's text generation model, through the same selection and fallback as thread titles.
Each run uses a fresh empty temporary directory and no checkout investigation.
Every output passes strict schema, evidence, masking, and budget checks before publication.

[criterion:SC-BUDGET-SHARED] The relay and the server decide the input budget with one function over manifest byte lengths.
The server never marks a relay-selected input ineligible for budget.

[criterion:SC-WORKSCOPE-IDENTITY] The server and the relay compare work scope identity, not the label. A renamed thread does not fail a batch.

[criterion:SC-PASS-WINDOW] A pass selects only captures whose relay publish time is in the 7 days before the pass started.

[criterion:SC-PASS-TOOLARGE] A capture over 65,536 bytes, or a capture with more than one fragment, gets one skip with detail too-large.
It gets that skip also when a claim selects nothing. No later pass selects it. The page says that it is too large.
Each run view and the overview send that skip with `InputOutcome.detail` too-large.

[criterion:SC-PASS-ORDER] A pass selects the newest captures first. An input that failed on an earlier night comes after the inputs that no batch tried.

[criterion:SC-PASS-RETRY] A failed input gets one attempt for each night key, also after Run now on the same night. A cancelled row is not an attempt.

[criterion:SC-PASS-CADENCE] Batches of one account start 60 s apart or more, and 60 at most start in any 24 hours.
A claim that must wait answers nothing-due with `nextDueAt` and reads only the pacing row before the account lock.

[criterion:SC-PASS-STOP] A pass ends as done when its pool is empty, and as stopped when a batch processed nothing or the next night starts.
It ends as cancelled when Day dream turns off. An account has one running pass at most, and the database refuses a second one.

[criterion:SC-PASS-END-SETTLES] A pass that ends leaves no pending or claimed batch. A claim that writes nothing makes no new revision.

[criterion:SC-PASS-RECLAIM-SCOPE] An environment that takes over an expired batch gets only published, unsuppressed inputs of projects that it links.
The relay releases the other inputs and cancels an empty batch.

[criterion:SC-PASS-NOCOPY] A batch holds 32 selected and 64 skip input rows at most over its life, and no claim makes a backlog run.
A batch gets one skip page at most, at its first claim or as it closes with its pass. A takeover attaches no skip row.

[criterion:SC-CLAIM-READS-BOUNDED] A claim and a Run now each read the same data rows at two account sizes.
The sizes are 60 and 600 sources, 50 and 500 records, and 50 and 500 runs.
A takeover claim, its renewal and its hydrate read the same data rows for 60 and 600 sources.

[criterion:SC-PUBLISH-READS-BOUNDED] A run publication reads the same data rows for 60 and 600 sources, 50 and 500 records and 50 and 500 runs.
It also reads the same rows for 50 and 500 units of a covered stream after its covered prefix. Each candidate reads 5 record rows at most, by key.
It reads no evidence for an input that already has its outcome. It follows copied sources through 2 levels and 96 copied sources at most.
Each read source that copies other sources first gets an equal share of the 96 through both levels.
The walk then gives the rest in turns, one copied source at a time, to the read sources that still need more.
So a read source whose ancestry fits its share reads in full, whatever the source ids are.
It takes 32 copied sources and 32 copied memories at most from each source that it reads.
A source with more copies, and a copied source past these limits, count as suppressed.
The relay refuses a candidate as suppressed evidence when its evidence depends on such a source. A candidate with no such dependency still publishes.
It reads the same rows when a covered prefix or a cited echo reaches a copy hub of 57 or 597 sources.
It also reads the same rows for a copy fan of 128 or 1024 sources.
It publishes a candidate that cites a two-level echo beside a candidate that cites three echoes of 32 sources each, in either id order.
It reads project links only for the projects of its read sources and candidates. It reads one row at most for each such project.
It reads the same rows for 5 and 50 earlier links of the environment and 5 and 50 active links of other projects.
It reads the same rows for 50 and 500 forgotten memories. It also reads the same rows for 50 and 500 active suppressions of one key.
A key is a source that the publication reads, a source or memory that such a source copies, or the claim of a candidate.
The publication reads only which of its keys an active suppression names. It reads one suppression row at most for each key, and no unit list of a suppression.

[criterion:SC-RENEW-READS-BOUNDED] A claim renewal reads the same data rows for 50 and 500 runs.

[criterion:SC-PASS-RUNNOW-JOIN] Run now during a pass joins it. When the pass has no open batch, the relay adds a pending wake batch and returns its run id.
This holds also after the pass published a batch.

[criterion:SC-PASS-QUERY-BOUNDED] The pass query returns one data row for each batch line.
Beside those lines, it reads the same data rows for 5 and 50 batches.

[criterion:SC-TURNON-NEXT-SLOT] When Day dream turns on or its schedule changes after the slot of that day, the first pass starts at the next slot.
Run now still starts a pass at once.

[criterion:SC-RETENTION] Sources remain until user deletion. Capacity accounting and explicit limits precede uploads.
A capacity limit produces a visible held or failed result without buying capacity or discarding retained history.

[criterion:SC-CONTROLS] The user can inspect records, correct memories, resolve proposals, pause capture, unlink, disable routines, suppress, and reverse retained-source suppression.
These controls keep distinct visible states.

[criterion:SC-FORGET] Forgetting excludes the memory and its known evidence from automatic reuse through rebuilds.
The product states its source coverage and semantic limits.

[criterion:SC-COLLATERAL] Suppression preview identifies source ranges and other memories that share them.
Rebuild preserves the stated outcome for unrelated supported memories.

[criterion:SC-DELETE] Scoped deletion invalidates derived copies and blocks stale resurrection.
Outcomes distinguish accepted deletion, active removal, and pending managed cleanup.
Independent exports, provider logs, and backups retain their declared limits.

[criterion:SC-RECAPTURE] Deletion covers source units and revision ranges. New later activity follows capture settings without restoring deleted ranges.

[criterion:SC-LOCALDELETE] Every applicable local archive or deletion entry point states its separate shared-history outcome and authorized deletion path.

[criterion:SC-SURFACES] Applicable web, desktop, mobile, RPC, MCP, and routine paths share authority and destination-permission rules.
Local, relay, and tunnel paths retain those rules.

[criterion:SC-ROLLOUT] Release requires opt-in, compatibility, recovery, capacity, runner isolation, adapter verification, and current change-specific proof.
Existing histories stay untouched until selected import. Paid evaluations and hosted mutations require their separate owner grants.
Old clients and servers keep decoding the routine controls, the status result, and stored pending reasons.

The wire keys of ADR 0014 only expand, and each one is optional.
`GET binding` takes `BindingQuery`. Its optional query key `cursor` holds the JSON text of the machine's `SyncCursor`.
`ClaimRequest.claimGate` marks a server with the claim gate. `EnvironmentBindingView.sync` holds the stored cursor revision and its received time.
`AccountOverview.omitted` counts the rows of each capped overview list.
The `record-ids` account query is a new variant that only new clients send, and its answer is the existing `records` result.
When an old relay rejects it, the page keeps its review items and shows no current memory.
An old relay rejects it with an empty 400. After any other failure of that query, the records list still loads.
Then a review item whose current memory did not load says "Current memory could not load."

[criterion:SC-SYNCED-MONO] For one binding and one epoch, the stored sync cursor revision never goes down, in either commit order of two writes.

[criterion:SC-SYNCED-NONBLOCKING] A failed or conflicting sync cursor write changes no `pull` result and no `binding` result. The relay logs it.
A write that waits on a sync cursor row that another transaction holds gives up after 100 ms.

[criterion:SC-SYNCED-EPOCH] A stored sync cursor from another epoch reads as unknown. A write in the head epoch replaces it.

[criterion:SC-SYNCED-BINDING] `binding` stores the `cursor` query key only when it equals the head epoch, revision and `headChangeId` that it read.
A stored cursor from another binding, or for a revoked or relink-required environment, reads as unknown.

[criterion:SC-SYNCED-SNAPSHOT] A completed snapshot stores no sync cursor. The next `binding` at the snapshot position stores it.

[criterion:SC-SYNCED-RATE] Each binding stores its sync cursor at most once for each new revision. Ten caught-up pulls send one write.

[criterion:SC-MIGRATION-ORDER] `pull` and `binding` succeed whether the sync cursor table exists or not.

[criterion:SC-MIGRATION-ADDITIVE] The sync cursor and day dream pass migrations add tables and columns and rewrite no table. Old-shape inserts still succeed.
The pass backfill sets `published_time` to the last staged time of each source.

[criterion:SC-ROLLOUT-OLDCLIENT] The overview returns the stored cursor in `EnvironmentBindingView.sync`, and `lastSyncedRevision` stays null.

[criterion:SC-ROLLOUT-PASS-OLDCLIENT] Each day dream pass key is optional, so v0.1.15 payloads decode unchanged.
The too-large detail appears only on an ineligible skip with reason budget. The v0.1.13 to v0.1.15 page model run is in the PR.
The overview leaves out a pass batch that waits.
It sends `dueNow` only when the pace is open and no batch of the running pass holds a live lease.

[criterion:SC-ROLLOUT-NEWCLIENT] A new client that reads an overview without `sync`, `readAt` or `omitted` shows unknown sync state and every listed deletion.
It shows the count of deletions that a new overview leaves out.

[criterion:SC-DAYDREAM-GATE] The relay answers a claim without `claimGate` with nothing due and a `nextDueAt` one day after the relay time.
It answers before it reads any account row. A claim with `claimGate` keeps the bounds of ADR 0013 and follows the pace and the passes of ADR 0015.
It logs "relay shared context claim without claim gate" for each unmarked claim, so the day dream canary counts only marked claims.

## Shared context page

[ADR 0007](../docs/adr/0007-the-shared-context-page-keeps-no-state-in-the-url.md) records why the page keeps no state in the URL.

[criterion:SCP-ENTRY] The sidebar item, settings search under any scope, and old `#shared-context` links open `/settings/shared-context`.
No dialog backdrop remains after the press, and every Settings control still takes its click.

[criterion:SCP-STATE] Each account view kind has its own title, and a refresh keeps the ready page.
Capture, link, and deletion states have distinct labels in words, not only distinct tones.

[criterion:SCP-PAGE-OPEN-INSTANT] Settings > Shared context shows the last overview of the app session at once and refreshes it in the background.
The client keeps each overview of a relay session in a session-partitioned cache with a 10-minute idle TTL, also one that only Settings read. A sign-out or a new relay session drops it.
A page open and each refresh of an open page show the newest kept overview, also while a records or import read waits or fails.
The kept records list shows beside it only when its overview matches the coherence wave, `accountRevision` (when present) and review and plan proposal counts. The kept import approvals show beside each overview once opened.
The page shows no loading row. Opening Settings root starts one overview read and no records or import read; opening the Shared context page starts overview and records in parallel with lazy import approvals.
The page is ready from the overview alone. The records, import approvals and older suppressions load and fail inside their own sections.

[criterion:SCP-PASS-ROW] The page shows one row per pass with "N of M processed" and the batches under Input outcomes.
A waiting batch shows "Queued", and Run now shows "Day dream is running" during a pass. The older-runs note counts no hidden batch.
A queued pass that waits for the pace says when its next batch starts, and it names the day when that is not today.

[criterion:SCP-OFFLINE] Account controls stay enabled when every environment is offline.
An environment action shows the reason it is unavailable. An unpaired environment shows its relay label or a short identity, never a raw key.

[criterion:SCP-REQ] An agent request to delete, forget, decide a plan, or resolve a review shows a fresh preview before approval.
Every other request shows its full text first. Each request row names its proposer and environment.
An import request tells the user to reject it after their own import.

[criterion:SCP-REVIEW] Review items show under To review with Accept and Dismiss, and with Keep current when they contest a memory.
Needs your review counts them and leads to that list.

[criterion:SCP-DAYDREAM] A model check shows, for each environment, the text generation model that day dream uses there, or the reason it has none.
The check uses any project on each environment. An environment with no project, or with another blocker, shows its own reason.

[criterion:SCP-PROJECT] Creating a shared project states that the project stays.
Linking a project shows a hint until a shared project exists.

[criterion:SCP-ENV] An environment that needs a relink says how to link it again in CoCode Connect, offers Unlink, and shows its sync freshness once a check reports it.

[criterion:SCP-COPY] "Add memory" creates a user correction, and its row shows "Your memory".

[criterion:SCP-A11Y] Each repeated control name includes its row title, and each switch names its target.

[criterion:SCP-DESTROY] A destructive account action confirms with its stated consequence.
Forget and delete confirm only the digest of a fresh preview. A stale preview removes Confirm.

[criterion:SCP-FLOW] A flow step stays open through a rejected receipt or a failed call.
While a call is pending, Escape and a second press do nothing.
Every way that a step closes leaves no backdrop or popup. Escape closes only the flow dialog, and focus returns to the opener.

[criterion:SCP-SWITCH] A flow step or model check never sends or applies under another account session.
A token refresh for the same account keeps the open step.

[criterion:SCP-PERM] An environment action runs only on a connected environment where the client holds the needed scope.
A model check calls each eligible environment once per press and names each skipped environment.

[criterion:SCP-FILTER] Records of an older filter never show under a newer filter.

[criterion:SCP-FILTER-PENDING] While a filter loads, the loaded rows keep the filter label that they loaded with.
The page drops a late answer for an older filter.
When the new filter fails to load, that filter shows as pressed and the failure row replaces the older rows.

[criterion:SCP-ACTION-REFRESH] A control that changes records refreshes both the overview and the records in one coherence wave.
The page shows each review count beside the list that matches that wave and count, so the count equals the list length.
A cold page mount starts overview and records in parallel without eager import-grants. When the overview fails, the page keeps the shown lists, and the next filter or page loads the overview again.

[criterion:SCP-REVIEW-CURRENT] A review item that contests a memory shows that memory, also under To review, where the page holds no memories.
A records page sends one `records` query and at most one `record-ids` query, for the distinct contested records that are not on the page.
The records page size equals the `record-ids` cap, so one query covers each page.

[criterion:SCP-ROW-LOCK] On iOS, while a flow call runs, the flow controls of every row are disabled, so the page drops no press without feedback.
The row that started the call is the busy row.

[criterion:SCP-ROW-RELOAD] On iOS, the row that started a control stays busy until the reload after that control lands.
This also applies when the user accepts the control in a sheet.
A refresh alone leaves every row enabled, and a later refresh does not mark that row busy again.
On web, the controls stay disabled after a control until the reload after it lands, also after a dialog saves it.
The page then returns focus to the control, and a refresh alone leaves the controls enabled.

[criterion:SCP-SYNC-WORDS] Each environment row maps its sync state to one predicate on data that the client has.
On open, only the relay-backed states unknown, current and behind show. Held and unreachable show only after a Check, with the time of that Check.
A revoked environment shows unknown, also after a Check.
The Check badge on a row uses the same predicate as a sync line from that Check.
When the sync line does not come from that Check, the badge shows the time of its Check.

[criterion:SCP-SYNC-COUNT] An environment row shows no count of account changes, because internal account revisions do not map one-to-one to visible user items.

[criterion:SCP-SYNC-TIME] A received time counts back from `overview.readAt`, never from the client clock, and the row names that read time.

[criterion:SCP-CHECK-WINS] A Check that reads after the stored received time wins at any revision.
An earlier Check, a Check at that time, or a Check with no time leaves the stored state.
The page moves the received time to the client clock with the overview load time before it compares the two times.
Web and iOS show the Check time of an environment once, as the page model writes it in the sync detail or in `LocalCheck.time`.

[criterion:SCP-USAGE] Archive usage states the used and limit amounts as text, and its tone comes only from `usage.state`.
A missing limit has its own sentence, and an empty archive gives zero used bytes.
With a missing limit, the usage badge names no limit. It shows only when uploads are paused.
Each byte amount on the page, also the import review volume and the archive limit field, uses the 1024-based KB and MB of the sibling settings pages, with KB below 1 MB and MB above it.
Each number has its unit.
A non-empty amount never reads as zero.

[criterion:SCP-METER] The web page draws archive usage and tunnel usage with one `Meter` from `components/ui`.
The meter states its amount as text, and its fill is as wide as the used share, with no fill at zero.
Archive usage with no limit shows its sentence once and no meter.

[criterion:SCP-CONFIRM-ROLE] On the web page, a destructive confirm or preview step opens as an alert dialog with a destructive confirm button.

[criterion:SCP-COPY-RECEIVE] The Environments section under Devices and sync states that each environment on the account keeps a local copy of all shared context.
It also states that agents there read only the projects linked on that environment.

[criterion:SCP-CAP-REACH] Every item that a control acts on stays reachable on the page. Control lists stay uncapped until paging exists.

[criterion:SCP-PERF] The page opens on Overview and memories with two parallel relay queries (`overview` with `summary: true` and `records`) and no status call, plus the `record-ids` query of SCP-REVIEW-CURRENT when it applies.
Import approvals stay lazy until Sources and Day dream opens, and older suppressions stay lazy until disclosed under Devices and sync on relays that advertise `capabilities.suppressionPages`.
In-context thread, project, and environment controls read the cached overview only and start no list queries.
After the overview loads, a filter or a records page sends one `records` query and that `record-ids` query, and an imports page sends one query. The page never polls.
The destination chooser shows a capped list grouped by environment, and a search narrows it.

## S1 performance overhaul (ADRs 0022 to 0024)

[ADR 0022](../docs/adr/0022-shared-context-bounded-reads-and-quiet-heads.md) records the bounded relay reads, quiet heads, worker retry gates, `freshView` withholding, session-partitioned client caches, row-level locks and debounced fenced folder browse (`SCO-S1-MIGRATION-RECOVERY`, `SCO-S1-MIGRATION-LOCKS`, `SCO-S1-COPY-FANOUT`, `SCO-S1-OVERVIEW-COHERENCE`, `SCO-S1-QUIET-STAGE`, `SCO-S1-QUIET-LEASE`, `SCO-S1-FRESH-VIEW-RACE`, `SCO-S1-RETRY-TRANSITION`, `SCO-S1-RENEW-RETRY`, `SCO-S1-CACHE-SESSION`, `SCO-S1-REPLAY-REFRESH`, `SCO-S1-CHECK-SCOPE`, `SCO-S1-BROWSE-TARGET`).
[ADR 0023](../docs/adr/0023-shared-context-utf16-keyset-order.md) records SQL UTF-16 keyset order for `snapshot` and `workScopes` (`SCO-S1-SNAPSHOT-RESUME`, `SCO-S1-TOPIC-OVERFLOW`).
[ADR 0024](../docs/adr/0024-shared-context-summary-overview-and-suppression-pages.md) records opt-in `summary: true` overview mode, suppression paging, full-selection `account-archive` preview digests and parallel page loading (`SCO-S1-SUPPRESSION-CURSOR`, `SCO-S1-SUMMARY-DETAIL`, `SCO-S1-PREVIEW-WITNESS`, `SCO-S1-PARALLEL-LISTS`).

## S2 clarity, direct controls and cross-surface parity (ADR 0025 & ADR 0007 amendment)

[ADR 0025](../docs/adr/0025-shared-context-direct-controls-and-thread-capture.md) and the [ADR 0007](../docs/adr/0007-the-shared-context-page-keeps-no-state-in-the-url.md) amendment record direct-only controls (`rename-shared-project`, `set-thread-capture`), per-thread capture exclusion with its monotonic relay/server fence and rollback hold, live `guestShareExpiresAt` projection, verified local deletion notices, three in-memory Settings views with one-shot session-scoped focus handoff, and Topic vocabulary and user docs parity (`SCO-S2-DIRECT-AUTH`, `SCO-S2-RENAME-CAS`, `SCO-S2-CAPTURE-COMMIT`, `SCO-S2-CAPTURE-SYNC`, `SCO-S2-CAPTURE-STAGE-RACE`, `SCO-S2-CAPTURE-ROLLBACK`, `SCO-S2-CAPTURE-HISTORY-SIZE`, `SCO-S2-CAPTURE-CONFIRMATION`, `SCO-S2-INHERITED-CAPTURE`, `SCO-S2-GUEST-EXPIRY`, `SCO-S2-LOCALDELETE-UNKNOWN`, `SCO-S2-LOCALDELETE-TARGET`, `SCO-S2-FOCUS-HANDOFF`, `SCP-VOCAB`).

## S3 capture, hydration, Day dream, briefs and MCP authority (ADR 0026 & ADR 0015 amendment)

[ADR 0026](../docs/adr/0026-shared-context-capture-hydration-briefs-and-mcp.md) and the [ADR 0015](../docs/adr/0015-day-dream-works-through-recent-captures-in-bounded-passes.md) amendment record `layerCapture` wiring below provider hydration, Claude native capture with durable dedup, interrupted-stream retention preserving ADR 0017's prune floor, typed provenance and observation boundaries, 256 KiB UTF-8 fragment integrity, CAS single-ref `sourceBody` hydration, Day dream missing-body recovery, bounded context records, per-element candidate validation across all text-generation adapters, atomic terminal-failure pass advancement, legacy correction matching, all-10-provider briefs with Topic authority, retrieval/turn channel separation with monotonic stale reset barriers, compact disambiguated citations, `DirectTool`-derived MCP discovery with 6-command `AgentProposalCommand`, and `reviewedPreviewDigest` proposal approval binding (`SC-CAPTURE-WIRED`, `SCO-S3-CAPTURE-DEDUP-RECOVERY`, `SCO-S3-INTERRUPTED-PRUNE`, `SCO-S3-PROVENANCE-BOUNDARY`, `SCO-S3-FRAGMENT-INTEGRITY`, `SCO-S3-HYDRATE-AUTHORITY`, `SCO-S3-HYDRATE-ANSWER`, `SCO-S3-DAYDREAM-MISSING-BODY`, `SCO-S3-DAYDREAM-CONTEXT-SCOPE`, `SCO-S3-DAYDREAM-ELEMENT-VALIDATION`, `SCO-S3-PASS-ATOMIC-ADVANCE`, `SCO-S3-LEGACY-CORRECTION`, `SCO-S3-TOPIC-AUTHORITY`, `SCO-S3-DELIVERY-RESET-RACE`, `SCO-S3-BRIEF-RECEIPT`, `SCO-S3-MCP-EXPOSURE-AUTH`, `SCO-S3-REVIEWED-DIGEST`).

[criterion:SC-RECORDS-BOUNDED] A `records` query reads at most `min(limit, 500) + 1` record rows.

[criterion:SC-RECORDS-EQUIV] A keyset page on `record_id` returns the same records and `next` as the old filter.
A project filter keeps the account-scope records.

[criterion:SC-OVERVIEW-READS] `overview` reads no record body, and it counts the inputs of each listed run in SQL.
It reads the same number of rows for 50 and 500 records, deletions, runs, deleted shared projects or run inputs with no outcome.
It lists the 50 newest deletions, and `omitted.deletions` counts the others. Control lists stay uncapped.

[criterion:SC-RELAY-READS] Each bounded relay read has a data row control at two account sizes.
A `record-ids` query reads only the asked active records of the account, at most one row for each id and at most 50 ids.
