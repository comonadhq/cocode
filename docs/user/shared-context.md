# Shared context

Shared context carries selected memories, accepted plans, and recent work across your linked devices and agent providers without copying whole transcripts into every prompt.

## Prerequisites

- Sign in to your CoCode account in **Settings → Sharing & access** and link each host machine you want to participate ([Remote access](./remote-access.md)).
- Shared context is opt-in. Existing thread history and provider memory files stay untouched until you enable capture or run an explicit import.

## Reuse a lesson in another thread

1. In an agent reply, choose **Remember for this project**. On web or desktop, you can select the useful sentence first.
2. If the folder has no link, choose or create a shared project and approve the link. Capture stays off for a new link.
3. Check the destination and edit the text. Include the file name, command, or subject that a future request will mention. Choose **Save memory**.

CoCode shares the approved text across the linked project. You can keep the rest of the conversation private with capture off.
For example, save "Run the integration suite with pnpm test:integration" in Claude Code. Ask Codex to check the integration suite in a new thread.

Updated servers match words and paths locally. They send up to three matching project memories without an extra model call.
Older servers can send saved memories without checking relevance. A different phrase can miss a match.

In the destination thread, open thread details (on mobile, thread settings → **Shared context**) and choose **Check memories sent** to inspect the latest turn. A receipt shows what CoCode sent. The agent can still make a different choice.
An older server may have no receipt. To stop future sends, turn off **Brief delivery**.

In **Settings → Shared context → Overview and memories**, review pending agent suggestions, or choose **Change** or **Delete** for your memory.
Deleting the chat keeps the saved memory. Changes apply after each environment syncs. A provider can retain text it already received.

## Terms

| Term               | Meaning                                                                   |
| ------------------ | ------------------------------------------------------------------------- |
| **Shared context** | Selected memories and plans that your agents can read across devices.     |
| **Day dream**      | A scheduled pass that turns recent captures into memory suggestions.      |
| **Topic**          | A line of work inside a project, such as one thread's branch.             |
| **Memory**         | A fact your agents read. Day dream suggests it, or you write it.          |
| **Your memory**    | A memory you wrote. It wins over suggestions.                             |
| **Suggestion**     | A Day dream result that waits for your review.                            |
| **Capture**        | Saving a linked project's thread history to your account archive.         |
| **Brief delivery** | Threads and tasks that get a shared context brief at the start of a turn. |

## Settings overview

Open **Settings → Shared context** (or jump to any section from Settings search or the Command Palette). The page is organized into three views:

- **Overview and memories** — Account status, archive usage, items waiting for your review, and your memories, plans, and Topics.
- **Sources and Day dream** — Shared projects and their linked local folders, native provider imports, and the **Day dream** schedule and **Run now** control.
- **Devices and sync** — Linked environments and their sync freshness, brief delivery destinations, and deletion and suppression history.

## Projects, links, and Topics

- **Create and link a shared project**: Under **Sources and Day dream → Projects** (or inside a project's **Settings → General → Shared context**), create a shared project and link one or more local project folders across your environments.
- **Rename a shared project**: Renaming updates the shared project's display name across devices without disturbing existing links or memories.
- **Choose a Topic**: Select an active **Topic** on a linked project to attach one line of work (such as a branch) to briefs for that project.
- **Unlink a local project**: Unlinking stops new capture and shared-project briefs for that local folder. Memories from this project stay. Delete them under **Devices and sync → History**.

## Per-thread controls and guest links

You can control shared context per thread from thread details (desktop/web) or thread settings → **Shared context** (mobile):

- **Save this thread to shared context (Capture)**: Turns capture on or off for this single thread independently of **Brief delivery**. Pausing stops new uploads right away; new messages stay out of shared context once your devices sync. Saved history stays until you delete it. You can also view paused threads (including deleted threads) and turn capture back on under **Settings → Shared context → Devices and sync → History**. Capture saves text only. It leaves out pictures and other encoded files that it recognizes, such as screenshots.
- **Inherited pause**: If account capture or the project's link capture is paused, re-enabling capture on one thread updates only that thread's policy; actual capture resumes only when the account and project link are also capturing.
- **Brief delivery**: Enables or disables automatic briefs for this thread without changing whether its history is captured.
- **Guest links**: When a thread has an active [guest link](./remote-access.md#guest-links), guests in this shared thread get no personal memories, and automatic briefs stay off unless you explicitly opt in for that thread.

## Day dream and imports

- **Day dream**: Turn on **Day dream** under **Sources and Day dream** to consolidate captures published in the last 7 days into memory suggestions and Topic snapshots nightly in your chosen time zone, or start an immediate pass with **Run now**. Day dream runs on an eligible linked environment using that environment's [text generation model](./text-generation.md) inside an empty temporary workspace.
- **Add or correct memories directly**: Choose **Add memory** or **Correct** under **Overview and memories** to save **Your memory**. Your memories override Day dream suggestions in the same scope.
- **Triage queues in batches**: On web, desktop, and mobile, select loaded review items, proposals, requests, or memories under **Overview and memories** to accept, dismiss, reject, or forget them together in one review step. On mobile, swipe right on a review item to accept it or swipe left to dismiss or reject it. Pending destructive requests (deleting history or forgetting memories) still require individual preview confirmation before approval.
- **Memorise open issues**: Open any tracked issue (GitHub, GitLab, Linear, or Jira) and choose **Memorise** to extract editable memory drafts from the issue history and same-project linked threads using your environment's [text generation model](./text-generation.md). Jira Service Management internal notes stay excluded unless you turn them on in the review dialog. Unlinked local projects default to saving once to a chosen destination, with an opt-in option to link the project.
- **Import existing provider files**: Under **Sources and Day dream → Imports**, scan a linked environment's provider memory or plan files, review the immutable preview, and approve only the items you want to import. The preview and the upload show `[encoded-file-removed]` in place of a picture.

## Deleting local threads or projects

Archiving or deleting a thread or local project never deletes saved shared context automatically:

- CoCode checks whether your account archive retains shared history for that thread or project and discloses the result in the confirmation or undo notice.
- If shared history cannot be verified (for example, while offline or without permission), CoCode lets your local action continue and displays a neutral reminder that shared context is managed separately.
- To remove retained shared history permanently, open the separate confirmed deletion flow (or **Settings → Shared context → Devices and sync → History**), review the preview, and confirm.

## Devices, sync, and archive limits

- **Local copies and isolation**: Each linked environment keeps a local copy of your account's shared context so briefs stay fast, while agents on that environment read only your personal memories and the shared projects linked on that environment.
- **Sync status**: **Devices and sync → Environments** shows each environment's last received sync time, and **Check** verifies live local status and whether an excluded thread has confirmed local capture stopped.
- **Archive limits**: **Overview and memories** shows current archive usage against your account limit. Reaching the limit holds new uploads until you free space—CoCode never discards retained history automatically.
