# CoCode Connect

CoCode Connect uses Supabase for cloud identity (Comonad's Supabase project setup lives in the private ops docs and relay configuration). The relay manages environment links,
credentials for reaching environments, and managed tunnel allocations. After
bootstrap, clients send application traffic through the environment's tunnel
hostname; the relay Worker does not proxy their HTTP or WebSocket sessions.
The one exception is automation webhooks: the relay forwards
`/v1/hooks/:endpointKey/:hookId/:token` to the environment's tunnel so
senders get a stable URL. `endpointKey` is the 16-hex hash suffix of the
managed tunnel's name, not the environment id. It keeps bodies and tokens out
of its traces and leaves token and signature verification to the environment
([forwarder](../../infra/relay/src/hooks/HookForwarder.ts)).

By default the forwarder stores nothing. An environment can opt in to having
the relay hold requests while it is offline
(`hold_webhooks_while_offline` on its links). Only then does the relay store the
raw request, including the hook token in the path, in a Durable Object with
SQLite storage. There is one object per managed link, keyed by its endpoint
key: each account that links the environment gets its own held requests,
order, and caps. The object pushes held requests back through the tunnel from
its alarm, oldest first within each hook, and backs off while the environment
stays away. A hook that answers busy is skipped for the rest of that run, so
other hooks on the link can overtake it. When
the tunnel reconnects, the environment asks the relay to deliver right away to
each of its links. Requests are deleted once the environment answers, after 24
hours, when their link is unlinked, or when the environment turns holding off,
which clears every link it proved. Both clears are best effort: unlinking logs a
failed clear and continues, and turning holding off stops at the first link it
cannot clear, so those requests wait for the 24-hour expiry. The relay still
never checks the token;
delivery goes through the same environment route.
Every forward carries `x-cocode-relay-delivery-id`, so a request that reached the
environment before a timeout and is delivered again later runs once
([inbox object](../../infra/relay/src/hooks/HookInboxObject.ts)).

A Durable Object, not Postgres or Queues, because held requests are write-once,
read-once bodies of up to 1 MiB that need per-link order, caps, and retry
timing. Queues cap messages at 128 KB and cannot hold one link's requests back
while its environment is away.

Client configuration lives in the
[Connect setup runbook](../operations/connect-setup.md); Comonad's Supabase project setup lives in
the private ops docs and relay configuration.

## The relay is a trusted broker

An authenticated cloud user still needs an active environment link. The relay
asks that environment to mint a one-time bootstrap credential bound to the
client's DPoP key. The client exchanges it directly with the environment for an
[environment session](./environment-auth.md). The relay never receives that
session token, and possessing the bootstrap credential alone does not permit
redeeming it without the client's private key.

Device approval lives in the environment, not the relay. The relay signs the
client's key thumbprint into each mint request. With approval required, the
environment answers an untrusted key with a credential that it spends only after
an approver trusts that key. Approving admits a device already signed in to the
owner's cloud account and returns no credential to the approver, so `access:write`
alone is enough to approve, revoke, or turn the setting off. Unlike most user
actions, these have no MCP tool. An agent that
can approve devices defeats the guard against a stolen account. See
[ADR 0020](../adr/0020-connect-device-trust-lives-in-the-environment.md).

Both sides authenticate this exchange. The environment accepts only bounded,
replay-guarded relay proofs for its own identity, linked user, and requested
operation. Signed environment responses bind the result to the request nonce;
mint responses also bind the credential to the client proof key. The relay
verifies those bindings before returning a credential. This prevents a different
process behind the tunnel from impersonating the linked environment. The checks
meet in the
[environment link service](../../apps/server/src/cloud/CloudLink.ts) and
[relay connector](../../infra/relay/src/environments/EnvironmentConnector.ts).

The relay holds the signing authority for mint requests. DPoP protects an honest
exchange from credential reuse; it does not make a compromised relay signing
key harmless. Keep that trust assumption explicit when changing the protocol.

Managed tunnels expose only this server's own loopback HTTP origin. The link
proof signs that origin from the server's listening address and ignores the
caller's, so any client holding `relay:configure`, local or remote, can link
without being able to point the tunnel at another service on the host. The
relay refuses to relink an active environment id under a different key: an
account bearer alone would otherwise take over that environment's tunnel and
trusted key with an origin it signed itself. Unlinking first releases the
tunnel. The
relay resolves endpoints from its own managed allocations rather than a
caller-supplied URL. Health and mint
requests must not follow redirects. These restrictions keep endpoint discovery
from turning into arbitrary relay egress or exposing another service on the
environment host.

## Linked hosts also listen on private networks

The tunnel already publishes the host's whole HTTP surface, so while CoCode Connect is on,
[`PrivateNetworkListener`](../../apps/server/src/environment/PrivateNetworkListener.ts) serves the
same port on this machine's LAN and tailnet addresses and nowhere else. On a Linux VM it serves only
the tailnet: a provider can put other customers on the VM's private network, and not every provider
answers the metadata check that recognizes a cloud.

The server's own host stays loopback. Session cookies, pairing URLs, and the auth policy follow that
value, so widening it instead would sign browsers out. An explicit `COCODE_HOST` turns the listener
off. `COCODE_LAN=false` does not, because every new service is installed with it. The desktop app
sends the host of its **Network access** setting, which counts as explicit too. While the setting is off,
other devices reach that server only through the tunnel or Tailscale Serve. The WSL backend ignores the
setting and binds every interface of its distro, because Windows does not forward loopback reliably.

## Mint key rotation uses signed key manifests

An environment pins the relay's mint key when it links, and every relay token names its signing key
(`kid`). A manifest is the full list of keys to trust, with a generation number, signed by a key the
environment already trusts. Environments fetch manifests when a token names an unknown key, on the
first token they verify after starting, and then each day, so an idle environment fetches nothing.
They follow each generation in order
([`CloudMintKeys.ts`](../../apps/server/src/cloud/CloudMintKeys.ts)). A key the newest manifest
leaves out stops working, the pinned key included. The relay serves no manifest until its first
rotation. After that it must keep serving every generation, so environments that fell behind can
catch up.

An environment asks before it drops a key. One that can verify more than one listed key tells the
relay which ones. The relay answers "not yet", or with the manifest that retires the older key for
that environment only, which makes the switch gradual. From the moment it sends that manifest, the
relay must sign for that environment with a key the manifest keeps. That is safe even if the answer
is lost, because the environment still trusts both keys and asks again.

Only server builds with manifest support follow a rotation on their own, so ship that release first
and give users time to update before step 3.

1. Publish a manifest with the old and new keys, signed by the old key. Builds that do not support
   the new key's algorithm keep it and ignore it, so a post-quantum key can be published before every
   build supports it.
2. Wait while environments pick it up. Idle ones catch up from the first token the new key signs.
3. Sign with the new key. This is the update deadline: builds that cannot verify it stop working.
4. Publish a manifest with only the new key, signed by the new key. Webhooks held in the offline
   inbox are not stranded: the inbox signs each one again when it sends it
   ([`deliveryProof.ts`](../../infra/relay/src/hooks/deliveryProof.ts)).

Older builds never fetch manifests. From step 3 they reject every relay token, so CoCode Connect
stops working for them. Updating fixes that on its own, because the updated server follows the
manifests from the key it pinned. Otherwise the user must relink (`cocode connect link`), which pins
the relay's current key. Relinking does not help once the relay signs only with a post-quantum key:
those builds can pin only an Ed25519 one, so they must update.

An unknown key means "retry", not "forged". When a token names a key the environment has not
discovered yet, webhooks get 503 so the relay retries with the same delivery id, and health and mint
requests get 500 instead of 401.

A stolen mint key works until it is rotated out, because its holder can sign tokens and manifests.
Rotating retires it, as long as the relay's origin is not also compromised. Relinking is the fallback
that needs no key the environment already trusts.

Relay tokens are signed with Ed25519. Servers can also verify ML-DSA-65
([`relayJwt.ts`](../../packages/shared/src/relayJwt.ts)), but the relay does not sign with it yet.
The environment's signed link proof names the algorithms it can pin (`mintKeyAlgorithms`), so the
relay can return an ML-DSA key where it is supported. Once an older key is no longer trusted, new
links must pin its successor directly: reaching it through a manifest means trusting the old key's
signature. An environment stays exposed to a broken Ed25519 key until a manifest retires that key,
not from when the ML-DSA one is published. Never serve a manifest with only an ML-DSA key to builds
that cannot verify it: they follow it and can then verify nothing.

## Host requests

A host without an account session signs each request with its environment key.
The relay reads the current verified email in Supabase when someone decides a request or the host claims approval.
The comparison code identifies the host key and request. It has no authority to link the host.

The relay consumes the approval in a conditional database update before it calls the normal link operation.
A failed link needs fresh approval, so an old request cannot restore a link after the user removes it.

A rejection, cancellation or early expiry must not refund the network's daily budget. The relay
uses a recipient-specific HMAC of the IPv4 address or IPv6 /64, so it can count repeat requests
without storing the IP or identifying the same network across accounts. At capacity, a new request
displaces the oldest pending request from the largest group. The count includes the arrival, and a tie
goes against the sender's own group. This keeps one network from reserving every slot. Many distinct
networks can still displace each other.

## The relay copies each linked environment's agent list

The hosted Outside agents page also lists the agents of linked environments
that the browser cannot reach. For that, each linked environment copies its
list to the relay. The environment stays the authority, and `/mcp` never reads
the copy. The relay has no command channel to an environment, so a revoke
always runs on the environment.

[McpClientMirror](../../apps/server/src/relay/McpClientMirror.ts) sends the
whole list to `POST /v1/environments/:id/mcp-clients`. The list is the
`snapshot` claim of an Ed25519 JWT that the environment key signs, with `typ`
`cocode-env-mcp-clients+jwt`. It sends at startup, after a link, after an
`mcp-client` session change, and every hour. The hourly send covers what the
running server sees no event for: tokens that the CLI creates in another
process, expiry and last use.

[McpClientSnapshots](../../infra/relay/src/mcpClients/McpClientSnapshots.ts)
checks the signature and the `jti` replay guard. It decodes the claim with
the contract schema and stores the re-encoded result, never the raw claim.
`relay_mcp_client_snapshots` keeps one row for each environment key and
replaces it only with a newer `generatedAt`. The page's "As of" is the time the
relay received the row.

A row holds `AuthMcpClient` records only: session id, label, credential kind,
access level, redirect host, and issue, expiry and last-use times. It never
holds a token, refresh token, hash, client address, user agent, scope list or
OAuth client id. A field added to `AuthMcpClient` also reaches Supabase, so
keep secrets and addresses out of that type.

`GET /v1/client/mcp-clients` returns rows through a join on the user's
unrevoked links and drops expired clients. Unlink deletes the row in the
link-revoke transaction when no other unrevoked link holds the key. The
five-minute job prunes rows whose clients all expired and rows that no
unrevoked link holds.

The table enables row-level security with no policy. The relay connects as the
table owner, which RLS does not restrict, so RLS only closes Supabase's Data
API.

## A link outlives a connector process

CLI authorization, desired exposure, and a running connector have different
lifetimes. Linking can record intent while the server is stopped. Startup
reconciles that intent. CLI logout removes the stored cloud credential and
disables exposure without uninstalling the environment's background service.

Managed allocations belong to a user/environment pair. Provisioning checkpoints
external tunnel and DNS resources so retries can reconcile partial work. A
normal shutdown of a CLI-managed link releases its tunnel to avoid paying for
an idle resource, retaining the hostname reservation for the next startup.
It also retains the allocation record so the environment remains "offline"
rather than becoming "not authorized".

Two cases must retain the tunnel across shutdown. A link installed through a
client has no startup provisioning path and depends on its stored connector
token. An update handoff immediately starts a replacement server, and replacing
the tunnel would add routing propagation delay to every update. These exceptions
belong to [shutdown handling](../../apps/server/src/cloud/CloudLink.ts).

Release and unlink claim the allocation generation before deleting external
resources. A delayed cleanup must not delete a tunnel reused by a concurrent
restart or relink. Unlink commits authorization revocation before external
teardown, because a database failure must leave the active link usable. Failed
teardown retains enough state to retry. See the
[managed endpoint lifecycle](../../infra/relay/src/environments/ManagedEndpointProvider.ts).

## Idle tunnels are reclaimed and recovered

Cloudflare bills a tunnel whether or not a connector is attached, so a laptop
that sleeps with a linked environment leaves a paid tunnel behind. The relay's
five-minute maintenance job can reclaim those tunnels. `RELAY_TUNNEL_CLEANUP_MODE`
selects `off`, `dry-run`, or `enabled`, with `off` as the default. The mode is
read at deploy time, so changing it means a relay deploy, not a variable flip.
A candidate is a same-stage tunnel that Cloudflare reports down for at least
five minutes, or one that never connected and is at least an hour old. The
longer grace for never-connected tunnels covers a pairing still in progress.

Cleanup deletes only tunnels whose host has registered recovery. Allocations
without recovery registration belong to hosts that cannot replace a deleted
tunnel and are left alone. Allocations with no recorded tunnel ID, or a
different tunnel ID, are skipped because a provision may own them. A tunnel with
no allocation row at all is counted as `skippedOrphan` and never deleted: there
is no row to lock, so a relink that adopts it by name could race the delete.
Clear those by hand. Each sweep is bounded: at most ten list requests, 100 deletions, a
two-minute deadline, and an early stop on a Cloudflare rate limit. Each sweep
starts one budget further along the candidate list, so a block of deletes that
keep failing cannot starve the tunnels listed after them. See the
[reaper](../../infra/relay/src/environments/ManagedEndpointReaper.ts).

A host registers recovery at startup by sending its tunnel ID and loopback
origin with a short-lived signature from the environment key. Registration
touches Cloudflare only when the local host or port changed, and once per
existing allocation on the first registration after the upgrade because the
stored origin is empty. First registrations are jittered so an auto-update wave
does not hit the relay at once. The host stores a confirmed-origin marker with
the connector config, and a later boot starts the connector before registration
only when that marker matches the current config and port. If registration
cannot reach the relay for ten minutes, the host starts its stored config anyway
and keeps registering in the background until it can reconcile the origin.
If the connector exits, or `cloudflared` reports repeated tunnel
rejections, the host asks the relay for a replacement, at most once every two
minutes. The relay
provisions under the same allocation, so the hostname and DNS record survive
and clients keep their bindings. Every mutation on an allocation bumps its
`generation`, and deletion locks the row at the generation it claimed, so a
host that reconnects mid-sweep wins.

## The relay client follows the server's pin

The host runs `cloudflared` pinned by `CLOUDFLARED_VERSION` in
[`relayClient.ts`](../../packages/shared/src/relayClient.ts), and bumping it there
(version, URLs, and checksums) is the whole release step. A linked host that
starts a server with a new pin keeps its connector up on the newest older managed
release, installs the pinned one in the background, then starts a second
connector on it for the same tunnel. The old connector stops only after the new
one registers, so the swap never takes the host off the relay. If the new one
fails to spawn, the old one keeps serving and the install retries later. A host
with no relay client installs one first. A `cloudflared` on `PATH` or an explicit `COCODE_CLOUDFLARED_PATH` is the
user's choice and is never replaced, since linking asks before downloading.

Once the pinned release registers a connection, managed releases older than the
pin are deleted except the newest of them. That one, and any newer release, can
belong to another server sharing the same CoCode home, such as a rollback after a
failed update, which could not run again without it.

The version comes from running `cloudflared version`, not from the folder name.
Connectors from before `--no-autoupdate` replaced themselves in place, so a
managed folder can hold another release. Such a binary still runs as a fallback
while the pin installs. Every binary needs `CLOUDFLARED_MIN_VERSION`, the oldest
release that accepts every flag the connector is started with and rejects the
compromised eMudhra intermediates. No binary below it runs, even as a fallback,
so a host without an eligible one stays off the relay until it has one. Raise it
whenever a new flag or security fix needs it.

## Sign-in

Clients sign in with Google through Supabase OAuth with PKCE. Signups stay off. Google links to the existing user by verified email, and Supabase refuses a Google account that matches no user. [`readAuthCallback`](../../packages/shared/src/auth/deviceCode.ts) reads the code or the error from each client's callback.

- Web returns to `/auth/callback`, not to the current page, because the Supabase `?code=` return clashes with the `/device?code=` user code. The [web return](../../apps/web/src/auth/googleSignIn.ts) restores the saved path, query, and hash, so `/connect` and `/device` survive the round trip.
- Desktop opens the system browser, because Google blocks OAuth in embedded browsers. It returns on `cocode://auth/callback`, or `cocode-dev://auth/callback` in dev. Packaged builds also claim `cocode-dev`, so close the packaged app before you sign in to a dev build.
- iOS uses an auth session that returns on `<scheme>://auth/callback`, with the scheme of the build variant in the [app config](../../apps/mobile/app.config.ts).

The Supabase redirect allow list must hold each client callback:

- `https://code.comonad.co.uk/auth/callback` and `https://latest.code.comonad.co.uk/auth/callback`
- `https://*.code.comonad.co.uk/auth/callback` for tunnel hosts
- `cocode://auth/callback`, `cocode-dev://auth/callback`, and `cocode-preview://auth/callback`
- `http://localhost:*/auth/callback` and `http://127.0.0.1:*/auth/callback`

A broad wildcard such as `https://**` is unsafe. An authorize link without a PKCE challenge uses the implicit flow. Then anyone can craft a link that sends a user's tokens to any allowed host. The relay gives tunnel hosts only to allowlisted users, but such a link can still send one user's tokens to another user's tunnel host. So the tunnel pattern is safe only while one person owns every allowlisted account. Supabase replaces a redirect outside the list with the Site URL and reports no error. So only the web origins above can start Google sign-in ([`canStartGoogleSignIn`](../../apps/web/src/auth/signInGate.ts)). Other origins tell the user to sign in at the hosted app or in the desktop app.

The hosted app is `https://code.comonad.co.uk`. Loopback CLI approval is `/connect` and the device page is `/device` on that host. SSH and headless sessions use the device authorization grant because the browser cannot ordinarily reach a listener on the remote machine. The [shared flow](../../packages/shared/src/connectAuth.ts) preserves PKCE and state for the loopback callback. The relay checks access tokens against the project JWKS.

Host-direct Connect session renewal (`connectSessionRenewal`) stays disabled on CoCode. Supabase Auth mints a single `aud: "authenticated"` bearer accepted by the relay, so sending that token to a remote host would let a compromised host act for the account on the relay; renewal stays fail-closed in `ConnectRenewal` until a dedicated relay-rejected proof audience exists.
