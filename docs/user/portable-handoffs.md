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

Shared context keeps selected memories and plans in a private account archive, so agents on each of your machines can start from them.
Open **Settings → Shared context** on web, desktop, or mobile, and sign in to your CoCode account.
Turn on shared context and choose your archive limit.
**Archive usage** shows how much your archive keeps against that limit, such as "12.5 MB of 500 MB used".
Capture, imports, and day dream each need their own approval.

Create a shared project under **Shared projects**, then use **Link project** for each local project you want to share.
A shared project stays until you use **Delete project history**, which removes it and unlinks its checkouts. You cannot rename it yet.
Capture uploads conversation and tool output from linked checkouts to your private archive.
It masks credentials that it detects, but it can miss some secrets.
It starts when you turn it on for a linked checkout. You can pause it for one checkout or for the whole account.
Pausing stops new history uploads and keeps existing history.
Eligible providers receive a bounded brief when you start an ordinary turn in a linked project.
The brief includes current memories, accepted plans, and relevant work with source references.
Each machine uses its own checkout and provider credentials.
Each environment keeps a local copy of all shared context in your account. Agents there read only the projects that you link on that environment.
Use **Choose task** on a linked checkout to pick a saved task.
Clear the task to match by branch again.
Missing or ambiguous branch matches keep the brief at project scope.

Ordinary threads in a linked project receive the brief unless you turn sharing off for them.
Scheduled task runs and guest-shared threads receive it only after you turn sharing on.
Use **Add destination** under **Where context goes** to search your threads and scheduled tasks, or use the switch in a scheduled task's editor.

Use **Add memory** under **Memories and plans** to write a memory yourself.
It shows as **Your memory** and takes priority over generated suggestions in its scope.
Uncertain, imported, and disputed memories and plan changes wait under **To review**. There, accept a suggestion, keep the current memory, or dismiss it.
Accepting a plan proposal makes it the plan that agents in linked checkouts see.

Agents and day dream can request changes to your account.
Each request waits under **Needs your review** until you approve or reject it.
A request to delete, forget, decide a plan, or resolve a suggestion needs a fresh preview before you can approve it.
The page shows when it last checked your account. Refresh it to see changes made on another device.

To bring in older memories, plans, or projects, approve a provider folder under **Imports** and review an import preview.
Select the exact files and entry ranges before you approve the import.
Imports preserve the reviewed file version if the live file changes.
Imported memories and plans stay suggestions until you review them.

Detected credentials appear as masks. Detection cannot identify every secret.
Known provider instructions and retrieved memory copies cannot become independent evidence.

Account controls work while your environments are offline.
An action on one environment, such as checking its uploads, needs that environment connected with settings access.
Returning environments reconcile current controls before they use shared context.
A disconnected environment can show a stale cached brief.
**Environments** shows the account link of each environment and when it last received changes from your account, such as "Received 4 min ago".
When an environment has no new work, it asks your account for changes less often, about every 5 minutes.
So a change can take a few minutes to show on another machine that runs no turn. A new turn in a linked project gets the latest changes first.

At its scheduled time, day dream turns captured work into memories, progress, work snapshots, and plan proposals.
Memories with clear support from your messages or repository files publish directly, and so do progress and work snapshots.
Uncertain, imported, and disputed memories and plan changes wait under **To review**.
Turn day dream on to start unattended consolidation. Turn it off to stop it.

Each environment runs day dream with its default text generation model, set in **Settings → Threads → Text generation model**.
Project overrides do not apply. The mobile app has no model picker, so change the model on web or desktop.
When that model cannot run, day dream uses the same fallback as thread titles.
The model starts in an empty temporary folder, not in your checkout. A coding agent such as Codex keeps the read-only command access that it has for thread titles.
Press **Check models** to see the model that each environment uses, or why it has none.
The check runs only when you press it. It skips an environment that this device is not connected to, or is connected to without settings access, and says why.

Day dream works in passes. A pass starts at the daily time, or when you press **Run now**.
While a pass runs, you see "Day dream is running" in place of **Run now**. A new Run now request joins that pass.
If you turn day dream on after its daily time today, the first pass starts at that time tomorrow.
This also applies when you set a new daily time that is earlier than the current time.

A pass works through your captures from the last 7 days, newest first.
It sends them to the model in batches. Batches start at least 60 seconds apart, and at most 60 batches start in 24 hours.
Day dream skips a capture that is larger than 64 KB and does not try it again.
A pass waits until an online environment with a ready model and a linked project picks it up. Until then, **Day dream** shows when the pass was due.

**Settings → Shared context** shows one row for each pass, such as "12 of 40 processed".
While a pass waits for its next batch, its row shows **Queued**.
The next batch waits for an online environment with a ready model, or for the batch pace. When the pace holds it, the row shows when the next batch starts.

Day dream keeps a result for each selected input. Press **Input outcomes** on a pass to see its batches.
Briefs use saved records and recent evidence without a model call.

Unlinking a project stops its capture and brief delivery. Its history stays until you delete it.
Use **Link project** to link it again, then turn its capture back on.
Archiving a local thread or deleting a local thread or project keeps its cloud history.
**Delete project history** on a shared project removes its source history and records.
**Delete account archive** under **History and deletion** removes all source history and records.
Capture, project links and sharing stay as they are, so new work uploads again. Pause capture and unlink projects to stop it.
**Delete** on a record removes that record and the captured copies of it that agents received. Its evidence stays in the archive.
Each deletion shows a preview of what it removes before you confirm.
**Forget** on a memory excludes the memory and its evidence from automatic use in briefs and day dream.
Undo that under **History and deletion**.
Content already sent to a provider remains in that provider conversation.

### Fix sync problems

Press **Check** on an environment under **Environments** to see its uploads, its held data, and if it can reach your account.
After a Check, the environment can show **Sync held** or **Cannot reach your CoCode account** with the time of that Check.
**Sync held** comes with one of the states below.

- **Uploads paused at the limit**: the archive reached its limit. New work waits on your environments. CoCode removes nothing. Press **Change limit**, or delete history.
- **Needs relink**: link the environment to your account again before it can share new work. Link it in CoCode Connect with **Settings → Sharing & access** in its desktop app, or `cocode connect link` on a command-line host. Then press **Check**. Unlink its projects if you want capture to stop instead.
- **Revoked**: the environment no longer shares with your account. Link it again in CoCode Connect to share from it.
- **Local data held**: the environment keeps shared data that it did not send, for example after a relink or an account switch. Link it again first if it needs a relink, then press **Clear held data**. Clearing discards the uploads that the environment did not send. Your cloud history stays.
- **Sharing paused**: CoCode Connect checks your account data. Sharing resumes on its own after the check.
- **Linked to another account**: the environment shares its new work with a different CoCode account. Link it to this account in CoCode Connect to share from it here.
- **Holds another account's data**: open shared context for that account to clear the data.
- **Cannot reach your CoCode account**: changes wait on the environment until it reaches your account again.
- **Update CoCode on** an environment: that environment runs an older CoCode version, which cannot run day dream. Update it.
