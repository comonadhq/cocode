------------------------ MODULE IntegrationRetainedWork ----------------------
EXTENDS Naturals, FiniteSets

Attempts == {"A", "B"}
Sessions == {"original", "replacement"}
Questions == {"pending", "resolved", "cancelled", "expired"}
StartShape == [mode: {"start"}, current: Attempts, target: Attempts,
               stage: {"starting", "running", "settled"}, settledByFailure: BOOLEAN]
HistoryShape == [mode: {"history"}, kept: BOOLEAN, freshCutoff: BOOLEAN,
                 currentSession: Sessions, sourceSession: Sessions, replayed: BOOLEAN]
QuestionShape == [mode: {"question"}, outcome: Questions,
                  draftOwned: BOOLEAN, composerOwned: BOOLEAN, released: BOOLEAN]
Jobs == {"firstA", "secondA", "firstB"}
QueueShape == [mode: {"queue"}, admitted: SUBSET Jobs,
               finished: SUBSET Jobs, lockedA: BOOLEAN]

VARIABLE state

Init ==
  \/ state \in [mode: {"start"}, current: Attempts, target: Attempts,
                stage: {"starting", "running"}, settledByFailure: {FALSE}]
  \/ state \in [mode: {"history"}, kept: BOOLEAN, freshCutoff: BOOLEAN,
                currentSession: Sessions, sourceSession: Sessions, replayed: {FALSE}]
  \/ state \in [mode: {"question"}, outcome: Questions,
                draftOwned: {TRUE}, composerOwned: {FALSE}, released: {FALSE}]
  \/ state \in [mode: {"queue"}, admitted: {{}}, finished: {{}}, lockedA: BOOLEAN]

SettleStartFailure ==
  /\ state.mode = "start"
  /\ state.stage = "starting" /\ state.current = state.target
  /\ state' = [state EXCEPT !.stage = "settled", !.settledByFailure = TRUE]

ReplayRetainedHistory ==
  /\ state.mode = "history"
  /\ state.kept /\ ~state.freshCutoff /\ state.currentSession # state.sourceSession
  /\ state' = [state EXCEPT !.replayed = TRUE]

RestoreQuestionAttachment ==
  /\ state.mode = "question"
  /\ state.draftOwned /\ state.outcome \in {"cancelled", "expired"}
  /\ state' = [state EXCEPT !.composerOwned = TRUE]

PruneQuestionAttachment ==
  /\ state.mode = "question"
  /\ state.draftOwned
  /\ (state.outcome = "resolved" \/ state.composerOwned)
  /\ state' = [state EXCEPT !.draftOwned = FALSE, !.released = ~state.composerOwned]

AdmitKeyedJob(job) ==
  /\ state.mode = "queue"
  /\ job \notin state.admitted
  /\ Cardinality(state.admitted \ state.finished) < 2
  /\ (job = "secondA" => "firstA" \in state.admitted)
  /\ state' = [state EXCEPT !.admitted = @ \cup {job}]

FinishKeyedJob(job) ==
  /\ state.mode = "queue"
  /\ job \in state.admitted \ state.finished
  /\ (job # "firstB" => ~state.lockedA)
  /\ (job = "secondA" => "firstA" \in state.finished)
  /\ state' = [state EXCEPT !.finished = @ \cup {job}]

Next == SettleStartFailure \/ ReplayRetainedHistory \/ RestoreQuestionAttachment
        \/ PruneQuestionAttachment
        \/ (\E job \in Jobs: AdmitKeyedJob(job) \/ FinishKeyedJob(job))
        \/ UNCHANGED state
TypeOK == state \in StartShape \cup HistoryShape \cup QuestionShape \cup QueueShape
StartFailureMatchesAttempt ==
  IF state.mode = "start" THEN state.settledByFailure => state.current = state.target ELSE TRUE
ReplayFillsMissingKeptHistory ==
  IF state.mode = "history" THEN
    state.replayed => state.kept /\ ~state.freshCutoff /\ state.currentSession # state.sourceSession
  ELSE TRUE
UnansweredAttachmentRetained ==
  IF state.mode = "question" THEN
    state.outcome \in {"cancelled", "expired"}
      => (state.draftOwned \/ state.composerOwned) /\ ~state.released
  ELSE TRUE
KeyedWorkBoundedAndOrdered ==
  IF state.mode = "queue" THEN
    /\ Cardinality(state.admitted \ state.finished) <= 2
    /\ ("secondA" \in state.finished => "firstA" \in state.finished)
  ELSE TRUE
=============================================================================
