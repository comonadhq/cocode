------------------------- MODULE SharedContextPage -------------------------
EXTENDS Integers

CONSTANTS MaxSession, MaxRevision

VARIABLES onPage, hash, session, step, stepSession, preview, confirmable,
          revision, call, rejected, lastSent, open, backdrop,
          view, pendingFocus, staleFocusApplied

vars == <<onPage, hash, session, step, stepSession, preview, confirmable,
          revision, call, rejected, lastSent, open, backdrop,
          view, pendingFocus, staleFocusApplied>>

FlowVars == <<step, stepSession, preview, confirmable, open, backdrop>>
ViewVars == <<view, pendingFocus, staleFocusApplied>>

NoHash == "none"
SharedContextHash == "shared-context"
Hashes == {NoHash, SharedContextHash}
Views == {"overview", "sources", "devices"}
NoStep == "none"
Steps == {NoStep, "form", "review"}
NoDigest == -1
Digests == 0..MaxRevision
Sessions == 1..MaxSession

Settled == [kind |-> "none", session |-> 1, digest |-> NoDigest, live |-> FALSE]
NoSend == [kind |-> "none", flow |-> 1, account |-> 1, digest |-> NoDigest, stale |-> FALSE]
NoFocus == [kind |-> "none", view |-> "overview", session |-> 1]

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
        /\ view = "overview"
        /\ pendingFocus = NoFocus
        /\ staleFocusApplied = FALSE

Enter(h) == /\ ~onPage
            /\ onPage' = TRUE
            /\ hash' = h
            /\ step' = NoStep
            /\ stepSession' = session
            /\ preview' = NoDigest
            /\ confirmable' = FALSE
            /\ open' = FALSE
            /\ backdrop' = FALSE
            /\ view' = "overview"
            /\ UNCHANGED <<session, revision, call, rejected, lastSent,
                           pendingFocus, staleFocusApplied>>

FollowHash == /\ onPage
              /\ hash' = SharedContextHash
              /\ UNCHANGED <<onPage, session, revision, call, rejected, lastSent, FlowVars, ViewVars>>

ClearHash == /\ onPage
             /\ hash = SharedContextHash
             /\ hash' = NoHash
             /\ UNCHANGED <<onPage, session, revision, call, rejected, lastSent, FlowVars, ViewVars>>

Leave == /\ onPage
         /\ onPage' = FALSE
         /\ hash' = NoHash
         /\ step' = NoStep
         /\ preview' = NoDigest
         /\ confirmable' = FALSE
         /\ open' = FALSE
         /\ backdrop' = FALSE
         /\ view' = "overview"
         /\ pendingFocus' = NoFocus
         /\ call' = [call EXCEPT !.live = FALSE]
         /\ UNCHANGED <<session, stepSession, revision, rejected, lastSent, staleFocusApplied>>

SwitchView(v) == /\ onPage
                 /\ view' = v
                 /\ UNCHANGED <<onPage, hash, session, revision, call, rejected, lastSent,
                                FlowVars, pendingFocus, staleFocusApplied>>

RequestFocus(v) == /\ pendingFocus' = [kind |-> "focus", view |-> v, session |-> session]
                   /\ UNCHANGED <<onPage, hash, session, revision, call, rejected, lastSent,
                                  FlowVars, view, staleFocusApplied>>

CancelFocus == /\ pendingFocus.kind = "focus"
               /\ pendingFocus' = NoFocus
               /\ UNCHANGED <<onPage, hash, session, revision, call, rejected, lastSent,
                              FlowVars, view, staleFocusApplied>>

ConsumeFocus == /\ onPage
                /\ pendingFocus.kind = "focus"
                /\ pendingFocus' = NoFocus
                /\ IF pendingFocus.session = session
                   THEN /\ view' = pendingFocus.view
                        /\ staleFocusApplied' = (staleFocusApplied \/ pendingFocus.session # session)
                   ELSE /\ view' = view
                        /\ staleFocusApplied' = staleFocusApplied
                /\ UNCHANGED <<onPage, hash, session, revision, call, rejected, lastSent, FlowVars>>

OpenForm == /\ onPage
            /\ step = NoStep
            /\ Idle
            /\ step' = "form"
            /\ stepSession' = session
            /\ open' = TRUE
            /\ backdrop' = TRUE
            /\ UNCHANGED <<onPage, hash, session, preview, confirmable, revision, call,
                           rejected, lastSent, ViewVars>>

RequestPreview == /\ onPage
                  /\ step = NoStep
                  /\ Idle
                  /\ call' = [kind |-> "preview", session |-> session, digest |-> NoDigest,
                              live |-> TRUE]
                  /\ UNCHANGED <<onPage, hash, session, revision, rejected, lastSent, FlowVars, ViewVars>>

PreviewArrives == /\ call.kind = "preview"
                  /\ Current
                  /\ call' = Settled
                  /\ step' = "review"
                  /\ stepSession' = call.session
                  /\ preview' = revision
                  /\ confirmable' = TRUE
                  /\ open' = TRUE
                  /\ backdrop' = TRUE
                  /\ UNCHANGED <<onPage, hash, session, revision, rejected, lastSent, ViewVars>>

Confirm == /\ step = "review"
           /\ confirmable
           /\ Idle
           /\ stepSession = session
           /\ call' = [kind |-> "save", session |-> stepSession, digest |-> preview, live |-> TRUE]
           /\ lastSent' = [kind |-> "destroy", flow |-> stepSession, account |-> session,
                           digest |-> preview, stale |-> preview \in rejected]
           /\ UNCHANGED <<onPage, hash, session, revision, rejected, FlowVars, ViewVars>>

Submit == /\ step = "form"
          /\ Idle
          /\ stepSession = session
          /\ call' = [kind |-> "save", session |-> stepSession, digest |-> NoDigest, live |-> TRUE]
          /\ lastSent' = [kind |-> "save", flow |-> stepSession, account |-> session,
                          digest |-> NoDigest, stale |-> FALSE]
          /\ UNCHANGED <<onPage, hash, session, revision, rejected, FlowVars, ViewVars>>

SaveApplied == /\ call.kind = "save"
               /\ Current
               /\ call.digest \in {NoDigest, revision}
               /\ call' = Settled
               /\ step' = NoStep
               /\ preview' = NoDigest
               /\ confirmable' = FALSE
               /\ open' = FALSE
               /\ backdrop' = FALSE
               /\ UNCHANGED <<onPage, hash, session, stepSession, revision, rejected, lastSent, ViewVars>>

SaveStale == /\ call.kind = "save"
             /\ Current
             /\ call.digest \notin {NoDigest, revision}
             /\ call' = Settled
             /\ rejected' = rejected \cup {call.digest}
             /\ confirmable' = FALSE
             /\ UNCHANGED <<onPage, hash, session, step, stepSession, preview, revision,
                            lastSent, open, backdrop, ViewVars>>

CallEnds == /\ call.kind # "none"
            /\ call' = Settled
            /\ UNCHANGED <<onPage, hash, session, revision, rejected, lastSent, FlowVars, ViewVars>>

Close == /\ step # NoStep
         /\ ~Pending
         /\ step' = NoStep
         /\ preview' = NoDigest
         /\ confirmable' = FALSE
         /\ open' = FALSE
         /\ backdrop' = FALSE
         /\ UNCHANGED <<onPage, hash, session, stepSession, revision, call, rejected, lastSent, ViewVars>>

ChangeArchive == /\ revision < MaxRevision
                 /\ revision' = revision + 1
                 /\ UNCHANGED <<onPage, hash, session, call, rejected, lastSent, FlowVars, ViewVars>>

SwitchSession == /\ session < MaxSession
                 /\ session' = session + 1
                 /\ step' = NoStep
                 /\ stepSession' = session + 1
                 /\ preview' = NoDigest
                 /\ confirmable' = FALSE
                 /\ open' = FALSE
                 /\ backdrop' = FALSE
                 /\ view' = "overview"
                 /\ UNCHANGED <<onPage, hash, revision, call, rejected, lastSent,
                                pendingFocus, staleFocusApplied>>

Next == \/ \E h \in Hashes : Enter(h)
        \/ FollowHash
        \/ ClearHash
        \/ Leave
        \/ \E v \in Views : SwitchView(v)
        \/ \E v \in Views : RequestFocus(v)
        \/ CancelFocus
        \/ ConsumeFocus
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
          /\ view \in Views
          /\ pendingFocus \in [kind : {"none", "focus"}, view : Views, session : Sessions]
          /\ staleFocusApplied \in BOOLEAN

BackdropOnlyWithStep == backdrop => step # NoStep
StepOwnsOpenState == open = (step # NoStep)
StepInCurrentSession == step # NoStep => stepSession = session
FreshPreviewOnly == /\ preview # NoDigest => step = "review"
                    /\ confirmable => preview \notin rejected
DestroySendsFreshPreview == lastSent.kind = "destroy" => lastSent.digest \in Digests /\ ~lastSent.stale
NoSendAfterSwitch == lastSent.kind # "none" => lastSent.flow = lastSent.account
ViewNeverInUrl == hash \in Hashes
OffPageViewReset == ~onPage => view = "overview"
NoStaleFocusMove == ~staleFocusApplied
=============================================================================
