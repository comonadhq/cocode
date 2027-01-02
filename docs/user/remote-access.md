# Remote access

On the host, [install and sign in to an agent](./install.md#providers) and keep the computer awake. Install the [mobile app](./install.md#mobile-app), use [code.comonad.co.uk](https://code.comonad.co.uk), or open CoCode on another desktop.

## CoCode Connect

1. On the host, sign in under **Settings → Sharing & access** and enable **CoCode Connect**. On a server, run `cocode up` as your normal user, choose CoCode Connect, and follow the printed sign-in link on any device. Verify with `cocode status`.
2. Sign in to the same CoCode Connect account on the other device. Check **Settings → Environments** for the host. If it fails, open [Details](./cocode-connect-troubleshooting.md).
3. Keep the desktop app open or install the [background service](./background-service.md) for unattended use. On desktop, enable **Settings → Labs → Keep running in tray** so closing the window keeps agents and remote connections running from the menu bar (macOS) or system tray (Linux desktops with a tray).

### Add a host from a signed-in device

Run `cocode connect --for you@example.com` on the new host. **Verify the address first—its owner can take control of this machine.** On a signed-in device, open **Settings → Profile** (or click the desktop join notification), find the host under **Machines waiting to join**, and compare the code with the terminal before choosing **Add machine**. Use `cocode connect request status` to check progress or `cocode connect request cancel` to withdraw it. Requests expire after 7 days; run the command again if one expires.

Rename a host in **Settings → Environments** or run `cocode environment name "Build server"` (`cocode environment name --reset` to restore the default).

### Approve new devices

By default any device signed into your account can connect. Enable **Require approval for new devices** in **Settings → Sharing & access**. Approve the code within ten minutes from an existing device or run `cocode auth connect-device approve <code>` on the host.

## Pair over a LAN or private network

No account required. Only use plain HTTP on a trusted network. **Keep pairing links and codes private.**

1. On desktop enable **Settings → Sharing & access → Network access**, restart, and create a one-time pairing link. On a CLI host use `cocode up --lan` or `cocode serve --lan` in the foreground, then `cocode pair`.
2. On iPhone or iPad, add an environment and choose **Scan QR code** or paste the link, then connect. On a computer open the pairing URL (`cocode://pair` opens in the desktop app). For plain HTTP use the direct URL since [code.comonad.co.uk](https://code.comonad.co.uk) needs HTTPS.
3. After 30 days of inactivity, pair again. For a lost link, [revoke it and any unknown sessions](#manage-or-revoke-access) before making another.

### Reach one machine several ways

Desktop and mobile prefer direct LAN or Tailscale routes when reachable (allowing [larger attachments](./composer.md#attach-files) on desktop). **Even with CoCode Connect, an automatic LAN route can use unencrypted HTTP.** On untrusted networks, turn off desktop **Network access** or [bind the background service to loopback](./background-service.md#local-network-access).

In **Settings → Environments**, use **Add route** or reorder routes. A route discovered through CoCode Connect still depends on that login and stops working within an hour if Connect is unreachable. Choose **Pair directly** beside a LAN or Tailscale route while connected for independent authentication (revoke it later under **Settings → Sharing & access** on the host). Signing out of Connect or switching accounts removes Connect-discovered routes from this device while keeping manually paired routes.

### Tailscale HTTPS

Join both devices to a tailnet with [MagicDNS and HTTPS certificates](https://tailscale.com/docs/how-to/set-up-https-certificates) enabled (on Linux, grant [operator permission](https://tailscale.com/docs/reference/troubleshooting/linux/linux-operator-permission)).

- **Desktop**: Enable **Settings → Sharing & access → Tailscale HTTPS**. It stays with the tailnet you turned it on for: on another one it pauses, and comes back when you switch back. To use it on another tailnet instead, turn it off and on there, then remove the old route with the command below.
- **CLI**: Run `cocode serve --tailscale-serve` or `cocode pair --tailscale` (use `--tailscale-serve-port` if 443 is taken; remove with `tailscale serve --https=443 --set-path=/ off`).

### Balance new threads across machines

On web and desktop with 2+ connected machines, enable **Settings → Environments → Load balancing** (per client) to auto-select a host for new threads in shared projects. Set each machine to **Prefer**, **Normal**, **Less often**, or **Manual only**.

## Desktop-managed SSH

Choose **Settings → Environments → Add environment → SSH** and enter a host or SSH alias. For Duo or 2FA on macOS/Linux enable SSH `ControlMaster` in `~/.ssh/config` and connect from a terminal first.

- On Linux x64/arm64 or Apple silicon macOS, the host downloads its runtime using `curl` or `wget` and `tar`. Without internet, preinstall the exact `cocode` version requested on the host's `PATH` or use a previously cached matching release. Check `ssh user@host 'sh -lc "cocode --version; command -v claude codex"'`.
- Opening the desktop app on the host can replace an SSH-started server using the same CoCode home and interrupt work (a newer server is left running with stop instructions). Revoke sessions under **Settings → Sharing & access** or `cocode auth session revoke <id>`.

## Browser on a remote environment

On desktop use **Servers** or **Forwarded ports** in the command palette to forward a remote port to localhost. On mobile long-press a localhost link or choose **Open on this device**. Turning off **Settings → Sharing & access → Preview tunnel** on the host disables both. Streamed tabs still work.

### Browser host setup

The first streamed tab downloads about 120 MB of Chromium. On minimal Linux or Ubuntu 23.10+, run `sudo cocode browser setup` once to install libraries, fonts, and the sandbox profile (add `--extensions` if using browser extensions on the server). Run CoCode itself as a regular user.

## Link another environment

To let agents work across machines, open **Settings → Environments → Linked environments → Link** on the source (or run `cocode environment link <address> --pairing-code <code> --access <mode>`). Select the target and access level. Links are one-way unless you choose **Also link … back**. They don't chain, expire after 30 idle days, and can be revoked in **Settings → Outside agents**, **Settings → Sharing & access**, or **Forget**.

The link and thread permissions both limit access. Below Full access, agents can modify only threads they start and skip project setup scripts. Prefer HTTPS or Tailscale. For a private LAN IP over plain HTTP, put the exact IP in `NO_PROXY` to keep credentials out of proxies. An encrypted link won't fall back to plain HTTP.

### Read a linked machine's threads

Open a remote thread link to follow it read-only. Choose **Connect to interact** for files or actions.

### Continue a thread on another machine

Update both machines. Finish or stop subagents. On an idle thread choose **Continue on another machine** from the menu (long-press on mobile), select the destination, and confirm. Choose **Add project and move** to clone a missing project.

The original becomes read-only. Recent messages travel with the thread. Recreate scheduled tasks on the destination.

- **Git** needs a commit. A new worktree receives unpushed commits, edits, and new files. Ignored files stay behind. Push first for transfers over 50 MB. An already checked-out branch gives you a detached checkout. A divergent destination branch can block the move.
- Commit and push submodule edits and changed Git LFS content first. Commit parent gitlink changes or avoid **Skip** on the destination. Stage LFS renames, copies, and deletions. LFS files arrive as pointers and need Git LFS and a trusted endpoint. LFS inside submodules can't move.
- **No project** allows 10,000 entries and 50 MiB. Ignored files, `.env` variants, and `node_modules` stay behind. Links, nested repositories, special files, and incompatible names can block transfer.
- Subagent threads stay behind. If one resumes after a usage limit, its result goes to the moved thread. When that machine is off, CoCode keeps trying for about a week and then says so in the copy left behind. Check the report for leftover work and `cocode/moved/…` branches. If limited by the link, open the destination and choose **Make it a normal thread** to lift those restrictions.

## Manage or revoke access

In **Settings → Sharing & access** (or **Settings → Outside agents** for MCP clients and access tokens), filter to the intended host first. Changes can affect every displayed environment. Revoke unused links and each session for a lost device. **Sign out all other clients** also ends unused pairing links and incoming machine links.

- **Scoped tokens**: Use `cocode pair --scope orchestration:read` to limit access (`source-control:write`, `filesystem:read`, `filesystem:write`, `terminal:operate`, `relay:configure`). Repeat `--scope` for additional permissions; re-pair to change them.
- **Deregister or sign out of CoCode Connect**: In **Settings → Profile → Registered environments → Deregister** (or `cocode connect unlink` / `cocode connect logout` on CLI hosts), remove a host from Connect; separately paired devices retain access. Run `cocode connect link` (or `cocode connect link --publish-only`) to re-link it. Use **Sign out on this device** or **Sign out other devices** in **Settings → Profile** to revoke account sessions; remove a lost phone under **Phones registered for notifications → Remove** after signing out other devices (re-register on a phone with **Register again**).

For remote-only desktop use, disable **Settings → Environments → Local environment**.

## Guest links

Enable **Settings → Labs → Guest links** and CoCode Connect on the online host. Choose **Share with guest** in the thread menu. The link works in one browser for 24 hours without sign-in.

**Guests see messages, files, reasoning, and command output.** They can't browse the workspace or answer approvals. Review each proposed message and attachment before choosing **Send** (runs with the thread's permissions) or **Dismiss**. Choose **Stop sharing** in the thread or **Settings → Sharing & access → Shared threads** to revoke.

## Mobile notifications

Sign in to CoCode Connect on iOS and each host. Direct pairing alone doesn't deliver push alerts. Enable **Settings → Sharing & access → Publish agent activity** on each host (shares titles, models, and status with the relay) and **Settings → Notifications → Device Notifications** on mobile.

While you use CoCode on a computer, a finished turn waits up to two minutes before your phone alerts. Reading the thread on any device first skips the alert. Approvals, questions, and failures always alert right away. To alert for finished turns right away too, turn off **Hold phone alerts while you're at your computer** in **Settings → General** on a computer or **Settings → Notifications** on the phone. It applies to every connected environment that publishes activity, and appears after you reconnect to one that just started publishing.

Ordinary alerts are muted while the mobile app is in the foreground. Enable **Live Activity Updates** on iOS to follow work without opening the app (finished results stay visible for up to 15 minutes), or add the **Agent Activity** widget to your Home Screen or Lock Screen.

See [CoCode Connect troubleshooting](./cocode-connect-troubleshooting.md) for connection diagnostics, and [Outside agents](./outside-agents.md) for MCP connections and access tokens.
