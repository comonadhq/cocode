# Messages and context

## Attach files

Drag, paste, or pick up to **100 files** per message. Mobile also accepts shares from other apps. Uploads start immediately on the thread's machine—wait for them to finish before sending or reloading. Manage, mark up, and delete all files and pictures of a thread and its agents in [Attachments](./attachments.md).

- **Images**: Up to 10 MiB each and 80 MiB total per message (HEIC/HEIF photos convert to JPEG; oversized photos resize automatically).
- **Other files (including videos)**: Up to 50 MiB each on mobile and over the relay, or up to 2 GiB each on web and desktop over local, LAN, or Tailscale connections. Provider limits still apply. If a large upload stops after switching to the relay, reconnect directly to restart it. Most agents receive videos as file paths; [Antigravity](./providers-antigravity.md#skills-and-attachments) can send supported videos directly to Gemini.
- On local desktop, drag a folder or choose **Folder…** to give the agent its path without uploading.
- When answering an agent's **question**, choose **Attach files**, paste an image, or tap the mobile attachment button. Only custom answers support files; the 100-file limit covers the entire set of answers, and the agent gets saved file paths. Submitted attachments stay in the thread until you delete them in [Attachments](./attachments.md) or delete the thread.
- Messages allow 120,000 characters. Pastes of 32 KiB or more become text-file attachments. `Cmd+Shift+V` (macOS) or `Ctrl+Shift+V` (Linux) pastes inline and **skips [secret detection](./secrets.md)**.

Open any file chip to preview it (select **Load anyway** if a remote file exceeds the preview limit). **Unlock** uses the password on your device (PDF, ZIP, Office, and OpenDocument on web and desktop; ZIP on mobile). Save a copy before the host file moves or disappears. Right-click media or long-press on mobile for save options (**Copy file** on desktop copies the file itself to paste into Finder or another app). Pause a video for **Copy video frame**.

## Reference work

- Select text in an assistant reply, HTML preview, or expanded proposed plan and choose **Cite**. Click or tap the quote chip to add a comment or jump back to the source. Toggle live Markdown styling in **Settings → Chat → Rich text composer**.
- Type `@` for a thread, project folder path, or model (e.g. `@opus`). Mentions leave the workspace and thread model unchanged; agents read referenced threads on demand. Dragging a thread from an unlinked environment attaches a transcript instead.
- On web and desktop, type `#` and a PR number or search term.

## Send while the agent is working

Choose **Settings → Chat → Follow-up behavior → Queue** for the next turn or **Steer** to change the current one where supported. For the opposite action, press `Cmd+Enter` (macOS) or `Ctrl+Enter` (Linux) (add `Shift` if that's your send shortcut), or long-press Send on mobile.

Find queued messages below the conversation or above the mobile composer. **Edit** preserves your draft, **Move up** / **Move down** reorders the queue (on iOS, press and hold a queued message), **Remove** cancels, and **Send now** steers immediately except for slash commands that must wait (`Ctrl+Enter` or `Cmd/Ctrl+Shift+Enter` also steers the oldest queued message). On web and desktop, `Option+Up` (macOS) or `Alt+Up` (Linux) at the start of the draft edits the newest queued message.

After a stop or restart, choose **Resume** in an empty composer to release paused messages. Mobile keeps local copies of drafts and attachments to queue offline and resumes uploads on reconnect.

## Question rounds

An agent can end its message with numbered questions, such as `Q1` and `Q2`, each with lettered options. An answer sheet then appears under that message on web, desktop, and mobile with each recommended option pre-selected (questions without lettered options get no sheet).

An agent can also pause its work and ask through an answer sheet, which sends your choices directly and preserves your composer draft.

- Choose **Agree** to accept every recommendation and listed default, pick another option, or choose **Other** to type your own answer (the button changes to **Send**). Questions with no recommendation require a selection first.
- For questions in an agent message, the sheet sends a text reply (such as `Q2 b, agree to the rest`). If the composer already has text or an attachment, **Add to message** appends the reply to your draft instead.
- The message sheet appears only under the latest message while the agent waits for you and is not persisted across reloads.
- On web and desktop, click an option to use keyboard controls: press an option's letter to pick it, `ArrowUp`/`ArrowDown` to move between questions, and `Cmd+Enter` (macOS) or `Ctrl+Enter` (Linux) to send.

## Prompt stash

On web and desktop, `Cmd+S` (macOS) or `Ctrl+S` (Linux) stashes a draft and its attachments after uploads finish (up to 100 stashes in browser storage). Press it in an empty composer to restore. Uploaded files require the original environment and expire after 24 hours; choose **Attach again** if needed. Use `ArrowUp` and `ArrowDown` in an empty composer to recall sent prompts.

## Edit an earlier prompt

Choose **Edit from here** under a sent message on web or desktop. **Revert and keep changes** rewinds the conversation and preserves files. **Revert files too** restores the checkpoint, **discarding your own later edits**. It requires an unshared worktree. Rewind needs provider support and can't undo external actions.

## Commands and skills

Type `/` for commands or `$` for [skills](./tools.md). Use `:skill-name` to insert editable local instructions without YAML frontmatter. Start provider commands at the beginning of a message.

- `/compact` reduces context where supported. Turn on **Settings → Labs → Background compaction** on a host to prepare shorter summaries while the agent works (Claude, Pi, OpenCode 1.x, and Codex with remote compaction v2; starts off and uses extra tokens).
- `/clear` starts a new provider session with earlier messages still visible above a **New session** divider (enabled [shared context](./shared-context.md) remains available).
- `/fork` starts another thread through the last completed reply. Use [side chats](./thread-sidebar.md#side-chats) for a quick question.
- If a tool, plugin, or MCP change hasn't applied, run **Restart agent session** from the command palette.

## Goals

With Codex, Claude, Cursor, Grok Build, and OpenCode 2.2.5+, send `/goal <criteria>` (for example, `/goal all tests in packages/api pass`) so the agent keeps working across turns until the goal is met.

- `/goal` shows the current goal; `/goal clear` removes it.
- Codex, Cursor, Grok Build, and OpenCode support `/goal pause` and `/goal resume` (stopping pauses the goal).
- On Claude, stopping ends the current turn but keeps the goal active for your next message.
- Sending a new goal or `/goal resume` while working interrupts the current turn unless queued; `/goal clear` and `/goal pause` interrupt only when the agent is actively working on the goal.

## Custom models and defaults

Choose a default in **Settings → Threads** on web or desktop. A project's available default takes priority over the environment's. Without either, CoCode tries your last selection. Add unlisted models in the provider's **Models** section under **Settings → Providers** except for Antigravity.

Use `Tab` or `Right Arrow` to accept a suggested prompt (`Space` on mobile) or `Escape` to dismiss. Suggestions use your plan. Disable **Settings → Threads → Suggest next prompt** to stop requests.

## Switch providers

When switching providers or resuming a fork without native history, repeat essential constraints and reattach files. The new session gets selected history, prioritizing the original request and recent turns, and can retrieve older messages on demand. Attachments and reasoning traces don't transfer. Set `COCODE_CONTEXT_HANDOFF_TOKEN_CAP` on the server to change the initial allowance (default `16000` tokens, range `1024`–`64000`). To carry selected memories and plans across machines and providers, see [Shared context](./shared-context.md).

## Activity log

Expand a step to inspect commands and output or **Open diff**. Under **Settings → Chat → Tool calls in chat** (**Appearance** on mobile), hide successful calls or select **Zen** to hide intermediate messages too. Approvals, questions, and errors remain visible.

On web and desktop, **Settings → Chat → Screen reader announcements** reads progress. **Screen reader window title** exposes thread and project names on shared screens.

## Read replies aloud

In **Settings → Voice → Read aloud**, choose a device voice, download a model on the environment, or select a paid provider. Cloud voices send reply text through your environment to that provider. Check local model licenses before commercial use. Choose **Read aloud** beside a reply to start or stop, or select text → **Read from here**. For dictation, see [Voice input](./voice-input.md).
