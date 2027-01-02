# Updating CoCode

On web or desktop hover over **Update** in the sidebar to preview affected apps, servers, and providers. Check active threads before confirming. Choose **Later** to postpone desktop restart.

Use **Settings → Environments** for a single server or **Settings → Providers → Update** for one agent. Running chats keep their CLI until the session ends. On mobile, use **Update all** in either section, and update the iOS app through TestFlight (background over-the-air updates apply on the next app switch and preserve drafts and queued messages).

## Continue threads after restarts

**Settings → Maintenance → Continue threads after restarts** is enabled by default. After an update, crash, or reboot (once CoCode starts again), supported active threads automatically resume—and threads waiting on subagents or monitors are woken and notified that background work stopped.

- Threads waiting for your approval/answer/secret—or archived, snoozed, or settled—are not auto-resumed.
- After 3 consecutive crash recoveries of an unfinished turn, the thread waits for your next message.

## Update a connected server manually

| Situation                           | Action                                                                                                        |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Background service / desktop server | Click **Update server** in **Settings → Environments** (desktop hosts relaunch automatically).                |
| Installed `cocode` CLI              | Run `cocode update <version>` on the host (then `cocode service restart` if you declined the restart prompt). |
| Global npm install                  | Run `npm install -g @comonad/cocode@<version>` and restart the server with your usual options.                |
| `npx` server                        | Stop the server and relaunch with `npx @comonad/cocode@<version>` and your usual flags.                       |

The first run of a new npm version signs you in and downloads that release (run `npx @comonad/cocode@<version> --version` in a terminal before starting a background script; do not set `COCODE_ACCESS_TOKEN` on a long-running server—see [npm install](./install.md#npm)).

Each server checks npm/Homebrew/pnpm using its own local registry and proxy settings.

## Troubleshooting

For a version mismatch, update the side named in the notice. Reload the web app. Check that only one server owns the CoCode home. If desktop reports incompatible migrations, use the last build that wrote the database or a compatible update.

### Update refused: old service launcher

If the error gives a `cocode service restart` command, run it on the host including any `--base-dir`, wait for reconnect, and retry the app update. Otherwise, for an unverified launcher or database timeout directing you to update manually, follow these steps.

**Manual updates make no automatic database backup.** Work from a terminal outside CoCode. Stopping the service closes integrated terminals.

1. Identify the home with `cocode service status`. Check `COCODE_HOME` in the systemd unit or macOS LaunchAgent (`~/Library/LaunchAgents/uk.co.comonad.cocode.service.plist`). Substitute that path throughout.
2. Disconnect all desktop SSH environments for this home until recovery finishes. Stop the service without uninstalling it, and wait for both launcher and server to exit:
   - If you ran `__service-launcher` in the foreground, press `Ctrl-C` in its terminal.
   - Linux: `systemctl --user stop cocode.service`, then check `systemctl --user status cocode.service` for inactive.
   - macOS: `launchctl bootout gui/$(id -u)/uk.co.comonad.cocode.service`, then wait until `launchctl print gui/$(id -u)/uk.co.comonad.cocode.service` reports no service.
3. Copy the database and any `-wal` and `-shm` files to a **new directory**. Verify all copies before proceeding. Before 0.1.0 use `state.sqlite`. For the default home:

   ```sh
   mkdir -m 700 ~/cocode-backup && cp ~/.cocode/userdata/statev2.sqlite* ~/cocode-backup/
   ```

4. Run the host's update command, typically `cocode update --yes --base-dir ~/.cocode`. Keep the correct home. Follow database progress in `userdata/logs/boot-service.log`.
5. Check `cocode service status --base-dir <home>`. If stopped, disabled, or missing, run `cocode service install --base-dir <home>` with the updated CLI. Reconnect SSH once running.

## Recover V1 threads

First launch copies `state.sqlite` to `statev2.sqlite`. Later changes don't sync. Messages carry over; live sessions and checkpoints don't. Repeat key constraints on the next turn.

CoCode does not have a whole-thread export command. Before a major server update, stop the server and back up your `userdata` directory (`~/.cocode/userdata` by default, or `<base-dir>/userdata`).

If a migrated transcript is missing, inspect your backup read-only without pointing a server at it:

```sh
sqlite3 -readonly /path/to/recovery-copy/state.sqlite
```

```sql
-- List legacy threads
.headers on
.mode tabs
SELECT thread_id, title, updated_at
FROM projection_threads
ORDER BY updated_at DESC;

-- Print one transcript
SELECT role, text, created_at
FROM projection_thread_messages
WHERE thread_id = '<thread-id>'
  AND role IN ('user', 'assistant')
ORDER BY created_at, message_id;
```
