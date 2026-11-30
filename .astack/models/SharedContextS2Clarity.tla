---------------------- MODULE SharedContextS2Clarity ----------------------
EXTENDS Integers, FiniteSets

CONSTANTS
  CaptureThreads,
  CaptureMaxRev,
  CaptureMaxExclusions,
  PageMaxSession,
  PageMaxRevision

VARIABLES
  s2Branch,
  capRev,
  capPolicy,
  capServerSyncedRev,
  capServerPolicy,
  capRecoveryHold,
  capRelayFenceDropped,
  capSavedPolicy,
  capCurrentUnit,
  capLegacyUnit,
  capBadStage,
  capBadPublish,
  capBadHoldUpload,
  capLeakedExcludedUnit,
  pageOnPage,
  pageHash,
  pageSession,
  pageStep,
  pageStepSession,
  pagePreview,
  pageConfirmable,
  pageRevision,
  pageCall,
  pageRejected,
  pageLastSent,
  pageOpen,
  pageBackdrop,
  pageView,
  pagePendingFocus,
  pageStaleFocusApplied

Capture == INSTANCE SharedContextThreadCapture WITH
  Threads <- CaptureThreads,
  MaxRev <- CaptureMaxRev,
  MaxExclusions <- CaptureMaxExclusions,
  rev <- capRev,
  policy <- capPolicy,
  serverSyncedRev <- capServerSyncedRev,
  serverPolicy <- capServerPolicy,
  recoveryHold <- capRecoveryHold,
  relayFenceDropped <- capRelayFenceDropped,
  savedPolicy <- capSavedPolicy,
  currentUnit <- capCurrentUnit,
  legacyUnit <- capLegacyUnit,
  badStage <- capBadStage,
  badPublish <- capBadPublish,
  badHoldUpload <- capBadHoldUpload,
  leakedExcludedUnit <- capLeakedExcludedUnit

Page == INSTANCE SharedContextPage WITH
  MaxSession <- PageMaxSession,
  MaxRevision <- PageMaxRevision,
  onPage <- pageOnPage,
  hash <- pageHash,
  session <- pageSession,
  step <- pageStep,
  stepSession <- pageStepSession,
  preview <- pagePreview,
  confirmable <- pageConfirmable,
  revision <- pageRevision,
  call <- pageCall,
  rejected <- pageRejected,
  lastSent <- pageLastSent,
  open <- pageOpen,
  backdrop <- pageBackdrop,
  view <- pageView,
  pendingFocus <- pagePendingFocus,
  staleFocusApplied <- pageStaleFocusApplied

captureVars ==
  <<capRev, capPolicy, capServerSyncedRev, capServerPolicy, capRecoveryHold,
    capRelayFenceDropped, capSavedPolicy, capCurrentUnit, capLegacyUnit,
    capBadStage, capBadPublish, capBadHoldUpload, capLeakedExcludedUnit>>

pageVars ==
  <<pageOnPage, pageHash, pageSession, pageStep, pageStepSession, pagePreview,
    pageConfirmable, pageRevision, pageCall, pageRejected, pageLastSent,
    pageOpen, pageBackdrop, pageView, pagePendingFocus, pageStaleFocusApplied>>

s2Vars == <<s2Branch, captureVars, pageVars>>

S2Branches == {"capture", "page"}

CaptureStub == Capture!Init
PageStub == Page!Init

S2Init ==
  \/ (s2Branch = "capture" /\ Capture!Init /\ PageStub)
  \/ (s2Branch = "page" /\ Page!Init /\ CaptureStub)

S2Next ==
  \/ UNCHANGED s2Vars
  \/ (s2Branch = "capture" /\ Capture!Next /\ UNCHANGED <<s2Branch, pageVars>>)
  \/ (s2Branch = "page" /\ Page!Next /\ UNCHANGED <<s2Branch, captureVars>>)

S2Spec == S2Init /\ [][S2Next]_s2Vars

S2TypeOK == s2Branch \in S2Branches

S2ThreadCapture ==
  s2Branch = "capture" =>
    /\ Capture!TypeOK
    /\ Capture!PolicyMonotonic
    /\ Capture!ExclusionCapHolds
    /\ Capture!NoStageWhileExcluded
    /\ Capture!NoPublishWhileExcluded
    /\ Capture!NoUploadDuringRecoveryHold
    /\ Capture!NoExcludedIntervalLeak

S2Page ==
  s2Branch = "page" =>
    /\ Page!TypeOK
    /\ Page!BackdropOnlyWithStep
    /\ Page!StepOwnsOpenState
    /\ Page!StepInCurrentSession
    /\ Page!FreshPreviewOnly
    /\ Page!DestroySendsFreshPreview
    /\ Page!NoSendAfterSwitch
    /\ Page!ViewNeverInUrl
    /\ Page!OffPageViewReset
    /\ Page!NoStaleFocusMove
=============================================================================
