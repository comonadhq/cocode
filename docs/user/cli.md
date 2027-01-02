# CLI reference (`cocode`)

The `cocode` command runs and manages CoCode servers, background services, remote access, threads, workflows, and diagnostics. Run `cocode --help` or `cocode <command> --help` for full flags.

See [Install CoCode](./install.md#command-line) for installation.

## Running and connecting

| Command                          | Description                                                                                                                                                                                           |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cocode [path]` / `cocode start` | Start a foreground server and open the web app (optionally in a project directory).                                                                                                                   |
| `cocode serve`                   | Start the server without opening a browser (`--lan`, `--tailscale-serve`, `--host`, `--port`, `--base-dir`).                                                                                          |
| `cocode app [path]`              | Open a directory as a project/thread in the running desktop app.                                                                                                                                      |
| `cocode up`                      | Interactive setup for remote access (CoCode Connect and/or LAN) plus background service (`--connect`, `--lan`, `--no-lan`, `--yes`).                                                                  |
| `cocode connect`                 | Manage CoCode Connect (`cocode connect`, `status`, `login`, `logout`, `link`, `unlink`). Use `--for <email>` to request host approval and `request status` or `request cancel` to manage the request. |
| `cocode status`                  | Show how other devices can reach this host (`--json`).                                                                                                                                                |
| `cocode pair`                    | Generate a one-time pairing URL / QR code (`--tailscale`, `--scope <scope>`).                                                                                                                         |

## Background service and updates

| Command                               | Description                                                                                                                                         |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cocode service`                      | Manage the background service (`install`, `status`, `restart`, `uninstall`, `protect [--undo]`). See [Background service](./background-service.md). |
| `cocode update [version]`             | Update `cocode` and the service (`--allow-downgrade`, `--yes`).                                                                                     |
| `cocode install` / `cocode uninstall` | Install or remove the `cocode` launcher and background service (keeps `~/.cocode/userdata`).                                                        |

Before you use `--allow-downgrade`, read the [host update precautions](./install.md#before-you-update-a-host).
Older hosts can start scheduled tasks without the gate check.

## Threads, projects, and workflows

| Command           | Description                                                                                                                                                                                                                                                                                       |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cocode thread`   | Manage and script threads on the host (`start`, `send`, `show`, `configure`, `settle`, `unsettle`, `list`, `questions`, `answer`; supports `--wait`, `--json`, `--worktree`, `--local`, `--provider`, `--model`, `--option`). See [Host scripts](./outside-agents.md#host-scripts-cocode-thread). |
| `cocode project`  | Manage projects on the host (e.g. `cocode project add <path> --track <folder>`).                                                                                                                                                                                                                  |
| `cocode workflow` | Start and steer durable workflows (`start`, `list`, `show`, `resume`, `cancel`, `questions`, `signal`, `withdraw`, `hooks`, `store`). See [Workflows](./workflows.md).                                                                                                                            |

## Environments, auth, themes, and policy

| Command              | Description                                                                                                                                                                                           |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cocode environment` | Link or manage peer environments (`cocode environment link <addr> --pairing-code <code> --access <mode>`, `--from <file>`). Use `name [<name>]` or `name --reset` to manage this host's shared name.  |
| `cocode auth`        | Manage pairing codes, sessions, access tokens, and CoCode Connect device approvals (`pairing create`, `session list/revoke/issue`, `token create/list/revoke`, `connect-device list/approve/revoke`). |
| `cocode theme`       | Manage server-published themes (`set <id>`, `clear`, `show`). See [Appearance](./appearance.md#environment-themes).                                                                                   |
| `cocode policy`      | Validate, inspect and sign [managed policies](./managed-policy.md) (`check`, `show`, `settings`, `sign`).                                                                                             |

## Diagnostics and maintenance

| Command                | Description                                                                                              |
| ---------------------- | -------------------------------------------------------------------------------------------------------- |
| `cocode doctor`        | Find invalid settings and check database size with `--dry-run`. Use `--fix` to reclaim disk space.       |
| `cocode browser setup` | One-time Linux host setup (AppArmor sandbox profile, libraries, fonts) for the headless preview browser. |
| `cocode trace summary` | Summarize local server trace latency and errors (`--since 30m`, `--limit 50`).                           |
| `cocode triage`        | Launch Claude Code, Codex, or Antigravity in your terminal with the CoCode triage playbook.              |
