------------------------- MODULE IntegrationThreadControls -------------------------
EXTENDS Naturals

VARIABLE state

Theme == [kind: {"theme"}, local: BOOLEAN, insideBudget: BOOLEAN,
          published: BOOLEAN, accepted: BOOLEAN, distinctPalettes: BOOLEAN]
Stash == [kind: {"stash"}, acceptsMachine: BOOLEAN, restored: BOOLEAN,
          stored: BOOLEAN, hasMachine: BOOLEAN]
Visit == [kind: {"visit"}, seen: BOOLEAN, projected: BOOLEAN, badge: BOOLEAN, failed: BOOLEAN]
Preferences == [kind: {"preferences"}, device: BOOLEAN, opened: BOOLEAN,
                editable: BOOLEAN, controlsFit: BOOLEAN]
Pins == [kind: {"pins"}, first: 0..2, second: 0..2, predecessor: {3}]
Steer == [kind: {"steer"}, explicit: BOOLEAN, saved: BOOLEAN, current: BOOLEAN,
          supports: BOOLEAN, allowed: BOOLEAN, started: BOOLEAN]
Diff == [kind: {"diff"}, viewed: BOOLEAN, choice: {"none", "open", "fold"},
         reveal: BOOLEAN, applied: BOOLEAN, folded: BOOLEAN]
Voice == [kind: {"voice"}, sameDraft: BOOLEAN, discarded: BOOLEAN,
          accepted: BOOLEAN, originReceived: BOOLEAN, peerReceived: BOOLEAN]

Init ==
  \/ state \in {s \in Theme : ~s.published /\ ~s.accepted /\ ~s.distinctPalettes}
  \/ state \in {s \in Stash : ~s.restored /\ s.stored /\ ~s.hasMachine}
  \/ state \in {s \in Visit : ~s.projected /\ ~s.badge /\ s.failed}
  \/ state \in {s \in Preferences : ~s.opened /\ ~s.editable /\ ~s.controlsFit}
  \/ state \in {s \in Pins : s.first = 0 /\ s.second = 0}
  \/ state \in {s \in Steer : ~s.started}
  \/ state \in {s \in Diff : ~s.applied /\ ~s.folded}
  \/ state \in {s \in Voice : ~s.accepted /\ ~s.originReceived /\ ~s.peerReceived}

PublishTheme ==
  /\ state.kind = "theme"
  /\ state' = [state EXCEPT !.published = TRUE, !.accepted = state.local /\ state.insideBudget,
                !.distinctPalettes = TRUE]

RestoreStash ==
  /\ state.kind = "stash"
  /\ state' = [state EXCEPT !.restored = TRUE, !.stored = ~state.acceptsMachine,
                !.hasMachine = state.acceptsMachine]

ProjectFailure ==
  /\ state.kind = "visit"
  /\ state' = [state EXCEPT !.projected = TRUE, !.badge = ~state.seen]

OpenPreferences ==
  /\ state.kind = "preferences"
  /\ state' = [state EXCEPT !.opened = TRUE, !.editable = state.device, !.controlsFit = TRUE]

AssignPin ==
  /\ state.kind = "pins"
  /\ \/ state.first = 0 /\
          state' = [state EXCEPT !.first = IF state.second = 0 THEN 2 ELSE 1]
     \/ state.second = 0 /\
          state' = [state EXCEPT !.second = IF state.first = 0 THEN 2 ELSE 1]

StartQueuedEdit ==
  /\ state.kind = "steer" /\ state.explicit /\ state.saved /\ state.current
  /\ state.supports /\ state.allowed
  /\ state' = [state EXCEPT !.started = TRUE]

ApplyViewed ==
  /\ state.kind = "diff"
  /\ state' = [state EXCEPT !.applied = TRUE,
                !.folded = ~state.reveal /\ (state.choice = "fold" \/
                           (state.choice = "none" /\ state.viewed))]

FinishDictation ==
  /\ state.kind = "voice"
  /\ state' = [state EXCEPT !.accepted = ~state.discarded,
                !.originReceived = ~state.discarded,
                !.peerReceived = FALSE]

Next ==
  \/ PublishTheme \/ RestoreStash \/ ProjectFailure \/ OpenPreferences \/ AssignPin
  \/ StartQueuedEdit \/ ApplyViewed \/ FinishDictation \/ UNCHANGED state

TypeOK == state \in Theme \cup Stash \cup Visit \cup Preferences \cup Pins \cup Steer \cup Diff \cup Voice

ThemeIsLocalAndBounded ==
  IF state.kind = "theme" /\ state.published THEN
    state.accepted = (state.local /\ state.insideBudget) /\ state.distinctPalettes
  ELSE TRUE

BlockedStashRetainsMachine ==
  IF state.kind = "stash" /\ state.restored THEN
    ~state.acceptsMachine => state.stored /\ ~state.hasMachine
  ELSE TRUE

VisitChangesBadgeOnly ==
  IF state.kind = "visit" /\ state.projected THEN
    state.failed /\ state.badge = ~state.seen
  ELSE TRUE

DeviceOwnsPreferences ==
  IF state.kind = "preferences" /\ state.opened THEN
    state.editable = state.device /\ state.controlsFit
  ELSE TRUE

ConcurrentPinsAreDistinct ==
  IF state.kind = "pins" /\ state.first > 0 /\ state.second > 0 THEN
    state.first # state.second /\ state.first < state.predecessor /\ state.second < state.predecessor
  ELSE TRUE

OnlyAcceptedTargetCanSteer ==
  IF state.kind = "steer" /\ state.started THEN
    state.explicit /\ state.saved /\ state.current /\ state.supports /\ state.allowed
  ELSE TRUE

ReaderChoiceOverridesViewed ==
  IF state.kind = "diff" /\ state.applied THEN
    /\ state.reveal => ~state.folded
    /\ state.choice = "open" => ~state.folded
  ELSE TRUE

DictationStaysWithItsDraft ==
  IF state.kind = "voice" THEN
    /\ ~state.peerReceived
    /\ state.accepted => state.originReceived /\ ~state.discarded
  ELSE TRUE
==================================================================================
