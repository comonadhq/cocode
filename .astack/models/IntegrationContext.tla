---------------------------- MODULE IntegrationContext ----------------------------
EXTENDS Naturals

VARIABLE state
Init == \E fresh, enabled, bound, fits \in BOOLEAN:
    state = [fresh |-> fresh, enabled |-> enabled, bound |-> bound, fits |-> fits,
             phase |-> "pending", transcript |-> "none", brief |-> "none"]
Eligible == state.enabled /\ state.bound /\ state.fits
PrepareTurn == state.phase = "pending"
    /\ state' = [state EXCEPT !.phase = "prepared",
                  !.transcript = IF state.fresh THEN "none" ELSE "prior",
                  !.brief = IF Eligible THEN "shared" ELSE "none"]
Stutter == UNCHANGED state
Next == PrepareTurn \/ Stutter
TypeOK == state.fresh \in BOOLEAN /\ state.enabled \in BOOLEAN
          /\ state.bound \in BOOLEAN /\ state.fits \in BOOLEAN
          /\ state.phase \in {"pending", "prepared"}
          /\ state.transcript \in {"none", "prior"}
          /\ state.brief \in {"none", "shared"}
FreshTranscriptExcluded == state.fresh => state.transcript = "none"
EligibleSharedContextRetained == state.phase = "prepared" =>
    ((state.brief = "shared") = Eligible)
=============================================================================
