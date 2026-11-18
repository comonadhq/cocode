---------------------- MODULE IntegrationDeferredServices ----------------------
EXTENDS Naturals

VARIABLE state

Discovery == [mode: {"discovery"}, threadBound: BOOLEAN, callerOwnsThread: BOOLEAN,
              granted: BOOLEAN, advertised: BOOLEAN]
ToolSchema == [mode: {"schema"}, gemini: BOOLEAN, numeric: BOOLEAN,
               valid: BOOLEAN, served: BOOLEAN, enumVisible: BOOLEAN, allowedCall: BOOLEAN]
Deletion == [mode: {"deletion"}, viaMcp: BOOLEAN, reserved: BOOLEAN,
             granted: BOOLEAN, deleted: BOOLEAN]
TaskView == [mode: {"task"}, kind: {"list", "update", "create"}, matches: BOOLEAN,
             canCreateWebhook: BOOLEAN, returned: BOOLEAN, returnsWebhook: BOOLEAN]
Registration == [mode: {"registration"}, callbacks: {1, 5, 6, 10, 11}, fits: BOOLEAN,
                 registered: BOOLEAN, accepted: BOOLEAN, redirected: BOOLEAN]
Capture == [mode: {"capture"}, matchesSession: BOOLEAN, granted: BOOLEAN,
            completeFrame: BOOLEAN, published: BOOLEAN]
Sdk == [mode: {"sdk"}, configuredExists: BOOLEAN, defaultExists: BOOLEAN,
        selected: {"none", "configured", "default"}]
Page == [mode: {"page"}, limit: {0, 1, 50, 76, 100, 101}, cap: {50, 100},
         served: BOOLEAN, size: 0..100]
SkillView == [mode: {"skills"}, currentRevision: 0..2, incomingRevision: 0..2,
              requestedWorkspace: {1, 2}, responseWorkspace: {1, 2}, accepted: BOOLEAN]
Title == [mode: {"title"}, currentTitle: BOOLEAN, liveSession: BOOLEAN,
          sameInstance: BOOLEAN, sameThread: BOOLEAN, renamed: BOOLEAN]
Checkout == [mode: {"checkout"}, sibling: {"blank", "owned", "missing"},
             recursive: BOOLEAN, failed: BOOLEAN, recovered: BOOLEAN]

Init ==
  \/ state \in {s \in Discovery: ~s.advertised}
  \/ state \in {s \in ToolSchema: ~s.served /\ ~s.enumVisible /\ ~s.allowedCall}
  \/ state \in {s \in Deletion: ~s.deleted}
  \/ state \in {s \in TaskView: ~s.returned /\ ~s.returnsWebhook}
  \/ state \in {s \in Registration: ~s.accepted /\ ~s.redirected}
  \/ state \in {s \in Capture: ~s.published}
  \/ state \in {s \in Sdk: s.selected = "none"}
  \/ state \in {s \in Page: ~s.served /\ s.size = 0}
  \/ state \in {s \in SkillView: ~s.accepted}
  \/ state \in {s \in Title: ~s.renamed}
  \/ state \in {s \in Checkout: ~s.recovered}

Advertise ==
  /\ state.mode = "discovery" /\ state.granted
  /\ (~state.threadBound \/ state.callerOwnsThread)
  /\ state' = [state EXCEPT !.advertised = TRUE]

AdvertiseSchema ==
  /\ state.mode = "schema"
  /\ state' = [state EXCEPT !.served = TRUE,
               !.enumVisible = ~state.gemini \/ ~state.numeric,
               !.allowedCall = state.valid]

DeleteProject ==
  /\ state.mode = "deletion" /\ state.granted /\ (~state.viaMcp \/ ~state.reserved)
  /\ state' = [state EXCEPT !.deleted = TRUE]

ReadTask ==
  /\ state.mode = "task" /\ state.matches
  /\ state' = [state EXCEPT !.returned = TRUE,
               !.returnsWebhook = state.kind = "create" /\ state.canCreateWebhook]

Register ==
  /\ state.mode = "registration" /\ state.callbacks <= 10
  /\ (state.callbacks <= 5 \/ state.fits)
  /\ state' = [state EXCEPT !.accepted = TRUE]

Redirect ==
  /\ state.mode = "registration" /\ state.accepted /\ state.registered
  /\ state' = [state EXCEPT !.redirected = TRUE]

PublishCapture ==
  /\ state.mode = "capture" /\ state.matchesSession /\ state.granted /\ state.completeFrame
  /\ state' = [state EXCEPT !.published = TRUE]

SelectSdk ==
  /\ state.mode = "sdk"
  /\ state' = [state EXCEPT !.selected = IF state.configuredExists THEN "configured"
                    ELSE IF state.defaultExists THEN "default" ELSE "none"]

ServePage ==
  /\ state.mode = "page" /\ state.limit > 0
  /\ state' = [state EXCEPT !.served = TRUE,
               !.size = IF state.limit > state.cap THEN state.cap ELSE state.limit]

ApplySkillReply ==
  /\ state.mode = "skills" /\ state.responseWorkspace = state.requestedWorkspace
  /\ state.incomingRevision >= state.currentRevision
  /\ state' = [state EXCEPT !.accepted = TRUE]

ApplyTitle ==
  /\ state.mode = "title" /\ state.currentTitle
  /\ state.liveSession /\ state.sameInstance /\ state.sameThread
  /\ state' = [state EXCEPT !.renamed = TRUE]

RecoverCheckout ==
  /\ state.mode = "checkout" /\ state.recursive /\ state.failed /\ state.sibling = "blank"
  /\ state' = [state EXCEPT !.recovered = TRUE]

Next == Advertise \/ AdvertiseSchema \/ DeleteProject \/ ReadTask \/ Register \/ Redirect
        \/ PublishCapture \/ SelectSdk \/ ServePage \/ ApplySkillReply \/ ApplyTitle
        \/ RecoverCheckout \/ UNCHANGED state
TypeOK == state \in Discovery \cup ToolSchema \cup Deletion \cup TaskView
                    \cup Registration \cup Capture \cup Sdk \cup Page \cup SkillView
                    \cup Title \cup Checkout

DiscoveryRetainsCallerScope ==
  IF state.mode = "discovery" THEN state.advertised => state.granted
    /\ (~state.threadBound \/ state.callerOwnsThread) ELSE TRUE
ToolSchemaKeepsValidation ==
  IF state.mode = "schema" THEN state.served =>
    state.allowedCall = state.valid /\ state.enumVisible = (~state.gemini \/ ~state.numeric)
  ELSE TRUE
McpProtectsReservedProject ==
  IF state.mode = "deletion" THEN state.deleted =>
    state.granted /\ (~state.viaMcp \/ ~state.reserved) ELSE TRUE
TaskViewsProtectWebhook ==
  IF state.mode = "task" THEN
    /\ (state.returned => state.matches)
    /\ (state.returnsWebhook => state.kind = "create" /\ state.canCreateWebhook)
  ELSE TRUE
RedirectsAreRegisteredAndBounded ==
  IF state.mode = "registration" THEN
    /\ (state.accepted => state.callbacks <= 10 /\ (state.callbacks <= 5 \/ state.fits))
    /\ (state.redirected => state.registered /\ state.accepted)
  ELSE TRUE
CapturesUseAuthorizedCompleteFrame ==
  IF state.mode = "capture" THEN state.published => state.matchesSession
    /\ state.granted /\ state.completeFrame ELSE TRUE
SdkSelectsExecutableRoot ==
  IF state.mode = "sdk" THEN
    /\ (state.selected = "configured" => state.configuredExists)
    /\ (state.selected = "default" => ~state.configuredExists /\ state.defaultExists)
  ELSE TRUE
ListPagesKeepPositiveBounds ==
  IF state.mode = "page" THEN state.served => state.limit > 0
    /\ state.size > 0 /\ state.size <= state.limit /\ state.size <= state.cap ELSE TRUE
SkillRepliesMatchWorkspaceAndRevision ==
  IF state.mode = "skills" THEN state.accepted => state.responseWorkspace = state.requestedWorkspace
    /\ state.incomingRevision >= state.currentRevision ELSE TRUE
TitleUsesCurrentLiveThread ==
  IF state.mode = "title" THEN state.renamed => state.currentTitle
    /\ state.liveSession /\ state.sameInstance /\ state.sameThread ELSE TRUE
RecoveryPreservesOwnedCheckout ==
  IF state.mode = "checkout" THEN state.recovered => state.recursive
    /\ state.failed /\ state.sibling = "blank" ELSE TRUE
=============================================================================
