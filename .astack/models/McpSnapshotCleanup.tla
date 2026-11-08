------------------------- MODULE McpSnapshotCleanup -------------------------
CONSTANTS Envs

VARIABLES live, snapshot, expired, unlinked, lastPrune

vars == <<live, snapshot, expired, unlinked, lastPrune>>

Init == /\ live \in [Envs -> BOOLEAN]
        /\ snapshot \in SUBSET Envs
        /\ expired \in SUBSET snapshot
        /\ unlinked = {}
        /\ lastPrune = FALSE

Publish(e) == /\ live[e]
              /\ snapshot' = snapshot \cup {e}
              /\ expired' = expired \ {e}
              /\ lastPrune' = FALSE
              /\ UNCHANGED <<live, unlinked>>

Expire(e) == /\ e \in snapshot
             /\ expired' = expired \cup {e}
             /\ lastPrune' = FALSE
             /\ UNCHANGED <<live, snapshot, unlinked>>

Unlink(e) == /\ live[e]
             /\ live' = [live EXCEPT ![e] = FALSE]
             /\ snapshot' = snapshot \ {e}
             /\ expired' = expired \ {e}
             /\ unlinked' = unlinked \cup {e}
             /\ lastPrune' = FALSE

Prune == /\ snapshot' = {e \in snapshot : live[e] /\ e \notin expired}
         /\ expired' = expired \cap snapshot'
         /\ lastPrune' = TRUE
         /\ UNCHANGED <<live, unlinked>>

Next == \/ Prune
        \/ \E e \in Envs : Publish(e) \/ Expire(e) \/ Unlink(e)

Spec == Init /\ [][Next]_vars

TypeOK == /\ live \in [Envs -> BOOLEAN]
          /\ snapshot \subseteq Envs
          /\ expired \subseteq snapshot
          /\ unlinked \subseteq Envs
          /\ lastPrune \in BOOLEAN

PruneLeavesOnlyHeldSnapshots ==
  lastPrune => \A e \in snapshot : live[e] /\ e \notin expired

UnlinkedHoldNoSnapshot ==
  \A e \in unlinked : e \notin snapshot
=============================================================================
