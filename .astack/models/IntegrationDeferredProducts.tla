--------------------- MODULE IntegrationDeferredProducts ---------------------

Heads == {"beforePush", "afterPush"}
Reply == {"pending", "refused", "served"}
PerFile == [mode: {"patch"}, requested: Heads, beforeRead: Heads,
            afterRead: Heads, fits: BOOLEAN, reply: Reply]
Acceptance == {"accepted", "unknown", "unsent"}
ResumeDecision == {"pending", "native", "replay", "handoff", "refused"}
Resume == [mode: {"resume"}, acceptance: Acceptance, matchingSession: BOOLEAN,
           canHandoff: BOOLEAN, decision: ResumeDecision]
ThemeChoices == {"saved", "stock", "inherit"}
Theme == [mode: {"theme"}, requested: ThemeChoices, active: ThemeChoices, explicit: BOOLEAN]
Attachment == [mode: {"attachment"}, sameProvider: BOOLEAN, refused: BOOLEAN,
               reserved: BOOLEAN, prompt: BOOLEAN, carried: BOOLEAN]

Owners == {"source", "child", "descendant", "sender"}
Lifetime == [mode: {"lifetime"}, live: SUBSET Owners, refs: SUBSET Owners,
             queued: BOOLEAN, admitted: BOOLEAN, cleanup: BOOLEAN, present: BOOLEAN]
Checkpoints == {"present", "dropped", "unknown"}
Cursor == [mode: {"cursor"}, checkpoint: Checkpoints, decision: ResumeDecision]
Wallpaper == [mode: {"wallpaper"}, uploaded: BOOLEAN, sameOwner: BOOLEAN,
              exactRevision: BOOLEAN, sameSelection: BOOLEAN, admitted: BOOLEAN, shown: BOOLEAN]
Routing == [mode: {"routing"}, instanceRoute: BOOLEAN, instanceTools: BOOLEAN,
            appliedRoute: BOOLEAN, toolsGranted: BOOLEAN]
Installers == {"first", "second"}
PublishedBy == Installers \cup {"none"}
Install == [mode: {"install"}, staged: SUBSET Installers,
            publisher: PublishedBy, winner: PublishedBy]
VARIABLE state

Init ==
  \/ state \in [mode: {"patch"}, requested: Heads, beforeRead: Heads,
                afterRead: Heads, fits: BOOLEAN, reply: {"pending"}]
  \/ state \in [mode: {"resume"}, acceptance: Acceptance, matchingSession: BOOLEAN,
                canHandoff: BOOLEAN, decision: {"pending"}]
  \/ state \in [mode: {"theme"}, requested: ThemeChoices, active: {"inherit"}, explicit: {FALSE}]
  \/ state \in [mode: {"attachment"}, sameProvider: BOOLEAN, refused: BOOLEAN,
                reserved: BOOLEAN, prompt: BOOLEAN, carried: {FALSE}]
  \/ state = [mode |-> "lifetime", live |-> Owners, refs |-> {"source"},
               queued |-> TRUE, admitted |-> FALSE, cleanup |-> FALSE, present |-> TRUE]
  \/ state \in [mode: {"cursor"}, checkpoint: Checkpoints, decision: {"pending"}]
  \/ state \in [mode: {"wallpaper"}, uploaded: BOOLEAN, sameOwner: BOOLEAN,
                exactRevision: BOOLEAN, sameSelection: BOOLEAN, admitted: {FALSE}, shown: {FALSE}]
  \/ state \in [mode: {"routing"}, instanceRoute: BOOLEAN, instanceTools: BOOLEAN,
                appliedRoute: {FALSE}, toolsGranted: {FALSE}]
  \/ state = [mode |-> "install", staged |-> {}, publisher |-> "none", winner |-> "none"]

ServeFilePatch ==
  /\ state.mode = "patch"
  /\ state.reply = "pending"
  /\ state' = [state EXCEPT !.reply =
       IF state.beforeRead = state.requested /\ state.afterRead = state.requested /\ state.fits
       THEN "served" ELSE "refused"]

ResumeStoppedTurn ==
  /\ state.mode = "resume"
  /\ state.decision = "pending"
  /\ state' = [state EXCEPT !.decision =
       CASE state.acceptance = "unsent" -> "replay"
         [] state.matchingSession -> "native"
         [] state.acceptance = "accepted" /\ state.canHandoff -> "handoff"
         [] OTHER -> "refused"]

SetThemePreference ==
  /\ state.mode = "theme"
  /\ state' = [state EXCEPT !.active = state.requested, !.explicit = state.requested # "inherit"]

CarryRefusedAttachment ==
  /\ state.mode = "attachment"
  /\ state.sameProvider /\ state.refused /\ ~state.reserved /\ state.prompt
  /\ state' = [state EXCEPT !.carried = TRUE]

ForkOwner(from, to) ==
  /\ state.mode = "lifetime"
  /\ from \in (state.refs \cap state.live) /\ to \in state.live
  /\ state' = [state EXCEPT !.refs = @ \cup {to}]

DropOwner ==
  /\ state.mode = "lifetime"
  /\ \E owner \in state.live:
        state' = [state EXCEPT !.live = @ \ {owner}, !.cleanup = TRUE]

EditQueuedFile ==
  /\ state.mode = "lifetime" /\ state.queued
  /\ state' = [state EXCEPT !.queued = FALSE, !.cleanup = TRUE]

ReserveAttachment ==
  /\ state.mode = "lifetime" /\ state.present /\ ~state.admitted
  /\ "sender" \in state.live
  /\ state' = [state EXCEPT !.admitted = TRUE]

CommitAttachment ==
  /\ state.mode = "lifetime" /\ state.admitted
  /\ state' = [state EXCEPT !.admitted = FALSE, !.refs = @ \cup {"sender"}]

RemoveAttachment ==
  /\ state.mode = "lifetime" /\ state.cleanup /\ ~state.admitted
  /\ IF state.queued \/ (state.refs \cap state.live) # {}
     THEN state' = [state EXCEPT !.cleanup = FALSE]
     ELSE state' = [state EXCEPT !.present = FALSE, !.cleanup = FALSE]

RunCursorResume ==
  /\ state.mode = "cursor" /\ state.decision = "pending"
  /\ state' = [state EXCEPT !.decision = CASE state.checkpoint = "present" -> "native"
       [] state.checkpoint = "dropped" -> "replay" [] OTHER -> "refused"]

ReadWallpaper ==
  /\ state.mode = "wallpaper"
  /\ state' = [state EXCEPT !.admitted = IF state.uploaded THEN state.sameOwner ELSE state.exactRevision]

ShowWallpaper ==
  /\ state.mode = "wallpaper" /\ state.admitted /\ state.sameSelection
  /\ state' = [state EXCEPT !.shown = TRUE]

ApplyRouting ==
  /\ state.mode = "routing"
  /\ state' = [state EXCEPT !.appliedRoute = state.instanceRoute, !.toolsGranted = FALSE]

StageRuntime(installer) ==
  /\ state.mode = "install"
  /\ state' = [state EXCEPT !.staged = @ \cup {installer}]

PublishRuntime(installer) ==
  /\ state.mode = "install" /\ installer \in state.staged
  /\ state.publisher = "none"
  /\ state' = [state EXCEPT !.publisher = installer,
               !.winner = IF @ = "none" THEN installer ELSE @]

Next == ServeFilePatch \/ ResumeStoppedTurn \/ SetThemePreference
        \/ CarryRefusedAttachment \/ ForkOwner("source", "child") \/ ForkOwner("child", "descendant")
        \/ DropOwner \/ EditQueuedFile \/ ReserveAttachment \/ CommitAttachment
        \/ RemoveAttachment \/ RunCursorResume \/ ReadWallpaper \/ ShowWallpaper \/ ApplyRouting
        \/ \E installer \in Installers: StageRuntime(installer) \/ PublishRuntime(installer)
        \/ UNCHANGED state
TypeOK == state \in PerFile \cup Resume \cup Theme \cup Attachment \cup Lifetime \cup Cursor \cup Wallpaper \cup Routing \cup Install
PatchMatchesBoundedRevision ==
  IF state.mode = "patch" THEN
    state.reply = "served" => state.beforeRead = state.requested /\ state.afterRead = state.requested /\ state.fits
  ELSE TRUE
StoppedPromptReplayNeedsRefusal ==
  IF state.mode = "resume" THEN state.decision = "replay" => state.acceptance = "unsent" ELSE TRUE
UnknownResumeStaysNative ==
  IF state.mode = "resume" THEN
    state.acceptance = "unknown" /\ state.decision \notin {"pending", "refused"}
      => state.decision = "native" /\ state.matchingSession
  ELSE TRUE
StockThemeIsExplicit ==
  IF state.mode = "theme" THEN state.active = "stock" => state.explicit ELSE TRUE
CarriedFileHasRefusedOwner ==
  IF state.mode = "attachment" THEN
    state.carried => state.sameProvider /\ state.refused /\ ~state.reserved /\ state.prompt
  ELSE TRUE
LiveOrReservedAttachmentExists ==
  IF state.mode = "lifetime" THEN
    (state.queued \/ state.admitted \/ (state.refs \cap state.live) # {}) => state.present
  ELSE TRUE
CursorResumeHasEvidence ==
  IF state.mode = "cursor" THEN
    /\ state.decision = "native" => state.checkpoint = "present"
    /\ state.decision = "replay" => state.checkpoint = "dropped"
  ELSE TRUE
ShownWallpaperMatchesIdentity ==
  IF state.mode = "wallpaper" THEN
    state.shown => state.sameSelection /\ (IF state.uploaded THEN state.sameOwner ELSE state.exactRevision)
  ELSE TRUE
TextRoutingKeepsToolPolicy ==
  IF state.mode = "routing" THEN ~state.toolsGranted /\ (state.appliedRoute => state.instanceRoute)
  ELSE TRUE
InstalledVersionKeepsPublisher ==
  IF state.mode = "install" THEN state.publisher = state.winner ELSE TRUE
=============================================================================
