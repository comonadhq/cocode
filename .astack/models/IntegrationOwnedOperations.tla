------------------------- MODULE IntegrationOwnedOperations -------------------------
EXTENDS Naturals

VARIABLE state

Launch == [kind: {"launch"}, prompt: BOOLEAN, permitted: BOOLEAN, evaluated: BOOLEAN,
           thread: BOOLEAN, run: BOOLEAN, sameReceipt: BOOLEAN]
Menu == [kind: {"menu"}, keyboard: BOOLEAN, opened: BOOLEAN, first: BOOLEAN,
         busy: BOOLEAN, reduced: BOOLEAN, shimmerPasses: 0..2]
Description == [kind: {"description"}, readable: BOOLEAN, evaluated: BOOLEAN,
                sent: BOOLEAN, pipe: BOOLEAN, sharedTempPath: BOOLEAN]
Frame == [kind: {"frame"}, sameEnvironment: BOOLEAN, sameWidth: BOOLEAN,
          hadMeasurement: BOOLEAN, opened: BOOLEAN, retained: BOOLEAN]
Worker == [kind: {"worker"}, started: BOOLEAN, supported: BOOLEAN,
           page: {"none", "browser", "native"}, worker: {"none", "browser", "native"}]
Image == [kind: {"image"}, result: {"refused", "interrupted", "accepted"},
          newDraftExists: BOOLEAN, evaluated: BOOLEAN, newDraftIntact: BOOLEAN,
          recovered: BOOLEAN, uncertain: BOOLEAN]
Drag == [kind: {"drag"}, local: BOOLEAN, frame: BOOLEAN, allowed: BOOLEAN,
         readable: BOOLEAN, windows: BOOLEAN, drive: BOOLEAN, evaluated: BOOLEAN, started: BOOLEAN]

Init ==
  \/ state \in {s \in Launch : ~s.evaluated /\ ~s.thread /\ ~s.run /\ ~s.sameReceipt}
  \/ state \in {s \in Menu : ~s.opened /\ ~s.first /\ s.shimmerPasses = 0}
  \/ state \in {s \in Description : ~s.evaluated /\ ~s.sent /\ ~s.pipe /\ ~s.sharedTempPath}
  \/ state \in {s \in Frame : ~s.opened /\ ~s.retained}
  \/ state \in {s \in Worker : ~s.started /\ s.page = "none" /\ s.worker = "none"}
  \/ state \in {s \in Image : ~s.evaluated /\ s.newDraftIntact /\ ~s.recovered /\ ~s.uncertain}
  \/ state \in {s \in Drag : ~s.evaluated /\ ~s.started}

CommitLaunch ==
  /\ state.kind = "launch"
  /\ state' = [state EXCEPT !.evaluated = TRUE, !.thread = state.permitted,
                !.run = state.permitted /\ state.prompt, !.sameReceipt = state.permitted /\ state.prompt]

OpenMenu ==
  /\ state.kind = "menu"
  /\ state' = [state EXCEPT !.opened = TRUE, !.first = state.keyboard,
                !.shimmerPasses = IF state.busy /\ ~state.reduced THEN 1 ELSE 0]

SendDescription ==
  /\ state.kind = "description"
  /\ state' = [state EXCEPT !.evaluated = TRUE, !.sent = state.readable, !.pipe = state.readable,
                !.sharedTempPath = FALSE]

OpenFrame ==
  /\ state.kind = "frame"
  /\ state' = [state EXCEPT !.opened = TRUE,
                !.retained = state.hadMeasurement /\ state.sameEnvironment /\ state.sameWidth]

OpenBrowser ==
  /\ state.kind = "worker"
  /\ state' = [state EXCEPT !.started = TRUE,
                !.page = IF state.supported THEN "browser" ELSE "native",
                !.worker = IF state.supported THEN "browser" ELSE "native"]

HandleImageResult ==
  /\ state.kind = "image"
  /\ state' = [state EXCEPT !.evaluated = TRUE, !.newDraftIntact = TRUE,
                !.recovered = state.result = "refused", !.uncertain = state.result = "interrupted"]

StartDrag ==
  /\ state.kind = "drag"
  /\ state' = [state EXCEPT !.evaluated = TRUE,
                !.started = state.local /\ state.frame /\ state.allowed /\ state.readable /\
                            (~state.windows \/ state.drive)]

Next ==
  \/ CommitLaunch \/ OpenMenu \/ SendDescription \/ OpenFrame \/ OpenBrowser
  \/ HandleImageResult \/ StartDrag \/ UNCHANGED state

TypeOK == state \in Launch \cup Menu \cup Description \cup Frame \cup Worker \cup Image \cup Drag

PromptedLaunchIsAtomic ==
  IF state.kind = "launch" /\ state.evaluated THEN
    /\ state.prompt /\ state.permitted => state.thread /\ state.run /\ state.sameReceipt
    /\ ~state.permitted => ~state.thread /\ ~state.run
  ELSE TRUE

SidebarKeepsInputAndMotion ==
  IF state.kind = "menu" /\ state.opened THEN
    /\ state.first = state.keyboard
    /\ state.shimmerPasses <= 1
    /\ state.reduced => state.shimmerPasses = 0
  ELSE TRUE

DescriptionStaysOnPipe ==
  IF state.kind = "description" /\ state.evaluated THEN
    state.sent = state.readable /\ state.pipe = state.sent /\ ~state.sharedTempPath
  ELSE TRUE

FrameHeightRequiresItsScope ==
  IF state.kind = "frame" /\ state.opened THEN
    state.retained => state.sameEnvironment /\ state.sameWidth /\ state.hadMeasurement
  ELSE TRUE

BrowserIdentityMatchesWorker ==
  IF state.kind = "worker" /\ state.started THEN state.page = state.worker ELSE TRUE

ImageRecoveryPreservesNewDraft ==
  IF state.kind = "image" /\ state.evaluated THEN
    /\ state.newDraftExists => state.newDraftIntact
    /\ state.recovered = (state.result = "refused")
    /\ state.uncertain = (state.result = "interrupted")
  ELSE TRUE

NativeDragRequiresHostPermission ==
  IF state.kind = "drag" /\ state.evaluated /\ state.started THEN
    state.local /\ state.frame /\ state.allowed /\ state.readable /\ (~state.windows \/ state.drive)
  ELSE TRUE
==================================================================================
