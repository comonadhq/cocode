----------------------- MODULE IntegrationDeferredRuntime -----------------------
EXTENDS Naturals

VARIABLE state

Launch == [mode: {"launch"}, platform: {"linux", "windows"},
           trampoline: BOOLEAN, started: BOOLEAN, cwdCheck: {"none", "main", "child", "worker"}]
Windows == [mode: {"windows"}, owner: {"none", "first", "second"}, starts: 0..2,
            sharedPipe: BOOLEAN]
Release == [mode: {"release"}, plannedArchive: BOOLEAN, matchingBytes: BOOLEAN,
            validated: BOOLEAN, published: BOOLEAN]
Elicitation == [mode: {"elicitation"}, sameThread: BOOLEAN, supportedForm: BOOLEAN,
               decision: {"none", "accept", "decline"},
               result: {"none", "prompt", "cancel", "accept", "decline"}]
Steer == [mode: {"steer"}, result: {"declined", "unknown", "confirmed"}, retried: BOOLEAN]
Grok == [mode: {"grok"}, foregroundDone: BOOLEAN, backgroundOpen: BOOLEAN,
         received: BOOLEAN, terminal: BOOLEAN]
Wait == [mode: {"wait"}, ownRun: BOOLEAN, shellOpen: BOOLEAN, activeWait: BOOLEAN,
         observed: BOOLEAN, awaited: BOOLEAN]
Monitor == [mode: {"monitor"}, event: {"line", "completion", "schedule"},
            localLine: BOOLEAN, parentWake: BOOLEAN, scheduleWake: BOOLEAN]
Checkpoint == [mode: {"checkpoint"}, sameFile: BOOLEAN, sameRules: BOOLEAN,
               oldBlobPresent: BOOLEAN, captured: BOOLEAN, reused: BOOLEAN]
Output == [mode: {"output"}, legacyWriter: BOOLEAN, settled: BOOLEAN, knownShape: BOOLEAN,
           presented: BOOLEAN, decoded: BOOLEAN]
Unicode == [mode: {"unicode"}, writeColumn: 0..2, wide: BOOLEAN,
            written: BOOLEAN, oldCellStart: 0..2, oldCellEnd: 0..2]
Device == [mode: {"device"}, permission: BOOLEAN, latestToken: 0..2, lookupToken: 0..2,
           currentLookup: BOOLEAN, acknowledged: BOOLEAN, registeredToken: 0..2,
           ready: BOOLEAN]
Idle == [mode: {"idle"}, checked: 0..5, due: BOOLEAN, currentOwner: BOOLEAN,
         directRefresh: BOOLEAN, currentResult: BOOLEAN]

Init ==
  \/ state \in {s \in Launch : ~s.started /\ s.cwdCheck = "none"}
  \/ state = [mode |-> "windows", owner |-> "none", starts |-> 0, sharedPipe |-> FALSE]
  \/ state \in {s \in Release : ~s.validated /\ ~s.published}
  \/ state \in {s \in Elicitation : s.result = "none"}
  \/ state \in {s \in Steer : ~s.retried}
  \/ state \in {s \in Grok : ~s.received /\ ~s.terminal}
  \/ state \in {s \in Wait : ~s.observed /\ ~s.awaited}
  \/ state \in {s \in Monitor : ~s.localLine /\ ~s.parentWake /\ ~s.scheduleWake}
  \/ state \in {s \in Checkpoint : ~s.captured /\ ~s.reused}
  \/ state \in {s \in Output : ~s.presented /\ ~s.decoded}
  \/ state \in {s \in Unicode : ~s.written /\ s.oldCellStart = 0 /\ s.oldCellEnd = 0}
  \/ state \in {s \in Device : ~s.acknowledged /\ ~s.ready /\ s.registeredToken = 0}
  \/ state \in {s \in Idle : s.checked = 0 /\ ~s.currentResult}

PrepareLaunch ==
  /\ state.mode = "launch" /\ ~state.started
  /\ state' = [state EXCEPT !.started = TRUE,
                             !.cwdCheck = IF state.platform = "linux" /\ state.trampoline
                                          THEN "child" ELSE "worker"]

BeginNativeSpawn ==
  /\ state.mode = "windows" /\ state.starts < 2
  /\ state.owner = "none"
  /\ state' = [state EXCEPT !.owner = IF state.starts = 0 THEN "first" ELSE "second",
                             !.starts = @ + 1, !.sharedPipe = state.owner # "none"]

EndNativeSpawn ==
  /\ state.mode = "windows" /\ state.owner # "none"
  /\ state' = [state EXCEPT !.owner = "none"]

ValidateRelease ==
  /\ state.mode = "release" /\ state.plannedArchive /\ state.matchingBytes
  /\ state' = [state EXCEPT !.validated = TRUE]

PublishRelease ==
  /\ state.mode = "release" /\ state.validated
  /\ state' = [state EXCEPT !.published = TRUE]

OfferElicitation ==
  /\ state.mode = "elicitation" /\ state.result = "none"
  /\ state' = [state EXCEPT !.result = IF state.sameThread /\ state.supportedForm
                                       THEN "prompt" ELSE "cancel"]

AnswerElicitation ==
  /\ state.mode = "elicitation" /\ state.result = "prompt" /\ state.decision # "none"
  /\ state' = [state EXCEPT !.result = state.decision]

RetrySteer ==
  /\ state.mode = "steer"
  /\ state.result = "declined"
  /\ state' = [state EXCEPT !.retried = TRUE]

ObserveGrokTurn ==
  /\ state.mode = "grok"
  /\ state' = [state EXCEPT !.received = TRUE, !.terminal = state.foregroundDone]

ObserveWait ==
  /\ state.mode = "wait" /\ ~state.observed
  /\ state' = [state EXCEPT !.observed = TRUE,
                             !.awaited = state.ownRun /\ state.shellOpen /\ state.activeWait]

ReleaseWait ==
  /\ state.mode = "wait" /\ state.activeWait
  /\ state' = [state EXCEPT !.activeWait = FALSE, !.awaited = FALSE]

RouteMonitorEvent ==
  /\ state.mode = "monitor"
  /\ state' = [state EXCEPT !.localLine = state.event = "line",
                             !.parentWake = state.event = "completion",
                             !.scheduleWake = state.event = "schedule"]

CaptureTree ==
  /\ state.mode = "checkpoint" /\ ~state.captured
  /\ state' = [state EXCEPT !.captured = TRUE,
                             !.reused = state.sameFile /\ state.sameRules /\ state.oldBlobPresent]

PresentOutput ==
  /\ state.mode = "output" /\ ~state.presented
  /\ state' = [state EXCEPT !.presented = TRUE,
                             !.decoded = state.legacyWriter /\ state.settled /\ state.knownShape]

WriteCell ==
  /\ state.mode = "unicode" /\ ~state.written
  /\ state' = [state EXCEPT !.written = TRUE,
                             !.oldCellStart = 0,
                             !.oldCellEnd = IF state.wide /\ state.writeColumn = 1
                                            THEN 2 ELSE state.writeColumn]

AcknowledgeDevice ==
  /\ state.mode = "device" /\ ~state.acknowledged
  /\ LET token == IF ~state.permission THEN 0
                  ELSE IF state.currentLookup /\ state.lookupToken # 0
                  THEN state.lookupToken ELSE state.latestToken
     IN state' = [state EXCEPT !.acknowledged = TRUE, !.registeredToken = token, !.ready = token # 0]

CheckIdleBranch ==
  /\ state.mode = "idle" /\ state.due /\ state.checked < 4
  /\ state' = [state EXCEPT !.checked = @ + 1, !.currentResult = state.currentOwner]

RefreshBranchDirectly ==
  /\ state.mode = "idle" /\ state.directRefresh
  /\ state' = [state EXCEPT !.currentResult = state.currentOwner]

Next ==
  \/ PrepareLaunch \/ BeginNativeSpawn \/ EndNativeSpawn
  \/ ValidateRelease \/ PublishRelease \/ OfferElicitation \/ AnswerElicitation
  \/ RetrySteer \/ ObserveGrokTurn \/ ObserveWait \/ ReleaseWait \/ RouteMonitorEvent
  \/ CaptureTree \/ PresentOutput \/ WriteCell \/ AcknowledgeDevice
  \/ CheckIdleBranch \/ RefreshBranchDirectly
  \/ UNCHANGED state

TypeOK == state \in Launch \cup Windows \cup Release \cup Elicitation \cup Steer \cup Grok
                   \cup Wait \cup Monitor \cup Checkpoint \cup Output \cup Unicode \cup Device \cup Idle

LaunchChecksStayOffCaller == state.mode = "launch" /\ state.started =>
  state.cwdCheck \in {"child", "worker"}

WindowsLaunchOwnsNativePipes == state.mode = "windows" => ~state.sharedPipe

ReleaseUsesPlannedVerifiedArchive == state.mode = "release" /\ state.published =>
  state.plannedArchive /\ state.matchingBytes /\ state.validated

ElicitationRequiresCurrentOwner == state.mode = "elicitation" =>
  /\ (state.result \in {"prompt", "accept", "decline"} => state.sameThread /\ state.supportedForm)
  /\ (state.result \in {"accept", "decline"} => state.result = state.decision)

UnknownSteerNeverRetries == state.mode = "steer" /\ state.result = "unknown" => ~state.retried

GrokTerminalFollowsForeground == state.mode = "grok" /\ state.received =>
  state.terminal = state.foregroundDone

ExplicitWaitTracksOwnedShell == state.mode = "wait" /\ state.observed =>
  state.awaited = (state.ownRun /\ state.shellOpen /\ state.activeWait)

MonitorLineDoesNotWakeOwner == state.mode = "monitor" =>
  /\ (state.event = "line" => ~state.parentWake /\ ~state.scheduleWake)
  /\ (state.parentWake => state.event = "completion")
  /\ (state.scheduleWake => state.event = "schedule")

ReusedBlobHasCurrentEvidence == state.mode = "checkpoint" /\ state.reused =>
  state.captured /\ state.sameFile /\ state.sameRules /\ state.oldBlobPresent

LiteralOutputPreservesSource == state.mode = "output" /\ state.decoded =>
  state.presented /\ state.legacyWriter /\ state.settled /\ state.knownShape

OverwriteCoversWholeWideCell == state.mode = "unicode" /\ state.written /\
  state.wide /\ state.writeColumn = 1 => state.oldCellStart = 0 /\ state.oldCellEnd = 2

NotificationReadyUsesAcceptedToken == state.mode = "device" /\ state.acknowledged =>
  /\ state.ready = (state.permission /\ state.registeredToken # 0)
  /\ (state.permission /\ (~state.currentLookup \/ state.lookupToken = 0) =>
      state.registeredToken = state.latestToken)
  /\ (~state.permission => state.registeredToken = 0)
IdleSweepUsesBoundAndCurrentOwner == state.mode = "idle" =>
  /\ state.checked <= 4
  /\ (state.currentResult => state.currentOwner /\ (state.due \/ state.directRefresh))
===============================================================================
