# Context in portable handoffs

CoCode transfers conversation context when you switch providers, continue through a portable
restart, or use a fork that the provider cannot resume itself.

Short conversations transfer intact. For longer conversations, CoCode favors recent requests and
answers, the original request, and relevant activity such as command outcomes. Selected messages
keep their full text, order, and user or assistant role, including partial work from failed or
interrupted turns. Your new request stays separate and is never shortened to make history fit.

Codex receives historical messages directly when its installed version supports that operation.
Other providers receive the same selection as attributed conversation context. A handoff does not
copy the outgoing provider's reasoning, tool-call state, or attachments.

The handoff includes references to omitted history. The agent can use CoCode's thread-reading tool
to retrieve saved messages and activity, including the remainder of a long item. For an important
constraint, you can still repeat it in your next message. A handoff is a budgeted selection, not an
agent-written summary.

## Context limits

A handoff must leave room for existing provider context, your request and attachments, instructions,
tools, and subsequent work. If the target conversation has no room for the handoff, CoCode starts
a fresh provider conversation with a bounded selection of saved history and sends your request
automatically. You do not need to compact manually. If the request and attachments leave too little
room even in a fresh conversation, shorten the request or select a larger-context model. CoCode
never shortens your request to make it fit.

Recovery leaves running background work intact. Let it finish or stop it before retrying the handoff.

Server operators can set `COCODE_CONTEXT_HANDOFF_TOKEN_CAP` to change the initial history allowance
(default 16,000; clamped to 1,024–64,000). This is an upper bound, not a provider context-window
guarantee. Text accounting conservatively charges one token per UTF-8 byte, including attribution
and JSON escaping. Imported history has a separate 64,000-byte ceiling; your current input and
attachment payloads do not consume that ceiling.

CoCode uses available capacity information for your selected model and options, together with
provider context telemetry. Starting a fresh provider conversation clears prior usage, while keeping
known model capacity. Changing models or context-window options discards stale usage and compaction
thresholds.

When no capacity information is available, CoCode assumes a 128,000-token window. It reserves at
least 16,000 tokens, or a quarter of the window when larger, for instructions, tools, and subsequent
work. Images reserve an estimated 8,192 tokens each, independent of their file size; other
attachments reserve 4,096 each for their references. Existing context is estimated from saved
activity when usage telemetry is unavailable. Known smaller windows still constrain the handoff.
These are fallback estimates, not exact token counts. Image resolution, custom models, and hidden
native context can differ, so the provider may still reject an input.

## Shared context across machines

Open **Settings → Shared context** and sign in to your CoCode account.
Choose your archive limit.
Link each local project to a shared project.
Eligible providers receive a bounded brief when you start an ordinary turn in a linked project.
The brief includes current memories, accepted plans, and relevant work with source references.
Each machine uses its own checkout and provider credentials.
Use **Choose work scope** in the linked project's account controls to select a saved task.
Clear that choice to use exact branch matching again.
Missing or ambiguous branch matches keep the brief at project scope.

Capture starts when you enable it.
To bring in older memories, plans, or projects, approve a provider folder and review an import preview.
Select the exact artifacts and ranges before you approve the import.
Imports preserve the reviewed file version if the live file changes.

Detected credentials appear as masks. Detection cannot identify every secret.
Known provider instructions and retrieved memory copies cannot become independent evidence.

You can correct memories, inspect proposals, accept plans, and delete shared history from account controls.
These controls work while your environments are offline.
Returning environments reconcile current controls before they use shared context.
A disconnected environment can show a stale cached brief.
Guest-shared threads and webhook tasks require a separate sharing opt-in.

Pause capture to stop new history uploads. Disable day dream to stop unattended consolidation.
Day dream requires a qualified model and preserves a result for each selected input.
An unavailable model leaves the run pending.
Briefs use saved records and recent evidence without a model call.

Unlinking a project stops its shared-context delivery.
Archiving a local thread or deleting a local thread or project keeps its cloud history.
Use **Delete shared history** to remove cloud source history and dependent records.
Forgetting a memory also suppresses its supporting evidence until you reverse that choice.
Content already sent to a provider remains in that provider conversation.
