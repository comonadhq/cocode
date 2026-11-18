------------------------- MODULE IntegrationSelectedFollowup -------------------------
EXTENDS Naturals

VARIABLE state

Names == [kind: {"names"}, token: {"diacritic", "stroke", "sharp", "plain"},
          converted: BOOLEAN, output: {"none", "ascii-word", "split-word"}]
Reaction == [kind: {"reaction"}, gitcafe: BOOLEAN, review: BOOLEAN, capability: BOOLEAN,
             checked: BOOLEAN, offered: BOOLEAN]
DiffPath == [kind: {"diff"}, withinWorkspace: BOOLEAN, windows: BOOLEAN, hasSlash: BOOLEAN,
             decided: BOOLEAN, opened: BOOLEAN, literalSlash: BOOLEAN]
Retention == [kind: {"retention"}, policy: {"finite", "unlimited", "unknown"},
              old: BOOLEAN, read: BOOLEAN, dropped: BOOLEAN]
Layout == [kind: {"layout"}, tab: 0..2, keyboard: 0..2, safe: 0..2, portrait: BOOLEAN,
           computed: BOOLEAN, bottom: 0..2, chrome: BOOLEAN, foreground: BOOLEAN]
Media == [kind: {"media"}, sameScope: BOOLEAN, hasSize: BOOLEAN, nativeReady: BOOLEAN,
          prepared: BOOLEAN, adopted: BOOLEAN, retainedNative: BOOLEAN]
Catalog == [kind: {"catalog"}, sameSource: BOOLEAN, exactKeys: BOOLEAN, selected: 0..1,
            loaded: 0..1, checked: BOOLEAN, allowed: BOOLEAN, installed: BOOLEAN]
Modal == [kind: {"modal"}, focused: BOOLEAN, child: BOOLEAN, parent: BOOLEAN,
          escapedChild: BOOLEAN]
Startup == [kind: {"startup"}, ready: BOOLEAN, childExited: BOOLEAN,
            probes: BOOLEAN, status: {"waiting", "ready", "exited"}]
Listing == [kind: {"listing"}, all: BOOLEAN, knownAccount: BOOLEAN,
            calls: 0..1, returned: BOOLEAN]
Status == [kind: {"status"}, connection: {"online", "reconnecting", "offline"},
           active: BOOLEAN, dispatched: BOOLEAN, projected: BOOLEAN,
           recovery: {"none", "header", "pill"}, working: BOOLEAN, pending: BOOLEAN]
Launch == [kind: {"launch"}, admitted: BOOLEAN, ownsCommand: BOOLEAN, preparing: BOOLEAN,
           setupCount: 0..1, usedStoredWorkspace: BOOLEAN, replyReady: BOOLEAN]

Init ==
  \/ state \in {s \in Names : ~s.converted /\ s.output = "none"}
  \/ state \in {s \in Reaction : ~s.checked /\ ~s.offered}
  \/ state \in {s \in DiffPath : ~s.decided /\ ~s.opened /\ ~s.literalSlash}
  \/ state \in {s \in Retention : ~s.read /\ ~s.dropped}
  \/ state \in {s \in Layout : ~s.computed /\ ~s.chrome /\ s.bottom = 0}
  \/ state \in {s \in Media : ~s.prepared /\ ~s.adopted /\ ~s.retainedNative}
  \/ state \in {s \in Catalog : ~s.checked /\ ~s.allowed /\ ~s.installed}
  \/ state \in {s \in Modal : ~s.focused /\ ~s.child /\ s.parent /\ ~s.escapedChild}
  \/ state \in {s \in Startup : s.status = "waiting" /\ ~s.probes}
  \/ state \in {s \in Listing : s.calls = 0 /\ ~s.returned}
  \/ state \in {s \in Status : ~s.projected /\ s.recovery = "none" /\ ~s.working /\ ~s.pending}
  \/ state \in {s \in Launch : s.setupCount = 0 /\ ~s.usedStoredWorkspace /\ ~s.replyReady}

FoldWord ==
  /\ state.kind = "names"
  /\ state' = [state EXCEPT !.converted = TRUE, !.output = "ascii-word"]

OfferReaction ==
  /\ state.kind = "reaction"
  /\ state' = [state EXCEPT !.checked = TRUE,
       !.offered = state.capability /\ ~(state.gitcafe /\ state.review)]

OpenDiffPath ==
  /\ state.kind = "diff"
  /\ state' = [state EXCEPT !.decided = TRUE, !.opened = state.withinWorkspace,
       !.literalSlash = state.withinWorkspace /\ state.hasSlash /\ ~state.windows]

ReadRetention ==
  /\ state.kind = "retention" /\ state.policy # "unknown"
  /\ state' = [state EXCEPT !.read = TRUE]

DropExpiredUsage ==
  /\ state.kind = "retention" /\ state.read /\ state.old /\ state.policy = "finite"
  /\ state' = [state EXCEPT !.dropped = TRUE]

PlaceComposer ==
  /\ state.kind = "layout"
  /\ LET bottom == IF state.portrait THEN state.tab ELSE state.safe
     IN state' = [state EXCEPT !.computed = TRUE, !.chrome = TRUE,
                   !.bottom = IF bottom > state.keyboard THEN bottom ELSE state.keyboard]

AdoptImageSize ==
  /\ state.kind = "media"
  /\ state' = [state EXCEPT !.prepared = TRUE,
       !.adopted = state.sameScope /\ state.hasSize, !.retainedNative = state.nativeReady]

CheckCatalog ==
  /\ state.kind = "catalog"
  /\ state' = [state EXCEPT !.checked = TRUE,
                !.allowed = state.sameSource /\ state.exactKeys]

InstallLanguage ==
  /\ state.kind = "catalog" /\ state.allowed /\ state.selected = state.loaded
  /\ state' = [state EXCEPT !.installed = TRUE]

FocusSettings ==
  /\ state.kind = "modal" /\ state.parent
  /\ state' = [state EXCEPT !.focused = TRUE]

OpenAccount ==
  /\ state.kind = "modal" /\ state.focused /\ state.parent /\ ~state.escapedChild
  /\ state' = [state EXCEPT !.child = TRUE]

SendEscape ==
  /\ state.kind = "modal" /\ state.child
  /\ state' = [state EXCEPT !.escapedChild = TRUE, !.child = FALSE]

ObserveStartup ==
  /\ state.kind = "startup" /\ state.status = "waiting"
  /\ state' = [state EXCEPT !.status =
       IF state.childExited THEN "exited" ELSE IF state.ready THEN "ready" ELSE "waiting"]

StartProbes ==
  /\ state.kind = "startup" /\ state.status = "ready"
  /\ state' = [state EXCEPT !.probes = TRUE]

ListIssues ==
  /\ state.kind = "listing"
  /\ state' = [state EXCEPT !.calls = IF state.all THEN 0 ELSE 1,
                !.returned = state.all \/ state.knownAccount]

ProjectStatus ==
  /\ state.kind = "status"
  /\ state' = [state EXCEPT !.projected = TRUE,
       !.recovery = CASE state.connection = "reconnecting" -> "header"
                      [] state.connection = "offline" -> "pill"
                      [] OTHER -> "none",
       !.working = state.active,
       !.pending = state.dispatched /\ ~state.active]

ScheduleSetup ==
  /\ state.kind = "launch" /\ state.admitted /\ state.ownsCommand /\ state.preparing
  /\ state.setupCount = 0
  /\ state' = [state EXCEPT !.setupCount = 1, !.usedStoredWorkspace = TRUE]

AssembleReply ==
  /\ state.kind = "launch" /\ state.admitted
  /\ ((state.ownsCommand /\ state.preparing) => state.setupCount = 1)
  /\ state' = [state EXCEPT !.replyReady = TRUE]

Next ==
  \/ FoldWord \/ OfferReaction \/ OpenDiffPath \/ ReadRetention \/ DropExpiredUsage
  \/ PlaceComposer \/ AdoptImageSize \/ CheckCatalog \/ InstallLanguage
  \/ FocusSettings \/ OpenAccount \/ SendEscape \/ ObserveStartup \/ StartProbes \/ ListIssues
  \/ ProjectStatus \/ ScheduleSetup \/ AssembleReply \/ UNCHANGED state

TypeOK == state \in Names \cup Reaction \cup DiffPath \cup Retention \cup Layout
                    \cup Media \cup Catalog \cup Modal \cup Startup \cup Listing \cup Status \cup Launch

GeneratedNameRetainsWord ==
  IF state.kind = "names" THEN state.converted => state.output = "ascii-word" ELSE TRUE
ReactionUsesSupportedComment ==
  IF state.kind = "reaction" THEN
    state.checked => state.offered = (state.capability /\ ~(state.gitcafe /\ state.review))
  ELSE TRUE
DiffPathKeepsPlatformIdentity ==
  IF state.kind = "diff" THEN
    /\ state.opened => state.withinWorkspace
    /\ state.decided /\ state.opened /\ state.hasSlash /\ ~state.windows => state.literalSlash
  ELSE TRUE
RetentionDropsOnlyExpiredFiniteHistory ==
  IF state.kind = "retention" THEN
    state.dropped => state.read /\ state.old /\ state.policy = "finite"
  ELSE TRUE
ComposerFollowsStableClearance ==
  IF state.kind = "layout" THEN
    state.computed => state.chrome /\ state.bottom >= state.keyboard /\
      state.bottom >= (IF state.portrait THEN state.tab ELSE state.safe)
  ELSE TRUE
MediaRetainsScopedSize ==
  IF state.kind = "media" THEN
    /\ state.adopted => state.sameScope /\ state.hasSize
    /\ state.prepared => state.retainedNative = state.nativeReady
  ELSE TRUE
LocaleRequiresExactCatalog ==
  IF state.kind = "catalog" THEN
    /\ state.allowed => state.sameSource /\ state.exactKeys
    /\ state.installed => state.selected = state.loaded /\ state.allowed
  ELSE TRUE
EscapeClosesActiveAccount ==
  IF state.kind = "modal" THEN state.escapedChild => state.parent /\ ~state.child ELSE TRUE
StartupRespectsReadinessAndExit ==
  IF state.kind = "startup" THEN
    /\ state.probes => state.ready /\ ~state.childExited
    /\ state.status # "waiting" /\ state.childExited => state.status = "exited"
  ELSE TRUE
AllUsesNoViewer ==
  IF state.kind = "listing" THEN
    /\ state.all => state.calls = 0
    /\ state.returned /\ ~state.all => state.knownAccount /\ state.calls = 1
  ELSE TRUE

ThreadStatusFollowsDispatchAndConnection ==
  IF state.kind = "status" /\ state.projected THEN
    /\ (state.recovery = "header") = (state.connection = "reconnecting")
    /\ (state.recovery = "pill") = (state.connection = "offline")
    /\ state.working = state.active
    /\ state.pending = (state.dispatched /\ ~state.active)
  ELSE TRUE

WorktreeUsesAdmittedRunBeforeReply ==
  IF state.kind = "launch" THEN
    /\ state.setupCount = 1 => state.admitted /\ state.ownsCommand /\
          state.preparing /\ state.usedStoredWorkspace
    /\ state.replyReady /\ state.ownsCommand /\ state.preparing => state.setupCount = 1
  ELSE TRUE
======================================================================================
