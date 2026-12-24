---- MODULE ScenarioSharedServer ----

VARIABLES phase, left, seen
vars == <<phase, left, seen>>
Kinds == {"project", "provider", "setting", "message"}

Init ==
  /\ phase = "idle"
  /\ left = {}
  /\ seen = {}

Begin ==
  /\ phase = "idle"
  /\ phase' = "running"
  /\ seen' = left
  /\ left' = left

Change ==
  /\ phase = "running"
  /\ \E kind \in Kinds: left' = left \cup {kind}
  /\ UNCHANGED <<phase, seen>>

End ==
  /\ phase = "running"
  /\ phase' = "idle"
  /\ left' = {}
  /\ seen' = seen

Next == Begin \/ Change \/ End
Spec == Init /\ [][Next]_vars
CleanBetween == phase = "idle" => left = {}
StartsClean == seen = {}
====
