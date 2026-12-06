# 0003. Shared context uses account authority through the relay

Status: Accepted
Date: 2026-11-05

## Context

CoCode projects belong to environments. A user can run the same work through several providers and machines.
Provider sessions contain runtime instructions, tool configuration, and partial native state that cannot define a portable work record.
The relay already authenticates account clients and environments separately.
Clients can reach account controls while environments are offline.

The shared-context archive contains private source history and derived work records.
Changing its account authority or storage contract requires data migration and changes across clients and providers.
The owner selected the existing relay over direct client access to the Supabase Data API.
Postgres holds metadata and bounded body chunks. A separate object store requires its own recovery contract.

## Decisions

### D1. Account controls and environment operations use distinct relay authority

The account owns shared sources, memories, accepted plans, working snapshots, and controls.
Clients send protected controls directly to the relay with their authenticated user session.
An environment can capture, synchronize, claim work, and submit eligible evidence only under an exact active account binding.
A payload cannot grant user authority. Legacy ambiguous environment credentials need a fresh binding.

Thread retrieval also requires the confirmed shared-project link and the current exposure policy.
Generic OAuth and peer MCP grants do not grant shared-memory access.
The [shared-context contract](../../.astack/shared-context-contract.md) states the observable behavior for all applicable callers.

Account authentication protects protocol authority. It cannot stop a process that controls the same operating-system account and its credentials.
CLI-linked environments can hold Supabase session credentials. This decision makes no claim of resistance to their theft.

### D2. Portable records retain evidence without copying source runtime authority

Capture and selected imports preserve source identity, revision, authorship, range, and coverage.
The event transaction freezes source authorship, binding, target, and work scope before queue capture.
Available provider output enters capture before display truncation.
Known runtime instructions stay historical. Derived or unknown assertions cannot grant themselves memory authority.
Corrections and accepted plans derive authority from explicit user controls.
Delivered briefs retain lineage so that copies cannot become independent supporting evidence.

Brief selection uses current records, the relevant snapshot, and bounded recent sources without another model call.
Each destination uses its own checkout, runtime instructions, tools, and credentials.
This separates handoff availability from nightly consolidation and model fidelity.

### D3. Account transactions own revisions, controls, and publication fences

The relay locks the account head before it assigns a revision and holds that lock through commit.
Effects, current records, reference-only change entries, per-input outcomes, and receipts commit within their declared atomic unit.
Local synchronization applies checked state and its cursor together.
Current controls govern hydration, so old change entries cannot replay deleted bodies.

A capture stamp records the last account revision applied by the environment.
A new source can use the deletion revision itself.
Its publication follows the deletion, and tombstones still reject old source identities.

The same authority fences routine claims and rechecks source revisions, corrections, links, deletion, suppression, and enablement before publication.
Claims save the accepted plan revision. Changed plans invalidate dependent results, including results that reuse a plan item key.
Model calls stay outside transactions. A local journal saves execution intent and the completed result before publication.
Lost responses replay that result. Interrupted execution records failure without repeating a model call automatically.
A restored database needs a new epoch and recovered control state before automatic use.
The change log has no automatic trimming. Initial sync and epoch changes use a positioned snapshot.

### D4. Explicit capabilities and bounds govern activation

Capture, historical import, and day dream have separate opt-ins.
Uploads require capacity controls. A routine runs within shared numerical bounds.
[ADR 0011](./0011-day-dream-uses-each-environments-text-generation-model.md) replaces the earlier model profile, its restrictions, and its fidelity evidence with each environment's text generation model.
Missing access or capacity produce visible held outcomes without extra spending.
Provider adapters declare delivery, scoped retrieval, and compaction limits.

#### Formal claim

Finite models check authority, reference-based synchronization, source retention, immutable imports, and routine claim fencing.
They separate abstract safety from concrete SQL locks, filesystem behavior, provider restrictions, and model fidelity.
Implementation controls must test these system edges separately.
Current model bounds, exclusions, and negative controls belong to the feature ChangeProof.

#### Category composition

The pure arrows are `assemble`, `decide`, and `select`.
`assemble` combines scoped evidence, a parsed candidate, and current authority into checked input.
`decide` returns publication, review, rejection, correction preservation, or a plan proposal.
`select` maps an authorized view and context budget to a bounded brief outcome.

Equality compares observable record identities, revisions, decisions, coverage, and selected content.
The proof's pure carrier declares the `decide` arrow without a custom identity or composition operator.
Filesystem reads, authentication, cloud lookup, model calls, persistence, and delivery remain ordered effects at system edges.
This contract adds no custom functor, monad, or generic composition framework.
The typed witness calls the actual pure functions. Business controls test authority preservation and their observable decisions.

#### Implementation correspondence

The account aggregate owns shared controls, source and derived revisions, claims, changes, and publication receipts.
Local state owns durable capture intent, queued operations, cached revisions, and delivery receipts within its exact account binding.
Provider discovery hides source layouts behind immutable selected previews.
The delivery interface hides selection and provenance while preserving destination runtime authority.
The run coordinator hides scheduling and fencing while model calls remain outside transactions.

Deleting these modules moves authority, reconciliation, and provenance rules into each transport and client.
Their interfaces must therefore expose domain actions rather than storage primitives.
Actual function-to-action mappings and unsupported model claims belong to the feature proof after implementation.

#### Verification

The feature [ChangeProof](https://github.com/comonadhq/cocode/blob/d8cb4545c8/.astack/proof.json) links this contract to models, typed witnesses, and implementation controls.
The model is [SharedContext](../../.astack/models/SharedContext.tla), with its [configuration](../../.astack/models/SharedContext.cfg).
The [control matrix](../../.astack/shared-context-controls.json) links the accepted criteria to source-specific tests.
Passing bounded models does not establish code correspondence or model truthfulness.
Source-specific tests cover database roles, concurrent publication, retries, local transactions, source safety, adapter envelopes, and client access.
Integrated journeys use isolated state and the applicable CoCode client verification skills.

## Alternatives considered

- Direct Supabase Data API access moves synchronization and authority rules into each client and complicates environment credentials.
- Native provider session copies carry runtime-specific state and cannot establish independent portable authority.
- A separate object store adds body recovery and deletion coordination before measured archive volume requires it.
- Model-generated briefs add latency and can hide fresh work while no qualified distiller is available.

## Consequences

The relay becomes authoritative for private cross-machine state and must enforce scope despite its privileged database connection.
RLS denies ordinary Data API access to new shared-context tables. The relay still needs explicit account predicates and transaction tests.
All clients can control account data without a live environment. Unreachable local caches reconcile before fresh automatic use.
The archive retains source evidence and explicit limits instead of promising native provider parity or universal forgetting.
