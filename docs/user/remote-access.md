# Remote access

Drive CoCode from your phone, browser (`code.comonad.co.uk`), or another desktop app while your agents run on a host computer or server. The host must stay awake and running while you work.

## CoCode Connect (recommended)

CoCode Connect links your host to your other devices without router port-forwarding. When a device can reach the host over your LAN or Tailscale, the desktop and mobile apps connect directly instead, which is faster. A background service or CLI host needs no setup for this. On a desktop host, turn on **Network access**, or **Tailscale HTTPS** for your tailnet only. On desktop, a direct connection also allows [larger attachments](./composer.md#attach-files).

- **Desktop host**: Open **Settings → Sharing & access**, sign in, and turn on **CoCode Connect**. To keep agents and remote connections running, enable **Settings → Labs → Keep running in tray**. Close the window. Use the CoCode icon in the menu bar or system tray to reopen the window or quit. On Linux, this requires a desktop with a system tray.
- **CLI / headless host**: Run `cocode up` (or `cocode connect` / `cocode up --connect --lan --yes` for non-interactive scripts) and complete the printed sign-in link on any device. Check status with `cocode status [--json]`.
- **Other devices**: Sign in to the same CoCode Connect account. CoCode adds compatible machines to your device. If you remove a machine, you can add it again from **Settings → Environments**.

### Add a host from a signed-in device

1. On the host, run `cocode connect --for you@example.com` with your CoCode Connect account email.
2. On a signed-in device, open **Settings → Profile**. Find the host under **Machines waiting to join**.
3. Compare the code with the one shown on the host. Select **Add machine** when the codes match.

Use `cocode connect request status` to see the request status on the host. Use `cocode connect request cancel` to withdraw it.

The CoCode desktop app also shows a notification when a machine asks to join. Click it to review the request. The machine supplies its own name, so only select **Add machine** if the code matches the one on the host.

Closing the notification, selecting **Not now**, or rejecting a request mutes join notifications for this account on this desktop for 24 hours. Requests made during that time stay silent. To turn off these notifications, go to **Settings → General → Notifications → CoCode Connect join requests**.

Requests last up to 7 days and can expire earlier if the list fills up. If your request disappears before you approve it, run the command again and compare the new code.

### Require approval for new devices

By default, any device signed into your CoCode Connect account can connect. Turn on **Require approval for new devices** in **Settings → Sharing & access** on the host so new devices must present a short code (valid 10 minutes) that you approve from an existing device or via `cocode auth connect-device approve <code>`. Revoke devices anytime in **Settings → Sharing & access** or `cocode auth connect-device revoke <code>`.

## Pair over a LAN or private network

- **Desktop host**: Enable **Settings → Sharing & access → Network access** (restarts desktop) and create a one-time pairing link.
- **CLI host**: Run `cocode up --lan` (background service) or `cocode serve --lan` (foreground), then run `cocode pair` to generate a QR code / pairing URL (`cocode://pair` opens directly in the desktop app).
- **Hosted web app (`code.comonad.co.uk`)**: Requires an HTTPS endpoint (CoCode Connect or Tailscale HTTPS). For plain HTTP on a LAN, open the direct pairing URL in a local browser or pair from the desktop/mobile app.
- **Session lifetime**: Paired devices stay signed in while active; sessions unused for 30 days must re-pair.

### Reach one machine several ways

A host can have multiple routes (LAN, Tailscale, VPN, public URL, SSH, CoCode Connect). CoCode learns LAN and Tailscale routes from any host that has network access on, and from a background service or CLI host that has CoCode Connect on. It also learns the address of a host that has Tailscale HTTPS on. It reconnects over the route that worked last, then moves to a higher-priority route once that one is connected, so switching never interrupts your session. Reorder or add routes in **Settings → Environments** (**Add route**).

### Keep a route working during a Connect outage

Routes that CoCode finds for a machine you added through CoCode Connect still sign in through Connect.
They stop working within an hour if Connect is unreachable. Pair a route directly to make it independent.

While connected through CoCode Connect, open **Settings → Environments → Routes** for the machine.
Choose **Pair directly** beside a LAN or Tailscale address that CoCode found.
The host must support direct pairing and allow this device to pair.

The direct session keeps working if Connect goes offline or you revoke the Connect device.
To end direct access, revoke the separate client session on the host under **Settings → Sharing & access**.
To forget the route on this device, remove it under **Routes**.
Signing out of Connect or switching accounts also removes these routes from this device.
Routes you paired manually stay in place.

### Rename a machine

In **Settings → Environments**, open the machine's menu and select **Rename**. The server shares the new name with every connected device. On the host, use `cocode environment name "Build server"` or `cocode environment name --reset`.

### Tailscale HTTPS

Join both devices to a tailnet with [MagicDNS and HTTPS certificates](https://tailscale.com/docs/how-to/set-up-https-certificates) enabled (on Linux, grant [operator permission](https://tailscale.com/docs/reference/troubleshooting/linux/linux-operator-permission)).

- **Desktop**: Enable **Settings → Sharing & access → Tailscale HTTPS**.
- **CLI**: Run `cocode serve --tailscale-serve` or `cocode pair --tailscale` (use `--tailscale-serve-port` if 443 is taken; remove with `tailscale serve --https=443 --set-path=/ off`).

### Balance new threads across machines

On web and desktop with 2+ connected machines, enable **Settings → Environments → Load balancing** (per client) to auto-select a host for new threads in shared projects. Set each machine to **Prefer**, **Normal**, **Less often**, or **Manual only**.

### Machines that are often offline

CoCode learns which machines stay online. A machine that is online less than 22 hours on most days, such as a laptop, counts as often offline after two days of use. While another machine is connected or connecting, mobile loads without waiting for it and does not report it as failing to connect. Load balancing picks it only when no other machine can take the thread, also while it is online. There is no setting.

## Desktop-managed SSH

In the desktop app, open **Settings → Environments → Add environment → SSH** and enter a host or SSH alias (e.g. `user@example.com`). CoCode downloads its runtime to `~/.cocode/runtime` on the Linux or Apple Silicon macOS host, starts or reuses a server, and manages port forwarding automatically.

- Provider CLIs must be on a non-interactive login shell's `PATH` (check with `ssh user@example.com 'sh -lc "command -v claude codex"'`).
- For 2FA/Duo hosts on macOS/Linux, enable SSH `ControlMaster` in `~/.ssh/config` and open a terminal SSH session first.
- Revoke unused SSH sessions in **Settings → Sharing & access** or `cocode auth session revoke <id>`.

If CoCode started the host server over SSH, finish your work before you open the desktop app on the host.
The app stops that server and interrupts its work. The SSH environment reconnects to the app.
If the server runs a newer version, the app leaves it running and shows how to stop it.

## Browser on a remote environment

Browser tabs belong to the host environment so you and your agents share them from any device.

- **Streaming & local loading**: Web and mobile stream tabs from the host. In the desktop app, tabs you open for a remote environment load locally while routing `localhost` requests to the host over the **preview tunnel** (so element picker and annotations work locally).
- **Port forwarding (desktop)**: Forward any remote host port to your local `localhost` via the thread's **Servers** list or **Forwarded ports** in the command palette (`Cmd/Ctrl-click` forwards and opens in your browser).
- **Open on this device (mobile)**: Tap **Open on this device** on a streamed `localhost` tab or long-press a `localhost` link in chat for native touch scrolling.
- **Disable preview tunnel**: Turn off **Settings → Sharing & access → Preview tunnel** on the host (or via [managed policy](./managed-policy.md#other-capabilities)) to disable port forwarding and **Open on this device** (streamed tabs continue working).
- **Take control**: Click **Take control** before typing into an agent's tab, and release control when done.
- **Local servers**: CoCode lists listening ports from your terminals and agents as `http://localhost:<port>` (set a script's **Preview URL** for HTTPS or subpaths). Disable discovery with `COCODE_PORT_DISCOVERY=0`.

### Browser host setup

The first server browser tab downloads ~120 MB headless Chromium (shared with [HTML renders](./html-renders.md)). On Ubuntu 23.10+ or minimal Linux containers, run the one-time setup command on the host:

```sh
sudo cocode browser setup
```

This installs an AppArmor profile for Chrome's sandbox plus missing libraries and fonts. Never run the CoCode server as root (Chrome's sandbox rejects root); if sandboxing is impossible on your host, set `COCODE_SERVER_BROWSER_SANDBOX=0` in the server environment and restart.

## Link another environment

Link two CoCode machines so agents on one can launch, message, delegate to, and manage threads on the other.

1. On the source machine, open **Settings → Environments → Linked environments → Link** (or drag from one machine's `+` to another on the Environments map, or run `cocode environment link <address> --pairing-code <code> --access <mode>`). Use **Link several…** or `--from <file>` for batch linking.
2. Links are one-way (tick **Also link … back** for two-way) and do not chain. Links expire after 30 days of inactivity and can be revoked in **Settings → Outside agents**, **Settings → Sharing & access**, or **Forget**.

- **Access boundary**: Agents never get more permissions on the target than the link's access level or their own thread mode. Below Full access, linked agents can only modify threads they started and skip project setup scripts.
- **Delegation**: Agents can target a linked machine with `delegate_task`, or ask you to link an unlinked machine via an in-thread approval card.

### Read a linked machine's threads

Open a delegated task or thread link on a linked machine to follow it live (read-only) in the right panel without pairing your client directly. Click **Connect to interact** to pair and take action (one-click if the link has Full access and you can manage access). Files, images, and HTML renders stay on the remote machine until you connect directly.

### Continue a thread on another machine

Open the thread menu and choose **Continue on another machine**. Pick a linked machine with write access. Choose its project if prompted. Stop any running work before moving from the menu. An agent can also ask you to move its own thread after the current turn ends.

The move requires a Git project with at least one commit. Resolve merge conflicts first. Commit or stash changes in other repositories that the project or task tracks.

The destination receives the recent conversation and a new worktree with your staged and unstaged changes. Ignored files stay on the source machine unless Git tracks them. The source thread remains available for reading.

If another worktree at the destination uses the branch, CoCode leaves that worktree and its branch unchanged. The new worktree starts at the thread’s commit with a detached `HEAD`. If no worktree uses the branch and it has commits the thread lacks, CoCode refuses the move.

A thread that arrives over a limited link keeps that link's limits until someone with access to manage the destination adopts it.

The destination follows its project setting for Git submodules. Commit and push changes inside a submodule before moving. Enable submodules on the destination if the move changes a submodule commit in the parent repository.

Update CoCode on both machines before you move Git LFS files or subagent branches. Commit new or changed LFS files. Push those commits. Stage any renames, copies or deletions of LFS files. CoCode cannot move LFS files inside submodules.

LFS files arrive as pointers. To download the contents, install Git LFS on the destination. Make sure you trust the LFS endpoint before you download anything. A moved `.lfsconfig` file can name an endpoint that you do not trust.

Let subagents finish or stop them before the move. Their threads stay on the source machine. The conversation includes their tasks and latest reports, including those from nested subagents. CoCode shortens older reports when space runs out.

For a separate checkout with only pushed work, the report gives the remote commit. Find unpushed work with `git branch --list 'cocode/moved/*'`. The last commit preserves the edits. If the staged version differed, the previous commit preserves it. CoCode carries these branches on later moves. Read the report for work that stayed behind, such as unpushed LFS content or branches beyond the 50 MB bundle limit.

Scheduled tasks for the thread stay on the source machine. CoCode turns them off the next time they try to send to the moved thread. Create the tasks again on the destination machine.

## Manage or revoke access

Manage pairing links and active client sessions in **Settings → Sharing & access** (or **Settings → Outside agents** for MCP clients and access tokens), or via `cocode auth --help`.

The page covers every environment at once. It lists each client once, with when it last connected to each environment, followed by the pairing links still open. Pick one environment at the top on web and desktop, or in the filter on mobile, to see only that one; on web and desktop this also shows what belongs to that computer, such as network access and its MCP address.

The switches below, such as **Require approval** and the managed tunnel, change every environment shown that allows it. A switch is off and says "Mixed" while environments differ; turning it on turns it on everywhere. Most phones can turn a tunnel off but not on again, so the app asks first.

Open a device to revoke it on every environment shown that lists it and that you can manage. **Sign out all other clients** signs out every client except this one, ends unused pairing links, and breaks the links other machines have to these environments. The app names any environment where a client may still have access, so you can try again there. Clients that only look alike stay separate sessions, because CoCode can't tell whether they are the same device. If a device you revoke is also listed as a separate client, revoke that one too.

- **Scoped tokens**: Pass `--scope <scope>` (repeatable) to `cocode pair`, `cocode auth pairing create`, or `cocode auth session issue` to restrict permissions (e.g. `orchestration:read`, `source-control:write`, `filesystem:read`, `filesystem:write`, `terminal:operate`, `relay:configure`). Re-pair with a fresh link to change an existing client's scopes.
- **Deregister from CoCode Connect**: Open **Settings → Profile → Registered environments → Deregister** (or `cocode connect unlink` / `cocode connect logout` on CLI hosts). A deregistered CLI host stays unlinked after a restart. To link it again, run `cocode connect link` on it, or `cocode connect link --publish-only` if it only publishes agent activity. Idle tunnels are automatically cleaned up after 5–10 minutes offline and recreated on reconnect (hosts on older versions offline for 7+ days need an update first).
- **Sign out of CoCode Connect**: Open **Settings → Profile**. **Sign out on this device** ends this device. On code.comonad.co.uk it can also end command line logins that you approved from that browser. A phone that signs out leaves the notification list if it can reach CoCode Connect at that moment. If it cannot, it stays in the list and keeps its alerts. Remove it in **Settings → Profile** on another device. **Sign out other devices** ends your other sign-ins. On code.comonad.co.uk it keeps command line logins that you approved from that browser. Devices that you paired directly keep their access, and phones in the notification list keep their alerts.
- **Stop notifications on another phone**: Open **Settings → Profile → Phones registered for notifications → Remove**. A phone that is still signed in can add itself again when CoCode opens on it, so for a lost phone select **Sign out other devices** first. Its session can last up to about 90 minutes more, so check the list again after two hours. To get notifications on a phone again, open **Settings → Profile** on it and select **Register again**.
- Treat pairing URLs and codes as passwords—never paste them into logs or screenshots.

## Desktop app as a remote only

Switch off **Settings → Environments → Local environment** in the desktop app to run with no local server or incoming connections while continuing to drive remote hosts (if a local background service uses the same CoCode home, **Open in** still works locally).

## Troubleshooting

See [CoCode Connect troubleshooting](./cocode-connect-troubleshooting.md) for step-by-step connection diagnostics, and [Outside agents](./outside-agents.md) for MCP connections and access tokens.
