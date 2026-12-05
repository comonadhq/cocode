---- MODULE UpstreamSync5786 ----
EXTENDS Naturals

VARIABLES selection, registry

Selection == INSTANCE IntegrationSelection WITH state <- selection
Installed == [id \in 1..128 |-> id]
WithScheduledIndex == [id \in 1..129 |-> id]
WithRestartIndex == [id \in 1..130 |-> id]

Init == Selection!Init /\ registry = Installed

RecordScheduledRunIndex ==
  /\ registry = Installed
  /\ registry' = WithScheduledIndex
  /\ UNCHANGED selection

RecordRestartIndex ==
  /\ registry = WithScheduledIndex
  /\ registry' = WithRestartIndex
  /\ UNCHANGED selection

Next == (Selection!Next /\ UNCHANGED registry) \/ RecordScheduledRunIndex \/ RecordRestartIndex
Spec == Init /\ [][Next]_<<selection, registry>>
TypeOK == Selection!TypeOK /\ registry \in {Installed, WithScheduledIndex, WithRestartIndex}
ExcludedArtifactsStayOut == Selection!ExclusionsStayOut
InstalledIdentitiesStable ==
  \A id \in DOMAIN Installed : id \in DOMAIN registry /\ registry[id] = Installed[id]
ScheduledIndexStable == 129 \in DOMAIN registry => registry[129] = WithScheduledIndex[129]

====
