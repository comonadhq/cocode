# Managed policy

A managed policy lets an administrator set up CoCode for every user on a Mac or a Linux machine.
It sets defaults and locks for settings. It also sets limits, such as the broadest permission mode
or the providers that can run. The CoCode server on the machine enforces the policy for every app
that connects to it: the desktop app, a browser, and the iOS app.

## Roll out a policy

1. Write the policy as JSON. Start from the [example](#write-a-policy).
2. Run `cocode policy check policy.json`. It prints what the policy does, or what is wrong with it.
3. Deploy the policy to each machine with your device management tool, in
   [one of the supported places](#where-the-policy-goes).
4. Restart CoCode on the machine. The server reads the policy only when it starts.
5. Run `cocode policy show` on the machine to
   [see what the server loaded](#see-what-the-server-loaded).

The desktop app includes the `cocode` command. See [The `cocode` command](./install.md#the-cocode-command).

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

`schemaVersion` must be `1`, and `organization` is required. Users see the organization's name in
Settings and next to each control that the policy locks. If you set `supportUrl`, Settings links
to it. [`settings`](#settings) sets defaults and locks. [`limits`](#limits) restricts what CoCode
can do.

Every user on the machine can read the policy, so do not put credentials in it. CoCode refuses a
managed setting that holds a credential.

## Where the policy goes

Use one source on each machine:

| OS    | Policy file                                       | Configuration profile                    |
| ----- | ------------------------------------------------- | ---------------------------------------- |
| macOS | `/Library/Application Support/CoCode/policy.json` | Preference domain `uk.co.comonad.cocode` |
| Linux | `/etc/cocode/policy.json`                         |                                          |

CoCode does not merge sources. If a Mac has a profile and a policy file, CoCode does not start
until you remove one.

**Policy file.** Copy the JSON to the path for the OS. Make the file and its folder writable only
by administrators.

**macOS configuration profile.** In your device management tool, add a custom settings payload for
the preference domain `uk.co.comonad.cocode`. The payload keys are the top-level keys of the policy:
`schemaVersion`, `organization`, `supportUrl`, `settings`, and `limits`. JSON objects become
dictionaries, and JSON lists become arrays. To make the payload from a policy file that
`cocode policy check` accepts, run this command and upload the result:

```sh
plutil -convert xml1 -o uk.co.comonad.cocode.plist policy.json
```

Install the profile as a device profile, because CoCode ignores user profiles. Deploy only one
profile for this domain. A profile cannot hold `null`, so use a policy file if a setting's value
must be `null`.

## See what the server loaded

Run `cocode policy show` as the user who runs CoCode. For a server with another data directory,
add `--base-dir`. The command prints the installed policy and its fingerprint. Then it tells you if
the running server loaded that policy. The server reads the policy only when it starts, so
"Restart CoCode to apply the installed policy" means that the server still enforces the old one.

## Change or remove a policy

After you deploy, change, or remove a policy, restart the CoCode server on the machine. Quit and
reopen the desktop app, or run `cocode service restart` for the
[background service](./background-service.md). A phone or a browser that connects again does not
make the server read the policy again.

To remove a policy, delete the file or remove the profile. Then restart the server. Users get back
the settings that they chose, because CoCode never writes policy values into their settings.

## When CoCode does not start

CoCode does not start with a policy that it cannot fully enforce. The server stops with exit code
77 when one of these is true:

- It cannot read or parse the policy.
- The policy names a setting that this version does not know, or a value has the wrong type.
- The policy uses a key that CoCode does not support. Policies written for other builds can hold
  `limits.telemetry`, `limits.updates.feedUrl`, `limits.updates.allowNightly`, or the `kiro`
  provider. Remove these keys.
- A Mac has a profile and a policy file.

The error names the source of the policy and the problem. The desktop app shows that the policy
stopped its server.

`cocode policy check` finds the same problems in a JSON file and exits with code 77. For a profile,
check the JSON before you convert it. A policy for a newer version can use keys that an older
version cannot enforce, so upgrade CoCode before you deploy such a policy.

## Settings

Each key under `settings` is a setting's path in the server's `settings.json`, such as
`storageCleanup.logsAfterDays`. Run `cocode policy settings` to list every path a policy can manage,
with its default.

- `"locked": false` sets a default. It applies where the user did not choose a value, and users
  can change it.
- `"locked": true` sets the value. Users and agents cannot change it, in Settings or in project
  settings. Settings shows the control as managed by your organization. When you remove the policy,
  the user's own value comes back.

Some settings need care:

- A default cannot add an entry, such as a provider instance, because users could not remove it.
  Lock the entry instead, or set provider fields with [`providers.instances`](#providers).
- A setting that can be empty, such as `defaultModelSelection`, is managed as a whole. You cannot
  manage one field inside it.
- `defaultRuntimeMode` cannot be broader than [`maxRuntimeMode`](#permission-modes).
- `worktreeCleanup` overrides the `worktree` rules in `storageCleanup`, and projects can also set
  it. If you lock those rules, lock `worktreeCleanup` too. CoCode refuses a policy that locks only
  the rules.
- You cannot manage `observability`. Each user's environment variables, settings file, and desktop
  startup input set it, and a policy cannot override them.
- Manage `idleCompaction`, not the older `compactIdleThreads`. The idle compaction choice of a
  Claude instance still wins over `idleCompaction`.
- The fields of a provider instance override each other. Lock `providerInstances.<id>` as a whole,
  or pin single fields with [`providers.instances`](#providers). CoCode refuses a lock on one field
  inside an instance. A lock on one instance covers only that instance. To cover every instance of
  a provider, use `providers.instances`.

## Limits

`limits` restricts what CoCode can do. Leave a key out to keep the normal behavior.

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
    "previewTunnel": false,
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

`maxRuntimeMode` is the broadest [permission mode](./permission-modes.md) that a thread can use:
`approval-required` (Supervised), `auto-accept-edits`, `auto`, or `full-access`. It applies to
threads that users, agents, and scheduled tasks start, and to imported agent sessions. A thread
that is already above the limit runs no turn until someone lowers its mode. Its queued messages
send when that happens. A new thread starts at the limit when the user's default is above it.

When you set `maxRuntimeMode`, you own the launch settings of each provider: binary path, launch
arguments, config home, and environment variables. They come from
[`providers.instances`](#providers) or from CoCode's defaults, and users cannot change them. Without
this rule, a wrapper script, a launch flag, or a variable such as `NODE_OPTIONS` could turn off the
provider's approvals. Pin the variables that your users need, such as a gateway URL, in
`providers.instances`.

Variables in the environment that starts CoCode still reach providers. CoCode looks up a default
binary path, such as `claude`, on the `PATH` of that environment. The desktop app builds that
environment from files that the user controls, such as their shell profile. So a user can put their
own `claude` first on their `PATH`. For each provider that you allow, pin an absolute `binaryPath`
in `providers.instances`.

Under `maxRuntimeMode`, the mode menus of ACP agents have no effect. Antigravity is the exception,
because CoCode can place each of its modes under the limit. Users still choose which ACP Registry
agent runs. To stop that, leave `acpRegistry` out of `allowedDrivers`.

The limit sets the modes that CoCode asks the provider for. It is not a sandbox. See
[What a policy does not cover](#what-a-policy-does-not-cover).

### Clients and CoCode Connect

`clients` lists how the server can run:

- `desktop`: as the desktop app's own server.
- `local-browser`: as a server that only browsers on this machine reach, such as `cocode serve`
  without network access.
- `remote`: as a server that phones, other computers, and code.comonad.co.uk reach over the
  network.

`remote` is the choice that matters. A server that the network reaches also accepts browsers on
this machine. On a machine with the desktop app, keep `desktop` in the list, or the app cannot
start.

Without `remote`, the server works only on this machine:

- It listens only on a loopback address, and it does not start with any other host.
- It creates no pairing links and no links to other environments. At startup it signs out devices
  that paired before. The link that the server prints at startup still works.
- CoCode Connect is off.
- The desktop app starts with network access and Tailscale HTTPS off. The user's own choice stays
  saved for a later policy that allows it.
- `cocode serve --tailscale-serve` does not start.
- A [background service](./background-service.md#local-network-access) that listens on the local
  network does not start. Run `cocode up --no-lan`. If its `service.env` sets `COCODE_HOST`, set it
  to `127.0.0.1` instead. Then run `cocode service restart`.

To keep other remote access and turn off only CoCode Connect, set `"connect": false`. With CoCode
Connect off:

- The server removes its CoCode Connect link at startup and refuses to link again.
- Shared context sync and [guest links](./guest-links.md) stop, because they use CoCode Connect.
- `cocode connect link`, `cocode connect publish`, and `cocode up` with CoCode Connect stop with the
  policy's reason. `cocode connect login` still works, because `cocode update` uses that sign-in to
  download releases.
- No app offers **Approve** for a
  [new CoCode Connect device](./remote-access.md#require-approval-for-new-devices). **Deny** and
  **Revoke** still work.

### Other capabilities

- `webhookTasks: false`: scheduled tasks cannot use webhook triggers. Existing webhook tasks stay,
  but they do not run and cannot be turned on again. A call to a webhook URL runs nothing.
  Workflow webhooks are refused too.
- `browserCookieImport: false`: users cannot [import cookies](./browser-import.md) from another
  browser into CoCode's browser.
- `previewTunnel: false`: other devices cannot load this machine's `localhost` pages themselves.
  Browser tabs stream from the machine instead, and port forwarding and **Open on this device** are
  not available. This limit wins over the
  [Preview tunnel setting](./remote-access.md#browser-on-a-remote-environment).

### Providers

`providers.allowedDrivers` lists the IDs of the providers that can run. The IDs are `codex`
(Codex), `claudeAgent` (Claude), `cursor` (Cursor), `grok` (Grok), and `opencode` (OpenCode). The
other IDs are `antigravity` (Antigravity), `fx` (fx), `pi` (Pi), `muse` (Muse Code), and
`acpRegistry` (ACP Registry). CoCode refuses an ID that it does not know. Threads on other providers stay, and they
show as unavailable. Users can still turn those providers off.

`providers.instances` sets fields on every instance of a provider. For example, it can set an
environment variable that routes Claude through Amazon Bedrock, or a base URL for a company
gateway. `binaryPath` and `launchArgs` work only for providers that have those settings. With
`"locked": true`, users cannot change the fields that you set. With `"locked": false`, the fields
fill in only what the user left empty.

A `codex` entry that is locked, or any `codex` entry under `maxRuntimeMode`, also turns off
[Connect with ChatGPT](./providers-codex.md#connect-with-chatgpt), because that runtime skips your
fields. In the same way, such an `opencode` entry turns off a server URL, so OpenCode starts the
binary that you set.

### Updates

`updates.mode` is `auto` or `off`. `auto` keeps the normal update flow. `off` stops all update
checks and installs. That includes the desktop app, `cocode update`, and an update that a user
starts from another device. Use `off` for machines that get CoCode through device management.

## What users see

- Settings says "This environment is managed by Example Corp." It links to `supportUrl` when you set
  one.
- A locked setting is read-only, says "Managed by Example Corp.", and has no reset.
- Permission modes above `maxRuntimeMode` are not available. They say "Example Corp limits threads
  to Auto-accept edits."
- A provider that the policy does not allow is unavailable, and the app says why.
- A feature that a limit turns off shows the reason, such as "Example Corp's policy does not allow
  CoCode Connect." or "Example Corp manages CoCode updates."

The desktop app, the web app, and the iOS app show these locks and limits. An older app can show a
control that the server refuses. When a user changes that control, the app shows a general error.

## What a policy does not cover

The policy controls what CoCode does. Agents run through the CLI of each provider. That CLI reads
its own configuration, such as `~/.claude`, and a user can also run it outside CoCode. To restrict
those CLIs, use their own managed configuration, such as Claude Code's managed settings.

Without `remote`, CoCode does not expose the server. A user can still forward its local port with
other tools. CoCode also does not remove a Tailscale Serve route that forwards to its port, such as
one that `cocode pair --tailscale` set up. Remove such a route with `tailscale serve`.

A user with administrator rights on the machine can edit or remove the policy. CoCode enforces the
policy in its own processes, which run as the user. So it stops users from changing managed
settings in CoCode, but it does not stop a user who changes or replaces CoCode itself. A version
from before managed policy ignores the policy. To control which builds can run, use the application
controls of your device management tool.
