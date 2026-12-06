# 0038. CoCode installs with Bun while upstream stays on pnpm

Status: Accepted
Date: 2026-12-06
Supersedes: none
Amends: none

## Context

CoCode imports selected upstream changes ([ADR 0004](./0004-upstream-integration-preserves-fork-contracts.md)), and upstream installs with pnpm.
`vp` (Vite+ 1.8.0) can drive pnpm or Bun through `packageManager` in the root `package.json`.
A Bun probe migrated `pnpm-lock.yaml` in 2.9 s.
Its cold install took 17.4 s, and its warm reinstall took 3.1 s.
pnpm took 8.4 s with a warm store.

The probe skipped all 13 `"-"` overrides and the one `packageExtensions` entry with a warning.
It installed 3 copies of `vitest`, where pnpm installs 1.
Bun has no strict peer mode. `pnpm-workspace.yaml` set `strictPeerDependencies: true`.

Upstream stays on pnpm.
In three months, 446 of 13332 upstream commits touched `pnpm-lock.yaml`, and 167 touched `pnpm-workspace.yaml`.

## Decisions

### D1. Bun is the package manager of the repo tooling

`packageManager` pins `bun@1.4.5`, and `vp i` installs with it.
The root `package.json` holds the workspaces, the catalog, the overrides, the patches, the package extensions and the trusted dependencies.
[`bunfig.toml`](../../bunfig.toml) holds the isolated linker, the release age with its exact-version exceptions, and the hoist pattern.
Each install in CI, release, Vercel and EAS uses a frozen lockfile.
They all use Bun 1.4.5, because `.bun-tag` names differ across Bun versions.
Node stays the runtime of the apps, the CLI executable and the repo scripts.

### D2. An empty stub package replaces each `"-"` override

Bun skips the `"-"` override value, which removes a dependency edge in pnpm.
Each of the 13 edges points at `file:./patches/empty-package` instead.
Bun also ignores a `catalog:` value in `packageExtensions`, so the `@effect/vitest` extension names the exact `vite-plus` version.
The isolated linker installs 3 `vitest` peer copies.
5526 tests pass with them, and no resolved version differs from the pnpm lockfile.

### D3. An install check replaces the strict peer mode

The install check in [`scripts/commit-checks.ts`](../../scripts/commit-checks.ts) resolves a temporary copy of the manifests with Bun.
`check:changed` and CI run it.
It fails on an unmet peer outside the pairs in `ALLOWED_PEER_MISMATCHES`.
These are the peer rules that `pnpm-workspace.yaml` held.
It also fails on a patch that matches no installed package and on a patch of a fork tarball.

### D4. An upstream import ports dependency changes by hand

An import drops upstream's `pnpm-lock.yaml`.
It ports each `pnpm-workspace.yaml` change into the root `package.json` or `bunfig.toml`, and then runs `bun install`.
[Upstream sync](../cocode/upstream-sync.md#dependency-changes) gives the map from each pnpm key to its CoCode location.
[Dependency pins](../internals/dependency-pins.md) keeps the reason of each pin, because JSON holds no comments.

## Domain and effects

Terms. none

```domain
context Tooling
cap  Install [spawn, fs-read, fs-write, network] @ scripts/commit-checks.ts: install(write)
step checkInstall : void -> Eff<Install, never, (boolean, string)>
rung R2
```

## Consequences

- The warm install takes 3.1 s instead of 8.4 s.
- Each upstream import that touches dependencies needs a manual port. Approximately 1 in 30 upstream commits touches the lockfile.
- Peer problems surface in `vp run check:changed`, not in the install. Bun reports an unmet peer only when it links a fresh resolution with `--verbose`.
- The reasons for the pins move from YAML comments to a documentation page, which can drift from `package.json`.
- A Windows install no longer adds the Linux x64 glibc binaries that a WSL backend reads from a shared `node_modules`. `.pnpmfile.cjs` added them, and Bun has no install hook. Bun's `--os`, `--cpu` and `--libc` install flags can add optional binaries for another platform.

## Alternatives considered

- Stay on pnpm with upstream. Rejected because the warm install is 2.7 times faster with Bun, and only approximately 1 in 30 upstream commits needs a port.
- Accept the packages that the `"-"` overrides remove. Rejected because they add the platform binaries of the Claude Agent SDK, a second React copy and a second `vitest`. Without the stubs, the probe had 1718 store entries, where pnpm has 1694.
- Use the hoisted linker to get one `vitest` copy. Rejected because the 3 isolated copies pass the 5526 tests with the same versions.
- Rely on the frozen install alone for peer checks. Rejected because Bun has no strict peer mode.
