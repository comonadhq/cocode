-------------------- MODULE IntegrationDeferredBoundaries --------------------

Origins == {"originless", "direct", "forwarded", "configured", "refused"}
OriginState == [mode: {"origin"}, origin: Origins, preflight: BOOLEAN,
                authChecked: BOOLEAN, cors: BOOLEAN]
RetryState == [mode: {"retry"}, sameProject: BOOLEAN, sameWorkspace: BOOLEAN,
               currentPolicy: BOOLEAN, receipt: BOOLEAN, dispatched: BOOLEAN, replayed: BOOLEAN]
ProviderChoices == {"cancel", "allow", "deny", "bypass"}
ProviderState == [mode: {"provider"}, nativeOptions: SUBSET ProviderChoices,
                  allowsWorkspaceSettings: BOOLEAN, workspaceRead: BOOLEAN, choice: ProviderChoices]
ResponseState == [mode: {"response"}, kind: {"sse", "json"}, owner: {"A", "B"},
                  caller: {"A", "B"}, active: BOOLEAN, endedBy: {"none", "A", "B"}]
SettlementState == [mode: {"settlement"}, lease: {"owned", "parked", "written"},
                    started: BOOLEAN, locked: BOOLEAN]

VARIABLE state

Init ==
  \/ state \in [mode: {"origin"}, origin: Origins, preflight: BOOLEAN,
                authChecked: {FALSE}, cors: {FALSE}]
  \/ state \in [mode: {"retry"}, sameProject: BOOLEAN, sameWorkspace: BOOLEAN,
                currentPolicy: BOOLEAN, receipt: BOOLEAN, dispatched: {FALSE}, replayed: {FALSE}]
  \/ state \in [mode: {"provider"}, nativeOptions: SUBSET ProviderChoices,
                allowsWorkspaceSettings: BOOLEAN, workspaceRead: {FALSE}, choice: {"cancel"}]
  \/ state \in [mode: {"response"}, kind: {"sse", "json"}, owner: {"A", "B"},
                caller: {"A", "B"}, active: {TRUE}, endedBy: {"none"}]
  \/ state \in [mode: {"settlement"}, lease: {"owned"}, started: {FALSE}, locked: BOOLEAN]

AdmitOrigin ==
  /\ state.mode = "origin"
  /\ state.origin # "refused"
  /\ state' = [state EXCEPT !.authChecked = ~state.preflight, !.cors = state.origin # "originless"]

RetryLaunch ==
  /\ state.mode = "retry"
  /\ state.sameProject /\ state.sameWorkspace
  /\ state' = [state EXCEPT !.dispatched = ~state.receipt /\ state.currentPolicy,
                            !.replayed = state.receipt]

SelectApproval(choice) ==
  /\ state.mode = "provider"
  /\ choice \in (state.nativeOptions \ {"bypass"}) \cup {"cancel"}
  /\ state' = [state EXCEPT !.choice = choice]

LoadWorkspaceSettings ==
  /\ state.mode = "provider"
  /\ state.allowsWorkspaceSettings
  /\ state' = [state EXCEPT !.workspaceRead = TRUE]

StopResponse ==
  /\ state.mode = "response"
  /\ state.active /\ state.owner = state.caller
  /\ state' = [state EXCEPT !.active = FALSE, !.endedBy = state.caller]

RunProviderWork ==
  /\ state.mode = "settlement"
  /\ state.lease = "owned" /\ ~state.started
  /\ state' = [state EXCEPT !.started = TRUE]

WriteSettlement ==
  /\ state.mode = "settlement"
  /\ state.started /\ state.lease # "written"
  /\ state' = [state EXCEPT !.lease = IF state.locked THEN "parked" ELSE "written"]

ReleaseLock ==
  /\ state.mode = "settlement"
  /\ state' = [state EXCEPT !.locked = FALSE]

Next == AdmitOrigin \/ RetryLaunch \/ (\E choice \in ProviderChoices: SelectApproval(choice))
        \/ LoadWorkspaceSettings \/ StopResponse \/ RunProviderWork \/ WriteSettlement
        \/ ReleaseLock \/ UNCHANGED state
TypeOK == state \in OriginState \cup RetryState \cup ProviderState \cup ResponseState \cup SettlementState

OriginAdmittedBeforeEffects ==
  IF state.mode = "origin" THEN
    (state.authChecked \/ state.cors) => state.origin # "refused"
  ELSE TRUE
RetryMatchesAuthority ==
  IF state.mode = "retry" THEN
    /\ state.dispatched => state.sameProject /\ state.sameWorkspace /\ state.currentPolicy /\ ~state.receipt
    /\ state.replayed => state.receipt /\ ~state.dispatched
  ELSE TRUE
ApprovalStaysAnswerable ==
  IF state.mode = "provider" THEN state.choice \in (state.nativeOptions \ {"bypass"}) \cup {"cancel"} ELSE TRUE
WorkspaceSettingsMatchPolicy ==
  IF state.mode = "provider" THEN state.workspaceRead => state.allowsWorkspaceSettings ELSE TRUE
StoppedResponseBelongsToCaller ==
  IF state.mode = "response" THEN ~state.active => state.endedBy = state.owner ELSE TRUE
SettlementOwnsExecutedWork ==
  IF state.mode = "settlement" THEN state.lease \in {"parked", "written"} => state.started ELSE TRUE
=============================================================================
