# Outside agents

Agents that CoCode did not start can work with an environment through its MCP
server. They can read projects and threads, start and message threads, and
check which providers and models are available. This covers Claude Code or
Codex in your own terminal, ChatGPT, Claude, and bots that support MCP. An
agent signs in once or uses an access token, and you choose what it can do.

Set agents up in **Settings → Outside agents**, and pick the environment with
the machine picker. The page shows the environment's MCP URL, setup for common
agents, and the agents that can reach your environments.

## Get the MCP URL

**Settings → Outside agents** shows the MCP URL and the address of each route
to the environment. The URL is the environment's address followed by `/mcp`,
for example:

```text
https://<environment-address>/mcp
```

When CoCode Connect serves the environment, the URL at the top is its CoCode
Connect address, which agents can reach from anywhere. Otherwise it uses the
route this device is connected over, so an agent on the same device can reach
it. For an agent that runs elsewhere, use the address of a route that it can
reach. **Copy MCP URL** in a saved environment's menu in
**Settings → Environments** gives the same URL as the top of the page.

- **An agent on your own computers** can use `localhost` on the host, CoCode
  Connect, or any `https` address, such as
  [Tailscale HTTPS](./remote-access.md#tailscale-https). Signing in sends the
  agent's credentials to the environment, and agents only do that over `https`
  or to `localhost`. A plain-`http` LAN or Tailscale address, like
  `http://100.x.y.z:3773`, lets an agent find the environment but not finish
  signing in. With an access token, CoCode also accepts a plain-`http` address,
  but anyone on that network can read the token.
- **A hosted agent**, such as ChatGPT or a bot running in the cloud, must reach
  the environment from the internet. Use the CoCode Connect address. A Tailscale
  address only works from your own tailnet.

## Approve a sign-in

The first time an agent connects, it opens a sign-in page.
The page names the agent, shows its client ID and how long the sign-in lasts,
and says where its access goes:

- For an agent on your computer, approval returns to a `localhost` address on
  the computer that opened the page.
- For a hosted agent, approval goes to that service, such as `chatgpt.com`.
  Anyone who runs that service gets the access.

Only approve a sign-in you just started.
For a CoCode Connect tunnel, sign in with the account linked to the environment.
Choose the agent's access, then approve it.
To use a code, select **Use a sign-in code instead**.

For other routes, enter a pairing code from
**Create pairing code** in **Settings → Outside agents**, or from
`cocode auth pairing create` on the host. A code from the page carries the
access you pick there, so pick the same access on the sign-in page. A browser
already signed in to the environment with permission to manage access can
approve without a code.

Then choose what the agent may do:

- An agent with **Read only** access can read projects and threads.
  It can see the available providers and models. It cannot change anything.
- **Supervised** through **Full access** also let it start, message and stop
  threads in every project. A thread it starts or steers cannot run with more
  permissions than the mode you chose.

## Claude Code

```sh
claude mcp add --transport http cocode https://<environment-address>/mcp
claude mcp login cocode
```

`claude mcp login` opens the sign-in page in your browser. On a machine
without a browser, add `--no-browser`, open the printed URL elsewhere, and
paste the final URL back when asked. `claude mcp list` shows `cocode` as connected
once you approve.

## Codex

```sh
codex mcp add cocode --url https://<environment-address>/mcp
codex mcp login cocode
```

`codex mcp login --no-browser` prints the sign-in URL instead of opening it.
`codex mcp list` shows `cocode` with OAuth once you approve.

## ChatGPT

These steps follow OpenAI's documentation. They are not tested with CoCode yet.
Use **Copy URL and open ChatGPT** in **Settings → Outside agents**.
Then add the environment as a plugin:

1. Select **+**, then **Add custom MCP server**.
2. Set the server URL to `https://<environment-address>/mcp`, using the CoCode
   Connect address.
3. Choose **OAuth** for authentication. ChatGPT discovers the rest. You do not
   need a client ID or secret.
4. Create it as a plugin.
5. Install it.
6. Approve the sign-in.

## Claude on the web, desktop and mobile

These steps follow Anthropic's documentation. They are not tested with CoCode
yet. Claude connects from Anthropic's cloud, not from your device, so it needs
the CoCode Connect address.
Use **Open in Claude** in **Settings → Outside agents** to fill in the connector.
You can also add it yourself:

1. In Claude, add a custom connector.
2. Set the URL to `https://<environment-address>/mcp`, using the CoCode Connect
   address.
3. Approve the sign-in page that opens.

## Other agents and bots

Any agent that supports remote MCP servers over HTTP with OAuth can connect. Give
it the MCP URL and choose OAuth, and the agent finds the sign-in settings itself.

**Settings → Outside agents** includes setup for Cursor, VS Code, OpenClaw, and Hermes Agent.
It also offers setup links or messages for Poke, Grok Bot, Muse, and Instinct.
Hosted apps need an internet address.
Run setup commands on the computer that runs the agent.
An agent without OAuth support can
connect with an access token if it can send a custom header.

## Use an access token

An access token is for agents that send a fixed header instead of signing in,
such as scripts, CI jobs and headless runs. A token works only on the MCP
server. It cannot open the app or connect a client.

To create one, choose **Create access token** in **Settings → Outside agents**.
Give it a label. Then pick its access and lifetime. On the host, you can also
run:

```sh
cocode auth token create --label ci --access read-only --ttl 30d
```

`--access` takes `read-only`, `approval-required`, `auto-accept-edits`, `auto`
or `full-access`. Add `--token-only` to print only the token.

- **Read only** is the default. With **Auto** or **Full access**, anyone who has
  the token can start threads that run commands without your approval. The page
  asks you to type the level before it creates the token.
- A token lasts 30 days by default and 365 days at most. No token lasts forever.
- One environment holds 25 active tokens at most. Revoke one to create another.
- On the page, your session needs permission to manage access and every
  permission that the token gets.
- If the server that runs from the same CoCode home is too old to accept tokens,
  `cocode auth token create` stops and asks you to update it.

CoCode shows the token only once. Store it as `COCODE_TOKEN` where the agent
runs, then add the server.

Claude Code:

```sh
claude mcp add --transport http cocode https://<environment-address>/mcp --header "Authorization: Bearer $COCODE_TOKEN"
```

Codex, in `~/.codex/config.toml`:

```toml
[mcp_servers.cocode]
url = "https://<environment-address>/mcp"
bearer_token_env_var = "COCODE_TOKEN"
```

The page shows the token setup for Cursor and VS Code too. ChatGPT cannot send
a token, so it needs a sign-in.

CoCode refuses a revoked or expired token and does not offer a sign-in instead,
so the agent stops connecting. Create a new token. Then give it to the agent.

A bot that supports MCP Events (`io.modelcontextprotocol/events`) can learn
when something happens without reading threads over and over: a turn ended, an
agent waits on a person, a guest asked something, a watched pull request woke
its thread. [Workflow runs](workflows.md) are events too: a run started, paused,
resumed or ended, or waits on a person. A bot can poll, stream, or receive each
event type by webhook, narrowed to projects and threads or to workflows and
runs; runs another run started are left out unless asked for, as subagent
threads are, and narrowing thread events to a run picks out its agent steps.
The environment keeps its latest 1,000 milestones in memory, so a bot that was
away longer, or reconnects after a restart, is told some may be missing and
should reread what it cares about. Webhooks go only to public `https` addresses,
a subscription lasts at most an hour before the bot must renew it, and signing
the bot out ends its subscriptions. To test with a receiver on your own machine
or network, start the environment with `COCODE_MCP_WEBHOOK_ALLOWED_HOSTS` set to
its host names, for example `localhost,127.0.0.1`; those hosts may also use
plain `http`.

## Scripts on the host

On the machine that runs the environment, `cocode thread` uses the same tools
without a sign-in:

```sh
id=$(cocode thread start . "Find why the tests are slow")
cocode thread send "$id" "Now fix it" --wait
cocode thread show "$id"
cocode thread list
```

`.` means the project that contains the current folder; a project id also
works. A new thread uses the project's default model and permission mode, and
runs in the project folder unless you pass `--worktree <base-branch>`. Its title
is the message's first line, or `--title`; add `--generate-title` to have it
named from the message, as threads started in the app are. `send` never
interrupts: a busy thread gets the message as its next turn. Pass `-` as the
message to read it from stdin.

To choose the model, pass `--provider <instance-id> --model <slug>`. Add
`--option id=value` for each model option. For reasoning effort, Codex uses
`--option reasoningEffort=high`, while Claude uses `--option effort=high`.
Option ids and allowed values depend on the provider and model; use those
reported by `orchestrator_capabilities`. `true` and `false` set on/off options.

`--wait` prints the agent's reply. It exits 1 when the run fails or stops, and
2 when the agent waits for an answer you give in the app. Add `--json` for a
result that always includes the thread id.

## See and revoke agents

**Settings → Outside agents** lists the agents of each environment. Each one
shows how it connected, what it can do, when it was last used and when it
expires. **Settings → Sharing & access** lists them too, with your other
clients. An environment that runs an older CoCode shows a notice to update it
instead of its agents.

To revoke an agent, choose **Revoke** next to it. The agent cannot make new
requests after that. Threads it already started keep running. On the host,
`cocode auth session list` and `cocode auth session revoke <id>` work for every
agent. `cocode auth token list` and `cocode auth token revoke <id>` work for
access tokens. **Revoke others** in **Settings → Sharing & access** also revokes
every outside agent and access token.

### How long access lasts

- A sign-in lasts 90 days. The agent renews its access every hour in the
  background, so you approve it again only after 90 days.
- An agent that does not renew loses access after an hour and must sign in
  again. Give such an agent an access token instead.
- CoCode ends a sign-in when an agent renews with a credential that it already
  replaced, because a reused credential can show that someone copied it. This
  also happens when two computers share one agent's saved sign-in. Sign in on
  each computer instead.
- An access token lasts the number of days you chose.
- A [linked environment](./remote-access.md#link-another-environment) lasts 30
  days.

### Environments this browser cannot reach

When you are signed in to CoCode Connect, the page also lists the agents of
every environment linked to your account. This includes environments that this
browser cannot reach. CoCode Connect keeps a copy of each linked environment's
agent list. The environment updates it every hour, and a few seconds after an
agent signs in or you revoke one in the app. The list shows **As of** with the age
of the copy.

A copied row has no **Revoke** button. Its agent can still act on the
environment if the agent reaches it another way. To revoke the agent, open this
page on a device that reaches the environment. You can also run
`cocode auth session list` and `cocode auth session revoke <id>` on the host.

The copy holds each agent's name, kind, access, times, and the host that its
access goes to. It never holds a token or an agent's address. Removing the
environment from CoCode Connect deletes the copy. Environments that are not
linked to CoCode Connect send no copy.
