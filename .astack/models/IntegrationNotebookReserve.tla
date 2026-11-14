------------------------ MODULE IntegrationNotebookReserve ------------------------
EXTENDS Naturals

Heights == 0..3
DefaultHeight == 2
Reserve(cache) == IF cache.present THEN cache.height ELSE DefaultHeight

VARIABLE state
Init == \E cache \in [present: BOOLEAN, height: Heights], natural \in Heights:
    state = [phase |-> "hidden", cache |-> cache, natural |-> natural,
             reserved |-> Reserve(cache), height |-> Reserve(cache)]
Mount == state.phase = "hidden"
    /\ state' = [state EXCEPT !.phase = "pending",
                  !.reserved = Reserve(state.cache), !.height = Reserve(state.cache)]
Measure == state.phase \in {"pending", "measured"}
    /\ \E natural \in Heights:
          state' = [state EXCEPT !.phase = "measured",
                        !.natural = natural, !.height = natural]
Unmount == state.phase \in {"pending", "measured"}
    /\ state' = [state EXCEPT !.phase = "hidden",
                  !.cache = [present |-> TRUE, height |-> state.height],
                  !.reserved = state.height]
Next == Mount \/ Measure \/ Unmount
TypeOK == state.phase \in {"hidden", "pending", "measured"}
          /\ state.cache \in [present: BOOLEAN, height: Heights]
          /\ state.natural \in Heights /\ state.reserved \in Heights
          /\ state.height \in Heights
NotebookPendingReserve == state.phase = "pending" => state.height >= state.reserved
NotebookMeasuredNaturalHeight == state.phase = "measured" => state.height = state.natural
=============================================================================
