---
name: test-cocode-app
description: Test CoCode's web and desktop UI through its built-in Browser panel against isolated development state. Use for browser verification, browser pairing recovery, and test fixtures. Use test-cocode-mobile for native mobile verification.
---

# Test CoCode web and desktop

Use CoCode's built-in Browser panel for verification. Follow the recovery steps
below before declaring it unavailable. Do not install or switch to another
automation system. For native mobile testing, use
[test-cocode-mobile](../test-cocode-mobile/SKILL.md).

## Start the app

Reuse this task's healthy dev server if it uses the checkout's isolated `.cocode`
home. Otherwise run `vp run dev --home-dir .cocode` from the repo root and keep
its terminal session. Read the actual ports and pairing URL from the output.
Never run against `~/.cocode/userdata` or set `VITE_HTTP_URL` or `VITE_WS_URL`.

Test with meaningful project and thread data. Read
[references/sqlite-fixtures.md](references/sqlite-fixtures.md) only when
inspecting or seeding SQLite. Stop the test server before direct fixture writes.

## Drive agent turns for free

Do not spend a paid model to see a turn render. `vp run dev` registers the
`Replay (dev)` provider, which replays recorded turns with simulated streaming
through the real adapter and orchestration. Its models are scenarios:
`showcase` covers thinking, a plan, tool calls, an approval, and markdown.
Press `Ctrl+Alt+Shift+R` for a picker (GNOME takes that key for screen
recording), call `window.t3dev.replay("showcase")`
with `preview_evaluate`, or run
`node apps/server/src/bin.ts thread start --base-dir .cocode --provider devReplay --model showcase <project> "go"`.
When the test needs real provider behavior, use that provider's cheapest
model, such as Haiku for Claude or Luna for Codex.

## Use the Browser panel

Call `preview_status`. If no tab can be automated, call `preview_open`, including
when status reports `available: false` or `tabId: null`. Status can report
unavailable simply because no tab exists yet; opening a tab needs no user action.
Stop verification and explain the blocker only if the tools are absent or
`preview_open` reports unavailable or fails.

Use the dev server's startup URL once unless it belongs to the user. Never open
the user's link. For a separate or replacement URL, run
`node apps/server/src/bin.ts pair --base-dir .cocode` from the same repo root.
Omitting the base directory in a plain clone can target the live database.
Use `preview_navigate` once per link, then `preview_snapshot` and CoCode's interaction
tools in the same tab.

## Verify and retain

Exercise the affected flow and capture the state that proves it works. Keep
the server, state, and panel available while the user inspects or iterates.
An assistant turn ending is not teardown. Stop only processes you started,
using retained terminal sessions or captured PIDs.

For sharing, follow [Working locally](../../../AGENTS.md#working-locally).
Keep other credentials out of screenshots, commits, and replies.
