# Running CoCode in the background

Run CoCode as a background user service on Linux or macOS so your host stays reachable without keeping a terminal open.

## Manage the service

Install the `cocode` CLI first ([Command line](./install.md#command-line)), then run these commands on the host machine:

| Task                                    | Command                                                           |
| --------------------------------------- | ----------------------------------------------------------------- |
| Set up access from other devices        | `cocode up`                                                       |
| Check how other devices reach it        | `cocode status`                                                   |
| Install and start (or repair)           | `cocode service install`                                          |
| Check status and log path               | `cocode service status`                                           |
| Update to a newer release               | `cocode update`                                                   |
| Restart                                 | `cocode service restart`                                          |
| Stop and remove from startup            | `cocode service uninstall`                                        |
| Remove service, launcher, and downloads | `cocode uninstall` (keeps `~/.cocode/userdata` and `service.env`) |

- Pairing codes are never written to logs; run `cocode pair` or `cocode up` on the host to connect a device.
- `cocode update` asks before restarting (pass `--yes` in scripts). Pin a version with `cocode update <version>`.
- Before you use `--allow-downgrade`, read the [host update precautions](./install.md#before-you-update-a-host).
  Older services can start scheduled tasks without the gate check.

## Local network access

With CoCode Connect on, your signed-in desktop and mobile apps connect directly over your LAN or Tailscale when they can reach the host there, and through CoCode Connect otherwise. There is nothing to turn on. A Linux virtual machine opens only Tailscale by itself, because its other network can belong to a hosting provider. If it is on your own LAN, run `cocode up --lan`. Direct connections use plain HTTP, so on a network you don't trust, add `COCODE_HOST=127.0.0.1` to `service.env` to keep every connection inside CoCode Connect. Hosted `code.comonad.co.uk` always uses CoCode Connect.

To pair devices over your LAN or tailnet without CoCode Connect, run `cocode up --lan` (sets `COCODE_LAN=true` in `service.env`), or `cocode up --no-lan` to stop. `COCODE_HOST` overrides `COCODE_LAN`.

## Configure the service environment

Add `KEY=VALUE` entries to `service.env` in your CoCode home directory (`~/.cocode/service.env` by default). Values are literal (quote spaces or `#`; no shell expansion) and survive installs and updates.

```dotenv
COCODE_PORT=3773
COCODE_HOST=127.0.0.1
```

- `PATH`, `COCODE_HOME`, `COCODE_BOOT_SERVICE_UNIT`, and `COCODE_SERVICE_LAUNCHER_CONTEXT` cannot be overridden here.
- Run `cocode service restart` after editing (and `chmod 600 ~/.cocode/service.env` if it holds secrets).

## Platform support

- **Linux**: Requires systemd user services with lingering enabled so CoCode starts at boot and survives logout.
- **macOS**: Starts at login, stops at logout. Keep the Mac logged in and awake for unattended access. If agents can't read Desktop/Documents/Downloads, grant Full Disk Access to the `cocode` path in `~/Library/LaunchAgents/uk.co.comonad.cocode.service.plist`.

> Note: Signing out of CoCode Connect does not stop or uninstall the background service.

## Keep the server responsive under memory pressure (Linux)

On Linux, agents run at lower priority than the server, but heavy memory use can still trigger the OOM killer. Run as your normal user:

```sh
cocode service protect
```

It previews system changes, asks for confirmation and `sudo`, and optionally protects Tailscale and SSH too. Run `cocode service restart` for OOM-killer protection to take effect, or `cocode service protect --undo` to remove it.

When the host is in trouble, the sidebar (or a pill at the bottom of the thread
list on mobile) says so: **Low on memory** (this can happen before
memory runs out), **Almost out of disk space** (where CoCode keeps its data and
worktrees), or **Machine overloaded** (work waiting for a CPU or for the disk).
A machine that is merely busy shows nothing. With several machines in trouble,
one notice covers them all. On Linux the warning names the agents using the most
memory or CPU, and you can force stop one there to free the machine for the
rest. Their threads also show a warning icon in the thread list.

You can hide the notice until the problem clears, for an hour, or until tomorrow
(on mobile, swipe the pill away to hide it until the problem clears). Hiding
lasts only on that device, and a different problem always shows. A notice hidden
until the problem clears also shows again if the problem comes back later, or if
no device was connected to that machine for a while. The thread warning icons
stay. A machine running an older CoCode can't tell when a problem clears, so
there only the timed choices are offered and a swipe hides the pill for an hour.

## Troubleshooting

Run `cocode service status` on the host to see the log path and health checks:

| Status                                 | Fix                                                                                                                                            |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `linger-disabled`                      | Run `sudo loginctl enable-linger "$(id -un)"` (or `ssh -t your-server '...'`), then retry setup as your normal user. Never run CoCode as root. |
| `linger-unavailable`                   | Check `loginctl show-user "$(id -un)" --property=Linger` and verify `systemd-logind`.                                                          |
| `user-manager-unavailable`             | Run `systemctl --user status` in a login session to verify systemd user support.                                                               |
| `service-disabled` / `service-stopped` | Check the log and `systemctl --user status cocode.service`, then run `cocode service install`.                                                 |
| `restart-pending`                      | Run `cocode service restart` to switch to the newly installed version.                                                                         |

For CoCode Connect issues, see [CoCode Connect troubleshooting](./cocode-connect-troubleshooting.md).

## Reclaim database space

CoCode automatically prunes old internal history while keeping conversations. To keep large databases small, turn on **Settings → Labs → Delete old tool calls** on each machine. Once its database passes 1 GiB, CoCode then permanently deletes tool calls, their output and reasoning that nobody has needed for a while:

- **Subagents:** after 2 days without activity. The parent thread keeps the prompt and the answer.
- **Other threads:** after 30 days without activity.
- **Compacted threads:** 2 days after a compaction, long tool input and output from before it goes. The calls stay with the start and end of a long input, and commands keep the last 2,000 characters of their output.

Messages, answers, plans, failed steps, checkpoints, rendered pages, side chats and anything a live fork still shows stay. Screenshots in the deleted tool calls also leave [Attachments](./attachments.md). Turning it off stops the deletion but does not bring anything back. The provider's own session files are separate and are not changed.

With or without it, very long tool input and output is shortened when it is saved.

Older databases that still hold freed space show a **Reclaim** button in **Settings → Maintenance** when at least 1 GiB is reclaimable (pauses the server/agents during repair).

For manually started servers (or CLI use), stop any hand-started server or desktop app and run:

```sh
cocode doctor          # Interactive repair (auto-stops/restarts a background service)
cocode doctor --dry-run
cocode doctor --fix    # Non-interactive recommended repairs
```

- Needs free disk space of ~2× active data size (in `TMPDIR`/`/var/tmp` and beside the database). Large databases can take over an hour.
- `cocode doctor` optionally offers to remove the legacy pre-0.1.0 `state.sqlite` backup only when all active projects and threads exist in the current database (`--fix` never deletes it automatically).
