# 0006. The relay builds its HTTP app once per isolate

Status: Accepted
Date: 2026-11-07

## Context

The relay runs as a Cloudflare Worker that Alchemy builds and deploys.
Alchemy runs the Worker init once for each relay isolate, on its first event, and also at plan time.
When `fetch` is an Effect that produces a handler, Alchemy runs that Effect again on every request.
The relay returned such an Effect, so every request rebuilt all relay layers, the HTTP API router, and the docs route.

On 2026-11-07, Cloudflare stopped most relay requests with error 1102 (Worker exceeded resource limits).
In local workerd with Postgres, the rebuild doubled the CPU time of each `/health` request.
Each request must still open its own Hyperdrive connection, because workerd binds a socket to the request that opens it.

### D1. The relay Worker builds its HTTP app in the isolate init

In the deployed bundle, the [Worker init](../../infra/relay/src/worker.ts) runs `buildFetch` once and returns the built HTTP app as `fetch`.
At plan time, the init returns `buildFetch` unbuilt and builds no layer.
Route handlers keep the request scope, so the Drizzle client opens one Hyperdrive connection for each request.
Cron and queue handlers keep their per-event layer builds.

[criterion:RELAY-ROUTER-ONCE-PER-ISOLATE] A relay isolate builds its HTTP app once and serves every later request with that app. Each request keeps its own database connection.

#### Formal claim

[RelayRouter.tla](../../.astack/models/RelayRouter.tla) models one relay isolate in the plan phase or the runtime phase.
The [config](../../.astack/models/RelayRouter.cfg) gives three requests.
`BuildRouter` runs only at runtime and only once.
`ServeRequest` needs the built app and binds the connection of each request to that request.
A rebuild in `ServeRequest` must violate `RouterBuiltOnce`.
The safety model needs no fairness assumption.

#### Category composition

The artifact arrow `buildFetch` maps `RelayLayers` to `RelayHttpApp`.
Its values are the relay layer graph and the built router that serves requests.
The request-to-response contract of each route does not change.
It declares no custom composition, identity operator, functor, or monad.
All eight category laws are inapplicable.

#### Implementation correspondence

`BuildRouter` maps to `yield* buildFetch` in the Worker init when `globalThis.__ALCHEMY_RUNTIME__` is true.
`ServeRequest` maps to one call of the returned `fetch` handler.
The request scope maps to the per-event `Scope` that Alchemy provides and that the Drizzle execution memo uses as its key.
The [control](../../.astack/relay-router.check.mjs) bundles the Worker with the production Alchemy bundler and serves 20 requests in Node with stub bindings.
Every layer build reads the CloudMint secret binding once, so the control counts those reads.

#### Verification

The [matrix](../../.astack/relay-router-controls.json) links the criterion to that control.
The model does not prove Cloudflare CPU or memory accounting.
It does not prove that this change alone stops error 1102 in production. Production metrics must show that.
