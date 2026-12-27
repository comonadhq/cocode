# Outside agents

Connect external agents (Claude Code or Codex in your terminal, ChatGPT, Claude, or any MCP client) to your CoCode environment over MCP to read projects and threads, launch and message threads, and monitor events. An agent signs in once or uses an access token, and you choose what it can do.

## Quick setup

Set agents up in **Settings → Outside agents** (or open the command palette with `Cmd/Ctrl+K` and run **Use CoCode in another app (MCP)**) and pick the environment with the machine picker. The page shows the environment's MCP URL, CoCode Connect tunnel status, setup for common agents (Claude Code, Codex, ChatGPT, Claude, Poke, Grok Bot, Muse, Instinct, Cursor, VS Code, OpenClaw, Hermes Agent, and others), and the agents that can reach your environments.

- Cloud assistants (like ChatGPT or Claude) require **CoCode Connect** enabled on the environment.
- To also reach other machines through the same connection, [link them](./remote-access.md#link-another-environment).
- To copy the raw MCP endpoint (`https://<environment-address>/mcp`), use **Settings → Outside agents**, **MCP URL** in **Settings → Sharing & access**, or **Copy MCP URL** in **Settings → Environments** for a saved remote environment.
- OAuth requires `https://` or `localhost` (plain `http://` LAN/Tailscale addresses cannot complete OAuth; an access token works over plain `http://` on a trusted network, though anyone on that network can read the token).

### CLI clients and ChatGPT

- **Claude Code**:
  ```sh
  claude mcp add --transport http cocode https://<environment-address>/mcp
  claude mcp login cocode   # add --no-browser on headless hosts
  ```
- **Codex**:
  ```sh
  codex mcp add cocode --url https://<environment-address>/mcp
  codex mcp login cocode    # add --no-browser on headless hosts
  ```
- **ChatGPT / Claude / other OAuth MCP clients**: Use the setup shortcut in **Settings → Outside agents** or add a custom remote MCP server pointing to `https://<environment-address>/mcp` (CoCode Connect address) with **OAuth** authentication (no client ID or secret needed).

## Approve access and permissions

The first time an outside agent connects, approve its sign-in page (via your CoCode Connect account, an already-authorized browser, or a one-time pairing code from **Settings → Outside agents** — which locks access to the chosen level — or `cocode auth pairing create`):

- **Read only**: Inspect projects, threads, providers, and models.
- **Supervised → Full access**: Also launch, message, and stop threads up to the granted permission mode. Managing [workflow runs](./workflows.md) or using approval-skipping agent modes requires **Full access** (or your policy's maximum mode).

## Use an access token

An access token is for agents without OAuth support (scripts, CI jobs, headless runs) that send a fixed `Authorization: Bearer` header. Tokens work only on the MCP server and cannot open the app or connect a client.

Create one from **Settings → Outside agents → Create access token** or on the host:

```sh
cocode auth token create --label ci --access read-only --ttl 30d
```

- `--access` accepts `read-only`, `approval-required`, `auto-accept-edits`, `auto`, or `full-access` (add `--token-only` to print only the token).
- Tokens last 30 days by default (max 365 days), up to 25 active tokens per environment.
- CoCode shows the token once. Store it as `COCODE_TOKEN` and configure your client:
  - **Claude Code**: `claude mcp add --transport http cocode https://<environment-address>/mcp --header "Authorization: Bearer $COCODE_TOKEN"`
  - **Codex** (`~/.codex/config.toml`): set `url = "https://<environment-address>/mcp"` and `bearer_token_env_var = "COCODE_TOKEN"` under `[mcp_servers.cocode]`.

## Available tools and limits

Tools that act as a running CoCode thread (`delegate_task`, `create_threads`, `request_secret`, `html_render`, `preview_*`, `device_*`, `cocode_worktree_handoff`) only work for agents running **inside** CoCode.

- Use `cocode_thread_launch` + `cocode_thread_wait` / `cocode_thread_read` to run and follow work.
- Pass `projectId` or `threadId` explicitly (or `allProjects: true` on `cocode_thread_list`).
- **MCP Events (`io.modelcontextprotocol/events`)**: Bots can poll, stream, or subscribe via HTTPS webhooks (up to 1-hour leases; latest 1,000 milestones buffered in memory) for turn, approval, guest, PR watch, and workflow events. For local webhook testing, set `COCODE_MCP_WEBHOOK_ALLOWED_HOSTS=localhost,127.0.0.1` on the server.

### Request a completion notice

An agent inside CoCode can pass `notifyOnCompletion: true` to `cocode_thread_launch`.
CoCode queues one notice for that agent after the first run and its delegated work finish.
The notice can start another paid turn. A restart, a lost connection or a wait over 24 hours can prevent delivery.
Outside clients can use `cocode_thread_wait` with the returned run ID.

### Stop a run that does not respond

An outside client with write access can use `cocode_thread_force_stop` when a run ignores Stop.
Supply the thread ID and the run ID that you saw. A newer run invalidates the request.
Only use this command when you want to end the agent process. Use `task_cancel` for delegated work.

## Host scripts (`cocode thread`)

On the server machine itself, drive threads directly without OAuth:

```sh
id=$(cocode thread start . "Find why the tests are slow")
cocode thread send "$id" "Now fix it" --wait
cocode thread send "$id" "Start over: review the diff" --fresh
cocode thread show "$id"
cocode thread configure "$id" --provider codex --model gpt-5.5
cocode thread settle "$id"
cocode thread list
```

- Pass `--worktree <base-branch>`, `--title` / `--generate-title`, `--provider <id> --model <slug>`, `--option id=value` (e.g. `reasoningEffort=high` for Codex, `effort=high` for Claude), or `-` to read the prompt from stdin.
- `--wait` prints the reply and exits `1` on failure/stop or `2` when waiting for user input. Add `--json` for structured output including the thread ID.
- To start a fresh provider session in the same thread, pass `--fresh` to `cocode thread send`. The composer's `/clear` does not work here: `cocode thread send` passes it to the provider as ordinary message text.

Use `cocode thread settle "$id"` to move a finished thread out of the active list. If a turn is running, it settles when the turn ends. Run `cocode thread unsettle "$id"` or send a message to bring it back.

For scripts, `cocode thread show "$id" --json` includes each message's author in `createdBy` and how it arrived in `creationSource`.

### Change the model

Run `cocode thread configure "$id"` to see the saved provider, model and options. Add `--json` for scripts.
Give both `--provider` and `--model` to save a selection. Repeat `--option` for each model option.

```sh
cocode thread configure "$id" --provider codex --model gpt-6.3-astra --option reasoningEffort=high
```

The command prints the saved selection. It leaves the permission mode unchanged.

### Answer a question

`cocode thread list` shows `needs input` when a thread needs a response. `cocode thread send` answers that question instead of queuing a new turn. With `--fresh` it exits with an error until the question is answered.

Run `cocode thread questions "$id"` to find the request ID, question ID, and option values. Add `--json` for scripts.
For a request with one question, pass the exact option value or your own text if the question allows it.

```sh
cocode thread answer "$id" "blue-1" --request request-2 --question color
```

Use CoCode for approvals, structured questionnaires, requests with several questions, and questions that allow multiple selections.
If a request closes, check the current questions before you answer again.

## See and revoke agents

**Settings → Outside agents** (and **Settings → Sharing & access**) lists every connected agent and access token for each environment, including its access level, last use, and expiry.

- Choose **Revoke** to cut off access immediately (already-running threads finish). On the host, use `cocode auth session list` / `revoke <id>` and `cocode auth token list` / `revoke <id>`.
- **How long access lasts**: OAuth sign-ins last **90 days** with hourly background renewal (agents that do not renew lose access after an hour; use an access token instead). Reusing an already-replaced refresh credential revokes the sign-in. Access tokens last their configured TTL; [linked environments](./remote-access.md#link-another-environment) last 30 days.
- **Unreachable linked environments**: When signed in to CoCode Connect, **Settings → Outside agents** also shows a read-only **As of** snapshot of each linked environment's agent list (names, kinds, access, times—never tokens). Revoke from a device that can reach the environment or directly on the host.
