----------------------------- MODULE SharedRoutine -----------------------------
EXTENDS Naturals, FiniteSets

Workers == {"W1", "W2"}
Inputs == {"source@1", "source@2"}
EmptyResults == [w \in Workers |-> 0]
EmptyInputResults == [w \in Workers |-> {}]
VARIABLE state
Init == state = [enabled |-> TRUE, linked |-> TRUE, capturePaused |-> FALSE,
                 eligible |-> {"source@1"}, available |-> {"source@1"}, requests |-> {},
                 ready |-> {"W1"}, claimReady |-> FALSE,
                 owner |-> "none", token |-> 0, claimInputs |-> {}, expired |-> FALSE,
                 claimedWorkers |-> {}, currentVersion |-> 0,
                 resultToken |-> EmptyResults, resultVersion |-> EmptyResults,
                 resultInputs |-> EmptyInputResults, failedInputs |-> EmptyInputResults,
                 runs |-> EmptyResults, rejected |-> [w \in Workers |-> FALSE],
                 finished |-> {}, receipt |-> FALSE, publications |-> 0,
                 attempted |-> {}, successful |-> {}, failed |-> {}, effects |-> {},
                 cancelled |-> {}, acceptedWorker |-> "none", acceptedOwner |-> "none",
                 acceptedToken |-> 0, authorityToken |-> 0,
                 acceptedVersion |-> 0, authorityVersion |-> 0,
                 enabledAtCommit |-> FALSE, linkedAtCommit |-> FALSE, eligibleAtCommit |-> {}]
Request(reason) == reason \notin state.requests
    /\ state' = [state EXCEPT !.requests = @ \cup {reason}]
PauseCapture == ~state.capturePaused /\ state' = [state EXCEPT !.capturePaused = TRUE]
LateCompletion == "source@2" \notin state.available
    /\ state' = [state EXCEPT !.available = @ \cup {"source@2"}, !.eligible = @ \cup {"source@2"}]
ModelChange(worker) == worker \notin state.claimedWorkers /\ ~state.receipt
    /\ state' = [state EXCEPT !.ready = IF worker \in @ THEN @ \ {worker} ELSE @ \cup {worker}]
Claim(worker) == state.enabled /\ state.linked /\ state.requests # {} /\ ~state.receipt
    /\ worker \in state.ready
    /\ state.owner = "none" /\ worker \notin state.claimedWorkers /\ state.eligible # {}
    /\ state' = [state EXCEPT !.owner = worker, !.token = @ + 1,
                  !.claimReady = worker \in state.ready,
                  !.claimedWorkers = @ \cup {worker}, !.claimInputs = state.eligible,
                  !.resultToken[worker] = state.token + 1,
                  !.resultVersion[worker] = state.currentVersion,
                  !.resultInputs[worker] = state.eligible]
ExpireClaim == state.owner # "none" /\ ~state.expired /\ ~state.receipt
    /\ state' = [state EXCEPT !.owner = "none", !.expired = TRUE]
Finish(worker) == state.resultToken[worker] > 0 /\ worker \notin state.finished
    /\ state' = [state EXCEPT !.finished = @ \cup {worker}, !.runs[worker] = @ + 1]
FailInput(worker, input) == state.resultToken[worker] > 0 /\ worker \notin state.finished
    /\ input \in state.resultInputs[worker] /\ input \notin state.failedInputs[worker]
    /\ state' = [state EXCEPT !.failedInputs[worker] = @ \cup {input}]
CorrectMemory == state.currentVersion = 0
    /\ state' = [state EXCEPT !.currentVersion = 1]
DisableRoutine == state.enabled
    /\ state' = [state EXCEPT !.enabled = FALSE,
                  !.cancelled = IF state.receipt THEN @ ELSE state.claimInputs]
RevokeProject == state.linked
    /\ state' = [state EXCEPT !.linked = FALSE,
                  !.cancelled = IF state.receipt THEN @ ELSE state.claimInputs]
DeleteInput(input) == input \in state.eligible
    /\ state' = [state EXCEPT !.eligible = @ \ {input}]
PublishRejected(worker) == worker \in state.finished /\ ~state.receipt /\ ~state.rejected[worker]
    /\ state.owner = worker /\ state.resultToken[worker] = state.token
    /\ state.enabled /\ state.linked
    /\ state' = [state EXCEPT !.rejected[worker] = TRUE,
                  !.failedInputs[worker] = state.resultInputs[worker]]
Publish(worker) == worker \in state.finished /\ ~state.receipt
    /\ state.owner = worker /\ state.resultToken[worker] = state.token
    /\ state.enabled /\ state.linked
    /\ state.resultVersion[worker] = state.currentVersion
    /\ state' = [state EXCEPT !.receipt = TRUE, !.publications = @ + 1,
                  !.attempted = state.resultInputs[worker],
                  !.successful = (state.resultInputs[worker] \ state.failedInputs[worker]) \cap state.eligible,
                  !.failed = state.failedInputs[worker] \cap state.eligible,
                  !.cancelled = state.resultInputs[worker] \ state.eligible,
                  !.effects = (state.resultInputs[worker] \ state.failedInputs[worker]) \cap state.eligible,
                  !.acceptedWorker = worker, !.acceptedOwner = state.owner,
                  !.acceptedToken = state.resultToken[worker], !.authorityToken = state.token,
                  !.acceptedVersion = state.resultVersion[worker], !.authorityVersion = state.currentVersion,
                  !.enabledAtCommit = state.enabled, !.linkedAtCommit = state.linked,
                  !.eligibleAtCommit = state.eligible]
Next == (\E reason \in {"nightly", "manual"}: Request(reason)) \/ PauseCapture \/ LateCompletion
        \/ (\E w \in Workers: ModelChange(w) \/ Claim(w) \/ Finish(w) \/ PublishRejected(w) \/ Publish(w)
             \/ (\E i \in Inputs: FailInput(w, i)))
        \/ ExpireClaim \/ CorrectMemory \/ DisableRoutine \/ RevokeProject
        \/ (\E i \in Inputs: DeleteInput(i)) \/ UNCHANGED state
TypeOK == state.enabled \in BOOLEAN /\ state.linked \in BOOLEAN /\ state.capturePaused \in BOOLEAN
          /\ state.eligible \subseteq Inputs /\ state.available \subseteq Inputs
          /\ state.requests \subseteq {"nightly", "manual"}
          /\ state.ready \subseteq Workers /\ state.claimReady \in BOOLEAN
          /\ state.owner \in Workers \cup {"none"} /\ state.token \in 0..2
          /\ state.claimedWorkers \subseteq Workers /\ state.currentVersion \in 0..1
          /\ state.resultToken \in [Workers -> 0..2] /\ state.resultVersion \in [Workers -> 0..1]
          /\ state.resultInputs \in [Workers -> SUBSET Inputs] /\ state.failedInputs \in [Workers -> SUBSET Inputs]
          /\ state.runs \in [Workers -> 0..2] /\ state.rejected \in [Workers -> BOOLEAN]
          /\ state.finished \subseteq Workers /\ state.publications \in 0..1
          /\ state.claimInputs \subseteq Inputs /\ state.expired \in BOOLEAN /\ state.receipt \in BOOLEAN
          /\ state.attempted \subseteq Inputs /\ state.successful \subseteq Inputs
          /\ state.failed \subseteq Inputs /\ state.effects \subseteq Inputs /\ state.cancelled \subseteq Inputs
          /\ state.acceptedWorker \in Workers \cup {"none"} /\ state.acceptedOwner \in Workers \cup {"none"}
          /\ state.acceptedToken \in 0..2 /\ state.authorityToken \in 0..2
          /\ state.acceptedVersion \in 0..1 /\ state.authorityVersion \in 0..1
          /\ state.enabledAtCommit \in BOOLEAN /\ state.linkedAtCommit \in BOOLEAN
          /\ state.eligibleAtCommit \subseteq Inputs
ClaimFenced == ~state.receipt \/ (state.acceptedWorker = state.acceptedOwner /\ state.acceptedToken = state.authorityToken)
ClaimByReadyWorker == state.owner = "none" \/ state.claimReady
RejectionTerminal == \A w \in Workers: state.rejected[w]
                       => (state.runs[w] = 1 /\ state.failedInputs[w] = state.resultInputs[w])
RejectedPublishesNoEffects == (state.receipt /\ state.acceptedWorker \in Workers
                               /\ state.rejected[state.acceptedWorker]) => state.effects = {}
PublicationAuthority == ~state.receipt \/ (state.enabledAtCommit /\ state.linkedAtCommit
                         /\ state.acceptedVersion = state.authorityVersion /\ state.effects \subseteq state.eligibleAtCommit)
ReceiptAtomic == ~state.receipt \/ (state.effects = state.successful /\ state.attempted = state.successful \cup state.failed \cup state.cancelled
                  /\ state.successful \cap state.failed = {} /\ state.successful \cap state.cancelled = {}
                  /\ state.failed \cap state.cancelled = {})
OneLogicalPublication == state.publications <= 1
CoverageRetained == state.successful \subseteq state.attempted /\ state.attempted \subseteq state.available
=============================================================================
