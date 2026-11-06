------------------------- MODULE IntegrationMigrations -------------------------
EXTENDS Naturals

Ids == 77..84
InstalledIds == 77..80
Installed == [id \in InstalledIds |->
    CASE id = 77 -> "McpClientGrantMetadata"
      [] id = 78 -> "McpRefreshGeneration"
      [] id = 79 -> "SharedContext"
      [] id = 80 -> "SharedContextCaptureHeaders"]
Upstream == {"RepairBooleanSettledOverride", "DropOrchestrationEventCorrelationIndex",
             "DelegatedRecoveryIndexes", "ScheduledTaskThreadMode"}
Operations == {"none"} \cup Upstream \cup {Installed[id] : id \in InstalledIds}

VARIABLE state
Init == state = [registry |-> [id \in Ids |-> IF id \in InstalledIds THEN Installed[id] ELSE "none"],
                 pending |-> Upstream]
AssignUpstream(op, id) == op \in state.pending /\ state.registry[id] = "none"
    /\ state' = [state EXCEPT !.registry[id] = op, !.pending = @ \ {op}]
Stutter == UNCHANGED state
Next == (\E op \in Upstream, id \in Ids: AssignUpstream(op, id)) \/ Stutter
TypeOK == state.registry \in [Ids -> Operations] /\ state.pending \subseteq Upstream
InstalledIdentitiesStable == \A id \in InstalledIds: state.registry[id] = Installed[id]
UpstreamAfterInstalled == \A id \in Ids: state.registry[id] \in Upstream => id > 80
=============================================================================
