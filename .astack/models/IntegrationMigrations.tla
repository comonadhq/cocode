------------------------- MODULE IntegrationMigrations -------------------------
EXTENDS Naturals

Ids == 77..96
InstalledIds == 77..93
Installed == [id \in InstalledIds |->
    CASE id = 77 -> "McpClientGrantMetadata"
      [] id = 78 -> "McpRefreshGeneration"
      [] id = 79 -> "SharedContext"
      [] id = 80 -> "SharedContextCaptureHeaders"
      [] id = 81 -> "RepairBooleanSettledOverride"
      [] id = 82 -> "DropOrchestrationEventCorrelationIndex"
      [] id = 83 -> "DelegatedRecoveryIndexes"
      [] id = 84 -> "ScheduledTaskThreadMode"
      [] id = 85 -> "ProjectionMessageSearchText"
      [] id = 86 -> "TurnItemConversationIndex"
      [] id = 87 -> "CommandReadIndexes"
      [] id = 88 -> "LastExecutedRunIndex"
      [] id = 89 -> "TurnItemCounts"
      [] id = 90 -> "QueuedTurnInputIndex"
      [] id = 91 -> "ProjectionProjectsCustomTitle"
      [] id = 92 -> "TurnItemTypeStatusIndex"
      [] id = 93 -> "ShellThreadReadIndexes"]
Upstream == {"RepairStaleTitleRegeneration", "IssueTrackerBindings", "QueuedTurnInputIndexJsonValid"}
UpstreamId(op) == CASE op = "RepairStaleTitleRegeneration" -> 94
                   [] op = "IssueTrackerBindings" -> 95
                   [] OTHER -> 96
Operations == {"none"} \cup Upstream \cup {Installed[id] : id \in InstalledIds}

VARIABLE state
Init == state = [registry |-> [id \in Ids |-> IF id \in InstalledIds THEN Installed[id] ELSE "none"],
                 pending |-> Upstream]
AssignUpstream(op, id) == /\ op \in state.pending /\ state.registry[id] = "none"
    /\ id = UpstreamId(op)
    /\ \A previous \in Ids: previous < id => state.registry[previous] # "none"
    /\ state' = [state EXCEPT !.registry[id] = op, !.pending = @ \ {op}]
Stutter == UNCHANGED state
Next == (\E op \in Upstream, id \in Ids: AssignUpstream(op, id)) \/ Stutter
TypeOK == state.registry \in [Ids -> Operations] /\ state.pending \subseteq Upstream
InstalledIdentitiesStable == \A id \in InstalledIds: state.registry[id] = Installed[id]
UpstreamAfterInstalled == \A id \in Ids: state.registry[id] \in Upstream => id > 93
=============================================================================
