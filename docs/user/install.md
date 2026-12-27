# Install CoCode

CoCode runs coding agents on your computer (or server) and lets you control them from the desktop app, web app, or mobile app. Install CoCode on the machine where your agents will run first.

## Requirements

You need at least one installed, authenticated coding agent (provider) before starting a thread. You can launch CoCode first and set up providers from the [Welcome page](./welcome-page.md) or **Settings → Providers**.

## Access

CoCode is private. Releases are served only to signed-in users on the allow
list, through the release feed at `https://code.comonad.co.uk/releases/`, which
answers `401` to everyone else. The web app shows only a sign-in form until you
sign in.

## Before you update a host

Back up your CoCode data before the update. Make sure you can restore the backup.
Stop the previous host. Update the host before you update the CLI on other machines.

**After you update a host, do not start an older version on the same data.**
`v0.1.34` changes the database. `v0.1.30` to `v0.1.33` then refuse to start on it.
`v0.1.29` and earlier do not check the database, so never start them on it. `v0.1.28` and earlier also ignore gate scripts and can start a scheduled task that its gate denies.
To go back, restore your backup. You lose changes made after that backup.

## Command line

Sign in at https://code.comonad.co.uk and copy the install command shown there.
It looks like this and carries a short-lived sign-in token:

```bash
curl -fsSL https://code.comonad.co.uk/install.sh | COCODE_ACCESS_TOKEN=<token> sh
```

`install.sh` itself is a public bootstrap; it downloads nothing without the
token. It installs `cocode` to `~/.local/bin`. If that folder is not on your
`PATH` yet, the installer says so and, for zsh, bash on Linux, and fish, prints
a command to add it. If a `cocode` that the installer or the desktop app did not
create is already there, it leaves that one alone and stops. It supports macOS
on Apple silicon and Linux on x64 and arm64 with glibc. It does not support musl
systems such as Alpine. Set `COCODE_VERSION` to pin an exact version.
`cocode update` and the background service authenticate with the token from
`cocode connect`, or with `COCODE_ACCESS_TOKEN`.

| Task                          | Command                                                                     |
| ----------------------------- | --------------------------------------------------------------------------- |
| Start server and open web app | `cocode` (or `cocode ./my-project`)                                         |
| Start server without browser  | `cocode serve`                                                              |
| Set up remote access          | `cocode up` ([Remote access](./remote-access.md))                           |
| Run in the background         | `cocode service install` ([Background service](./background-service.md))    |
| Update                        | `cocode update`                                                             |
| Reclaim database space        | `cocode doctor` ([Details](./background-service.md#reclaim-database-space)) |
| Uninstall                     | `cocode uninstall`                                                          |

If `cocode` reports a server is already running, connect with `cocode pair` or pass a separate `--base-dir`. Run `cocode --help` for all commands.

### npm

With Node.js 20.11 or newer, you can run CoCode from npm instead:

```bash
npx @comonad/cocode
```

It offers to install the `cocode` command first. If you say no, it asks again
at the next minor release, and `npx @comonad/cocode install` installs it later.
`npx @comonad/cocode` always runs the version npm picked, even when a `cocode`
is installed.

To keep the `cocode` command, install the package globally:

```bash
npm install -g @comonad/cocode
```

The first run of each version signs you in, then downloads that version. It
prints a link and a code:

```text
Sign in to CoCode to download version 1.2.3. Open on any device:
  https://code.comonad.co.uk/device?code=ABCD-EFGH
Code: ABCD-EFGH
Waiting for approval. Expires in 10 min. Ctrl+C cancels.
```

Open the link on any device, sign in if CoCode asks, and make sure the code
matches. Then choose **Approve**. Your account must be on the allow list. Later
runs of the same version start at once and do not sign in.

To download a version without the sign-in, run it once with the token from the
install command:

```bash
COCODE_ACCESS_TOKEN=<token> npx @comonad/cocode@<version> --version
```

Do not set `COCODE_ACCESS_TOKEN` for a server that keeps running. The token is
short-lived. A server with no `cocode connect` sign-in uses it for downloads,
and they fail when it expires.

The npm package supports the same platforms as `install.sh`. On Windows, run it
inside WSL.

## Desktop app

The desktop app is macOS on Apple silicon. There is no Linux desktop app, so
use the command line on Linux. The app updates itself from the release feed
while you are signed in. There is one stable release. The app does not download
private GitHub releases directly. If you need an older release, read the
[host update precautions](#before-you-update-a-host) first.

### The `cocode` command

The desktop app bundles `cocode` and sets it up on first launch (manage anytime under **Settings → About → cocode command**). Use **Add to PATH** if needed, then open a new terminal.

- **Open a folder in the running desktop app**: Run `cocode app` (or `cocode app ../my-project`) from a terminal, or drag folders from Finder onto the desktop sidebar.

## Mobile app

The iOS app is installed through TestFlight. The bundle id is `uk.co.comonad.cocode`. The phone connects to a server on another machine. Follow [remote access](./remote-access.md) to link it through CoCode Connect or a pairing URL.

- If the mobile app crashes on launch, open **Settings → Diagnostics** on the next launch to copy recent startup crash reports.

## Providers

Open **Settings → Providers**, select the environment, and enable the providers you use. CoCode installs the CLI and saves the sign-in on the selected computer. The mobile app lists each account once for all your environments: tap one, then an environment, to turn it on, sign in, or change its settings and environment variables. Add and install providers on web or desktop. You can also use the [Welcome page](./welcome-page.md#agents) for Claude Code, Codex, and Antigravity.

| Provider           | Install and authenticate                                                                                                 | Guide                                     |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------- |
| **Codex**          | Connect with ChatGPT in Settings, or install [Codex CLI](https://developers.openai.com/codex/cli) and run `codex login`. | [Codex](./providers-codex.md)             |
| **Claude**         | Install [Claude Code](https://claude.com/product/claude-code) and run `claude auth login`.                               | [Claude](./providers-claude.md)           |
| **Cursor**         | Sign in in Settings or install [Cursor CLI](https://cursor.com/cli) and run `agent login`.                               | [Cursor](./cursor.md)                     |
| **Grok Build**     | Install [Grok Build CLI](https://x.ai/cli) and run `grok login`.                                                         | [Grok](./providers-grok.md)               |
| **Antigravity**    | Install the CLI and sign in with Google in Settings.                                                                     | [Antigravity](./providers-antigravity.md) |
| **OpenCode**       | Install [OpenCode](https://opencode.ai) and run `opencode auth login`.                                                   | [OpenCode](./providers-opencode.md)       |
| **Kiro**           | Install [Kiro CLI](https://kiro.dev/docs/cli/) and run `kiro-cli login`.                                                 | [Kiro](./providers-kiro.md)               |
| **Pi**             | Install [Pi](./providers-pi.md) (Node.js 22.19+) and run `pi` → `/login`.                                                | [Pi](./providers-pi.md)                   |
| **Muse Code**      | Install [Muse Code](https://dev.meta.ai/docs/muse-code) and run `muse login`.                                            | [Muse Code](./providers-muse.md)          |
| **fx**             | Install [fx](https://fx.sh) and run `fx login`.                                                                          | [fx](./providers-fx.md)                   |
| **GitHub Copilot** | Install `@github/copilot` and sign in from Settings.                                                                     | [GitHub Copilot](./providers-copilot.md)  |
| **ACP Registry**   | Add other agents in **Settings → Providers → Add provider → Show more**.                                                 | [ACP](./providers-acp.md)                 |

- **Binary path**: If a CLI isn't on the server's `PATH` (common with version managers), set **Binary path** in the provider's settings.
- **Updates**: Click **Update now** on outdated provider cards (supports Homebrew, mise `latest`, npm/pnpm/Yarn/Bun/Volta/Vite+, or the CLI's own updater; update pinned mise installs manually).
- **Multiple instances**: Add extra provider instances for separate accounts, API keys, or custom endpoints (mark secret env vars as sensitive).

### Provider check timeouts

If a working CLI times out during CoCode's readiness check, increase its probe deadline (in milliseconds) in the server's environment (or systemd override / `service.env`) and restart:

```bash
COCODE_CODEX_PROBE_TIMEOUT_MS=60000 COCODE_CLAUDE_PROBE_TIMEOUT_MS=60000 cocode serve
```

| Provider       | Environment variable                   |
| -------------- | -------------------------------------- |
| Codex          | `COCODE_CODEX_PROBE_TIMEOUT_MS`        |
| Claude         | `COCODE_CLAUDE_PROBE_TIMEOUT_MS`       |
| Cursor         | `COCODE_CURSOR_PROBE_TIMEOUT_MS`       |
| Antigravity    | `COCODE_ANTIGRAVITY_PROBE_TIMEOUT_MS`  |
| Grok           | `COCODE_GROK_PROBE_TIMEOUT_MS`         |
| Kiro           | `COCODE_KIRO_PROBE_TIMEOUT_MS`         |
| fx             | `COCODE_FX_PROBE_TIMEOUT_MS`           |
| Pi             | `COCODE_PI_PROBE_TIMEOUT_MS`           |
| Muse Code      | `COCODE_MUSE_PROBE_TIMEOUT_MS`         |
| OpenCode       | `COCODE_OPENCODE_PROBE_TIMEOUT_MS`     |
| GitHub Copilot | `COCODE_COPILOT_PROBE_TIMEOUT_MS`      |
| ACP Registry   | `COCODE_ACP_REGISTRY_PROBE_TIMEOUT_MS` |

## Next steps

- [User guide index](./README.md): overview of how CoCode works.
- [Working with threads](./thread-sidebar.md): start tasks and organize parallel work.
- [Permission modes](./permission-modes.md): control when agents ask before acting.
- [Remote access](./remote-access.md): connect from another device.
- [Running in the background](./background-service.md): keep a host available.
- [Updating CoCode](./updating.md): keep apps, servers, and providers up to date.
