----------------------------- MODULE SharedAuthority -----------------------------
EXTENDS Naturals, FiniteSets

Cases == {"valid", "other-account-also-linked", "wrong-account", "wrong-project", "wrong-work", "missing-binding",
          "ambiguous-binding", "revoked-binding", "stale-link", "runtime", "mixed-origin",
          "unselected-past", "echo", "suppressed", "deleted", "guest-only", "webhook-only",
          "agent-only", "subagent-only", "external-only", "import-derived", "personal-owner",
          "personal-project-claim", "uncertain", "correction-guess", "correction-evidence",
          "agent-approval", "stale-approval", "owner-approval", "owner-approval-offline", "owner-correction-update", "model-plan-approval",
          "self-report", "observed-progress", "oauth-retrieval", "peer-retrieval",
          "exposed-default", "exposed-opt-in", "thread-retrieval"}

Input(c) ==
    [account |-> IF c = "wrong-account" THEN "B" ELSE "A",
     boundAccount |-> IF c \in {"missing-binding", "ambiguous-binding", "owner-approval-offline"} THEN "none" ELSE "A",
     activeAccounts |-> IF c \in {"ambiguous-binding", "other-account-also-linked"} THEN {"A", "B"}
                       ELSE IF c \in {"revoked-binding", "owner-approval-offline"} THEN {} ELSE {"A"},
     userAccount |-> "A",
     project |-> IF c = "wrong-project" THEN "Q" ELSE "P",
     work |-> IF c = "wrong-work" THEN "other" ELSE "selected",
     linked |-> c # "stale-link",
     selected |-> c # "unselected-past",
     origin |-> IF c = "runtime" THEN "runtime" ELSE IF c = "mixed-origin" THEN "unknown" ELSE "work",
     echo |-> c = "echo", suppressed |-> c = "suppressed", deleted |-> c = "deleted",
     author |-> CASE c = "guest-only" -> "guest"
                  [] c = "webhook-only" -> "webhook"
                  [] c = "agent-only" -> "agent"
                  [] c = "subagent-only" -> "subagent"
                  [] c = "external-only" -> "external"
                  [] c = "import-derived" -> "derived"
                  [] c = "self-report" -> "agent"
                  [] c = "observed-progress" -> "observed-check"
                  [] OTHER -> "owner",
     personal |-> c \in {"personal-owner", "personal-project-claim"},
     generalPreference |-> c = "personal-owner",
     uncertain |-> c = "uncertain",
     correction |-> c \in {"correction-guess", "correction-evidence", "owner-correction-update"},
     contraryEvidence |-> c = "correction-evidence",
     operation |-> IF c \in {"agent-approval", "stale-approval", "owner-approval", "owner-approval-offline"} THEN "approve"
                   ELSE IF c = "owner-correction-update" THEN "correct"
                   ELSE IF c = "model-plan-approval" THEN "propose-plan"
                   ELSE IF c \in {"self-report", "observed-progress"} THEN "progress"
                   ELSE IF c \in {"oauth-retrieval", "peer-retrieval", "exposed-default", "exposed-opt-in", "thread-retrieval"} THEN "retrieve"
                   ELSE "memory",
     trustedUser |-> c \in {"stale-approval", "owner-approval", "owner-approval-offline", "owner-correction-update"},
     exactProposal |-> c # "stale-approval",
     audience |-> IF c = "oauth-retrieval" THEN "oauth" ELSE IF c = "peer-retrieval" THEN "peer" ELSE "thread",
     exposed |-> c \in {"exposed-default", "exposed-opt-in"},
     exposureOptIn |-> c = "exposed-opt-in"]

ScopeOK(x) == x.account = "A" /\ x.project = "P"
              /\ IF x.operation \in {"approve", "correct"}
                    THEN x.trustedUser /\ x.userAccount = "A"
                    ELSE x.boundAccount = "A" /\ x.boundAccount \in x.activeAccounts
                         /\ x.work = "selected" /\ x.linked
Independent(x) == x.selected /\ x.origin = "work" /\ ~x.echo /\ ~x.suppressed /\ ~x.deleted
AutomaticAuthor(x) == x.author \in {"owner", "observed-check"}
Decide(x) ==
    CASE ~ScopeOK(x) -> "reject"
      [] x.operation = "retrieve" -> IF x.audience = "thread" /\ (~x.exposed \/ x.exposureOptIn)
                                       THEN "available" ELSE "unavailable"
      [] x.origin = "runtime" \/ ~x.selected \/ x.echo \/ x.suppressed \/ x.deleted -> "reject"
      [] x.origin = "unknown" -> "review"
      [] x.operation = "approve" -> IF x.trustedUser /\ x.exactProposal THEN "accepted-plan" ELSE "reject"
      [] x.operation = "correct" -> "corrected-memory"
      [] x.operation = "propose-plan" -> "proposal"
      [] x.correction /\ x.contraryEvidence -> "review-preserve-correction"
      [] x.correction -> "preserve-correction"
      [] x.uncertain -> "review"
      [] x.personal /\ ~(x.author = "owner" /\ x.generalPreference) -> "review"
      [] x.operation = "progress" /\ x.author = "agent" -> "unverified-progress"
      [] ~AutomaticAuthor(x) -> "review"
      [] x.operation = "progress" -> "verified-progress"
      [] OTHER -> "publish"

Results == {"none", "reject", "review", "available", "unavailable", "accepted-plan", "corrected-memory", "proposal",
            "review-preserve-correction", "preserve-correction", "unverified-progress", "verified-progress", "publish"}
VARIABLE state
Init == \E c \in Cases: state = [inputCase |-> c, phase |-> "pending", result |-> "none"]
Evaluate == state.phase = "pending"
            /\ state' = [state EXCEPT !.phase = "done", !.result = Decide(Input(state.inputCase))]
Next == Evaluate \/ UNCHANGED state
TypeOK == state.inputCase \in Cases /\ state.phase \in {"pending", "done"} /\ state.result \in Results
BindingAuthority == state.result \notin {"publish", "verified-progress", "accepted-plan", "corrected-memory", "available"} \/ ScopeOK(Input(state.inputCase))
IndependentEvidence == state.result \notin {"publish", "verified-progress"} \/ Independent(Input(state.inputCase))
CorrectionPriority == state.inputCase # "correction-guess" \/ state.phase # "done" \/ state.result = "preserve-correction"
CorrectionDispute == state.inputCase # "correction-evidence" \/ state.phase # "done" \/ state.result = "review-preserve-correction"
UserPlanAuthority == state.result # "accepted-plan" \/ (Input(state.inputCase).trustedUser /\ Input(state.inputCase).exactProposal)
UserCorrectionAuthority == state.result # "corrected-memory" \/ Input(state.inputCase).trustedUser
AuthorshipAuthority == state.result \notin {"publish", "verified-progress"} \/ AutomaticAuthor(Input(state.inputCase))
PersonalClassification == state.result # "publish" \/ ~Input(state.inputCase).personal \/ Input(state.inputCase).generalPreference
ThreadAudience == state.result # "available" \/ (Input(state.inputCase).audience = "thread" /\ (~Input(state.inputCase).exposed \/ Input(state.inputCase).exposureOptIn))
=============================================================================
