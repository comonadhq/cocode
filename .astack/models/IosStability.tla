--------------------------- MODULE IosStability ----------------------------
EXTENDS ConnectWaitPacing

VARIABLES translated, catalog, header, auth, owner, wakes, request, published, calls

client == <<translated, catalog, header, auth, owner, wakes, request, published, calls>>
vars == <<client, connectWaitVars>>
signals == {"online", "active"}
owners == {"first", "second"}
none == "none"

Init ==
  /\ ConnectWaitInit
  /\ translated = FALSE
  /\ catalog = FALSE
  /\ header = none
  /\ auth = "ready"
  /\ owner = "first"
  /\ wakes = {}
  /\ request = none
  /\ published = none
  /\ calls = 0

InitializeGT ==
  /\ ~translated
  /\ translated' = TRUE
  /\ UNCHANGED <<catalog, header, auth, owner, wakes, request, published, calls>>

StartCatalog ==
  /\ translated /\ ~catalog
  /\ catalog' = TRUE
  /\ UNCHANGED <<translated, header, auth, owner, wakes, request, published, calls>>

ToggleProfile ==
  /\ catalog
  /\ header' = IF header = none THEN "inline" ELSE none
  /\ UNCHANGED <<translated, catalog, auth, owner, wakes, request, published, calls>>

ReadSession ==
  /\ catalog /\ auth # "signedOut"
  /\ auth' \in {"temporary", "ready"}
  /\ UNCHANGED <<translated, catalog, header, owner, wakes, request, published, calls>>

ChangeOwner ==
  /\ catalog /\ owner = "first"
  /\ owner' = "second"
  /\ auth' \in {"signedOut", "ready"}
  /\ published' = none
  /\ wakes' = {}
  /\ UNCHANGED <<translated, catalog, header, request, calls>>

Wake ==
  /\ catalog /\ auth # "signedOut" /\ request = none
  /\ \E signal \in signals : wakes' = wakes \cup {signal}
  /\ calls' = 0
  /\ UNCHANGED <<translated, catalog, header, auth, owner, request, published>>

List ==
  /\ auth = "ready" /\ wakes # {} /\ request = none
  /\ request' = owner
  /\ calls' = calls + 1
  /\ wakes' = {}
  /\ UNCHANGED <<translated, catalog, header, auth, owner, published>>

Reply ==
  /\ request # none
  /\ published' = IF request = owner THEN request ELSE published
  /\ request' = none
  /\ UNCHANGED <<translated, catalog, header, auth, owner, wakes, calls>>

Next ==
  \/ /\ InitializeGT \/ StartCatalog \/ ToggleProfile \/ ReadSession
        \/ ChangeOwner \/ Wake \/ List \/ Reply
     /\ UNCHANGED connectWaitVars
  \/ /\ catalog
     /\ ConnectWaitNext
     /\ UNCHANGED client

Spec == Init /\ [][Next]_vars

ClientTypeOK ==
  /\ translated \in BOOLEAN /\ catalog \in BOOLEAN
  /\ header \in {none, "inline", "route"}
  /\ auth \in {"ready", "temporary", "signedOut"}
  /\ owner \in owners /\ wakes \subseteq signals
  /\ request \in owners \cup {none} /\ published \in owners \cup {none}
  /\ calls \in Nat

CatalogReady == catalog => translated
RouteFree == header # "route"
Recoverable == auth = "temporary" => ENABLED (ReadSession /\ auth' = "ready")
CurrentOwner == published = none \/ published = owner
SingleList == calls <= 1
=============================================================================
