# CoCode Connect Relay

> [!NOTE]
> CoCode auth and Postgres run on Supabase (Comonad's project settings live in private ops docs and relay configuration).
> Sign in from the app under Settings > Sharing & access. Only the `prod` Alchemy stage deploys.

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
- Persisting relay state.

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

Run these commands from the repository root:

```sh
vp install
vp run -F cocode-relay test
vp run -F cocode-relay typecheck
```

To run one test file while you iterate:

```sh
vp test run infra/relay/src/environments/EnvironmentLinker.test.ts
```

Before you push, run the checks for your changed files:

```sh
vp run check:changed
```

Backend changes should include tests. Prefer testing the real business logic with external
dependencies represented at their boundary rather than mocking internal behavior.

## Deployment

`prod` is the only Alchemy stage that deploys. It is the shared hosted relay. Its Postgres database
is the configured Supabase project (Comonad's instance details live in private ops docs and relay configuration). Every other stage
stops at database setup in [`src/db.ts`](./src/db.ts), with an error that names this rule.

[`.github/workflows/deploy-relay.yml`](../../.github/workflows/deploy-relay.yml) deploys `prod` on
each push to `main`. Each `prod` deploy applies the relay Postgres migrations in
[`scripts/migrate-postgres.ts`](./scripts/migrate-postgres.ts). [Deployment CI](#deployment-ci)
lists the workflow's rules, variables, and secrets.

Before the first deploy that uses the host request directory, run
[`scripts/provision-host-request-directory.sql`](./scripts/provision-host-request-directory.sql)
as the Supabase database owner. Use an owner that can read `auth.users` through row level security.
Keep `cocode_private` outside the schemas exposed by the Data API. The script grants
`cocode_relay` access to the verified email digest function. The role needs no access to `auth.users`.

Each deploy calls the function with a synthetic account ID before it writes migrations.
If the call fails, examine the owner and grants. Run the script again after you correct them. After a Worker rollback,
keep the function until no deployed version uses it. Older Workers that query `auth.users` directly
cannot list requests with the restricted role.

Deploy from your machine only if you are a maintainer with the `prod` secrets. A local deploy
changes the shared relay and migrates its database. Always pass `--stage prod`. Without it,
`alchemy deploy` uses `$ALCHEMY_STAGE`, or `live_$USER` when that is unset:

```sh
vp run --filter cocode-relay deploy --stage prod
```

The stack provisions the Cloudflare Worker and queues, managed endpoint resources, and database
connectivity. For a local deploy, copy [`infra/relay/.env.example`](./.env.example) to
`infra/relay/.env` and fill in the `prod` values. Alchemy loads that file from the relay directory.
Runtime secrets include the Supabase JWT settings and APNs credentials. `prod` delivers iOS push,
so it must keep APNs on. Leave `APNS_ENABLED` unset. Production adopts
the configured API and tunnel DNS zones as retained Cloudflare resources.

The relay API domain is `relay.<RELAY_API_ZONE_NAME>`. `RELAY_DOMAIN` overrides it. Managed
environment endpoints are provisioned below `RELAY_TUNNEL_ZONE_NAME`, which may be a different
Cloudflare zone. Their hostnames are `prod-<digest>.<RELAY_TUNNEL_ZONE_NAME>`.

The stack's `PublishClientConfig` action ([`src/clientConfig.ts`](./src/clientConfig.ts)) writes the
deployed relay URL into the repository-root `.env`, so subsequent source builds point at the relay
that was just deployed without copying values manually. It runs only when that URL changed, and `COCODE_RELAY_CLIENT_CONFIG_ENV` redirects it to another file.

### Deployment CI

The relay is versioned separately from client releases. A missing `CLOUDFLARE_API_TOKEN` or
`DATABASE_URL` fails the deploy job. `workflow_dispatch` can redeploy an ancestor of `main` by
passing its sha; the job refuses any other commit. It does not run `alchemy destroy` on `prod`. After a deploy it requests
`https://<relay-domain>/health`. Release builds read the same `production` environment for the public
relay URL and Supabase key.

The repository must define these Actions variables shared by relay deployments:

- `CLOUDFLARE_ACCOUNT_ID`

The repository must define these Actions secrets shared by relay deployments:

- `CLOUDFLARE_API_TOKEN`

The `production` GitHub environment must define these Actions variables:

- `RELAY_API_ZONE_NAME`
- `RELAY_TUNNEL_ZONE_NAME`
- `RELAY_DOMAIN` if overriding the derived production relay domain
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

Alchemy uses the account-scoped repository credentials while it provisions the relay. The relay
Worker does not bind them. The release workflow reads the production relay's
derived public URL and the Supabase publishable key from the same environment for downstream desktop, CLI,
and hosted web builds.

See:

- [Connect setup](../../docs/operations/connect-setup.md) for local client configuration.
- [CoCode Connect architecture](../../docs/internals/cocode-connect.md) for environment linking and trust boundaries.
