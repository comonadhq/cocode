# 0016. Release build inputs follow the artifact boundaries

Status: Accepted
Date: 2026-11-18

`v0.1.17` failed before publish. The CLI bundle moved the CSS Tree entry away from its package data. Vercel loaded the web project while compiling the release handler.

### D1. The CLI bundle uses the self-contained CSS Tree distribution

The server pack config resolves CSS Tree to its published ESM distribution. That distribution includes the syntax data and keeps the parser exports. [Server pack config](../../apps/server/vite.config.ts)

[criterion:RELEASE-CLI-CSS-DATA] The CLI executable starts and reports the server version with its CSS syntax data embedded.

The executable keeps the version plugin and the Undici disk loader. The build and the smoke test use `resolveTaggedSourceVersion` together.

[criterion:RELEASE-CLI-VERSION] The CLI executable reports the explicit build version, the unique stable tag, or the manifest version in that order.

### D2. The release handler owns its hosted compiler project

The API project inherits the web compiler options and selects the release handler. CI uses the web project for the full-package typecheck. [API project](../../apps/web/api/tsconfig.json) · [Web project](../../apps/web/tsconfig.json)

[criterion:RELEASE-FEED-COMPILER-ROOT] Vercel starts its release function compiler program with the production handler as its only root file.

#### Formal claim

The model permits both build selections in either order. Selecting the default CSS Tree entry violates `CliDataSelfContained`. Always reporting the manifest version violates `CliVersionPreserved`. `ChooseHostedProject` retains the handler and excludes the client and test roots. Imports from the handler remain part of the compiler program. [ReleaseBuildInputs.tla](../../.astack/models/ReleaseBuildInputs.tla) · [ReleaseBuildInputs.cfg](../../.astack/models/ReleaseBuildInputs.cfg)

#### Category composition

The `alias` arrow maps a server pack configuration to the embedded parser input. Equality compares the parser exports and CSS syntax data. `resolveTaggedSourceVersion` maps the explicit version and source tree to the selected build version. The `include` arrow maps a hosted function project to its compiler root files. Equality compares that set.

#### Implementation correspondence

`ChooseCliSource` maps to the `alias` entry for `css-tree` and the version assigned to the manifest in the pack config. `buildExeCmd` builds the executable used by release smoke. `ChooseHostedProject` maps to `include` in the API project. The smoke check uses `getParsedCommandLineOfConfigFile` after it finds the nearest project. [Release smoke script](../../scripts/release-smoke.ts)

#### Verification

Release smoke runs the real executable with `--version`. With the default entry, it fails to find `../data/patch.json`. The tagged and explicit version probes exercise the executable build. The same smoke script compares the root-file set with the expected handler. The pinned Vercel compiler emitted the handler with the scoped project. The release run measures remote build success. [Controls](../../.astack/release-build-input-controls.json)
