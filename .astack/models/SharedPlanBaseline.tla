-------------------------- MODULE SharedPlanBaseline --------------------------
EXTENDS Naturals

VARIABLE state
Init == \E kind \in {"memory", "progress", "snapshot"}:
    state = [kind |-> kind, phase |-> "pending", planVersion |-> 0, baseline |-> 2,
             currentKey |-> "same-key", resultKey |-> "none",
             acceptedBaseline |-> 2, acceptedPlanVersion |-> 2]
Claim == state.phase = "pending"
    /\ state' = [state EXCEPT !.phase = "claimed", !.baseline = state.planVersion,
                  !.resultKey = state.currentKey]
UserAcceptPlan == state.planVersion = 0
    /\ state' = [state EXCEPT !.planVersion = 1]
Finish == state.phase = "claimed"
    /\ state' = [state EXCEPT !.phase = "finished"]
Publish == state.phase = "finished"
    /\ (state.kind = "memory" \/ state.baseline = state.planVersion)
    /\ state' = [state EXCEPT !.phase = "published", !.acceptedBaseline = state.baseline,
                  !.acceptedPlanVersion = state.planVersion]
RejectStale == state.phase = "finished" /\ state.kind # "memory"
    /\ state.baseline # state.planVersion
    /\ state' = [state EXCEPT !.phase = "rejected"]
Next == Claim \/ UserAcceptPlan \/ Finish \/ Publish \/ RejectStale \/ UNCHANGED state
TypeOK == state.kind \in {"memory", "progress", "snapshot"}
          /\ state.phase \in {"pending", "claimed", "finished", "published", "rejected"}
          /\ state.planVersion \in 0..1 /\ state.baseline \in 0..2
          /\ state.currentKey = "same-key" /\ state.resultKey \in {"none", "same-key"}
          /\ state.acceptedBaseline \in 0..2 /\ state.acceptedPlanVersion \in 0..2
PlanBaselineCurrent == state.phase # "published" \/ state.kind = "memory"
                       \/ state.acceptedBaseline = state.acceptedPlanVersion
=============================================================================
