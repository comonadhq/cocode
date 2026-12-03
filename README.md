# CoCode

CoCode is an open-source, MIT-licensed control plane and GUI for coding agents maintained by Comonad. It drives the coding agent providers already installed on your machine across desktop, web, and mobile (iOS) from one interface.

- **Hosted web app**: [code.comonad.co.uk](https://code.comonad.co.uk) (sign-in via Supabase email OTP)
- **Mobile app**: iOS (`uk.co.comonad.cocode`, distributed via TestFlight and the App Store)
- **Host server and CLI**: `cocode` (`@comonad/cocode`) running on the machine that holds your repositories and provider CLIs
- **Remote access**: CoCode Connect relay (`infra/relay`), LAN, Tailscale, or SSH
- **Bring your own subscription or API keys**: code and prompts flow directly from your host machine to your configured provider

CoCode is an independent fork under the MIT license. See [Origin, legacy, and license](#origin-legacy-and-license) and [`LICENSE`](LICENSE).

## Surfaces and distribution

| Surface                  | Location       | Purpose and distribution                                                                                                                                                                                                                                                                                                                                             |
| ------------------------ | -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Host server and CLI**  | `apps/server`  | Event-sourced Node WebSocket and HTTP server, provider adapters, Git worktrees, hidden-ref checkpoints, terminals, browser and device automation, and `/mcp` server. Ships as signed macOS `arm64`, Linux `x64`, and Linux `arm64` archives, `@comonad/cocode` on npm, `https://code.comonad.co.uk/install.sh`, and a managed background service (`cocode service`). |
| **Web client**           | `apps/web`     | React and Vite UI hosted at [code.comonad.co.uk](https://code.comonad.co.uk) (`latest.code.comonad.co.uk` for prereleases) and served locally by `cocode`.                                                                                                                                                                                                           |
| **Desktop app**          | `apps/desktop` | Electron wrapper around `apps/web` bundling the server runner, native Apple Speech helper, SnapShots, browser session import, macOS default-browser handling, and auto-updates. Ships signed and notarised for macOS Apple silicon (`arm64`) in [`.github/workflows/release.yml`](.github/workflows/release.yml).                                                    |
| **Mobile app**           | `apps/mobile`  | React Native iOS client (`uk.co.comonad.cocode`) built with Expo EAS, supporting push notifications, iOS Live Activities, and widgets. Upstream Android source remains in the repository, and iOS is the shipped platform.                                                                                                                                           |
| **CoCode Connect relay** | `infra/relay`  | Cloudflare Worker and Supabase Postgres (Hyperdrive) powering email OTP auth, managed remote tunnels, multi-route failover, APNs push delivery, and account-level Shared Context and Day dream coordination.                                                                                                                                                         |

## Supported providers

CoCode wraps 10 built-in providers on your host machine. Threads can switch providers or models mid-conversation with portable handoffs and delegate child work across providers.

1. **Claude Code**: multi-account `CLAUDE_CONFIG_DIR`, idle compaction, skills, MCP OAuth, Claude in Chrome, and OpenRouter ([guide](docs/user/providers-claude.md)).
2. **Codex**: ChatGPT sign-in, CLI and shadow-home multi-account, image generation, async questions, and Daybreak ([guide](docs/user/providers-codex.md)).
3. **Cursor**: local Cursor SDK sign-in, MCP servers, and plugins ([guide](docs/user/cursor.md)).
4. **Grok Build**: Grok CLI with `XAI_API_KEY` or `GROK_HOME` and permission mapping ([guide](docs/user/providers-grok.md)).
5. **Google Antigravity**: managed runtime, Google and Vertex sign-in, skills, and quota visibility ([guide](docs/user/providers-antigravity.md)).
6. **OpenCode**: OpenCode 1.x and 2.x, local or external servers, compaction, and approvals ([guide](docs/user/providers-opencode.md)).
7. **Pi**: Pi CLI, extensions, thinking and speed tiers, and folder trust ([guide](docs/user/providers-pi.md)).
8. **Muse Code**: Muse CLI with `META_API_KEY` ([guide](docs/user/providers-muse.md)).
9. **fx**: fx backends, effort levels, skills, and permissions ([guide](docs/user/providers-fx.md)).
10. **ACP Registry and local ACP commands**: any Agent Client Protocol agent from the registry or a local command ([guide](docs/user/providers-acp.md)).

Optional lightweight [text generation models](docs/user/text-generation.md) (including OpenAI-compatible local endpoints such as Ollama) handle background tasks: thread titles, commit messages, PR descriptions, review guides, voice transcript cleanup, and Day dream distillation. `vp run dev` also registers a free `Replay (dev)` provider for local UI and pipeline testing.

## Core capabilities

### Threads, worktrees, and checkpoints

- **Isolated worktrees and multi-repo projects**: run threads in the main checkout or create isolated Git worktrees per task, including [multi-repo task folders](docs/user/multi-repo-projects.md), tracked folders, submodules, and scratch threads without a project.
- **Thread lifecycle**: pin, settle, snooze, archive, and run side chats. Queue follow-up turns or steer a running turn mid-flight. Reference `@` files, threads, and models, `#` pull requests, and `/goal` prompts, and attach files or images inside agent question answers.
- **Portable handoffs and rewind**: switch providers or fork a thread with [portable context handoffs](docs/user/portable-handoffs.md), inspect per-turn diffs and branch comparisons, and rewind workspace state with hidden Git ref checkpoints.
- **Integrated host terminals**: run full terminal sessions backed by `libghostty-vt` with custom shells and configurable scrollback ([guide](docs/user/terminal.md)).

### Permission modes and managed policy

- **Per-thread access levels**: choose `Supervised` (`approval-required`), `Auto-accept edits`, `Auto` (provider auto-review), or `Full access`, with push-hook prompts and non-escalation enforcement across delegated subagents and linked environments ([guide](docs/user/permission-modes.md)).
- **Managed policy**: enforce machine-wide JSON policies and macOS MDM profiles across every client and server (`cocode policy`, [guide](docs/user/managed-policy.md)).

### Shared Context and Day dream

Account-level persistent memory spans connected machines and all 10 providers ([guide](docs/user/shared-context.md)):

- **Account-owned relay ledger**: bounded Postgres storage with keyset pagination, quiet head sync, and cached client state across web, desktop, and iOS.
- **Direct controls**: three-view Settings (`Overview and memories`, `Sources and Day dream`, `Devices and sync`) plus in-context controls in thread details, project settings, environment settings, settings search, and the command palette.
- **Capture and hydration**: per-thread capture exclusion and delivery controls for native provider summaries, committed turns, and interrupted streams (256 KiB UTF-8 fragments with credential masking and typed provenance), plus content-addressed `sourceBody` hydration.
- **Day dream distillation**: nightly and on-demand bounded passes that distill captures into memories and Topics (`workScope`) with candidate validation and human-approved control proposals.

### Source control and issue trackers

- **Forges**: GitHub, GitLab, Forgejo and Gitea, Bitbucket, Azure DevOps, GitCafe, Cursor Origin, and TanStack Source (`packages/source-control-*`).
- **Issue trackers**: Linear and Jira (`packages/issue-tracker-*`).
- **PR workflows**: stacked PR support, PR review guides, CI log inspection and reruns, inline review comments, and reactive PR watching that wakes a thread on check failures, reviews, comments, conflicts, or merge ([guide](docs/user/source-control.md)).

### Built-in browser, devices, visuals, and voice

- **Built-in preview browser**: multi-tab browser shared between you and your agents, with profiles, responsive presets, an element picker, annotations, video recording, desktop cookie import, and macOS default-browser support ([guide](docs/user/browser.md)).
- **Live mobile devices**: run and inspect iOS Simulators, Android Emulators, physical Android devices, SSH device hosts, and Simlock pools in the Device panel through `agent-device` ([guide](docs/user/devices.md)).
- **Visual replies and MCP Apps**: agents render theme-aware HTML charts, diagrams, and mockups inline (`html_render`) and expose interactive MCP Apps ([guide](docs/user/html-renders.md)).
- **SnapShots and voice**: capture desktop windows with accessibility text attached to drafts ([guide](docs/user/snap-shot.md)), and dictate with Apple Speech, environment, or cloud speech-to-text plus optional LLM cleanup ([guide](docs/user/voice-input.md)).

### Automation, workflows, remote access, and ops

- **Durable Workflows (Labs)**: multi-stage TypeScript workflows with persistence, retries, schedules, webhooks, signals, and human approval checkpoints ([guide](docs/user/workflows.md)).
- **Project automation**: checked-in [`cocode.json`](docs/user/cocode-json.md) setup, dev, and settle actions, per-project scheduled tasks, and incoming webhooks ([guide](docs/user/project-settings.md)).
- **Remote and multi-machine**: CoCode Connect tunnels, LAN and Tailscale pairing, desktop SSH, multi-route failover, load balancing, Linked Environments for cross-machine delegation, and no-account Guest links for live thread sharing ([remote guide](docs/user/remote-access.md), [guest links](docs/user/guest-links.md)).
- **Secrets, usage, and diagnostics**: 1Password CLI, Service Account, and Connect integration plus private `request_secret` cards ([guide](docs/user/secrets.md)). Token, cost, and pooled quota tracking ([guide](docs/user/usage.md)). Background activity profiles, OTLP telemetry export, `cocode doctor`, and `cocode trace` ([guide](docs/user/diagnostics.md)).

## Internal MCP server (`/mcp`)

Every CoCode server exposes one built-in MCP HTTP server at `/mcp` (`apps/server/src/mcp/McpHttpServer.ts`) behind a shared authorization layer (`apps/server/src/mcp/McpToolAccess.ts`):

1. **In-thread agents**: connect to `/mcp` automatically with a per-thread session token. Tool visibility adapts to provider capabilities, configured forges, enabled betas, and parent or subagent role, and mutations cannot exceed the caller's permission mode.
2. **Outside agents** ([guide](docs/user/outside-agents.md)): external MCP clients (Claude Code, Codex, ChatGPT, Claude, Cursor, VS Code, CI scripts, or bots) authenticate over OAuth 2.1 or an `Authorization: Bearer` personal access token (`cocode auth token create`), scoped to `read-only`, `approval-required`, `auto-accept-edits`, `auto`, or `full-access`. Shell scripts can also drive threads through `cocode thread`.

User-configured external MCP servers and skills live separately per environment and project in `settings.json`. See [docs/user/tools.md](docs/user/tools.md).

### Tool exposure modes and toolkits

Provider sessions choose how CoCode lists internal tools through the `cocode-tool-exposure` header (`apps/server/src/mcp/McpToolExposure.ts`):

- **`full`** (default and all outside clients): lists every enabled tool directly, excluding `tool_search` and `tool_call`.
- **`deferred`**: lists the 6 `DirectTool` core tools (`tool_search`, `orchestrator_capabilities`, `delegate_task`, `task_status`, `cocode_shared_context_retrieve`, `cocode_shared_context_propose`). Calling `tool_search` adds matching tools to the session and emits `notifications/tools/list_changed`.
- **`deferred-proxy`**: for ACP harnesses that freeze their tool list after startup. Lists the 6 `DirectTool` tools plus the `tool_call` proxy so agents discover schemas with `tool_search` and invoke deferred tools through `tool_call`.

The 15 built-in toolkits live under `apps/server/src/mcp/toolkits/`:

| Toolkit           | Scope                                      | Purpose                                                                                                                                                    |
| ----------------- | ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `toolSearch`      | Thread-only (`deferred`, `deferred-proxy`) | Discover deferred tool schemas on demand and invoke them on fixed-list ACP harnesses.                                                                      |
| `orchestrator`    | Mixed                                      | Discover provider capabilities, delegate child agents, manage thread runs and schedules, ask questions or request secrets, and manage linked environments. |
| `thread`          | Mixed                                      | Pin, snooze, settle, archive, queue, configure, transfer, and search threads, run schedules, stream mid-turn Markdown, and submit structured outputs.      |
| `project`         | Both                                       | List, read, create, update, delete, and clone projects, and launch top-level threads in a checkout or worktree.                                            |
| `worktree`        | Mixed                                      | List worktrees, inspect worktree status, and hand off a thread into a fresh worktree.                                                                      |
| `attachment`      | Both                                       | Prepare, discard, and send binary file and image attachments on threads.                                                                                   |
| `environment`     | Both                                       | Read server identity and preferences, update environment settings, and manage external MCP servers.                                                        |
| `sharedContext`   | Thread-only                                | Search and hydrate historical Shared Context memories and sources, and propose user-approved updates.                                                      |
| `pullRequests`    | Both                                       | Link, watch, review, update, create, and merge pull requests, manage PR review guides, and inspect or rerun CI checks.                                     |
| `issues`          | Both                                       | List, read, create, comment on, transition, and link Linear, Jira, and forge issues.                                                                       |
| `preview`         | Thread-only                                | Drive the built-in preview browser: tabs, navigation, dialogs, viewports, snapshots, clicks, typing, evaluation, waits, and video capture.                 |
| `previewControls` | Thread-only                                | List thread preview tabs and close agent-opened tabs.                                                                                                      |
| `device`          | Thread-only                                | List, open, screenshot, and close local or remote iOS Simulators and Android Emulators via `agent-device`.                                                 |
| `html`            | Thread-only                                | Preview, measure, and render self-contained HTML visuals inline above a reply.                                                                             |
| `workflow`        | Outside-only                               | Start, inspect, resume, signal, and manage durable TypeScript workflow runs.                                                                               |

### MCP milestone events (`io.modelcontextprotocol/events`, SEP-3415)

Outside MCP clients can subscribe to 12 server milestone events (`apps/server/src/milestones/MilestoneEvents.ts`) through cursor polling, streaming, or verified webhook callbacks:

- **Thread and PR milestones (6)**: `thread.run_settled`, `thread.needs_input`, `thread.input_resolved`, `thread.guest_request`, `thread.guest_request_resolved`, `pr.watch_wake`
- **Workflow milestones (6, listed while Labs Workflows is enabled)**: `workflow.run_started`, `workflow.needs_input`, `workflow.input_resolved`, `workflow.run_paused`, `workflow.run_resumed`, `workflow.run_ended`

## Architecture and repository layout

CoCode uses an event-sourced V2 server architecture built with TypeScript and Effect ([architecture overview](docs/internals/overview.md)):

```text
Clients (Web / Desktop / iOS / Outside MCP)
  -> Typed RPC / HTTP / MCP transports
  -> Orchestrator (pure command validation and event decisions, no I/O)
  -> EventSink (single SQLite transaction: events + projections + receipt + outbox)
  -> EffectWorker (provider turns, hidden-ref Git checkpoints, PR watches, notifications)
```

### Monorepo structure

| Path                                                           | Contents                                                                                                                                                                         |
| -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/server`                                                  | Core Node and Effect server, V2 orchestrator, provider sessions, Git checkpointing, terminals, preview and device brokers, Shared Context sync and Day dream, and `/mcp` server. |
| `apps/web`                                                     | React and Vite web UI shared by local hosting, `code.comonad.co.uk`, and Electron desktop.                                                                                       |
| `apps/desktop`                                                 | Electron shell, IPC, bundled server launcher, auto-updater, browser cookie import, and SnapShots.                                                                                |
| `apps/mobile`                                                  | React Native and Expo iOS app (`uk.co.comonad.cocode`).                                                                                                                          |
| `infra/relay`                                                  | CoCode Connect Cloudflare Worker, Supabase Postgres migrations, Hyperdrive config, and Alchemy deploy scripts.                                                                   |
| `packages/contracts`                                           | Effect Schema wire contracts, permission scopes, and small derived helpers shared across every client and server.                                                                |
| `packages/shared`                                              | Subpath-exported runtime utilities with no barrel export.                                                                                                                        |
| `packages/client-runtime`                                      | Client state, RPC, and sync runtime shared by web, desktop, and mobile.                                                                                                          |
| `packages/provider-*`, `effect-acp`, `effect-codex-app-server` | Provider core and adapters (`acp`, `acp-registry`, `cursor`, `fx`, `grok`, `muse`, `opencode`, `pi`, `testing`).                                                                 |
| `packages/source-control-*`                                    | Forge adapters (`github`, `gitlab`, `forgejo`, `bitbucket`, `azure-devops`, `gitcafe`, `cursor-origin`, `tanstack-source`, `core`, `definitions`, `testing`).                    |
| `packages/issue-tracker-*`                                     | Issue tracker integrations (`linear`, `jira`).                                                                                                                                   |
| `packages/secret-provider-*`                                   | Secret backend core, definitions, and 1Password adapter.                                                                                                                         |
| `packages/ssh`, `packages/tailscale`                           | Remote SSH and Tailscale transport helpers.                                                                                                                                      |
| `native/`                                                      | Native helpers: `apple-speech`, `browser-secret`, `libghostty-vt`, `resource-monitor`, `hyprland-snap-shot`, `kde-snap-shot`.                                                    |
| `evals/`                                                       | Model-behavior eval suites for MCP tool use, thread titles, PR content, voice cleanup, and workflow authoring ([evals/README.md](evals/README.md)).                              |
| `docs/`                                                        | User guides (`docs/user/`), internals (`docs/internals/`), operations (`docs/operations/`), Comonad release notes (`docs/cocode/`), and ADRs (`docs/adr/`).                      |

## Quickstart and development

Install [Vite+](https://viteplus.dev/guide/) (`vp`) first. See [first checkout](docs/operations/development.md#first-checkout) for platform prerequisites.

```bash
git clone https://github.com/comonadhq/cocode
cd cocode
vp i
vp run dev
```

The dev runner prints a one-time pairing URL. Open that URL to authenticate your browser with the dev server, or run `vp run dev --share` to expose the dev server over Tailscale.

- **State directories**: installed builds store runtime state under `~/.cocode`. Running `vp run dev` inside a git worktree uses `<worktree>/.cocode` so development never writes to your live `~/.cocode/userdata`.
- **Legacy migration**: see [Origin, legacy, and license](#origin-legacy-and-license) for automatic migration from an earlier install.
- **Contributing**: see [CONTRIBUTING.md](CONTRIBUTING.md) and [AGENTS.md](AGENTS.md) before opening a pull request.

### Common `cocode` CLI commands

Run `cocode --help` or read the [CLI reference](docs/user/cli.md):

- `cocode [path]` and `cocode serve`: start a foreground server with or without opening the browser.
- `cocode up`, `cocode connect`, and `cocode pair`: configure CoCode Connect, LAN or Tailscale access, and pairing links.
- `cocode service` and `cocode update`: manage the background user service and runtime updates.
- `cocode thread`, `cocode project`, and `cocode workflow`: script threads, projects, and durable workflows from the shell.
- `cocode environment`, `cocode auth`, and `cocode policy`: link peer machines, mint or revoke tokens, and inspect managed policies.
- `cocode doctor`, `cocode trace summary`, and `cocode browser setup`: inspect or compact state, summarize traces, and configure Linux preview sandboxing.

## Origin, legacy, and license

<!-- upstream-credit -->

CoCode is an independent, unofficial fork of [T3 Code](https://github.com/pingdotgg/t3code), maintained by Comonad. CoCode is not affiliated with, endorsed by, or sponsored by T3 Tools, Inc.

Both the upstream codebase and CoCode are released under the MIT license (`Copyright (c) 2026 T3 Tools Inc.` and `Copyright (c) 2026 Comonad`). See [`LICENSE`](LICENSE).

### Legacy migration from T3 Code

CoCode keeps compatibility paths for users moving from an existing T3 Code installation:

- **Home directory**: on first launch, CoCode renames `~/.t3` to `~/.cocode` when `~/.cocode` does not exist and `~/.t3` is the only copy, relocating stored settings paths, SQLite path references, and Git worktree backlinks (`packages/shared/src/legacyIdentity.ts`). If both `~/.t3` and `~/.cocode` exist, CoCode leaves `~/.t3` untouched.
- **Environment variables**: `T3CODE_*` variables copy into matching unset `COCODE_*` variables at startup (`scripts/legacy-env.mjs` and `packages/shared/src/legacyIdentity.ts`).
- **Project config, deep links, and checkpoints**: CoCode continues reading legacy `t3.json` project configs, `t3code://` URI links, and existing `refs/t3code/` checkpoint refs (`packages/shared/src/legacyNames.ts`).

### Upstream sync

Raw `upstream/main` and renamed `upstream-cocode` mirror branches plus scheduled sync automation live in the private `comonadhq/cocode-upstream` companion repository. Public `comonadhq/cocode` stays clean on `main` and imports audited upstream changes selectively. See [docs/cocode/upstream-sync.md](docs/cocode/upstream-sync.md).
<!-- /upstream-credit -->

## Documentation

- **User guides**: [User Guide index](docs/user/README.md) · [Install](docs/user/install.md) · [CLI reference](docs/user/cli.md) · [Shared context](docs/user/shared-context.md) · [Outside agents and MCP](docs/user/outside-agents.md) · [Remote access](docs/user/remote-access.md)
- **Architecture and internals**: [Architecture overview](docs/internals/overview.md) · [Glossary](docs/internals/glossary.md) · [Effect services](docs/internals/effect-services.md) · [Providers](docs/internals/providers.md) · [CoCode Connect](docs/internals/cocode-connect.md) · [ADRs](docs/adr/README.md)
- **Operations and contributing**: [Development](docs/operations/development.md) · [Releases](docs/operations/release.md) · [Signing and releases](docs/cocode/signing-and-releases.md) · [Upstream sync](docs/cocode/upstream-sync.md) · [Contributing](CONTRIBUTING.md)
