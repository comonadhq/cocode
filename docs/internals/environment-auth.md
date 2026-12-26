# Environment authentication

The environment issues its own sessions and enforces their capabilities. Cloud
identity and relay credentials belong to a separate trust boundary, described in
[CoCode Connect](./cocode-connect.md). A relay token is never an environment login.

## Authority survives transport changes

Pairing delegates a set of scopes. Exchanging a bootstrap credential can narrow
that grant but cannot widen it. The default grant includes access and relay
management: `terminal:operate` is a shell as the server's user and
`orchestration:operate` can start a full-access agent, and either can mint a
session with every scope through `cocode auth session issue`, so withholding
management from the default would not be a boundary. A narrower client gets
explicit scopes. Every route that returns a credential to the caller requires both `access:write`
and every scope that credential carries: a pairing link, an MCP sign-in approval, a personal access
token, a link code from a linked environment, and a guest link (which reads a thread). Revoking is
not capped by the caller's scopes. The
[auth handlers](../../apps/server/src/auth/http.ts) enforce this at issuance;
client labels and device metadata have no authorization role.

The client groups sessions by device key across environments. Each environment supplies its own list and could claim a key that never connected there.
A revocation must target only the environments named in the confirmation, even if new sessions arrive while the dialog is open.

Two extra scope checks prevent indirect privilege escalation:

- **Secret references need `providers:manage`.** Any request naming a secret reference for the
  server to read (saved in settings or answering a secret request once) requires `providers:manage`
  on top of its method's scope; typed values need only the method's scope.
- **Project scripts need `orchestration:operate`.** Because the host runs saved project scripts on
  worktree creation and on settle, saving one requires `orchestration:operate` on top of
  `settings:write` in both settings patches and project updates.

The access read model contains pairing metadata, never recoverable pairing
secrets. Only the creation response returns the raw credential. Otherwise read
access to the connections list would become a way to acquire another client's
authority.

Browser cookies, bearer tokens, and DPoP tokens adapt the same scoped session
model. DPoP binds a token to a client's proof key; an invalid proof must fail
rather than fall back to bearer authentication. The OAuth token-exchange
vocabulary gives these grants a familiar meaning.

A device that exchanges a plain pairing link with a DPoP proof gets a one-hour
token on a session that renews: presenting the token, even expired, with a
proof from the same key moves the session's expiry 30 days out and returns a
fresh token for the same session. The session itself must still be unexpired
and unrevoked, so a device idle past the window pairs again. Renewal stays in place rather than issuing a
successor, so live sockets keep their session, Sharing & access shows one row
per device for its whole renewal window, and one revoke ends it. CoCode Connect,
CLI and desktop sessions never renew, so unlinking Connect or rotating
their credential still cuts a device off.

A [peer link](remote.md#peer-links)'s session renews on use instead: its
bearer token is never reissued, so the session row alone holds its deadline and
the token's own expiry is ignored. Authenticating a call from it moves the
row 30 days out, at most once a day so a busy link does not write on every
call. Only an unexpired, unrevoked row moves, so an idle link still ends after
30 days and a revoke is final.

Standalone issue tracker tokens use stable keys in the environment’s secret store
so they survive server upgrades. Project bindings identify the tracker and scope.

### Guest links are not sessions

A [guest link](../user/guest-links.md) gives one browser read access to one
thread and a way to propose messages. Its tokens are HMACs of the thread and
share id under a server key ([GuestShareService](../../apps/server/src/guest/GuestShareService.ts)),
so nothing secret is stored. The share in the thread projection is the only
state: replacing, closing, or archiving it revokes every token, and the
orchestrator's serial commands make redeeming and sending happen once. Guest
tokens never enter `SessionStore`, so no RPC, WebSocket, or MCP path can accept
one. Guest routes also require CoCode Connect to still serve the link's hostname;
the request's Host header is not checked, because a LAN client can forge it.

### MCP clients are a separate audience

Agents CoCode did not launch sign in to `/mcp` through a narrow OAuth
authorization-code server ([McpOAuth](../../apps/server/src/auth/McpOAuth.ts)).
It accepts loopback redirect URIs for agents on the user's machine and any
HTTPS redirect for hosted agents (ChatGPT, bots). An HTTPS redirect means a
link someone else sends the owner can deliver access to that someone, so the
approval page names the host access goes to and approving stays the owner's
call. Every client is public and proves itself with PKCE; a client that asks
for a secret is registered without one. Client registration is stateless, so an unauthenticated caller cannot grow server
state. Approval spends a one-time pairing code, or uses a browser session with
`access:write`; proof-bound CoCode Connect codes are refused without being spent.

The user grants either read-only access or a runtime-mode ceiling, not a
scope list: MCP tools are all orchestration, and `orchestration:operate`
alone would let an agent start a thread in full access and act through it.
The result is an ordinary session with subject `mcp-client`. A read-only
grant holds `orchestration:read` alone. On `/mcp` it passes only tools
declared as reads in [McpToolAccess](../../apps/server/src/mcp/McpToolAccess.ts),
where every tool must declare who may call it to compile. Any other grant adds
`orchestration:operate` and a signed ceiling. Only `/mcp` accepts these sessions, and for a
[peer link](remote.md#peer-links)'s session alone the thread routes in
[linkThreadHttp](../../apps/server/src/peer/linkThreadHttp.ts), which only read, and the
client pairing described below. Every other HTTP and WebSocket
path rejects that subject, because the RPC surface would let the agent act
above its ceiling. Inside MCP the credential sets the limits and tool
parameters only pick targets; see
[threadAccess](../../apps/server/src/mcp/threadAccess.ts).

[McpClients](../../apps/server/src/auth/McpClients.ts) is the only issuer of
that subject. OAuth approval, peer links, personal access tokens and the
`cocode thread` CLI all go through it, and
`cocode auth session issue --subject mcp-client` fails. So every grant records
its credential kind and access level on its `auth_sessions` row, with the
matching scopes and ceiling. A session from the generic issuer holds scopes
with no ceiling and no recorded access, and `/mcp` reads it as
`approval-required`.

A personal access token is an `mcp-client` session whose signed token carries
a `cocode_pat_` prefix. The `auth_sessions` row is its only state. The server
stores no token or hash, and revoking the row ends the token. `/mcp` answers a
rejected prefixed token with `invalid_token` and no `resource_metadata`,
because the fix is a new token, not an OAuth sign-in. Creating one over HTTP
needs `access:write` and every scope of the chosen level, the same rule as a
pairing credential. The cap of 25 active tokens counts and inserts in one
SQLite transaction.

Tokens and refresh tokens cross the wire as `Redacted` schema fields, so logs
and traces print no secret. Only the one-time reveal on the page and the CLI
unwrap them.

An OAuth grant lasts 90 days, and each access token lasts one hour. The token
response adds a refresh token: `cocode_rt_` and an HMAC over
`{sid, gen, cid, exp}`, signed with its own server secret. `cid` is an HMAC of
the OAuth client id, so another client cannot spend the token.

A refresh is one compare-and-increment of
`auth_sessions.mcp_refresh_generation`, so refresh tokens need no store either.
Clients can refresh twice in parallel with one token, so the previous
generation still refreshes for 60 seconds after a rotation. After that, or
with an older generation, a refresh revokes the grant as a replay. An access
token never outlives its grant. Peer links and `cocode thread` sessions keep a 30-day token with no
refresh.

A full-access [peer link](../../apps/server/src/peer/PeerClientPairing.ts) may
mint a one-time pairing for a client of the environment that holds it. Its
agents already run as this machine's user and could run `cocode auth pairing create`,
so this adds no authority; a narrower link would gain some, so it is refused
here, on the linked side, whatever the linking side sent. The pairing carries
the client's scopes on the linking environment intersected with a normal
pairing's. A person starts it: the linking environment exposes it as a WebSocket
RPC behind `access:write`, and the linked side as an HTTP route that accepts only
a link's session. It is not an MCP tool, because a tool is reachable by whatever
holds a thread credential, and hiding one from tool listings is only discovery. The same route
mints a code that links another environment at a chosen access level, and the linking side's RPC
requires the caller to hold that level's scopes.

Four additional execution boundaries live on the server:

- **Workflow runs require the broadest allowed mode.** Because a workflow run picks its own modes,
  only a caller at the environment's broadest mode (full access, or a managed policy's ceiling
  below it) may start or mutate runs, write workflow stores, or read webhook paths; narrower
  callers may only read runs.
- **Local MCP commands belong to one provider session.** Only its current credential can use its
  gateway routes. Worktrees of the same project share discovery replies on disk. Keep credentials,
  command arguments and environment settings out of those files.
- **Worktree layout commands require exact-text human approval.** `cocode.json` `worktreeLayout`
  commands run as the server's OS user only through
  [`TaskFolders`](../../apps/server/src/workspace/TaskFolders.ts), which checks exact-text approval
  (recorded only by a client session holding `terminal:operate`; enforced by
  `cocode/no-layout-command-approval-writes`), managed policy, and the asking thread's live mode at
  every run (rechecked after waiting on another command). Agents below Full access get neither
  layout commands nor project setup scripts, approved or not.
- **Repository push hooks below Full access require digest approval.** When an agent below Full
  access pushes via `pull_request_create`, Git runs with hooks disabled (`-c core.hooksPath=/dev/null`
  and `hook.<name>.enabled=false` via `GitVcsDriver.RepositoryHooks`) unless a person approved the
  discovered hooks by content digest via [`McpClientInput`](../../apps/server/src/mcp/McpClientInput.ts)
  elicitation. Hooks are re-read immediately before pushing and launched through a temporary
  launcher directory under `push-hooks` in the server's state directory; unreadable hooks fail
  closed, and Claude/Codex adapters never auto-approve CoCode's own elicitation prompts.

Issuer and resource URLs come from the request's Host and
`X-Forwarded-Proto`, so one server answers over loopback, Tailscale Serve and a
CoCode Connect tunnel. A proxy that rewrites Host or drops the protocol header
breaks sign-in.

The static handler sends `Content-Security-Policy: frame-ancestors 'none'` and
`X-Frame-Options: DENY` on every HTML response
([http.ts](../../apps/server/src/http.ts)). The consent page `/connect-agent`
is an SPA route. The server also serves it as `/Connect-Agent` and
`/connect-agent/`, so a header on one path misses those spellings.

`/mcp` answers 403 to every request with an `Origin` header, because the server
gives Effect's MCP transport no `allowedOrigins`. The Streamable HTTP spec
requires that check against DNS rebinding. Agents that run outside a browser
send no `Origin`. To admit a browser-based MCP client, give the transport an
explicit allow list.

Bearer and DPoP clients obtain short-lived WebSocket tickets through authenticated
HTTP so long-lived tokens stay out of socket URLs. A ticket names the route it
opens: the RPC socket, or the media routes (device hub, preview stream), which
share one ticket across `<img>`, `EventSource` and several sockets. A DPoP
client's RPC ticket is bound to its proof key and the upgrade carries a fresh
proof in the `dpop` query parameter, since a WebSocket cannot set headers; a
ticket captured on a plain HTTP LAN route is useless without the key, and the
proof's `jti` is consumed like any other. Media tickets stay bearer because each
media request would need its own proof. Clients that predate this mint unbound
tickets that open either route. Browser sessions can authenticate the upgrade
with their cookie. A successful handshake grants no
extra authority: [every RPC declares a required
scope](../../apps/server/src/auth/RpcAuthorization.ts), and the WebSocket RPC
group's `RpcScopeAuthorization` middleware checks it before any handler runs.

Scope changes must not prevent older clients from connecting. Token exchange
intersects recognized requests with the pairing grant; retired and unknown names
are dropped. A request with no granted scopes fails before consuming the link.
Stored credentials are never expanded when scopes split.

Auth responses keep `scopes` within the original wire vocabulary and include
`permissions` for the exact grant. New clients use `permissions` when present,
even if empty. Older servers omit it, so clients use legacy parent checks for
features those servers already support. These client checks never change server
authorization. Permission errors likewise retain a legacy `requiredScope` and
add the exact `requiredPermission`, so a denied RPC stays decodable by old clients.
Unknown response permissions are ignored; grant inputs stay strict.

Desktop restarts forget the previous local bearer token, so its reusable
bootstrap grant replaces earlier sessions for the same subject and method.
Revocation and insertion share a [database
transaction](../../apps/server/src/persistence/AuthSessions.ts); a failed
replacement must leave the old credential usable. Pairing and browser sessions
do not follow this replacement rule.

### Reusable dev credential

Web development environments can accept one `COCODE_DEV_AUTH_TOKEN` across
worktrees and ports on one hostname. The token and startup URLs that contain it
grant administrative access. Desktop and non-development servers ignore it. See
the [development runbook](../operations/development.md#reusable-dev-credential)
for setup.

Each environment hashes the value and seeds its own database record at startup.
Environments do not share SQLite data, signing keys, environment IDs, session
records, pairing grants, or revocation state. Local revocation persists after
restart and does not affect another worktree. Removing or rotating the value
and restarting invalidates the old credential and its WebSocket tickets.

Normal credentials keep precedence. A rejected normal credential never falls
back to the reusable credential. OAuth exchanges create ordinary local bearer
or DPoP children with normal expiry and revocation. The reusable cookie expires
after 30 days.

## The environment is the filesystem boundary

Projects are organizational boundaries, not filesystem sandboxes.
`filesystem:read` permits reading files the server account can read, including
absolute paths outside a project. This lets clients display artifacts that an
agent writes in a temporary directory. Relative paths and writes still follow
the [workspace path rules](../../apps/server/src/workspace/WorkspaceFileSystem.ts).

Signed asset URLs are bearer credentials. A URL for media on the host grants
access to one canonical file and its device/inode identity, not its containing directory.
[Asset access](../../apps/server/src/assets/AssetAccess.ts) rechecks the opened
file's identity when serving it, so atomic replacement requires a new URL while
editing the same file in place does not. An HTML file authorized this way cannot
load sibling assets; directory-scoped workspace previews are a separate grant.
Clients should share the authored file reference so they do not disclose the
temporary URL's credential. `filesystem:read` is checked when the URL is minted,
not when it is served: a URL issued before the grant was revoked keeps working
until it expires, and it is not bound to the session that minted it.

Host videos can change in place. Their [HTTP
responses](../../apps/server/src/http.ts) omit cache validators because file
metadata cannot prove byte-for-byte identity for `If-Range`. Adding weak
validators would turn native-player seeks into full downloads.
