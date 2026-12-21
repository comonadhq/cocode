--------------------------- MODULE IosStability ----------------------------
EXTENDS ConnectWaitPacing

VARIABLES translated, catalog, header, auth, owner, wakes, request, published, calls, observation

client == <<translated, catalog, header, auth, owner, wakes, request, published, calls>>
vars == <<client, connectWaitVars, observation>>
signals == {"online", "active"}
owners == {"first", "second"}
none == "none"

Init ==
  /\ ConnectWaitInit
  /\ observation = [kind |-> none]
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

ClientNext ==
  \/ /\ InitializeGT \/ StartCatalog \/ ToggleProfile \/ ReadSession
        \/ ChangeOwner \/ Wake \/ List \/ Reply
     /\ UNCHANGED connectWaitVars
  \/ /\ catalog
     /\ ConnectWaitNext
     /\ UNCHANGED client

directoryAccess == {"ready", "missing", "filtered"}

ModelSheet ==
  \E initial \in {80, 90, 91, 96, 98, 100} :
    observation' = [kind |-> "sheet", requested |-> initial,
                    stops |-> IF initial > 90 THEN {100} ELSE {initial, 100}]

DirectoryLookup ==
  \E access \in directoryAccess, allowed \in BOOLEAN, eligible \in BOOLEAN :
    LET result == IF ~allowed THEN "empty"
                  ELSE IF access # "ready" THEN "error"
                  ELSE IF eligible THEN "digest" ELSE "empty"
    IN observation' = [kind |-> "lookup", allowed |-> allowed, eligible |-> eligible,
                       access |-> access, result |-> result]

Deploy ==
  \E access \in directoryAccess :
    observation' = [kind |-> "deploy", access |-> access, wrote |-> access = "ready"]

Next ==
  \/ /\ observation.kind = none
     /\ ClientNext
     /\ UNCHANGED observation
  \/ /\ Init \/ observation.kind # none
     /\ ModelSheet \/ DirectoryLookup \/ Deploy
     /\ UNCHANGED <<client, connectWaitVars>>

DistinctStops ==
  observation.kind = "sheet" =>
    /\ 100 \in observation.stops
    /\ (observation.requested <= 90 => observation.requested \in observation.stops)
    /\ \A stop \in observation.stops : stop = 100 \/ 100 - stop >= 10

VerifiedOnly ==
  observation.kind = "lookup" =>
    /\ observation.result \in {"empty", "error", "digest"}
    /\ (observation.result = "digest" <=>
        observation.allowed /\ observation.eligible /\ observation.access = "ready")
    /\ (observation.result = "error" <=> observation.allowed /\ observation.access # "ready")

DirectoryRequired ==
  observation.kind = "deploy" => (observation.wrote <=> observation.access = "ready")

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
