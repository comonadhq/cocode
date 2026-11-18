------------------------- MODULE IntegrationPlatformOperations -------------------------
EXTENDS Naturals

VARIABLE state

Update == [kind: {"update"}, maintain: BOOLEAN, supported: BOOLEAN, checked: 1..2,
           available: 1..2, advanced: BOOLEAN, staged: 0..2, activated: 0..2, recorded: BOOLEAN]
Project == [kind: {"project"}, fresh: BOOLEAN, permitted: BOOLEAN,
            evaluated: BOOLEAN, sessions: 0..1, fallback: BOOLEAN, written: BOOLEAN]
Mirror == [kind: {"mirror"}, valid: BOOLEAN, checksumOK: BOOLEAN, evaluated: BOOLEAN,
           usesMirror: BOOLEAN, installed: BOOLEAN]
Lookup == [kind: {"lookup"}, binaryFound: BOOLEAN, scanned: BOOLEAN,
           matchesOrder: BOOLEAN, directoryReads: 0..2, providerAvailable: BOOLEAN]
Wsl == [kind: {"wsl"}, valid: BOOLEAN, listener: BOOLEAN, probed: BOOLEAN,
        versionReads: 0..2, handoff: BOOLEAN]
Launcher == [kind: {"launcher"}, managed: BOOLEAN, localEnabled: BOOLEAN,
             opened: BOOLEAN, replaced: BOOLEAN, externalIntact: BOOLEAN]
Render == [kind: {"render"}, navigation: BOOLEAN, answerEdit: BOOLEAN,
           applied: BOOLEAN, affectedRows: 0..2, otherRows: 0..2, chatRenders: 0..1]
Review == [kind: {"review"}, intent: BOOLEAN, sameScope: BOOLEAN, sameHead: BOOLEAN,
           saved: BOOLEAN, fresh: BOOLEAN, evaluated: BOOLEAN, warm: BOOLEAN,
           visible: BOOLEAN, verified: BOOLEAN]
Upload == [kind: {"upload"}, document: BOOLEAN, failed: BOOLEAN, sameScope: BOOLEAN,
           projected: BOOLEAN, retryVisible: BOOLEAN]
Task == [kind: {"task"}, once: BOOLEAN, due: BOOLEAN, succeeded: BOOLEAN, hasNext: BOOLEAN,
         processed: BOOLEAN, removed: BOOLEAN]
TextGen == [kind: {"text"}, override: BOOLEAN, started: BOOLEAN,
            origin: {"unset", "cocode", "configured"}]
Layout == [kind: {"layout"}, previousRoot: 1..2, currentRoot: 1..2,
           branchAware: BOOLEAN, overlap: BOOLEAN, selectedRoot: 0..2, commands: 0..3]

Init ==
  \/ state \in {s \in Update : ~s.advanced /\ s.staged = 0 /\ s.activated = 0 /\ ~s.recorded}
  \/ state \in {s \in Project : ~s.evaluated /\ s.sessions = 0 /\ ~s.fallback /\ ~s.written}
  \/ state \in {s \in Mirror : ~s.evaluated /\ ~s.usesMirror /\ ~s.installed}
  \/ state \in {s \in Lookup : ~s.scanned /\ ~s.matchesOrder /\ s.directoryReads = 0 /\ ~s.providerAvailable}
  \/ state \in {s \in Wsl : ~s.probed /\ s.versionReads = 0 /\ ~s.handoff}
  \/ state \in {s \in Launcher : ~s.opened /\ ~s.replaced /\ s.externalIntact}
  \/ state \in {s \in Render : ~s.applied /\ s.affectedRows = 0 /\ s.otherRows = 0 /\ s.chatRenders = 0}
  \/ state \in {s \in Review : ~s.evaluated /\ ~s.warm /\ ~s.visible /\ ~s.verified}
  \/ state \in {s \in Upload : ~s.projected /\ ~s.retryVisible}
  \/ state \in {s \in Task : ~s.processed /\ ~s.removed}
  \/ state \in {s \in TextGen : ~s.started /\ s.origin = "unset"}
  \/ state \in {s \in Layout : s.selectedRoot = 0 /\ s.commands = 0}

StageUpdate ==
  /\ state.kind = "update" /\ ~state.advanced
  /\ state' = [state EXCEPT !.advanced = TRUE,
                !.staged = IF state.maintain /\ state.supported THEN state.available ELSE 0,
                !.recorded = FALSE]

ActivateUpdate ==
  /\ state.kind = "update" /\ state.staged > 0
  /\ state' = [state EXCEPT !.activated = state.staged]

WriteProject ==
  /\ state.kind = "project"
  /\ state' = [state EXCEPT !.evaluated = TRUE,
                !.sessions = IF state.fresh THEN 1 ELSE 0,
                !.fallback = ~state.fresh /\ state.permitted, !.written = state.permitted]

InstallMirror ==
  /\ state.kind = "mirror"
  /\ state' = [state EXCEPT !.evaluated = TRUE, !.usesMirror = state.valid,
                !.installed = state.checksumOK]

ReadWindowsPath ==
  /\ state.kind = "lookup"
  /\ state' = [state EXCEPT !.scanned = TRUE, !.matchesOrder = TRUE,
                !.directoryReads = 1, !.providerAvailable = state.binaryFound]

CheckWsl ==
  /\ state.kind = "wsl"
  /\ state' = [state EXCEPT !.probed = TRUE, !.versionReads = 1,
                !.handoff = state.valid /\ state.listener]

RefreshLauncher ==
  /\ state.kind = "launcher"
  /\ state' = [state EXCEPT !.opened = TRUE, !.replaced = state.managed, !.externalIntact = TRUE]

DispatchViewChange ==
  /\ state.kind = "render"
  /\ state' = [state EXCEPT !.applied = TRUE, !.otherRows = 0, !.chatRenders = 0,
                !.affectedRows = IF state.navigation THEN 2 ELSE 0]

ReadReview ==
  /\ state.kind = "review"
  /\ state' = [state EXCEPT !.evaluated = TRUE,
                !.warm = state.intent /\ state.sameScope /\ state.sameHead,
                !.visible = state.saved \/ state.fresh, !.verified = state.fresh]

ProjectUpload ==
  /\ state.kind = "upload"
  /\ state' = [state EXCEPT !.projected = TRUE,
                !.retryVisible = state.failed /\ state.sameScope]

FinishTask ==
  /\ state.kind = "task"
  /\ state' = [state EXCEPT !.processed = TRUE,
                !.removed = state.once /\ state.due /\ state.succeeded /\ ~state.hasNext]

StartTextGeneration ==
  /\ state.kind = "text"
  /\ state' = [state EXCEPT !.started = TRUE,
                !.origin = IF state.override THEN "configured" ELSE "cocode"]

ResolveReviewRoot ==
  /\ state.kind = "layout"
  /\ state' = [state EXCEPT !.selectedRoot = state.currentRoot,
                !.commands = IF state.branchAware THEN 2 ELSE 1]

Next ==
  \/ StageUpdate \/ ActivateUpdate \/ WriteProject \/ InstallMirror
  \/ ReadWindowsPath \/ CheckWsl \/ RefreshLauncher
  \/ DispatchViewChange \/ ReadReview \/ ProjectUpload \/ FinishTask \/ StartTextGeneration
  \/ ResolveReviewRoot
  \/ UNCHANGED state

TypeOK ==
  state \in Update \cup Project \cup Mirror \cup Lookup \cup Wsl \cup Launcher
    \cup Render \cup Review \cup Upload \cup Task \cup TextGen \cup Layout

UpdateKeepsStagedVersion ==
  IF state.kind = "update" /\ state.advanced THEN
    /\ state.staged # 0 => state.staged = state.available /\ state.supported /\ state.maintain
    /\ state.activated # 0 => state.activated = state.staged
    /\ ~state.recorded
  ELSE TRUE

ProjectMutationUsesItsRoute ==
  IF state.kind = "project" /\ state.evaluated THEN
    /\ ~state.permitted => ~state.fallback /\ ~state.written
    /\ state.fresh => state.sessions = 1 /\ ~state.fallback
  ELSE TRUE

MirrorPreservesArchiveIdentity ==
  IF state.kind = "mirror" /\ state.evaluated THEN
    state.usesMirror = state.valid /\ (state.installed => state.checksumOK)
  ELSE TRUE

WindowsLookupKeepsEditorOrder ==
  IF state.kind = "lookup" /\ state.scanned THEN
    state.matchesOrder /\ state.directoryReads = 1 /\ state.providerAvailable = state.binaryFound
  ELSE TRUE

WslUsesOneVersionCheck ==
  IF state.kind = "wsl" /\ state.probed THEN
    state.versionReads = 1 /\ (state.handoff => state.valid /\ state.listener)
  ELSE TRUE

LauncherKeepsExternalOwner ==
  IF state.kind = "launcher" /\ state.opened THEN
    state.externalIntact /\ state.replaced = state.managed
  ELSE TRUE

ViewEditsStayLocal ==
  IF state.kind = "render" /\ state.applied THEN
    /\ state.navigation => state.otherRows = 0
    /\ state.answerEdit => state.chatRenders = 0
  ELSE TRUE

SavedReviewCannotAuthorize ==
  IF state.kind = "review" /\ state.evaluated THEN
    /\ state.warm => state.intent /\ state.sameScope /\ state.sameHead
    /\ state.verified => state.fresh
  ELSE TRUE

UploadRetryKeepsItsScope ==
  IF state.kind = "upload" /\ state.projected THEN
    state.retryVisible = (state.failed /\ state.sameScope)
  ELSE TRUE

OneTimeTaskPersistsUntilDue ==
  IF state.kind = "task" /\ state.processed THEN
    state.removed => state.once /\ state.due /\ state.succeeded /\ ~state.hasNext
  ELSE TRUE

TextGenerationKeepsProviderIdentity ==
  IF state.kind = "text" /\ state.started THEN
    state.origin = (IF state.override THEN "configured" ELSE "cocode")
  ELSE TRUE

ReviewLayoutFollowsCurrentRoot ==
  IF state.kind = "layout" /\ state.selectedRoot # 0 THEN
    /\ state.selectedRoot = state.currentRoot
    /\ state.branchAware => state.commands <= 2
    /\ state.overlap /\ ~state.branchAware => state.commands = 1
  ELSE TRUE
==================================================================================
