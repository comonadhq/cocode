----------------------------- MODULE SharedContext -----------------------------
EXTENDS Naturals

VARIABLES branch, state
Authority == INSTANCE SharedAuthority WITH state <- state
Sync == INSTANCE SharedSync WITH state <- state
Retention == INSTANCE SharedRetention WITH state <- state
Import == INSTANCE SharedImport WITH state <- state
Routine == INSTANCE SharedRoutine WITH state <- state
Plan == INSTANCE SharedPlanBaseline WITH state <- state
Branches == {"authority", "sync", "retention", "import", "routine", "plan"}
vars == <<branch, state>>
Init == branch \in Branches
        /\ CASE branch = "authority" -> Authority!Init
             [] branch = "sync" -> Sync!Init
             [] branch = "retention" -> Retention!Init
             [] branch = "import" -> Import!Init
             [] branch = "plan" -> Plan!Init
             [] OTHER -> Routine!Init
Next == UNCHANGED branch
        /\ CASE branch = "authority" -> Authority!Next
             [] branch = "sync" -> Sync!Next
             [] branch = "retention" -> Retention!Next
             [] branch = "import" -> Import!Next
             [] branch = "plan" -> Plan!Next
             [] OTHER -> Routine!Next
Spec == Init /\ [][Next]_vars
TypeOK == branch \in Branches
          /\ CASE branch = "authority" -> Authority!TypeOK
               [] branch = "sync" -> Sync!TypeOK
               [] branch = "retention" -> Retention!TypeOK
               [] branch = "import" -> Import!TypeOK
               [] branch = "plan" -> Plan!TypeOK
               [] OTHER -> Routine!TypeOK
BindingAuthority == IF branch = "authority" THEN Authority!BindingAuthority ELSE TRUE
IndependentEvidence == IF branch = "authority" THEN Authority!IndependentEvidence ELSE TRUE
CorrectionPriority == IF branch = "authority" THEN Authority!CorrectionPriority ELSE TRUE
CorrectionDispute == IF branch = "authority" THEN Authority!CorrectionDispute ELSE TRUE
UserPlanAuthority == IF branch = "authority" THEN Authority!UserPlanAuthority ELSE TRUE
UserCorrectionAuthority == IF branch = "authority" THEN Authority!UserCorrectionAuthority ELSE TRUE
AuthorshipAuthority == IF branch = "authority" THEN Authority!AuthorshipAuthority ELSE TRUE
PersonalClassification == IF branch = "authority" THEN Authority!PersonalClassification ELSE TRUE
ThreadAudience == IF branch = "authority" THEN Authority!ThreadAudience ELSE TRUE
ReferenceOnlyLog == IF branch = "sync" THEN Sync!ReferenceOnlyLog ELSE TRUE
AtomicFreshView == IF branch = "sync" THEN Sync!AtomicFreshView ELSE TRUE
NoActiveResurrection == IF branch = "sync" THEN Sync!NoActiveResurrection ELSE TRUE
HorizonSnapshot == IF branch = "sync" THEN Sync!HorizonSnapshot ELSE TRUE
RevocationHolds == IF branch = "sync" THEN Sync!RevocationHolds ELSE TRUE
RetentionUntilDelete == IF branch = "retention" THEN Retention!RetentionUntilDelete ELSE TRUE
NoResurrection == IF branch = "retention" THEN Retention!NoResurrection ELSE TRUE
PastSelection == IF branch = "retention" THEN Retention!PastSelection ELSE TRUE
NoRetarget == IF branch = "retention" THEN Retention!NoRetarget ELSE TRUE
SuppressionRebuild == IF branch = "retention" THEN Retention!SuppressionRebuild ELSE TRUE
SupportedCollateral == IF branch = "retention" THEN Retention!SupportedCollateral ELSE TRUE
EchoDeletion == IF branch = "retention" THEN Retention!EchoDeletion ELSE TRUE
EchoSuppression == IF branch = "retention" THEN Retention!EchoSuppression ELSE TRUE
CopiedEvidenceExcluded == IF branch = "retention" THEN Retention!CopiedEvidenceExcluded ELSE TRUE
OnlyReviewedRevision == IF branch = "import" THEN Import!OnlyReviewedRevision ELSE TRUE
ExcludedArtifactsStayOut == IF branch = "import" THEN Import!ExcludedArtifactsStayOut ELSE TRUE
ImportDoesNotApprove == IF branch = "import" THEN Import!ImportDoesNotApprove ELSE TRUE
ImportIdempotence == IF branch = "import" THEN Import!ImportIdempotence ELSE TRUE
DeletedImportStaysDeleted == IF branch = "import" THEN Import!DeletedImportStaysDeleted ELSE TRUE
RoutineClaimsFenced == IF branch = "routine" THEN Routine!ClaimFenced ELSE TRUE
ClaimByReadyWorker == IF branch = "routine" THEN Routine!ClaimByReadyWorker ELSE TRUE
RejectionTerminal == IF branch = "routine" THEN Routine!RejectionTerminal ELSE TRUE
RejectedPublishesNoEffects == IF branch = "routine" THEN Routine!RejectedPublishesNoEffects ELSE TRUE
PublicationAuthority == IF branch = "routine" THEN Routine!PublicationAuthority ELSE TRUE
ReceiptAtomic == IF branch = "routine" THEN Routine!ReceiptAtomic ELSE TRUE
OneLogicalPublication == IF branch = "routine" THEN Routine!OneLogicalPublication ELSE TRUE
CoverageRetained == IF branch = "routine" THEN Routine!CoverageRetained ELSE TRUE
PlanBaselineCurrent == IF branch = "plan" THEN Plan!PlanBaselineCurrent ELSE TRUE
=============================================================================
