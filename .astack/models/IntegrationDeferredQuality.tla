------------------------- MODULE IntegrationDeferredQuality -------------------------
EXTENDS Naturals

VARIABLE state

Window == [kind: {"paint"}, near: BOOLEAN, active: BOOLEAN, visible: BOOLEAN,
           counted: BOOLEAN, painted: BOOLEAN]
History == [kind: {"history"}, provider: {"pi", "cursor"}, exact: BOOLEAN,
            stored: BOOLEAN, admitted: BOOLEAN, fallback: BOOLEAN]
Watch == [kind: {"watch"}, blocked: BOOLEAN, subscribed: BOOLEAN, otherSearched: BOOLEAN]
Disk == [kind: {"disk"}, phase: {"waiting", "ready", "launched"},
         free: BOOLEAN, owner: BOOLEAN, backup: BOOLEAN,
         needsRollback: BOOLEAN, rollbackSaved: BOOLEAN]
Backend == [kind: {"backend"}, enabled: BOOLEAN, desktop: BOOLEAN,
            confirmed: BOOLEAN, preferred: {"windows", "wsl"}, selected: {"windows", "wsl"}]
Serve == [kind: {"serve"}, readable: BOOLEAN, ours: BOOLEAN, sameTarget: BOOLEAN,
          deadLoopback: BOOLEAN, phase: {"waiting", "acquired", "cleared"}]
Guest == [kind: {"guest"}, ownsFile: BOOLEAN, accepted: BOOLEAN,
          mode: {"document", "pdf", "malformed"}, copied: BOOLEAN, derived: BOOLEAN, canceled: BOOLEAN]
Compact == [kind: {"compact"}, supported: BOOLEAN, ordinary: BOOLEAN,
            phase: {"waiting", "shown", "hidden"}]
Selection == [kind: {"selection"}, source: 0..1, anchor: 0..2, focus: 0..2,
              mounted: BOOLEAN, retained: BOOLEAN, copied: BOOLEAN,
              copiedAnchor: 0..2, copiedFocus: 0..2]
Diff == [kind: {"diff"}, choice: 0..1, applied: BOOLEAN, folded: SUBSET (0..1)]

Init ==
  \/ state \in {s \in Window : ~s.counted /\ ~s.painted}
  \/ state \in {s \in History : ~s.admitted /\ ~s.fallback}
  \/ state \in {s \in Watch : ~s.subscribed /\ ~s.otherSearched}
  \/ state \in {s \in Disk : s.phase = "waiting" /\ ~s.rollbackSaved
                        /\ (s.needsRollback => s.backup)}
  \/ state \in {s \in Backend : ~s.confirmed /\ s.selected = "windows"}
  \/ state \in {s \in Serve : s.phase = "waiting"}
  \/ state \in {s \in Guest : ~s.copied /\ ~s.derived /\ ~s.canceled}
  \/ state \in {s \in Compact : s.phase = "waiting"}
  \/ state \in {s \in Selection : s.mounted /\ s.retained /\ ~s.copied
                                   /\ s.copiedAnchor = 0 /\ s.copiedFocus = 0}
  \/ state \in {s \in Diff : ~s.applied /\ s.folded = {}}

PaintMatches ==
  /\ state.kind = "paint"
  /\ state' = [state EXCEPT !.counted = TRUE,
                !.painted = state.visible /\ (state.near \/ state.active)]

AdmitNativeHistory ==
  /\ state.kind = "history"
  /\ state' = [state EXCEPT !.admitted = state.exact /\ state.stored,
                !.fallback = state.provider = "pi" /\ ~(state.exact /\ state.stored)]

SearchAnother ==
  /\ state.kind = "watch"
  /\ state' = [state EXCEPT !.otherSearched = TRUE]

WatchReady ==
  /\ state.kind = "watch"
  /\ state' = [state EXCEPT !.blocked = FALSE, !.subscribed = TRUE]

DiskRecovered ==
  /\ state.kind = "disk" /\ state.phase = "waiting"
  /\ state' = [state EXCEPT !.free = TRUE]

AdmitService ==
  /\ state.kind = "disk" /\ state.phase = "waiting"
  /\ state.free /\ state.owner
  /\ (~state.needsRollback \/ state.rollbackSaved)
  /\ state' = [state EXCEPT !.phase = "ready"]

SaveRollback ==
  /\ state.kind = "disk" /\ state.phase = "waiting"
  /\ state.free /\ state.owner /\ state.backup /\ state.needsRollback
  /\ state' = [state EXCEPT !.rollbackSaved = TRUE]

RemoveRecoveredBackup ==
  /\ state.kind = "disk" /\ state.rollbackSaved
  /\ state' = [state EXCEPT !.backup = FALSE]

StartService ==
  /\ state.kind = "disk" /\ state.phase = "ready"
  /\ state' = [state EXCEPT !.phase = "launched"]

ChooseBackend ==
  /\ state.kind = "backend"
  /\ state' = [state EXCEPT !.confirmed = TRUE, !.selected =
       IF state.desktop /\ state.enabled THEN state.preferred ELSE "windows"]

AcquireRoute ==
  /\ state.kind = "serve" /\ state.phase = "waiting"
  /\ state.readable /\ ((state.ours /\ state.sameTarget) \/ state.deadLoopback)
  /\ state' = [state EXCEPT !.phase = "acquired", !.ours = TRUE, !.sameTarget = TRUE]

RouteReassigned ==
  /\ state.kind = "serve" /\ state.phase = "acquired"
  /\ state' = [state EXCEPT !.sameTarget = FALSE]

ClearRoute ==
  /\ state.kind = "serve" /\ state.phase = "acquired"
  /\ state.readable /\ state.ours /\ state.sameTarget
  /\ state' = [state EXCEPT !.phase = "cleared"]

CopyGuestFile ==
  /\ state.kind = "guest" /\ state.ownsFile /\ ~state.canceled
  /\ state' = [state EXCEPT !.copied = TRUE, !.derived = state.mode = "document"]

CancelGuestFile ==
  /\ state.kind = "guest" /\ ~state.accepted
  /\ state' = [state EXCEPT !.canceled = TRUE, !.copied = FALSE, !.derived = FALSE]

DisplayCompactChoice ==
  /\ state.kind = "compact"
  /\ state' = [state EXCEPT !.phase =
       IF state.supported /\ state.ordinary THEN "shown" ELSE "hidden"]

ScrollSelection ==
  /\ state.kind = "selection"
  /\ state' = [state EXCEPT !.mounted = ~@]

ReplaceSelectionSource ==
  /\ state.kind = "selection" /\ ~state.copied
  /\ state' = [state EXCEPT !.source = 1 - @, !.retained = FALSE]

CopySelection ==
  /\ state.kind = "selection" /\ state.retained
  /\ state' = [state EXCEPT !.copied = TRUE,
                !.copiedAnchor = state.anchor, !.copiedFocus = state.focus]

FoldBlock ==
  /\ state.kind = "diff"
  /\ state' = [state EXCEPT !.applied = TRUE,
                !.folded = IF state.applied THEN {} ELSE {state.choice}]

Next ==
  \/ PaintMatches \/ AdmitNativeHistory \/ SearchAnother \/ WatchReady
  \/ DiskRecovered \/ AdmitService \/ SaveRollback \/ RemoveRecoveredBackup \/ StartService \/ ChooseBackend
  \/ AcquireRoute \/ RouteReassigned \/ ClearRoute \/ CopyGuestFile \/ CancelGuestFile
  \/ DisplayCompactChoice \/ ScrollSelection \/ ReplaceSelectionSource
  \/ CopySelection \/ FoldBlock \/ UNCHANGED state

TypeOK == state \in Window \cup History \cup Watch \cup Disk \cup Backend
                    \cup Serve \cup Guest \cup Compact \cup Selection \cup Diff

PaintStaysInWindow ==
  IF state.kind = "paint" THEN
    state.painted => state.counted /\ state.visible /\ (state.near \/ state.active)
  ELSE TRUE
HistoryUsesVerifiedSource ==
  IF state.kind = "history" THEN
    /\ state.admitted => (state.exact /\ state.stored)
    /\ state.fallback => ~(state.admitted \/ state.provider = "cursor")
  ELSE TRUE
OtherWorkspaceSearchCanFinish ==
  IF state.kind = "watch" THEN state.blocked => (~state.subscribed /\ ENABLED SearchAnother) ELSE TRUE
ServiceNeedsFreeDiskAndOwner ==
  IF state.kind = "disk" THEN
    /\ state.phase # "waiting" => state.free /\ state.owner
    /\ state.needsRollback /\ ~state.rollbackSaved => state.backup
  ELSE TRUE
BackendUsesEnabledChoice ==
  IF state.kind = "backend" THEN
    state.confirmed => state.selected = (IF state.desktop /\ state.enabled
                                        THEN state.preferred ELSE "windows")
  ELSE TRUE
RouteCleanupUsesAcquiredOwner ==
  IF state.kind = "serve" THEN
    state.phase = "cleared" => state.readable /\ state.ours /\ state.sameTarget
  ELSE TRUE
GuestCopyRespectsAdmission ==
  IF state.kind = "guest" THEN
    /\ state.derived => state.copied /\ state.ownsFile /\ state.mode = "document"
    /\ state.canceled => ~(state.copied \/ state.derived \/ state.accepted)
  ELSE TRUE
CompactChoiceUsesOrdinaryComposer ==
  IF state.kind = "compact" THEN state.phase = "shown" => state.supported /\ state.ordinary ELSE TRUE
PreviewCopyUsesRetainedOffsets ==
  IF state.kind = "selection" THEN
    state.copied => state.retained /\ state.copiedAnchor = state.anchor /\ state.copiedFocus = state.focus
  ELSE TRUE
DiffFoldUsesBlockIdentity ==
  IF state.kind = "diff" THEN state.folded \subseteq {state.choice} ELSE TRUE
====================================================================================
