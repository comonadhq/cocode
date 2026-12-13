---- MODULE SidebarDragPress ----
EXTENDS Naturals

VARIABLES phase, attempt, age, moves
vars == <<phase, attempt, age, moves>>
RowAges == {0, 499, 500}

Init ==
  /\ phase = "visible"
  /\ attempt = 1
  /\ age \in RowAges
  /\ moves = 0

Advance ==
  /\ phase = "visible"
  /\ age' = age + 500
  /\ phase' = "press"
  /\ UNCHANGED <<attempt, moves>>

Press ==
  /\ phase = "press"
  /\ phase' = IF age < 500 THEN "blocked" ELSE "dialog"
  /\ UNCHANGED <<attempt, age, moves>>

Cancel ==
  /\ phase = "dialog" /\ attempt = 1
  /\ phase' = "visible" /\ attempt' = 2
  /\ age' \in RowAges
  /\ moves' = moves

Confirm ==
  /\ phase = "dialog" /\ attempt = 2
  /\ phase' = "done" /\ moves' = moves + 1
  /\ UNCHANGED <<attempt, age>>

Next == Advance \/ Press \/ Cancel \/ Confirm
        \/ (phase \in {"done", "blocked"} /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars
PressAccepted == phase # "blocked"
OnlyConfirmedMove == moves = (IF phase = "done" THEN 1 ELSE 0)
====
