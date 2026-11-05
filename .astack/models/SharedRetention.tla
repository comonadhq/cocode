----------------------------- MODULE SharedRetention -----------------------------
EXTENDS Naturals, FiniteSets

BaseUnits == {"old", "later", "reimport-old"}
Copies == {"copy1", "copy2"}
Units == BaseUnits \cup Copies
Parent(u) == IF u = "copy1" THEN "old" ELSE "copy1"
CopyStep(units) == units \cup {u \in Copies: Parent(u) \in units}
KnownCopies(units) == CopyStep(CopyStep(units))
Memories == {"M1", "M2"}
VARIABLE state
Eligible(u) == u \in state.archive /\ u \notin state.suppressed /\ u \notin state.deleted /\ u \notin Copies
M1Supported == Eligible("old")
M2Supported == Eligible("old") \/ Eligible("later")
Derived == (IF M1Supported THEN {"M1"} ELSE {}) \cup (IF M2Supported THEN {"M2"} ELSE {})
Init == state = [linked |-> TRUE, capture |-> TRUE, linkGeneration |-> 1,
                 observed |-> {"old"}, newEligible |-> {}, selected |-> {},
                 queuedGeneration |-> [u \in Units |-> 0],
                 archiveGeneration |-> [u \in Units |-> 0],
                 archive |-> {}, uploaded |-> {}, deleted |-> {}, suppressed |-> {},
                 memories |-> {}, previewAffected |-> {}, collateralOutcome |-> "none"]
PauseCapture == state.capture /\ state' = [state EXCEPT !.capture = FALSE]
ResumeCapture == ~state.capture /\ state' = [state EXCEPT !.capture = TRUE]
Unlink == state.linked /\ state' = [state EXCEPT !.linked = FALSE]
ReplaceLink == state.linked /\ state.linkGeneration = 1
    /\ state' = [state EXCEPT !.linkGeneration = 2]
ObserveLater == "later" \notin state.observed
    /\ state' = [state EXCEPT !.observed = @ \cup {"later"},
                  !.newEligible = IF state.linked /\ state.capture THEN {"later"} ELSE {},
                  !.queuedGeneration["later"] = IF state.linked /\ state.capture THEN state.linkGeneration ELSE 0]
SelectPast == "old" \notin state.selected /\ state.linked
    /\ state' = [state EXCEPT !.selected = @ \cup {"old"}, !.queuedGeneration["old"] = state.linkGeneration]
SelectNewImportGeneration == "old" \in state.deleted /\ "reimport-old" \notin state.selected /\ state.linked
    /\ state' = [state EXCEPT !.selected = @ \cup {"reimport-old"},
                  !.observed = @ \cup {"reimport-old"}, !.queuedGeneration["reimport-old"] = state.linkGeneration]
Upload(u) == state.linked /\ u \in state.observed /\ u \notin state.archive /\ u \notin state.deleted
    /\ u \in state.newEligible \cup state.selected
    /\ state.queuedGeneration[u] = state.linkGeneration
    /\ state' = [state EXCEPT !.archive = @ \cup {u}, !.uploaded = @ \cup {u},
                  !.archiveGeneration[u] = state.queuedGeneration[u]]
Rebuild == state' = [state EXCEPT !.memories = Derived]
CaptureEcho(u) == u \in Copies /\ state.linked /\ state.capture /\ Parent(u) \in state.archive
    /\ u \notin state.archive /\ u \notin state.deleted
    /\ state' = [state EXCEPT !.archive = @ \cup {u}, !.uploaded = @ \cup {u},
                  !.observed = @ \cup {u}, !.queuedGeneration[u] = state.linkGeneration,
                  !.archiveGeneration[u] = state.linkGeneration,
                  !.suppressed = IF Parent(u) \in state.suppressed THEN @ \cup {u} ELSE @]
ForgetM1 == "M1" \in state.memories /\ "old" \notin state.suppressed
    /\ state' = [state EXCEPT !.suppressed = @ \cup KnownCopies({"old"}),
                  !.previewAffected = IF "M2" \in state.memories THEN {"M2"} ELSE {},
                  !.collateralOutcome = IF Eligible("later") THEN "retained" ELSE "held",
                  !.memories = IF Eligible("later") THEN {"M2"} ELSE {}]
UndoSuppression == "old" \in state.suppressed /\ "old" \in state.archive
    /\ state' = [state EXCEPT !.suppressed = @ \ KnownCopies({"old"})]
DeleteOld == "old" \notin state.deleted
    /\ state' = [state EXCEPT !.deleted = @ \cup KnownCopies({"old"}), !.archive = @ \ KnownCopies({"old"}),
                  !.memories = IF Eligible("later") THEN {"M2"} ELSE {}]
Next == PauseCapture \/ ResumeCapture \/ Unlink \/ ReplaceLink \/ ObserveLater \/ SelectPast
        \/ SelectNewImportGeneration \/ (\E u \in BaseUnits: Upload(u)) \/ Rebuild
        \/ (\E u \in Copies: CaptureEcho(u))
        \/ ForgetM1 \/ UndoSuppression \/ DeleteOld \/ UNCHANGED state
TypeOK == state.linked \in BOOLEAN /\ state.capture \in BOOLEAN /\ state.linkGeneration \in 1..2
          /\ state.observed \subseteq Units /\ state.newEligible \subseteq {"later"}
          /\ state.selected \subseteq Units /\ state.archive \subseteq Units /\ state.uploaded \subseteq Units
          /\ state.deleted \subseteq KnownCopies({"old"}) /\ state.suppressed \subseteq KnownCopies({"old"})
          /\ state.memories \subseteq Memories /\ state.previewAffected \subseteq {"M2"}
          /\ state.queuedGeneration \in [Units -> 0..2] /\ state.archiveGeneration \in [Units -> 0..2]
          /\ state.collateralOutcome \in {"none", "held", "retained"}
RetentionUntilDelete == state.archive = state.uploaded \ state.deleted
NoResurrection == state.archive \cap state.deleted = {}
PastSelection == "old" \notin state.archive \/ "old" \in state.selected
NoRetarget == \A u \in state.archive: state.archiveGeneration[u] = state.queuedGeneration[u]
SuppressionRebuild == "old" \notin state.suppressed \cup state.deleted \/ "M1" \notin state.memories
SupportedCollateral == state.collateralOutcome # "retained" \/ "M2" \in state.memories
EchoDeletion == "old" \notin state.deleted \/ state.archive \cap KnownCopies({"old"}) = {}
EchoSuppression == "old" \notin state.suppressed \/ (state.archive \cap KnownCopies({"old"})) \subseteq state.suppressed
CopiedEvidenceExcluded == \A u \in Copies: ~Eligible(u)
=============================================================================
