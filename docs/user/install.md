# Install CoCode

CoCode runs coding agents on your computer and lets you control them from its
desktop, web, or mobile app. Set up the machine where the agents will work first.

## Requirements

You need an installed, authenticated provider before starting a thread. You can
launch CoCode and configure providers afterwards.

## Access

CoCode is private. Releases are served only to signed-in users on the allow
list, through the release feed at `https://code.comonad.co.uk/releases/`, which
answers `401` to everyone else. The web app shows only a sign-in form until you
sign in.

## Command line

Sign in at https://code.comonad.co.uk and copy the install command shown there.
It looks like this and carries a short-lived sign-in token:

```bash
curl -fsSL https://code.comonad.co.uk/install.sh | COCODE_ACCESS_TOKEN=<token> sh
```

`install.sh` itself is a public bootstrap; it downloads nothing without the
token. It installs `cocode` to `~/.local/bin` and only supports macOS on Apple
silicon. Set `COCODE_VERSION` to pin an exact version. `cocode update` and the
background service authenticate with the token from `cocode connect`, or with
`COCODE_ACCESS_TOKEN`.

| Task                                             | Command                                                                     |
| ------------------------------------------------ | --------------------------------------------------------------------------- |
| Start the server and open the web app            | `cocode`                                                                    |
| Start the server without a browser               | `cocode serve`                                                              |
| Keep it running in the background (macOS, Linux) | `cocode service install` ([details](./background-service.md))               |
| Move to the newest release                       | `cocode update`                                                             |
| Reclaim database space                           | `cocode doctor` ([details](./background-service.md#reclaim-database-space)) |
| Remove it again                                  | `cocode uninstall`                                                          |

Run `cocode help` or `cocode --help` for the full reference. To start in a new working
directory, use an explicit path such as `cocode ./my-project`. A bare directory name
is accepted only if it already exists.

If `cocode` or `cocode start` reports an already running server, connect to that server
instead. Stop it before starting a replacement, or use a different `--base-dir`
for an independent server.

### Intel Macs

There is no `cocode` executable for Intel Macs (the desktop app is available). To
run a server there, build it from source with `vp`, which provides the Node version it needs
([development](../operations/development.md)):

```bash
git clone https://github.com/vahaah/cocode
cd cocode && vp i && vp run build:desktop
node apps/server/dist/bin.mjs
```

`cocode update` and the background service do not apply to a server run this way;
update it with `git pull` and a rebuild.

## Desktop app

Download the macOS (Apple silicon) app from the private
[GitHub Releases](https://github.com/vahaah/cocode/releases). It updates itself
from the release feed while you are signed in. There is one stable release
stream; to downgrade, install an older release by hand.

| Platform       | Install                           |
| -------------- | --------------------------------- |
| macOS          | Open the `.dmg` from the release  |
| Debian, Ubuntu | `sudo apt install ./CoCode-*.deb` |

The `.deb` updates itself like the other desktop builds. It asks for your
password to install each update. If your desktop has no password prompt, the
update fails. Download the new `.deb` and install it the same way.

### The `cocode` command

The desktop app includes the `cocode` command-line tool. To run it from any
terminal, open **Settings → General → About** and choose **Install** next to
**cocode command**. That adds a `cocode` link to a folder on your `PATH`. Open a new
terminal afterwards. **Remove** takes it off again. If you already have `cocode`
from npm, it stays as it is.

### Open a project from a terminal

With the desktop app already running on the same machine:

```bash
cocode app
```

This opens a new thread for the current directory, adding the project if needed.
Pass a path, such as `cocode app ../my-project`, to open another directory. It requires
the desktop app, so a standalone server or an SSH session is not enough. If the
command cannot reach the app, start or update the desktop app and try again.

## Mobile app

iOS and Android builds come from EAS for the Expo organization `comonad`. The bundle id is `uk.co.comonad.cocode`. The phone connects to a server on another machine. Follow
[remote access](./remote-access.md) to link it through CoCode Connect or a pairing URL.

If the app crashes during launch, open Settings → Diagnostics on the next launch
that succeeds. It lists startup crashes from the last 7 days with the error and
component stack that store crash reports leave out. Copy the report and paste it
into a GitHub issue. Error messages can quote values from the app, so read it over
before sharing.

## Providers

Open **Settings → Providers** in the web or desktop app, select the environment,
and enable the provider you want. Installation, login, and configuration belong
to that environment's machine, even when you connect from a phone or another
computer.

| Provider    | Install and authenticate                                                                                                                                  |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Codex       | [Connect with ChatGPT](./providers-codex.md#connect-with-chatgpt), or install [Codex CLI](https://developers.openai.com/codex/cli) and run `codex login`. |
| Claude      | Install [Claude Code](https://claude.com/product/claude-code), then run `claude auth login`.                                                              |
| Cursor      | Install [Cursor CLI](https://cursor.com/cli), then run `agent login`.                                                                                     |
| Grok Build  | Install [Grok Build CLI](https://x.ai/cli), then run `grok login`.                                                                                        |
| OpenCode    | Install [OpenCode](https://opencode.ai), then run `opencode auth login`.                                                                                  |
| Antigravity | Install and sign in with Google from CoCode's provider settings.                                                                                          |
| Pi          | Install [Pi](./providers-pi.md#set-up-pi) with Node.js 22.19 or newer, then run `pi` and `/login`.                                                        |
| Muse Code   | Install [Muse Code](https://dev.meta.ai/docs/muse-code) on the server, run `muse login`, then enable it in Settings → Providers.                          |

Provider CLIs must be on the server's `PATH`. If CoCode cannot find one, set its
**Binary path** in provider settings, especially when using a version manager.
Cursor's executable is `cursor-agent`, although its login command is
`agent login`. Codex connected through ChatGPT and Antigravity can use their
managed runtimes without a `PATH` entry.

CoCode warns when a provider version has known compatibility problems with your
release. Check **Settings → Providers** on that environment for the recommended
version or range. When its package manager supports installing a specific version,
you can install the recommendation there. Otherwise use the provider's installer
on the environment's machine. An unlisted version is unverified.

When a provider CLI is behind its latest release, its provider card shows the
available version. **Update now** runs the installer that owns the CLI
(Homebrew, or a global npm, pnpm, Yarn, Bun, Volta, or Vite+ install), or the
CLI's own update command when CoCode cannot tell. Update a CLI installed with
mise through mise. Cursor and Antigravity update with CoCode. Homebrew installs
compare against the version Homebrew offers, which can trail the npm release by
a few hours.

Add another provider instance for a separate account or configuration. Each
instance can have its own environment variables, such as API keys or a custom
base URL. Mark secret values as sensitive; after saving, CoCode does not display
their original values.

For provider-specific setup and accounts, see [Codex](./providers-codex.md),
[Claude](./providers-claude.md), [OpenCode](./providers-opencode.md),
[Antigravity](./providers-antigravity.md), [Pi](./providers-pi.md), and
[Muse Code](./providers-muse.md).

## Next steps

- [Working with threads](./thread-sidebar.md): start tasks and organize parallel work.
- [Permission modes](./permission-modes.md): choose when agents ask before acting.
- [Remote access](./remote-access.md): connect from another device.
- [Running in the background](./background-service.md): keep a Linux or macOS host available.
- [Updating CoCode](./updating.md): update the app and connected servers.
