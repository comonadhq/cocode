---- MODULE SharedContextCaptureText ----

VARIABLES path, source, pending, queued
vars == <<path, source, pending, queued>>
Paths == {"terminal", "interrupted"}
Texts == {"plain", "encoded file"}
WithoutFile(text) == IF text = "encoded file" THEN "marker" ELSE text

Init ==
  /\ path \in Paths
  /\ source \in Texts
  /\ pending = "none"
  /\ queued = "none"

RecordPending ==
  /\ path = "interrupted"
  /\ pending = "none"
  /\ pending' = WithoutFile(source)
  /\ UNCHANGED <<path, source, queued>>

CaptureTerminal ==
  /\ path = "terminal"
  /\ queued = "none"
  /\ queued' = WithoutFile(source)
  /\ UNCHANGED <<path, source, pending>>

CaptureInterrupted ==
  /\ pending # "none"
  /\ queued = "none"
  /\ queued' = pending
  /\ UNCHANGED <<path, source, pending>>

Done == queued # "none" /\ UNCHANGED vars

Next == RecordPending \/ CaptureTerminal \/ CaptureInterrupted \/ Done
Spec == Init /\ [][Next]_vars
NoEncodedFile == pending # "encoded file" /\ queued # "encoded file"
PlainTextKept == (source = "plain" /\ queued # "none") => queued = "plain"
====
