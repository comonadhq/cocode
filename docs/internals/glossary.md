# Glossary

Terms whose meaning matters across CoCode. Architecture and lifecycle constraints belong in the
[overview](./overview.md), not in these definitions.

## Workspace and conversation

| Term           | Meaning                                                                                           |
| -------------- | ------------------------------------------------------------------------------------------------- |
| Environment    | One running server and the machine, credentials, workspace access, and state it owns.             |
| Client         | A web, desktop, or mobile UI connected to an environment. The desktop app can also host a server. |
| Project        | An environment-local workspace record rooted at a directory.                                      |
| Workspace root | The project's base filesystem directory on the environment.                                       |
| Worktree       | A separate Git checkout a thread can use instead of the project's main checkout.                  |
| Thread         | The durable conversation and work history for a project. It survives provider process exits.      |
| Turn           | One user-to-agent cycle, a V2 run. Provider work can end before checkpoint and diff work settles. |
| Activity       | A non-message timeline item, such as a tool action, approval, or failure.                         |
| CoCode home    | The base data directory. Runtime state normally lives under its `userdata` directory.             |

## Client surfaces

**Component sheet**: A native sheet that a client screen presents from its own state, not from a navigation route. On iOS it is the `FormSheet` component of `react-native-screens`.

**Route sheet**: A navigation route that the native stack presents as a sheet. The stack screen gives its content the sheet's bounds.

**Stand-in host**: The `cocode.localhost` name that an iOS device preview loads loopback pages under, so the webview proxy carries them to the environment's tunnel.

**Unroutable load**: A device preview load that the tunnel cannot carry. Examples are a loopback address in static HTML and secure-context use on an untrusted stand-in host. The preview offers the streamed browser.

**Focus halo**: The strictly inset dual-stroke keyboard focus indicator (`2px` solid `-2px` inset outline paired with a `3px` inset background separator, falling back to a `2px` `Highlight` outline under `forced-colors: active`) shared by themed web and desktop controls.

**Browser profile**: An isolated cookie and storage partition (`default`, `incognito`, or a user-created persistent profile) owned in `ClientSettings`, mirrored to environments in `reported-profiles.json`, and linkable per project via `ServerSettings.projectSettingsOverrides`.

**Browser extension**: A Manifest V3 extension staged, verified, and published into a runtime-owned immutable store (`Desktop` per `(environmentId, profileId)` or `ServerBrowser` per `profileId`), disallowed on `incognito` profiles and governed by `ManagedPolicyLimits.browserExtensions`.

## Orchestration

| Term                    | Meaning                                                                                                   |
| ----------------------- | --------------------------------------------------------------------------------------------------------- |
| Command                 | A request to change domain state. Accepting it does not mean its side effects have finished.              |
| Event                   | A persisted fact produced by a command.                                                                   |
| Orchestrator            | The service that serializes commands and decides their events from current state, without I/O.            |
| Projection / read model | A persisted view of current state, committed in the same transaction as the events that change it.        |
| Command receipt         | A durable record of a command's result, used to make retries idempotent.                                  |
| Outbox effect           | Side-effect intent committed with the events, such as starting a provider turn or capturing a checkpoint. |
| Effect worker           | The worker that runs outbox effects after commit and feeds their results back as commands.                |

## Event log retention

**Prune mark**: The `event-log-prune-mark` metadata row. It holds the event log head that a prune pass wrote. The next pass prunes through it when it is a day old.

**Pruned-through boundary**: The `event-log-pruned-through` metadata row. The event log can miss events at or below it, so a resume from a lower cursor loads a snapshot.

**Capture floor**: The shared-context capture cursor minus 1. No prune pass deletes an event above it, so capture never misses an event.

**Projection replay oracle**: The test-only `ProjectionReplay` service. It rebuilds projections from an unpruned event log. Production never rebuilds from the log.

## Providers and checkpoints

| Term                | Meaning                                                                                                      |
| ------------------- | ------------------------------------------------------------------------------------------------------------ |
| Provider            | The agent runtime CoCode controls, such as Codex or Claude Code.                                             |
| Driver              | The integration for a provider kind.                                                                         |
| Provider instance   | One configured provider, with its own settings and lifecycle. Multiple instances can use the same driver.    |
| Text generation     | App-owned one-shot writing, such as thread titles, commit messages, and transcript cleanup.                  |
| Text generator      | A model API used only for text generation. Its id fills a model selection; agent surfaces never list it.     |
| Adapter             | The boundary translating a provider's native protocol into CoCode operations and events.                     |
| Session             | The provider runtime attached to a thread. A session can be stopped and resumed without deleting the thread. |
| Runtime mode        | The thread's permission policy. See [permission modes](../user/permission-modes.md).                         |
| Interaction mode    | How the agent approaches the task, such as planning. Separate from permission policy.                        |
| Checkpoint          | A saved workspace state used for diffs and restore, stored as a hidden Git ref.                              |
| Checkpoint baseline | The workspace state captured before the work being compared.                                                 |
| Turn diff           | The workspace changes attributed to one turn.                                                                |

## Pull requests

| Term                 | Meaning                                                                                                                                                                                  |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Pull request link    | A persisted thread association identified by host, repository, and number. Links can cross projects within an environment and carry a server-maintained snapshot.                        |
| Pull request sync    | The worker that refreshes each distinct linked review once per cadence and discovers native stack layers. Explicit refreshes and failed stack reads trigger another read.                |
| Current pull request | The link used by single-review controls and older clients. Open work takes precedence; a completed single chain points at its top layer. Unrelated terminal links use the latest update. |

## Issues

**Issue binding**: A tracker, host and scope whose issues are a project's own. The project may write to it, and the first one is the default for new issues.

**Explicit issue scope**: The scope an agent names in `create_issue` to file in a binding other than the project's default one.

## Composer context

| Term                 | Meaning                                                                                                                                 |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Context record       | The typed payload behind a composer chip, keyed by `contextId` in `message.context.records`. It never holds bytes.                      |
| Context reference    | One occurrence of a record in message text: `[label](cocode-context://v1/<kind>/<contextId>)`. Several references can share one record. |
| Attachment binding   | The link from an image or file record to its server-owned attachment. Its attachment ID can change without changing `contextId`.        |
| Attachment inventory | The ordered image records shown as thumbnails above the prose, including images with no inline references.                              |

See [composer context references](./composer-context-references.md) for the contract and lifecycle.

## Attachments of a thread

**Thread attachment**: A file or picture that a record of a thread holds or shows. A record is a message or a turn item.

**Attachment key**: The identity of a thread attachment inside its thread. Its prefix says where the bytes are: `attachment:` a stored file, `tool-image:` a tool row, `saved-screenshot:` the browser artifacts folder, `shown-image:` the user's disk.

**Attachment count**: The number of thread attachments of one record, stored in a column beside the payload. The list and the delete find records by it and do not read payloads.

**Holder**: A thread whose records name a stored file. The file goes with its last holder.

## Questionnaires

**Questionnaire**: A structured set of questions that a caller waits for the user to answer.

**Questionnaire option**: A selectable answer with a server-assigned identity, a label, and an optional explanation.

**Text question round**: Numbered questions and lettered options parsed from an assistant message for a text reply.

## Agent skills

**Agent skills configuration**: The repository's selected tracker, triage vocabulary, and domain-document routes for engineering skills.

**Triage role**: An issue's preparation or implementation category, represented by a configured tracker label.

**Decision map**: A tracker issue that groups questions that must be resolved before execution can begin.

## Shared context

**Shared project**: An account-owned work identity that connects explicitly confirmed environment-local projects.

**Topic**: A line of work inside a shared project, such as one thread's branch. _Avoid_: Task, ticket. _Code_: `workScope`.

**Shared context binding**: The exact account grant that authorizes one environment to access shared context.
The binding includes a generation that separates revoked access from later access.

**Source unit**: An identifiable range of captured or selected source content, with its origin, revision, import generation, and coverage.

**Memory record**: A retained claim with supporting source units and an explicit personal, shared-project, or work scope.

**User correction**: An authorized user statement that supersedes a memory claim within its declared scope.
Clients create one with "Add memory" or "Correct" and label it "Your memory".

**Accepted plan**: The current goals and planned work that an authorized user accepted at an exact proposal revision.

**Working snapshot**: A derived account, shared-project, and work view that identifies the source revisions it covers.

**Import preview**: The immutable reviewed view of discovered source artifacts, their selected roots, revisions, ranges, and proposed targets.

**Shared brief**: Bounded historical context selected for an eligible destination turn, with source references and coverage outcomes.

**Day dream**: An explicitly enabled routine that consolidates eligible shared sources into checked memories, progress, snapshots, or proposals.

**Day dream pass**: One nightly or Run now request of day dream over the captures published in the 7 days before it started.
It works through them in day dream batches, newest first, and ends as done, stopped, or cancelled.

**Day dream batch**: A day dream run that carries a pass id and at most 32 selected inputs.
It is not an `EnvironmentBatch`, which is the payload of one publication.

**Publication claim**: Temporary shared authority that permits one eligible environment to submit a routine result at its current generation.

**Publication receipt**: The durable result that binds one logical publication to its effects and per-input outcomes.

**Sync state**: What a page shows for one environment from the data that it has, such as in sync, behind, or unknown.

**Archive usage**: The bytes that the account archive keeps, against its storage limit.

## Release delivery

**CLI archive**: The file that installs the `cocode` command on one platform. A release publishes one each for macOS arm64, Linux x64 and Linux arm64.

**Release upload**: The project source artifact sent to the hosted client build after deployment exclusions.

**Action pin**: A remote `uses:` ref in `.github` that names a 40-character commit followed by a `# <tag>` comment. CI Lint fails any other remote ref.

**Desktop launch check**: The CI step that opens the built desktop app against the old-state fixture and waits for the seeded thread. PR CI runs it for launch-path changes, and the release run keeps it off.

**CLI executable**: The single-file `cocode` program that a release builds with Node's single-executable support. Its bundle can import only built-in modules. It loads each package outside the bundle from disk with `require`.

## CoCode Connect

**Relay**: The hosted CoCode Connect service that authenticates clients and environments and routes connections between them.

**Relay isolate**: One running instance of the relay Worker. It serves many requests and Cloudflare can replace it at any time.

**Peer link**: A link that lets one CoCode environment call another environment's MCP tools. Its session renews while the link is used.

**Connect device approval**: An environment setting that makes a new CoCode Connect device key wait until a client with `access:write` approves it.

**Trusted device**: A CoCode Connect device key that the environment lets in without asking. It stays trusted until someone revokes it.

**Profile page**: The Settings page where a signed-in person sees and manages their CoCode Connect account. _Avoid_: Account page, CoCode Account. A **Browser profile** is a different thing.

**Registered environment**: An environment that is linked to a CoCode Connect account. _Avoid_: Server, machine.

**Phone registration**: The relay record that lets one phone get alerts. It gives no access. A **Trusted device** is a different thing. _Avoid_: Mobile client, device.

**Verification code**: The eight-character code from a device key's DPoP thumbprint that a waiting device and its approver both show.

**Waiting credential**: The 10-minute CoCode Connect credential that an untrusted device gets while it waits for approval. The device spends it again on each try and mints a new one only after it expires or the host refuses it.

## Managed policy

**Managed policy**: A machine-wide JSON file or macOS configuration profile that an administrator deploys. The server reads it once at startup and enforces it for every client. The desktop app also reads it.

**Policy summary**: What clients get about the managed policy in the server config: the organization, the support URL, the locked setting paths and the limits. It holds no setting values.

**Locked setting**: A server setting that the policy fixes. Reads show the policy value. Writes that change it fail, and the user's own stored value stays in the settings file.

**Runtime-mode ceiling**: The broadest runtime mode that `limits.maxRuntimeMode` allows. No thread, turn, MCP caller or scheduled task runs in a broader mode, and clients disable the modes above it.

**Policy fingerprint**: The first 12 hex digits of the SHA-256 of the decoded policy JSON. `cocode policy show` uses it to tell whether the running server loaded the installed policy.

**Managed reason**: The sentence a client shows on a control that the managed policy locks or turns off, such as "Managed by Example Corp."

## Upstream sync

**Selected snapshot**: The renamed upstream tree of one sync round, with skipped commits reverted and fork-owned paths left out. It is the incoming side of the three-way merge.

**Upstream mirror repository**: The private `comonadhq/cocode-upstream` repository that fetches `https://github.com/pingdotgg/t3code`, runs the rename script, and stores `upstream/main` and `upstream-cocode`.

**Upstream credit block**: The single `<!-- upstream-credit -->` section in `README.md` permitted by `scripts/cocode-rename-check.mjs` to name the upstream origin and legacy migration paths.
