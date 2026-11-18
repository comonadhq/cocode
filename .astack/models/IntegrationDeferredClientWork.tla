---------------------- MODULE IntegrationDeferredClientWork ----------------------
EXTENDS Naturals

VARIABLE state

Run == [mode: {"run"}, sameAttempt: BOOLEAN, sameProcess: BOOLEAN,
        finished: BOOLEAN, handoff: BOOLEAN, forced: BOOLEAN, pastDeadline: BOOLEAN]
Wait == [mode: {"wait"}, ownRun: BOOLEAN, actionable: BOOLEAN, open: BOOLEAN,
         decided: BOOLEAN, waiting: BOOLEAN]
Git == [mode: {"git"}, checkpoint: BOOLEAN, childExists: BOOLEAN,
        recurses: BOOLEAN, modified: BOOLEAN]
Pr == [mode: {"pr"}, host: 0..1, visible: 0..1, editing: BOOLEAN,
       decided: BOOLEAN, accepted: BOOLEAN]
Remote == [mode: {"remote"}, sameEnvironment: BOOLEAN, granted: BOOLEAN,
           routeAvailable: BOOLEAN, forwarded: BOOLEAN]
Browser == [mode: {"browser"}, phase: {"open", "closing", "closed"},
            unloadObserved: BOOLEAN, waitExpired: BOOLEAN]
Viewer == [mode: {"viewer"}, sameItem: BOOLEAN, presented: BOOLEAN,
           nativeClosed: BOOLEAN, restarted: BOOLEAN,
           sameRevision: BOOLEAN, applied: BOOLEAN]
Usage == [mode: {"usage"}, sameRecord: BOOLEAN, sameDirectory: BOOLEAN,
          accounted: BOOLEAN, count: 0..2]
Draft == [mode: {"draft"}, reusableChoice: BOOLEAN, switched: BOOLEAN,
          chosen: {"user", "environment"}]
File == [mode: {"file"}, worktreeMatch: BOOLEAN, projectMatch: BOOLEAN,
         resolved: {"none", "worktree", "project"}]
Schedule == [mode: {"schedule"}, kind: {"once", "recurring"}, sameRun: BOOLEAN,
             nextRun: BOOLEAN, result: {"pending", "completed", "interrupted", "failed"},
             removed: BOOLEAN]
Pi == [mode: {"pi"}, currentBinding: BOOLEAN, confirmed: BOOLEAN,
       stopped: BOOLEAN, selected: {"previous", "new"}]
SparseWorktree == [mode: {"sparse"}, requested: BOOLEAN, hasGitlink: BOOLEAN,
                   manifestOnDisk: BOOLEAN, manifestCommitted: BOOLEAN, initialized: BOOLEAN]
LinuxPackage == [mode: {"linux"}, strong: 0..2, weak: 0..2,
                 floor: 0..2, published: BOOLEAN]

Init ==
  \/ state \in {s \in Run: ~s.finished /\ ~s.handoff /\ ~s.forced}
  \/ state \in {s \in Wait: ~s.decided /\ ~s.waiting}
  \/ state \in {s \in Git: ~s.modified}
  \/ state = [mode |-> "pr", host |-> 0, visible |-> 0, editing |-> FALSE,
              decided |-> FALSE, accepted |-> FALSE]
  \/ state \in {s \in Remote: ~s.forwarded}
  \/ state = [mode |-> "browser", phase |-> "open", unloadObserved |-> FALSE, waitExpired |-> FALSE]
  \/ state \in {s \in Viewer: ~s.restarted /\ ~s.applied}
  \/ state \in {s \in Usage: ~s.accounted /\ s.count = 0}
  \/ state \in {s \in Draft: ~s.switched /\ s.chosen = "user"}
  \/ state \in {s \in File: s.resolved = "none"}
  \/ state \in {s \in Schedule: s.result = "pending" /\ ~s.removed}
  \/ state \in {s \in Pi: s.selected = "previous"}
  \/ state \in {s \in SparseWorktree: ~s.initialized}
  \/ state \in {s \in LinuxPackage: s.floor = 0 /\ ~s.published}

EndOwnedRun ==
  /\ state.mode = "run" /\ state.sameAttempt /\ state.sameProcess
  /\ state' = [state EXCEPT !.finished = TRUE]

CompleteHandoff ==
  /\ state.mode = "run" /\ state.sameAttempt /\ state.sameProcess /\ state.finished
  /\ state' = [state EXCEPT !.handoff = TRUE]

ExposeForceStop ==
  /\ state.mode = "run" /\ state.sameAttempt /\ state.pastDeadline /\ ~state.finished
  /\ state' = [state EXCEPT !.forced = TRUE]

WaitForOwnWork ==
  /\ state.mode = "wait"
  /\ state' = [state EXCEPT !.decided = TRUE,
                 !.waiting = state.ownRun /\ state.actionable /\ state.open]

RestoreSubmodule ==
  /\ state.mode = "git" /\ state.checkpoint /\ state.childExists
  /\ state' = [state EXCEPT !.modified = TRUE]

StartPrEdit ==
  /\ state.mode = "pr" /\ ~state.editing /\ ~state.decided
  /\ state' = [state EXCEPT !.editing = TRUE, !.visible = 1]

SettlePrEdit ==
  /\ state.mode = "pr" /\ state.editing /\ ~state.decided
  /\ \E accepted \in BOOLEAN:
       state' = [state EXCEPT !.editing = FALSE, !.decided = TRUE, !.accepted = accepted,
                            !.host = IF accepted THEN 1 ELSE state.host,
                            !.visible = IF accepted THEN 1 ELSE state.host]

Forward ==
  /\ state.mode = "remote" /\ state.sameEnvironment /\ state.granted /\ state.routeAvailable
  /\ state' = [state EXCEPT !.forwarded = TRUE]

CloseBrowser ==
  /\ state.mode = "browser" /\ state.phase = "open"
  /\ state' = [state EXCEPT !.phase = "closing"]

ObserveUnload ==
  /\ state.mode = "browser" /\ state.phase = "closing"
  /\ state' \in {[state EXCEPT !.unloadObserved = TRUE], [state EXCEPT !.waitExpired = TRUE]}

ReleaseBrowser ==
  /\ state.mode = "browser" /\ state.phase = "closing"
  /\ (state.unloadObserved \/ state.waitExpired)
  /\ state' = [state EXCEPT !.phase = "closed"]

OpenViewer ==
  /\ state.mode = "viewer" /\ (~state.sameItem \/ (state.presented /\ state.nativeClosed))
  /\ state' = [state EXCEPT !.restarted = TRUE]

ApplyViewerCallback ==
  /\ state.mode = "viewer" /\ state.sameRevision
  /\ state' = [state EXCEPT !.applied = TRUE, !.presented = TRUE]

AccountForUsage ==
  /\ state.mode = "usage"
  /\ state' = [state EXCEPT !.accounted = TRUE,
                 !.count = IF state.sameRecord \/ state.sameDirectory THEN 1 ELSE 2]

SwitchDraft ==
  /\ state.mode = "draft"
  /\ state' = [state EXCEPT !.switched = TRUE,
                 !.chosen = IF state.reusableChoice THEN "user" ELSE "environment"]

ResolveFile ==
  /\ state.mode = "file"
  /\ state' = [state EXCEPT !.resolved = IF state.worktreeMatch THEN "worktree"
                ELSE IF state.projectMatch THEN "project" ELSE "none"]

ObserveTurnEnd ==
  /\ state.mode = "schedule" /\ state.result = "pending"
  /\ \E result \in {"completed", "interrupted", "failed"}:
       state' = [state EXCEPT !.result = result]

ConsumeOneTimeTask ==
  /\ state.mode = "schedule" /\ state.kind = "once" /\ state.sameRun
  /\ ~state.nextRun /\ state.result = "completed"
  /\ state' = [state EXCEPT !.removed = TRUE]

SelectPiSession ==
  /\ state.mode = "pi" /\ state.currentBinding /\ state.confirmed
  /\ state' = [state EXCEPT !.selected = "new"]

InitializeSparseSubmodule ==
  /\ state.mode = "sparse" /\ state.requested /\ state.hasGitlink
  /\ (state.manifestOnDisk \/ state.manifestCommitted)
  /\ state' = [state EXCEPT !.initialized = TRUE]

PackageLinux ==
  /\ state.mode = "linux" /\ state.strong <= 1
  /\ state' = [state EXCEPT !.published = TRUE, !.floor = state.strong]

Next == EndOwnedRun \/ CompleteHandoff \/ ExposeForceStop \/ WaitForOwnWork
        \/ RestoreSubmodule \/ StartPrEdit \/ SettlePrEdit \/ Forward
        \/ CloseBrowser \/ ObserveUnload \/ ReleaseBrowser \/ OpenViewer
        \/ ApplyViewerCallback \/ AccountForUsage \/ SwitchDraft \/ ResolveFile \/ ObserveTurnEnd
        \/ ConsumeOneTimeTask \/ SelectPiSession \/ InitializeSparseSubmodule \/ PackageLinux
        \/ UNCHANGED state
TypeOK == state \in Run \cup Wait \cup Git \cup Pr \cup Remote \cup Browser
                    \cup Viewer \cup Usage \cup Draft \cup File \cup Schedule \cup Pi
                    \cup SparseWorktree \cup LinuxPackage

RunChangesUseCurrentOwner ==
  IF state.mode = "run" THEN
    /\ (state.finished => state.sameAttempt /\ state.sameProcess)
    /\ (state.handoff => state.finished)
    /\ (state.forced => state.sameAttempt /\ state.pastDeadline)
  ELSE TRUE
WaitUsesOwnActionableWork ==
  IF state.mode = "wait" THEN state.decided =>
    state.waiting = (state.ownRun /\ state.actionable /\ state.open) ELSE TRUE
RestoreRequiresChildCheckpoint ==
  IF state.mode = "git" THEN state.modified => state.childExists /\ state.checkpoint ELSE TRUE
FailedPrEditKeepsHostAnswer ==
  IF state.mode = "pr" THEN
    /\ (state.decided => state.visible = state.host)
    /\ (state.decided /\ ~state.accepted => state.host = 0)
  ELSE TRUE
ForwardRetainsEnvironment ==
  IF state.mode = "remote" THEN state.forwarded =>
    state.sameEnvironment /\ state.granted /\ state.routeAvailable ELSE TRUE
BrowserClosesAfterUnloadOrLimit ==
  IF state.mode = "browser" THEN state.phase = "closed" =>
    state.unloadObserved \/ state.waitExpired ELSE TRUE
ViewerReopensAfterNativeClose ==
  IF state.mode = "viewer" THEN
    /\ (state.restarted /\ state.sameItem => state.presented /\ state.nativeClosed)
    /\ (state.applied => state.sameRevision)
  ELSE TRUE
UsageCountsEachRecordOnce ==
  IF state.mode = "usage" THEN state.accounted /\ (state.sameRecord \/ state.sameDirectory) =>
    state.count = 1 ELSE TRUE
DraftKeepsSupportedChoice ==
  IF state.mode = "draft" THEN state.switched /\ state.reusableChoice =>
    state.chosen = "user" ELSE TRUE
FilesChooseMatchingWorktree ==
  IF state.mode = "file" THEN
    /\ (state.resolved = "project" => ~state.worktreeMatch /\ state.projectMatch)
    /\ (state.resolved = "worktree" => state.worktreeMatch)
  ELSE TRUE
OneTimeRemovalFollowsCompletion ==
  IF state.mode = "schedule" THEN state.removed => state.kind = "once"
    /\ state.sameRun /\ ~state.nextRun /\ state.result = "completed" ELSE TRUE
PiKeepsVerifiedSession ==
  IF state.mode = "pi" THEN state.selected = "new" =>
    state.currentBinding /\ state.confirmed ELSE TRUE
SparseSubmoduleNeedsCommittedIdentity ==
  IF state.mode = "sparse" THEN state.initialized =>
    state.requested /\ state.hasGitlink /\ (state.manifestOnDisk \/ state.manifestCommitted)
  ELSE TRUE
LinuxPackageUsesStrongRequirements ==
  IF state.mode = "linux" THEN state.published =>
    state.floor = state.strong /\ state.strong <= 1 ELSE TRUE
=============================================================================
