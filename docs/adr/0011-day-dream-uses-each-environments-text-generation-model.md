# 0011. Day dream uses each environment's text generation model

Status: Accepted
Date: 2026-11-09

## Context

[ADR 0003 D4](./0003-shared-context-uses-account-authority-through-the-relay.md) required a selected model profile with enforced restrictions, numerical bounds, and fidelity evidence before day dream ran.
The relay and the server each held a catalog of qualified profiles.
Both catalogs were empty in production, so no profile qualified.
The relay refused to turn day dream on, no environment claimed a run, and the relay created no nightly run.
The page offered "Find qualified models", which found none.

Thread titles already pick their model on each environment.
They read the machine-level text generation setting. A disabled provider in that setting gets a fallback.
`TextGeneration` also replaces a provider that cannot run or that used up its usage window with a ready one.
API text generators run through the same path.
On 2026-11-09 the owner asked that day dream select its model the same way.

### D1. Day dream runs with the environment's default text generation model

On each environment, `DistillRunner` reads `textGenerationModelSelection` from the server settings and calls `generateSharedContextProposals` on `TextGeneration`.
`makeTargetResolver` resolves the provider or the API text generator for this operation and for every other text generation operation.
So day dream and thread titles get the same selection and the same fallback.
Project overrides do not apply, because a day dream run serves the account and not one project.

The status RPC reports the provider and the model that will run, or the reason that no model can run.
The page shows that for each environment after the user presses Check models.
Web names the setting. Mobile has no model picker, so its copy says to change the model on web or desktop.
The relay holds no model authority, because it cannot examine the model that an environment reports.

### D2. Each run starts in a fresh empty temporary directory and keeps every output check

Each distill call makes a scoped directory with the prefix `cocode-day-dream-` and passes it as the working directory.
The call asks for no checkout investigation and sends no attachments.
`DistillRunner` keeps bundling, runtime and echo exclusion, input masking, the prompt envelope, one permit, and the timeout.
After masking it decodes the output strictly, with excess properties as errors, and runs `hasSelectedEvidence` and the claim fingerprints.
`DAY_DREAM_BOUNDS` holds the input, output, and time budgets for both the relay and the server.
Both sides measure the output as `stableStringify` of the candidates.

### D3. An environment claims only when it can run, and a rejected batch ends its claim

The relay grants a claim when the routine is on and the account binds the environment credential.
The environment must also have an active project link, and it must ask.
`routineOnce` asks only when its synced cache has an active link for the environment, its model status is ready, and a run can be due.
A run can be due when a local journal exists, or when a synced run is pending or claimed by this environment.
A run can also be due when the time passed the `nextDueAt` of the last `nothing-due` answer.
A pending run takes its reason from the current controls when the relay reads it.

The relay can reject a whole batch for a reason other than a stale claim or a disabled routine.
Then the server publishes once more under the key `shared-run:<runId>:<epoch>:failed`, with every selected input failed.
It reports the run as failed and never calls the model again under that claim epoch.

### D4. The wire change only expands, and a later plan contracts it

Old servers decode routine controls with a required `profile` key. Old clients decode the status result with a required `distillOffers` key.
This change keeps `RoutineSettings.profile` and `set-routine.profile` on the wire. It decodes any old value and always encodes null.

It keeps `distillOffers` as an empty list, and it adds `dayDream` as an optional key.
The old pending reasons `no-profile` and `unqualified-profile` decode as `routine-disabled` when the routine is off, and as `no-eligible-environment` when it is on.
The [relay migration](../../infra/relay/migrations/postgres/20261109200000_day_dream_without_profile/migration.sql) rewrites the stored controls and pending runs in the same way.
A later plan removes the `profile` and `distillOffers` keys after the minimum supported server and client versions include this change.

#### Formal claim

The routine branch of [SharedContext.tla](../../.astack/models/SharedContext.tla), with its [config](../../.astack/models/SharedContext.cfg), comes from [SharedRoutine.tla](../../.astack/models/SharedRoutine.tla).
`ready` holds the workers whose text generation model resolves. `ModelChange` changes that for a worker before its first claim.
`Claim` requires `worker \in state.ready` and records `claimReady`.
`ClaimByReadyWorker` says that each claimed run has an owner that was ready when it claimed.

`PublishRejected` ends an attempt and fails every input of its result.
`RejectionTerminal` says that a rejected worker computed once under its claim and failed every input.
`RejectedPublishesNoEffects` says that a rejected attempt publishes no effects.
`RoutineClaimsFenced`, `PublicationAuthority`, `ReceiptAtomic`, `OneLogicalPublication`, and `CoverageRetained` still hold.

A `Claim` without the readiness guard violates `ClaimByReadyWorker`.
The safety model needs no fairness assumption.

#### Category composition

The artifact arrow `status` maps `TextGenerationSettings` to `DayDreamReadiness`. It reads settings and provider snapshots and does not change them.
The artifact arrow `claim` maps `ClaimRequest` to `ClaimResult` through the relay.
The artifact arrow `distill` maps `DistillRequest` to `DistillOutput`. It gives the model a scoped temporary directory and removes that directory after the call.

The artifact arrow `routineOnce` maps `ActivePartition` to `RoutineStep`.
It runs `status`, then `claim`, then `distill`, then publication, in that order, and stops at the first step that cannot continue.
The contract declares no custom composition, identity operator, functor, or monad. All eight category laws are inapplicable.

#### Implementation correspondence

`ModelChange` maps to a change of `textGenerationModelSelection` or of provider state on one environment. `status` reads both again on each call.
The `Claim` guard maps to the ready check and to `claimMayBeDue` in [routineOnce](../../apps/server/src/sharedContext/SharedContextWorkers.ts), before the call to `claim`.
`Finish` maps to `distill` in [DistillRunner](../../apps/server/src/sharedContext/DistillRunner.ts).
`PublishRejected` maps to the `terminal` result of `rejectedBatch`, after which `routineOnce` publishes `failedRun`.
`Publish` maps to the publication fence of [SharedContextLedger](../../infra/relay/src/sharedContext/SharedContextLedger.ts).

#### Verification

The [control matrix](../../.astack/shared-context-controls.json) links SC-RUNNER, SC-SCHEDULE, SC-CLAIM, SC-ROLLOUT, and SCP-DAYDREAM to their controls.
`sc-runner-text-generation-model` and `sc-runner-temporary-workspace` run the environment's model in a fresh empty directory.
`sc-daydream-model-shown` checks the status for each runner kind. `sc-routine-claim-gating` and `sc-claim-next-due` check when an environment asks.

`sc-runner-rejected-batch-terminal` checks that a rejected batch fails once with no second model call.
The `sc-rollout-` controls decode old profiles, old controls, and old pending reasons.
The model and the controls do not run a provider CLI.

## Alternatives considered

- Keep qualified profiles and add catalog entries. Each exact model needs a paid qualification run, and the catalogs stayed empty.
- Refuse runners that do not enforce no tools. That brings back a capability gate, and day dream then does not run on Codex.
- Reuse the transcript cleanup operation. Its fixed output schema forces JSON inside a string, so provider schema checks no longer apply.
- Apply project overrides. A run takes inputs from many projects of one account, so no single project applies.
- Remove the old keys in this change. Old servers then cannot decode the controls, and old clients cannot decode the status.

## Consequences

Day dream can run on any environment with a ready text generation model.
The relay cannot tell which model produced a batch. Authority stays in the claim epoch, the lease, the inputs, the evidence, the links, and the enablement fence.
A schedule edit from an old client sends `enabled: false`, so it turns day dream off. A new client can turn it on again.

The owner accepted one residual risk on 2026-11-09.
Codex text generation runs `codex exec -s read-only`, a read-only shell that can read files outside the temporary directory.
It turns off MCP only on a best-effort basis. When `codex mcp list` fails, the configured MCP servers stay on, and no flag turns hooks off.

Thread titles have the same exposure. Other agent runners keep the restrictions that they apply to thread titles, and some keep configured MCP servers.
The inputs hold masked text from the account's own archive. Output must pass strict decode and evidence checks before publication, so a tool call cannot add authority.
