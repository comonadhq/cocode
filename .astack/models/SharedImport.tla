------------------------------ MODULE SharedImport ------------------------------
EXTENDS Naturals

Cases == {"memory", "plan", "project-reference", "authentication", "configuration",
          "escaped-path", "unreadable", "unstable", "malformed", "unsupported"}
Allowed(c) == c \in {"memory", "plan", "project-reference"}
VARIABLE state
Init == \E c \in Cases, p \in {"snapshot", "revalidate"}:
    state = [inputCase |-> c, policy |-> p, phase |-> "discovered", rootGranted |-> TRUE,
             currentRoot |-> "R1", targetGeneration |-> 1, currentRevision |-> 0,
             previewRoot |-> "none", previewTarget |-> 0, previewRevision |-> 2,
             selectedRevision |-> 2, uploadedRevision |-> 2, publications |-> 0,
             deleted |-> FALSE, acceptedPlan |-> FALSE, acceptedBy |-> "none",
             proposalAvailable |-> FALSE, receiptEffects |-> 0, receiptRevision |-> 2,
             response |-> "none", replayCount |-> 0, outcome |-> "none"]
Preview == state.phase = "discovered" /\ state.rootGranted /\ Allowed(state.inputCase)
    /\ state.currentRoot = "R1"
    /\ state' = [state EXCEPT !.phase = "preview", !.previewRoot = state.currentRoot,
                  !.previewTarget = state.targetGeneration, !.previewRevision = state.currentRevision]
RefusePreview == state.phase = "discovered"
    /\ (~state.rootGranted \/ ~Allowed(state.inputCase) \/ state.currentRoot # "R1")
    /\ state' = [state EXCEPT !.phase = "denied", !.outcome = "explicit-unavailable"]
SelectReviewed == state.phase = "preview" /\ state.rootGranted
    /\ state' = [state EXCEPT !.phase = "selected", !.selectedRevision = state.previewRevision]
MutateBytes == state.currentRevision = 0 /\ state' = [state EXCEPT !.currentRevision = 1]
SwapResolvedPath == state.currentRoot = "R1" /\ state' = [state EXCEPT !.currentRoot = "R2"]
ChangeTarget == state.targetGeneration = 1 /\ state' = [state EXCEPT !.targetGeneration = 2]
RevokeRoot == state.rootGranted /\ state' = [state EXCEPT !.rootGranted = FALSE]
ConfirmSnapshot == state.phase = "selected" /\ state.rootGranted /\ ~state.deleted
    /\ state.policy = "snapshot" /\ state.targetGeneration = state.previewTarget
    /\ state' = [state EXCEPT !.phase = "published", !.uploadedRevision = state.selectedRevision,
                  !.publications = @ + 1, !.outcome = "evidence-only",
                  !.proposalAvailable = state.inputCase = "plan",
                  !.receiptEffects = 1, !.receiptRevision = state.selectedRevision, !.response = "sent"]
ConfirmRevalidated == state.phase = "selected" /\ state.rootGranted /\ ~state.deleted
    /\ state.policy = "revalidate" /\ state.targetGeneration = state.previewTarget
    /\ state.currentRoot = state.previewRoot /\ state.currentRevision = state.selectedRevision
    /\ state' = [state EXCEPT !.phase = "published", !.uploadedRevision = state.currentRevision,
                  !.publications = @ + 1, !.outcome = "evidence-only",
                  !.proposalAvailable = state.inputCase = "plan",
                  !.receiptEffects = 1, !.receiptRevision = state.currentRevision, !.response = "sent"]
RequireNewPreview == state.phase = "selected"
    /\ (~state.rootGranted \/ state.deleted \/ state.targetGeneration # state.previewTarget
         \/ (state.policy = "revalidate" /\ (state.currentRoot # state.previewRoot \/ state.currentRevision # state.selectedRevision)))
    /\ state' = [state EXCEPT !.phase = "denied", !.outcome = "new-preview-required"]
DeletePublished == state.phase = "published" /\ ~state.deleted
    /\ state' = [state EXCEPT !.deleted = TRUE, !.uploadedRevision = 2,
                  !.proposalAvailable = FALSE, !.outcome = "deleted"]
UserAcceptPlan == state.phase = "published" /\ state.proposalAvailable /\ ~state.deleted /\ ~state.acceptedPlan
    /\ state' = [state EXCEPT !.acceptedPlan = TRUE, !.acceptedBy = "user"]
LoseResponse == state.phase = "published" /\ state.response = "sent"
    /\ state' = [state EXCEPT !.response = "lost"]
ReplayReceipt == state.phase = "published" /\ state.response = "lost" /\ state.replayCount = 0
    /\ state' = [state EXCEPT !.response = "replayed", !.replayCount = @ + 1]
Next == Preview \/ RefusePreview \/ SelectReviewed \/ MutateBytes \/ SwapResolvedPath \/ ChangeTarget
        \/ RevokeRoot \/ ConfirmSnapshot \/ ConfirmRevalidated \/ RequireNewPreview \/ DeletePublished
        \/ UserAcceptPlan \/ LoseResponse \/ ReplayReceipt \/ UNCHANGED state
TypeOK == state.inputCase \in Cases /\ state.policy \in {"snapshot", "revalidate"}
          /\ state.phase \in {"discovered", "preview", "selected", "published", "denied"}
          /\ state.currentRevision \in 0..1 /\ state.previewRevision \in 0..2
          /\ state.selectedRevision \in 0..2 /\ state.uploadedRevision \in 0..2
          /\ state.publications \in 0..2 /\ state.targetGeneration \in 1..2
          /\ state.previewTarget \in 0..2 /\ state.currentRoot \in {"R1", "R2"}
          /\ state.previewRoot \in {"none", "R1", "R2"}
          /\ state.rootGranted \in BOOLEAN /\ state.deleted \in BOOLEAN /\ state.acceptedPlan \in BOOLEAN
          /\ state.acceptedBy \in {"none", "user", "import"} /\ state.proposalAvailable \in BOOLEAN
          /\ state.receiptEffects \in 0..1 /\ state.receiptRevision \in 0..2
          /\ state.response \in {"none", "sent", "lost", "replayed"} /\ state.replayCount \in 0..1
          /\ state.outcome \in {"none", "explicit-unavailable", "evidence-only", "new-preview-required", "deleted"}
OnlyReviewedRevision == state.uploadedRevision = 2 \/ state.uploadedRevision = state.selectedRevision
ExcludedArtifactsStayOut == state.publications = 0 \/ Allowed(state.inputCase)
ImportDoesNotApprove == ~state.acceptedPlan \/ state.acceptedBy = "user"
ImportIdempotence == state.publications = state.receiptEffects /\ state.receiptEffects <= 1
DeletedImportStaysDeleted == ~state.deleted \/ state.uploadedRevision = 2
=============================================================================
