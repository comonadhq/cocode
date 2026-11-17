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

VARIABLE state

Init ==
  \/ state \in [mode: {"patch"}, requested: Heads, beforeRead: Heads,
                afterRead: Heads, fits: BOOLEAN, reply: {"pending"}]
  \/ state \in [mode: {"resume"}, acceptance: Acceptance, matchingSession: BOOLEAN,
                canHandoff: BOOLEAN, decision: {"pending"}]
  \/ state \in [mode: {"theme"}, requested: ThemeChoices, active: {"inherit"}, explicit: {FALSE}]
  \/ state \in [mode: {"attachment"}, sameProvider: BOOLEAN, refused: BOOLEAN,
                reserved: BOOLEAN, prompt: BOOLEAN, carried: {FALSE}]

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

Next == ServeFilePatch \/ ResumeStoppedTurn \/ SetThemePreference
        \/ CarryRefusedAttachment \/ UNCHANGED state
TypeOK == state \in PerFile \cup Resume \cup Theme \cup Attachment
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
=============================================================================
