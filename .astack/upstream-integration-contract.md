# Selected upstream changes

[criterion:SYNC-PARTS] The selected snapshot includes only approved parts with current inputs and available prerequisites.
Each raw commit retains its identity, file changes and comparisons with all parents.
The selection relation compares the expected parts with the actual decisions by key and digest.
The vendor check `findTrackingViolations` maps the selected files to a list of findings.

[criterion:SYNC-RELEASE] A part can ship only after all required receipts match the approved release.
A draft with pending reviews cannot receive a release digest.
A later exception cannot close a deferred sibling. A stale record cannot overwrite a newer record.

[criterion:SYNC-INSTALLED] The installed registry retains its order, names and file digests.
Only a new operation can extend it. Keep existing installations readable.

[criterion:SYNC-TASK] A scheduled dispatch starts only while the saved task still matches the due occurrence.

[criterion:SYNC-INPUT] A pending question has an explicit request and question identity. A normal send queues a message.

[criterion:SYNC-PROVIDER] Respect saved models and policy. Offer only the supported choices of the current provider.

[criterion:SYNC-GIT] Use the current remote pull request and the reviewed head for each write. Scope withheld file reads to the selected head.

[criterion:SYNC-USAGE] Keep remaining usage as the default. A saved display choice applies to quota bars and leaves context use unchanged.

[criterion:SYNC-AUDIO] Send valid user WAV files to a capable Codex model within the combined 50 MiB limit. Keep paths and images on fallback.

[criterion:SYNC-WORKFLOW] Page workflows by time and run ID. Include each matching run once while preserving the default list for older clients.

[criterion:SYNC-OWNER] The first committed receipt owns its command ID. A different command cannot replace that receipt or publish effects.

[criterion:SYNC-STOP] Only an authorized outside client may stop the requested run. A later run keeps its session and its work.

[criterion:SYNC-POPOUT] Keep optional desktop windows isolated by environment and thread. Closing one must release only its own stream.

[criterion:SYNC-COMPACTION] Start background compaction only after explicit selection. Keep active history until the prepared result still matches the session between turns.

[criterion:SYNC-GROUP] Thread groups require explicit selection on each host. Keep group membership when disabled and use scoped thread IDs for every action.

[criterion:SYNC-VOICE] Keep dictation with the original draft. Retain the final frame and cancel recording when disabled. Preserve the selected transcription destination.

[criterion:SYNC-NOTICE] Only a requested launch can queue one notice for its original caller and first run.

[criterion:SYNC-UPLOAD] Web and desktop can upload 2 GiB directly. A relay upload cannot exceed 50 MiB. An invalid file cannot reserve a slot.

[criterion:SYNC-WAIT] Only a wait that needs a person raises an input alert. A fresh mark can wake a snoozed thread. Clearing a mark keeps the task running.

[criterion:SYNC-PAIR] An approved device can explicitly pair with a compatible host. Route removal and account changes cannot revive a saved session.

[criterion:SYNC-IOS-FILTER] Filters keep separate projects and machine identities, including older environments.

[criterion:SYNC-IOS-CAMERA] The active composer owns the permission request, capture and draft copy. Cancellation releases the camera.

[criterion:SYNC-IOS-BULK] Bulk actions use current permissions. Undo restores only successful changes, including the original position of a pinned thread.

[criterion:SYNC-PANEL] The inspector keeps each agent with its own host and parent. A read-only child stays read-only. Partial waits remain visible.

[criterion:SYNC-SENDER] A queued automatic command delays only later sends from the same environment and thread.

[criterion:SYNC-LINK] A pasted pull request link keeps its host, repository, environment and anchor.

[criterion:SYNC-QUEUE] Only authorized clients can move a confirmed queued run. A move preserves the held state and starts no turn.

[criterion:SYNC-SHORTCUT] Shortcuts apply to the focused thread. Inner controls and input methods keep priority.

[criterion:SYNC-PINS] The selected device keeps its pinned environments first without replacing the active session.

[criterion:SYNC-HISTORY] Page older history on upward intent. Stop when the user reverses direction, a page fails or the limit applies.

[criterion:SYNC-DISK] Show each local disk once. Bound optional probes and keep the main storage sample available.

[criterion:SYNC-SETUP] Install only with permission on the selected environment. Keep explicit paths, user consent and the current account.

[criterion:SYNC-WELCOME] Welcome asks for approval before installing any missing CLI. A managed account retains its policy.

[criterion:SYNC-ANSWER] Preserve the response and its known author when a provider resolves a live question. Do not invent a sender.

[criterion:SYNC-DROP] Confirm dropped folders before adding projects. Preserve thread titles on a drag.

[criterion:SYNC-WRITING] Each writing preference shows its own value. A reset preserves the other preference on each project.

[criterion:SYNC-CITE] Save edits without sending. Confirm discarded edits and honor the chosen shortcut in the current window.

[criterion:SYNC-DIFF] Use the last review scope when available. Open only matching changes from the current history.

[criterion:SYNC-TERMINAL] Find text across terminal history and preserve the shell shortcut. Commit composed text once.

[criterion:SYNC-QUOTE] Quote the selected source and preserve text, line endings and language without interpreting a patch as a diff.

[criterion:SYNC-CLIP] Match cursor coordinates to the recorded page. Keep the original recording and any existing output on failure.

[criterion:SYNC-MCP-SWITCH] An authorized user can turn off and restore an agent server. Managed and built-in servers retain their controls.

[criterion:SYNC-RECOVERY] Respect current owners during restore, save, stop and concurrent checkout. Retain snapshots when recovery fails.

[criterion:SYNC-RUN-STATE] Confirm the active attempt after a wait. Close only its provider turn and preserve late evidence without a second completion.

[criterion:SYNC-COST] Keep the measured savings with unchanged results. Old peers keep their original wire format and complete events.

[criterion:SYNC-TEXT] Preserve visible text across collapsed answers, attachments, previews, search and workflow summaries.

[criterion:SYNC-RUNTIME] Keep agent launch noninteractive. Describe the actual storage retention period.

[criterion:SYNC-PREVIEW] Keep valid page positions and list order as documents load. Retain content filters.

[criterion:SYNC-LAYOUT] Keep system controls outside the app bar on single screen devices.

[criterion:SYNC-NAME-SEARCH] Match Latin names without accents and keep marks that distinguish other scripts.

[criterion:SYNC-FIT-PREVIEW] Keep fitted content inside its viewport. Use the space beside a resized preview without covering the chat or workspace card.

[criterion:SYNC-CLOUD-DEVICE] Start the selected cloud device with the bundled tool version.

[criterion:SYNC-HANDOFF-GIT] Move a clean submodule with a stash and preserve uncommitted work and repository settings.

[criterion:SYNC-RESULT] Retain a reported command failure at the end of long output.

[criterion:SYNC-SELECT] A range cannot restore a thread removed from the selection through its anchor.

[criterion:SYNC-ORIGIN] Do not transfer a parent handoff to a new child.

[criterion:SYNC-WORKSPACE-SEARCH] Find whole words across preview boundaries. Preserve case rules and omit large files while the index loads.

[criterion:SYNC-CLEANUP] Retain a worktree with a nested live binding. Check the exact merged head and default branch before cleaning a fork checkout. Keep unavailable shares out of cleanup.

[criterion:SYNC-WEB-LINK] A link to an environment address must use its reachable host or fail if there is no route.

[criterion:SYNC-POLICY-ERROR] Identify a managed permission restriction and suggest a permitted mode without changing the policy.

[criterion:SYNC-SHELL-STATE] Preserve running nested shells on Windows. Use a UTF-8 character locale for a macOS terminal that lacks a locale.

[criterion:SYNC-SAVED-ACTION] Confirm deletion with the name of the saved project action, including after an unsaved edit.

[criterion:SYNC-DIFF-KIND] Distinguish tests, generated code and lockfiles from user code. Keep ordinary source files in the code count.

[criterion:SYNC-MONOGRAM] Keep each project initial intact. Web and server must agree on the limit of two visible characters.

[criterion:SYNC-SAVE] Keep a new edit intact when a previous completion arrives twice.

[criterion:SYNC-VERSION] Accept shorthand version numbers. Reject empty components in the supplied version.

[criterion:SYNC-PATCH] Locate review positions and excerpts within each change on both Windows and Unix patches.

[criterion:SYNC-WEEKDAY] Honor the requested weekday when daylight saving time moves a scheduled hour across midnight. Run it once.

[criterion:SYNC-PROMPT] Use prompt references from the same thread. Preserve replay after a rollback and when another thread uses the same agent ID.

[criterion:SYNC-FILE-POSITION] Open an explicit file name literally. Parse a line number only where the caller intends a location.

[criterion:SYNC-REVEAL] Reveal a requested preview in a visible panel or a floating window according to the user preference.

[criterion:SYNC-CHECK-STATUS] Treat cancelled GitLab jobs that permit failure as neutral. Preserve the result for required jobs.

[criterion:SYNC-STRUCTURED] Find a complete decodable object after prose. Preserve the original error source when none decodes.

[criterion:SYNC-MENTION] Stop a model mention at the surrounding punctuation. Keep balanced brackets within a model name.

[criterion:SYNC-ENV-NAMES] Show the complete host label. Distinguish environments that share names and addresses.

[criterion:SYNC-EPUB] Keep stylesheet conditions, table attributes and verified embedded media in EPUB previews.

[criterion:SYNC-EPUB-READER] Show readable playback controls, captions, complete chapter names and the selected EPUB content.

[criterion:SYNC-ATTACHMENT-TYPE] Open text attachments with recognized names and media types. Respect explicit binary formats and preserve audio files.

[criterion:SYNC-CSV] Show CSV as a table when Windows reports the Excel media type. Keep XLS binary.

[criterion:SYNC-ENCODING] Decode UTF-8 first. Preserve Korean and Chinese text in attachments, streamed pages and Git records.

[criterion:SYNC-SUGGESTIONS] Keep prices and completed line references as text. Start new suggestions at the current mention.

[criterion:SYNC-FILE-CHIPS] Keep punctuation outside the file name. Preserve formatted file links and the last file chip in a saved draft.

[criterion:SYNC-SKILL-NAMES] Recognize skill names beside punctuation and formatting. Preserve money, math and each provider command boundary.

[criterion:SYNC-TERMINAL-LINKS] Keep the full path and position under the pointer. Check longer file names before selecting a shorter path.

[criterion:SYNC-WORKFLOW-LINE] Report the workflow line from its own stack frame even when a helper has the same suffix.

[criterion:SYNC-DEVICE-HUB] Distinguish SSH destinations by connection settings. Start the correct device host when earlier log text contains multibyte characters.

[criterion:SYNC-RESUME-PROMPT] Resume a stopped Claude turn with a user message. Keep the native session and existing command ownership.

[criterion:SYNC-KEYBINDINGS] Keep inherited sibling shortcuts when replacing an absent customization.

[criterion:SYNC-SETUP-PASTE] Pass each setup script through the active shell editor intact. Preserve shells without bracketed paste.

[criterion:SYNC-EFFORT] Use the model label when available. Display the default effort when the model catalog is absent.

[criterion:SYNC-GUEST-CLOSE] End each waiting guest request once when the host archives or deletes the thread.

[criterion:SYNC-PACKAGE-VERSION] Read the installed SDK version and available package updates from the corresponding provider or package manager.

[criterion:SYNC-MERGE-ID] Read explicit pull request numbers from merge arguments. Preserve quoted text in a shell command.

[criterion:SYNC-LOOPBACK] Keep explicit loopback addresses for local web clients. Preserve remote and desktop routing.

[criterion:SYNC-MODEL-SEARCH] Treat canonically equivalent provider and model names alike when searching the capabilities catalog.

[criterion:SYNC-SNAPSHOT] Copy the original messages from a read-only database with automatic vacuum enabled. Preserve the source and any existing destination.

[criterion:SYNC-MIX-FOLDERS] Skip dependencies in Mix projects. Keep ordinary repositories in the project list.

[criterion:SYNC-RELAY-ERROR] Distinguish an expired relay request from a rejected reply without exposing request details.

[criterion:SYNC-MATCH-COUNT] Count file matches outside the rendered page.

[criterion:SYNC-THEME-JSONC] Keep quotes in theme comments out of color values.

[criterion:SYNC-STOP-CLICK] Ignore a second tap while Stop changes to Send.

[criterion:SYNC-MINI-PLAYER] Fit the default player between search and the composer.

[criterion:SYNC-NESTED-COPY] Omit unselected parent markers from copied lists.

[criterion:SYNC-INLINE-CODE] Keep Markdown literal between matching backtick runs.

[criterion:SYNC-INBOX-URL] Read workflow item links on clients without URL.parse.

[criterion:SYNC-ARGUMENT-ROW] Preserve argument edits when another client changes settings.

[criterion:SYNC-VIDEO-CLOSE] Cancel metadata requests after closing video players.

[criterion:SYNC-SETTINGS-SEARCH] Keep search results available in the wide settings sidebar.

[criterion:SYNC-VIEWPORT-EDIT] Preserve remote resizes when a field only received focus.

[criterion:SYNC-WEB-LINK-HOST] Open desktop web links in the active environment when available.

[criterion:SYNC-SCRIPT-EDIT] Protect a replacement project action from a stale editor.

[criterion:SYNC-SCRIPT-RESET] Remove the shortcut after clearing the last checkout action.

[criterion:SYNC-COMMENT-EDIT] Keep an unsaved comment when the timeline refreshes.

[criterion:SYNC-AGENT-DEFAULT] Use only declared defaults after hiding the plan agent.

[criterion:SYNC-PR-TAB] Seed pull request tabs from all visible groups.

[criterion:SYNC-ARCHIVED] Hide threads restored on another client of the same host.

[criterion:SYNC-REWIND-TERMINAL] Restore terminal excerpts when editing an earlier message.

[criterion:SYNC-READ-NOTICE] Close notifications after another client reads a completed thread.

[criterion:SYNC-RTF] Preserve the document code page, font overrides, nonbreaking characters and notes across previews and attachments.

[criterion:SYNC-ODF] Honor visibility, inherited text formatting, drawing boundaries and list numbering in OpenDocument previews.

[criterion:SYNC-MARKUP] Preserve text, heading boundaries, list structure and links when rendering Markdown with embedded HTML.

[criterion:SYNC-COMMAND] Identify the displayed program and inline script boundaries without executing the command. Respect the destination shell and host.

[criterion:SYNC-MARKDOWN] Search the visible text of a rendered Markdown file. Keep the active result across virtual rows and restore focus on close.

[criterion:SYNC-ADDRESS-TEXT] Search for address bar text with an unknown prefix.

[criterion:SYNC-COMPACT-CATALOG] Keep the compact command available while the catalog loads.

[criterion:SYNC-LOCAL-KEYS] Prefer local shortcuts when no primary host exists.

[criterion:SYNC-SHEET-ROWS] Distinguish drawing anchors from worksheet rows.

[criterion:SYNC-PR-TRIGGER] Follow pull request pages for each active repository.

[criterion:SYNC-GENERATION-REASON] Explain the reason for a failed text request.

[criterion:SYNC-PROJECT-ICON] Resolve project icons under a Vite web root.

[criterion:SYNC-SCRATCH-REMINDER] Omit Claude scratch reminders from imported requests.

[criterion:SYNC-INSTANCE-SLOT] List each custom provider under its own driver.

[criterion:SYNC-VARIABLE-EDIT] Retain draft values when another tab removes a variable.

[criterion:SYNC-INLINE-IMAGE] Open inline images with a generic media type.

[criterion:SYNC-GUEST-QUEUE] Restore queued guest messages when a share opens.

[criterion:SYNC-SETTINGS-RESTORE] Publish the first edit during replacement of the settings directory.

[criterion:SYNC-AGY-USAGE] Prepare the isolated profile and subscribe before the first usage read.

[criterion:SYNC-FIND-50187] Index skill names in Markdown tables.

[criterion:SYNC-FIND-52381] Omit hidden footnote titles from search.

[criterion:SYNC-FIND-51740] Keep unmatched parentheses out of quoted links.

[criterion:SYNC-FIND-51477] Select the full search phrase across spaces.

[criterion:SYNC-FIND-53478] Distinguish file citations in footnotes.

[criterion:SYNC-USAGE-PROFILE] Request usage access only for sign-ins that support quota reads.

[criterion:SYNC-USAGE-REVOKE] A later timestamp cannot preserve usage windows after the user denies access.

[criterion:SYNC-USAGE-CONSENT] The short access prompt identifies history and sign-in for Antigravity.

[criterion:SYNC-USAGE-MANUAL] Queue one manual read after an automatic check, including when the first check fails.

[criterion:SYNC-USAGE-REFRESH] An automatic check respects the interval. A manual request joins an active quota read. A change in access replaces it.

[criterion:SYNC-USAGE-WITHDRAW] When access ends, clients lose the prior quota immediately. A pending health check and a later session cannot restore it.

[criterion:SYNC-AGY-AUDIO] Describe the supported Antigravity audio formats and limits. Pass the saved path when the host cannot send the audio.

[criterion:SYNC-FIX-51573] Isolate invalid workflow definitions.

[criterion:SYNC-FIX-49962] Collect linked turns beyond the recent run list.

[criterion:SYNC-FIX-53072] Apply the workflow retry policy to thrown errors.

[criterion:SYNC-FIX-50668] Keep whole characters in saved workflow text.

[criterion:SYNC-FIX-50996] Preserve accents and emoji in workflow initials.

[criterion:SYNC-FIX-53650] Distinguish truncated tool results from subagent failures.

[criterion:SYNC-FIX-47184] Reconnect device streams after a network interruption.

[criterion:SYNC-FIX-51840] Respect disabled Antigravity plugin manifests.

[criterion:SYNC-FIX-52479] Preserve requests across stray output lines.

[criterion:SYNC-FIX-50839] Report available memory for the agent process group.

[criterion:SYNC-FIX-51120] Show the model behind a Claude family alias.

[criterion:SYNC-FIX-50682] Stop activity updates for a revoked Connect link.

[criterion:SYNC-TEAR-TERMINAL] Preserve accents after a terminal line erase.

[criterion:SYNC-TEAR-VOICE] Release the recording session after a cancelled start.

[criterion:SYNC-TEAR-TITLES] Match the exact browser visit before a similar address.

[criterion:SYNC-TEAR-STORAGE] Keep a local copy when the browser rejects storage writes.

[criterion:SYNC-TEAR-OUTPUT] Keep streamed output when the initial read returns late.

[criterion:SYNC-TEAR-GUESTS] Reject inactive guest links on archived and deleted threads.

[criterion:SYNC-TEAR-CLOSE] Sequence terminal closure after the last output.

[criterion:SYNC-FIX-53150] Match pull request links on the requested port.

[criterion:SYNC-FIX-51985] Open the reported external job details.

[criterion:SYNC-FIX-50738] Complete folder names at whole character boundaries.

[criterion:SYNC-FIX-50882] Exclude code in link and image labels from file chips.

[criterion:SYNC-FIX-52656] Remove terminal controls from Git hook progress.

[criterion:SYNC-FIX-52685] Keep dismissed pull request panels closed on revisit.

[criterion:SYNC-FIX-50560] Resolve pasted repository links in their own project.

[criterion:SYNC-FIX-52385] Keep tabbed fence examples inside pull request code.

[criterion:SYNC-FIX-53566] Keep punctuation beside literal emphasis marks in drafts.

[criterion:SYNC-FIX-51730] Open citations with long multilingual quotes.

[criterion:SYNC-FIX-52876] Update the annotation outline on scroll.

[criterion:SYNC-FIX-51825] Load saved project icons after storage recovers.

[criterion:SYNC-FIX-51681] Report the checked out branch in worktree status.

[criterion:SYNC-FIX-53593] Separate OpenCode continuation notes from file contents.

[criterion:SYNC-FIX-51888] Match issue labels without accents on web and iOS.

[criterion:SYNC-FIX-52529] Start other due tasks while a scheduled launch waits.

[criterion:SYNC-FIX-50791] Return the cancelled run when a queued follow-up never started.

[criterion:SYNC-FIX-49970] Replace a temporary snapshot on a repeated thread move.

[criterion:SYNC-FIX-49982] Release a thread after the destination confirms it did not import.

[criterion:SYNC-FIX-52368] Keep a delegate alive while its native subagent runs.

[criterion:SYNC-FIX-52768] Report form answers that did not reach the provider.

[criterion:SYNC-FIX-50321] Preserve literal stars in thread search results.

[criterion:SYNC-FIX-51867] Keep escaped prices as inline text.

[criterion:SYNC-FIX-52410] Recognize thread links before a question mark.

[criterion:SYNC-FIX-52478] Separate file links joined by punctuation.

[criterion:SYNC-FIX-52561] Match quoted paths before an ellipsis.

[criterion:SYNC-FIX-52574] Open links to files with punctuation in their names.

[criterion:SYNC-FIX-52809] Recognize file links inside German single quotes.

[criterion:SYNC-FIX-52840] Separate file links from prose after a dash.

[criterion:SYNC-FIX-51328] Limit open thread cache writes to one per two minutes.

[criterion:SYNC-FIX-50624] Refresh navigation after a page fails.

[criterion:SYNC-FIX-50836] Resume empty worktree setup after a restart.

[criterion:SYNC-FIX-52156] Send unexpected command failures to standard error.

[criterion:SYNC-FIX-50999] Open Cursor codebase links in the matching Origin repository.

[criterion:SYNC-FIX-50299] Keep Claude commands with nontext argument hints.

[criterion:SYNC-FIX-50770] Keep inline code intact in workflow summaries.

[criterion:SYNC-FIX-50997] Read zsh option bundles in inline scripts.

[criterion:SYNC-FIX-51447] End a workflow summary at its closing quote.

[criterion:SYNC-FIX-51497] Show child questions on active workflows.

[criterion:SYNC-FIX-52422] Keep quoted punctuation in workflow summaries.

[criterion:SYNC-FIX-52727] Highlight scripts that use arch.

[criterion:SYNC-FIX-53613] Highlight scripts inside assignments and arithmetic.

[criterion:SYNC-FIX-52039] Keep worktrees that contain other threads or projects.

[criterion:SYNC-FIX-52116] Keep worktrees that other projects still use.

[criterion:SYNC-FIX-49889] Resolve linked project folders without guessing.

[criterion:SYNC-FIX-50289] Resolve relative worktree links from the Git directory.

[criterion:SYNC-FIX-52206] Explain how to remove a project that has threads.

[criterion:SYNC-FIX-53345] Record layout keys for project actions.

[criterion:SYNC-FIX-53134] Show a separate keycap for each command key.

[criterion:SYNC-FIX-54012] Use the direction of the issue title.

[criterion:SYNC-FIX-50312] Open the latest Windows notice for a thread.

[criterion:SYNC-FIX-51764] Show the active voice download when setup opens again.

[criterion:SYNC-FIX-52100] Match preview URLs to the correct draft images.

[criterion:SYNC-FIX-52713] Keep the open icon when no editor is available.

[criterion:SYNC-REMOTE-DELETE] Verify the remote branch before reporting that a push has no changes.

[criterion:SYNC-REPLACE-EFFECT] Keep replacement work when cancelling earlier effects.

[criterion:SYNC-CHILD-CANCEL] Cancel pending work when deleting a thread and its side chats.

[criterion:SYNC-QUEUE-REORDER] Accept a queue order that already matches.

[criterion:SYNC-INACTIVE-THREAD] Block late work on archived and deleted threads.

[criterion:SYNC-ARCHIVE-REQUEST] Close unanswered requests when archiving a thread.

[criterion:SYNC-FIX-50228] Read the 32-bit stream size in version 3 Office files.

[criterion:SYNC-FIX-51646] Show only editable shortcuts in the script editor.

[criterion:SYNC-FIX-52623] Reopen folded settings on a second jump.

[criterion:SYNC-FIX-53483] Use the text direction of the thread title in hover cards.

[criterion:SYNC-FIX-53543] Record Mac shortcuts with dead keys.

[criterion:SYNC-FIX-51972] Match skill names across Unicode forms.

[criterion:SYNC-FIX-48552] Keep the timeline stable when recording a thread visit.

[criterion:SYNC-FIX-49818] Accept a prompt suggestion with the right arrow.

[criterion:SYNC-FIX-52890] Keep the original language on a gitignore block.

[criterion:SYNC-BLOCKED-STORES] Keep drafts and closed views in memory when the browser denies storage.

[criterion:SYNC-DRAFT-MERGE-READ] Keep saved drafts when another tab cannot read them.

[criterion:SYNC-PROMOTE-PREVIEWS] Release displaced image previews when a draft becomes a thread.

[criterion:SYNC-PROMOTE-FILES] Remove uploads from other hosts when a draft becomes a thread.

[criterion:SYNC-DRAFT-HYDRATION] Remove images that fail to load from saved drafts.

[criterion:SYNC-REFILL-DUPLICATES] Replace missing files before rejecting duplicates.

[criterion:SYNC-REFILL-LIMIT] Allow file replacements in a full draft.

[criterion:SYNC-QUEUE-HOST] Keep uploads from the same host when editing a queued message.

[criterion:SYNC-FIX-50276] Keep handoff test hooks inside the temporary repositories.

[criterion:SYNC-FIX-49963] Check Git LFS pointers only in blobs smaller than 1 KiB.

[criterion:SYNC-FIX-50286] Match equivalent accents in model searches and mentions.

[criterion:SYNC-FIX-50630] Respect both models when changing the runtime mode before Save.

[criterion:SYNC-FIX-50949] Open the whole accented phrase from message search.

[criterion:SYNC-MODEL-DRAFT] Keep a pending model edit with its original draft when a message returns or a queued edit ends.

[criterion:SYNC-FIX-50390] Clear completed Claude subagent commands while the parent is idle.

[criterion:SYNC-FIX-50629] Restore inline style priorities when cancelling an annotation.

[criterion:SYNC-FIX-51238] Open links to other sites outside the file preview.

[criterion:SYNC-FIX-53141] Recognize interrupted Antigravity streams after a model response.

[criterion:SYNC-FIX-53481] Identify MCP calls by their tool name when fx shows a display title.

[criterion:SYNC-FIX-53691] Keep Claude messages sent during an active turn when importing history.

[criterion:SYNC-FIX-52020] Keep wake notifications in automatic delivery order.

[criterion:SYNC-START-KEYBINDINGS] Start one keybinding watcher for concurrent requests.

[criterion:SYNC-PROVIDER-LEASE] Release the provider update lock on early cancellation.

[criterion:SYNC-FIX-53300] List Antigravity skills with colons in plain descriptions.

[criterion:SYNC-FIX-52391] Keep visible forks of archived threads in development copies.

[criterion:SYNC-FIX-52970] Report the effective automatic pull setting in project tools.

[criterion:SYNC-FIX-52782] Keep complete characters in queued message previews.

[criterion:SYNC-FIX-52489] Count running children after delegation results arrive.

[criterion:SYNC-FIX-50425] Match separate accents in project filters.

[criterion:SYNC-FIX-50605] Select the named option when two options share a value.

[criterion:SYNC-FIX-52427] Keep merged cells under their headers when copying Markdown tables.

[criterion:SYNC-FIX-53316] Keep left alignment when copying Markdown tables.

[criterion:SYNC-FIX-50160] Keep Markdown punctuation literal in copied Windows paths.

[criterion:SYNC-FIX-53279] Keep literal dollar signs as prose when copying Markdown.

[criterion:SYNC-FIX-52755] Copy Markdown footnote references with their definitions.

[criterion:SYNC-FIX-54109] Separate nested blocks in copied lists.

[criterion:SYNC-FIX-54147] Separate nested blocks in copied quotes.

[criterion:SYNC-STYLED-SPACE] Keep spaces outside formatting when editing Markdown source.

[criterion:SYNC-FIX-50458] Keep closing brackets inside Windows link labels.

[criterion:SYNC-FIX-52880] Separate a copied web address from a following wildcard.

[criterion:SYNC-FIX-52926] Keep links to headings when copying Markdown.

[criterion:SYNC-FIX-53285] Keep a file chip after an exclamation mark as a link.

[criterion:SYNC-FIX-52502] Preserve literal character references in copied image descriptions.

[criterion:SYNC-FIX-53230] Preserve Windows paths in copied image descriptions.

[criterion:SYNC-FIX-50796] Keep references after inline math at the start of a line.

[criterion:SYNC-FIX-50830] Ignore footnote markers inside inline HTML declarations.

[criterion:SYNC-FIX-51969] Ignore footnote markers inside link titles and destinations.

[criterion:SYNC-FIX-53743] Respect list indentation around code fences in pull requests.

[criterion:SYNC-FIX-50867] Keep links after headings and code in block quotes.

[criterion:SYNC-FIX-51468] Recognize link definitions after underlined headings in block quotes.

[criterion:SYNC-FIX-50955] Use the file preview math setting to find footnotes.

[criterion:SYNC-FIX-50751] Ignore footnote markers inside TeX expressions in prose.

[criterion:SYNC-FIX-50894] Keep references that follow multiline inline math.

[criterion:SYNC-FIX-51449] Keep inline expressions with the preceding footnote paragraph.

[criterion:SYNC-FIX-51517] Preserve inline math in quoted footnote definitions.

[criterion:SYNC-FIX-52642] Keep bracket math together across blank lines.

[criterion:SYNC-FIX-52975] Keep raw HTML together after quoted display math.

[criterion:SYNC-FIX-53426] Keep display math out of web link destinations.

[criterion:SYNC-FIX-52984] Reduce SQLite writes with compact IDs for new events.

[criterion:SYNC-CLOUD-CLIENT] Use the configured HTTP client for relay preferences and snapshots.

[criterion:SYNC-AWARENESS-CLIENT] Use the configured relay client for agent activity.

[criterion:SYNC-ICON-CLIENT] Use the configured HTTP client for MCP icons.

[criterion:SYNC-MCP-OAUTH-CLIENT] Use the configured HTTP client for MCP sign-in.

[criterion:SYNC-HANDOFF-CLIENT] Use the configured HTTP client during Codex account handoff.

[criterion:SYNC-GENERATOR-CLIENT] Use the configured HTTP client for text generation.

[criterion:SYNC-CLI-CLIENT] Provide the HTTP client at CLI startup.

[criterion:SYNC-FIX-51269] Preserve labels beyond the first page when editing an issue.

[criterion:SYNC-FIX-50174] Omit Kubernetes service and Calico tunnel addresses from pairing.

[criterion:SYNC-FIX-52838] Prefer a physical LAN address and keep host bridges available.

[criterion:SYNC-THREAD-TITLE] Keep joined characters together in child thread titles.

[criterion:SYNC-FIX-51320] Track active children and unread wakes in long sessions.

[criterion:SYNC-FIX-53097] Distinguish thinking levels from a different model.

[criterion:SYNC-FIX-50667] Retain parsed usage rows across WAL checkpoints.

[criterion:SYNC-FIX-50743] Restore files after case-only renames on insensitive volumes.

[criterion:SYNC-FIX-50235] Stop waiting for detached children after a confirmed stop notice.

[criterion:SYNC-FIX-50617] Preserve catalog order for equal provider matches.

[criterion:SYNC-FIX-51611] Prefer whole accented words in message results.

[criterion:SYNC-FIX-51665] Find accented shortcuts with plain letters.

[criterion:SYNC-FIX-50619] Reload frozen previews from the keyboard.

[criterion:SYNC-FIX-53402] Release closed preview debugger sessions without reattaching.

[criterion:SYNC-FIX-53092] Distinguish preview tabs in local incident history.

[criterion:SYNC-FIX-52925] Keep unfinished display math as text while messages stream.

[criterion:SYNC-FIX-53152] Extract JSON after quoted braces in prose.

[criterion:SYNC-FIX-53213] Preserve directories in the oldest log backup slot.

[criterion:SYNC-FIX-52940] Retain earlier requests when regenerating thread titles.

[criterion:SYNC-FIX-49927] Preserve indentation through new task creation and delivery.

[criterion:SYNC-FIX-50019] Preserve code indentation in shared prompt links.

[criterion:SYNC-QUOTE-EDITOR] Wait for the file selection anchor before extending a quote.

[criterion:SYNC-FIX-49907] Release comment drafts when a reload removes their line.

[criterion:SYNC-FIX-50102] Preserve comment drafts on lines separated by carriage returns.

[criterion:SYNC-FIX-54097] Keep unchanged workspace images mounted across commands.

[criterion:SYNC-FIX-50660] Copy literal Windows paths and brackets in file link labels.

[criterion:SYNC-FIX-52912] Remember subagent expansion separately for each fork.

[criterion:SYNC-FIX-53178] Include the horizontal scrollbar in notebook output height.

[criterion:SYNC-FIX-53237] Name search fields when the combobox has no visible label.

[criterion:SYNC-FIX-49906] Preserve replacement downloads during question cancellation.

[criterion:SYNC-FIX-49923] Respect project settings restored by another client.

[criterion:SYNC-FIX-49863] Settle open tools when the agent cancels a turn.

[criterion:SYNC-FIX-40426] Preserve the agent exit reason after a broken pipe.

[criterion:SYNC-FIX-50575] Show the agent reason when sign-in fails.

[criterion:SYNC-FIX-50755] Keep numbered grep results under the searched file.

[criterion:SYNC-FIX-47724] Name the HTTP MCP servers an agent skipped.

[criterion:SYNC-FIX-40280] Recognize Devin skills in the picker and in prompts.

[criterion:SYNC-FIX-50027] Keep the issue draft when Alt modifies the submit shortcut.

[criterion:SYNC-FIX-52566] Keep indentation when recalling a sent prompt.

[criterion:SYNC-FIX-52175] Expand sidebar touch targets without covering adjacent actions.

[criterion:SYNC-FIX-50593] Match branch names with composed or decomposed accents.

[criterion:SYNC-FIX-50993] Preserve staged files when a hook rejects the first commit.

[criterion:SYNC-FIX-51270] Keep the remote HEAD reflog unchanged when the default branch stays the same.

[criterion:SYNC-FIX-53190] Exclude binary file contents from review patches and line totals.

[criterion:SYNC-FIX-53272] Preserve indentation in typed commit messages.

[criterion:SYNC-FIX-53288] Omit binary content from commit and pull request context.

[criterion:SYNC-FIX-50676] Return a rejected mode change to the draft.

[criterion:SYNC-FIX-50628] Hold pending tasks while delete confirmation is open.

[criterion:SYNC-FIX-50809] Reuse a cut photo when pasting it back into its draft.

[criterion:SYNC-FIX-50977] Recover cut file references from composer undo history.

[criterion:SYNC-FIX-50683] Match destination titles with or without accents.

[criterion:SYNC-FIX-50683-WEB] Keep matching task destinations across accent spellings.

[criterion:SYNC-FIX-53889] Preserve the first code block in review replies and comments.

[criterion:SYNC-FIX-49862] Show the latest GitHub commit first when timestamps match.

[criterion:SYNC-FIX-50418] Label unchanged lines in review comment ranges.

[criterion:SYNC-FIX-52292] Block stale edits of removed MCP servers.

[criterion:SYNC-FIX-52388] Keep a stale MCP editor from replacing a server with the same name.

[criterion:SYNC-FIX-52417] Block edits after the last selected environment removes a device host.

[criterion:SYNC-FIX-52916] Protect a replacement device host at the same SSH destination.

[criterion:SYNC-FIX-52334] Keep text generator edits from restoring removed generators.

[criterion:SYNC-FIX-51607] Ignore retired project icons inside source comments.

[criterion:SYNC-FIX-52267] Explain server interruptions on the next provider turn.

[criterion:SYNC-FIX-51711] Find an opened device by its original name on the requested host.

[criterion:SYNC-FIX-52837] Offer editor routes only on addresses with a listener.

[criterion:SYNC-FIX-52403] Load images from deeply nested workspace paths.

[criterion:SYNC-FIX-49822] Keep TeX source visible in prompts and typed review comments.

[criterion:SYNC-FIX-50273] Keep indentation in typed review comments.

[criterion:SYNC-FIX-51774] Keep a closed device picker closed while the device starts.

[criterion:SYNC-FIX-51821] Deliver a pending SnapShot to its promoted thread.

[criterion:SYNC-FIX-51930] Show reasons for disabled options that accept pointer events.

[criterion:SYNC-FIX-52599] Preserve JPG data images in notebook previews within the pixel limit.

[criterion:SYNC-FIX-53233] Respect manual collapse until Find navigates again.

[criterion:SYNC-FIX-53984] Keep the start of right-to-left stack titles visible.

[criterion:SYNC-FIX-54072] Match the direction of linked issue titles.

[criterion:SYNC-FIX-54118] Cancel unfinished image downloads when previews close.

[criterion:SYNC-FIX-39930] Resume Antigravity after a runtime restart.

[criterion:SYNC-FIX-51590] Settle late tool results on their original Pi turn.

[criterion:SYNC-FIX-53525] Keep steer replies visible across tool calls.

[criterion:SYNC-FIX-53846] Offer self updates only to supported Pi installs.

[criterion:SYNC-FIX-54069] Resolve provider updates behind an Omarchy account dispatcher.

[criterion:SYNC-FIX-51606] Keep provider reads independent of batched log writes.

[criterion:SYNC-FIX-51462] Prefer system PowerShell for Windows device startup.

[criterion:SYNC-FIX-52014] Resume slow runtime downloads without discarding received bytes.

[criterion:SYNC-FIX-52714] Isolate terminal fixtures from host processes.

[criterion:SYNC-FIX-53373] Avoid a redundant wake after the agent merges a pull request.

[criterion:SYNC-FIX-54027] Reserve the service home during a legacy update.

[criterion:SYNC-FIX-52597] Preserve thread activity time during cleanup and recovery.

[criterion:SYNC-FIX-49976] Keep modified Enter from sending review comments.

[criterion:SYNC-FIX-52965] Keep modified Enter from confirming workflow answers.

[criterion:SYNC-FIX-50216] Keep navigation keys separate from letter shortcuts.

[criterion:SYNC-FIX-50258] Leave browser shortcuts to the app outside the browser panel.

[criterion:SYNC-FIX-51761] Use the current keyboard layout for each terminal key.

[criterion:SYNC-FIX-53244] Prefer typed shortcut symbols on Japanese keyboards.

[criterion:SYNC-FIX-53429] Resolve shifted brackets on Japanese and Brazilian keyboards.

[criterion:SYNC-FIX-51019] Mark a steer at the prompt where Pi reads it.

[criterion:SYNC-FIX-52807] Replace Pi after a rejected session switch.

[criterion:SYNC-FIX-52911] Keep delegated Pi sessions alive for completion wakes.

[criterion:SYNC-FIX-53371] Use session hook handling for Pi model changes.

[criterion:SYNC-FIX-48039] Discover effort levels on other Antigravity models.

[criterion:SYNC-FIX-50285] Use the request for imported Claude project titles.

[criterion:SYNC-FIX-53651] Exclude leading Claude reminders from imported titles.

[criterion:SYNC-FIX-52635] Resolve Codex temporary files through symbolic links.

[criterion:SYNC-FIX-50554] Skip POSIX process groups during Codex probe cleanup on Windows.

[criterion:SYNC-FIX-50937] Retain built-in Codex commands before and after failed checks.

[criterion:SYNC-FIX-49890] Keep review replies when a background refresh changes the diff.

[criterion:SYNC-FIX-50011] Keep edits to review comments when the diff changes.

[criterion:SYNC-FIX-50453] Accept GitCafe checkout commands in pull request links.

[criterion:SYNC-FIX-50623] Ignore backtick fences with an invalid info string.

[criterion:SYNC-FIX-50769] Replace multiple typed authors when the user selects an author.

[criterion:SYNC-FIX-53046] Search for quoted pull request phrases as literal text.

[criterion:SYNC-FIX-52924] Offer checkout again after a prompt link checkout fails.

[criterion:SYNC-FIX-51340] Keep an open review comment on its original quote after a refresh.

[criterion:SYNC-FIX-51484] Move queued review comments and their composer labels with the quoted lines.

[criterion:SYNC-FIX-52406] Use the current recording when inline audio replays a replaced workspace file.

[criterion:SYNC-FIX-51308] Drive virtualized drags by row distance on slow runners.

[criterion:SYNC-FIX-51781] Apply draft conditions to command palette shortcuts.

[criterion:SYNC-FIX-51780] Apply draft conditions to new local thread shortcuts.

[criterion:SYNC-FIX-51778] Start a thread in the project selected in the sidebar.

[criterion:SYNC-FIX-52359] Ignore the diff shortcut when there is no diff to show.

[criterion:SYNC-FIX-52915] Keep stale repository diffs closed after removal.

[criterion:SYNC-FIX-53257] Keep hidden agent tabs out of the browser shortcut.

[criterion:SYNC-FIX-53739] Forward shifted bracket shortcuts from rendered documents.

[criterion:SYNC-FIX-51595] Keep footnote order across media tables in pull requests.

[criterion:SYNC-FIX-52438] Omit footnotes from collapsed review comments.

[criterion:SYNC-FIX-53645] Keep words separate across HTML breaks in comment links.

[criterion:SYNC-FIX-53926] Separate image descriptions from adjacent words in collapsed comments.

[criterion:SYNC-FIX-52551] Expand GitHub emoji in linked comments outside code.

[criterion:SYNC-FIX-50266] Keep Windows file patterns in thought previews.

[criterion:SYNC-FIX-50788] Keep underscores inside italic identifiers in thought previews.

[criterion:SYNC-FIX-50858] Keep link labels when a destination contains parentheses.

[criterion:SYNC-FIX-50363] Search move destinations and keep the dialog within the viewport.

[criterion:SYNC-FIX-50393] Match equivalent Unicode text in project titles and folders.

[criterion:SYNC-FIX-51088] Find project destinations without typing Latin accents.

[criterion:SYNC-FIX-51509] Find mobile projects and folders without typing Latin accents.

[criterion:SYNC-FIX-51661] Find issue labels and people without changing the selected names.

[criterion:SYNC-FIX-51927] Match pull request labels by name and description on both clients.

[criterion:SYNC-FIX-52201] Find settings scopes without typing Latin accents.

[criterion:SYNC-FIX-52211] Find accented mobile ZIP paths inside collapsed folders.

[criterion:SYNC-FIX-52320] Match advanced theme colors across Latin accents.

[criterion:SYNC-FIX-52648] Match voice languages without typing Latin accents.

[criterion:SYNC-FIX-52671] Keep the OpenRouter model search when the catalog reloads.

[criterion:SYNC-FIX-52815] Clear the project search before Escape closes the move dialog.

[criterion:SYNC-FIX-50129] Let Claude accept follow-ups during automatic compaction.

[criterion:SYNC-FIX-50194] Show Claude subagent effort from the first reply.

[criterion:SYNC-FIX-50227] Remember a missing Claude conversation between sessions.

[criterion:SYNC-FIX-50903] Keep Claude running for pending session cron jobs.

[criterion:SYNC-FIX-51023] End Claude startup when it requests a reply.

[criterion:SYNC-FIX-50823] Keep a pending Claude completion across project folder changes.

[criterion:SYNC-FIX-52609] Show Claude workflow activity between snapshots.

[criterion:SYNC-FIX-53529] Keep the provider error on failed Claude web searches.

[criterion:SYNC-FIX-49968] Fetch missing history from a renamed Git remote.

[criterion:SYNC-FIX-50112] Refuse a move that would leave edits in a tracked repository.

[criterion:SYNC-FIX-50135] Keep staged content separate from later edits during a move.

[criterion:SYNC-FIX-50859] Preserve unstaged changes to ignored files that Git tracks.

[criterion:SYNC-FIX-50647] Refuse a move with unresolved file conflicts.

[criterion:SYNC-FIX-50611] Try the next Git remote after a fetch timeout.

[criterion:SYNC-FIX-51562] Leave a checked out branch with its current worktree.

[criterion:SYNC-FIX-53822] Show one minute until the usage limit resets.

[criterion:SYNC-FIX-52384] Keep the query and fragment in Codex web citations.

[criterion:SYNC-FIX-51146] Highlight CUDA sources and headers on both clients.

[criterion:SYNC-FIX-50979] Preserve complete characters in provider badges.

[criterion:SYNC-FIX-50371] Match equivalent accents in provider model names and IDs.

[criterion:SYNC-FIX-53916] Open the visible image in a stack of gallery slides.

[criterion:SYNC-FIX-49897] Keep literal markup and Windows paths in thread links.

[criterion:SYNC-FIX-50438] Avoid splitting flags and joined emoji in workflow links.

[criterion:SYNC-FIX-50773] Keep blank lines inside fenced workflow examples.

[criterion:SYNC-FIX-51330] Keep task edits while the selected environment reconnects.

[criterion:SYNC-FIX-51469] Match quoted task destination titles without their delimiters.

[criterion:SYNC-FIX-53452] Find scheduled task destinations by title words in any order.

[criterion:SYNC-FIX-53730] Show whole seconds until the paused workflow resumes.

[criterion:SYNC-FIX-53892] Restore the saved checkout when a task returns to its project.

[criterion:SYNC-FIX-54163] Suggest the next whole local hour for a one-time task.

[criterion:SYNC-FIX-49811] Group Antigravity usage windows by model family.

[criterion:SYNC-FIX-51384] Learn Antigravity thinking options from live sessions.

[criterion:SYNC-FIX-52124] Recover silent Antigravity prompts and resume interrupted turns.

[criterion:SYNC-FIX-54107] Close Pi subagents after a refused launch.

[criterion:SYNC-FIX-49972] Recover a workflow interrupted before dispatch.

[criterion:SYNC-FIX-50075] Prevent a cancelled workflow from starting.

[criterion:SYNC-FIX-50546] Release finished workflow recovery IDs.

[criterion:SYNC-FIX-50959] Disable a scheduled task after its thread moves.

[criterion:SYNC-FIX-51889] Find a free branch name after 101 scheduled task runs.

[criterion:SYNC-FIX-52409] Clear the workflow save status when the file changes or fails.

[criterion:SYNC-FIX-52154] Remove linked worktrees in a separate process.

[criterion:SYNC-FIX-53508] Restore worktree files when removal fails.

[criterion:SYNC-FIX-50260] Keep single tildes in user minimap text.

[criterion:SYNC-FIX-51614] Keep the latest meaningful reply in each turn.

[criterion:SYNC-FIX-52498] Preserve literal chip and quote punctuation in the minimap.

[criterion:SYNC-FIX-52707] Navigate before closing the narrow settings search.

[criterion:SYNC-FIX-52741] Close compact search before dismissing Settings.

[criterion:SYNC-FIX-53204] Omit standalone alert labels from minimap text.

[criterion:SYNC-FIX-53218] Clear hidden results when Settings narrows.

[criterion:SYNC-FIX-53280] Handle Escape on the settings search Clear button.

[criterion:SYNC-FIX-53314] Keep the text inside inline HTML together.

[criterion:SYNC-FIX-53407] Read Codex labels in minimap previews and turn announcements.

[criterion:SYNC-FIX-53641] Join text in unwrapped inline HTML.

[criterion:SYNC-FIX-53750] Keep summaries and definition text together without merging paragraphs.

[criterion:SYNC-FIX-52052] Keep the Codex directory watch after a permissions update.

[criterion:SYNC-FIX-52537] Stop busy Codex probe helpers when the provider closes.

[criterion:SYNC-FIX-50674] Disable inherited Daybreak for Codex text generation.

[criterion:SYNC-FIX-52846] Route review guides to an agent with checkout access.

[criterion:SYNC-FIX-53561] Set download timeouts for Homebrew provider updates.

[criterion:SYNC-FIX-40919] Send the Anthropic speed field for Pi Fast mode.

[criterion:SYNC-FIX-49836] List terminal sessions before project scripts.

[criterion:SYNC-FIX-51096] Open terminals during a Git action in the same checkout.

[criterion:SYNC-FIX-50648] Replay missed terminal queries after a viewer catches up.

[criterion:SYNC-FIX-51771] Preserve the terminal underline color.

[criterion:SYNC-FIX-51810] Cancel split terminal pastes on raw and Kitty interrupts.

[criterion:SYNC-FIX-52146] Clip block cursor text and retain hovered link underlines.

[criterion:SYNC-FIX-52408] Open nested clones at their project folder before copying files.

[criterion:SYNC-FIX-51655] Wait for the new clone when a project ID is reused.

[criterion:SYNC-FIX-52936] Apply one case rule to all matching file previews.

[criterion:SYNC-FIX-52786] Preserve text selection with Shift+Home and Shift+End in the palette.

[criterion:SYNC-FIX-53242] Keep Unicode characters whole in file result highlights.

[criterion:SYNC-FIX-50269] Rank exact message phrases between whole names and partial matches.

[criterion:SYNC-FIX-50340] Find both Greek sigma forms at the end of a short word.

[criterion:SYNC-FIX-52142] Start Find at the hit shown in the search snippet.

[criterion:SYNC-FIX-51406] Keep secondary palette rows below exact message phrases.

[criterion:SYNC-FIX-52263] Prefer a prefix when Find cannot locate a whole word.

[criterion:SYNC-FIX-52366] Keep message phrases inside one paragraph.

[criterion:SYNC-FIX-53011] Choose the longest search word visible in the snippet.

[criterion:SYNC-FIX-53091] Rank linked issues and pull requests above ordinary mentions.

[criterion:SYNC-FIX-51835] Resume Codex child threads after a server restart.

[criterion:SYNC-FIX-53953] Page through long inherited turns in thread forks.

[criterion:SYNC-FIX-53965] Show resumed native child activity until work ends.

[criterion:SYNC-FIX-54052] Capture the checkpoint when a turn fails.

[criterion:SYNC-FIX-53369] Reject later messages after an empty worktree launch fails.

[criterion:SYNC-FIX-50153] Remove merged task folders with nested Git links.

[criterion:SYNC-FIX-50792] Run approved teardown before removing nested checkouts.

[criterion:SYNC-FIX-50789] Retain nested checkout records until their parent goes.

[criterion:SYNC-FIX-51541] Verify detached review commits before cleanup.

[criterion:SYNC-FIX-52078] Handle large Git output and offer cleanup for archived threads.

[criterion:SYNC-FIX-53840] Keep ignored files when rollback recreates a checkout.

[criterion:SYNC-FIX-48575] Load the schedule editor only in settings.

[criterion:SYNC-FIX-49476] Load the snooze calendar only when the dialog opens.

[criterion:SYNC-FIX-52901] Avoid another render when a draft clears after a branch warning.

[criterion:SYNC-FIX-51675] Keep mid-line HTML blocks together as replies stream.

[criterion:SYNC-FIX-52291] Respect escaped backticks before streamed details blocks.

[criterion:SYNC-FIX-52664] Decode plan headings and keep authored Markdown in previews.

[criterion:SYNC-FIX-52909] Omit pronunciation runs from spreadsheet text.

[criterion:SYNC-FIX-52923] Recognize a dashed filename before a dash joins it to prose.

[criterion:SYNC-FIX-52908] Escape Markdown destinations when users copy a file link.

[criterion:SYNC-FIX-53852] Close raw anchors at Markdown links and footnote references.

[criterion:SYNC-FIX-52819] Follow heading links to unmounted Markdown rows.

[criterion:SYNC-FIX-52927] Number repeated headings across virtual rows.

[criterion:SYNC-FIX-53186] Reserve explicit identifiers before assigning heading slugs.

[criterion:SYNC-FIX-53085] Open descriptive file links from their visible labels.

[criterion:SYNC-FIX-51292] Keep the agent process during ACP rollback on the same thread.

[criterion:SYNC-FIX-52428] Show standard ACP v2 subagents across registry agents.

[criterion:SYNC-FIX-52163] Keep an Antigravity coordinator active while swarm workers progress.

[criterion:SYNC-FIX-50434] Retain ACP sessions until all prompt calls settle.

[criterion:SYNC-FIX-53401] Refresh OpenCode context limits before a turn completes.

[criterion:SYNC-FIX-54022] Hide unpublished Pi blocks that contain only whitespace.

[criterion:SYNC-FIX-50718] Move the recorded custom command after a remote update.

[criterion:SYNC-FIX-52834] Repoint legacy links through the same CoCode home.

[criterion:SYNC-FIX-51324] Refresh existing scripts across linked CoCode homes.

[criterion:SYNC-FIX-51325] Remove older commands that lack launcher records.

[criterion:SYNC-FIX-51323] Move scripts through linked homes after a remote update.

[criterion:SYNC-FIX-51335] Replace earlier runtimes on the macOS service path.

[criterion:SYNC-FIX-51345] Start service shells on the current runtime.

[criterion:SYNC-FIX-52096] Limit boot log growth for older service launchers.

[criterion:SYNC-FIX-52836] Use the selected CoCode home for macOS service commands.

[criterion:SYNC-QUOTE-KEYBOARD] Keep keyboard selections after a late browser caret event.

[criterion:SYNC-FIX-51195] Show Codex hook warnings in the matching thread.

[criterion:SYNC-FIX-52483] Stream repeated Codex replies with no message phase.

[criterion:SYNC-FIX-52769] Respect a new block when starting a Codex goal.

[criterion:SYNC-FIX-52884] Preserve thread IDs for project MCP servers.

[criterion:SYNC-FIX-53783] Record model changes from the Codex resume response.

[criterion:SYNC-FIX-52509] Keep active Codex goals across a restart and release stopped loads.

[criterion:SYNC-FIX-53834] Recover an accepted Codex prompt from a late websocket interrupt.

[criterion:SYNC-FIX-50729] Hold a queued task if deletion begins during checkout.

[criterion:SYNC-FIX-50863] Return to the last chat when switching tabs on iPhone.

[criterion:SYNC-FIX-51193] Hide stale offline pull requests after a live repository answer.

[criterion:SYNC-FIX-51371] Read quoted attributes in Markdown fold titles.

[criterion:SYNC-FIX-51386] Choose an installed provider for an unused startup thread.

[criterion:SYNC-FIX-51682] Restore the back gesture when a form guard clears.

[criterion:SYNC-FIX-52113] Skip disabled providers when choosing the first thread model.

[criterion:SYNC-FIX-52144] Request archives from enabled and connected environments.

[criterion:SYNC-FIX-50625] Confirm a move after removing its checkout.

[criterion:SYNC-FIX-50633] Recover moves that finish during the startup scan.

[criterion:SYNC-FIX-50652] Allow other threads to move while one waits.

[criterion:SYNC-FIX-51569] Check the source commit before offering destinations.

[criterion:SYNC-FIX-52241] Report failed moves to the requesting agent.

[criterion:SYNC-FIX-50439] Honor normal weight and style on document headings.

[criterion:SYNC-FIX-52074] Allow a TIFF strip per image row.

[criterion:SYNC-FIX-52101] Keep emoji and Indic joiners together in Word previews.

[criterion:SYNC-FIX-52236] Decode legacy text across full file downloads.

[criterion:SYNC-FIX-52374] Show notebooks and RTF files inside archives.

[criterion:SYNC-FIX-52494] Remove saved terminal escapes from notebook output.

[criterion:SYNC-FIX-52688] Read Word text boxes in logical order on separate lines.

[criterion:SYNC-FIX-52879] Account for typed arrays in the TIFF metadata limit.

[criterion:SYNC-FIX-53063] Ignore scrollbar clicks when opening spreadsheet links.

[criterion:SYNC-FIX-53112] Move out of merged spreadsheet cells after a drag.

[criterion:SYNC-FIX-53111] Truncate spreadsheet text at a grapheme boundary.

[criterion:SYNC-FIX-50837] Keep idle Pi sessions available for prompt cache refresh.

[criterion:SYNC-FIX-50992] Time branch generation after ACP Registry startup.

[criterion:SYNC-FIX-52343] Show OpenCode context usage while the turn runs.

[criterion:SYNC-FIX-53387] Show Pi extension output after a turn ends.

[criterion:SYNC-FIX-53485] Release queued Antigravity turns while background commands run.

[criterion:SYNC-FIX-53768] Mark a steer read after a step with only tools.

[criterion:SYNC-FIX-49833] Show native paths and commands in ACP approval cards.

[criterion:SYNC-STARTUP-51386-WEB] Choose an installed agent for an unused server thread.

[criterion:SYNC-FIX-53076] Keep conflicting typed authors from restoring a saved filter.

[criterion:SYNC-FIX-50237] Track each queued remote follow-up through its own result.

[criterion:SYNC-FIX-50618] Keep other runs safe when a queued cancellation loses its status read.

[criterion:SYNC-FIX-50635] Attribute a link answer to the run that requested it.

[criterion:SYNC-FIX-50798] Read the last answer from peers that support waits for a specific run.

[criterion:SYNC-FIX-52180] Cancel only the queued follow-up beyond the recent runs page.

[criterion:SYNC-FIX-49988] Show the current name of the linked caller after a rename.

[criterion:SYNC-FIX-50687] Find transcription models by their displayed language names.

[criterion:SYNC-FIX-50694] Retry failed transcription model requests.

[criterion:SYNC-FIX-51161] Show cached threads while connections confirm their state.

[criterion:SYNC-FIX-50577] Cancel attachment sharing as a sheet closes.

[criterion:SYNC-FIX-52251] Use the app locale for reclaimed database space.

[criterion:SYNC-FIX-50702] Clear saved activity preferences after device registration fails.

[criterion:SYNC-FIX-50632] Allow a thread move while another environment catches up.

[criterion:SYNC-FIX-49955] Return status before the background Git repack ends.

[criterion:SYNC-FIX-50419] Resolve relative Git worktree pointers from the physical checkout.

[criterion:SYNC-FIX-50904] Keep setup progress and output on grapheme boundaries.

[criterion:SYNC-FIX-51212] Restore scratch threads when a slow Git check recovers.

[criterion:SYNC-FIX-51493] Compare worktree paths in one Unicode form on macOS.

[criterion:SYNC-FIX-51904] Let Git finish large worktree checkouts.

[criterion:SYNC-FIX-52950] Serialize manual and automatic Git pulls in each checkout.

[criterion:SYNC-FIX-51510] Resolve thread title links before Chinese and Japanese punctuation.

[criterion:SYNC-FIX-51602] Show PDM, Swift and Terraform lockfiles after source files.

[criterion:SYNC-FIX-50787] Wait for the tasks of the requested run and its restarts.

[criterion:SYNC-FIX-50973] Follow a queued message to the run that answers it.

[criterion:SYNC-FIX-52745] Close every open follow-up after a shared wake.

[criterion:SYNC-FIX-50967] Keep image paths in HTML text and labels.

[criterion:SYNC-FIX-51756] Preview JFIF photos as JPEG images.

[criterion:SYNC-FIX-52639] Keep literal emphasis and code marks in image text.

[criterion:SYNC-FIX-52666] Preserve references and backslashes in copied image paths.

[criterion:SYNC-FIX-52721] Keep literal brackets and line breaks in copied images.

[criterion:SYNC-FIX-53258] Keep a title with an empty image source.

[criterion:SYNC-FIX-53346] Keep dollar signs in copied image text.

[criterion:SYNC-FIX-50115] Keep the GitLab origin fork as the merge request source.

[criterion:SYNC-FIX-50405] Open GitCafe issues with encoded repository names.

[criterion:SYNC-FIX-51273] Preview pull requests under the current folder project.

[criterion:SYNC-FIX-52308] Preserve the full Forgejo repository path in prompt links.

[criterion:SYNC-FIX-52376] Reuse an existing watch link after a repository rename.

[criterion:SYNC-FIX-53814] Match the requested base before opening or drafting a pull request.

[criterion:SYNC-FIX-51894] Separate requested pull request credits from implementation metadata.

[criterion:SYNC-FIX-47720] Identify the GitHub account when a repository cannot be read.

[criterion:SYNC-FIX-53574] Keep the host awake while a pull request watch waits for checks.

[criterion:SYNC-FIX-51155] Carry pushed Git LFS pointers and nested subagent work when moving a thread.

[criterion:SYNC-FIX-49915] Round exact half steps up in compact line counts.

[criterion:SYNC-FIX-49960] Use the selected decimal separator for compact diff counts.

[criterion:SYNC-FIX-50182] Format fractional agent hours in the selected locale.

[criterion:SYNC-FIX-50123] Show the prompt length limit in the selected locale.

[criterion:SYNC-FIX-52668] Fill the usage chart for costs below one dollar.

[criterion:SYNC-FIX-50091] Close the streamed select menu when the page scrolls.

[criterion:SYNC-FIX-50219] Keep Alt+Enter for editing guest messages.

[criterion:SYNC-FIX-50301] Let focused large files and tables keep both paging keys.

[criterion:SYNC-FIX-50397] Keep auto-settle edits open during text composition.

[criterion:SYNC-FIX-50449] Release timeline follow on Shift+Space.

[criterion:SYNC-FIX-50526] Let data and PDF previews keep keyboard paging.

[criterion:SYNC-FIX-50672] Let documents and slides keep keyboard paging.

[criterion:SYNC-FIX-50803] Let diffs and read-only source keep keyboard paging.

[criterion:SYNC-FIX-51427] Send with Ctrl or Cmd plus Enter when a composer menu is open.

[criterion:SYNC-FIX-51641] Let the pull request Code tab keep keyboard paging.

[criterion:SYNC-FIX-51869] Keep held page keys moving in the requested direction.

[criterion:SYNC-PERF-50074] Index shortcuts and track the command palette popup.

[criterion:SYNC-PERF-50077] Defer shortcut context until a handler needs it.

[criterion:SYNC-PERF-52080] Skip unused script bindings and preserve primary app shortcuts.

[criterion:SYNC-FIX-53370] Keep primary thread actions visible and group related commands.

[criterion:SYNC-FIX-54174] Distinguish multiple choice questions and omit repeated headings.

[criterion:SYNC-FIX-52326] Apply the selected font to semibold labels.

[criterion:SYNC-FIX-49867] Serialize project folder scans across roots.

[criterion:SYNC-FIX-50037] Keep listening agent servers alive during idle session release.

[criterion:SYNC-FIX-50088] Check each listener owner before combining shared ports.

[criterion:SYNC-FIX-50583] Read the server ownership lock asynchronously.

[criterion:SYNC-FIX-50726] Explain why agent scopes are unavailable.

[criterion:SYNC-FIX-51107] Read memory pressure from the server control group without an agent slice.

[criterion:SYNC-FIX-51700] Avoid device notifications in the Linux sleep inhibitor.

[criterion:SYNC-FIX-51796] Exclude helper listeners in the agent process group.

[criterion:SYNC-FIX-52475] Read I/O pressure from the active control group.

[criterion:SYNC-FIX-52588] Bound native workspace reads across content and metadata.

[criterion:SYNC-FIX-49903] Restore links to older workflow parents.

[criterion:SYNC-FIX-50374] Show the modified Enter shortcut while the workflow reason has focus.

[criterion:SYNC-FIX-51940] Open a workflow definition on its own host.

[criterion:SYNC-FIX-52360] Copy workflow paths without the Clipboard API.

[criterion:SYNC-FIX-53545] Keep Back available on workflow links with a trailing slash.

[criterion:SYNC-FIX-50749] Continue the latest run of a fresh schedule.

[criterion:SYNC-FIX-50969] Preserve the manual conversation after a schedule starts fresh.

[criterion:SYNC-FIX-52386] Return the prompt only for a named task in the schedule list.

[criterion:SYNC-FIX-52785] Preserve large integer IDs in webhook expressions.

[criterion:SYNC-FIX-50303] Send pull request watch results to an active goal.

[criterion:SYNC-FIX-51994] Recover delegated results that the provider dropped unread.

[criterion:SYNC-FIX-51643] Match machine mentions across accents and apostrophes.

[criterion:SYNC-FIX-52077] Place context chips after closing code fences.

[criterion:SYNC-FIX-52188] Let Escape close the picker from a favorite star.

[criterion:SYNC-FIX-52717] Resume minimap navigation at the current turn after Escape.

[criterion:SYNC-FIX-52775] Clear Select All with the first click in a source preview.

[criterion:SYNC-FIX-52795] Keep the storage age field open during composition.

[criterion:SYNC-FIX-53107] Return focus to the project action opener.

[criterion:SYNC-FIX-53405] Keep long tilde runs literal in the composer.

[criterion:SYNC-FIX-53533] Reuse folded paste names after the draft releases them.

[criterion:SYNC-FIX-53781] Recover focus in the original chat.

[criterion:SYNC-FIX-53962] Cite an active reply selection from a focused composer.

[criterion:SYNC-FIX-50333] Refuse live answers with an unknown question id.

[criterion:SYNC-FIX-52085] Hold agent steering while a provider turn waits for a question.

[criterion:SYNC-FIX-50222] Reserve visible answer digits before the composer handles them.

[criterion:SYNC-FIX-37353] Select an option with a modifier while typing an answer.

[criterion:SYNC-FIX-52350] Show provider subagents as read only before a send.

[criterion:SYNC-FIX-53966] Prefer starred models when delegating to a new provider.

[criterion:SYNC-FIX-53983] Return launch options for linked tasks.

[criterion:SYNC-FIX-49806] Offer one new chat action across workspace tabs.

[criterion:SYNC-SEGMENTS-52144] Share space between labels and align the selection in both reading directions.

[criterion:SYNC-FIX-49762] Edit the first handoff prompt after a failed run without restoring files.

[criterion:SYNC-FIX-49964] Retire plans and tasks from discarded runs.

[criterion:SYNC-FIX-50794] Exclude discarded provider turns from context usage after rollback.

[criterion:SYNC-FIX-51694] Reuse the empty native session created by rollback.

[criterion:SYNC-FIX-53025] Exclude discarded legacy input from the recovery budget.

[criterion:SYNC-FIX-51205] Keep the provider session alive during baseline capture.

[criterion:SYNC-FIX-50780] Preserve the selected message while checkpoint capture defers its start.

[criterion:SYNC-FIX-51118] End busy sessions when a queued user message starts fresh.

[criterion:SYNC-SIDEBAR-49673] Keep the new chat action with the workspace list in split view.

[criterion:SYNC-OVERLAY-49673] Start the native sidebar closed after rotation.

[criterion:SYNC-FIX-50433] Keep whole graphemes in issue filters.

[criterion:SYNC-FIX-50567] Refresh issue lists after posting a comment.

[criterion:SYNC-FIX-52595] Show linked issues for plain folders.

[criterion:SYNC-FIX-52600] Put the caret after a pull request handoff.

[criterion:SYNC-FIX-50581] Search tracker assignees by email.

[criterion:SYNC-FIX-49919] Group pull request watches in activity labels.

[criterion:SYNC-FIX-52056] Hold a sidebar link preview in place.

[criterion:SYNC-FIX-51899] Open linked issues from the branch toolbar.

[criterion:SYNC-FIX-50527] Explain when a review selection has no anchor.

[criterion:SYNC-FIX-49809] Open linked requests from the mobile Git menu.

[criterion:SYNC-FIX-50688-SCROLL] Restore pull request folds and scroll after switching threads.

[criterion:SYNC-FIX-50400] Bound style summaries and values in preview annotations.

[criterion:SYNC-FIX-50553] Keep large preview selections within record limits.

[criterion:SYNC-FIX-50592] Keep whole graphemes in preview labels.

[criterion:SYNC-FIX-50615] Keep an active pick across same-document changes.

[criterion:SYNC-FIX-50431] Return a closed popup to the tab that opened it.

[criterion:SYNC-FIX-50640] Report a popup that loaded before adoption.

[criterion:SYNC-FIX-50478] Keep a closing desktop tab mounted without restoring its panel.

[criterion:SYNC-FIX-52434] Stop floating the browser already visible in the panel.

[criterion:SYNC-FIX-53149] Keep the active preview in step with the visible panel tab.

[criterion:SYNC-FIX-51333] Show a new address bar tab in its panel.

[criterion:SYNC-FIX-51341] Retain the file prompt after an upload fails.

[criterion:SYNC-FIX-51343] Preserve the locked viewport ratio across rounded resizes.

[criterion:SYNC-FIX-51660] Replace a selection with an attachment reference.

[criterion:SYNC-FIX-53795] Stop drawing when the image fails to load.

[criterion:SYNC-FIX-53878] Reserve queued attachment names for folded pastes.

[criterion:SYNC-FIX-52015] Confirm before replacing drafts with attachments.

[criterion:SYNC-FIX-52092] Protect images still in preparation from prompt links.

[criterion:SYNC-FIX-53032] Keep SVG upload status when the preview fails.

[criterion:SYNC-FIX-53677] Reject image attachments that cannot decode.

[criterion:SYNC-FIX-52456] Reuse existing draft references on a second paste.

[criterion:SYNC-FIX-52922] Compare attachment bytes before reusing a file reference.

[criterion:SYNC-FIX-53877] Check the complete image before attaching a small file.

[criterion:SYNC-FIX-53121] Show file cards above messages and retry failed uploads.

[criterion:SYNC-FIX-53713] Include image upload status in accessible names.

[criterion:SYNC-FIX-51284-LOCAL] Isolate peer name lookups from other network requests.

[criterion:SYNC-FIX-52654] Limit Windows lookup threads and stop idle workers.

[criterion:SYNC-FIX-50717] Keep disabled environments off after a host update.

[criterion:SYNC-FIX-51977] Wait for the catalog before showing an empty home.

[criterion:SYNC-FIX-52392] Match accented machine names in environment search.

[criterion:SYNC-FIX-50719] Refresh unchanged relay registrations on foreground checks.

[criterion:SYNC-FIX-51628] Preserve idle thread rows through reconnects.

[criterion:SYNC-FIX-51252] Refresh eligible provider health before reporting linked capabilities.

[criterion:SYNC-FIX-53817] Retry a backed-off relay after a fresh online check.

[criterion:SYNC-FIX-50728] Hide stale checks when the managed tunnel changes.

[criterion:SYNC-FIX-51568] Save automatic HTTP/2 fallback after registration and recover failed starts.

[criterion:SYNC-FIX-51572] Recognize repeated QUIC outages and handshake timeouts.

[criterion:SYNC-FIX-49993] Use the current delegation source label on linked threads.

[criterion:SYNC-FIX-51819] Watch for another device while onboarding shows an empty list.

[criterion:SYNC-FIX-53262] Reuse parsed diff patches and preserve file observers.

[criterion:SYNC-FIX-51203] Share concurrent Azure workflow reads and batch supported CLI operations.

[criterion:SYNC-FIX-48565] Defer issue and pull request panels until requested.

[criterion:SYNC-FIX-49477] Defer terminal, floating preview and review panels without stealing focus.

[criterion:SYNC-FIX-51877] Bound mounted project options and count duplicate names once.

[criterion:SYNC-FIX-50226] Load source control and issue tracker drivers on first use.

[criterion:SYNC-FIX-53262-WARM] Keep diff workers available during a short review break.

[criterion:SYNC-FIX-49837] Keep failed turns collapsible and their errors visible.

[criterion:SYNC-FIX-52794] Count work through the stop or cancellation.

[criterion:SYNC-FIX-53135] Show an interrupt result with the preceding work.

[criterion:SYNC-FIX-53138] Move the reply footer below the stop reason.

[criterion:SYNC-FIX-53157] Group completed child notifications with the launching turn.

[criterion:SYNC-FIX-51103] Release scroll follow during a text selection drag.

[criterion:SYNC-FIX-50871] Start an unsent side chat from a stable selection toolbar.

[criterion:SYNC-FIX-50946] Keep selected text while another side chat opens.

[criterion:SYNC-FIX-53062-COMMIT] Roll back a failed SQLite commit before the next write.

[criterion:SYNC-FIX-53062-POST] Register SQLite requests after the worker accepts them.

[criterion:SYNC-FIX-53062-UNREF] Release the idle checkpoint port after attaching listeners.

[criterion:SYNC-FIX-45709] Combine SQLite checkpoint notices within each 50 ms window.

[criterion:SYNC-FIX-53403] Recognize local paths with spaces after an explicit port.

[criterion:SYNC-FIX-51752] Share local wildcard history and icons with localhost.

[criterion:SYNC-FIX-52265] Stop queued browser launches when the profile closes.

[criterion:SYNC-FIX-52225] Trim preview expressions before checking their length.

[criterion:SYNC-FIX-50155] Warn when a connected desktop misses the preview tab.

[criterion:SYNC-FIX-53865] Keep local paths with spaces on the default port.

[criterion:SYNC-FIX-52734] Describe the HTML input as a complete document.

[criterion:SYNC-FIX-50651] Surface the server reason when a browser cannot start.

[criterion:SYNC-FIX-52822] Keep the same viewer when the preview grows.

[criterion:SYNC-FIX-51570] Ask before leaving a page with unsaved changes.

[criterion:SYNC-FIX-52379] Copy page selections over plain HTTP.

[criterion:SYNC-FIX-52413] Copy file paths over plain HTTP.

[criterion:SYNC-FIX-50322] Preserve Markdown code and autolinks inside link brackets.

[criterion:SYNC-FIX-52333] Escape table and math markers in thread titles.

[criterion:SYNC-FIX-53366] Keep longer URLs intact when they start with a thread address.

[criterion:SYNC-FIX-53431] Open links on known app origins as thread routes.

[criterion:SYNC-FIX-54101] Open a workflow run from a relative chat link.

[criterion:SYNC-FIX-49924] Show a load failure when an older thread is unavailable.

[criterion:SYNC-FIX-51093] Open a thread from an MCP app in the same environment.

[criterion:SYNC-FIX-51349] Keep the browser choice through the thread link redirect.

[criterion:SYNC-FIX-52235] Count the diagram source once while it loads.

[criterion:SYNC-FIX-52127] Start thread find at the earliest reply in view.

[criterion:SYNC-FIX-52499] Align the top of a match taller than the available space.

[criterion:SYNC-FIX-52522] Keep the selected occurrence when the theme changes.

[criterion:SYNC-FIX-48754] Resolve saved defaults to the listed model for requests, favorites and limits.

[criterion:SYNC-FIX-50785] Wait for profile MCP in the active Antigravity process.

[criterion:SYNC-FIX-51392] Wait for configured plugin MCP servers before the first prompt.

[criterion:SYNC-FIX-51783] Skip disabled or invalid Antigravity plugins during startup.

[criterion:SYNC-FIX-51858] Omit MCP servers that the same Antigravity profile already loads.

[criterion:SYNC-FIX-53053] Keep Antigravity limits with the permitted Google account.

[criterion:SYNC-FIX-54145] Preserve native Antigravity commands that share names with skills.

[criterion:SYNC-FIX-52990] Send signed phone samples to compatible hosts without widening them.

[criterion:SYNC-FIX-51612] Keep completed history out of thread deletion.

[criterion:SYNC-FIX-51651] Keep completed thread history out of project deletion.

[criterion:SYNC-FIX-51743] Omit checkpoint warnings for unsupported repositories.

[criterion:SYNC-FIX-51524] Continue when an optional discovered repository cannot check out.

[criterion:SYNC-FIX-53454] Retain worktrees that other threads use through symbolic links.

[criterion:SYNC-FIX-53726] Accept a worktree base found in a selected repository.

[criterion:SYNC-FIX-51768] Reflect changes to the offline thread queue across tabs.

[criterion:SYNC-FIX-52325] Send settlements from offline tabs once when another tab is live.

[criterion:SYNC-FIX-50776] Keep structured results in their own turn.

[criterion:SYNC-FIX-51434] Hide handoff when a fresh session has no conversation to transfer.

[criterion:SYNC-FIX-51717] Keep multiple model selections on a draft move between environments.

[criterion:SYNC-FIX-52297] Advance through the sidebar when settling from the thread menu.

[criterion:SYNC-FIX-52363] Retain a stashed thread mention until the destination can read it.

[criterion:SYNC-FIX-53764] Hide moved copies only after the live destination confirms removal.

[criterion:SYNC-FIX-52810] Advance through the sidebar when snoozing from the thread menu.

[criterion:SYNC-FIX-53414] Report newer edits only while the saved edit is still open.

[criterion:SYNC-FIX-53506] Place punctuation beside its word in table PNGs.

[criterion:SYNC-FIX-53799] Use fallback fonts for chart labels in slides.

[criterion:SYNC-FIX-51212-WIRE] Supply the settled scratch folder in the wire benchmark.

[criterion:SYNC-FIX-49834] Reuse a temporary tab while browsing files.

[criterion:SYNC-FIX-52021] Keep the panel layout through fullscreen video.

[criterion:SYNC-FIX-53191] Show the first video frame without advancing playback.

[criterion:SYNC-FIX-53270] Let idle desktop previews stop drawing.

[criterion:SYNC-FIX-50492] Copy images without focus and allow dragging loaded images.

[criterion:SYNC-FIX-52075] Hide unavailable desktop checks and keep other updates.

[criterion:SYNC-FIX-53920] Bound development restarts and preserve window focus.

[criterion:SYNC-FIX-49993-VIEW] Check both names in a delegated thread.

[criterion:SYNC-FIX-51628-VIEW] Avoid rendering unchanged sidebar rows.

[criterion:SYNC-FIX-52677] Interpolate low sample rates across microphone capture blocks.

[criterion:SYNC-FIX-53616] Request JSON from voice cleanup only when the runner needs it.

[criterion:SYNC-FIX-53894] Offer settings when no microphone is available.

[criterion:SYNC-FIX-53155] Clear the mobile silence note after one visible interval.

[criterion:SYNC-FIX-52134] Keep dictation with the original citation or pending question.

[criterion:SYNC-FIX-48472] Load earlier replies with the history page on compatible clients.

[criterion:SYNC-FIX-50456] Explain limits for ChatGPT connections and keep links with their provider.

[criterion:SYNC-FIX-52773] Retain the saved hidden model when a thread has started.

[criterion:SYNC-FIX-53973] Count provider updates once across machines.

[criterion:SYNC-FIX-53004] Keep unrelated host changes out of the open thread.

[criterion:SYNC-FIX-53774] Show the instance name while a provider starts.

[criterion:SYNC-FIX-52182] Keep a new worktree base across a change of machine.

[criterion:SYNC-FIX-49824] Open the goal objective and usage from an active thread.

[criterion:SYNC-FIX-50146] Show the Windows folder name on composer chips.

[criterion:SYNC-FIX-50559] Highlight file names typed without accents.

[criterion:SYNC-FIX-51919] Keep Korean and Japanese highlights across canonical spellings.

[criterion:SYNC-FIX-52094] Open exact paths from the commit dialog.

[criterion:SYNC-FIX-53812] Keep typed spaces and case in file search.

[criterion:SYNC-FIX-53392] Keep accented and non-Latin plan titles within the filename limit.

[criterion:SYNC-FIX-50347] Match equivalent theme names in the editor.

[criterion:SYNC-FIX-52027] Find worktree repositories typed without accents.

[criterion:SYNC-FIX-51520] Use the scoped checkout name in project settings.

[criterion:SYNC-FIX-53398] Match exact worktree cleanup titles in search.

[criterion:SYNC-FIX-53821] Count the server filter only when visible.

[criterion:SYNC-FIX-50772] Bound the backlog for slow VCS subscribers.

[criterion:SYNC-FIX-51034] Detect viewport heights after CSS comments and slashes.

[criterion:SYNC-FIX-51769] Reopen the icon cache when the browser closes it.

[criterion:SYNC-FIX-51830] Read MCP app notes on SQLite 3.51.

[criterion:SYNC-FIX-51898] Sample idle VCS polls and restore the interval on changes.

[criterion:SYNC-FIX-52157] Name the endpoint in environment request traces.

[criterion:SYNC-FIX-52178] Keep client disconnects out of request failure logs.

[criterion:SYNC-FIX-52266] Report the remaining snooze when a watch stops.

[criterion:SYNC-FIX-52390] Keep browser traces after a remote collector failure.

[criterion:SYNC-FIX-52562] Require the instance ID in advertised model overrides.

[criterion:SYNC-FIX-45070] Reclaim the home of a compatible SSH server.

[criterion:SYNC-FIX-51815] Recognize SSH records that appear during startup.

[criterion:SYNC-FIX-51816] Keep desktop activation available through Welcome.

[criterion:SYNC-FIX-51339] Update all matching generated launchers.

[criterion:SYNC-FIX-53400] Give the first slow login shell time to answer.

[criterion:SYNC-FIX-52512] Preserve the original desktop launch failure.

[criterion:SYNC-FIX-52399] Report missing script interpreters at spawn.

[criterion:SYNC-FIX-53073] Spare macOS applications and helpers after Claude exits.

[criterion:SYNC-FIX-49940] Stop the agent when the user cancels triage.

[criterion:SYNC-FIX-49813] Set the Linux process name without replacing CLI arguments.

[criterion:SYNC-FIX-51317] Report rejected settings in doctor.

[criterion:SYNC-FIX-52147] Show pending checkout settings in save order.

[criterion:SYNC-FIX-52803] Show saved project icons outside the preset list.

[criterion:SYNC-FIX-52870] Keep custom emoji and preset selections in sync.

[criterion:SYNC-FIX-52913] Keep the selected icon when search clears.

[criterion:SYNC-FIX-52919] Block saves after the last Expo host disappears.

[criterion:SYNC-FIX-52921] Update existing text generators when the server supports it.

[criterion:SYNC-FIX-52335] Keep snooze drafts on unchanged rows.

[criterion:SYNC-FIX-52872] Reject invalid snooze durations on submit.

[criterion:SYNC-FIX-51962] Allow notification settings without Web Audio.

[criterion:SYNC-FIX-51636] Validate usage endpoints on older browsers.

[criterion:SYNC-FIX-50685] Keep automatic pricing when a shared cache price clears.

[criterion:SYNC-FIX-50692] Allow destination changes before price entry.

[criterion:SYNC-FIX-52387] Read dotted form fields in webhooks.

[criterion:SYNC-FIX-52482] Read repeated bracketed form fields by name.

[criterion:SYNC-FIX-52930] Preserve large integers in webhook objects and arrays.

[criterion:SYNC-FIX-48506] Send previews of settled work and load full details on demand.

[criterion:SYNC-FIX-50815] Keep whole characters at the end of a reasoning preview.

[criterion:SYNC-FIX-50828] Keep the text after a long link in a subagent preview.

[criterion:SYNC-FIX-53238] Report when a provider reads a steer.

[criterion:SYNC-FIX-53671] Match a quoted key to one pending question.

[criterion:SYNC-FIX-52143] Bound thread waits and trim repeated details from thread reads.

[criterion:SYNC-FIX-54111] Skip queued steering on a nested turn without a projection.

[criterion:SYNC-FIX-47946] Keep delegated usage limit recovery through automatic settlement.

[criterion:SYNC-FIX-53385] Apply current worktree permissions to repository hooks.

[criterion:SYNC-FIX-51233] Describe additions and deletions for screen readers.

[criterion:SYNC-FIX-51331] Cancel pending diff jumps on manual input.

[criterion:SYNC-FIX-51347] Reveal offscreen diff files after they load.

[criterion:SYNC-FIX-51463] Describe changes to included commit files.

[criterion:SYNC-FIX-51487] Restore branch selection after a tool call rolls back.

[criterion:SYNC-FIX-52394] Preserve numeric suffixes when opening preview files.

[criterion:SYNC-FIX-52481] Open diff files by their exact paths.

[criterion:SYNC-FIX-52517] Stop partial review reads at the patch limit.

[criterion:SYNC-FIX-53183] Retain Unicode changes when hiding whitespace.

[criterion:SYNC-FIX-53845] Show mixed source control writer models.

[criterion:SYNC-FIX-54176] Recognize the first local run in a paged fork.

[criterion:SYNC-FIX-52663] Preserve complete characters in tracked folder names.

[criterion:SYNC-FIX-52689] Keep joined emoji together in shortened labels.

[criterion:SYNC-FIX-52711] Keep closing quotes next to file chips.

[criterion:SYNC-FIX-52752] Group punctuation with an isolated emphasized file chip.

[criterion:SYNC-WORK-HISTORY] Measure the requested work history page.

[criterion:SYNC-EDITOR-ISOLATION] Isolate editor discovery from installed applications.

[criterion:SYNC-FIX-51914] Replay backspaces and horizontal cursor moves in notebook output.

[criterion:SYNC-FIX-51924] Ignore non-message events in MCP responses.

[criterion:SYNC-FIX-52631] Start a JetBrains executable beside the Windows launcher.

[criterion:SYNC-FIX-52729] Keep whole graphemes at the writing instruction limit.

[criterion:SYNC-FIX-52808] Preserve spaces in project icon paths.

[criterion:SYNC-FIX-52873] Recognize continued imports after local runs.

[criterion:SYNC-FIX-53113] Preserve spaces in directory listings.

[criterion:SYNC-FIX-53425] Start a line on vertical tabs and form feeds.

[criterion:SYNC-FIX-45690] Read container I/O pressure before host pressure.

[criterion:SYNC-FIX-53733] Keep Windows drive discovery across sample deadlines.

[criterion:SYNC-FIX-54142] Verify the published branch when local tracking is missing.

[criterion:SYNC-FIX-51218] Ignore sidebar drops from portals.

[criterion:SYNC-FIX-51814] Clone prompt links on the only available machine.

[criterion:SYNC-FIX-52424] Keep automatic selection for remote base branches.

[criterion:SYNC-FIX-52851] Show the clone choice again on return.

[criterion:SYNC-FIX-52906] Close clone notifications after the snapshot expires.

[criterion:SYNC-FIX-53023] Wait for titles before listing missing transfers.

[criterion:SYNC-FIX-53458] Preserve prompt link text through navigation.

[criterion:SYNC-FIX-51172] Limit thread alerts to this tab’s project filter.

[criterion:SYNC-FIX-54093] Keep new active threads above manual moves.

[criterion:SYNC-FIX-50152] Open Labs search results across environments.

[criterion:SYNC-FIX-52128] Recognize imports after MCP server names get a suffix.

[criterion:SYNC-FIX-52433] Hide the scope bar on open source licenses.

[criterion:SYNC-FIX-52702] Open the environment identification row when available.

[criterion:SYNC-FIX-53332] Find settings by section heading.

[criterion:SYNC-FIX-53477] Resolve settings paths with trailing slashes.

[criterion:SYNC-FIX-53497] Close Usage after loading a trailing slash URL.

[criterion:SYNC-FIX-53578] Prefer the local service in Settings with Local off.

[criterion:SYNC-FIX-53311] Show only the section in settings results.

[criterion:SYNC-FIX-49995] Relaunch Serve on a repeated enable.

[criterion:SYNC-FIX-51116] Recover Serve on an empty port after a failed startup check.

[criterion:SYNC-FIX-51648] Check open SSH tunnels after system resume.

[criterion:SYNC-FIX-52455] Carry IPv6 loopback through SSH runtime adoption and forwarding.

[criterion:SYNC-FIX-48792] Reuse the prior local port on SSH reconnect when available.

[criterion:SYNC-FIX-53127] Wait for Serve and verify its HTTPS address before terminal output.

[criterion:SYNC-FIX-53292] Remove an empty launch lock after the owner write fails.

[criterion:SYNC-FIX-53320] Start the SSH host beside an abandoned recovery lock without deleting the lock.

[criterion:SYNC-FIX-53460] Explain rejected references to screen reader users.

[criterion:SYNC-FIX-53631] Show the sign-in link once inside the request reason.

[criterion:SYNC-FIX-53252] Avoid repeating a file path in an expanded edit row.

[criterion:SYNC-FIX-53271] Name the draft project picker for screen readers.

[criterion:SYNC-FIX-52883] Omit empty details from narrow composer notices.

[criterion:SYNC-FIX-51140] Show unanswered child questions after the coordinator stops.

[criterion:SYNC-FIX-52281] Recognize Cursor commit links in new thread prompts.

[criterion:SYNC-FIX-52348] Resolve relative Zig paths before entering the Ghostty checkout.

[criterion:SYNC-FIX-52349] Reuse linked Ghostty checkouts for terminal builds.

[criterion:SYNC-FIX-41013] Renew running phone activities before they expire.

[criterion:SYNC-FIX-52831] Refresh project names without repeating waiting alerts.

[criterion:SYNC-FIX-30055] Allow observation while a person controls the browser.

[criterion:SYNC-FIX-50907] Identify an environment link that limited a thread write.

[criterion:SYNC-FIX-51807] Split long terminal launches into ordered writes.

[criterion:SYNC-FIX-51951] Refresh device sessions when a Simlock lease ends.

[criterion:SYNC-FIX-51958] Release pending focus holds when a frame detaches.

[criterion:SYNC-FIX-52024] Stop a failed emulator launch after its serial registers.

[criterion:SYNC-FIX-52830] Prefer a complete SDK over a partial configured path.

[criterion:SYNC-FIX-52833] Keep older listings from replacing newly started devices.

[criterion:SYNC-FIX-52852] Invoke quoted Windows device launchers in PowerShell.

[criterion:SYNC-FIX-52948] Serialize pulls by repository.

[criterion:SYNC-FIX-51984] Remember a GitHub CLI timeout during the missing login interval.

[criterion:SYNC-FIX-53719] Reject oversized media before reading the response body.

[criterion:SYNC-FIX-53654] Finish an active refresh when its caller cancels.

[criterion:SYNC-FIX-49987] Supply missing disposal symbols before app startup.

[criterion:SYNC-FIX-49796] Offer enabled prompt suggestions on touch screens.

[criterion:SYNC-FIX-50424] Show one line number for a single file read.

[criterion:SYNC-FIX-50758] Label scratch threads as No project in window titles.

[criterion:SYNC-FIX-51063] Lower resource declarations in development bundles.

[criterion:SYNC-FIX-51808] Use the system clock for mobile client update times.

[criterion:SYNC-FIX-51976] Isolate sidebar search history from result navigation.

[criterion:SYNC-FIX-52150] Keep a cached worktree setup after a thread switch.

[criterion:SYNC-FIX-52268] Omit the diagram switch for an empty Mermaid block.

[criterion:SYNC-FIX-52005] Keep icon requests within the registered domain.

[criterion:SYNC-FIX-52920] Restore review comments when rewinding a message.

[criterion:SYNC-FIX-53376-REVIEW] Use consistent Git settings for every review diff.

[criterion:SYNC-FIX-53376-FETCH] Leave repository hooks off during background fetches.

[criterion:SYNC-FIX-51336] Realign the browser surface when the sheet stops moving.

[criterion:SYNC-FIX-51342] Preserve arrow key edits across viewport acknowledgements.

[criterion:SYNC-FIX-51635] Predict the details card mode beside a dragged preview.

[criterion:SYNC-FIX-52102] Keep thread details open through the first measurement.

[criterion:SYNC-FIX-52314] Copy file tab paths without the async clipboard.

[criterion:SYNC-FIX-52431] Copy selected spreadsheet cells without the async clipboard.

[criterion:SYNC-FIX-52638] Resize the wizard scrollbar after step content changes.

[criterion:SYNC-FIX-52731] Avoid focus holds for idle worker and target setup.

[criterion:SYNC-FIX-52780] Keep citation comments visible when the quote scrolls away.

[criterion:SYNC-FIX-52824] Remeasure clipped command descriptions after resize.

[criterion:SYNC-FIX-52856] Respect the focused editor when showing command descriptions.

[criterion:SYNC-FIX-53725] Preserve bounded shape counts on pasted preview annotations.

[criterion:SYNC-FIX-54041] Zoom PDF previews around the pointer during a pinch.

[criterion:SYNC-FIX-53210] Show the configured shortcut on the add panel button.

[criterion:SYNC-FIX-52542] Inspect active theme utilities and visible rings.

[criterion:SYNC-FIX-53375] Resolve combined switch states and defer ambiguous theme roles.

[criterion:SYNC-FIX-50339] Sample fast successful routine spans only in local trace files.

[criterion:SYNC-FIX-31540] Send browser guidance only to sessions with preview tools.

[criterion:SYNC-FIX-53642] Route Codex app styling requests to the theme tools.

[criterion:SYNC-FIX-51876] Release owned idle OpenCode servers before installation.

[criterion:SYNC-FIX-49759] Explain access failures without repeating a refused request.

[criterion:SYNC-FIX-50489] Limit search and citation highlights to active areas.

[criterion:SYNC-FIX-50489-SCROLL] Reject incomplete scrolls in long chat measurements.

[criterion:SYNC-FIX-51693] Withdraw the notice after a connection gains scoped permissions.

[criterion:SYNC-FIX-52354] Keep the hosted pairing result until the user leaves.

[criterion:SYNC-FIX-52945] Confirm the value copied from a pairing link.

[criterion:SYNC-FIX-52223] Offer reconnect for offline saved machines before requesting a code.

[criterion:SYNC-FIX-52630] Allow pinch zoom to pan through nested scroll containers.

[criterion:SYNC-FIX-53972] Cancel a sweep that leaves the thread or pull request list.

[criterion:SYNC-FIX-51706] Fade threads that cross the Working section boundary.

[criterion:SYNC-FIX-53110] Group related sidebar actions while preserving local commands.

[criterion:SYNC-FIX-52141] Copy the active panel reference from shortcuts and the command palette.

[criterion:SYNC-FIX-51141-HANDOFF] Dismiss only the failed move the user saw.

[criterion:SYNC-FIX-51141-MCP-GATEWAY] Let users silence and restore automatic MCP sign-in notices.

[criterion:SYNC-FIX-49935] Avoid idle timer wakes and repeated metadata reads.

[criterion:SYNC-FIX-51419] Skip schema work when the database is current.

[criterion:SYNC-FIX-53062-CANCEL-BODY] Stop cancelled runs before executing their bodies.

[criterion:SYNC-FIX-53062-OVERLAP] Retain each active resume through a pool handoff.

[criterion:SYNC-FIX-53062-SIGNOUT] Finish an active save before signing out.

[criterion:SYNC-FIX-53062-HEADER] Read only supplied webhook signature headers.

[criterion:SYNC-FIX-53062-REMOVAL] Discard cached thread and shell state when an environment leaves.

[criterion:SYNC-FIX-53062-LEARN] Publish learned routes before the subscriber can stop.

[criterion:SYNC-FIX-48480] Omit status bodies on subscribed refreshes.

[criterion:SYNC-FIX-48483] Request only the projection fields each command uses.

[criterion:SYNC-FIX-49874] Skip unrelated work when typing and reading tool rows.

[criterion:SYNC-FIX-53062-ENCODING] Require canonical base64url for signature and proof data.

[criterion:SYNC-FIX-53062-FIELDS] Require exactly two fields in signed session records.

[criterion:SYNC-FIX-48467] Compress shell snapshots and negotiate live thread updates.

[criterion:SYNC-FIX-48486] Send complete settings resets and shortcut overrides with matching defaults.

[criterion:SYNC-FIX-48446] Send discovery and check times without losing provider or account changes.

[criterion:SYNC-FIX-53062-APPROVAL] Approve only active requests and serialize removal with approval.

[criterion:SYNC-FIX-53062-EMPTY] Reject empty proof headers during pairing.

[criterion:SYNC-FIX-53062-RESOURCE] Validate the complete resource URI for agent access.

[criterion:SYNC-FIX-53062-LINKS] Check current linking settings throughout peer approval.

[criterion:SYNC-FIX-53062-ASK] Retire the previous request when a question changes.

[criterion:SYNC-FIX-53062-BIND] Publish a replacement route before ending the old binding.

[criterion:SYNC-FIX-53062-SESSION] Install each concurrent provider session once.

[criterion:SYNC-FIX-48443] Defer inactive device, preview and thread reads.

[criterion:SYNC-FIX-48507] Scope pull request refreshes and send changed usage and diagnostics.

[criterion:SYNC-FIX-49750] Share live readers and stop polling after the last unmount.

[criterion:SYNC-FIX-53062-HANDOFF] Release the previous connector when a replacement stops during launch.

[criterion:SYNC-FIX-53062-RENEW] Resolve the current peer record after a concurrent link renewal.

[criterion:SYNC-FIX-53062-DESCRIPTOR] Check the relay environment again when the cached address changes.

[criterion:SYNC-FIX-48490] Skip duplicate frames and report only dispatched terminal writes.

[criterion:SYNC-FIX-50503] Compress browser traces for compatible servers.

[criterion:SYNC-FIX-48474] Revalidate snapshots and media and reduce guest and peer stream bytes.

[criterion:SYNC-FIX-48483-WAKE] Record a scheduled wake while the user views the thread.

[criterion:SYNC-FIX-49935-SOCKET] Let other services start during socket discovery.

[criterion:SYNC-FIX-49935-SIDEBAR] Keep stationary sidebar rows clickable when the empty message changes.

[criterion:SYNC-FIX-49935-LANE] Reserve space for the open details card before measuring it.

[criterion:SYNC-FIX-48522] Defer completed turns behind work anchors.

[criterion:SYNC-FIX-48490-TERMINAL] Resume terminal output and pause hidden preview frames.

[criterion:SYNC-FIX-49935-BUNDLE] Omit unused client imports at startup.

[criterion:SYNC-FIX-48522-SCROLL] Test scrolling with a completed group of work.

[criterion:SYNC-FIX-49935-TIMELINE] Keep row measurements local to each open timeline.

[criterion:SYNC-FIX-48480-REFS] Defer patch and comparison reads until visible.

[criterion:SYNC-FIX-49874-SWITCH] Reuse timeline rows and restore composer focus on entry.

[criterion:SYNC-FIX-52097] Limit CPU dictation to two threads during recording and transcription.

[criterion:SYNC-FIX-49935-CARET] Pause the caret after fifteen seconds of inactivity.

[criterion:BROWSER-DRAFT-ISOLATION] A routing or checkout fixture can save its draft without changing the first sidebar shortcut or drag target in another test file.
The `isolatedComposerDrafts` fixture gives each participating file its own draft storage. Other browser tests retain their usual storage.

[criterion:LARGE-APPROVAL-TEXT] Check all eight large approval inputs separately under the standard test timeout. Preserve each input, scan limit and expected count of parts and named runs.
