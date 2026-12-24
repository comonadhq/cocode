# Upstream sync

CoCode originates from [`https://github.com/pingdotgg/t3code`](https://github.com/pingdotgg/t3code). Because the fork renames product identifiers across the tree, it does not merge raw upstream commits directly into `main`.

## Private mirror repository

Raw upstream mirroring and daily scheduled sync automation live in the private companion repository `comonadhq/cocode-upstream` ([ADR 0030](../adr/0030-public-repo-environment-secrets-and-private-upstream-mirror.md)):

- `upstream/main` mirrors raw upstream `main` without modification.
- `upstream-cocode` carries a synthetic history where each commit tree is upstream `main` rewritten by `scripts/cocode-rename.mjs`, with the previous `upstream-cocode` commit as its parent so diffs isolate behavioral changes from identifier renames.

Keeping mirror branches and sync automation inside `comonadhq/cocode-upstream` keeps public `comonadhq/cocode` clean on `main`.

## Single rename source of truth

`scripts/cocode-rename.mjs`, `scripts/cocode-rename-check.mjs`, and `scripts/cocode-rename.rules.json` remain in `comonadhq/cocode` as the single rename source of truth.

The mirror workflow fetches the scripts and rules from `comonadhq/cocode@main`, rewrites the upstream snapshot in a tokenless step, and validates the output with `node scripts/cocode-rename-check.mjs --mirror`. Mirror mode skips fork-only checks and `README.md` credit-block presence requirements while still failing on residual upstream identifiers.

## Selective upstream imports

Maintainers import selected upstream changes from `comonadhq/cocode-upstream` rather than merging upstream wholesale. Every import records the raw upstream commit range, builds a renamed merge baseline when synthetic ancestry differs, and preserves CoCode's fork contracts ([ADR 0004](../adr/0004-upstream-integration-preserves-fork-contracts.md)).

Use the [sync-upstream skill](../../.agents/skills/sync-upstream/SKILL.md) for the audit, selection and release checks.
Keep the reviewed stable endpoint, later exceptions and deferred work in the private maintainer record.
A successful mirror refresh only establishes source availability.

### Upstream scenarios

Upstream proves many fixes with a [scenario](../operations/scenarios.md). No CI job runs them, here or upstream, so a missing scenario causes no failure.
In each sync, compare `scripts/scenarios/*.e2e.ts` in the renamed snapshot with the same folder in CoCode. Give each new scenario one decision in the maintainer record:

- **Port**: CoCode ships the behavior. Run the scenario against a local build before it enters the repository. Update stale steps, but keep the assertion that states the behavior.
- **Covered**: a CoCode test already fails for the same defect. Name the test. To prove it, undo the fix and see that test fail.
- **Leave out**: CoCode does not have the feature. Name the exclusion rule.
