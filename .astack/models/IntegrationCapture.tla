---------------------------- MODULE IntegrationCapture ----------------------------
EXTENDS Naturals

Ev == 1..2
Forms == {"none", "full", "cut"}
Prev(e) == IF e = 1 THEN 1 ELSE e - 1

VARIABLE state
Init == state = [log |-> [e \in Ev |-> "none"], wire |-> [e \in Ev |-> "none"],
                 captured |-> [e \in Ev |-> "none"], cursor |-> 0]
Persist(e) == state.log[e] = "none" /\ (e = 1 \/ state.log[Prev(e)] # "none")
    /\ state' = [state EXCEPT !.log[e] = "full"]
Project(e, form) == state.log[e] # "none" /\ state.wire[e] = "none" /\ form \in {"full", "cut"}
    /\ state' = [state EXCEPT !.wire[e] = form]
Capture == state.cursor < 2 /\ state.log[state.cursor + 1] # "none"
    /\ state' = [state EXCEPT !.captured[state.cursor + 1] = state.log[state.cursor + 1],
                  !.cursor = @ + 1]
Stutter == UNCHANGED state
Next == (\E e \in Ev: Persist(e) \/ (\E form \in {"full", "cut"}: Project(e, form)))
        \/ Capture \/ Stutter
TypeOK == state.log \in [Ev -> {"none", "full"}]
          /\ state.wire \in [Ev -> Forms]
          /\ state.captured \in [Ev -> Forms]
          /\ state.cursor \in 0..2
LogOrdered == \A e \in Ev: state.log[e] # "none" => (e = 1 \/ state.log[Prev(e)] # "none")
CapturedSourceUntruncated == \A e \in Ev: e <= state.cursor =>
    (state.captured[e] = state.log[e] /\ state.captured[e] = "full")
=============================================================================
