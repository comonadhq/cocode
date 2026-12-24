# Scenarios

A scenario is an [e2e](https://e2e.com/docs) test that shows one behavior in the real app: a real
server on its own CoCode home, real HTTP and WebSocket, and a real browser on the web client or a
pooled iPhone simulator running the mobile app. The
dev replay agent stands in for the model, so a run is free and repeatable. Use one as the proof
for a bug fix: it fails on the base commit and passes on the fix.

Scenarios live in [`scripts/scenarios`](../../scripts/scenarios) as `*.e2e.ts`. e2e is the
runner; its docs ship in `scripts/node_modules/e2e/docs` and `e2e guide` prints them.

## Write one

```ts
import { expect } from "e2e";

import { test, WEB } from "./cocode.ts";

test(
  "Tab moves from the add-project Git URL field to its submit button",
  WEB,
  async ({ cocode, app, screen, browser }) => {
    await cocode.project("demo");
    await cocode.open();

    await screen.getByRole("combobox", "Projects").tap();
    await screen.getByRole("option", "Add project").tap();
    await screen.getByText("Git URL").tap();
    await screen.getByRole("combobox").fill("https://github.com/pingdotgg/t3code.git");
    const submit = screen.getByRole("button", "Continue (Enter)");
    await expect(submit).toBeEnabled();

    await browser.keyboard.press("Tab");
    await app.screenshot("after-tab");
    await expect(submit).toBeFocused();
  },
);
```

`screen`, `browser`, `app`, and `expect` are e2e's own. [`cocode.ts`](../../scripts/scenarios/cocode.ts)
adds one fixture for what e2e cannot know about CoCode:

- `cocode.project(title, files)` creates a git repository and adds it as a project.
- `cocode.thread({ project, title, messages })` starts a thread and plays one replayed turn per
  message before returning, so the thread has real history. `model` picks the recording. It
  returns the thread, which `cocode.open` takes.
- `cocode.open(path)` opens the app, already signed in, at a path. `cocode.open(thread)` opens it on a
  thread.

Project fixtures use the local server's authenticated API when it is available. Older servers
without that route use the CLI. Threads use the CLI. Both fixtures record real events.
New threads default to the replay agent's `showcase` recording. To play something else, add a recording to the
[replay agent](development.md#replay-provider).

Write one test per file: a proof runs the file and needs exactly one test in it.

Take an `app.screenshot("label")` where the bug shows. The proof pairs base and head captures by
label. e2e adds a capture at the point of failure itself.

Press app shortcuts with `ControlOrMeta`, so the scenario runs on Linux and macOS. Keep `Control`
for keys that a terminal program reads, such as Ctrl+C.

One server runs all scenarios of a run. When a scenario ends, the fixture deletes every project on
that server, and it puts back the server settings and the folder with the fake commands. State in
another place, such as a file in the scenario home, is yours to remove.

These waits prevent most random failures:

- The file picker ignores a click while its search is pending. Open a file with `openProjectFile`
  from [`file-picker.ts`](../../scripts/scenarios/file-picker.ts), which waits for the result.
- A Git command that a scenario runs reaches the page later. Wait until Thread details shows the new
  branch before the next step depends on it.
- The app never picks a busy machine for a new thread. Call `reportIdleMachines` from
  [`idle-machines.ts`](../../scripts/scenarios/idle-machines.ts) before a scenario that uses
  automatic balancing.
- A chat link opens a file in a dialog, and Markdown shows rendered there. To use the side panel,
  open the thread with `{ fileLinkOpenTarget: "panel" }`.

When a scenario needs one platform or tool, start its body with `test.skip(condition, reason)`.

Write only `expect` assertions for the thing the bug breaks. A proof counts a failed assertion as
the bug. A control that cannot be found, or an app that does not start, counts as a scenario that
could not run.

Keep `agent.act` and `agent.assert` out of scenarios: they call a model, and no model is
configured.

### Getting to the screen

Most scenarios that could not run stopped on the way to the screen the bug is on, not on the
bug. Three rules avoid that:

- **Open by link, not by sidebar.** `await cocode.open(thread)` lands on the thread
  ([`thread-opens-by-link.e2e.ts`](../../scripts/scenarios/thread-opens-by-link.e2e.ts)), and
  `await cocode.open("/settings/general")` on a settings page. A sidebar row is a button that covers
  its own title, so a tap on `getByText("Earlier work")` is intercepted. When the sidebar is what
  the scenario is about, target the row's button: `screen.getByRole("button", "Earlier work")`.
- **Let `cocode.open` do the navigating.** It waits until the pairing page has signed in before it
  goes anywhere. A second `app.open` straight after the pairing link cancels the sign-in and
  shows the pairing page again.
- **Seed before opening.** Create projects and threads first, then call `cocode.open`. With no
  project the app opens its first-run page instead of the one the scenario expects.

The app starts with only `PATH`, `HOME` and the temp directory in its environment, whatever the
shell that ran the scenario has set. Name what it needs in `COCODE_SCENARIO_INHERIT_ENV`: exact
names or prefixes ending in `*`, separated by commas.

```sh
COCODE_SCENARIO_INHERIT_ENV='SHELL,MY_FIXTURE_*' vp run scenarios:prove scripts/scenarios/name.e2e.ts --base main
```

### Fake commands and accounts

Put a fake `git`, `glab` or other command in `COCODE_HOME/bin` with `writeFakeCli`. The start script
gives the server a login shell that reports the scenario's own `PATH`. So a fake command wins over
the real one on your machine.

The app never uses your accounts. The server gets its own user folder (`HOME`) in the scenario home,
with only a Git identity in it. So `gh`, `git` and each provider are signed out. A scenario that
needs a forge must fake its command or its replies.

An ACP v2 agent that a scenario writes must send a `user_message` update for the prompt before it
reports `idle`. Without it, the server waits for the turn until the scenario times out.

## Run

```sh
vp run scenarios                                                  # all of them
cd scripts && pnpm exec e2e run scenarios/replay-turn-streams.e2e.ts --headed
```

e2e starts the dev stack through [`start-app.ts`](../../scripts/scenarios/start-app.ts) on a free
port, runs the tests, and stops it. Results land in `scripts/.e2e`: `report.json`, `summary.md`,
and per test a `trace.md`, its screenshots, and a video. `vp run scenarios --target web` runs one
target; flags go straight after the script name, without `--`.

The first run downloads e2e's browser (about 120 MB). To fetch it ahead of time, such as in a
machine image, run this from the repository root after `vp i`:

```sh
node scripts/node_modules/playwright-core/cli.js install --only-shell chromium ffmpeg
```

e2e opens the web app at `127.0.0.1`, and the start script tells the web dev server to bind that
address. It does not use `localhost`, which some machines resolve to `::1` first.

`e2e run --help` lists the rest: `--grep`, `--watch`, `--last-failed`, `--changed-since`.

Run one at a time per checkout: a run recreates the checkout's scenario CoCode home and its `.e2e`
output. Use a second worktree for a second run.

## Prove a fix

```sh
vp run scenarios:prove scripts/scenarios/add-project-tab-reaches-submit.e2e.ts \
  --base e509db3a2f^ --head e509db3a2f --upload-command "ghdrop upload"
```

[`prove-scenario.ts`](../../scripts/prove-scenario.ts) runs `e2e run` for that scenario on both
commits and compares the two reports. It prints, and writes to `scripts/.e2e/prove/proof.json`,
`failsOnBase`, `passesOnHead`, `baseSha`, `headSha`, `verdict`, each side's `steps`, `captures`,
`videos`, and `markdown`: a table with base and head captures side by side, each labelled with
its commit, ready for a pull request description. `--upload-command` names a command that takes
the capture paths and prints one URL per line. `--head` defaults to `HEAD`.

It exits 0 only when the scenario fails on base and passes on head, and 1 when it ran and did not
prove the fix. A scenario that passes on base does not reproduce the bug, and the verdict says so.

Two more codes mean there is no verdict on the behavior, and `couldNotRun` in the proof says
which:

- **3, `scenario`:** the app ran and the scenario stopped before its assertion, usually on a
  control it did not find. Read that side's `message` and `steps`, fix the scenario, and run it
  again.
- **2, `app`:** the app did not start or no test ran: a bad revision, a failed install, a port in
  use. `scripts/.e2e/app.log` has the app's output.

Each side's result is also written as it ends, to `scripts/.e2e/prove/base.json` and
`head.json`, so a run that is cut short keeps the side it finished.

It runs the scenario on one target: iOS when the file imports `cocode-mobile.ts`, web otherwise.
`--target web` or `--target ios` overrides that.

The scenario and e2e always come from your checkout. Only the app comes from the commit under
test: a temporary worktree beside your checkout, installed with `vp i` and removed afterwards (one
left by a run that was killed is replaced). A
commit that is your clean `HEAD` runs in place. So a new scenario can prove a fix against a base
that predates it.

## iOS

An iOS scenario imports from [`cocode-mobile.ts`](../../scripts/scenarios/cocode-mobile.ts) and passes
`IOS` where a web one passes `WEB`:

```ts
import { expect } from "e2e";

import { IOS, test } from "./cocode-mobile.ts";

test(
  "The iOS app lists a seeded thread and opens its history",
  IOS,
  async ({ cocode, app, screen }) => {
    const project = await cocode.project("demo");
    await cocode.thread({ project, title: "Earlier work", messages: ["first", "second"] });
    await cocode.open();

    const thread = screen.getByText("Earlier work", { exact: false }).first();
    await expect(thread).toBeVisible({ timeout: 120_000 });
    await thread.tap();
    await expect(screen.getByText("second fixture turn complete", { exact: false })).toBeVisible();
  },
);
```

`cocode.project` and `cocode.thread` are the same. The run fetches or builds the dev client for the
checkout's native fingerprint before it leases a device; `cocode.open()` installs it, loads it from
Metro, and pairs it with the scenario's server. `device` is
e2e's [device fixture](https://e2e.com/docs/mobile#the-device-fixture) for system actions.

The run leases an iPhone 18 Pro from the Simlock pool, so it needs `SIMLOCK_AGENT_DEVICE_URL`
and `AGENT_DEVICE_DAEMON_AUTH_TOKEN`, as `mobile:e2e` does, and a gateway on Simlock 0.7.0 or
later. A web-only run leases nothing. The device reaches this machine over the tailnet on ports
13990 (server) and 8190 (Metro); set `COCODE_SCENARIO_SERVER_PORT` and `COCODE_SCENARIO_METRO_PORT` when
another run on the machine holds them. An iOS run takes two to three minutes, most of it the
device and the first bundle. `e2e run --target web` or `--target ios` runs one side.

To run without the pool, give the run a simulator on this Mac. Make one for scenarios only, because
each run clears the app data and the whole keychain of that simulator:

```sh
xcrun simctl create "CoCode scenarios" "iPhone 18 Pro"
cd scripts && COCODE_SCENARIO_IOS_DEVICE=<udid> pnpm exec e2e run --target ios
```

The first run builds the dev client for that simulator, which can take more than ten minutes.

`scenarios:prove` works the same for an iOS scenario. Each commit gets the dev client built for
its own native code.

## Other tiers

- **Android.** Add a target with `mobile({ platform: "android", device: simlock("Pixel 9") })`
  and open the dev client with the Android form of the Expo link. Not built.
- **Live provider.** Point the default model in `start-app.ts` at a real provider's cheapest
  model. Assertions on exact reply text would not hold.

## In CI

No job runs scenarios, and none should run all of them on every pull request. e2e can select the
ones a branch touches with `e2e run --changed-since origin/main` once
[test filters](https://e2e.com/docs/filters) are configured, and `@e2e-dev/github` posts the
result as a pull request comment.

## What a scenario cannot cover

- Desktop shell behavior (menus, windows, IPC), and Android.
- Provider-specific behavior. The replay agent speaks generic ACP.
- State no command can create, such as a run stopped by a usage limit.
- Timing. Replay streaming is simulated, so a scenario cannot show a performance regression.
