# MCP servers and skills

CoCode can add MCP servers to the agent sessions on an environment and hide skills from its
agents. Ask an agent to add a server. It asks you for a key in a private card, and CoCode keeps the
key in its secret store. You can edit the environment's `<cocode-home>/userdata/settings.json`
(`~/.cocode/userdata/settings.json` by default). CoCode reads the file after you save it. Agent sessions
get the change when they next start.

If the file isn't valid JSON or holds a value CoCode can't read, CoCode runs on default settings
until the file is fixed. The server log says what it couldn't read.

## MCP servers

In the web or desktop app, open **Settings**, then **Providers**. Under **MCP servers**, add a
server or edit an existing one. Use **Find servers** to import settings from Claude Code or Codex
on the selected machine. Select a checkout to limit the import to that project. CoCode copies
environment references and disables imports with missing values. Enter the missing values before
you enable the server.

Servers go under `mcpServers`, keyed by name. A name starts with a lowercase letter and uses only
lowercase letters, digits, `-` and `_`, up to 48 characters. Otherwise the JSON from a server's docs
works as written. Never put a key or token in this file. Name an environment variable instead, as
`${NAME}`, `${NAME:-default}` or `${env:NAME}`:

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

CoCode fills in variables when an agent session starts, from the environment CoCode runs in. On
macOS and Linux it also reads them from your login shell, so an `export` in your shell profile works
for the desktop app too. A server that names a variable that isn't set is left out of the session,
and the server log says which variable.

A saved secret shows in the file as an empty value with `"valueRedacted": true`. Leave that line
as it is to keep the secret. After you rename a server in the file, set its secrets again. CoCode
redacts pasted HTTP headers and OAuth client secrets in Settings. A secret you type into the file
stays there in plain text until you save that server through Settings.

Set `"enabled": false` on a server to switch it off without removing it. The names `cocode` and
`cocode-direct` are taken by CoCode's own servers.

These servers come on top of the ones each agent loads from its own config, which CoCode never
edits. Claude, Codex, Cursor, OpenCode and the ACP agents (such as Grok and Antigravity) get
them; an ACP agent that doesn't support URL servers gets only the command ones. OpenCode 1.x gets
them only when CoCode starts the OpenCode server, not on one set by URL. Muse Code and Pi aren't
supported yet.

### Shared sign-in

Link the environment to your CoCode account. In **Settings**, open **Labs** and turn on
**Shared MCP sign-in** for the environment. In the web or desktop app, open **Providers** and
select **Sign in** for the HTTP MCP server you want to share.

Approve access in your browser. Copy the address that opens after approval. Paste it into the
sign-in dialog. New provider sessions on that environment share the sign-in. Restart an existing
agent session to use the shared sign-in. Use **Sign out** on the server to revoke access.

## Skills

`"disabledSkills": ["grill-me"]` hides those skills from agents on the environment. Use each skill's
exact name. Only Claude, Codex and OpenCode apply it; other agents have no way to hide one skill, so they
can still use it.

## Per project

Ask an agent to add a server for one project only, or to switch one off there. In the file,
`projectSettingsOverrides`, keyed by project id, changes these for one project:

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
