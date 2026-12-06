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

## Dependency changes

Upstream installs with pnpm, and CoCode installs with Bun ([ADR 0038](../adr/0038-cocode-installs-with-bun-while-upstream-stays-on-pnpm.md)). An import keeps none of upstream's `pnpm-lock.yaml`, `pnpm-workspace.yaml` or `.pnpmfile.cjs`. When the merge conflicts on one of them, keep the CoCode side, which has no such file.

To see the dependency changes of the import range, run this on `upstream/main` in the mirror:

```sh
git diff <from>..<to> -- pnpm-workspace.yaml
```

Port each change by hand:

| `pnpm-workspace.yaml` key  | CoCode location                                                                                    |
| -------------------------- | -------------------------------------------------------------------------------------------------- |
| `packages`                 | `workspaces.packages` in the root `package.json`                                                   |
| `catalog`                  | `workspaces.catalog` in the root `package.json`                                                    |
| `overrides`                | `overrides` in the root `package.json`. A `"-"` value becomes `"file:./patches/empty-package"`     |
| `packageExtensions`        | `packageExtensions` in the root `package.json`, with an exact version for a `catalog:` value       |
| `patchedDependencies`      | `patchedDependencies` in the root `package.json`, with the patch file in `patches/`                |
| `allowBuilds`              | `trustedDependencies` in the root `package.json` for a `true` entry. A `false` entry needs no line |
| `minimumReleaseAgeExclude` | `minimumReleaseAgeExcludes` in `bunfig.toml`, with exact versions                                  |
| `publicHoistPattern`       | `publicHoistPattern` in `bunfig.toml`                                                              |
| `peerDependencyRules`      | `ALLOWED_PEER_MISMATCHES` in [`scripts/commit-checks.ts`](../../scripts/commit-checks.ts)          |

Then run `vp i`, which runs `bun install` and updates `bun.lock`, and commit `bun.lock` with the port. `vp run check:changed` fails on a patch that matches no installed package and on an unmet peer outside the allowed pairs. JSON holds no comments, so add the reason of each new pin to [dependency pins](../internals/dependency-pins.md).
