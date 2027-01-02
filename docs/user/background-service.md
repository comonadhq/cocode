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

See [remote pairing](./remote-access.md#pair-over-a-lan-or-private-network). Linux VMs automatically expose only Tailscale for direct access. Use `cocode up --lan` to enable LAN or `cocode up --no-lan` to stop. On untrusted networks set `COCODE_HOST=127.0.0.1` in `service.env` to keep traffic inside Connect. It overrides `COCODE_LAN`.

## Configure the service environment

Add `KEY=VALUE` entries to `service.env` in your CoCode home directory (`~/.cocode/service.env` by default). Values are literal (quote spaces or `#`; no shell expansion) and survive installs and updates.

```dotenv
COCODE_PORT=3773
COCODE_HOST=127.0.0.1
```

- `PATH`, `COCODE_HOME`, `COCODE_BOOT_SERVICE_UNIT`, and `COCODE_SERVICE_LAUNCHER_CONTEXT` cannot be overridden here.
- Run `cocode service restart` after editing (and `chmod 600 ~/.cocode/service.env` if it holds secrets).
- If an agent is missing, set **Settings → Providers → Command** to its absolute path on the host. After restarting, check `cocode service status` and refresh the provider.

## Keep running after logout

- **Linux**: Requires systemd user services with lingering enabled so CoCode starts at boot and survives logout. For memory pressure, run `cocode service protect` as your normal user, review the system changes before granting `sudo`, then run `cocode service restart` (remove with `cocode service protect --undo`).
- **macOS**: Starts at login and stops at logout; stay logged in and lock the screen for unattended access. If agents can't read Desktop/Documents/Downloads, grant Full Disk Access to the `cocode` path in `~/Library/LaunchAgents/uk.co.comonad.cocode.service.plist`.

When a host is in trouble, the sidebar (or a pill at the bottom of the thread list on mobile) warns of **Low on memory**, **Almost out of disk space**, or **Machine overloaded**. On Linux, the warning names the agents using the most memory or CPU so you can force stop one; you can hide the notice per device until the problem clears, for an hour, or until tomorrow.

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

**Settings → Labs → Delete old tool calls** permanently removes older tool details and reasoning once the database passes 1 GiB, including inactive subagent output after two days and ordinary thread output after 30. Compaction can shorten older calls after two days. Messages, plans, checkpoints, and rendered pages remain, while screenshots in deleted tool calls also leave [Attachments](./attachments.md). Turn this off on each host to stop deletion; lost details stay lost and long outputs can still be truncated.

Space returns gradually. **Settings → Maintenance → Reclaim** forces compaction and **stops running agents**. Older databases need this once before they shrink automatically.

For manually started servers (or CLI use), stop any hand-started server or desktop app and run:

```sh
cocode doctor          # Interactive repair (auto-stops/restarts a background service)
cocode doctor --dry-run
cocode doctor --fix    # Non-interactive recommended repairs
```

- Needs free disk space of ~2× active data size (in `TMPDIR`/`/var/tmp` and beside the database). Large databases can take over an hour.
- `cocode doctor` optionally offers to remove the legacy pre-0.1.0 `state.sqlite` backup only when all active projects and threads exist in the current database (`--fix` never deletes it automatically).
