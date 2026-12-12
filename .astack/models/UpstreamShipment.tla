---- MODULE UpstreamShipment ----
EXTENDS Naturals

VARIABLES selection, receipts, shipped, registry
Selection == INSTANCE IntegrationSelection WITH state <- selection
Channels == {"npm", "web", "other"}
Installed == [id \in 1..137 |-> id]
Extended == [id \in 1..138 |-> id]
Init ==
  /\ Selection!Init
  /\ receipts = {}
  /\ shipped = {}
  /\ registry = Installed
Select ==
  /\ Selection!Next
  /\ UNCHANGED <<receipts, shipped, registry>>
Reconcile ==
  /\ \E c \in Channels : receipts' = receipts \cup {c}
  /\ UNCHANGED <<selection, shipped, registry>>
Ship ==
  /\ receipts = Channels
  /\ shipped' = selection.present
  /\ UNCHANGED <<receipts, selection, registry>>
Upgrade ==
  /\ registry = Installed
  /\ registry' = Extended
  /\ UNCHANGED <<selection, receipts, shipped>>
Next == Select \/ Reconcile \/ Ship \/ Upgrade
Spec == Init /\ [][Next]_<<selection, receipts, shipped, registry>>
TypeOK == Selection!TypeOK /\ receipts \subseteq Channels /\ registry \in {Installed, Extended}
ExcludedArtifactsStayOut == Selection!ExclusionsStayOut /\ shipped \subseteq selection.present
InstalledIdentitiesStable == \A id \in DOMAIN Installed : registry[id] = Installed[id]
CompleteRelease == shipped # {} => receipts = Channels
====
