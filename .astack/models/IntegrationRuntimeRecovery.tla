----------------------- MODULE IntegrationRuntimeRecovery --------------------

Payloads == {"queuedInput", "normalInput", "assistant", "legacy", "legacyLater"}
PreflightOutcomes == {"ready", "blocked", "unavailable"}
IndexStates == {"missing", "unsafe", "guarded"}

VARIABLE state

IndexShape == [mode: {"index"}, index: IndexStates, original: SUBSET Payloads,
               rows: SUBSET Payloads, visible: SUBSET Payloads, read: BOOLEAN]
UpdateShape == [mode: {"update"}, preflight: PreflightOutcomes,
                checked: BOOLEAN, launcher: {"current", "staged"}]
UninstallShape == [mode: {"uninstall"}, result: {"spawn", "error"}, reported: BOOLEAN]

Init == \/ \E index \in {"missing", "unsafe"}, rows \in SUBSET (Payloads \ {"legacyLater"}):
             /\ index = "unsafe" => "legacy" \notin rows
             /\ state = [mode |-> "index", index |-> index, original |-> rows,
                          rows |-> rows, visible |-> {}, read |-> FALSE]
        \/ state \in [mode: {"update"}, preflight: PreflightOutcomes,
                      checked: {FALSE}, launcher: {"current"}]
        \/ state \in [mode: {"uninstall"}, result: {"spawn", "error"}, reported: {FALSE}]

RepairIndex == /\ state.mode = "index"
               /\ state.index # "guarded"
               /\ state' = [state EXCEPT !.index = "guarded"]
AcceptLegacyInput == /\ state.mode = "index"
                     /\ state.index = "guarded"
                     /\ state' = [state EXCEPT !.rows = @ \cup {"legacyLater"}]
ReadQueuedInput == /\ state.mode = "index"
                   /\ state.index = "guarded"
                   /\ state' = [state EXCEPT !.visible = state.rows \cap {"queuedInput"},
                                              !.read = TRUE]
CheckStagedRuntime == /\ state.mode = "update"
                      /\ state' = [state EXCEPT !.checked = TRUE]
PublishLauncher == /\ state.mode = "update"
                   /\ state.checked /\ state.preflight = "ready"
                   /\ state' = [state EXCEPT !.launcher = "staged"]
ReportUninstallScheduled == /\ state.mode = "uninstall"
                            /\ state.result = "spawn"
                            /\ state' = [state EXCEPT !.reported = TRUE]

Next == RepairIndex \/ AcceptLegacyInput \/ ReadQueuedInput
        \/ CheckStagedRuntime \/ PublishLauncher \/ ReportUninstallScheduled \/ UNCHANGED state
TypeOK == state \in IndexShape \cup UpdateShape \cup UninstallShape
ProjectionRowsRetained == state.mode = "index" => state.original \subseteq state.rows
QueuedInputReadsExact ==
  IF state.mode = "index" THEN
    state.read => state.visible = (state.rows \cap {"queuedInput"})
  ELSE TRUE
LauncherRequiresPreflight ==
  IF state.mode = "update" THEN
    state.launcher = "staged" => state.checked /\ state.preflight = "ready"
  ELSE TRUE
UninstallRequiresSpawn ==
  IF state.mode = "uninstall" THEN state.reported => state.result = "spawn" ELSE TRUE
=============================================================================
