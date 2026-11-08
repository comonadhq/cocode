------------------------- MODULE McpSnapshotCleanup -------------------------
CONSTANTS Envs

VARIABLES live, snapshot, expired, authenticated, lastPrune, justUnlinked

vars == <<live, snapshot, expired, authenticated, lastPrune, justUnlinked>>

Init == /\ live \in [Envs -> BOOLEAN]
        /\ snapshot \in SUBSET Envs
        /\ expired \in SUBSET snapshot
        /\ authenticated = {}
        /\ lastPrune = FALSE
        /\ justUnlinked = {}

Authenticate(e) == /\ live[e]
                   /\ authenticated' = authenticated \cup {e}
                   /\ lastPrune' = FALSE
                   /\ justUnlinked' = {}
                   /\ UNCHANGED <<live, snapshot, expired>>

Insert(e) == /\ e \in authenticated
             /\ authenticated' = authenticated \ {e}
             /\ snapshot' = snapshot \cup {e}
             /\ expired' = expired \ {e}
             /\ lastPrune' = FALSE
             /\ justUnlinked' = {}
             /\ UNCHANGED live

Expire(e) == /\ e \in snapshot
             /\ expired' = expired \cup {e}
             /\ lastPrune' = FALSE
             /\ justUnlinked' = {}
             /\ UNCHANGED <<live, snapshot, authenticated>>

Unlink(e) == /\ live[e]
             /\ live' = [live EXCEPT ![e] = FALSE]
             /\ snapshot' = snapshot \ {e}
             /\ expired' = expired \ {e}
             /\ lastPrune' = FALSE
             /\ justUnlinked' = {e}
             /\ UNCHANGED authenticated

Relink(e) == /\ ~live[e]
             /\ live' = [live EXCEPT ![e] = TRUE]
             /\ lastPrune' = FALSE
             /\ justUnlinked' = {}
             /\ UNCHANGED <<snapshot, expired, authenticated>>

Prune == /\ snapshot' = {e \in snapshot : live[e] /\ e \notin expired}
         /\ expired' = expired \cap snapshot'
         /\ lastPrune' = TRUE
         /\ justUnlinked' = {}
         /\ UNCHANGED <<live, authenticated>>

Next == \/ Prune
        \/ \E e \in Envs : \/ Authenticate(e)
                           \/ Insert(e)
                           \/ Expire(e)
                           \/ Unlink(e)
                           \/ Relink(e)

Spec == Init /\ [][Next]_vars

TypeOK == /\ live \in [Envs -> BOOLEAN]
          /\ snapshot \subseteq Envs
          /\ expired \subseteq snapshot
          /\ authenticated \subseteq Envs
          /\ lastPrune \in BOOLEAN
          /\ justUnlinked \subseteq Envs

PruneLeavesOnlyHeldSnapshots ==
  lastPrune => \A e \in snapshot : live[e] /\ e \notin expired

UnlinkRemovesSnapshot ==
  \A e \in justUnlinked : e \notin snapshot
=============================================================================
