------------------------- MODULE SharedContextPage -------------------------
EXTENDS Integers

CONSTANTS MaxSession, MaxRevision

VARIABLES onPage, hash, session, step, stepSession, preview, confirmable,
          revision, call, rejected, lastSent, open, backdrop

vars == <<onPage, hash, session, step, stepSession, preview, confirmable,
          revision, call, rejected, lastSent, open, backdrop>>

FlowVars == <<step, stepSession, preview, confirmable, open, backdrop>>

NoHash == "none"
SharedContextHash == "shared-context"
Hashes == {NoHash, SharedContextHash}
NoStep == "none"
Steps == {NoStep, "form", "review"}
NoDigest == -1
Digests == 0..MaxRevision
Sessions == 1..MaxSession

Settled == [kind |-> "none", session |-> 1, digest |-> NoDigest, live |-> FALSE]
NoSend == [kind |-> "none", flow |-> 1, account |-> 1, digest |-> NoDigest, stale |-> FALSE]

Idle == call.kind = "none"
Current == call.live /\ call.session = session
Pending == call.kind # "none" /\ Current

Init == /\ onPage = FALSE
        /\ hash = NoHash
        /\ session = 1
        /\ step = NoStep
        /\ stepSession = 1
        /\ preview = NoDigest
        /\ confirmable = FALSE
        /\ revision = 0
        /\ call = Settled
        /\ rejected = {}
        /\ lastSent = NoSend
        /\ open = FALSE
        /\ backdrop = FALSE

Enter(h) == /\ ~onPage
            /\ onPage' = TRUE
            /\ hash' = h
            /\ step' = NoStep
            /\ stepSession' = session
            /\ preview' = NoDigest
            /\ confirmable' = FALSE
            /\ open' = FALSE
            /\ backdrop' = FALSE
            /\ UNCHANGED <<session, revision, call, rejected, lastSent>>

FollowHash == /\ onPage
              /\ hash' = SharedContextHash
              /\ UNCHANGED <<onPage, session, revision, call, rejected, lastSent, FlowVars>>

ClearHash == /\ onPage
             /\ hash = SharedContextHash
             /\ hash' = NoHash
             /\ UNCHANGED <<onPage, session, revision, call, rejected, lastSent, FlowVars>>

Leave == /\ onPage
         /\ onPage' = FALSE
         /\ hash' = NoHash
         /\ step' = NoStep
         /\ preview' = NoDigest
         /\ confirmable' = FALSE
         /\ open' = FALSE
         /\ backdrop' = FALSE
         /\ call' = [call EXCEPT !.live = FALSE]
         /\ UNCHANGED <<session, stepSession, revision, rejected, lastSent>>

OpenForm == /\ onPage
            /\ step = NoStep
            /\ Idle
            /\ step' = "form"
            /\ stepSession' = session
            /\ open' = TRUE
            /\ backdrop' = TRUE
            /\ UNCHANGED <<onPage, hash, session, preview, confirmable, revision, call,
                           rejected, lastSent>>

RequestPreview == /\ onPage
                  /\ step = NoStep
                  /\ Idle
                  /\ call' = [kind |-> "preview", session |-> session, digest |-> NoDigest,
                              live |-> TRUE]
                  /\ UNCHANGED <<onPage, hash, session, revision, rejected, lastSent, FlowVars>>

PreviewArrives == /\ call.kind = "preview"
                  /\ Current
                  /\ call' = Settled
                  /\ step' = "review"
                  /\ stepSession' = call.session
                  /\ preview' = revision
                  /\ confirmable' = TRUE
                  /\ open' = TRUE
                  /\ backdrop' = TRUE
                  /\ UNCHANGED <<onPage, hash, session, revision, rejected, lastSent>>

Confirm == /\ step = "review"
           /\ confirmable
           /\ Idle
           /\ stepSession = session
           /\ call' = [kind |-> "save", session |-> stepSession, digest |-> preview, live |-> TRUE]
           /\ lastSent' = [kind |-> "destroy", flow |-> stepSession, account |-> session,
                           digest |-> preview, stale |-> preview \in rejected]
           /\ UNCHANGED <<onPage, hash, session, revision, rejected, FlowVars>>

Submit == /\ step = "form"
          /\ Idle
          /\ stepSession = session
          /\ call' = [kind |-> "save", session |-> stepSession, digest |-> NoDigest, live |-> TRUE]
          /\ lastSent' = [kind |-> "save", flow |-> stepSession, account |-> session,
                          digest |-> NoDigest, stale |-> FALSE]
          /\ UNCHANGED <<onPage, hash, session, revision, rejected, FlowVars>>

SaveApplied == /\ call.kind = "save"
               /\ Current
               /\ call.digest \in {NoDigest, revision}
               /\ call' = Settled
               /\ step' = NoStep
               /\ preview' = NoDigest
               /\ confirmable' = FALSE
               /\ open' = FALSE
               /\ backdrop' = FALSE
               /\ UNCHANGED <<onPage, hash, session, stepSession, revision, rejected, lastSent>>

SaveStale == /\ call.kind = "save"
             /\ Current
             /\ call.digest \notin {NoDigest, revision}
             /\ call' = Settled
             /\ rejected' = rejected \cup {call.digest}
             /\ confirmable' = FALSE
             /\ UNCHANGED <<onPage, hash, session, step, stepSession, preview, revision,
                            lastSent, open, backdrop>>

CallEnds == /\ call.kind # "none"
            /\ call' = Settled
            /\ UNCHANGED <<onPage, hash, session, revision, rejected, lastSent, FlowVars>>

Close == /\ step # NoStep
         /\ ~Pending
         /\ step' = NoStep
         /\ preview' = NoDigest
         /\ confirmable' = FALSE
         /\ open' = FALSE
         /\ backdrop' = FALSE
         /\ UNCHANGED <<onPage, hash, session, stepSession, revision, call, rejected, lastSent>>

ChangeArchive == /\ revision < MaxRevision
                 /\ revision' = revision + 1
                 /\ UNCHANGED <<onPage, hash, session, call, rejected, lastSent, FlowVars>>

SwitchSession == /\ session < MaxSession
                 /\ session' = session + 1
                 /\ step' = NoStep
                 /\ stepSession' = session + 1
                 /\ preview' = NoDigest
                 /\ confirmable' = FALSE
                 /\ open' = FALSE
                 /\ backdrop' = FALSE
                 /\ UNCHANGED <<onPage, hash, revision, call, rejected, lastSent>>

Next == \/ \E h \in Hashes : Enter(h)
        \/ FollowHash
        \/ ClearHash
        \/ Leave
        \/ OpenForm
        \/ RequestPreview
        \/ PreviewArrives
        \/ Confirm
        \/ Submit
        \/ SaveApplied
        \/ SaveStale
        \/ CallEnds
        \/ Close
        \/ ChangeArchive
        \/ SwitchSession

Spec == Init /\ [][Next]_vars

TypeOK == /\ onPage \in BOOLEAN
          /\ hash \in Hashes
          /\ session \in Sessions
          /\ step \in Steps
          /\ stepSession \in Sessions
          /\ preview \in Digests \cup {NoDigest}
          /\ confirmable \in BOOLEAN
          /\ revision \in Digests
          /\ call \in [kind : {"none", "preview", "save"}, session : Sessions,
                       digest : Digests \cup {NoDigest}, live : BOOLEAN]
          /\ rejected \subseteq Digests
          /\ lastSent \in [kind : {"none", "save", "destroy"}, flow : Sessions,
                           account : Sessions, digest : Digests \cup {NoDigest},
                           stale : BOOLEAN]
          /\ open \in BOOLEAN
          /\ backdrop \in BOOLEAN

BackdropOnlyWithStep == backdrop => step # NoStep
StepOwnsOpenState == open = (step # NoStep)
StepInCurrentSession == step # NoStep => stepSession = session
FreshPreviewOnly == /\ preview # NoDigest => step = "review"
                    /\ confirmable => preview \notin rejected
DestroySendsFreshPreview == lastSent.kind = "destroy" => lastSent.digest \in Digests /\ ~lastSent.stale
NoSendAfterSwitch == lastSent.kind # "none" => lastSent.flow = lastSent.account
=============================================================================
