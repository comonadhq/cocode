---- MODULE EvalDeviceCases ----
EXTENDS Naturals

VARIABLES waiting, current, elapsed, built
vars == <<waiting, current, elapsed, built>>
Cases == 1..3
Limit == 3
Cost == [case \in Cases |-> IF case = 1 THEN 1 ELSE 2]

Init ==
  /\ waiting = Cases
  /\ current = 0
  /\ elapsed = 0
  /\ built = {}

Start ==
  /\ current = 0
  /\ \E case \in waiting:
       /\ current' = case
       /\ waiting' = waiting \ {case}
  /\ elapsed' = 0
  /\ built' = built

Build ==
  /\ current # 0
  /\ elapsed' = elapsed + Cost[current]
  /\ built' = built \cup {current}
  /\ current' = 0
  /\ waiting' = waiting

Next == Start \/ Build
        \/ (waiting = {} /\ current = 0 /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars
WithinLimit == elapsed <= Limit
EveryCaseBuilt == (waiting = {} /\ current = 0) => built = Cases
====
