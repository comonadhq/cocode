---- MODULE Post140Sync ----
EXTENDS Naturals

VARIABLES selection, registry

Selection == INSTANCE IntegrationSelection WITH state <- selection
Installed == [id \in 1..130 |-> id]
WithReceiptIndexDrop == [id \in 1..131 |-> id]
WithImageCleanup == [id \in 1..132 |-> id]

Init == Selection!Init /\ registry = Installed

DropReceiptIndex ==
  /\ registry = Installed
  /\ registry' = WithReceiptIndexDrop
  /\ UNCHANGED selection

StripStoredImageBytes ==
  /\ registry = WithReceiptIndexDrop
  /\ registry' = WithImageCleanup
  /\ UNCHANGED selection

Next == (Selection!Next /\ UNCHANGED registry) \/ DropReceiptIndex \/ StripStoredImageBytes
Spec == Init /\ [][Next]_<<selection, registry>>
TypeOK == Selection!TypeOK /\ registry \in {Installed, WithReceiptIndexDrop, WithImageCleanup}
ExcludedArtifactsStayOut == Selection!ExclusionsStayOut
InstalledIdentitiesStable ==
  \A id \in DOMAIN Installed : id \in DOMAIN registry /\ registry[id] = Installed[id]
ReceiptIndexDropPrecedesImageCleanup ==
  132 \in DOMAIN registry => 131 \in DOMAIN registry /\ registry[131] = WithReceiptIndexDrop[131]

====
