# 0030. Public repository uses environment-scoped secrets, a private upstream mirror, and one bounded credit block

Status: Accepted
Date: 2026-12-01
Supersedes: none
Amends: none

## Context

CoCode was originally a private standalone MIT repository (then `vahaah/cocode`, later transferred to `comonadhq/cocode`), so GitHub Actions billed every CI run and 26-job release.
Making `comonadhq/cocode` public eliminates standard GitHub Actions runner spend and enables free branch and tag rulesets.
Three constraints shape this cutover:

1. Fifteen production secrets and sixteen variables sat at repository scope with unprotected `production` and `testflight` environments. Six jobs in `.github/workflows/release.yml` plus `.github/workflows/release-desktop.yml:build` lacked an `environment:` block or declared `on.workflow_call.secrets` inputs that shadow environment secrets.
2. In-repo `.github/workflows/sync-upstream.yml` failed 7 of 7 runs (6 missing git identity, 1 `GITHUB_TOKEN` lacking `workflows: write` on upstream `.github/workflows/*`). Holding raw `upstream/main` and `upstream-cocode` inside `comonadhq/cocode` also cluttered public branches.
3. `scripts/cocode-rename-check.mjs` (guarded by [ADR 0004](./0004-upstream-integration-preserves-fork-contracts.md) `INT-SELECTION`) rejected upstream brand and legacy home-path names in `README.md`, preventing explicit origin attribution and legacy migration docs.

## Decisions

### D1. Public `comonadhq/cocode` holds zero repository-level secrets or variables and gates deploys through branch-limited environments

`comonadhq/cocode` flips to public in place with intact Git history after purging historical Actions run logs that printed unmasked variables, auditing issues and pull requests, and replacing the live owner UUID in `apps/web/api/releases.test.ts`.
CI, release, relay, and EAS workflows remain in public `comonadhq/cocode` for zero GitHub Actions spend.
All active deployment secrets and variables move into `production` and `testflight` environments restricted to `main` and `v*.*.*` tags, with zero repository-level secrets and zero repository-level variables.

Every job that reads non-`GITHUB_TOKEN` secrets or variables declares `environment: production` or `environment: testflight`.
Reusable workflow callees (`release-desktop.yml:build`, `mobile-eas-production.yml:production`) drop `on.workflow_call.secrets` and bind directly to their environment while trusted caller jobs in `release.yml` (`desktop_mac_arm64`, `mobile_testflight`) pass `secrets: inherit`.
`scripts/workflow-secrets-check.mjs` runs in `ci.yml` Lint and fails any workflow or composite action that violates these boundaries.
`NPM_CONFIG_PROVENANCE` follows repository visibility (`github.event.repository.private == false`) and `publish_cli` binds to `environment: production` to align with npm Trusted Publishing.

[criterion:PUB-SECRETS-1] `scripts/workflow-secrets-check.mjs` exits 0 on `.github/workflows/` and `.github/actions/` and rejects any custom secret or variable outside `production` or `testflight`, any `on.workflow_call.secrets` block, and any custom secret or variable under untrusted triggers.

### D2. Private `comonadhq/cocode-upstream` owns upstream mirroring, raw mirror refs, and scheduled sync automation

Private repository `comonadhq/cocode-upstream` stores `upstream/main` (raw mirror of `https://github.com/pingdotgg/t3code`), `upstream-cocode` (renamed synthetic history), the daily scheduled sync workflow, stop-gate issue tracking, and internal Comonad topology runbooks (`supabase-setup.md`).
Public `comonadhq/cocode` deletes `upstream/main`, `upstream-cocode`, `scripts/sync-upstream.sh`, and `.github/workflows/sync-upstream.yml`, keeping only `main`.

The mirror workflow runs `scripts/cocode-rename.mjs` and `scripts/cocode-rename-check.mjs --mirror` from `comonadhq/cocode@main` inside a tokenless preparation step.
A dedicated GitHub App (`cocode-mirror-bot`), installed only on private `comonadhq/cocode-upstream` with `contents: write` and `workflows: write`, mints a short-lived token only for the atomic push step.
Stop-gates halt without pushing and open a deduplicated `mirror-blocked` issue on upstream history rewrite, `LICENSE` SHA-256 drift, rename error, or residual violations; a later clean push closes resolved issues using `GH_TOKEN`.

### D3. `README.md` permits upstream origin and legacy migration text only inside one bounded credit block

`scripts/cocode-rename.mjs` and `scripts/cocode-rename.rules.json` remain in `comonadhq/cocode` as the single rename source of truth.
`README.md` stays scanned by `scripts/cocode-rename-check.mjs`, with one path-scoped `boundedBlocks` rule allowing `<!-- upstream-credit -->` through `<!-- /upstream-credit -->` (exact count 1 in fork mode) to name the upstream project (`https://github.com/pingdotgg/t3code`), state unofficial non-affiliated fork status, and document legacy home-directory and environment-variable migration.
`cocode-rename.mjs` preserves bounded blocks during `rewriteTree`, fails in fork mode when `README.md` is absent or markers are malformed, and supports `--mirror` mode for `comonadhq/cocode-upstream`.

[criterion:PUB-CREDIT-1] `scripts/cocode-rename-check.mjs` exits 0 on `README.md` with 1 closed `<!-- upstream-credit -->` block and rejects 0, 2, unclosed, or stray markers, missing `README.md` in fork mode, and forbidden identifiers outside the block.

#### Formal claim

`CheckPr` passes a candidate PR only when both `SecretsGate(pr.wf)` and `CreditGate(pr.rm)` hold, and `MergePr` updates `mainWf` and `mainRm` only when `ciCheck = "pass"`. Then `MainSecretsScoped`, `MainCreditBounded`, and `UntrustedNeverGetsSecrets` hold in every reachable state of [PublicReleaseBoundary.tla](../../.astack/models/PublicReleaseBoundary.tla) with [PublicReleaseBoundary.cfg](../../.astack/models/PublicReleaseBoundary.cfg). Replacing `/\ SecretsGate(pr.wf)` with `/\ TRUE` in `CheckPr` admits an untrusted-trigger workflow with secrets and violates `UntrustedNeverGetsSecrets`.

#### Category composition

The carrier is an artifact preservation contract over two independent pure boundary arrows:

- `findWorkflowSecretViolations` maps `WorkflowFile[]` (`.github/workflows/*.yml` and `.github/actions/**/*.yml`) to `WorkflowSecretViolation[]` with zero effects.
- `findBoundedBlocks` maps `(text, relativePath, rules)` to `BoundedBlockResult` (`{ spans, violations }`) with zero effects.

Equality compares violation lists and bounded spans structurally by value. Neither arrow composes with the other, and no custom composite, functor, or monad is declared, so all eight algebraic laws remain not applicable.

#### Implementation correspondence

- `findWorkflowSecretViolations` in [workflow-secrets-check.mjs](../../scripts/workflow-secrets-check.mjs) corresponds to `SecretsGate` in `CheckPr`.
- `findBoundedBlocks` and `findViolations` in [cocode-rename.mjs](../../scripts/cocode-rename.mjs) correspond to `CreditGate` in `CheckPr`.
- The CI `lint` job in [ci.yml](../../.github/workflows/ci.yml) runs both scripts before `Setup Vite+` and feeds the required `Check` status before `MergePr`.

#### Verification

The finite model is [PublicReleaseBoundary.tla](../../.astack/models/PublicReleaseBoundary.tla) with [PublicReleaseBoundary.cfg](../../.astack/models/PublicReleaseBoundary.cfg). The control matrix is [public-release-controls.json](../../.astack/public-release-controls.json), linking `PUB-SECRETS-1` to `[control:workflow-secrets-boundary]` in [workflow-secrets-check.test.mjs](../../scripts/workflow-secrets-check.test.mjs) and `PUB-CREDIT-1` to `[control:readme-credit-bounded]` in [cocode-rename.test.mjs](../../scripts/cocode-rename.test.mjs).

## Domain and effects

Terms. none

```domain
context ReleaseDelivery
agg  PublicBoundary @ scripts/workflow-secrets-check.mjs: WorkflowPolicy, Check -> BoundaryChecked
agg  CreditBlock @ scripts/cocode-rename.mjs: BoundedBlockRule, Scan -> ViolationsFound
inv  PB1 PublicBoundary: every non-GITHUB_TOKEN secret or var runs only in production or testflight with no untrusted trigger or unguarded caller
inv  CB1 CreditBlock: README.md carries exactly 1 closed upstream-credit block and 0 forbidden identifiers outside it
cap  GitHubActions [fs-read] @ scripts/workflow-secrets-check.mjs: readWorkflowFiles(read)
step findWorkflowSecretViolations : WorkflowFile[] -> Violation[]
step findBoundedBlocks : (string, string, Rules) -> BoundedBlockResult
law  L1 PB1 any custom secret or var outside production or testflight returns a violation   check: prop workflow-secrets-boundary
law  L2 CB1 missing, duplicate, or unclosed credit markers or outside leaks return a violation   check: prop readme-credit-bounded
rung R2
```

## Consequences

- Standard GitHub Actions CI and release runners drop to zero monthly spend on public `comonadhq/cocode`, and `protect-main` plus `protect-release-tags` rulesets become available without billing stops (resolving Issue #60).
- Repository-level secret and variable leaks to fork pull requests become structurally blocked by both GitHub Environments and `scripts/workflow-secrets-check.mjs`.
- Selective upstream imports fetch `comonadhq/cocode-upstream` as a second Git remote instead of reading mirror branches from `origin`.
- GitHub Releases become publicly readable while `code.comonad.co.uk` and the CoCode Connect relay retain Supabase allowlist authentication.

## Alternatives considered

- Move release, relay, and EAS workflows and all 15 secrets to a private ops repository so public `comonadhq/cocode` holds zero secrets (as in `vahaah/stanene`). Rejected because moving 26-job releases and per-merge deploys into a private repo continues paid GitHub Actions runner spend.
- Rewrite Git history with `git-filter-repo` or publish a fresh standalone repository. Rejected because `gitleaks` found zero real credentials across tracked files and 282 fork commits, and rewriting or replacing the repo breaks 22 existing releases, commit links, and installed client update paths.
- Push `upstream-renamed` and auto-open `sync/upstream` pull requests directly into public `comonadhq/cocode` (exact `vahaah/stanene-upstream` flow). Rejected because CoCode diverges heavily from upstream and integrates changes via audited selective imports ([ADR 0004](./0004-upstream-integration-preserves-fork-contracts.md)), so auto-PRs would clutter branches and conflict routinely.
- Exempt `README.md` completely in `scripts/cocode-rename.rules.json` and add a separate credit checker. Rejected because it splits identifier-gate ownership across two scripts and stops upstream mirror sync from renaming `README.md`.
