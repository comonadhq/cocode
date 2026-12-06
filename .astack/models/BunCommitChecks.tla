---- MODULE BunCommitChecks ----
EXTENDS Naturals

Scans == {"clean", "errors", "incomplete", "aborted"}
Surfaces == {"hook", "ci", "checkChanged"}
Verdicts == {"none", "pass", "fail"}

VARIABLES scan, verdict
vars == <<scan, verdict>>

Gate(s) == IF s = "clean" THEN "pass" ELSE "fail"

Init ==
  /\ scan \in Scans
  /\ verdict = [x \in Surfaces |-> "none"]

Run(x) ==
  /\ verdict[x] = "none"
  /\ verdict' = [verdict EXCEPT ![x] = Gate(scan)]
  /\ UNCHANGED scan

Done ==
  /\ \A x \in Surfaces : verdict[x] # "none"
  /\ UNCHANGED vars

Next == (\E x \in Surfaces : Run(x)) \/ Done
Spec == Init /\ [][Next]_vars

TypeOK == scan \in Scans /\ verdict \in [Surfaces -> Verdicts]
Agreement ==
  \A x, y \in Surfaces :
    (verdict[x] # "none" /\ verdict[y] # "none") => verdict[x] = verdict[y]
PassOnlyClean == \A x \in Surfaces : verdict[x] = "pass" => scan = "clean"
====
