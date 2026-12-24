# Attachments of a thread

Attachments shows the files and pictures of a thread in one place. It lists what you attached, what your agents made and which pictures they opened from outside the project. Files of the project itself are in **Files**. Attachments covers the thread and the threads under it: subagents, delegated tasks, side chats, forks and threads that an agent started from here.

## Open it

- **Web and desktop**: Choose **Attachments** in the right panel or in the thread details. You can also run **Show attachments** in the command palette.
- **iPhone and iPad**: Choose **Attachments** in the menu of the thread title. In a new message, the plus menu has **From This Thread**.

**This thread** shows only the open thread. **All linked** adds the threads under it. You can filter by kind and by the thread that made the item.

Files of a task on a [linked environment](./remote-access.md) stay on that machine. The list shows a row that opens the task there.

## Send an item back to the agent

Select one or more items and choose **Add to chat**. CoCode uploads a copy to your draft, so the original does not change.

To point at something in a picture, open it and draw on it. The marked copy goes into your draft as a new picture. On iPhone and iPad, the drawing tools are the ones of the system. Animated pictures and SVG files have no drawing tools.

One message takes up to 100 files and 80 MiB of images. Items that do not fit stay selected for the next message.

## Delete an item

Select the item and choose **Delete**. You cannot undo a delete.

- The item leaves the chat and the storage of CoCode on the machine that runs the thread. The message then shows **Image deleted** or **File deleted**. Forks of the thread lose it too.
- A picture that an agent opened from your disk leaves CoCode only. The original file stays.
- You cannot delete a picture that a reply only links to, because the file is yours.
- You cannot delete an item while an agent is using it. Try again when the agent finishes.
- A message that did not reach the agent yet can need its last file. Continue the message or send it again first.

A delete does not reach everything. The agent saw the item before, and its provider keeps its own transcript. The event log of CoCode keeps the picture of a tool for up to 2 days. Provider logs can keep a part of it for up to 14 days. Text that [shared context](./shared-context.md) captured before the delete stays in your account.

## When a picture is gone

An agent can remove a screenshot that it made. CoCode then shows the small preview, if it has one, with "The file is no longer on the disk". From now on, CoCode keeps its own copy of a picture that an agent opens from outside the project.

When [Delete old tool calls](./background-service.md#reclaim-database-space) is on, screenshots go together with the old tool call that holds them.
