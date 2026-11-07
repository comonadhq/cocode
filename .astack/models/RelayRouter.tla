---------------------------- MODULE RelayRouter ----------------------------
EXTENDS Naturals

CONSTANTS Requests

VARIABLES phase, builds, served, socketScope

vars == <<phase, builds, served, socketScope>>

NoScope == "none"

Init == /\ phase \in {"plan", "runtime"}
        /\ builds = 0
        /\ served = {}
        /\ socketScope = [r \in Requests |-> NoScope]

BuildRouter == /\ phase = "runtime"
               /\ builds = 0
               /\ builds' = 1
               /\ UNCHANGED <<phase, served, socketScope>>

ServeRequest(r) == /\ builds > 0
                   /\ r \notin served
                   /\ builds' = builds
                   /\ served' = served \cup {r}
                   /\ socketScope' = [socketScope EXCEPT ![r] = r]
                   /\ UNCHANGED phase

Done == /\ (phase = "plan" \/ served = Requests)
        /\ UNCHANGED vars

Next == BuildRouter \/ (\E r \in Requests : ServeRequest(r)) \/ Done
Spec == Init /\ [][Next]_vars

TypeOK == /\ phase \in {"plan", "runtime"}
          /\ builds \in Nat
          /\ served \subseteq Requests
          /\ socketScope \in [Requests -> Requests \cup {NoScope}]

RouterBuiltOnce == builds <= 1
PlanBuildsNothing == phase = "plan" => builds = 0
SocketsRequestScoped == \A r \in served : socketScope[r] = r
=============================================================================
