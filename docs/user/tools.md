# MCP servers and skills

In **Settings → Tools**, select the environment and **All projects**. Choose **Add server** for a new configuration or **Found in your agents → Add** to copy an existing one. Both apply to the whole environment. For [one project](#per-project), ask an agent to add the server there.

Mark credentials **Secret**. Supply keys and sign in again on each host. The iOS app lists each server once across environments—tap one to sign in, edit it, or add it to another host. To connect another app to CoCode, see [Outside agents](./outside-agents.md).

Command servers normally start on demand. Enable **Start with every session** for file watchers or ports. Codex and Claude pick up changes on the next message after background work finishes. Claude also waits for a one-time scheduled wakeup. For stale tools or startup failures, run **Restart agent session** in the command palette.

If an agent's own server asks you to sign in, choose **Turn off** to skip it in new Claude and Codex sessions on that environment, and restore it under **Settings → Tools → Found in your agents → Turn on** (on iOS, **Settings → Environments → Tools**).

## MCP servers

To edit `~/.cocode/userdata/settings.json` on the host, use lowercase names starting with a letter, up to 48 letters, digits, underscores, or hyphens. Names `cocode` and `cocode-direct` are reserved. Use variable references for secrets. Invalid JSON can reset behavior to defaults until fixed.

```json
{
  "mcpServers": {
    "playwright": { "command": "npx", "args": ["@playwright/mcp@latest"] },
    "github": {
      "url": "https://api.githubcopilot.com/mcp/",
      "headers": { "Authorization": "Bearer ${GITHUB_TOKEN}" }
    }
  }
}
```

A missing host variable skips the server. Check the server log and [service environment](./background-service.md#configure-the-service-environment). Preserve `"valueRedacted": true` entries and set secrets again after renaming. To disable a server use `"enabled": false`.

For OAuth choose **Sign in** and finish in the browser. If registration is required, enter **OAuth client** in Settings. For sign-in managed by an individual agent, leave the server in that agent's own config.

These servers come on top of the ones each agent loads from its own config, which CoCode never
edits. Claude, Codex, Cursor, OpenCode, and the ACP agents (such as Kiro and Antigravity) get
them. An ACP agent that doesn't support URL servers gets only the command ones, plus the servers
CoCode signed in to through the MCP gateway. OpenCode 1.x gets
them only when CoCode starts the OpenCode server, not on one set by URL. Muse Code and Pi aren't
supported yet.

## Skills

`"disabledSkills": ["grill-me"]` hides those skills from agents on the environment. Use each skill's
exact name. Only Claude, Codex, Cursor, Grok Build, OpenCode, and GitHub Copilot apply it; other agents
have no way to hide one skill, so they can still use it.

## Per project

Select a project in **Settings → Tools** to edit, remove, or sign in to its existing servers. To add a server manually, use the project ID under `projectSettingsOverrides` in `settings.json`:

```json
{
  "projectSettingsOverrides": {
    "<project id>": {
      "mcpServers": {
        "linear": { "enabled": false },
        "tracker": { "command": "tracker-mcp" }
      },
      "disabledSkills": { "grill-me": false, "prepare-pr": true }
    }
  }
}
```

A server with a command or URL is added to the project, replacing an environment server of the same
name. One with only `"enabled"` switches an environment server off or on for the project. Under
`disabledSkills`, `true` hides a skill in the project and `false` brings back one the environment
hides.
