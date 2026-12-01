# CoCode

CoCode is Comonad's open-source-based control plane and GUI for coding agents. It drives the agent harnesses already installed on your machine—**Claude Code**, **Codex**, **Cursor**, **Grok Build**, **Google Antigravity**, **OpenCode**, **Pi**, **Muse Code**, **fx**, and **ACP Registry / local ACP agents**—through one unified interface across **desktop**, **web**, and **mobile (iOS)**.

- **Hosted web app**: [https://code.comonad.co.uk](https://code.comonad.co.uk) (sign-in via Supabase email OTP)
- **Mobile app**: iOS (`uk.co.comonad.cocode`, TestFlight / App Store via Comonad's Expo EAS org)
- **Host server & CLI**: `cocode` (`@comonad/cocode`) running on the machine that holds your repositories and provider CLIs
- **Remote access**: Comonad's **CoCode Connect** relay (`infra/relay`), LAN, Tailscale, or SSH
- **Bring your own subscription or API keys**: code and prompts flow directly from your host machine to your configured provider

This repository is Comonad's fork of [`pingdotgg/t3code`](https://github.com/pingdotgg/t3code). The MIT license and copyright notices stay in [`LICENSE`](LICENSE). Upstream history is mirrored on `upstream/main` and renamed onto `upstream-cocode`; see [docs/cocode/upstream-sync.md](docs/cocode/upstream-sync.md).

---

## Surfaces & Distribution

| Surface                  | Location       | What it does & how it ships                                                                                                                                                                                                                                                                                                                                                                                       |
| ------------------------ | -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Host server & CLI**    | `apps/server`  | Event-sourced Node WebSocket/HTTP server, provider adapters, Git worktrees & hidden-ref checkpoints, terminals, local browser/device automation, and `/mcp` server. Ships as signed/notarised macOS `arm64`, Linux `x64`, and Linux `arm64` archives, `@comonad/cocode` on npm, `https://code.comonad.co.uk/install.sh`, and a managed background service (`cocode service`).                                     |
| **Web client**           | `apps/web`     | React + Vite UI hosted at [code.comonad.co.uk](https://code.comonad.co.uk) (`latest.code.comonad.co.uk` for prereleases) and served locally by `cocode`.                                                                                                                                                                                                                                                          |
| **Desktop app**          | `apps/desktop` | Electron wrapper around `apps/web` bundling the server runner, native Apple Speech helper, SnapShots, browser session import, macOS default-browser handling, and auto-updates. Releases are macOS Apple silicon (`arm64`) only, Developer ID signed and notarised under Comonad Limited (Intel macOS and Linux desktop builds are disabled in [`.github/workflows/release.yml`](.github/workflows/release.yml)). |
| **Mobile app**           | `apps/mobile`  | React Native iOS client (`uk.co.comonad.cocode`) built via Expo EAS for Comonad with push notifications, iOS Live Activities, and widgets. Upstream Android code remains in the repo; iOS is the shipped platform.                                                                                                                                                                                                |
| **CoCode Connect relay** | `infra/relay`  | Cloudflare Worker + Supabase Postgres (Hyperdrive) powering Supabase email OTP auth, managed remote tunnels, multi-route failover, APNs push delivery, and the account-level Shared Context ledger and Day dream coordination.                                                                                                                                                                                    |

---

## Supported Providers

CoCode wraps **10 built-in providers** on your host machine. Threads can switch providers or models mid-conversation with portable handoffs and delegate child work across providers.

1. **Claude Code** — multi-account `CLAUDE_CONFIG_DIR`, idle compaction, skills, MCP OAuth, Claude in Chrome, and OpenRouter ([guide](docs/user/providers-claude.md)).
2. **Codex** — ChatGPT sign-in, CLI / shadow-home multi-account, image generation, async questions, and Daybreak ([guide](docs/user/providers-codex.md)).
3. **Cursor** — local Cursor SDK sign-in, MCP servers, and plugins ([guide](docs/user/cursor.md)).
4. **Grok Build** — Grok CLI with `XAI_API_KEY` / `GROK_HOME` and permission mapping ([guide](docs/user/providers-grok.md)).
5. **Google Antigravity** — managed runtime, Google / Vertex sign-in, skills, and quota visibility ([guide](docs/user/providers-antigravity.md)).
6. **OpenCode** — OpenCode 1.x / 2.x, local or external servers, compaction, and approvals ([guide](docs/user/providers-opencode.md)).
7. **Pi** — Pi CLI, extensions, thinking/speed tiers, and folder trust ([guide](docs/user/providers-pi.md)).
8. **Muse Code** — Muse CLI with `META_API_KEY` ([guide](docs/user/providers-muse.md)).
9. **fx** — fx backends, effort levels, skills, and permissions ([guide](docs/user/providers-fx.md)).
10. **ACP Registry & local ACP commands** — any Agent Client Protocol agent from the registry or a local command ([guide](docs/user/providers-acp.md)).

Optional lightweight **[text generation models](docs/user/text-generation.md)** (including OpenAI-compatible local endpoints like Ollama) handle background tasks such as thread titles, commit messages, PR descriptions, review guides, voice transcript cleanup, and Day dream distillation. `vp run dev` also registers a free `Replay (dev)` provider for local UI and pipeline testing.

---

## Core Capabilities

### Threads, Worktrees & Checkpoints

- **Isolated worktrees & multi-repo projects**: Run threads in the main checkout or spin up isolated Git worktrees per task, including [multi-repo task folders](docs/user/multi-repo-projects.md), tracked folders, submodules, and scratch threads without a project.
- **Rich thread lifecycle**: Pin, settle, snooze, archive, and run side chats; queue follow-up turns or steer a running turn mid-flight; reference `@` files, threads, and models, `#` pull requests, and `/goal` prompts; attach files/images even inside agent question answers.
- **Portable handoffs & rewind**: Switch providers or fork a thread with [portable context handoffs](docs/user/portable-handoffs.md); inspect per-turn diffs, branch comparisons, commits, and files; rewind workspace state using hidden Git ref checkpoints.
- **Integrated host terminals**: Full terminal sessions backed by `libghostty-vt` with custom shell support and configurable scrollback ([guide](docs/user/terminal.md)).

### Permission Modes & Managed Policy

- **Per-thread access levels**: `Supervised` (`approval-required`), `Auto-accept edits`, `Auto` (provider auto-review), and `Full access`, plus push-hook prompts and strict non-escalation enforcement on delegated subagents and linked environments ([guide](docs/user/permission-modes.md)).
- **Enterprise managed policy**: Machine-wide JSON policies and macOS MDM profiles enforced consistently across every client and server (`cocode policy`, [guide](docs/user/managed-policy.md)).

### Shared Context & Day Dream

Account-level persistent memory across all connected machines and all 10 providers ([guide](docs/user/shared-context.md)):

- **Account-owned relay ledger**: Bounded Postgres relay storage with keyset pagination, quiet head sync, and cached client state across web, desktop, and iOS.
- **Direct controls everywhere**: Three-view Settings (`Overview and memories`, `Sources and Day dream`, `Devices and sync`) plus in-context controls in thread details, project settings, environment settings, settings search, and the command palette.
- **Capture & hydration**: Per-thread capture exclusion and delivery exposure, capturing native provider summaries, committed turns, and interrupted streams (256 KiB UTF-8 fragments with credential masking and typed provenance), plus content-addressed on-demand `sourceBody` hydration.
- **Day dream distillation**: Nightly and on-demand bounded passes that distill captures into durable memories and **Topics** (`workScope`), with strict candidate validation and human-approved control proposals (never silent auto-writes).

### Source Control & Issue Trackers

- **Forges**: GitHub, GitLab, Forgejo / Gitea, Bitbucket, Azure DevOps, GitCafe, Cursor Origin, and TanStack Source (`packages/source-control-*`).
- **Issue trackers**: Linear and Jira (`packages/issue-tracker-*`).
- **PR workflows**: Stacked PR support, automated PR review guides, CI log inspection and reruns, inline review comments, and reactive PR watching that wakes a thread on check failures, reviews, comments, conflicts, or merge ([guide](docs/user/source-control.md)).

### Built-In Browser, Devices, Visuals & Voice

- **Built-in preview browser**: Multi-tab preview browser shared between the user and agents—profiles, responsive device presets, element picker, annotations, video recording, desktop cookie import (Chrome, Safari, Firefox, Zen, Helium), and macOS default-browser support ([guide](docs/user/browser.md)).
- **Live mobile devices**: Run and inspect iOS Simulators, Android Emulators, physical Android devices, SSH device hosts, and Simlock pools in the Device panel via `agent-device` ([guide](docs/user/devices.md)).
- **Visual replies & MCP Apps**: Agents can render self-contained theme-aware HTML charts, diagrams, and mockups inline (`html_render`) and expose interactive MCP Apps ([guide](docs/user/html-renders.md)).
- **SnapShots & Voice**: Desktop window capture with accessibility text attached to drafts ([guide](docs/user/snap-shot.md)) and on-device (Apple Speech), environment, or cloud speech-to-text dictation with optional LLM cleanup ([guide](docs/user/voice-input.md)).

### Automation, Workflows, Remote Access & Ops

- **Durable Workflows (Labs)**: Multi-stage TypeScript workflows with persistence, retries, schedules, webhooks, signals, and human approval checkpoints ([guide](docs/user/workflows.md)).
- **Project automation**: Checked-in [`cocode.json`](docs/user/cocode-json.md) setup/dev/settle actions, per-project scheduled tasks, and incoming webhooks ([guide](docs/user/project-settings.md)).
- **Remote & multi-machine**: CoCode Connect tunnels, LAN / Tailscale pairing, desktop SSH, multi-route failover, load balancing, **Linked Environments** for cross-machine delegation, and no-account **Guest links** for live thread sharing ([remote guide](docs/user/remote-access.md), [guest links](docs/user/guest-links.md)).
- **Secrets, usage & diagnostics**: 1Password CLI / Service Account / Connect integration plus private in-thread `request_secret` cards ([guide](docs/user/secrets.md)); token/cost tracking and pooled subscription quotas ([guide](docs/user/usage.md)); background activity profiles, OTLP telemetry export, `cocode doctor`, and `cocode trace` ([guide](docs/user/diagnostics.md)).

---

## Internal MCP Server (`/mcp`)

Every CoCode server exposes a single built-in MCP HTTP server at `/mcp` (`apps/server/src/mcp/McpHttpServer.ts`) serving two audiences through one shared authorization layer (`apps/server/src/mcp/McpToolAccess.ts`):

1. **In-thread agents**: Automatically connected to `/mcp` with a per-thread session token. Tool visibility adapts to provider capabilities, project forge presence, enabled betas, and parent vs. subagent role. Mutations cannot escalate past the caller's runtime or interaction mode.
2. **Outside agents** ([guide](docs/user/outside-agents.md)): External MCP clients (Claude Code, Codex, ChatGPT, Claude, Cursor, VS Code, CI scripts, or bots) authenticate over **OAuth 2.1** or an `Authorization: Bearer` personal access token (`cocode auth token create`), scoped to `read-only`, `approval-required`, `auto-accept-edits`, `auto`, or `full-access`. Host shell scripts can also drive threads via `cocode thread`.

User-configured **external MCP servers** and skills are managed separately per environment/project in `settings.json` (and via `cocode_mcp_servers_read` / `cocode_mcp_server_update`); see [docs/user/tools.md](docs/user/tools.md).

### Tool Exposure & Discovery Modes

Provider sessions control how CoCode lists its internal tools via the `cocode-tool-exposure` header (`apps/server/src/mcp/McpToolExposure.ts`):

- **`full`** (default and all outside clients): Lists every enabled tool directly (excluding `tool_search` and `tool_call`).
- **`deferred`**: Lists only the **6 `DirectTool` core tools** initially—`tool_search`, `orchestrator_capabilities`, `delegate_task`, `task_status`, `cocode_shared_context_retrieve`, and `cocode_shared_context_propose`. Calling `tool_search` dynamically adds matching tools to the session and emits `notifications/tools/list_changed`.
- **`deferred-proxy`**: For ACP harnesses that freeze their tool list after initialization. Lists the 6 `DirectTool` tools plus the **`tool_call`** proxy; agents search schemas with `tool_search` (budgeted to 8 KiB) and invoke any deferred tool through `tool_call`.

### Complete Internal MCP Tool Inventory (15 Toolkits, 97 Tools + `tool_call`)

Scope legend: **`Both`** = in-thread and outside MCP clients · **`Thread-only`** = active CoCode thread required (`hiddenFromOutsideClients`) · **`Outside-only`** = external MCP clients only (`hiddenFromThreads`).

| Toolkit           | Count           | Scope / Gate                                        | Tools                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Purpose                                                                                                                                                                                                                                               |
| ----------------- | --------------- | --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `toolSearch`      | 1 + `tool_call` | Thread-only (`deferred` / `deferred-proxy` listing) | `tool_search` _(Direct)_, `tool_call` _(proxy)_                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Discover deferred CoCode MCP tool schemas on demand and invoke deferred tools on fixed-list ACP harnesses.                                                                                                                                            |
| `orchestrator`    | 21              | Mixed (see gates)                                   | **Both:** `orchestrator_capabilities` _(Direct)_, `cocode_workflow_stop`, `schedule_task`, `list_scheduled_tasks`, `delete_scheduled_task`, `cocode_thread_list`, `cocode_thread_read`, `cocode_thread_update`, `cocode_thread_send`, `cocode_thread_wait`, `cocode_thread_interrupt`<br>**Both (Links beta):** `cocode_environment_links`, `cocode_environment_link`, `cocode_environment_unlink`<br>**Thread-only:** `delegate_task` _(Direct)_, `task_status` _(Direct)_, `task_cancel`, `request_secret`, `ask_questions`, `create_threads`<br>**Thread-only (`background-wait`):** `cocode_background_wait` | Discover provider/model capabilities, delegate isolated or shared child agents, manage thread runs and schedules, prompt users with structured questions or private secret cards, and manage linked peer environments.                                |
| `thread`          | 9               | Mixed                                               | **Both:** `cocode_thread_organize`, `cocode_queue`, `cocode_pending_request`, `cocode_thread_configure`, `cocode_thread_transfer`, `cocode_thread_search`, `run_scheduled_task_now`<br>**Thread-only:** `send_to_user`, `cocode_submit_output`                                                                                                                                                                                                                                                                                                                                                                   | Pin/snooze/settle/archive threads, manage queued messages and pending user questions, switch provider/model, fork or merge back context, search threads, trigger schedules, stream mid-turn Markdown, and return schema-validated structured outputs. |
| `project`         | 7               | Both                                                | `cocode_project_list`, `cocode_project_read`, `cocode_project_create`, `cocode_project_update`, `cocode_project_delete`, `cocode_project_clone`, `cocode_thread_launch`                                                                                                                                                                                                                                                                                                                                                                                                                                          | List, read, register, update, delete, and clone projects, and launch top-level threads in a checkout or fresh worktree.                                                                                                                               |
| `worktree`        | 3               | Mixed                                               | **Both:** `cocode_worktree_list`<br>**Thread-only:** `cocode_worktree_status`, `cocode_worktree_handoff`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Inspect branch/worktree checkouts and move the current thread into a newly created Git worktree on a new branch.                                                                                                                                      |
| `attachment`      | 3               | Both                                                | `cocode_attachment_prepare_upload`, `cocode_attachment_discard`, `cocode_thread_send_attachments`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Upload binary files/images to the host server and send them as thread message attachments.                                                                                                                                                            |
| `environment`     | 4               | Both                                                | `cocode_environment_read`, `cocode_environment_preferences_update`, `cocode_mcp_servers_read`, `cocode_mcp_server_update`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Read server identity and preferences, update environment-wide settings, and inspect or configure external MCP servers.                                                                                                                                |
| `sharedContext`   | 2               | Thread-only                                         | `cocode_shared_context_retrieve` _(Direct)_, `cocode_shared_context_propose` _(Direct)_                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Search and hydrate historical Shared Context memories/sources and submit human-approved memory or preference control proposals.                                                                                                                       |
| `pullRequests`    | 18              | Both (sub-gates noted)                              | **Both:** `link_pull_request`, `link_pull_requests`, `unlink_pull_request`, `unlink_pull_requests`, `list_thread_pull_requests`, `write_pull_request_guides`, `read_pull_request_guide`<br>**Parent threads & outside (`hiddenFromSubagents`):** `watch_pull_request`, `unwatch_pull_request`<br>**When forge configured (`hiddenWithoutForge`):** `pull_request_read`, `pull_request_list`, `pull_request_create`, `pull_request_update`, `pull_request_respond`, `pull_request_review`, `pull_request_merge`, `ci_logs`, `ci_rerun`                                                                            | Link and watch PRs across threads, generate and read PR review guides, perform full PR lifecycle actions (create, edit, comment, review, merge), and inspect or rerun CI checks.                                                                      |
| `issues`          | 8               | Both                                                | `list_issues`, `read_issue`, `create_issue`, `comment_on_issue`, `set_issue_state`, `link_issue`, `unlink_issue`, `list_thread_issues`                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Query, create, comment on, transition, and link Linear, Jira, and forge issues to threads.                                                                                                                                                            |
| `preview`         | 12              | Thread-only                                         | `preview_status`, `preview_open`, `preview_dialog`, `preview_navigate`, `preview_resize`, `preview_set_appearance`, `preview_snapshot`, `preview_act`, `preview_evaluate`, `preview_wait_for`, `preview_recording_start`, `preview_recording_stop`                                                                                                                                                                                                                                                                                                                                                               | Drive the shared built-in preview browser: tabs, navigation, dialogs, viewports, dark/light scheme, accessibility snapshots/screenshots, clicks/typing/scrolling, JS evaluation, waits, and video capture.                                            |
| `previewControls` | 2               | Thread-only                                         | `cocode_preview_list`, `cocode_preview_close`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | List thread preview tabs (distinguishing automatable server tabs from local desktop tabs) and close agent-opened tabs.                                                                                                                                |
| `device`          | 4               | Thread-only                                         | `device_list`, `device_open`, `device_screenshot`, `device_close`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Discover, boot/attach, screenshot, and detach iOS Simulators and Android Emulators (local or remote SSH device hosts), returning a pinned `agent-device` CLI invocation.                                                                              |
| `html`            | 2               | Thread-only                                         | `html_preview`, `html_render`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Preview and measure self-contained HTML visuals (`html_preview`), then render finished charts, diagrams, or mockups inline above the reply (`html_render`).                                                                                           |
| `workflow`        | 1               | Outside-only                                        | `cocode_workflow`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Start, inspect, resume, signal, and manage durable TypeScript workflow runs from external MCP clients and the CLI.                                                                                                                                    |

### MCP Milestone Events (`io.modelcontextprotocol/events`, SEP-3415)

Outside MCP clients can subscribe to **12 server milestone events** (`apps/server/src/milestones/MilestoneEvents.ts`) via cursor-based polling, streaming, or verified public webhook callbacks:

- **Thread & PR milestones (6)**: `thread.run_settled`, `thread.needs_input`, `thread.input_resolved`, `thread.guest_request`, `thread.guest_request_resolved`, `pr.watch_wake`
- **Workflow milestones (6, listed while Labs → Workflows is enabled)**: `workflow.run_started`, `workflow.needs_input`, `workflow.input_resolved`, `workflow.run_paused`, `workflow.run_resumed`, `workflow.run_ended`

---

## Architecture & Repository Layout

CoCode uses an **event-sourced V2 server architecture** built with TypeScript and Effect ([architecture overview](docs/internals/overview.md)):

```text
Clients (Web / Desktop / iOS / Outside MCP)
  → Typed RPC / HTTP / MCP transports
  → Orchestrator (pure command validation & event decisions, no I/O)
  → EventSink (single SQLite transaction: events + projections + receipt + outbox)
  → EffectWorker (provider turns, hidden-ref Git checkpoints, PR watches, notifications)
```

### Monorepo structure

| Path                                                           | Contents                                                                                                                                                             |
| -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/server`                                                  | Core Node/Effect server, V2 orchestrator, provider sessions, Git checkpointing, terminals, preview/device brokers, Shared Context sync/Day dream, and `/mcp` server. |
| `apps/web`                                                     | React/Vite web UI shared by local hosting, `code.comonad.co.uk`, and Electron desktop.                                                                               |
| `apps/desktop`                                                 | Electron shell, IPC, bundled server launcher, auto-updater, browser cookie import, and SnapShots.                                                                    |
| `apps/mobile`                                                  | React Native / Expo iOS app (`uk.co.comonad.cocode`).                                                                                                                |
| `infra/relay`                                                  | CoCode Connect Cloudflare Worker, Supabase Postgres migrations, Hyperdrive config, and Alchemy deploy scripts.                                                       |
| `packages/contracts`                                           | Effect/Schema wire contracts, permission scopes, and small derived helpers shared across every client and server.                                                    |
| `packages/shared`                                              | Subpath-exported runtime utilities (no barrel).                                                                                                                      |
| `packages/client-runtime`                                      | Client state, RPC, and sync runtime shared by web, desktop, and mobile.                                                                                              |
| `packages/provider-*`, `effect-acp`, `effect-codex-app-server` | Provider core and adapters (`acp`, `acp-registry`, `cursor`, `fx`, `grok`, `muse`, `opencode`, `pi`, `testing`).                                                     |
| `packages/source-control-*`                                    | Forge adapters (`github`, `gitlab`, `forgejo`, `bitbucket`, `azure-devops`, `gitcafe`, `cursor-origin`, `tanstack-source`, `core`, `definitions`, `testing`).        |
| `packages/issue-tracker-*`                                     | Issue tracker integrations (`linear`, `jira`).                                                                                                                       |
| `packages/secret-provider-*`                                   | Secret backend core, definitions, and 1Password adapter.                                                                                                             |
| `packages/ssh`, `packages/tailscale`                           | Remote SSH and Tailscale transport helpers.                                                                                                                          |
| `native/`                                                      | Native helpers: `apple-speech`, `browser-secret`, `libghostty-vt`, `resource-monitor`, `hyprland-snap-shot`, `kde-snap-shot`.                                        |
| `evals/`                                                       | Model-behavior eval suites for MCP tool use, thread titles, PR content, voice cleanup, and workflow authoring ([evals/README.md](evals/README.md)).                  |
| `docs/`                                                        | User guides (`docs/user/`), internals (`docs/internals/`), operations (`docs/operations/`), Comonad setup (`docs/cocode/`), and ADRs (`docs/adr/`).                  |

---

## Quickstart & Development

### Run from source

```bash
git clone https://github.com/vahaah/cocode
cd cocode
vp i
vp run dev
```

The dev runner prints a one-time pairing URL—open it to authenticate your browser with the dev server (use `vp run dev --share` to expose over Tailscale).

- **State directories**: Runtime state lives under `~/.cocode` for installed builds, or `<worktree>/.cocode` when running `vp run dev` inside a git worktree so development never touches your live `~/.cocode/userdata`.
- **Legacy migration**: On first launch, a previous home directory is renamed to `~/.cocode` when that path is absent and it is the only copy, and legacy environment variables are copied into unset `COCODE_*` variables.

### Common `cocode` CLI commands

Run `cocode --help` or see the full [CLI reference](docs/user/cli.md):

- `cocode [path]` / `cocode serve` — start a foreground server (with or without opening the browser).
- `cocode up` / `cocode connect` / `cocode pair` — set up CoCode Connect, LAN/Tailscale access, and pairing links.
- `cocode service` / `cocode update` — manage the always-on background user service and updates.
- `cocode thread` / `cocode project` / `cocode workflow` — script threads, projects, and durable workflows from the shell.
- `cocode environment` / `cocode auth` / `cocode policy` — link peer machines, mint/revoke tokens, and check managed policies.
- `cocode doctor` / `cocode trace summary` / `cocode browser setup` — inspect/compact state, summarize traces, and configure Linux preview sandboxing.

---

## Documentation

- **User guides**: [User Guide index](docs/user/README.md) · [Install](docs/user/install.md) · [CLI reference](docs/user/cli.md) · [Shared context](docs/user/shared-context.md) · [Outside agents & MCP](docs/user/outside-agents.md) · [Remote access](docs/user/remote-access.md)
- **Architecture & internals**: [Architecture overview](docs/internals/overview.md) · [Glossary](docs/internals/glossary.md) · [Effect services](docs/internals/effect-services.md) · [Providers](docs/internals/providers.md) · [CoCode Connect](docs/internals/cocode-connect.md) · [ADRs](docs/adr/README.md)
- **Operations & Comonad setup**: [Development](docs/operations/development.md) · [Releases](docs/operations/release.md) · [Signing & releases](docs/cocode/signing-and-releases.md) · [Supabase auth](docs/cocode/supabase-setup.md) · [Upstream sync](docs/cocode/upstream-sync.md)
