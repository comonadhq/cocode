---------------------- MODULE IntegrationPromptAndRecovery ----------------------

VARIABLE state

Formats == {"array", "nestedArray", "other"}
Legacy == [mode: {"legacy"}, input: Formats, restored: Formats]
Outcomes == {"pending", "interrupted", "failed"}
Runtime == [mode: {"runtime"}, stopped: BOOLEAN, pastLimit: BOOLEAN, outcome: Outcomes]
Answer == [mode: {"answer"}, sameEnvironment: BOOLEAN, hasAnnotation: BOOLEAN,
           sent: BOOLEAN, includesAnnotation: BOOLEAN]
Markup == [mode: {"markup"}, sharedAnchors: BOOLEAN, ruleAfterParagraph: BOOLEAN,
           splitScalar: BOOLEAN, rendered: BOOLEAN, streamedBlocks: BOOLEAN,
           blankLine: BOOLEAN, wholeScalar: BOOLEAN]

Init ==
  \/ \E format \in Formats:
        state = [mode |-> "legacy", input |-> format, restored |-> format]
  \/ state \in [mode: {"runtime"}, stopped: BOOLEAN, pastLimit: BOOLEAN, outcome: {"pending"}]
  \/ state \in [mode: {"answer"}, sameEnvironment: BOOLEAN, hasAnnotation: BOOLEAN,
                sent: {FALSE}, includesAnnotation: {FALSE}]
  \/ state \in [mode: {"markup"}, sharedAnchors: BOOLEAN, ruleAfterParagraph: BOOLEAN,
                splitScalar: BOOLEAN, rendered: {FALSE}, streamedBlocks: {FALSE},
                blankLine: {FALSE}, wholeScalar: {FALSE}]

RepairLegacyOptions ==
  /\ state.mode = "legacy"
  /\ state' = [state EXCEPT !.restored = IF state.input = "nestedArray" THEN "array" ELSE state.input]

SettleRetryDeadline ==
  /\ state.mode = "runtime" /\ state.pastLimit /\ state.outcome = "pending"
  /\ state' = [state EXCEPT !.outcome = IF state.stopped THEN "interrupted" ELSE "failed"]

SendScopedAnswer ==
  /\ state.mode = "answer" /\ state.sameEnvironment
  /\ state' = [state EXCEPT !.sent = TRUE, !.includesAnnotation = state.hasAnnotation]

RenderMarkup ==
  /\ state.mode = "markup"
  /\ state' = [state EXCEPT !.rendered = TRUE, !.streamedBlocks = ~state.sharedAnchors,
               !.blankLine = state.ruleAfterParagraph, !.wholeScalar = TRUE]

Next == RepairLegacyOptions \/ SettleRetryDeadline \/ SendScopedAnswer \/ RenderMarkup \/ UNCHANGED state
TypeOK == state \in Legacy \cup Runtime \cup Answer \cup Markup

RepairKeepsOtherOptions ==
  IF state.mode = "legacy" THEN state.input # "nestedArray" => state.restored = state.input ELSE TRUE
RetryDeadlineRespectsStop ==
  IF state.mode = "runtime" THEN state.stopped => state.outcome # "failed" ELSE TRUE
AnswerRetainsScopeAndAnnotation ==
  IF state.mode = "answer" THEN state.sent => state.sameEnvironment /\ state.includesAnnotation = state.hasAnnotation
  ELSE TRUE
MarkupKeepsItsBoundaries ==
  IF state.mode = "markup" THEN
    state.rendered => (~state.sharedAnchors \/ ~state.streamedBlocks)
      /\ (~state.ruleAfterParagraph \/ state.blankLine) /\ state.wholeScalar
  ELSE TRUE
=============================================================================
