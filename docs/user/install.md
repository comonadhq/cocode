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
token. It installs `cocode` to `~/.local/bin`. If that folder is not on your
`PATH` yet, the installer says so and, for zsh, bash on Linux, and fish, prints
a command to add it. If a `cocode` that the installer or the desktop app did not
create is already there, it leaves that one alone and stops. It supports macOS
on Apple silicon and Linux on x64 and arm64 with glibc. It does not support musl
systems such as Alpine. Set `COCODE_VERSION` to pin an exact version.
`cocode update` and the background service authenticate with the token from
`cocode connect`, or with `COCODE_ACCESS_TOKEN`.

| Task                                  | Command                                                                     |
| ------------------------------------- | --------------------------------------------------------------------------- |
| Start the server and open the web app | `cocode`                                                                    |
| Start the server without a browser    | `cocode serve`                                                              |
| Use it from your other devices        | `cocode up` ([details](./remote-access.md))                                 |
| Keep it running in the background     | `cocode service install` ([details](./background-service.md))               |
| Move to the newest release            | `cocode update`                                                             |
| Reclaim database space                | `cocode doctor` ([details](./background-service.md#reclaim-database-space)) |
| Remove it again                       | `cocode uninstall`                                                          |

Run `cocode help` or `cocode --help` for the full reference. To start in a new working
directory, use an explicit path such as `cocode ./my-project`. A bare directory name
is accepted only if it already exists.

If `cocode` or `cocode start` reports an already running server, connect to that server
instead. Stop it before starting a replacement, or use a different `--base-dir`
for an independent server.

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
while you are signed in. There is one stable release. To downgrade, install
an older release by hand from a signed-in session. GitHub Releases are private;
the app does not download them directly.

### The `cocode` command

The desktop app includes the `cocode` command-line tool. A new install sets it up
on first launch; after an update, or any time, choose **Install** next to
**cocode command** in **Settings → About**. It adds a `cocode` link in
`~/.local/bin` (or `~/bin`). Open a new terminal afterwards. If the folder is not
on your `PATH`, **Add to PATH** on the Welcome page or in **Settings → About**
adds one line to your shell's startup file. **Remove** takes it off, and the app
does not add it again. If you already have another `cocode`, it stays as it is.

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

The iOS app is installed through TestFlight. The bundle id is `uk.co.comonad.cocode`. The phone connects to a server on another machine. Follow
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

| Provider            | Install and authenticate                                                                                                                                  |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Codex               | [Connect with ChatGPT](./providers-codex.md#connect-with-chatgpt), or install [Codex CLI](https://developers.openai.com/codex/cli) and run `codex login`. |
| Claude              | Install [Claude Code](https://claude.com/product/claude-code), then run `claude auth login`.                                                              |
| Cursor              | Install [Cursor CLI](https://cursor.com/cli), then run `agent login`.                                                                                     |
| Grok Build          | Install [Grok Build CLI](https://x.ai/cli), then run `grok login`.                                                                                        |
| OpenCode            | Install [OpenCode](https://opencode.ai), then run `opencode auth login`.                                                                                  |
| Antigravity         | Install and sign in with Google from CoCode's provider settings.                                                                                          |
| Pi                  | Install [Pi](./providers-pi.md#set-up-pi) with Node.js 22.19 or newer, then run `pi` and `/login`.                                                        |
| Muse Code           | Install [Muse Code](https://dev.meta.ai/docs/muse-code) on the server, run `muse login`, then enable it in Settings → Providers.                          |
| fx                  | Install [fx](https://fx.sh) with `curl -fsSL https://fx.sh/setup.sh \| bash`, then run `fx login`.                                                        |
| ACP Registry agents | Add GitHub Copilot and other [ACP agents](./providers-acp.md#add-an-agent) from **Settings → Providers → Add provider → Show more**.                      |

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
(Homebrew, mise, or a global npm, pnpm, Yarn, Bun, Volta, or Vite+ install), or
the CLI's own update command when CoCode cannot tell. CoCode runs `mise upgrade`
only for a tool your mise config requests as `latest` when the provider's binary
path is a mise shim or under the tool's `installs/<tool>/latest` link; update a
pinned version, or a path into one version's directory, through mise yourself.
Cursor and Antigravity update with CoCode. Homebrew installs compare against the
version Homebrew offers, which can trail the npm release by a few hours.

Add another provider instance for a separate account or configuration. Each
instance can have its own environment variables, such as API keys or a custom
base URL. Mark secret values as sensitive; after saving, CoCode does not display
their original values.

For provider-specific setup and accounts, see [Codex](./providers-codex.md),
[Claude](./providers-claude.md), [OpenCode](./providers-opencode.md),
[Antigravity](./providers-antigravity.md), [Pi](./providers-pi.md),
[Muse Code](./providers-muse.md), [fx](./providers-fx.md), and
[ACP Registry agents](./providers-acp.md).

## Next steps

- [Working with threads](./thread-sidebar.md): start tasks and organize parallel work.
- [Permission modes](./permission-modes.md): choose when agents ask before acting.
- [Remote access](./remote-access.md): connect from another device.
- [Running in the background](./background-service.md): keep a host available.
- [Updating CoCode](./updating.md): update the app and connected servers.
