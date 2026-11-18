---------------------------- MODULE UpstreamIntegration ----------------------------
EXTENDS Naturals

VARIABLES branch, state
Authority == INSTANCE SharedAuthority WITH state <- state
Sync == INSTANCE SharedSync WITH state <- state
Retention == INSTANCE SharedRetention WITH state <- state
Import == INSTANCE SharedImport WITH state <- state
Routine == INSTANCE SharedRoutine WITH state <- state
Plan == INSTANCE SharedPlanBaseline WITH state <- state
Migrations == INSTANCE IntegrationMigrations WITH state <- state
Commit == INSTANCE IntegrationCommit WITH state <- state
Capture == INSTANCE IntegrationCapture WITH state <- state
Questionnaire == INSTANCE IntegrationQuestionnaire WITH state <- state
Selection == INSTANCE IntegrationSelection WITH state <- state
Context == INSTANCE IntegrationContext WITH state <- state
Devices == INSTANCE IntegrationDeviceDiscovery WITH state <- state
ToolSchema == INSTANCE IntegrationToolSchema WITH state <- state
PrSize == INSTANCE IntegrationPrSize WITH state <- state
McpApproval == INSTANCE IntegrationMcpApproval WITH state <- state
McpHandoff == INSTANCE IntegrationMcpHandoff WITH state <- state
Notebook == INSTANCE IntegrationNotebookReserve WITH state <- state
Dpop == INSTANCE IntegrationDpop WITH state <- state
IssueBinding == INSTANCE IntegrationIssueBinding WITH state <- state
Credentials == INSTANCE IntegrationCredentialDestination WITH state <- state
Recovery == INSTANCE IntegrationRuntimeRecovery WITH state <- state
Boundaries == INSTANCE IntegrationDeferredBoundaries WITH state <- state
Retained == INSTANCE IntegrationRetainedWork WITH state <- state
Products == INSTANCE IntegrationDeferredProducts WITH state <- state
DeferredReads == INSTANCE IntegrationDeferredReads WITH state <- state
DeferredDelivery == INSTANCE IntegrationDeferredDelivery WITH state <- state
PromptAndRecovery == INSTANCE IntegrationPromptAndRecovery WITH state <- state
DeferredServices == INSTANCE IntegrationDeferredServices WITH state <- state
DeferredClientWork == INSTANCE IntegrationDeferredClientWork WITH state <- state
DeferredRuntime == INSTANCE IntegrationDeferredRuntime WITH state <- state
NightlySupplement == INSTANCE IntegrationNightlySupplement WITH state <- state
DeferredQuality == INSTANCE IntegrationDeferredQuality WITH state <- state
Compatibility == INSTANCE IntegrationCompatibility WITH state <- state
SelectedFollowup == INSTANCE IntegrationSelectedFollowup WITH state <- state
ViewerBoundaries == INSTANCE IntegrationViewerBoundaries WITH state <- state
ScopedRoutes == INSTANCE IntegrationScopedRoutes WITH state <- state
NativeUse == INSTANCE IntegrationNativeUse WITH state <- state
ThreadControls == INSTANCE IntegrationThreadControls WITH state <- state
OwnedOperations == INSTANCE IntegrationOwnedOperations WITH state <- state
PlatformOperations == INSTANCE IntegrationPlatformOperations WITH state <- state
Branches == {"authority", "sync", "retention", "import", "routine", "plan",
             "migrations", "commit", "capture", "questionnaire", "selection", "context", "devices", "toolSchema", "prSize", "mcpApproval", "mcpHandoff", "notebook", "dpop", "issueBinding", "credentials", "recovery", "boundaries", "retained", "products", "deferredReads", "deferredDelivery", "promptAndRecovery", "deferredServices", "deferredClientWork", "deferredRuntime", "nightlySupplement", "deferredQuality", "compatibility", "selectedFollowup", "viewerBoundaries", "scopedRoutes", "nativeUse", "threadControls", "ownedOperations", "platformOperations"}
vars == <<branch, state>>
Init == branch \in Branches
        /\ CASE branch = "authority" -> Authority!Init
             [] branch = "sync" -> Sync!Init
             [] branch = "retention" -> Retention!Init
             [] branch = "import" -> Import!Init
             [] branch = "plan" -> Plan!Init
             [] branch = "migrations" -> Migrations!Init
             [] branch = "commit" -> Commit!Init
             [] branch = "capture" -> Capture!Init
             [] branch = "questionnaire" -> Questionnaire!Init
             [] branch = "selection" -> Selection!Init
             [] branch = "context" -> Context!Init
             [] branch = "devices" -> Devices!Init
             [] branch = "toolSchema" -> ToolSchema!Init
             [] branch = "prSize" -> PrSize!Init
             [] branch = "mcpApproval" -> McpApproval!Init
             [] branch = "mcpHandoff" -> McpHandoff!Init
             [] branch = "notebook" -> Notebook!Init
             [] branch = "dpop" -> Dpop!Init
             [] branch = "issueBinding" -> IssueBinding!Init
             [] branch = "credentials" -> Credentials!Init
             [] branch = "recovery" -> Recovery!Init
             [] branch = "boundaries" -> Boundaries!Init
             [] branch = "retained" -> Retained!Init
             [] branch = "products" -> Products!Init
             [] branch = "deferredReads" -> DeferredReads!Init
             [] branch = "deferredDelivery" -> DeferredDelivery!Init
             [] branch = "promptAndRecovery" -> PromptAndRecovery!Init
             [] branch = "deferredServices" -> DeferredServices!Init
             [] branch = "deferredClientWork" -> DeferredClientWork!Init
             [] branch = "deferredRuntime" -> DeferredRuntime!Init
             [] branch = "nightlySupplement" -> NightlySupplement!Init
             [] branch = "deferredQuality" -> DeferredQuality!Init
             [] branch = "compatibility" -> Compatibility!Init
             [] branch = "selectedFollowup" -> SelectedFollowup!Init
             [] branch = "viewerBoundaries" -> ViewerBoundaries!Init
             [] branch = "scopedRoutes" -> ScopedRoutes!Init
             [] branch = "nativeUse" -> NativeUse!Init
             [] branch = "threadControls" -> ThreadControls!Init
             [] branch = "ownedOperations" -> OwnedOperations!Init
             [] branch = "platformOperations" -> PlatformOperations!Init
             [] OTHER -> Routine!Init
Next == UNCHANGED branch
        /\ CASE branch = "authority" -> Authority!Next
             [] branch = "sync" -> Sync!Next
             [] branch = "retention" -> Retention!Next
             [] branch = "import" -> Import!Next
             [] branch = "plan" -> Plan!Next
             [] branch = "migrations" -> Migrations!Next
             [] branch = "commit" -> Commit!Next
             [] branch = "capture" -> Capture!Next
             [] branch = "questionnaire" -> Questionnaire!Next
             [] branch = "selection" -> Selection!Next
             [] branch = "context" -> Context!Next
             [] branch = "devices" -> Devices!Next
             [] branch = "toolSchema" -> ToolSchema!Next
             [] branch = "prSize" -> PrSize!Next
             [] branch = "mcpApproval" -> McpApproval!Next
             [] branch = "mcpHandoff" -> McpHandoff!Next
             [] branch = "notebook" -> Notebook!Next
             [] branch = "dpop" -> Dpop!Next
             [] branch = "issueBinding" -> IssueBinding!Next
             [] branch = "credentials" -> Credentials!Next
             [] branch = "recovery" -> Recovery!Next
             [] branch = "boundaries" -> Boundaries!Next
             [] branch = "retained" -> Retained!Next
             [] branch = "products" -> Products!Next
             [] branch = "deferredReads" -> DeferredReads!Next
             [] branch = "deferredDelivery" -> DeferredDelivery!Next
             [] branch = "promptAndRecovery" -> PromptAndRecovery!Next
             [] branch = "deferredServices" -> DeferredServices!Next
             [] branch = "deferredClientWork" -> DeferredClientWork!Next
             [] branch = "deferredRuntime" -> DeferredRuntime!Next
             [] branch = "nightlySupplement" -> NightlySupplement!Next
             [] branch = "deferredQuality" -> DeferredQuality!Next
             [] branch = "compatibility" -> Compatibility!Next
             [] branch = "selectedFollowup" -> SelectedFollowup!Next
             [] branch = "viewerBoundaries" -> ViewerBoundaries!Next
             [] branch = "scopedRoutes" -> ScopedRoutes!Next
             [] branch = "nativeUse" -> NativeUse!Next
             [] branch = "threadControls" -> ThreadControls!Next
             [] branch = "ownedOperations" -> OwnedOperations!Next
             [] branch = "platformOperations" -> PlatformOperations!Next
             [] OTHER -> Routine!Next
Spec == Init /\ [][Next]_vars
TypeOK == branch \in Branches
          /\ CASE branch = "authority" -> Authority!TypeOK
               [] branch = "sync" -> Sync!TypeOK
               [] branch = "retention" -> Retention!TypeOK
               [] branch = "import" -> Import!TypeOK
               [] branch = "plan" -> Plan!TypeOK
               [] branch = "migrations" -> Migrations!TypeOK
               [] branch = "commit" -> Commit!TypeOK
               [] branch = "capture" -> Capture!TypeOK
               [] branch = "questionnaire" -> Questionnaire!TypeOK
               [] branch = "selection" -> Selection!TypeOK
               [] branch = "context" -> Context!TypeOK
               [] branch = "devices" -> Devices!TypeOK
               [] branch = "toolSchema" -> ToolSchema!TypeOK
               [] branch = "prSize" -> PrSize!TypeOK
             [] branch = "mcpApproval" -> McpApproval!TypeOK
             [] branch = "mcpHandoff" -> McpHandoff!TypeOK
             [] branch = "notebook" -> Notebook!TypeOK
             [] branch = "dpop" -> Dpop!TypeOK
             [] branch = "issueBinding" -> IssueBinding!TypeOK
               [] branch = "credentials" -> Credentials!TypeOK
               [] branch = "recovery" -> Recovery!TypeOK
               [] branch = "boundaries" -> Boundaries!TypeOK
               [] branch = "retained" -> Retained!TypeOK
               [] branch = "products" -> Products!TypeOK
               [] branch = "deferredReads" -> DeferredReads!TypeOK
               [] branch = "deferredDelivery" -> DeferredDelivery!TypeOK
               [] branch = "promptAndRecovery" -> PromptAndRecovery!TypeOK
               [] branch = "deferredServices" -> DeferredServices!TypeOK
               [] branch = "deferredClientWork" -> DeferredClientWork!TypeOK
               [] branch = "deferredRuntime" -> DeferredRuntime!TypeOK
               [] branch = "nightlySupplement" -> NightlySupplement!TypeOK
               [] branch = "deferredQuality" -> DeferredQuality!TypeOK
               [] branch = "compatibility" -> Compatibility!TypeOK
               [] branch = "selectedFollowup" -> SelectedFollowup!TypeOK
               [] branch = "viewerBoundaries" -> ViewerBoundaries!TypeOK
               [] branch = "scopedRoutes" -> ScopedRoutes!TypeOK
               [] branch = "nativeUse" -> NativeUse!TypeOK
               [] branch = "threadControls" -> ThreadControls!TypeOK
               [] branch = "ownedOperations" -> OwnedOperations!TypeOK
               [] branch = "platformOperations" -> PlatformOperations!TypeOK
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
InstalledIdentitiesStable == IF branch = "migrations" THEN Migrations!InstalledIdentitiesStable ELSE TRUE
UpstreamAfterInstalled == IF branch = "migrations" THEN Migrations!UpstreamAfterInstalled ELSE TRUE
HeadersCommitWithEvents == IF branch = "commit" THEN Commit!HeadersCommitWithEvents ELSE TRUE
EffectsCommitWithEvents == IF branch = "commit" THEN Commit!EffectsCommitWithEvents ELSE TRUE
EventsCommitWithBatch == IF branch = "commit" THEN Commit!EventsCommitWithBatch ELSE TRUE
ReceiptMatchesCommit == IF branch = "commit" THEN Commit!ReceiptMatchesCommit ELSE TRUE
CommandCommitsOnce == IF branch = "commit" THEN Commit!CommandCommitsOnce ELSE TRUE
ReceiptOwnerStable == IF branch = "commit" THEN Commit!ReceiptOwnerStable ELSE TRUE
ReplyMatchesReceiptOwner == IF branch = "commit" THEN Commit!ReplyMatchesReceiptOwner ELSE TRUE
PublishAfterCommit == IF branch = "commit" THEN Commit!PublishAfterCommit ELSE TRUE
LogOrdered == IF branch = "capture" THEN Capture!LogOrdered ELSE TRUE
CapturedSourceUntruncated == IF branch = "capture" THEN Capture!CapturedSourceUntruncated ELSE TRUE
AnswerKeepsOptionIdentity == IF branch = "questionnaire" THEN Questionnaire!AnswerKeepsOptionIdentity ELSE TRUE
OwnerOnlyCancellation == IF branch = "questionnaire" THEN Questionnaire!OwnerOnlyCancellation ELSE TRUE
AnswerNeverErased == IF branch = "questionnaire" THEN Questionnaire!AnswerNeverErased ELSE TRUE
CancellationNeverAnswered == IF branch = "questionnaire" THEN Questionnaire!CancellationNeverAnswered ELSE TRUE
ExclusionsStayOut == IF branch = "selection" THEN Selection!ExclusionsStayOut ELSE TRUE
ReleasePeersCompatible == IF branch = "selection" THEN Selection!ReleasePeersCompatible ELSE TRUE
FreshTranscriptExcluded == IF branch = "context" THEN Context!FreshTranscriptExcluded ELSE TRUE
EligibleSharedContextRetained == IF branch = "context" THEN Context!EligibleSharedContextRetained ELSE TRUE
AvailableIosListed == IF branch = "devices" THEN Devices!AvailableIosListed ELSE TRUE
HubEntriesRetained == IF branch = "devices" THEN Devices!HubEntriesRetained ELSE TRUE
OnlyAvailablePlatformsListed == IF branch = "devices" THEN Devices!OnlyAvailablePlatformsListed ELSE TRUE
DiscoveryFailurePreservesCatalog == IF branch = "devices" THEN Devices!DiscoveryFailurePreservesCatalog ELSE TRUE
SchemaNullPreserved == IF branch = "toolSchema" THEN ToolSchema!SchemaNullPreserved ELSE TRUE
SchemaValuesPreserved == IF branch = "toolSchema" THEN ToolSchema!SchemaValuesPreserved ELSE TRUE
SchemaRequiredPreserved == IF branch = "toolSchema" THEN ToolSchema!SchemaRequiredPreserved ELSE TRUE
SizePrefixExact == IF branch = "prSize" THEN PrSize!SizePrefixExact ELSE TRUE
SizeCountsComplete == IF branch = "prSize" THEN PrSize!SizeCountsComplete ELSE TRUE
FailedSizeHasNoLabel == IF branch = "prSize" THEN PrSize!FailedSizeHasNoLabel ELSE TRUE
SizeLabelExact == IF branch = "prSize" THEN PrSize!SizeLabelExact ELSE TRUE
CopiedBeforeOpen == IF branch = "mcpHandoff" THEN McpHandoff!CopiedBeforeOpen ELSE TRUE
HandoffEnvironmentStable == IF branch = "mcpHandoff" THEN McpHandoff!HandoffEnvironmentStable ELSE TRUE
FailedCopyDoesNotOpen == IF branch = "mcpHandoff" THEN McpHandoff!FailedCopyDoesNotOpen ELSE TRUE
HostedOnlyManaged == IF branch = "mcpApproval" THEN McpApproval!HostedOnlyManaged ELSE TRUE
ApprovalScopeCeiling == IF branch = "mcpApproval" THEN McpApproval!ApprovalScopeCeiling ELSE TRUE
ApprovalSessionBound == IF branch = "mcpApproval" THEN McpApproval!ApprovalSessionBound ELSE TRUE
ApprovalNeedsChoice == IF branch = "mcpApproval" THEN McpApproval!ApprovalNeedsChoice ELSE TRUE
NotebookPendingReserve == IF branch = "notebook" THEN Notebook!NotebookPendingReserve ELSE TRUE
NotebookMeasuredNaturalHeight == IF branch = "notebook" THEN Notebook!NotebookMeasuredNaturalHeight ELSE TRUE
CredentialExchangeNoWrite == IF branch = "dpop" THEN Dpop!CredentialExchangeNoWrite ELSE TRUE
ProtectedAccessConsumesProof == IF branch = "dpop" THEN Dpop!ProtectedAccessConsumesProof ELSE TRUE
IssueWriteMatchesScope == IF branch = "issueBinding" THEN IssueBinding!IssueWriteMatchesScope ELSE TRUE
ThreadUnlinkUsesStoredIdentity == IF branch = "issueBinding" THEN IssueBinding!ThreadUnlinkUsesStoredIdentity ELSE TRUE
SavedCredentialStaysAtDestination ==
  IF branch = "credentials" THEN Credentials!SavedCredentialStaysAtDestination ELSE TRUE
NamedCredentialRequiresProvider ==
  IF branch = "credentials" THEN Credentials!NamedCredentialRequiresProvider ELSE TRUE
ProjectionRowsRetained ==
  IF branch = "recovery" THEN Recovery!ProjectionRowsRetained ELSE TRUE
QueuedInputReadsExact ==
  IF branch = "recovery" THEN Recovery!QueuedInputReadsExact ELSE TRUE
LauncherRequiresPreflight ==
  IF branch = "recovery" THEN Recovery!LauncherRequiresPreflight ELSE TRUE
UninstallRequiresSpawn == IF branch = "recovery" THEN Recovery!UninstallRequiresSpawn ELSE TRUE
OriginAdmittedBeforeEffects == IF branch = "boundaries" THEN Boundaries!OriginAdmittedBeforeEffects ELSE TRUE
RetryMatchesAuthority == IF branch = "boundaries" THEN Boundaries!RetryMatchesAuthority ELSE TRUE
ApprovalStaysAnswerable == IF branch = "boundaries" THEN Boundaries!ApprovalStaysAnswerable ELSE TRUE
WorkspaceSettingsMatchPolicy == IF branch = "boundaries" THEN Boundaries!WorkspaceSettingsMatchPolicy ELSE TRUE
StoppedResponseBelongsToCaller == IF branch = "boundaries" THEN Boundaries!StoppedResponseBelongsToCaller ELSE TRUE
SettlementOwnsExecutedWork == IF branch = "boundaries" THEN Boundaries!SettlementOwnsExecutedWork ELSE TRUE
StartFailureMatchesAttempt == IF branch = "retained" THEN Retained!StartFailureMatchesAttempt ELSE TRUE
ReplayFillsMissingKeptHistory == IF branch = "retained" THEN Retained!ReplayFillsMissingKeptHistory ELSE TRUE
UnansweredAttachmentRetained == IF branch = "retained" THEN Retained!UnansweredAttachmentRetained ELSE TRUE
KeyedWorkBoundedAndOrdered == IF branch = "retained" THEN Retained!KeyedWorkBoundedAndOrdered ELSE TRUE
PatchMatchesBoundedRevision == IF branch = "products" THEN Products!PatchMatchesBoundedRevision ELSE TRUE
StoppedPromptReplayNeedsRefusal == IF branch = "products" THEN Products!StoppedPromptReplayNeedsRefusal ELSE TRUE
UnknownResumeStaysNative == IF branch = "products" THEN Products!UnknownResumeStaysNative ELSE TRUE
CarriedFileHasRefusedOwner == IF branch = "products" THEN Products!CarriedFileHasRefusedOwner ELSE TRUE
StockThemeIsExplicit == IF branch = "products" THEN Products!StockThemeIsExplicit ELSE TRUE
LiveOrReservedAttachmentExists == IF branch = "products" THEN Products!LiveOrReservedAttachmentExists ELSE TRUE
CursorResumeHasEvidence == IF branch = "products" THEN Products!CursorResumeHasEvidence ELSE TRUE
ShownWallpaperMatchesIdentity == IF branch = "products" THEN Products!ShownWallpaperMatchesIdentity ELSE TRUE
TextRoutingKeepsToolPolicy == IF branch = "products" THEN Products!TextRoutingKeepsToolPolicy ELSE TRUE
InstalledVersionKeepsPublisher == IF branch = "products" THEN Products!InstalledVersionKeepsPublisher ELSE TRUE
ImportCertifiesRetainedHistory == IF branch = "deferredReads" THEN DeferredReads!ImportCertifiesRetainedHistory ELSE TRUE
PublishedTitleFollowsNavigation == IF branch = "deferredReads" THEN DeferredReads!PublishedTitleFollowsNavigation ELSE TRUE
BoundedReadKeepsMatchingItems == IF branch = "deferredReads" THEN DeferredReads!BoundedReadKeepsMatchingItems ELSE TRUE
SkippedUntrackedScanHasEvidence == IF branch = "deferredReads" THEN DeferredReads!SkippedUntrackedScanHasEvidence ELSE TRUE
ProviderRouteMatchesSettings == IF branch = "deferredReads" THEN DeferredReads!ProviderRouteMatchesSettings ELSE TRUE
PeerCodeMatchesPurpose == IF branch = "deferredDelivery" THEN DeferredDelivery!PeerCodeMatchesPurpose ELSE TRUE
TransferKeepsLiveHolder == IF branch = "deferredDelivery" THEN DeferredDelivery!TransferKeepsLiveHolder ELSE TRUE
OneSendClaimPerThread == IF branch = "deferredDelivery" THEN DeferredDelivery!OneSendClaimPerThread ELSE TRUE
RepairKeepsOtherOptions == IF branch = "promptAndRecovery" THEN PromptAndRecovery!RepairKeepsOtherOptions ELSE TRUE
RetryDeadlineRespectsStop == IF branch = "promptAndRecovery" THEN PromptAndRecovery!RetryDeadlineRespectsStop ELSE TRUE
AnswerRetainsScopeAndAnnotation == IF branch = "promptAndRecovery" THEN PromptAndRecovery!AnswerRetainsScopeAndAnnotation ELSE TRUE
MarkupKeepsItsBoundaries == IF branch = "promptAndRecovery" THEN PromptAndRecovery!MarkupKeepsItsBoundaries ELSE TRUE
CompactionRequiresConversation == IF branch = "deferredReads" THEN DeferredReads!CompactionRequiresConversation ELSE TRUE
DiscoveryRetainsCallerScope == IF branch = "deferredServices" THEN DeferredServices!DiscoveryRetainsCallerScope ELSE TRUE
ToolSchemaKeepsValidation == IF branch = "deferredServices" THEN DeferredServices!ToolSchemaKeepsValidation ELSE TRUE
McpProtectsReservedProject == IF branch = "deferredServices" THEN DeferredServices!McpProtectsReservedProject ELSE TRUE
TaskViewsProtectWebhook == IF branch = "deferredServices" THEN DeferredServices!TaskViewsProtectWebhook ELSE TRUE
RedirectsAreRegisteredAndBounded == IF branch = "deferredServices" THEN DeferredServices!RedirectsAreRegisteredAndBounded ELSE TRUE
CapturesUseAuthorizedCompleteFrame == IF branch = "deferredServices" THEN DeferredServices!CapturesUseAuthorizedCompleteFrame ELSE TRUE
SdkSelectsExecutableRoot == IF branch = "deferredServices" THEN DeferredServices!SdkSelectsExecutableRoot ELSE TRUE
ListPagesKeepPositiveBounds == IF branch = "deferredServices" THEN DeferredServices!ListPagesKeepPositiveBounds ELSE TRUE
SkillRepliesMatchWorkspaceAndRevision == IF branch = "deferredServices" THEN DeferredServices!SkillRepliesMatchWorkspaceAndRevision ELSE TRUE
TitleUsesCurrentLiveThread == IF branch = "deferredServices" THEN DeferredServices!TitleUsesCurrentLiveThread ELSE TRUE
RecoveryPreservesOwnedCheckout == IF branch = "deferredServices" THEN DeferredServices!RecoveryPreservesOwnedCheckout ELSE TRUE
RunChangesUseCurrentOwner == IF branch = "deferredClientWork" THEN DeferredClientWork!RunChangesUseCurrentOwner ELSE TRUE
WaitUsesOwnActionableWork == IF branch = "deferredClientWork" THEN DeferredClientWork!WaitUsesOwnActionableWork ELSE TRUE
RestoreRequiresChildCheckpoint == IF branch = "deferredClientWork" THEN DeferredClientWork!RestoreRequiresChildCheckpoint ELSE TRUE
FailedPrEditKeepsHostAnswer == IF branch = "deferredClientWork" THEN DeferredClientWork!FailedPrEditKeepsHostAnswer ELSE TRUE
ForwardRetainsEnvironment == IF branch = "deferredClientWork" THEN DeferredClientWork!ForwardRetainsEnvironment ELSE TRUE
BrowserClosesAfterUnloadOrLimit == IF branch = "deferredClientWork" THEN DeferredClientWork!BrowserClosesAfterUnloadOrLimit ELSE TRUE
ViewerReopensAfterNativeClose == IF branch = "deferredClientWork" THEN DeferredClientWork!ViewerReopensAfterNativeClose ELSE TRUE
UsageCountsEachRecordOnce == IF branch = "deferredClientWork" THEN DeferredClientWork!UsageCountsEachRecordOnce ELSE TRUE
DraftKeepsSupportedChoice == IF branch = "deferredClientWork" THEN DeferredClientWork!DraftKeepsSupportedChoice ELSE TRUE
FilesChooseMatchingWorktree == IF branch = "deferredClientWork" THEN DeferredClientWork!FilesChooseMatchingWorktree ELSE TRUE
OneTimeRemovalFollowsCompletion == IF branch = "deferredClientWork" THEN DeferredClientWork!OneTimeRemovalFollowsCompletion ELSE TRUE
PiKeepsVerifiedSession == IF branch = "deferredClientWork" THEN DeferredClientWork!PiKeepsVerifiedSession ELSE TRUE
SparseSubmoduleNeedsCommittedIdentity == IF branch = "deferredClientWork" THEN DeferredClientWork!SparseSubmoduleNeedsCommittedIdentity ELSE TRUE
LinuxPackageUsesStrongRequirements == IF branch = "deferredClientWork" THEN DeferredClientWork!LinuxPackageUsesStrongRequirements ELSE TRUE
LaunchChecksStayOffCaller == IF branch = "deferredRuntime" THEN DeferredRuntime!LaunchChecksStayOffCaller ELSE TRUE
WindowsLaunchOwnsNativePipes == IF branch = "deferredRuntime" THEN DeferredRuntime!WindowsLaunchOwnsNativePipes ELSE TRUE
ReleaseUsesPlannedVerifiedArchive == IF branch = "deferredRuntime" THEN DeferredRuntime!ReleaseUsesPlannedVerifiedArchive ELSE TRUE
ElicitationRequiresCurrentOwner == IF branch = "deferredRuntime" THEN DeferredRuntime!ElicitationRequiresCurrentOwner ELSE TRUE
UnknownSteerNeverRetries == IF branch = "deferredRuntime" THEN DeferredRuntime!UnknownSteerNeverRetries ELSE TRUE
GrokTerminalFollowsForeground == IF branch = "deferredRuntime" THEN DeferredRuntime!GrokTerminalFollowsForeground ELSE TRUE
ExplicitWaitTracksOwnedShell == IF branch = "deferredRuntime" THEN DeferredRuntime!ExplicitWaitTracksOwnedShell ELSE TRUE
MonitorLineDoesNotWakeOwner == IF branch = "deferredRuntime" THEN DeferredRuntime!MonitorLineDoesNotWakeOwner ELSE TRUE
ReusedBlobHasCurrentEvidence == IF branch = "deferredRuntime" THEN DeferredRuntime!ReusedBlobHasCurrentEvidence ELSE TRUE
LiteralOutputPreservesSource == IF branch = "deferredRuntime" THEN DeferredRuntime!LiteralOutputPreservesSource ELSE TRUE
OverwriteCoversWholeWideCell == IF branch = "deferredRuntime" THEN DeferredRuntime!OverwriteCoversWholeWideCell ELSE TRUE
NotificationReadyUsesAcceptedToken == IF branch = "deferredRuntime" THEN DeferredRuntime!NotificationReadyUsesAcceptedToken ELSE TRUE
IdleSweepUsesBoundAndCurrentOwner == IF branch = "deferredRuntime" THEN DeferredRuntime!IdleSweepUsesBoundAndCurrentOwner ELSE TRUE
RecoveredRelayKeepsOwner == IF branch = "nightlySupplement" THEN NightlySupplement!RecoveredRelayKeepsOwner ELSE TRUE
SshKeepsNewerLiveOwner == IF branch = "nightlySupplement" THEN NightlySupplement!SshKeepsNewerLiveOwner ELSE TRUE
IssueReadsUseBoundDestination == IF branch = "nightlySupplement" THEN NightlySupplement!IssueReadsUseBoundDestination ELSE TRUE
IssuePageKeepsNewestMatches == IF branch = "nightlySupplement" THEN NightlySupplement!IssuePageKeepsNewestMatches ELSE TRUE
LaunchKeepsRequestedPlacement == IF branch = "nightlySupplement" THEN NightlySupplement!LaunchKeepsRequestedPlacement ELSE TRUE
DetailedGitTotalsAreCurrent == IF branch = "nightlySupplement" THEN NightlySupplement!DetailedGitTotalsAreCurrent ELSE TRUE
DelegateReturnsAcceptedHandle == IF branch = "nightlySupplement" THEN NightlySupplement!DelegateReturnsAcceptedHandle ELSE TRUE
PairingKeepsIdentityAndGrant == IF branch = "nightlySupplement" THEN NightlySupplement!PairingKeepsIdentityAndGrant ELSE TRUE
ShutdownEscalatesOwnedChild == IF branch = "nightlySupplement" THEN NightlySupplement!ShutdownEscalatesOwnedChild ELSE TRUE
BackupKeepsUnmigratedRecords == IF branch = "nightlySupplement" THEN NightlySupplement!BackupKeepsUnmigratedRecords ELSE TRUE
CliHintsKeepSelectedHome == IF branch = "nightlySupplement" THEN NightlySupplement!CliHintsKeepSelectedHome ELSE TRUE
IssuePanelUsesItsOwnShortcut == IF branch = "nightlySupplement" THEN NightlySupplement!IssuePanelUsesItsOwnShortcut ELSE TRUE
SdkSelectionUsesValidRoot == IF branch = "nightlySupplement" THEN NightlySupplement!SdkSelectionUsesValidRoot ELSE TRUE
PreviewRectTracksVisiblePage == IF branch = "nightlySupplement" THEN NightlySupplement!PreviewRectTracksVisiblePage ELSE TRUE
WslAccessAlwaysRefreshes == IF branch = "nightlySupplement" THEN NightlySupplement!WslAccessAlwaysRefreshes ELSE TRUE
VisibleMessageUsesSuccess == IF branch = "nightlySupplement" THEN NightlySupplement!VisibleMessageUsesSuccess ELSE TRUE
ReaderScansNewDataOnly == IF branch = "nightlySupplement" THEN NightlySupplement!ReaderScansNewDataOnly ELSE TRUE
EmittedContentUsesAdmittedInput == IF branch = "nightlySupplement" THEN NightlySupplement!EmittedContentUsesAdmittedInput ELSE TRUE
ClosedThreadClearsOwnedLink == IF branch = "nightlySupplement" THEN NightlySupplement!ClosedThreadClearsOwnedLink ELSE TRUE
PaintStaysInWindow == IF branch = "deferredQuality" THEN DeferredQuality!PaintStaysInWindow ELSE TRUE
HistoryUsesVerifiedSource == IF branch = "deferredQuality" THEN DeferredQuality!HistoryUsesVerifiedSource ELSE TRUE
OtherWorkspaceSearchCanFinish == IF branch = "deferredQuality" THEN DeferredQuality!OtherWorkspaceSearchCanFinish ELSE TRUE
ServiceNeedsFreeDiskAndOwner == IF branch = "deferredQuality" THEN DeferredQuality!ServiceNeedsFreeDiskAndOwner ELSE TRUE
BackendUsesEnabledChoice == IF branch = "deferredQuality" THEN DeferredQuality!BackendUsesEnabledChoice ELSE TRUE
RouteCleanupUsesAcquiredOwner == IF branch = "deferredQuality" THEN DeferredQuality!RouteCleanupUsesAcquiredOwner ELSE TRUE
GuestCopyRespectsAdmission == IF branch = "deferredQuality" THEN DeferredQuality!GuestCopyRespectsAdmission ELSE TRUE
CompactChoiceUsesOrdinaryComposer == IF branch = "deferredQuality" THEN DeferredQuality!CompactChoiceUsesOrdinaryComposer ELSE TRUE
PreviewCopyUsesRetainedOffsets == IF branch = "deferredQuality" THEN DeferredQuality!PreviewCopyUsesRetainedOffsets ELSE TRUE
DiffFoldUsesBlockIdentity == IF branch = "deferredQuality" THEN DeferredQuality!DiffFoldUsesBlockIdentity ELSE TRUE
LauncherKeepsExecutableAndSlot == IF branch = "compatibility" THEN Compatibility!LauncherKeepsExecutableAndSlot ELSE TRUE
PathObservationFollowsPublication == IF branch = "compatibility" THEN Compatibility!PathObservationFollowsPublication ELSE TRUE
OnlyRoutineToastsAreOmitted == IF branch = "compatibility" THEN Compatibility!OnlyRoutineToastsAreOmitted ELSE TRUE
ThreadPresentationKeepsScope == IF branch = "compatibility" THEN Compatibility!ThreadPresentationKeepsScope ELSE TRUE
ListActionsRespectClaim == IF branch = "compatibility" THEN Compatibility!ListActionsRespectClaim ELSE TRUE
SelectionTraitsMatchModel == IF branch = "compatibility" THEN Compatibility!SelectionTraitsMatchModel ELSE TRUE
UploadsKeepDraftAndMedia == IF branch = "compatibility" THEN Compatibility!UploadsKeepDraftAndMedia ELSE TRUE
ComposerKeepsListAndProse == IF branch = "compatibility" THEN Compatibility!ComposerKeepsListAndProse ELSE TRUE
IssueReturnsOneVerifiedRead == IF branch = "compatibility" THEN Compatibility!IssueReturnsOneVerifiedRead ELSE TRUE
UsageKeepsKnownIdentity == IF branch = "compatibility" THEN Compatibility!UsageKeepsKnownIdentity ELSE TRUE
GeneratedNameRetainsWord == IF branch = "selectedFollowup" THEN SelectedFollowup!GeneratedNameRetainsWord ELSE TRUE
ReactionUsesSupportedComment == IF branch = "selectedFollowup" THEN SelectedFollowup!ReactionUsesSupportedComment ELSE TRUE
RetentionDropsOnlyExpiredFiniteHistory == IF branch = "selectedFollowup" THEN SelectedFollowup!RetentionDropsOnlyExpiredFiniteHistory ELSE TRUE
ComposerFollowsStableClearance == IF branch = "selectedFollowup" THEN SelectedFollowup!ComposerFollowsStableClearance ELSE TRUE
MediaRetainsScopedSize == IF branch = "selectedFollowup" THEN SelectedFollowup!MediaRetainsScopedSize ELSE TRUE
LocaleRequiresExactCatalog == IF branch = "selectedFollowup" THEN SelectedFollowup!LocaleRequiresExactCatalog ELSE TRUE
DiffPathKeepsPlatformIdentity == IF branch = "selectedFollowup" THEN SelectedFollowup!DiffPathKeepsPlatformIdentity ELSE TRUE
EscapeClosesActiveAccount == IF branch = "selectedFollowup" THEN SelectedFollowup!EscapeClosesActiveAccount ELSE TRUE
StartupRespectsReadinessAndExit == IF branch = "selectedFollowup" THEN SelectedFollowup!StartupRespectsReadinessAndExit ELSE TRUE
AllUsesNoViewer == IF branch = "selectedFollowup" THEN SelectedFollowup!AllUsesNoViewer ELSE TRUE
ThreadStatusFollowsDispatchAndConnection == IF branch = "selectedFollowup" THEN SelectedFollowup!ThreadStatusFollowsDispatchAndConnection ELSE TRUE
WorktreeUsesAdmittedRunBeforeReply == IF branch = "selectedFollowup" THEN SelectedFollowup!WorktreeUsesAdmittedRunBeforeReply ELSE TRUE
ManagedFindRevealsMatches == IF branch = "viewerBoundaries" THEN ViewerBoundaries!ManagedFindRevealsMatches ELSE TRUE
EditorInputKeepsItsReceiver == IF branch = "viewerBoundaries" THEN ViewerBoundaries!EditorInputKeepsItsReceiver ELSE TRUE
CatalogRequiresParsedSource == IF branch = "viewerBoundaries" THEN ViewerBoundaries!CatalogRequiresParsedSource ELSE TRUE
DelegateKeepsObjectContract == IF branch = "viewerBoundaries" THEN ViewerBoundaries!DelegateKeepsObjectContract ELSE TRUE
ActivityReadsOnlyForLiveDevice == IF branch = "viewerBoundaries" THEN ViewerBoundaries!ActivityReadsOnlyForLiveDevice ELSE TRUE
PairingOriginIsShareable == IF branch = "scopedRoutes" THEN ScopedRoutes!PairingOriginIsShareable ELSE TRUE
OnlyFailedScopeBeginsRead == IF branch = "scopedRoutes" THEN ScopedRoutes!OnlyFailedScopeBeginsRead ELSE TRUE
TitleUsesDrawnText == IF branch = "scopedRoutes" THEN ScopedRoutes!TitleUsesDrawnText ELSE TRUE
OnlyOwnedLocalSocketCanUsePlainFrames == IF branch = "scopedRoutes" THEN ScopedRoutes!OnlyOwnedLocalSocketCanUsePlainFrames ELSE TRUE
TypedIconSearchKeepsRanking == IF branch = "scopedRoutes" THEN ScopedRoutes!TypedIconSearchKeepsRanking ELSE TRUE
UserInterfaceStaysEnglish == IF branch = "scopedRoutes" THEN ScopedRoutes!UserInterfaceStaysEnglish ELSE TRUE
SetupTracksItsLaunch == IF branch = "nativeUse" THEN NativeUse!SetupTracksItsLaunch ELSE TRUE
GalleryFailureKeepsSibling == IF branch = "nativeUse" THEN NativeUse!GalleryFailureKeepsSibling ELSE TRUE
AndroidControlsKeepTheirOwners == IF branch = "nativeUse" THEN NativeUse!AndroidControlsKeepTheirOwners ELSE TRUE
ClockFollowsDevice == IF branch = "nativeUse" THEN NativeUse!ClockFollowsDevice ELSE TRUE
WidgetSlotsOwnNoIdentity == IF branch = "nativeUse" THEN NativeUse!WidgetSlotsOwnNoIdentity ELSE TRUE
FeedGeometryRequiresTheSameScope == IF branch = "nativeUse" THEN NativeUse!FeedGeometryRequiresTheSameScope ELSE TRUE
ThemeIsLocalAndBounded == IF branch = "threadControls" THEN ThreadControls!ThemeIsLocalAndBounded ELSE TRUE
BlockedStashRetainsMachine == IF branch = "threadControls" THEN ThreadControls!BlockedStashRetainsMachine ELSE TRUE
VisitChangesBadgeOnly == IF branch = "threadControls" THEN ThreadControls!VisitChangesBadgeOnly ELSE TRUE
DeviceOwnsPreferences == IF branch = "threadControls" THEN ThreadControls!DeviceOwnsPreferences ELSE TRUE
ConcurrentPinsAreDistinct == IF branch = "threadControls" THEN ThreadControls!ConcurrentPinsAreDistinct ELSE TRUE
OnlyAcceptedTargetCanSteer == IF branch = "threadControls" THEN ThreadControls!OnlyAcceptedTargetCanSteer ELSE TRUE
ReaderChoiceOverridesViewed == IF branch = "threadControls" THEN ThreadControls!ReaderChoiceOverridesViewed ELSE TRUE
DictationStaysWithItsDraft == IF branch = "threadControls" THEN ThreadControls!DictationStaysWithItsDraft ELSE TRUE
PromptedLaunchIsAtomic == IF branch = "ownedOperations" THEN OwnedOperations!PromptedLaunchIsAtomic ELSE TRUE
SidebarKeepsInputAndMotion == IF branch = "ownedOperations" THEN OwnedOperations!SidebarKeepsInputAndMotion ELSE TRUE
DescriptionStaysOnPipe == IF branch = "ownedOperations" THEN OwnedOperations!DescriptionStaysOnPipe ELSE TRUE
FrameHeightRequiresItsScope == IF branch = "ownedOperations" THEN OwnedOperations!FrameHeightRequiresItsScope ELSE TRUE
BrowserIdentityMatchesWorker == IF branch = "ownedOperations" THEN OwnedOperations!BrowserIdentityMatchesWorker ELSE TRUE
ImageRecoveryPreservesNewDraft == IF branch = "ownedOperations" THEN OwnedOperations!ImageRecoveryPreservesNewDraft ELSE TRUE
NativeDragRequiresHostPermission == IF branch = "ownedOperations" THEN OwnedOperations!NativeDragRequiresHostPermission ELSE TRUE
UpdateKeepsStagedVersion == IF branch = "platformOperations" THEN PlatformOperations!UpdateKeepsStagedVersion ELSE TRUE
ProjectMutationUsesItsRoute == IF branch = "platformOperations" THEN PlatformOperations!ProjectMutationUsesItsRoute ELSE TRUE
MirrorPreservesArchiveIdentity == IF branch = "platformOperations" THEN PlatformOperations!MirrorPreservesArchiveIdentity ELSE TRUE
WindowsLookupKeepsEditorOrder == IF branch = "platformOperations" THEN PlatformOperations!WindowsLookupKeepsEditorOrder ELSE TRUE
WslUsesOneVersionCheck == IF branch = "platformOperations" THEN PlatformOperations!WslUsesOneVersionCheck ELSE TRUE
LauncherKeepsExternalOwner == IF branch = "platformOperations" THEN PlatformOperations!LauncherKeepsExternalOwner ELSE TRUE
ViewEditsStayLocal == IF branch = "platformOperations" THEN PlatformOperations!ViewEditsStayLocal ELSE TRUE
SavedReviewCannotAuthorize == IF branch = "platformOperations" THEN PlatformOperations!SavedReviewCannotAuthorize ELSE TRUE
UploadRetryKeepsItsScope == IF branch = "platformOperations" THEN PlatformOperations!UploadRetryKeepsItsScope ELSE TRUE
OneTimeTaskPersistsUntilDue == IF branch = "platformOperations" THEN PlatformOperations!OneTimeTaskPersistsUntilDue ELSE TRUE
TextGenerationKeepsProviderIdentity == IF branch = "platformOperations" THEN PlatformOperations!TextGenerationKeepsProviderIdentity ELSE TRUE
ReviewLayoutFollowsCurrentRoot == IF branch = "platformOperations" THEN PlatformOperations!ReviewLayoutFollowsCurrentRoot ELSE TRUE
=============================================================================
