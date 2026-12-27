# Managed policy

A managed policy lets an administrator set defaults, lock settings, and restrict capabilities (such as maximum permission mode, allowed providers, or remote access) for every user on a Mac or Linux machine. The CoCode server enforces the policy for all connected clients (desktop, web, and iOS).

## Roll out a policy

1. Author a JSON policy (see [Write a policy](#write-a-policy)). Do **not** include secrets—all local users can read the policy.
2. Validate it: `cocode policy check policy.json`.
3. Deploy via MDM or a file to [one supported location](#where-the-policy-goes).
4. Restart CoCode on the machine (policies load at startup only).
5. Verify with `cocode policy show`.

## Write a policy

```json
{
  "schemaVersion": 1,
  "organization": "Example Corp",
  "supportUrl": "https://it.example.com/cocode",
  "settings": {
    "defaultRuntimeMode": { "value": "approval-required", "locked": false },
    "enableAgentBrowserAccess": { "value": false, "locked": true }
  },
  "limits": {
    "maxRuntimeMode": "auto-accept-edits",
    "clients": ["desktop", "local-browser"]
  }
}
```

`schemaVersion` (`1`) and `organization` are required. Locked controls display your organization name and optional `supportUrl` in Settings. CoCode refuses a managed setting that holds a credential.

## Where the policy goes

Use **one** source per machine (having both a configuration profile and a policy file prevents CoCode from starting):

| OS        | Configuration profile                               | Policy file (admin-writable only)                 |
| --------- | --------------------------------------------------- | ------------------------------------------------- |
| **macOS** | Device configuration profile `uk.co.comonad.cocode` | `/Library/Application Support/CoCode/policy.json` |
| **Linux** | —                                                   | `/etc/cocode/policy.json`                         |

- **macOS profile**: Add a custom settings payload for preference domain `uk.co.comonad.cocode` with the policy's top-level keys (`plutil -convert xml1 -o uk.co.comonad.cocode.plist policy.json`). Deploy as a single device profile, since CoCode ignores user profiles (profiles cannot hold `null`; use a policy file if a setting must be `null`).

## Host the policy remotely

Deploy a pointer once, then change the policy by replacing one file on a web server:

1. Create a signing key: `openssl genpkey -algorithm ed25519 -out key.pem`, then `openssl pkey -in key.pem -pubout`. Keep `key.pem` private.
2. Sign the policy and publish the result at an `https` URL that needs no sign-in and does not redirect: `cocode policy sign policy.json --key key.pem --url https://it.example.com/cocode.jwt > cocode.jwt`.
3. Deploy this pointer in one of the locations above. It cannot hold `settings` or `limits` of its own. `cocode policy check` on the pointer confirms that the published policy works.

```json
{
  "schemaVersion": 1,
  "organization": "Example Corp",
  "remote": {
    "url": "https://it.example.com/cocode.jwt",
    "publicKeys": ["-----BEGIN PUBLIC KEY-----\n...\n-----END PUBLIC KEY-----"]
  }
}
```

CoCode downloads the policy every time it starts. If it cannot download or use it, it applies the last copy that worked. With no such copy, it **refuses to start**, so make sure each machine can reach the URL the first time.

To start without restrictions in that case instead, add `"required": false` to `remote`. Do not use this when the policy is a security control: the saved copy is in the user's home folder, so a user who deletes it and blocks the URL gets around the policy.

CoCode also accepts any earlier policy you signed for the same URL. To retire one, sign with a new key and remove the old key from the pointer.

To change the signing key, deploy both public keys in `publicKeys`, publish a policy signed with the new key, then remove the old one. Versions without remote policy support refuse to start with a pointer, so update CoCode first.

## Check what the server loaded

Run `cocode policy show` as the user running CoCode to inspect the installed policy, fingerprint, and whether the running server has loaded it. After any policy change or removal, restart the desktop app or run `cocode service restart`. Removing a policy restores the user's own saved settings.

> Note: CoCode **refuses to start** (exit code 77) if a policy is unreadable, invalid, conflicts with another policy source, uses unknown keys from a newer version, or uses unsupported keys (`limits.telemetry`, `limits.updates.feedUrl`, or `limits.updates.allowNightly`). Always validate with `cocode policy check` and upgrade CoCode before deploying newer keys.

## Settings

Run `cocode policy settings` to list every manageable path from `settings.json` and its default.

- `"locked": false` sets a default (users can override).
- `"locked": true` enforces the value across Settings and project overrides.

Key constraints:

- A default cannot add an entry (such as a provider instance); lock the entry or pin fields via [`limits.providers.instances`](#providers).
- Nullable composite settings (such as `defaultModelSelection`) are managed as a whole.
- `defaultRuntimeMode` cannot exceed [`maxRuntimeMode`](#permission-modes).
- Lock `worktreeCleanup` together with `storageCleanup` worktree rules.
- `observability` cannot be managed by policy.
- Manage `idleCompaction` (not legacy `compactIdleThreads`).
- Lock `providerInstances.<id>` as a whole, or pin per-driver fields under [`limits.providers.instances`](#providers).

## Limits

```json
{
  "schemaVersion": 1,
  "organization": "Example Corp",
  "limits": {
    "maxRuntimeMode": "auto-accept-edits",
    "clients": ["desktop"],
    "connect": false,
    "webhookTasks": false,
    "browserCookieImport": false,
    "browserExtensions": false,
    "previewTunnel": false,
    "worktreeLayoutCommands": false,
    "providers": {
      "allowedDrivers": ["claudeAgent", "codex"],
      "instances": {
        "claudeAgent": {
          "locked": true,
          "environment": [{ "name": "CLAUDE_CODE_USE_BEDROCK", "value": "1" }]
        }
      }
    },
    "updates": { "mode": "off" }
  }
}
```

### Permission modes

`maxRuntimeMode` caps all threads (`approval-required`, `auto-accept-edits`, `auto`, or `full-access`), including imported sessions and scheduled tasks. Threads above the cap cannot run until lowered.

When `maxRuntimeMode` is set, users cannot modify provider launch settings (`binaryPath`, `launchArgs`, config home, or env vars)—pin required values (including absolute `binaryPath`s so user `PATH` entries can't shadow them) in `providers.instances`. Leave `acpRegistry` out of `allowedDrivers` if you don't want users adding arbitrary ACP Registry agents.

### Clients and CoCode Connect

`clients` allows any subset of `desktop`, `local-browser`, and `remote` (keep `desktop` on desktop machines).

- Omitting `remote` restricts the server to loopback, revokes paired devices, disables LAN/Tailscale Serve/CoCode Connect, and refuses startup if a legacy service has LAN enabled (run `cocode up --no-lan`).
- Set `"connect": false` to disable CoCode Connect (including shared context sync and [guest links](./guest-links.md)) while allowing LAN/Tailscale remote access. `cocode connect login` still works so `cocode update` can download releases.

### Other capabilities

- `webhookTasks: false`: Disables scheduled-task and workflow webhooks.
- `browserCookieImport: false`: Disables importing cookies from other browsers.
- `browserExtensions: false`: Disables installing, toggling, updating, or loading browser extensions on desktop and server browsers.
- `browserExtensionNativeMessaging: false`: Disables opt-in desktop browser extension native messaging (such as 1Password biometric unlock) while still allowing regular extensions if `browserExtensions` is not disabled.
- `previewTunnel: false`: Disables remote `localhost` tunneling and port forwarding (streams tabs instead).
- `worktreeLayoutCommands: false`: Disables `cocode.json` `worktreeLayout` `create`/`remove` commands.
- `mcpGateway: false`: Leaves [MCP](./tools.md) sign-in to the agents, and starts CoCode's command servers with every Claude session. Policies that lock the older `mcpGatewayEnabled` setting to `false` keep working and mean the same.

### Providers

- `providers.allowedDrivers`: Whitelist of driver IDs (`codex`, `claudeAgent`, `cursor`, `githubCopilot`, `grok`, `opencode`, `antigravity`, `fx`, `kiro`, `pi`, `muse`, `acpRegistry`).
- `providers.instances`: Sets or locks (`"locked": true`) fields across all instances of a driver (e.g., Bedrock/gateway env vars, `binaryPath`, `launchArgs`). Locking `codex` (or using `maxRuntimeMode`) disables ChatGPT-managed Codex; locking `opencode` disables external `serverUrl`.

### Updates

- `mode`: `"auto"` or `"off"` (stops all update checks and installs for machines managed externally).

## What a policy does not cover

- **Provider CLIs**: Restrict underlying CLIs with their own managed settings (e.g., Claude Code managed settings).
- **Local admins / port forwarding**: Administrators can modify policies or CoCode binaries, and users can still port-forward loopback sockets with external tools. Use OS/MDM controls for binary integrity and network isolation.
