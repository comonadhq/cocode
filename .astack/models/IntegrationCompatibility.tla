------------------------- MODULE IntegrationCompatibility -------------------------
EXTENDS Naturals

VARIABLE state

Launcher == [kind: {"launcher"}, owned: BOOLEAN, initiallyEmpty: BOOLEAN,
             competitor: BOOLEAN, replaced: BOOLEAN, absoluteExec: BOOLEAN]
ShellPath == [kind: {"path"}, ready: BOOLEAN, announced: BOOLEAN, observed: BOOLEAN]
Feedback == [kind: {"feedback"}, outcome: {"routine", "actionable", "failed"},
             acted: BOOLEAN, feedback: BOOLEAN, toast: BOOLEAN]
Thread == [kind: {"thread"}, selected: 0..1, target: 0..1, matches: BOOLEAN,
           connection: {"live", "sync", "offline"}, elapsed: BOOLEAN, warm: BOOLEAN,
           allowed: BOOLEAN, interruptible: BOOLEAN, exposed: BOOLEAN, rendered: BOOLEAN,
           status: {"idle", "sync", "working", "waiting", "failed", "done", "snoozed"},
           spoken: {"none", "idle", "sync", "working", "waiting", "failed", "done", "snoozed"}]
List == [kind: {"list"}, thread: 0..1, claimedThread: 0..1, owner: BOOLEAN,
         phase: {"idle", "slid", "refused", "committed"}, gap: 0..2, claim: BOOLEAN]
Selection == [kind: {"model"}, seeded: 0..1, saved: 0..1, destination: 0..1, explicit: 0..1,
              moved: BOOLEAN, started: BOOLEAN, picked: BOOLEAN, decided: BOOLEAN,
              current: 0..1, traitSource: 0..1, keptTrait: BOOLEAN]
Upload == [kind: {"upload"}, currentDraft: 0..1, capturedDraft: 0..1,
           resident: BOOLEAN, stillLive: BOOLEAN, refreshed: BOOLEAN,
           accepted: BOOLEAN, projected: BOOLEAN, sent: BOOLEAN, shown: BOOLEAN]
Markdown == [kind: {"markdown"}, previousList: BOOLEAN, plainProse: BOOLEAN, emptyLines: 0..2,
             serialized: BOOLEAN, separator: BOOLEAN, parsedEmptyLines: 0..2]
Issue == [kind: {"issue"}, allowed: BOOLEAN, link: BOOLEAN, equalWorkspace: BOOLEAN,
          phase: {"waiting", "verified", "returned", "denied"}, reads: 0..2]
Usage == [kind: {"usage"}, exactEndpoint: BOOLEAN, exactLogin: BOOLEAN, known: BOOLEAN,
          goodBefore: BOOLEAN, reading: {"ok", "refused", "missing"},
          selected: {"waiting", "latest", "retained", "missing"}]

Init ==
  \/ state \in {s \in Launcher : ~s.replaced /\ ~s.absoluteExec /\ ~(s.owned /\ s.initiallyEmpty)}
  \/ state \in {s \in ShellPath : ~s.announced /\ ~s.observed}
  \/ state \in {s \in Feedback : ~s.acted /\ ~s.feedback /\ ~s.toast}
  \/ state \in {s \in Thread : ~s.exposed /\ ~s.rendered /\ s.spoken = "none"
                                /\ s.matches = (s.selected = s.target)}
  \/ state \in {s \in List : s.phase = "idle" /\ s.gap = 2}
  \/ state \in {s \in Selection : ~s.decided /\ ~s.keptTrait}
  \/ state \in {s \in Upload : ~s.refreshed /\ ~s.accepted /\ ~s.projected /\ ~s.sent
                              /\ s.shown = s.resident}
  \/ state \in {s \in Markdown : ~s.serialized /\ ~s.separator /\ s.parsedEmptyLines = 0}
  \/ state \in {s \in Issue : s.phase = "waiting" /\ s.reads = 0}
  \/ state \in {s \in Usage : s.selected = "waiting"}

PublishLauncher ==
  /\ state.kind = "launcher"
  /\ (state.owned \/ (state.initiallyEmpty /\ ~state.competitor))
  /\ state' = [state EXCEPT !.replaced = TRUE, !.absoluteExec = TRUE]

PublishPath ==
  /\ state.kind = "path" /\ state.ready
  /\ state' = [state EXCEPT !.announced = TRUE]

ObservePath ==
  /\ state.kind = "path" /\ state.announced
  /\ state' = [state EXCEPT !.observed = TRUE]

ActWithFeedback ==
  /\ state.kind = "feedback"
  /\ state' = [state EXCEPT !.acted = TRUE, !.feedback = TRUE,
                !.toast = state.outcome # "routine"]

ProjectThreadState ==
  /\ state.kind = "thread"
  /\ state' = [state EXCEPT
       !.exposed = state.matches /\ state.allowed /\ state.interruptible,
       !.rendered = state.connection = "sync" /\ state.elapsed /\ state.warm,
       !.spoken = state.status]

SlideRow ==
  /\ state.kind = "list" /\ state.phase = "idle"
  /\ state' = [state EXCEPT !.phase = "slid",
       !.gap = IF state.owner /\ state.thread = state.claimedThread THEN 0 ELSE @]

RefuseListAction ==
  /\ state.kind = "list" /\ state.phase = "slid"
  /\ state' = [state EXCEPT !.phase = "refused", !.gap = 2]

CommitListAction ==
  /\ state.kind = "list" /\ state.phase = "slid" /\ state.thread = state.claimedThread
  /\ state' = [state EXCEPT !.phase = "committed", !.claim = FALSE]

EffectiveModel ==
  IF state.picked THEN state.explicit
  ELSE IF state.started THEN state.saved
  ELSE IF state.moved THEN state.destination ELSE state.seeded

ChooseModel ==
  /\ state.kind = "model"
  /\ state' = [state EXCEPT !.decided = TRUE, !.current = EffectiveModel,
                !.keptTrait = (EffectiveModel = state.traitSource)]

RefreshUpload ==
  /\ state.kind = "upload" /\ state.resident /\ ~state.sent
  /\ state' = [state EXCEPT !.refreshed = TRUE]

SendUpload ==
  /\ state.kind = "upload" /\ state.currentDraft = state.capturedDraft
  /\ (state.stillLive \/ state.refreshed)
  /\ state' = [state EXCEPT !.sent = TRUE, !.accepted = TRUE]

ProjectUpload ==
  /\ state.kind = "upload" /\ state.accepted
  /\ state' = [state EXCEPT !.projected = TRUE, !.shown = TRUE]

SerializeComposer ==
  /\ state.kind = "markdown"
  /\ state' = [state EXCEPT !.serialized = TRUE,
                !.separator = state.previousList /\ state.plainProse,
                !.parsedEmptyLines = state.emptyLines]

ValidateIssueLink ==
  /\ state.kind = "issue" /\ state.allowed /\ state.link /\ state.phase = "waiting"
  /\ state' = [state EXCEPT !.reads = 1,
                !.phase = IF state.equalWorkspace THEN "verified" ELSE "denied"]

ReturnVerifiedIssue ==
  /\ state.kind = "issue" /\ state.phase = "verified"
  /\ state' = [state EXCEPT !.phase = "returned", !.reads = state.reads]

ReadIssueKey ==
  /\ state.kind = "issue" /\ state.allowed /\ ~state.link /\ state.phase = "waiting"
  /\ state' = [state EXCEPT !.phase = "returned", !.reads = 1]

ResolveUsageReading ==
  /\ state.kind = "usage"
  /\ state' = [state EXCEPT !.selected =
    IF state.reading = "ok" THEN "latest"
    ELSE IF state.reading = "refused" /\ state.known /\ state.goodBefore
            /\ state.exactLogin /\ state.exactEndpoint
    THEN "retained" ELSE "missing"]

Next ==
  \/ PublishLauncher \/ PublishPath \/ ObservePath \/ ActWithFeedback
  \/ ProjectThreadState \/ SlideRow \/ RefuseListAction \/ CommitListAction
  \/ ChooseModel \/ RefreshUpload \/ SendUpload \/ ProjectUpload
  \/ SerializeComposer \/ ValidateIssueLink \/ ReturnVerifiedIssue \/ ReadIssueKey
  \/ ResolveUsageReading \/ UNCHANGED state

TypeOK == state \in Launcher \cup ShellPath \cup Feedback \cup Thread \cup List
                    \cup Selection \cup Upload \cup Markdown \cup Issue \cup Usage

LauncherKeepsExecutableAndSlot ==
  IF state.kind = "launcher" THEN
    state.replaced => state.absoluteExec /\
      (state.owned \/ (state.initiallyEmpty /\ ~state.competitor))
  ELSE TRUE
PathObservationFollowsPublication ==
  IF state.kind = "path" THEN state.observed => state.announced /\ state.ready ELSE TRUE
OnlyRoutineToastsAreOmitted ==
  IF state.kind = "feedback" THEN
    state.acted => state.feedback /\ (state.toast = (state.outcome # "routine"))
  ELSE TRUE
ThreadPresentationKeepsScope ==
  IF state.kind = "thread" THEN
    /\ state.exposed => state.matches /\ state.allowed /\ state.interruptible
    /\ state.rendered => state.connection = "sync" /\ state.elapsed /\ state.warm
    /\ state.spoken # "none" => state.spoken = state.status
  ELSE TRUE
ListActionsRespectClaim ==
  IF state.kind = "list" THEN
    /\ state.phase = "refused" => state.gap = 2
    /\ state.phase = "committed" => state.thread = state.claimedThread /\ ~state.claim
    /\ state.gap = 0 => state.owner /\ state.thread = state.claimedThread
  ELSE TRUE
SelectionTraitsMatchModel ==
  IF state.kind = "model" THEN
    state.decided => state.current = EffectiveModel /\ (state.keptTrait = (state.current = state.traitSource))
  ELSE TRUE
UploadsKeepDraftAndMedia ==
  IF state.kind = "upload" THEN
    /\ state.sent => state.currentDraft = state.capturedDraft /\ (state.stillLive \/ state.refreshed)
    /\ state.accepted /\ state.resident => state.shown
  ELSE TRUE
ComposerKeepsListAndProse ==
  IF state.kind = "markdown" THEN
    state.serialized =>
      /\ state.previousList /\ state.plainProse => state.separator
      /\ state.parsedEmptyLines = state.emptyLines
  ELSE TRUE
IssueReturnsOneVerifiedRead ==
  IF state.kind = "issue" THEN
    /\ state.reads <= 1
    /\ state.phase = "returned" => state.allowed /\ state.reads = 1 /\ (~state.link \/ state.equalWorkspace)
  ELSE TRUE
UsageKeepsKnownIdentity ==
  IF state.kind = "usage" THEN
    state.selected = "retained" =>
       state.known /\ state.goodBefore /\ state.exactLogin /\ state.exactEndpoint
       /\ state.reading = "refused"
  ELSE TRUE
=================================================================================
