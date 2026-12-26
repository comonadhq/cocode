# Updating CoCode

CoCode clients and servers can run on different machines and must share a compatible orchestration protocol. When a server or provider is behind, the sidebar update button and **Settings → Environments** handle updates.

## Update everything at once

On a machine that is always on (up about 22 hours a day for two of the last three days), the desktop app and the CoCode background service download updates in advance. On other machines, such as laptops and new installs, updates download when you choose to update. Preparing an update leaves the app and server running. Choose when to install it, since restarting can interrupt work.

Click the **Update** button at the bottom of the sidebar (web or desktop) to update outdated providers, behind servers, and the desktop app in one step.

- Hover to preview what will update; click while running to view per-machine progress or retry failures.
- Confirmation dialogs show which machines are skipped (offline or manual-only) and how many active threads will pause/resume.
- Choose **Later** on the desktop restart countdown to restart when ready.

## Continue threads after restarts

**Settings → Maintenance → Continue threads after restarts** is enabled by default. After an update, crash, or reboot (once CoCode starts again), supported active threads automatically resume—and threads waiting on subagents or monitors are woken and notified that background work stopped.

- Threads waiting for your approval/answer/secret—or archived, snoozed, or settled—are not auto-resumed.
- After 3 consecutive crash recoveries of an unfinished turn, the thread waits for your next message.
- Updating from V1? Read [Threads from older CoCode versions](./thread-migration.md).

## Update a connected server manually

| Situation                           | Action                                                                                                        |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Background service / desktop server | Click **Update server** in **Settings → Environments** (desktop hosts relaunch automatically).                |
| Installed `cocode` CLI              | Run `cocode update <version>` on the host (then `cocode service restart` if you declined the restart prompt). |
| Global npm install                  | Run `npm install -g @comonad/cocode@<version>` and restart the server with your usual options.                |
| `npx` server                        | Stop the server and relaunch with `npx @comonad/cocode@<version>` and your usual flags.                       |

The first run of a new npm version signs you in and downloads that release (run `npx @comonad/cocode@<version> --version` in a terminal before starting a background script; do not set `COCODE_ACCESS_TOKEN` on a long-running server—see [npm install](./install.md#npm)).

Each server checks npm/Homebrew/pnpm using its own local registry and proxy settings.

## Update providers

Open **Settings → Providers** and click **Update** on a provider or **Update all** across connected environments. Running chats keep using their current CLI until they end; new sessions and model catalogs refresh automatically. (Provider update checks in **Settings → Maintenance** must be enabled to fetch model catalog updates.)

Turn on **Automatically update provider CLIs** (**Automatic updates** on mobile) in **Settings → Providers → Advanced** to install compatible updates per environment when no agent is working or waiting for your approval. A new release is installed once it has been out for a day, and a failed update is retried once a day later (requires provider update checks).

## Mobile updates

- Update connected environments and providers from **Settings → Environments** on mobile.
- Update the iOS app through TestFlight (background over-the-air updates apply on next app switch and preserve drafts/queued messages).

## Troubleshooting

- **Version mismatch**: Update whichever side (app or server) the connection notice names.
- **Failed update**: Retry once; confirm you updated the host machine (not just the client) and that only one server owns the CoCode home directory.
- **Desktop won't start**: Use the recovery window's **Update** button, install the linked last-working version, or **Copy details** for a bug report.

### Update refused (old service launcher)

An old or unidentified launcher can make a database rollback unsafe. CoCode blocks the remote update and leaves the current server running.

If the error includes a `cocode service restart` command, run it on the server with any `--base-dir` shown. Wait for the server to reconnect, then retry the update in the app. The service already points to a newer launcher.

If the error asks for a manual update, use a terminal outside CoCode. **The manual update makes no automatic backup.** Allow time for the database upgrade while the server is offline.

1. Find the service's CoCode home with `cocode service status`. Use that home in place of `~/.cocode` below. Disconnect its SSH environments on all desktops to prevent another server starting during the upgrade.
2. Stop the service and wait for both the launcher and server to exit. On Linux run `systemctl --user stop cocode.service`. On macOS run `launchctl bootout gui/$(id -u)/uk.co.comonad.cocode.service`. On Windows disable the CoCode task in Task Scheduler, then end it. Keep the service definition.
3. Copy `userdata/statev2.sqlite` and any adjacent `-wal` and `-shm` files to a new private backup directory. Use the database named in the error if it differs. Verify the copies before continuing.
4. Run the update command from the message, or `cocode update --yes --base-dir ~/.cocode` for the current stable version. Use the same CoCode home for all commands.
5. Run `cocode service status --base-dir ~/.cocode`. If the service is stopped, disabled or missing, run `cocode service install --base-dir ~/.cocode`. Reconnect your SSH environments once the service is running.
