# Attachments of a thread

Attachments shows the files and pictures of a thread in one place. It lists what you attached, what your agents published or captured, and which pictures they opened from outside the project. Files of the project itself are in **Files**. Attachments covers the thread and the threads under it: subagents, delegated tasks, side chats, forks, and threads that an agent started from here.

## Open it

- **Web and desktop**: Choose **Attachments** in the right panel or in the thread details. You can also run **Show attachments** in the command palette, or choose **From this thread…** in the composer attach menu to open straight in picker mode.
- **iPhone and iPad**: Open the top-right thread actions menu (**More actions**) and choose **Attachments** beside **Agents**. In the composer, tap **+** and choose **From This Thread** to open directly in picker mode.

## Browse, search, and jump to chat

- **Scope**: **This thread** shows only the open thread. **All linked** adds the threads under it.
- **Search and filters**: Search by file name, filter by kind (**All**, **Images**, **Documents**, **Pages**, **Videos**), filter by who made it (**You**, **Agents**, or a specific subagent thread), and switch between **Grid** and **List** views.
- **Quick actions**: On web and desktop, hover a tile for quick actions or right-click for the full menu (**Add to chat**, **Copy image**, **Download**, **Show in chat**, **Open thread**, **Select**, **Delete**). On mobile, touch and hold any tile for the same menu.
- **Show in chat**: Choose **Show in chat** from a tile, image viewer, or document viewer to jump straight to the exact message or tool step in the conversation (loading earlier turns automatically if needed).

Files of a task on a [linked environment](./remote-access.md) stay on that machine. The list shows a row that opens the task there.

## Send an item back to the agent

Choose **From this thread** from the composer (or tap **Select** in Attachments), pick one or more items, and choose **Add to chat**. CoCode uploads a copy to your draft, so the original does not change. On web and desktop, you can also batch-download selected items from the selection footer.

To point at something in a picture, open it and draw on it. The marked copy goes into your draft as a new picture. On iPhone and iPad, the drawing tools are the ones of the system. Animated pictures and SVG files have no drawing tools.

One message takes up to 100 files and 80 MiB of images. Items that do not fit stay selected for the next message.

## Files published by agents

Agents can inspect thread attachments, export a thread attachment into the workspace, forward attachments to another thread, or attach files directly to the current thread mid-turn. Files an agent attaches mid-turn appear inline in the conversation and in **Attachments** without starting an extra turn.

## Delete an item

Choose **Delete** from a tile's menu, from an image or document viewer, or in selection mode. You cannot undo a delete.

- The item leaves the chat and the storage of CoCode on the machine that runs the thread. The message then shows **Image deleted** or **File deleted**. Forks of the thread lose it too.
- A picture that an agent opened from your disk leaves CoCode only. The original file stays.
- You cannot delete a picture that a reply only links to, because the file is yours.
- You cannot delete an item while an agent is using it. Try again when the agent finishes.
- A message that did not reach the agent yet can need its last file. Continue the message or send it again first.

A delete does not reach everything. The agent saw the item before, and its provider keeps its own transcript. The event log of CoCode keeps the picture of a tool for up to 2 days. Provider logs can keep a part of it for up to 14 days. Text that [shared context](./shared-context.md) captured before the delete stays in your account.

## When a picture is gone

An agent can remove a screenshot that it made. CoCode then shows the small preview, if it has one, with "The file is no longer on the disk". From now on, CoCode keeps its own copy of a picture that an agent opens from outside the project.

When [Delete old tool calls](./background-service.md#reclaim-database-space) is on, screenshots go together with the old tool call that holds them.
