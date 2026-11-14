------------------------- MODULE IntegrationMigrations -------------------------
EXTENDS Naturals

Ids == 77..93
InstalledIds == 77..84
Installed == [id \in InstalledIds |->
    CASE id = 77 -> "McpClientGrantMetadata"
      [] id = 78 -> "McpRefreshGeneration"
      [] id = 79 -> "SharedContext"
      [] id = 80 -> "SharedContextCaptureHeaders"
      [] id = 81 -> "RepairBooleanSettledOverride"
      [] id = 82 -> "DropOrchestrationEventCorrelationIndex"
      [] id = 83 -> "DelegatedRecoveryIndexes"
      [] id = 84 -> "ScheduledTaskThreadMode"]
UpstreamIds == 81..89
UpstreamOperations == [id \in UpstreamIds |->
    CASE id = 81 -> "ProjectionMessageSearchText"
      [] id = 82 -> "TurnItemConversationIndex"
      [] id = 83 -> "CommandReadIndexes"
      [] id = 84 -> "LastExecutedRunIndex"
      [] id = 85 -> "TurnItemCounts"
      [] id = 86 -> "QueuedTurnInputIndex"
      [] id = 87 -> "ProjectionProjectsCustomTitle"
      [] id = 88 -> "TurnItemTypeStatusIndex"
      [] id = 89 -> "ShellThreadReadIndexes"]
Upstream == {UpstreamOperations[id] : id \in UpstreamIds}
Operations == {"none"} \cup Upstream \cup {Installed[id] : id \in InstalledIds}

VARIABLE state
Init == state = [registry |-> [id \in Ids |-> IF id \in InstalledIds THEN Installed[id] ELSE "none"],
                 pending |-> Upstream]
AssignUpstream(op, id) == op \in state.pending /\ state.registry[id] = "none"
    /\ id - 4 \in UpstreamIds /\ UpstreamOperations[id - 4] = op
    /\ state' = [state EXCEPT !.registry[id] = op, !.pending = @ \ {op}]
Stutter == UNCHANGED state
Next == (\E op \in Upstream, id \in Ids: AssignUpstream(op, id)) \/ Stutter
TypeOK == state.registry \in [Ids -> Operations] /\ state.pending \subseteq Upstream
InstalledIdentitiesStable == \A id \in InstalledIds: state.registry[id] = Installed[id]
UpstreamAfterInstalled == \A id \in Ids: state.registry[id] \in Upstream => id > 84
=============================================================================
