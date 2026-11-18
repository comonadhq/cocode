----------------------- MODULE IntegrationNightlySupplement -----------------------
EXTENDS Naturals, FiniteSets

VARIABLE state

Process == [mode: {"process"}, expectedOwner: BOOLEAN, birthMatches: BOOLEAN,
            stopped: BOOLEAN]
Ssh == [mode: {"ssh"}, ownerReady: BOOLEAN, sameOwner: BOOLEAN, olderRequest: BOOLEAN,
        attached: BOOLEAN, replaced: BOOLEAN]
Issue == [mode: {"issue"}, exactHost: BOOLEAN, projectBound: BOOLEAN,
          allowed: BOOLEAN, localWrite: BOOLEAN, read: BOOLEAN, wrote: BOOLEAN]
IssueNumbers == 1..3
IssuePage == [mode: {"issuePage"}, updates: [IssueNumbers -> 0..2],
              eligible: SUBSET IssueNumbers, sample: SUBSET IssueNumbers, size: 1..2,
              loaded: BOOLEAN, page: SUBSET IssueNumbers]
Launch == [mode: {"launch"}, explicit: {"root", "current", "new", "none"},
           default: {"root", "current", "new"}, exactBranchFree: BOOLEAN,
           chosen: {"pending", "refused", "root", "current", "new"}]
Status == [mode: {"status"}, detailed: BOOLEAN,
           answered: BOOLEAN, total: {"none", "current", "stale"}]
Delegate == [mode: {"delegate"}, admitted: BOOLEAN, ready: BOOLEAN, expired: BOOLEAN,
             sent: BOOLEAN, handle: BOOLEAN, wait: {"pending", "timed-out", "done"}]
Pair == [mode: {"pair"}, oneTime: BOOLEAN, exactSecret: BOOLEAN, matches: BOOLEAN,
         scope: BOOLEAN, consumed: BOOLEAN]
Shutdown == [mode: {"shutdown"}, forwarded: BOOLEAN, expired: BOOLEAN,
             ownedChild: BOOLEAN, forced: BOOLEAN]
Backup == [mode: {"backup"}, separateFiles: BOOLEAN, currentHasAll: BOOLEAN,
           backupReadable: BOOLEAN, alreadyOpened: BOOLEAN, removed: BOOLEAN]
Cli == [mode: {"cli"}, requested: 0..1, printed: BOOLEAN, effective: 0..1]
Panel == [mode: {"panel"}, eligible: BOOLEAN, keyboardOwned: BOOLEAN,
          repeat: BOOLEAN, open: BOOLEAN, changed: BOOLEAN]
Device == [mode: {"device"}, configuredSdk: BOOLEAN, fallbackIsSdk: BOOLEAN,
           scanned: BOOLEAN, selected: {"none", "configured", "fallback"}]
Preview == [mode: {"preview"}, sameViewport: BOOLEAN, connected: BOOLEAN,
            captured: BOOLEAN, rect: {"none", "live", "retained"}]
Wsl == [mode: {"wsl"}, access: BOOLEAN, stale: BOOLEAN, visited: BOOLEAN, queried: BOOLEAN]
Message == [mode: {"message"}, validResult: BOOLEAN, admitted: BOOLEAN,
            complete: BOOLEAN, shown: BOOLEAN]
Reader == [mode: {"reader"}, inputSize: 0..5, offset: 0..5, scanned: 0..5,
           completed: BOOLEAN, decoded: BOOLEAN]
Content == [mode: {"content"}, inBody: BOOLEAN, formatValid: BOOLEAN,
            acceptedTurn: BOOLEAN, emitted: BOOLEAN]
Link == [mode: {"link"}, closedThread: BOOLEAN, owned: BOOLEAN,
         waiting: BOOLEAN, dismissed: BOOLEAN, wokeAgent: BOOLEAN]

Init ==
  \/ state \in {s \in Process : ~s.stopped}
  \/ state \in {s \in Ssh : ~s.attached /\ ~s.replaced}
  \/ state \in {s \in Issue : ~s.read /\ ~s.wrote}
  \/ state \in {s \in IssuePage : ~s.loaded /\ s.page = {} /\ s.sample \subseteq s.eligible
                  /\ (Cardinality(s.sample) < s.size => s.sample = s.eligible)}
  \/ state \in {s \in Launch : s.chosen = "pending"}
  \/ state \in {s \in Status : ~s.answered /\ s.total = "none"}
  \/ state \in {s \in Delegate : ~s.sent /\ ~s.handle /\ s.wait = "pending"}
  \/ state \in {s \in Pair : ~s.consumed}
  \/ state \in {s \in Shutdown : ~s.forced}
  \/ state \in {s \in Backup : ~s.removed}
  \/ state \in {s \in Cli : ~s.printed /\ s.effective = 0}
  \/ state \in {s \in Panel : ~s.changed}
  \/ state \in {s \in Device : ~s.scanned /\ s.selected = "none"}
  \/ state \in {s \in Preview : ~s.captured /\ s.rect = "none"}
  \/ state \in {s \in Wsl : ~s.visited /\ ~s.queried}
  \/ state \in {s \in Message : ~s.shown}
  \/ state \in {s \in Reader : s.offset = 0 /\ s.scanned = 0 /\ ~s.decoded}
  \/ state \in {s \in Content : ~s.emitted}
  \/ state \in {s \in Link : ~s.dismissed /\ ~s.wokeAgent}

StopOwnedRelay ==
  /\ state.mode = "process" /\ state.expectedOwner /\ state.birthMatches
  /\ state' = [state EXCEPT !.stopped = TRUE]

AttachBootOwner ==
  /\ state.mode = "ssh" /\ state.ownerReady /\ state.sameOwner
  /\ state' = [state EXCEPT !.attached = TRUE]

ReplaceBootOwner ==
  /\ state.mode = "ssh" /\ state.ownerReady /\ state.sameOwner /\ ~state.olderRequest
  /\ state' = [state EXCEPT !.replaced = TRUE]

ReadIssue ==
  /\ state.mode = "issue" /\ state.exactHost /\ state.projectBound /\ state.allowed
  /\ state' = [state EXCEPT !.read = TRUE, !.wrote = state.localWrite]

NewestIssues(rows) ==
  {row \in rows : Cardinality({other \in rows :
      state.updates[other] > state.updates[row]
      \/ (state.updates[other] = state.updates[row] /\ other > row)}) < state.size}

ReadIssuePage ==
  /\ state.mode = "issuePage" /\ ~state.loaded
  /\ LET candidates == IF Cardinality(state.sample) < state.size THEN state.sample
                        ELSE {row \in state.eligible : \E sample \in NewestIssues(state.sample) :
                                state.updates[row] >= state.updates[sample]}
     IN state' = [state EXCEPT !.loaded = TRUE, !.page = NewestIssues(candidates)]

AdmitLaunch ==
  /\ state.mode = "launch" /\ state.chosen = "pending"
  /\ LET strategy == IF state.explicit = "none" THEN state.default ELSE state.explicit
     IN state' = [state EXCEPT !.chosen = IF strategy = "new" /\ ~state.exactBranchFree
                                           THEN "refused" ELSE strategy]

PublishStatus ==
  /\ state.mode = "status" /\ ~state.answered
  /\ state' = [state EXCEPT !.answered = TRUE,
               !.total = IF state.detailed THEN "current" ELSE "none"]

ReturnDelegate ==
  /\ state.mode = "delegate" /\ state.admitted /\ (state.expired \/ state.ready)
  /\ state' = [state EXCEPT !.sent = TRUE, !.handle = TRUE,
                             !.wait = IF state.ready THEN "done" ELSE "timed-out"]

AcceptPair ==
  /\ state.mode = "pair" /\ state.scope
  /\ (state.exactSecret \/ (state.oneTime /\ state.matches))
  /\ state' = [state EXCEPT !.consumed = TRUE]

EscalateShutdown ==
  /\ state.mode = "shutdown" /\ state.forwarded /\ state.expired /\ state.ownedChild
  /\ state' = [state EXCEPT !.forced = TRUE]

RemoveBackup ==
  /\ state.mode = "backup" /\ state.separateFiles /\ ~state.alreadyOpened
  /\ state.currentHasAll /\ state.backupReadable
  /\ state' = [state EXCEPT !.removed = TRUE]

PrintHint ==
  /\ state.mode = "cli"
  /\ state' = [state EXCEPT !.printed = TRUE, !.effective = state.requested]

TogglePanel ==
  /\ state.mode = "panel" /\ state.eligible /\ state.keyboardOwned /\ ~state.repeat
  /\ state' = [state EXCEPT !.open = ~@, !.changed = TRUE]

ChooseSdk ==
  /\ state.mode = "device"
  /\ state' = [state EXCEPT !.scanned = TRUE,
               !.selected = IF state.configuredSdk THEN "configured"
                            ELSE IF state.fallbackIsSdk THEN "fallback" ELSE "none"]

CapturePick ==
  /\ state.mode = "preview"
  /\ state' = [state EXCEPT !.captured = TRUE, !.rect =
       IF state.connected THEN "live" ELSE IF state.sameViewport THEN "retained" ELSE "none"]

VisitWsl ==
  /\ state.mode = "wsl"
  /\ state' = [state EXCEPT !.visited = TRUE, !.queried = state.access \/ state.stale]

ShowMessage ==
  /\ state.mode = "message" /\ state.validResult /\ state.admitted /\ state.complete
  /\ state' = [state EXCEPT !.shown = TRUE]

AdvanceReader ==
  /\ state.mode = "reader" /\ state.offset < state.inputSize
  /\ state' = [state EXCEPT !.offset = @ + 1, !.scanned = @ + 1]

DecodeRecord ==
  /\ state.mode = "reader" /\ state.completed /\ state.offset = state.inputSize
  /\ state' = [state EXCEPT !.decoded = TRUE]

EmitContent ==
  /\ state.mode = "content" /\ state.inBody /\ state.formatValid /\ state.acceptedTurn
  /\ state' = [state EXCEPT !.emitted = TRUE]

DismissLink ==
  /\ state.mode = "link" /\ state.closedThread /\ state.owned /\ state.waiting
  /\ state' = [state EXCEPT !.dismissed = TRUE, !.waiting = FALSE]

Next == StopOwnedRelay \/ AttachBootOwner \/ ReplaceBootOwner \/ ReadIssue \/ ReadIssuePage \/ AdmitLaunch
        \/ PublishStatus \/ ReturnDelegate \/ AcceptPair \/ EscalateShutdown \/ RemoveBackup
        \/ PrintHint \/ TogglePanel \/ ChooseSdk \/ CapturePick \/ VisitWsl \/ ShowMessage
        \/ AdvanceReader \/ DecodeRecord \/ EmitContent \/ DismissLink
        \/ UNCHANGED state

TypeOK == state \in Process \cup Ssh \cup Issue \cup IssuePage \cup Launch \cup Status \cup Delegate \cup Pair
                    \cup Shutdown \cup Backup \cup Cli \cup Panel \cup Device \cup Preview
                    \cup Wsl \cup Message \cup Reader \cup Content \cup Link

RecoveredRelayKeepsOwner == state.mode = "process" /\ state.stopped =>
  state.expectedOwner /\ state.birthMatches
SshKeepsNewerLiveOwner == state.mode = "ssh" =>
  /\ (state.attached => state.ownerReady /\ state.sameOwner)
  /\ (state.replaced => state.ownerReady /\ state.sameOwner /\ ~state.olderRequest)
IssueReadsUseBoundDestination == state.mode = "issue" =>
  /\ (state.read => state.exactHost /\ state.projectBound /\ state.allowed)
  /\ (state.wrote => state.localWrite)
IssuePageKeepsNewestMatches == state.mode = "issuePage" /\ state.loaded =>
  state.page = NewestIssues(state.eligible)
LaunchKeepsRequestedPlacement == state.mode = "launch" =>
  /\ (state.chosen \in {"root", "current", "new"} =>
      state.chosen = (IF state.explicit = "none" THEN state.default ELSE state.explicit))
  /\ (state.chosen = "new" => state.exactBranchFree)
DetailedGitTotalsAreCurrent == state.mode = "status" /\ state.answered =>
  state.total = (IF state.detailed THEN "current" ELSE "none")
DelegateReturnsAcceptedHandle == state.mode = "delegate" /\ state.sent =>
  state.handle /\ state.admitted /\ (state.ready \/ state.expired)
PairingKeepsIdentityAndGrant == state.mode = "pair" /\ state.consumed =>
  state.scope /\ (state.exactSecret \/ (state.oneTime /\ state.matches))
ShutdownEscalatesOwnedChild == state.mode = "shutdown" /\ state.forced =>
  state.forwarded /\ state.expired /\ state.ownedChild
BackupKeepsUnmigratedRecords == state.mode = "backup" /\ state.removed =>
  state.currentHasAll /\ state.separateFiles /\ state.backupReadable /\ ~state.alreadyOpened
CliHintsKeepSelectedHome == state.mode = "cli" /\ state.printed =>
  state.effective = state.requested
IssuePanelUsesItsOwnShortcut == state.mode = "panel" /\ state.changed =>
  state.eligible /\ state.keyboardOwned /\ ~state.repeat
SdkSelectionUsesValidRoot == state.mode = "device" /\ state.scanned =>
  /\ (state.selected = "configured" => state.configuredSdk)
  /\ (state.selected = "fallback" => state.fallbackIsSdk)
PreviewRectTracksVisiblePage == state.mode = "preview" /\ state.captured =>
  /\ (state.rect = "retained" => state.sameViewport)
  /\ (state.rect = "live" => state.connected)
WslAccessAlwaysRefreshes == state.mode = "wsl" /\ state.visited =>
  state.queried = (state.access \/ state.stale)
VisibleMessageUsesSuccess == state.mode = "message" /\ state.shown =>
  state.validResult /\ state.admitted /\ state.complete
ReaderScansNewDataOnly == state.mode = "reader" =>
  /\ state.scanned = state.offset
  /\ (state.decoded => state.completed /\ state.offset = state.inputSize)
EmittedContentUsesAdmittedInput == state.mode = "content" /\ state.emitted =>
  state.inBody /\ state.formatValid /\ state.acceptedTurn
ClosedThreadClearsOwnedLink == state.mode = "link" /\ state.dismissed =>
  state.closedThread /\ state.owned /\ ~state.waiting /\ ~state.wokeAgent
===============================================================================
