---- MODULE SharedContextMasking ----
VARIABLES text, queued, digest, stage
vars == <<text, queued, digest, stage>>

Texts == {"plain", "whole key", "name before key"}
Shortened(t) == IF t = "whole key" THEN {"whole key", "cut key"} ELSE {t}
Mask(t) == IF t = "plain" THEN "plain" ELSE "masked"

Init ==
  /\ text \in Texts
  /\ queued = "none"
  /\ digest = "none"
  /\ stage = "reported"

Shorten ==
  /\ stage = "reported"
  /\ text' \in Shortened(text)
  /\ stage' = "captured"
  /\ UNCHANGED <<queued, digest>>

Queue ==
  /\ stage = "captured"
  /\ queued' = Mask(text)
  /\ digest' = queued'
  /\ stage' = "queued"
  /\ UNCHANGED text

Upload ==
  /\ stage = "queued"
  /\ stage' = IF Mask(queued) = digest THEN "uploaded" ELSE "rejected"
  /\ UNCHANGED <<text, queued, digest>>

Next == Shorten \/ Queue \/ Upload
        \/ (stage \in {"uploaded", "rejected"} /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars

NoKeyQueued == queued \notin {"whole key", "cut key", "name before key"}
QueuedTextUploads == stage # "rejected"
PlainTextKept == (text = "plain" /\ queued # "none") => queued = "plain"
====
