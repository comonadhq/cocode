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

## Composer context

| Term                 | Meaning                                                                                                                                 |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Context record       | The typed payload behind a composer chip, keyed by `contextId` in `message.context.records`. It never holds bytes.                      |
| Context reference    | One occurrence of a record in message text: `[label](cocode-context://v1/<kind>/<contextId>)`. Several references can share one record. |
| Attachment binding   | The link from an image or file record to its server-owned attachment. Its attachment ID can change without changing `contextId`.        |
| Attachment inventory | The ordered image records shown as thumbnails above the prose, including images with no inline references.                              |

See [composer context references](./composer-context-references.md) for the contract and lifecycle.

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

**Release upload**: The project source artifact sent to the hosted client build after deployment exclusions.

**CLI executable**: The single-file `cocode` program that a release builds with Node's single-executable support. Its bundle can import only built-in modules. It loads each package outside the bundle from disk with `require`.

## CoCode Connect

**Relay**: The hosted CoCode Connect service that authenticates clients and environments and routes connections between them.

**Relay isolate**: One running instance of the relay Worker. It serves many requests and Cloudflare can replace it at any time.

**Peer link**: A link that lets one CoCode environment call another environment's MCP tools. Its session renews while the link is used.

## Upstream sync

**Selected snapshot**: The renamed upstream tree of one sync round, with skipped commits reverted and fork-owned paths left out. It is the incoming side of the three-way merge.
