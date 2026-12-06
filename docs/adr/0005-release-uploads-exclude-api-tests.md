# 0005. Release uploads exclude API tests

Status: Accepted
Date: 2026-11-07

## Context

Vercel turns supported files in the project's `api/` directory into functions.
CoCode keeps the release handler's unit tests beside that handler.
The deployment upload must keep those tests out of the function catalog.
The Bun install inputs must still upload, because the hosted build installs from them.
These inputs are `bun.lock`, `bunfig.toml`, and the files in `patches/`.

### D1. The project upload filter excludes API tests

The project's [upload filter](../../.vercelignore) excludes API test files.
The production release handler, Bun install inputs, and client sources remain available.
The tests remain in the checkout and run in the normal web test suite.
The [hosting config](../../apps/web/vercel.ts) continues to own project routes and build settings.

[criterion:RELEASE-UPLOAD-MEMBERSHIP] Project uploads exclude direct and nested API tests and retain the release handler, Bun install inputs, and client sources.

#### Formal claim

[ReleaseUpload.tla](../../.astack/models/ReleaseUpload.tla) models selection from five source classes in two phases.
The [config](../../.astack/models/ReleaseUpload.cfg) gives one handler, two test locations, one install input (`InstallHook`), and one client source.
The selection excludes tests and retains every other source.
Removing its exclusion guard must violate `TestsExcluded`.
The safety model needs no fairness assumption.

#### Category composition

The artifact arrow `excludeApiTests` maps `ProjectSources` to `ReleaseUpload`.
Its rule is the upload filter. Its values are sets of source pathnames.
It declares no effect, custom composition, identity operator, functor, or monad.
All eight category laws are inapplicable.
The CLI control reads files to measure this document transformation.

#### Implementation correspondence

The model's test membership maps to the upload filter's API test pattern.
The handler, install input, and client constants map to their real source paths.
The [control](../../.astack/release-upload.check.mjs) calls the exact Vercel CLI version that the release workflow invokes.
Its adapter exposes the pinned CLI's upload matcher without changing that matcher.
It examines membership for the handler, direct and nested tests, the Bun install inputs, and a client source.

#### Verification

The [matrix](../../.astack/release-upload-controls.json) links the criterion to that control.
The control requires an installed `vercel@53.1.1` package directory as its argument.
The model does not prove glob parsing, compiler memory use, remote authorization, or a successful deployment.
A real hosted build must show those separate deployment outcomes.
