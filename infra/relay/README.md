# CoCode Connect Relay

> [!NOTE]
> CoCode auth and Postgres: [Supabase setup](../../docs/cocode/supabase-setup.md).
> Sign in from the app under Settings > Connections. Preview Alchemy stages are not provisioned.

The relay is the hosted control plane for CoCode Connect. It helps clients discover and connect to
remote environments, manages the cloud-side records needed for those connections, and delivers
optional mobile notifications and Live Activities.

The relay is intentionally not in the hot path for normal CoCode traffic. After a client connects,
regular API and WebSocket traffic goes directly between that client and the selected environment.
See the [CoCode Connect architecture note](../../docs/internals/cocode-connect.md) for the larger system
design.

## Responsibilities

The relay currently owns:

- Linking CoCode environments to a cloud account.
- Provisioning and tracking managed environment endpoints.
- Issuing short-lived credentials used to connect clients to linked environments.
- Listing linked environments and registered mobile devices for an account.
- Registering mobile notification preferences and APNs or FCM tokens.
- Receiving published agent activity and delivering notifications or Live Activity updates.
- Persisting relay state and exposing relay-specific traces for diagnostics.

The environment server and relay have separate credentials and trust boundaries. Read
[Environment Authentication Profile](../../docs/internals/environment-auth.md) before changing token,
credential, or authorization behavior.

## Code Map

- [`alchemy.run.ts`](./alchemy.run.ts) defines the deployed Alchemy stack.
- [`src/worker.ts`](./src/worker.ts) wires Cloudflare bindings, runtime layers, queues, and HTTP APIs.
- [`src/http/Api.ts`](./src/http/Api.ts) contains the relay HTTP handlers and authentication
  boundaries.
- [`src/environments`](./src/environments) contains environment linking, credentials, endpoint
  provisioning, and connection flows.
- [`src/agentActivity`](./src/agentActivity) contains mobile device registration, activity state,
  APNs and FCM delivery, and queue processing.
- [`src/auth`](./src/auth) contains relay token and DPoP proof handling.
- [`src/persistence/schema.ts`](./src/persistence/schema.ts) defines persisted relay state. Keep
  schema and migration changes together.

Shared request and response schemas live in
[`packages/contracts/src/relay.ts`](../../packages/contracts/src/relay.ts). Shared client-side relay
calls live in
[`packages/client-runtime/src/relay/managedRelay.ts`](../../packages/client-runtime/src/relay/managedRelay.ts).

## Working Locally

Install dependencies from the repository root, then run relay-focused checks from this directory:

```sh
vp install
cd infra/relay
vp test run
vp run typecheck
```

To run a smaller test set while iterating:

```sh
vp test run src/environments/EnvironmentLinker.test.ts
```

Before considering a change complete, run the repository-wide checks from the root:

```sh
vp check
vp run typecheck
```

Backend changes should include tests. Prefer testing the real business logic with external
dependencies represented at their boundary rather than mocking internal behavior.

## Deployment

The relay deploys with the Alchemy CLI (`vp run --filter cocode-relay deploy` is `alchemy deploy`
in this directory):

```sh
vp run --filter cocode-relay deploy
```

The stack provisions the Cloudflare Worker and queues, managed endpoint resources, database
connectivity, and relay tracing resources. Copy [`infra/relay/.env.example`](./.env.example) to
`infra/relay/.env` and fill in the deployment-specific values before deploying. Alchemy loads that
file from the relay directory. Runtime secrets include Clerk, APNs, and optional FCM credentials. Set
`APNS_ENABLED=false` for an Android-only development deployment without Apple credentials. Production adopts
the configured API and tunnel DNS zones as retained Cloudflare resources. Personal stages reference
the production-owned zones.

The `prod` Alchemy stage owns the retained PlanetScale database and is the shared hosted relay.
Every other stage references that database and provisions an isolated PlanetScale branch and
runtime role for local development, so deploy `prod` before creating developer stages:

```sh
vp run --filter cocode-relay deploy -- --stage prod
vp run --filter cocode-relay deploy -- --env-file .env.local
```

Alchemy defaults personal deployments to the `dev_$USER` stage. Relay custom domains apply the same
DNS-safe sanitization as Alchemy physical resource names, so `prod` uses
`relay.<RELAY_API_ZONE_NAME>` and `dev_julius` uses
`relay-dev-julius.<RELAY_API_ZONE_NAME>`. Managed environment endpoints are provisioned below
`RELAY_TUNNEL_ZONE_NAME`, which may be a different Cloudflare zone. Production tunnel hostnames use
`prod-<digest>.<RELAY_TUNNEL_ZONE_NAME>`; personal stages use
`<stage>-<digest>.<RELAY_TUNNEL_ZONE_NAME>`. `RELAY_DOMAIN` remains available as an explicit API
domain override.

The stack's `PublishClientConfig` action ([`src/clientConfig.ts`](./src/clientConfig.ts)) writes the
deployed relay URL and tracing configuration into the repository-root `.env`, so subsequent source
builds point at the relay that was just deployed without copying values manually. It runs only when
one of those outputs changed, and `COCODE_RELAY_CLIENT_CONFIG_ENV` redirects it to another file.

### Deployment CI

The relay is versioned separately from client releases. `.github/workflows/deploy-relay.yml` deploys
the Alchemy `prod` stage on every push to `main`. A missing `CLOUDFLARE_API_TOKEN` or `DATABASE_URL`
fails that job. `workflow_dispatch` can redeploy an ancestor of `main` by passing its sha; the job
refuses any other commit. It does not run `alchemy destroy` on `prod`. After a deploy it requests
`https://<relay-domain>/health` and checks that the Alchemy output still has `clientTracingUrl`
(empty when tracing is off). Release builds read the same `production` environment for the public
relay URL and Supabase key. Developers can deploy personal non-production stages locally with any
stage name other than `prod`.

The repository must define these Actions variables shared by relay deployments:

- `CLOUDFLARE_ACCOUNT_ID`
- `AXIOM_ORG_ID` when `AXIOM_TOKEN` is set

The repository must define these Actions secrets shared by relay deployments:

- `CLOUDFLARE_API_TOKEN`
- `AXIOM_TOKEN`, optional. Unset skips Axiom resources.

The `production` GitHub environment must define these Actions variables:

- `RELAY_API_ZONE_NAME`
- `RELAY_TUNNEL_ZONE_NAME`
- `RELAY_DOMAIN` if overriding the derived production relay domain
- `RELAY_ALERT_NOTIFIER_ID`, the Axiom notifier that relay alerts page. Without it the deployment
  creates no monitors or health dashboard. See
  [Relay alerts](../../docs/operations/relay-observability.md#alerts).
- `RELAY_WARNING_NOTIFIER_ID`, optional, the Axiom notifier for relay warnings
- `SUPABASE_URL` (`https://rlzaoxidibcvuoizoimh.supabase.co` when unset in the workflow)
- `RELAY_ALLOWED_USER_IDS`, comma-separated Supabase user UUIDs. Empty rejects every token.
- `COCODE_SUPABASE_PUBLISHABLE_KEY`, the public Supabase key baked into client builds
- `COCODE_HOSTED_APP_URL`, optional, defaults to `https://code.comonad.co.uk`
- `APNS_ENVIRONMENT`
- `APNS_TEAM_ID`
- `APNS_KEY_ID`
- `APNS_BUNDLE_ID`

The `production` GitHub environment must define these Actions secrets:

- `DATABASE_URL`, the Supabase direct connection on port 5432
- `APNS_PRIVATE_KEY`
- `T3CHAT_LINK_SECRET`, optional, shared with CoCode Chat's `COCODE_LINK_SECRET`. Without it the
  CoCode Chat account link is off. Local and preview stages can set `T3CHAT_URL` to point
  at another CoCode Chat deployment; production uses `https://cocode.chat`.

The account-scoped repository credentials are consumed by Alchemy while provisioning relay stages; they
are not bound into the relay Worker. The production deployment uses an Axiom personal access token,
so `AXIOM_ORG_ID` must accompany `AXIOM_TOKEN`. The release workflow reads the production relay's
derived public URL and the Supabase publishable key from the same environment for downstream desktop, CLI,
and hosted web builds. Postgres is the prod stage only.

See:

- [Supabase setup](../../docs/cocode/supabase-setup.md) for the project, allowlist, and redirect URLs.
- [Relay Observability](../../docs/operations/relay-observability.md) for deployment tracing and diagnostics.
- [CoCode Connect architecture](../../docs/internals/cocode-connect.md) for environment linking and trust boundaries.
