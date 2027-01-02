# Outside agents

Connect external agents (Claude Code or Codex in your terminal, ChatGPT, Claude, or any MCP client) to your CoCode environment over MCP. Open **Settings → Outside agents** or run **Use CoCode in another app (MCP)** from the command palette. For the reverse direction, see [MCP servers and skills](./tools.md).

**Access covers the environment.** A project ID selects a target without restricting access to it. Don't authorize a client that should only see one project.

Enable [CoCode Connect](./remote-access.md) for cloud assistants, or [link environments](./remote-access.md#link-another-environment) to reach other machines through the same connection. Copy the **MCP URL** in **Settings → Outside agents**, **Settings → Sharing & access**, **Settings → Environments → Copy MCP URL**, or by running `cocode mcp url` on the host. OAuth requires `https://` or `localhost` (access tokens also work over plain `http://` on trusted networks).

## CLI clients and ChatGPT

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

Call `cocode_thread_launch` with a `title`, a `message`, and either `projectId` or `scratch: true`. Include a unique `clientRequestId` for recovery. Follow up with `cocode_thread_wait` or `cocode_thread_read`. Outside agents can't be woken automatically.

If a launch reply is lost, call `cocode_thread_list` in the same session and environment before retrying. Pass the original `clientRequestId` and `projectId` (for Scratch, use `allProjects: true`).

- **MCP Events (`io.modelcontextprotocol/events`)**: Bots can poll, stream, or subscribe via HTTPS webhooks (up to 1-hour leases; latest 1,000 milestones buffered in memory) for turn, approval, guest, PR watch, and workflow events. For local webhook testing, set `COCODE_MCP_WEBHOOK_ALLOWED_HOSTS=localhost,127.0.0.1` on the server.

### Request a completion notice

An agent inside CoCode can pass `notifyOnCompletion: true` to `cocode_thread_launch`.
CoCode queues one notice for that agent after the first run and its delegated work finish.
The notice can start another paid turn. A restart, a lost connection, or a wait over 24 hours can prevent delivery.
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
- Without `--worktree`, a thread starts where the project's new threads do by default. Pass `--local` to start it in the project folder even when that default is a new worktree.
- `--wait` prints the reply and exits `1` on failure/stop or `2` when waiting for user input. Add `--json` for structured output including the thread ID.
- `cocode thread configure` changes the next turn's model (wait for idle before switching providers; leaves permission mode unchanged).
- `cocode thread send` answers a pending question. Pass `--fresh` to start a fresh provider session after answering (literal `/clear` here sends text).
- Use `cocode thread settle "$id"` to move a finished thread out of the active list, and `cocode thread unsettle "$id"` (or send a message) to reopen.
- For scripts, `cocode thread show "$id" --json` includes each message's author in `createdBy` and how it arrived in `creationSource`.

### Answer a question

`cocode thread list` shows `needs input` when a thread needs a response. Run `cocode thread questions "$id"` (`--json` for scripts) to find the request ID, question ID, and option values, then answer single-question prompts directly:

```sh
cocode thread answer "$id" "blue-1" --request request-2 --question color
```

Use CoCode for approvals, structured questionnaires, multi-question requests, and multi-select questions. If a request closes, check the current questions before answering again.

## See and revoke agents

**Settings → Outside agents** (and **Settings → Sharing & access**) lists every connected agent and access token for each environment, including its access level, last use, and expiry.

- Choose **Revoke** to cut off access immediately (already-running threads finish). On the host, use `cocode auth session list` / `revoke <id>` and `cocode auth token list` / `revoke <id>`.
- **How long access lasts**: OAuth sign-ins last **90 days** with hourly background renewal (agents that do not renew lose access after an hour; use an access token instead). Reusing an already-replaced refresh credential revokes the sign-in. Access tokens last their configured TTL; [linked environments](./remote-access.md#link-another-environment) last 30 days.
- **Unreachable linked environments**: When signed in to CoCode Connect, **Settings → Outside agents** also shows a read-only **As of** snapshot of each linked environment's agent list (names, kinds, access, times—never tokens). Revoke from a device that can reach the environment or directly on the host.
