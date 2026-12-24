---- MODULE SharedContextImportRange ----
EXTENDS Naturals

VARIABLES first, last, hidden, queued
vars == <<first, last, hidden, queued>>
Lines == 1..5
KeyStart == 2
Key == 2..4
Unread == {0}
HiddenIn(lines) == IF KeyStart \in lines THEN Key \cap lines ELSE {}

Init ==
  /\ first \in Lines
  /\ last \in first..5
  /\ hidden = Unread
  /\ queued = Unread

Mask ==
  /\ hidden = Unread
  /\ hidden' = HiddenIn(Lines)
  /\ UNCHANGED <<first, last, queued>>

Queue ==
  /\ hidden # Unread
  /\ queued = Unread
  /\ queued' = (first..last) \ hidden
  /\ UNCHANGED <<first, last, hidden>>

Done == queued # Unread /\ UNCHANGED vars

Next == Mask \/ Queue \/ Done
Spec == Init /\ [][Next]_vars
NoKeyLine == queued \cap Key = {}
OtherLinesKept == queued # Unread => ((first..last) \ Key) \subseteq queued
====
