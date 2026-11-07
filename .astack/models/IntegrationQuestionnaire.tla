------------------------- MODULE IntegrationQuestionnaire -------------------------
EXTENDS Naturals

Requests == {"r1", "r2"}
OptionIds == {"a", "b"}
Labels == {"Keep", "Change"}
Owners == {"o1", "o2"}
OwnerOf == [r \in Requests |-> IF r = "r1" THEN "o1" ELSE "o2"]
PerRequest(value) == [r \in Requests |-> value]

VARIABLE state
Init == \E labels \in [OptionIds -> Labels]:
    state = [labels |-> labels, status |-> PerRequest("pending"), picked |-> PerRequest("none"),
             delivered |-> PerRequest("none"), canceller |-> PerRequest("none")]
Answer(r, pick) == state.status[r] = "pending" /\ pick \in OptionIds
    /\ state' = [state EXCEPT !.status[r] = "answered", !.picked[r] = pick,
                  !.delivered[r] = pick]
Cancel(r, o) == state.status[r] = "pending" /\ OwnerOf[r] = o
    /\ state' = [state EXCEPT !.status[r] = "cancelled", !.canceller[r] = o]
Stutter == UNCHANGED state
Next == (\E r \in Requests, pick \in OptionIds: Answer(r, pick))
        \/ (\E r \in Requests, o \in Owners: Cancel(r, o)) \/ Stutter
TypeOK == state.labels \in [OptionIds -> Labels]
          /\ state.status \in [Requests -> {"pending", "answered", "cancelled"}]
          /\ state.picked \in [Requests -> OptionIds \cup {"none"}]
          /\ state.delivered \in [Requests -> OptionIds \cup {"none"}]
          /\ state.canceller \in [Requests -> Owners \cup {"none"}]
AnswerKeepsOptionIdentity == \A r \in Requests: state.status[r] = "answered" =>
    (state.delivered[r] = state.picked[r] /\ state.delivered[r] \in OptionIds)
OwnerOnlyCancellation == \A r \in Requests: state.status[r] = "cancelled" =>
    state.canceller[r] = OwnerOf[r]
AnswerNeverErased == \A r \in Requests: state.delivered[r] # "none" => state.status[r] = "answered"
CancellationNeverAnswered == \A r \in Requests: state.canceller[r] # "none" =>
    (state.status[r] = "cancelled" /\ state.delivered[r] = "none")
=============================================================================
