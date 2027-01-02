# Cursor

Run Cursor's local agent in CoCode using your paid Cursor account or `CURSOR_API_KEY`.

## Prerequisites and sign-in

- **Node.js 22.13+** on the environment's machine.
- A **paid Cursor plan** via browser sign-in or `CURSOR_API_KEY`.
- Open **Settings → Providers → Cursor** and choose **Sign in** or **Use API key** (works on remote environments and configured mobile instances too).

Each Cursor instance keeps its own login separate from your Cursor editor or CLI. A configured `CURSOR_API_KEY` overrides browser sign-in. Switching accounts or signing out stops running threads for that instance while keeping history (to revoke a key early, delete it in your Cursor dashboard).

## Capabilities and limits

- Supports streaming text, reasoning, tool activity, plans, image and file attachments, mid-turn text and attachment steering (mode changes restart the run), and **Edit from here** / checkpoint rewind (rewinding to the first message starts a fresh session).
- **Subagents**: Cursor `task` subagents appear as read-only child threads; message the parent thread to interact.
- **Forking**: Uses a [portable handoff](./composer.md#switch-providers) into a fresh Cursor session.
- **Cloud agents**: Not yet supported—runs operate locally in your CoCode workspace.

## Permission modes

- **Supervised** and **Auto** behave the same. Commands run inside the SDK sandbox, and Auto-review approves routine commands and MCP calls, asking you about actions Auto-review flags.
- **Auto-accept edits** keeps the same sandbox without Auto-review. Cursor asks before a command leaves the sandbox and before MCP calls. CoCode's own tools, such as delegation, run without asking and stay within the thread's permissions.
- **Full access** runs without the sandbox or approval prompts.

In every restricted mode, edits inside the workspace run without asking. Cursor asks before file deletes and before edits to protected files or outside the workspace, and shows the proposed change. Some temporary folders, such as `/tmp`, need no approval.

Each approval covers one action. Declining lets the agent continue without it, and replying during an approval declines it with your feedback. **Cancel** stops the turn.

## Sandbox blocked on Ubuntu

Ubuntu 23.10 and later use AppArmor to block the sandbox that restricted modes need, so turns fail with "Grok Build could not start its command sandbox on this host". Allow it once on the machine that runs CoCode:

1. Save this as `/etc/apparmor.d/cocode-cursor-sandbox`:

   ```text
   abi <abi/4.0>,
   include <tunables/global>

   profile cocode-cursor-sandbox /**/node_modules/@cursor/sdk-linux-*/bin/cursorsandbox flags=(unconfined) {
     userns,
   }
   ```

2. Load it: `sudo apparmor_parser -r /etc/apparmor.d/cocode-cursor-sandbox`
3. Restart CoCode. Until then, turns keep failing.

The profile keeps working after CoCode updates and leaves Ubuntu's restriction on for other programs. It matches by path, so any program saved at a matching path is allowed too. To avoid the setup, use **Full access**, which runs without the sandbox.

## MCP servers and plugins

To use an MCP server that needs OAuth sign-in, add it in CoCode's settings. You sign in once, and that sign-in works in every project and worktree on the environment:

1. Open **Settings → Tools** and select the environment and **All projects**.
2. Under **Found in your agents**, choose **Add** next to the server (on mobile, open the server and tap **Add**). If the server isn't listed, choose **Add server**, enter a name, select **URL**, and enter the server's URL.
3. If the server requires your own OAuth client, set **Client registration** to **Manual** and enter the client ID and client secret if any. CoCode doesn't copy `auth` settings from `mcp.json`. Choose **Add server** to save.
4. CoCode opens sign-in (or choose **Sign in** next to the server), approve access in your browser, copy the resulting redirect URL even if the page doesn't load, and paste it into **Finish sign-in**.

Other agents on the environment get this server too. See [MCP servers and skills](./tools.md) for per-project servers and supported agents.

The SDK also loads MCP servers and plugins from `~/.cursor/mcp.json`, `~/.cursor/plugins`, and (in **Full access** only) the project's `.cursor/mcp.json`.

If CoCode can't sign in to a server, you can use the [Cursor Agent CLI](https://cursor.com/install) as a fallback (remove the server from **Settings → Tools** first so CoCode's copy doesn't override `mcp.json`, then run from the project or worktree root):

```bash
agent mcp login <server>
```

If both the Grok CLI and Cursor Agent CLI are installed (both install `agent`), run `which -a agent` and call the Cursor Agent CLI by its full path (typically `~/.local/bin/agent mcp login <server>`).

A session reuses its MCP connections across messages. After adding or changing skills, plugins, or MCP logins, run **Restart agent session** from the command palette. Do the same to reconnect an MCP server that failed, or to load tools a server added during the session.
