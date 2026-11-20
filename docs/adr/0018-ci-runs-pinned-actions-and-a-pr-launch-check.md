# 0018. CI runs pinned actions and opens the desktop app before merge

Status: Accepted
Date: 2026-11-20

38 remote `uses:` refs in `.github` named a tag or a branch. A moved tag runs new third-party code, also in the `pull_request_target` workflows that hold repository secrets. A change that hid the threads of a user who upgrades failed only in a release. The release launch check is off, because the packaged app reports to Sentry.

### D1. Every remote action ref is a commit with its version comment, and Lint keeps it so

Each remote `uses:` ref under `.github/workflows` and `.github/actions` names the 40-character commit that its tag gave on 2026-11-20, followed by `# <tag>`. `dtolnay/rust-toolchain` names its `master` head with `toolchain: stable`. Each `stable` branch commit leaves every branch at the next rebuild, so the two release pins that named one moved to the same `master` commit. The CI Lint job runs the pin check. [Pin check](../../scripts/action-pins-check.mjs) · [CI workflow](../../.github/workflows/ci.yml)

We rejected the repository setting `sha_pinning_required` alone. It fails only when a workflow runs, so a tag ref in `release.yml` fails at release time.

[criterion:CI-ACTION-PINS] The pin check reports each remote `uses:` ref that is not a 40-character commit with a version comment. It reads no other key.

[criterion:CI-PINS-LINT] The CI Lint job fails a change that adds a tag ref.

#### Formal claim

`CiCheckJob` passes a change only when `CiPinCheck` holds for its refs. Then `CiMainPinned` and `CiMainRunsOnlyCommits` hold in every reachable state: main names only commit refs, and each run that reads main's workflows executes only commit refs. With `CiPinCheck(ciChange.refs)` replaced by `TRUE`, a tag ref merges and `CiMainPinned` fails. [CiPinsAndLaunch.tla](../../.astack/models/CiPinsAndLaunch.tla) · [CiPinsAndLaunch.cfg](../../.astack/models/CiPinsAndLaunch.cfg)

#### Category composition

The `findUnpinnedUses` arrow maps a list of workflow files to the list of unpinned refs, each with its path and line. Equality compares that list. The Lint job requires the empty list. The `decide` arrow reads only changed paths, so it does not change this result.

The follow-up change proof links eight code arrows. ADR 0017 gives `tightestPruneLimit`, and ADR 0018 gives `findUnpinnedUses`. ADR 0004 D35 gives `projectScope`, and ADR 0019 gives `toServer`. ADR 0020 gives `approveConnectDevice` for `approve` and `exchangeBootstrap` for `check`. ADR 0021 gives `fromDocument` for `decide` and `managedCapabilityDenial` for `offer`. Each arrow belongs to one record, and no arrow composes with an arrow of another record.

#### Implementation correspondence

`CiPinCheck` maps to an empty result from `findUnpinnedUses`. `CiCheckJob` maps to the Check job, which requires the Lint job to pass. `CiMerge` maps to a merge to main. `CiRunMain` maps to the release, schedule, `workflow_run` and `pull_request_target` runs, which read main's workflows.

#### Verification

On main the check exited 1 and listed the 38 refs. After the pins it exits 0. A one-off script resolved each added pin from its tag or branch through the GitHub API, and all 40 matched. The compare API reported the old release commit as diverged from `master` and the new one as identical.

The parser test covers a tag ref, a commit without a comment, a 39-character ref, a pinned ref, a local action and a `statuses:` key. The Lint test runs the Lint job's command on a fixture with a tag ref and expects exit 1. [Pin tests](../../scripts/action-pins-check.test.mjs) · [Controls](../../.astack/integration-controls.json)

The combined follow-up model `.astack/models/FollowupsR7.tla`, with `.astack/models/FollowupsR7.cfg`, holds this record's model as one branch. Its controls link through `.astack/integration-controls.json`.

### D2. A launch-path change opens the seeded thread in the built desktop app before merge

`decide` returns `desktop_launch` for the startup, migration, settlement and sidebar paths, outside test files, and for every full run. A launch-path change also builds. The Build job installs Xvfb and runs the smoke script on the built `apps/desktop` directory against the old-state fixture. [Job selection](../../.github/scripts/ci-changes.cjs) · [Smoke script](../../scripts/smoke-desktop-app.ts)

The script maps `*.sentry.io` to `NOTFOUND`, so a CI launch sends no session to the desktop Sentry project. The Check job counts `desktop_launch` as a Build gate. The release launch check stays off. We rejected a change that turns it on now. It adds macOS minutes to each release and needs its own owner call.

[criterion:CI-DESKTOP-LAUNCH-PATHS] `decide` returns `desktop_launch` for each class of launch path and not for their tests or other paths, and a launch-only change builds.

[criterion:CI-LAUNCH-GATE] The Check job fails a run when the Build job skips and `desktop_launch` is true.

#### Formal claim

`CiBuildJob` sets `ciLaunchRan` when the change touches a launch path, and a hidden thread fails the build. `CiLaunchGuarded` holds: a passing check on a launch-path change implies that the launch ran. With `ciLaunchRan' = CiDesktopLaunch(ciChange.paths)` replaced by `ciLaunchRan' = FALSE`, `CiLaunchGuarded` fails. The `desktop_launch` term in `CiGatesOff` is defense in depth. Without it the model still passes, because a launch path also sets the build output.

#### Category composition

The `decide` arrow maps the changed paths, the workspace packages and the full flag to the job outputs. Equality compares the output record. In every output, `desktop_launch` implies `build`. The `findUnpinnedUses` arrow returns the empty list for the launch step's upload ref too.

#### Implementation correspondence

`CiDesktopLaunch` maps to the `DESKTOP_LAUNCH` list in `decide`. `CiBuildOutput` maps to the `build` output. `CiBuildJob` maps to the Build step that opens the seeded thread, whose `if` reads `needs.changes.outputs.desktop_launch`. `CiGatesOff` maps to the `$renamed` gates in the Check job. The Sentry host block has no model state.

#### Verification

The `decide` test failed on main because `desktop_launch` was undefined, and it passes now. The gate test runs the Check job's jq program. On main it exited 0 for a skipped Build with `desktop_launch` true, and now it exits 1.

An Electron 44 probe used the smoke script's switches. It got `net::ERR_NAME_NOT_RESOLVED` for the DSN host from the main process and the renderer, while Node resolved the same host. The first Linux launch under Xvfb is the PR's own CI run. [Job selection tests](../../scripts/check-changed.test.ts) · [Controls](../../.astack/integration-controls.json)
