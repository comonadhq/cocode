---- MODULE UpstreamSyncV17 ----
EXTENDS Naturals

VARIABLES selection, registry

Selection == INSTANCE IntegrationSelection WITH state <- selection
Installed == [id \in 1..139 |-> id]
WithHomeWidgets == [id \in 1..152 |-> id]
WithInlineOutput == [id \in 1..153 |-> id]
WithV17Tip == [id \in 1..173 |-> id]

Init == Selection!Init /\ registry = Installed

AddHomeWidgets ==
  /\ registry = Installed
  /\ registry' = WithHomeWidgets
  /\ UNCHANGED selection

AddHomeWidgetInlineOutput ==
  /\ registry = WithHomeWidgets
  /\ registry' = WithInlineOutput
  /\ UNCHANGED selection

FinishV17Migrations ==
  /\ registry = WithInlineOutput
  /\ registry' = WithV17Tip
  /\ UNCHANGED selection

Next ==
  \/ (Selection!Next /\ UNCHANGED registry)
  \/ AddHomeWidgets
  \/ AddHomeWidgetInlineOutput
  \/ FinishV17Migrations

Spec == Init /\ [][Next]_<<selection, registry>>

TypeOK ==
  /\ Selection!TypeOK
  /\ registry \in {Installed, WithHomeWidgets, WithInlineOutput, WithV17Tip}

ExcludedArtifactsStayOut == Selection!ExclusionsStayOut

InstalledIdentitiesStable ==
  \A id \in DOMAIN Installed : id \in DOMAIN registry /\ registry[id] = Installed[id]

HomeWidgetsPrecedesInlineOutput ==
  153 \in DOMAIN registry => 152 \in DOMAIN registry /\ registry[152] = WithHomeWidgets[152]

====
