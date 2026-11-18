----------------------------- MODULE IntegrationNativeUse -----------------------------
EXTENDS Naturals

VARIABLE state

Setup == [kind: {"setup"}, phase: {"preparing", "running", "failed", "done"},
          started: BOOLEAN, matchingFold: BOOLEAN, placed: BOOLEAN,
          placement: {"none", "inline", "fold", "background", "summary"}]
Gallery == [kind: {"gallery"}, failedFirst: BOOLEAN, selected: 1..2,
            open: BOOLEAN, advanced: BOOLEAN, siblingAvailable: BOOLEAN]
Android == [kind: {"android"}, paired: BOOLEAN, shortcut: BOOLEAN, keyboard: BOOLEAN,
             menu: BOOLEAN, updated: BOOLEAN, rotatedAroundBounds: BOOLEAN,
             swipeOwnsPan: BOOLEAN, usesBottomPadding: BOOLEAN]
Clock == [kind: {"clock"}, zone: {1, 2}, cycle: {12, 24},
          shownZone: {0, 1, 2}, shownCycle: {0, 12, 24}]
Widget == [kind: {"widget"}, accounts: 1..3, ready: BOOLEAN, slots: 0..3, usesIdentity: BOOLEAN]
Viewport == [kind: {"viewport"}, sameScope: BOOLEAN, measured: BOOLEAN,
             reopened: BOOLEAN, geometryCommits: 0..2]

Init ==
  \/ state \in {s \in Setup : ~s.placed /\ s.placement = "none"}
  \/ state \in {s \in Gallery : ~s.open /\ ~s.advanced /\ s.selected = 1 /\ ~s.siblingAvailable}
  \/ state \in {s \in Android : ~s.updated /\ s.shortcut /\ s.menu /\
                  ~s.rotatedAroundBounds /\ ~s.swipeOwnsPan /\ ~s.usesBottomPadding}
  \/ state \in {s \in Clock : s.shownZone = 0 /\ s.shownCycle = 0}
  \/ state \in {s \in Widget : ~s.ready /\ s.slots = 0 /\ ~s.usesIdentity}
  \/ state \in {s \in Viewport : ~s.reopened /\ s.geometryCommits = 0}

PlaceSetup ==
  /\ state.kind = "setup"
  /\ state' = [state EXCEPT !.placed = TRUE,
       !.placement = CASE ~state.started \/ state.phase = "preparing" -> "inline"
                       [] state.phase = "failed" -> "summary"
                       [] state.phase = "done" -> "none"
                       [] state.matchingFold -> "fold"
                       [] OTHER -> "background"]

OpenGallery ==
  /\ state.kind = "gallery" /\ ~state.advanced
  /\ state' = [state EXCEPT !.open = TRUE, !.siblingAvailable = TRUE]

AdvanceGallery ==
  /\ state.kind = "gallery" /\ state.open /\ ~state.advanced
  /\ state' = [state EXCEPT !.advanced = TRUE, !.selected = 2]

UpdateAndroidControls ==
  /\ state.kind = "android"
  /\ state' = [state EXCEPT !.updated = TRUE, !.shortcut = state.paired, !.menu = state.keyboard,
                !.rotatedAroundBounds = TRUE, !.swipeOwnsPan = TRUE, !.usesBottomPadding = TRUE]

ReadSystemClock ==
  /\ state.kind = "clock"
  /\ state' = [state EXCEPT !.shownZone = state.zone, !.shownCycle = state.cycle]

BuildWidget ==
  /\ state.kind = "widget"
  /\ state' = [state EXCEPT !.ready = TRUE, !.slots = state.accounts, !.usesIdentity = FALSE]

ReopenFeed ==
  /\ state.kind = "viewport"
  /\ state' = [state EXCEPT !.reopened = TRUE,
       !.geometryCommits = IF state.sameScope /\ state.measured THEN 1 ELSE 2]

Next ==
  \/ PlaceSetup \/ OpenGallery \/ AdvanceGallery \/ UpdateAndroidControls
  \/ ReadSystemClock \/ BuildWidget \/ ReopenFeed \/ UNCHANGED state

TypeOK == state \in Setup \cup Gallery \cup Android \cup Clock \cup Widget \cup Viewport

SetupTracksItsLaunch ==
  IF state.kind = "setup" /\ state.placed THEN
    /\ (state.placement = "fold") => (state.phase = "running" /\ state.started /\ state.matchingFold)
    /\ (state.phase = "failed" /\ state.started) => (state.placement = "summary")
  ELSE TRUE

GalleryFailureKeepsSibling ==
  IF state.kind = "gallery" /\ state.open THEN
    /\ state.failedFirst => state.siblingAvailable
    /\ state.advanced => state.selected = 2
  ELSE TRUE

AndroidControlsKeepTheirOwners ==
  IF state.kind = "android" /\ state.updated THEN
    /\ state.shortcut = state.paired /\ state.menu = state.keyboard
    /\ state.rotatedAroundBounds /\ state.swipeOwnsPan /\ state.usesBottomPadding
  ELSE TRUE

ClockFollowsDevice ==
  IF state.kind = "clock" /\ state.shownZone # 0 THEN
    state.shownZone = state.zone /\ state.shownCycle = state.cycle
  ELSE TRUE

WidgetSlotsOwnNoIdentity ==
  IF state.kind = "widget" /\ state.ready THEN
    state.slots = state.accounts /\ ~state.usesIdentity
  ELSE TRUE

FeedGeometryRequiresTheSameScope ==
  IF state.kind = "viewport" /\ state.reopened THEN
    state.geometryCommits = (IF state.sameScope /\ state.measured THEN 1 ELSE 2)
  ELSE TRUE
==================================================================================
