-------------------------- MODULE ProfileAndPicker --------------------------
EXTENDS Naturals

VARIABLES session, held, registered, cleaned, asked, request, rows, leave,
          others, othersResult, linked, hidden, listed, unlink, observation

account == <<session, held, registered, cleaned, asked, request, rows, leave>>
otherDevices == <<others, othersResult>>
links == <<linked, hidden, listed, unlink>>
vars == <<account, otherDevices, links, observation>>

accounts == {"first", "second"}
none == "none"

Init ==
  /\ session = "first"
  /\ held = none
  /\ registered = {"first"}
  /\ cleaned = {}
  /\ asked = {}
  /\ request = none
  /\ rows = none
  /\ leave = none
  /\ others = "in"
  /\ othersResult = none
  /\ linked = TRUE
  /\ hidden = FALSE
  /\ listed = TRUE
  /\ unlink = none
  /\ observation = [kind |-> none]

RequestRows ==
  /\ session # none /\ request = none
  /\ request' = session
  /\ UNCHANGED <<session, held, registered, cleaned, asked, rows, leave>>

ReplyRows ==
  /\ request # none
  /\ rows' = IF request = session THEN request ELSE none
  /\ request' = none
  /\ UNCHANGED <<session, held, registered, cleaned, asked, leave>>

SignOutThisDevice ==
  /\ session # none /\ held = none
  /\ \E reply \in {"accepted", "refused"} :
       /\ leave' = IF reply = "accepted" THEN "done" ELSE "failed"
       /\ session' = IF reply = "accepted" THEN none ELSE session
       /\ held' = IF reply = "accepted" THEN session ELSE none
       /\ rows' = IF reply = "accepted" THEN none ELSE rows
  /\ UNCHANGED <<registered, cleaned, asked, request>>

SwitchAccount ==
  /\ session = "first" /\ held = none
  /\ session' = "second"
  /\ held' = "first"
  /\ registered' = registered \cup {"second"}
  /\ rows' = none
  /\ leave' = none
  /\ UNCHANGED <<cleaned, asked, request>>

CleanUp ==
  /\ held # none
  /\ \E reply \in {"accepted", "lost"} :
       registered' = IF reply = "accepted" THEN registered \ {held} ELSE registered
  /\ asked' = asked \cup {held}
  /\ cleaned' = cleaned \cup {held}
  /\ held' = none
  /\ UNCHANGED <<session, request, rows, leave>>

SignOutOtherDevices ==
  /\ session # none
  /\ \E reply \in {"accepted", "refused", "lost"} :
       /\ others' = IF reply = "accepted" THEN "out" ELSE others
       /\ othersResult' = IF reply = "accepted" THEN "done" ELSE "failed"

OtherDeviceSignsIn ==
  /\ others = "out"
  /\ others' = "in"
  /\ othersResult' = none

Deregister ==
  /\ listed /\ ~hidden
  /\ \E reply \in {"accepted", "refused"}, removed \in BOOLEAN :
       /\ unlink' = IF reply = "accepted" THEN "done" ELSE "failed"
       /\ hidden' = (reply = "accepted")
       /\ linked' = IF reply = "accepted" \/ removed THEN FALSE ELSE linked
  /\ UNCHANGED listed

Relink ==
  /\ ~linked
  /\ linked' = TRUE
  /\ unlink' = none
  /\ UNCHANGED <<hidden, listed>>

ReadLinks ==
  /\ listed' = linked
  /\ hidden' = FALSE
  /\ unlink' = "read"
  /\ UNCHANGED linked

PinPanel ==
  \E height \in {0, 300, 400, 555, 620} :
    observation' = [kind |-> "picker", column |-> height, cap |-> height \div 2]

DrawStatus ==
  \E answer \in {"online", "offline"}, readable \in BOOLEAN :
    observation' = [kind |-> "status", timed |-> readable,
                    word |-> IF readable THEN answer ELSE "unknown"]

Next ==
  \/ /\ RequestRows \/ ReplyRows \/ SignOutThisDevice \/ SwitchAccount \/ CleanUp
     /\ UNCHANGED <<otherDevices, links, observation>>
  \/ /\ SignOutOtherDevices \/ OtherDeviceSignsIn
     /\ UNCHANGED <<account, links, observation>>
  \/ /\ Deregister \/ Relink \/ ReadLinks
     /\ UNCHANGED <<account, otherDevices, observation>>
  \/ /\ PinPanel \/ DrawStatus
     /\ UNCHANGED <<account, otherDevices, links>>

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ session \in accounts \cup {none}
  /\ held \in accounts \cup {none}
  /\ registered \subseteq accounts /\ cleaned \subseteq accounts /\ asked \subseteq accounts
  /\ request \in accounts \cup {none} /\ rows \in accounts \cup {none}
  /\ leave \in {none, "done", "failed"}
  /\ others \in {"in", "out"} /\ othersResult \in {none, "done", "failed"}
  /\ linked \in BOOLEAN /\ hidden \in BOOLEAN /\ listed \in BOOLEAN
  /\ unlink \in {none, "done", "failed", "read"}

OneAccountOnScreen == rows \in {none, session}
FailureIsNotSignedOut == leave = "failed" => session # none
CleanupAsksForTheDeparted == cleaned \subseteq asked
DoneMeansOthersOut == othersResult = "done" => others = "out"
FailedUnlinkHidesNothing == unlink = "failed" => ~hidden
ReadShowsTheLink == unlink = "read" => (listed /\ ~hidden) = linked
PickerListKeepsHalf == observation.kind = "picker" => 2 * observation.cap <= observation.column
StatusHasTime == observation.kind = "status" => (observation.timed \/ observation.word = "unknown")
=============================================================================
