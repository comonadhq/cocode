--------------------- MODULE IntegrationDeferredDelivery ---------------------

EXTENDS Naturals

VARIABLE state

Access == {"read", "operate"}
Threads == {"first", "second"}
Users == {"draft", "queue"}
Codes == [mode: {"code"}, intended: Access, requested: Access, peer: BOOLEAN, times: 0..2]
Transfer == [mode: {"transfer"}, holders: SUBSET Users, cancelled: BOOLEAN]
Outbox == [mode: {"outbox"}, threads: [Threads -> 0..2]]

Init ==
  \/ state \in [mode: {"code"}, intended: Access, requested: Access, peer: BOOLEAN, times: {0}]
  \/ state = [mode |-> "transfer", holders |-> Users, cancelled |-> FALSE]
  \/ state = [mode |-> "outbox", threads |-> [thread \in Threads |-> 0]]

ConsumePeerCode ==
  /\ state.mode = "code" /\ state.times = 0 /\ state.peer /\ state.requested = state.intended
  /\ state' = [state EXCEPT !.times = @ + 1]

ReleaseTransfer(user) ==
  /\ state.mode = "transfer" /\ user \in state.holders
  /\ state' = [state EXCEPT !.holders = @ \ {user}, !.cancelled = state.holders = {user}]

ClaimThread(thread) ==
  /\ state.mode = "outbox" /\ state.threads[thread] = 0
  /\ state' = [state EXCEPT !.threads[thread] = @ + 1]

ReleaseThread(thread) ==
  /\ state.mode = "outbox" /\ state.threads[thread] = 1
  /\ state' = [state EXCEPT !.threads[thread] = 0]

Next == ConsumePeerCode \/ (\E user \in Users: ReleaseTransfer(user))
        \/ (\E thread \in Threads: ClaimThread(thread) \/ ReleaseThread(thread))
        \/ UNCHANGED state

TypeOK == state \in Codes \cup Transfer \cup Outbox
PeerCodeMatchesPurpose ==
  IF state.mode = "code" THEN state.times > 0 => state.peer /\ state.requested = state.intended /\ state.times = 1
  ELSE TRUE
TransferKeepsLiveHolder ==
  IF state.mode = "transfer" THEN state.cancelled => state.holders = {} ELSE TRUE
OneSendClaimPerThread ==
  IF state.mode = "outbox" THEN \A thread \in Threads: state.threads[thread] <= 1 ELSE TRUE
=============================================================================
