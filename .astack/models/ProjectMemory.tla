------------------------- MODULE ProjectMemory -------------------------
EXTENDS Naturals
VARIABLES authority, phase, generation, current, matched, allowed,
          approved, selected, reset, accepted, sent, visible
Auth == INSTANCE SharedAuthority WITH state <- authority
vars == <<authority, phase, generation, current, matched, allowed,
          approved, selected, reset, accepted, sent, visible>>

Init ==
  /\ Auth!Init
  /\ phase = "draft"
  /\ generation = 1 /\ current = 1
  /\ matched \in BOOLEAN /\ allowed \in BOOLEAN
  /\ approved = FALSE /\ selected = 0 /\ reset = FALSE
  /\ accepted \in BOOLEAN /\ sent = FALSE /\ visible = 0

Approve ==
  /\ phase = "draft"
  /\ Auth!Evaluate
  /\ approved' = (authority'.result = "corrected-memory")
  /\ phase' = "saved"
  /\ UNCHANGED <<generation, current, matched, allowed, selected, reset, accepted, sent, visible>>

Prepare ==
  /\ phase = "saved"
  /\ selected' = IF approved /\ allowed /\ matched THEN current ELSE 0
  /\ phase' = "dispatch"
  /\ UNCHANGED <<authority, generation, current, matched, allowed, approved, reset, accepted, sent, visible>>

Invalidate ==
  /\ phase \in {"dispatch", "complete"}
  /\ ~reset /\ current = 1 /\ generation = 1
  /\ \/ /\ reset' = TRUE /\ UNCHANGED <<generation, current>>
     \/ /\ generation' = 2 /\ UNCHANGED <<reset, current>>
     \/ /\ current' = 2 /\ UNCHANGED <<reset, generation>>
  /\ sent' = (sent /\ ~reset')
  /\ UNCHANGED <<authority, phase, matched, allowed, approved, selected, accepted, visible>>

Complete ==
  /\ phase = "dispatch"
  /\ sent' = (accepted /\ ~reset)
  /\ phase' = "complete"
  /\ UNCHANGED <<authority, generation, current, matched, allowed, approved, selected, reset, accepted, visible>>

Inspect ==
  /\ phase = "complete"
  /\ visible' = IF sent /\ generation = 1 /\ selected = current THEN selected ELSE 0
  /\ phase' = "read"
  /\ UNCHANGED <<authority, generation, current, matched, allowed, approved, selected, reset, accepted, sent>>

Next == Approve \/ Prepare \/ Invalidate \/ Complete \/ Inspect \/ (phase = "read" /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars
TypeOK == Auth!TypeOK /\ generation \in 1..2 /\ current \in 1..2 /\ selected \in 0..2 /\ visible \in 0..2
UserCorrectionAuthority == Auth!UserCorrectionAuthority /\ (approved => authority.result = "corrected-memory")
AuthorizedSelection == selected # 0 => approved /\ allowed /\ matched
ReceiptTruth == (sent => accepted /\ ~reset)
                /\ (visible # 0 => sent /\ generation = 1 /\ visible = selected /\ visible = current)
=============================================================================
