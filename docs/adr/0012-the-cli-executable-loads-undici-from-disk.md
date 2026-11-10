# 0012. The CLI executable loads undici from disk

Status: Accepted
Date: 2026-11-10

## Context

A release builds the `cocode` CLI executable with Node's single-executable support.
That executable can resolve only built-in modules through `import`.
Packages outside its bundle, such as `undici`, live on disk beside it, and the executable loads them with `require`.
The [CLI build](../../apps/server/scripts/cli.ts) scans the bundle and fails when it imports a package outside the bundle.

On 2026-11-10 release v0.1.14 failed in the macOS arm64 and Linux arm64 jobs with this scan error:
`binMain.mjs imports file-backed packages that a single-executable cannot resolve: undici`.
The upstream sync in PR 79 added the Cursor Origin client and a GitHub HTTP client.
Both import `@effect/platform-node/NodeHttpClient`, and the Origin client also imports `@effect/platform-node/Undici`.
The `Undici` module of `@effect/platform-node` imports `undici` as an ES module.
The bundle keeps `undici` outside, because the Cursor SDK loads it from disk too.
So the bundle had an `import` of `undici` that the executable cannot resolve.

PR checks do not build the executable, so the defect first showed in the release.

### D1. The executable build sends platform-node's Undici module to a disk loader

The executable build resolves `@effect/platform-node/Undici`, and the `./Undici.js` import inside `@effect/platform-node`, to [cliUndici](../../apps/server/src/cliUndici.ts).
That module loads `undici` with `loadUndici` from [outboundHttp](../../apps/server/src/outboundHttp.ts), which uses `createRequire`.
It exports `Agent`, `FormData`, `getGlobalDispatcher` and the default export, which are the names that `@effect/platform-node` and the Origin client use.
The `cocode-cli-undici-from-disk` plugin in the [server pack config](../../apps/server/vite.config.ts) makes this change for executable builds only.
Other builds load `undici` from `node_modules` as before.

[criterion:CLI-UNDICI-FROM-DISK] The executable bundle imports no package outside the bundle, and the HTTP clients that need `undici` still get it from disk.

#### Formal claim

[CliExecutableImports.tla](../../.astack/models/CliExecutableImports.tla) models the entry, the two HTTP clients, platform-node's Undici module and the disk loader.
The [config](../../.astack/models/CliExecutableImports.cfg) gives one module for each.
`Bundle` sets the reachable modules from the import edges after the redirect.
`NoFileBackedEsmImport` says that the bundle reaches no module that imports `undici` as an ES module.
`UndiciLoadedFromDisk` says that the bundle reaches the disk loader.
`HttpClientsBundled` says that both HTTP clients stay in the bundle.

A bundle without the redirect violates `NoFileBackedEsmImport`.
The safety model needs no fairness assumption.

#### Category composition

The artifact arrow `bundleExecutable` maps `ServerSources` to `ExecutableBundle`, the single bundle that the executable embeds.
It replaces each import of platform-node's Undici module with an import of the disk loader, and changes no other import.
`isPlatformNodeUndiciImport` selects the imports that `bundleExecutable` replaces.
The disk loader calls `loadUndici`, which loads the `undici` package from disk with `require` at run time.
The contract declares no custom composition, identity operator, functor or monad.

#### Implementation correspondence

`Bundle` maps to `vp pack` in executable mode with the `cocode-cli-undici-from-disk` plugin.
`Redirect` maps to `isPlatformNodeUndiciImport` in [cli-external-packages](../../scripts/lib/cli-external-packages.ts).
`DiskLoader` maps to [cliUndici](../../apps/server/src/cliUndici.ts).
`EsmExternals` maps to `findEsmImportsOfExternalPackages`, the scan that the CLI build runs.

#### Verification

The [matrix](../../.astack/cli-executable-controls.json) links the criterion to the unit control in [cli-external-packages.test.ts](../../scripts/lib/cli-external-packages.test.ts).
Before the change, the executable bundle step and the scan reported `undici`.
After it, the scan reported no package, and the official Node 26.12.1 built `dist-exe/cocode`.
That executable started `serve` on a temporary home and reported that the server was ready.

## Consequences

A new import of `@effect/platform-node/Undici` works in the executable without other changes.
A new name that `@effect/platform-node` takes from its Undici module needs an export in `cliUndici`.
A missing name in a static import fails the executable build. A missing name in the lazy import of `NodeHttpClient` is undefined at run time.
A PR check that builds the executable bundle and runs the scan can find this kind of defect before a release.
