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

Open **Settings → Providers** and click **Update now** on individual providers or **Update all** across connected environments. Running chats keep using their current CLI until they end; new sessions and model catalogs refresh automatically. (Provider update checks in **Settings → Maintenance** must be enabled to fetch model catalog updates.)

## Mobile updates

- Update connected environments and providers from **Settings → Environments** on mobile.
- Update the iOS app through TestFlight (background over-the-air updates apply on next app switch and preserve drafts/queued messages).

## Troubleshooting

- **Version mismatch**: Update whichever side (app or server) the connection notice names.
- **Failed update**: Retry once; confirm you updated the host machine (not just the client) and that only one server owns the CoCode home directory.
- **Update refused: run the command from the refusal on the server machine**: A background service last started by an older version may roll an update back when its database upgrade takes long. After an earlier timeout, or with a large database, the server refuses the update from the app and keeps running. Update on the host once instead, in a terminal outside CoCode, since stopping the service closes CoCode's terminals. It has no time limit but makes no backup, and the server is down until the upgrade ends. On Linux:
  1. Stop the service: `systemctl --user stop cocode`.
  2. Copy the database file that the message names, with any `-wal` and `-shm` files beside it. For the default CoCode home: `mkdir -m 700 ~/cocode-backup && cp ~/.cocode/userdata/statev2.sqlite* ~/cocode-backup/`.
  3. Run the command from the message (`cocode update --yes --base-dir <CoCode home>`). It returns right away and the service finishes the upgrade; follow "Upgrading database (N of M)" in `userdata/logs/boot-service.log` in that CoCode home. If the upgrade is interrupted, finished steps are kept and only the interrupted one starts over. Later updates can run from the app again, however long the database upgrade takes.
- **Desktop won't start**: Use the recovery window's **Update** button, install the linked last-working version, or **Copy details** for a bug report.
