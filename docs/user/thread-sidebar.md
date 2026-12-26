# Working with threads

Use a separate thread for each task. Choose **New worktree** when a task needs its own Git branch and working directory; threads sharing a checkout share its branch, so CoCode blocks branch switches while one is running.

## Start a thread

- **Web and desktop**: **New thread** opens the project picker when you have multiple open projects (unless the sidebar is filtered to one project). `Shift`-click to start in the current project. To reuse an existing worktree, choose **New thread in this worktree** from the branch toolbar.
- **Mobile**: **New thread** uses the current, filtered, or last-opened project. Disable **Settings → General → Use last project** to pick every time.
- **Defaults**: New threads inherit your last model and mode unless the project sets its own model default.

### Start without a project

Threads don't require a project. Pick **No project** (or press `mod+alt+n` on web/desktop) to start a scratch thread in `~/.cocode/scratch/<date>-<slug>-<id>`.

- Deleting a scratch thread leaves its folder on disk.
- Git branch, worktree, and diff controls are hidden (and scratch threads are unavailable if your CoCode data directory itself is inside a Git repo).
- Choose **Turn into project** from the thread menu to promote the folder into a real project in place, then **Initialize Git** if needed.

### Move a thread or repair its workspace

Finish or stop the current work. Choose **Move to project…** from the thread menu, then pick a project on the same machine or **No project**. CoCode keeps the conversation and leaves the files in their current folder.

On web and desktop, drag one thread over **Projects** in the sidebar. Drop it on a project folder on the same machine. Check the destination and select **Move thread** to confirm.

If CoCode reports a missing workspace, choose **Choose folder** to select a folder for this thread. **Change project folder** changes the folder for all threads that use the project root. If you restore the original folder, select **Check again**.

### Start in the background and multi-model runs

- **Background start** (web/desktop): Press `Cmd+Enter` (macOS) or `Ctrl+Enter` (Linux) in a new thread to submit it and immediately open another draft with the same workspace mode and base branch.
- **Next-thread send** (web/desktop): The same shortcut works in an idle thread. It sends the message and opens the next thread in the list. After the last thread, it opens a new thread. If your send shortcut already needs `Cmd/Ctrl+Enter`, add `Shift`.
- **Same prompt, multiple models** (web/desktop, Git projects): `Shift`-click models in a new thread's model picker to select several. Sending starts a separate thread and worktree for each model.

## Sidebar layout and organization

- **Resize or hide** (web/desktop): Drag the sidebar's right edge past its minimum width to hide it; hover the left window edge and click or drag the handle to bring it back.
- **Drop files onto a thread** (web/desktop): Drag files from your computer onto any thread row to open it and attach them to its composer.
- **Pin and reorder**: Pin a thread from its menu (on web and desktop, also from the pin button that appears when you hover or focus its card), or drag threads between **Pinned**, **Active**, and **Settled** (or drag out of **Snoozed** to wake). On mobile, use **Arrange threads** or **Move up / Move down** in the thread menu. Custom order syncs across devices (requires an up-to-date server).
- **Undo** (web/desktop): Unpinning, settling, snoozing, archiving, or discarding a draft shows a 5-second **Undo** toast (`mod+z`).
- **Titles**: Choose **Regenerate title** from a thread's menu, or customize title style in **Settings → Threads → Text generation → Thread title instructions** (global or per-project).

### Working section

Enabled by default (**Settings → General → Working section**, per device). Unpinned threads that are actively running—or waiting on subagents, watched PRs, or monitors—collapse into a **Working** section below Active, and return to the top of Active when they finish, fail, or need input.

A thread can show **Input** when a background task needs you to act outside CoCode.
For example, open the sign-in link in the thread. The agent resumes when the task finishes.

On web and desktop, drag a thread in **Active** to change its position. Threads in a group stay in **Active** or **Pinned** while they run.

### Group related threads

Turn on **Settings → Labs → Thread groups** on each machine you want to include. Groups can span projects and machines. Turning the setting off hides that machine’s groups and prevents group changes. Turn it back on to see the same memberships.

On web or desktop, select one or more threads in the sidebar. Open the selection menu. For one thread, open **Organize** if it appears. Choose **Add to group** or **Move to group**. Choose an existing group or enter a new name. Use **Remove from group** for one thread or **Ungroup threads** from the group menu for all members.

Use **New thread in group** to start a separate draft. A fork or a thread that your agent starts joins its parent’s group. If the parent has no group, CoCode creates one for both threads. Side chats and subagents stay separate. Agents can also read and change groups.

The pull request count shows how many listed threads have a pull request. **Pin group** pins the threads under that heading. **Unpin group** also unpins members in other projects and snoozed members. Those threads stay snoozed.

On mobile, long press the group's heading or tap its **⋯**. You can pin, settle, reopen or snooze the threads under that heading, ungroup them, or open **Edit group** to change the group's name and icon.

### Group threads by project on mobile

Turn on **Settings → Labs → Boring sidebar (group by project)** to group active threads into collapsible project folders. Pinned threads stay above the folders. Snoozed and Settled stay below them.

The folders replace the Working section and sort active threads by the last message you sent. You can still pin threads and move them between sections.

## Settle, snooze, and archive

| Action      | When to use          | Effect                                                                                                                                         |
| ----------- | -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| **Settle**  | Task is done for now | Moves to **Settled**; stays searchable; any new message reactivates it. Closes idle terminals (and stops actions with `stopOnSettle: true`).   |
| **Snooze**  | Defer until later    | Hides until wake time (thread keeps working in the background). Wakes early on approvals, questions, errors, or new messages.                  |
| **Archive** | Out of the way       | Leaves sidebar and search; lives in **Settings → Archive**. Refuses new messages (including from agents and scheduled tasks) until unarchived. |

> Tip: If a scheduled task targets a thread, settle it instead of archiving—archiving causes scheduled runs to fail.

### Settlement rules and hooks

- **Automatic settlement** runs even while your apps are closed. By default, the server settles a thread after 7 days of inactivity or when [its PR](#link-a-pull-request) merges or closes. Active work, pending questions or approvals, and background work the agent is waiting for block automatic settlement. Configure rules in **Settings → Threads** (per environment or **All environments**), including **Keep threads with a PR**. When an agent merges a PR or is woken by its merge or close, it can keep the thread open if work or a question for you is left.
- **Per-thread override**: Click the thread's title above the chat → **Auto-settle behavior → Never** to exempt a single thread.
- **Drag-to-settle** (web/desktop): Press and drag down/up from a thread's **Settle**, **Un-settle**, or **Wake** button to act on a contiguous range (`Esc` cancels).
- **Offline settle/snooze**: Queues locally (**Pending** / **Waiting to sync**) and syncs on reconnect; remote changes take precedence if the thread changed in the meantime.
- **Worktree cleanup on settle**: Enable **Run in the thread's worktree when the thread settles** on a project action (or `"runOnSettle": true` in `cocode.json`), e.g. `cargo clean`, to reclaim disk space automatically in worktree threads.

### Snooze options

Customize presets in **Settings → Threads → Snooze options** (durations like `3 hours` or times like `9:00 PM tomorrow`), or pick **Snooze → Custom…** for an exact date/time or duration. **Snooze → Indefinitely** keeps a thread snoozed until you wake it (it still wakes early on approvals, questions, errors, or new messages). Choose **Wake thread** to bring a thread back early.

## Link a pull request

The server automatically links open PRs matching an unsettled thread's branch. On web/desktop, right-click any PR link in a thread and choose **Link to thread** or **Unlink from thread** to override it. Linked PRs participate in auto-settlement.

## Find and reference work

- **Command palette** (`Cmd/Ctrl+K`): Searches threads across connected environments by title, branch, PR, project, and message contents (use `"exact phrase"` for exact matches). On mobile, use the thread list search (or `Cmd+K` on iPad with a keyboard).
- **Copy reference**: Copies the linked PR URL if one exists, otherwise a thread link that pastes into any composer as a thread chip. Use **Copy → Thread link** (or **Copy thread** on mobile) to force a thread link, or **Thread ID** for scripts and the `cocode` CLI.

## Usage limits, subagents, and thread details

- **Usage limits**: When a provider hits a rate/usage limit (**Limited**), press **Resume** in an empty composer after reset (or send a message). If the provider reports a reset time, choose **Resume at reset** or **Snooze until reset**—or enable defaults in **Settings → Threads** (**Resume after usage limits** / **Snooze until limits reset**).
- Follow delegated work across turns in **Lineage** or the **Subagents** tab on web and desktop. On iOS, open **Agents** in the inspector.
  If you enable proactive panels, CoCode opens **Subagents** when work starts. After you close it, only a new subagent can reopen it automatically.
  Stopping a parent thread also stops its delegated subagents. For read-only subagents that the provider starts, send instructions to the parent thread.
- **Running dev servers** (web/desktop): The thread details card lists local servers started by the thread's terminals or Claude agent with their ports. Click one to open it in the browser panel, or **Stop** to end it.
- **Customize thread details**: Right-click the thread details card or open **Settings → Appearance → Thread details** to show/hide rows.

## Open a thread beside the one you are in

On web and desktop, subagents, side chats, and [threads on linked machines](./remote-access.md#read-a-linked-machines-threads) open as a tab in the right panel by default so your main thread stays visible.

- Hold `Cmd`/`Ctrl` while clicking (or middle-click) to open in the main view instead.
- Change the default in **Settings → Chat → Open subagents and side chats in**.
- From a right-panel tab, choose **Open in main view** to promote it.
- On mobile, they open in the inspector where available, or full screen otherwise.

## Open a thread in its own desktop window

In the desktop app, enable **Settings → Labs → Thread pop-out windows**. Choose **Pop out into window** from the thread title menu, sidebar context menu, or command palette.

Files, diffs, and terminals open in the thread window. The main window keeps browser tabs and side chats. You can work in a different thread there.

Choose **Return to main window** from the thread title menu to show that thread in the main window. To keep the current thread on screen instead, close the pop-out. Running turns and terminal sessions continue.

## Side chats

Ask a quick side question about a thread without polluting its history. A side chat starts with the parent thread's context, folder, model, and permissions while the parent keeps working.

- **Start** (web/desktop): Send `/side <question>` or `/btw <question>`, or choose **Side chat** from the right panel's **+** menu.
- On web and desktop, select text in an assistant message. Click **Ask in side chat**. The quote opens in a new draft. Your original draft stays intact. Add your question before you send the message.
- **Find later**: Listed under **Side chats** in thread details (web/desktop) or above the composer (mobile); hidden from the main sidebar.
- **Bring results back**: Click **Add to chat** in the side chat, or `@`-mention its title in the parent composer (not readable by external OpenCode servers).
- **Lifecycle**: Closing an unused side chat deletes it. Deleting or archiving the parent thread deletes or archives its side chats.
