--------------------------- MODULE IntegrationRound7 ---------------------------
EXTENDS Naturals

Ids == 98..105
InstalledIds == 98..100
Installed == [id \in InstalledIds |->
    CASE id = 98 -> "TurnItemInlineWorkOutput"
      [] id = 99 -> "ActiveShellIndexIndexes"
      [] id = 100 -> "RepairLegacyModelSelectionOptions"]
Upstream == {"BackgroundRecoveryIndexes", "TurnStartReadIndexes", "DelegatedTaskReadIndexes",
             "ThreadItemCounts", "ProviderTurnAttemptIndex"}
UpstreamId(op) == CASE op = "BackgroundRecoveryIndexes" -> 101
                   [] op = "TurnStartReadIndexes" -> 102
                   [] op = "DelegatedTaskReadIndexes" -> 103
                   [] op = "ThreadItemCounts" -> 104
                   [] OTHER -> 105
Operations == {"none"} \cup Upstream \cup {Installed[id] : id \in InstalledIds}

Clients == {"peer", "outside"}
Lifetime == 30
Horizon == 34
Paths == {"source", "englishCatalog", "otherCatalog", "androidTunnel", "aurPackage", "relayMonitor"}
Excluded == {"otherCatalog", "androidTunnel", "aurPackage", "relayMonitor"}
Taken == Paths \ Excluded

VARIABLE state

Init == state = [registry |-> [id \in Ids |-> IF id \in InstalledIds THEN Installed[id] ELSE "none"],
                 pending |-> Upstream,
                 now |-> 0,
                 expiry |-> [c \in Clients |-> Lifetime],
                 selected |-> {}]

AssignUpstream(op, id) == /\ op \in state.pending /\ state.registry[id] = "none"
    /\ id = UpstreamId(op)
    /\ \A previous \in Ids: previous < id => state.registry[previous] # "none"
    /\ state' = [state EXCEPT !.registry[id] = op, !.pending = @ \ {op}]

Tick == /\ state.now < Horizon
    /\ state' = [state EXCEPT !.now = @ + 1]

UsePeer(c) == /\ c = "peer"
    /\ state.now < state.expiry[c]
    /\ state.expiry[c] < state.now + Lifetime
    /\ state' = [state EXCEPT !.expiry[c] = state.now + Lifetime]

UseOther(c) == /\ c # "peer"
    /\ state.now < state.expiry[c]
    /\ UNCHANGED state

Select(p) == /\ p \in Taken /\ p \notin state.selected
    /\ state' = [state EXCEPT !.selected = @ \cup {p}]

Stutter == UNCHANGED state

Next == \/ \E op \in Upstream, id \in Ids: AssignUpstream(op, id)
        \/ Tick
        \/ \E c \in Clients: UsePeer(c) \/ UseOther(c)
        \/ \E p \in Paths: Select(p)
        \/ Stutter

Spec == Init /\ [][Next]_state

TypeOK == /\ state.registry \in [Ids -> Operations]
          /\ state.pending \subseteq Upstream
          /\ state.now \in 0..Horizon
          /\ state.expiry \in [Clients -> 0..(Horizon + Lifetime)]
          /\ state.selected \subseteq Paths
InstalledIdentitiesStable == \A id \in InstalledIds: state.registry[id] = Installed[id]
UpstreamAfterInstalled == \A id \in Ids: state.registry[id] \in Upstream => id > 100
RenewalBounded == \A c \in Clients: state.expiry[c] <= state.now + Lifetime
OutsideClientsKeepExpiry == state.expiry["outside"] = Lifetime
ExcludedStaysOut == state.selected \cap Excluded = {}
=============================================================================
