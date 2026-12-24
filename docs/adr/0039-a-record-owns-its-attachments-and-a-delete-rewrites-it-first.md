# 0039. A record owns its attachments, and a delete rewrites the record first

Status: Accepted
Date: 2026-12-24
Supersedes: none
Amends: [0004](./0004-upstream-integration-preserves-fork-contracts.md) D15

## Context

The bytes of a file or picture of a thread are in one of four places.
A user file is in the attachments folder. A screenshot of an agent is inside the payload of its tool row.
A saved browser screenshot is in the browser artifacts folder. A picture that a reply shows is on the user's disk.

No client could list them, and no command deleted a sent file.
Agents also open pictures from temporary folders, and CoCode kept only the path. About half of those files were gone.

## Decisions

### D1. The record is the only owner, and a count finds it

There is no index table of attachments. Retention, expiry and purge change records, and each one could make such a table wrong.
One pure module, [threadAttachments.ts](../../packages/shared/src/threadAttachments.ts), says which attachments a record holds. The projection, the backfill, the list and the delete all use it.
A column beside the payload holds the count of each record, and partial indexes on it hold the time, the kind and the path. The list reads the payloads of messages and answers, which are small. It reads the payload of a tool row only for the page that it returns.

[criterion:ATTACHMENTS-COUNT] The stored count of a record equals the attachments of its payload after each write path. A removal of some keys leaves exactly the others.

### D2. A delete is one command that rewrites records, and files go after the commit

`thread.attachments.remove` removes each named attachment from every record of the thread that holds it, in one commit.
The same commit queues the cleanup of the files. The cleanup keeps a file while another live thread, or a live fork, still shows it.
A saved browser screenshot also leaves the replies and tool rows of other threads that show it, because its file goes.
A reply that shows the screenshot of another live thread lists the row that saved it. When that row is gone, the entry of the reply removes the file.
A cleanup that fails five times runs again at the next server start.
A repeated command changes nothing, and the server stores no refusal, so the same command can pass later.

There is no trash. A person confirms once, and the text says that the agent saw the item before.

[criterion:ATTACHMENTS-FILE-AFTER-RECORD] No committed record names a file that CoCode removed, and a file goes with its last holder.
[criterion:ATTACHMENTS-REMOVE-RETRY] A repeated command changes nothing more, and a failed cleanup runs again after a restart.

#### Formal claim

A file stays while a committed record of a live thread names it. After its last holder goes, a cleanup waits or failed, and a restart runs a failed one again.

#### Category composition

`attachmentsOf` maps an attachment record to its attachment list.
`withoutAttachments` maps an attachment record and a set of keys to an attachment record.
The list of the second result is the first list without these keys.

#### Implementation correspondence

[threadAttachments.ts](../../packages/shared/src/threadAttachments.ts) holds both pure functions.
[attachmentRemoval.ts](../../apps/server/src/orchestration-v2/attachmentRemoval.ts) decides the command, and [ResourceCleanupService.ts](../../apps/server/src/orchestration-v2/ResourceCleanupService.ts) removes the files.

#### Verification

[threadAttachments.test.ts](../../packages/shared/src/threadAttachments.test.ts) proves the law on generated records.
[attachmentRemoval.test.ts](../../apps/server/src/orchestration-v2/attachmentRemoval.test.ts) covers the refusals, the holders and the files on the disk.

### D3. A delete never breaks a turn and never touches the user's disk

The command refuses an attachment that a run can still read. It names the keys and a reason, and removes nothing.
A run can also read the files of the stopped run that it continues, and each path that a handoff gave it.
A picture is in use until the provider has the turn.
A stored prompt that a provider did not get keeps its last file when the prompt would become empty or a command without it.
An archive, another turn or an open request blocks the send only for a time, so the prompt still keeps its file.
CoCode removes files only in its attachments folder and its browser artifacts folder. It takes no path from a record.
An id that comes from a tool output is not proof of ownership.
Such a file goes only when its name shows that this thread, its fork source or the parent of a provider subagent made it.

[criterion:ATTACHMENTS-DISK-UNTOUCHED] A delete leaves the user's own pictures that a reply shows, opened files and files of other threads on the disk.

### D4. A preview is a cached row that dies with its attachment

A child process makes a preview of at most 480 px when a client first asks for one. SQLite stores it beside its record.
The write counts only while the record still holds the attachment. A trigger removes the preview when the count falls.
The right to see a preview is the right to see the original. A preview outlives the original file, so a list can still show a picture that is gone.

[criterion:ATTACHMENTS-PREVIEW-RACE] A delete during a decode leaves no preview.
[criterion:ATTACHMENTS-PREVIEW-TIMEOUT] A decoder or a disk that never answers does not block the next preview.

### D5. Send back uploads a new file

No message names a file of another thread. A batch takes the draft at its start and adds nothing to another draft.

[criterion:ATTACHMENTS-BATCH-DRAFT] A batch adds only to the draft that was open when it started, and a second try uploads only the items that failed.

## Domain and effects

Terms. Thread attachment, Attachment key, Attachment count, Holder

```domain
context Orchestration
agg ThreadAttachment @ packages/shared/src/threadAttachments.ts: AttachmentRecord, RemoveAttachments -> AttachmentsRemoved
inv CountMatchesRecord ThreadAttachment: the stored count of a record equals the entries that its payload owns or shows
inv FileOutlivesRecord ThreadAttachment: no committed record names a file that CoCode removed
inv DiskIsNotOurs ThreadAttachment: a delete never removes a file outside the attachments and browser-artifacts folders
inv PreviewNeedsRecord ThreadAttachment: a preview exists only while its record holds the entry
inv DraftKeepsThread ThreadAttachment: a batch adds only to the draft that was open when it started
cap RecordStore [fs-read, fs-write] @ apps/server/src/orchestration-v2/ProjectionStore.ts: list(read), commit(write)
cap AttachmentFiles [fs-write] @ apps/server/src/orchestration-v2/ResourceCleanupService.ts: remove(write)
cap PreviewStore [spawn, fs-read, fs-write] @ apps/server/src/assets/AttachmentPreview.ts: read(read), save(write)
cap ComposerDraft [network] @ packages/client-runtime/src/state/threadAttachments.ts: attach(write)
step attachmentsOf : AttachmentRecord -> AttachmentEntry[]
step withoutAttachments : (AttachmentRecord, EntryKey[]) -> AttachmentRecord
step listAttachments : ListInput -> Eff<RecordStore.list, ListFailed, EntryPage>
step removeAttachments : RemoveAttachments -> Eff<RecordStore.commit, AttachmentInUse, AttachmentsRemoved>
step cleanupAttachments : AttachmentsRemoved -> Eff<AttachmentFiles.remove, CleanupFailed, void>
step previewAttachment : EntryKey -> Eff<PreviewStore, PreviewFailed, AttachmentPreview>
step addToDraft : AttachmentEntry[] -> Eff<ComposerDraft.attach, DraftGone, AddedCounts>
flow deleteAttachments = removeAttachments >=> cleanupAttachments
law L1 CountMatchesRecord removal of keys K leaves the entries without K, and the count follows each write path   check: prop attachments-count-law
law L2 FileOutlivesRecord a delete during a starting run is refused, and the file goes only after the commit   check: prop attachments-file-after-record
law L3 DiskIsNotOurs a reply image and an opened file stay on the disk after a delete   check: prop attachments-disk-untouched
law L4 PreviewNeedsRecord a delete during a decode leaves no preview row   check: prop attachments-preview-race
law L6 DraftKeepsThread a route change during a batch adds nothing to the other thread   check: prop attachments-batch-draft
law L7 RecordStore a retry of the same command changes nothing more   check: prop attachments-remove-retry
law L8 AttachmentFiles a cleanup that failed runs again at the next start   check: prop attachments-cleanup-retry
law L9 PreviewStore a decoder that never returns does not block the next preview   check: prop attachments-preview-timeout
law L10 ComposerDraft a second try uploads only the items that failed   check: prop attachments-batch-retry
rung R2
```

## Consequences

The event log keeps the old event of a deleted tool picture until the next prune, 1 to 2 days later. Provider logs can hold a part for 14 days.
An older client that opens a rewritten record sees no picture and no reason.
A fork gets no event when its source loses an attachment, so a client reads the snapshot of an open fork again after a delete.
CoCode now keeps the bytes of a picture that an agent opened outside the project. It makes no second copy of a file that it stores. Two months of heavy use added at most 64 MB.

## Proof

[ThreadAttachments.tla](../../.astack/models/ThreadAttachments.tla) models two holders of one file, a run, a failed cleanup, a restart and a decode.
The [matrix](../../.astack/thread-attachments-controls.json) links each criterion to its test.

## Alternatives considered

- An index table of attachments. Rejected because three other write paths can make it wrong.
- Copies of agent pictures in the attachments folder. Rejected because one line of reply text could then copy a private file.
- A trash for 30 days. Rejected for now, because it needs a second place that each client must show and empty.
- A decoder inside the server process. Rejected because one hostile picture could stop the server.
