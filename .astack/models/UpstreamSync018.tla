---- MODULE UpstreamSync018 ----
EXTENDS Naturals, FiniteSets

VARIABLES selection, registry

Selection == INSTANCE IntegrationSelection WITH state <- selection
Installed == [id \in 1..187 |-> id]
NextId == 1 + Cardinality(DOMAIN registry)

Init == Selection!Init /\ registry = Installed

AppendMigration ==
  /\ NextId \in 188..191
  /\ registry' = [id \in 1..NextId |-> IF id = NextId THEN id ELSE registry[id]]
  /\ UNCHANGED selection

Next ==
  \/ (Selection!Next /\ UNCHANGED registry)
  \/ AppendMigration

Spec == Init /\ [][Next]_<<selection, registry>>

TypeOK ==
  /\ Selection!TypeOK
  /\ DOMAIN registry \subseteq 1..191

ExcludedArtifactsStayOut == Selection!ExclusionsStayOut

InstalledIdentitiesStable ==
  \A id \in DOMAIN Installed : id \in DOMAIN registry /\ registry[id] = Installed[id]

ReleaseOrder ==
  \A id \in (DOMAIN registry \ 1..187) : registry[id] = id /\ id - 1 \in DOMAIN registry

====
