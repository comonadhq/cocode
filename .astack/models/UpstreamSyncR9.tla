---- MODULE UpstreamSyncR9 ----
EXTENDS Naturals

VARIABLES selection, registry

Selection == INSTANCE IntegrationSelection WITH state <- selection
Installed == [id \in 1..174 |-> id]
WithReadIndexes == [id \in 1..184 |-> id]
WithSearchRefresh == [id \in 1..186 |-> id]

Init == Selection!Init /\ registry = Installed

AppendReadIndexes ==
  /\ registry = Installed
  /\ registry' = WithReadIndexes
  /\ UNCHANGED selection

AppendSearchRefresh ==
  /\ registry = WithReadIndexes
  /\ registry' = WithSearchRefresh
  /\ UNCHANGED selection

Next ==
  \/ (Selection!Next /\ UNCHANGED registry)
  \/ AppendReadIndexes
  \/ AppendSearchRefresh

Spec == Init /\ [][Next]_<<selection, registry>>

TypeOK ==
  /\ Selection!TypeOK
  /\ registry \in {Installed, WithReadIndexes, WithSearchRefresh}

ExcludedArtifactsStayOut == Selection!ExclusionsStayOut

InstalledIdentitiesStable ==
  \A id \in DOMAIN Installed : id \in DOMAIN registry /\ registry[id] = Installed[id]

TriggersPrecedeRefresh ==
  186 \in DOMAIN registry => 185 \in DOMAIN registry /\ registry[185] = WithSearchRefresh[185]

====
