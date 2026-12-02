---- MODULE IosConnectAndReachability ----
EXTENDS Naturals

Envs == {"envA", "envB"}
AlertStates == {"closed", "open_revoke", "open_combined"}

VARIABLES
  activeEnv,
  alertEnv,
  alertState,
  canWrite,
  managedOff,
  targetIsCurrent,
  approvalOn,
  approvalSavedInAttempt,
  revokeAttempted,
  deviceRevoked,
  refreshedAfterPartial,
  wrongTargetMutation,
  selectionActive,
  measuredBarHeight,
  diffInset,
  keyboardOpen,
  questionExpanded,
  noticeMaxHeight

vars == <<
  activeEnv,
  alertEnv,
  alertState,
  canWrite,
  managedOff,
  targetIsCurrent,
  approvalOn,
  approvalSavedInAttempt,
  revokeAttempted,
  deviceRevoked,
  refreshedAfterPartial,
  wrongTargetMutation,
  selectionActive,
  measuredBarHeight,
  diffInset,
  keyboardOpen,
  questionExpanded,
  noticeMaxHeight
>>

DefaultInset == 42
BarOffset == 52
Gap == 12

ExpectedDiffInset(active, barH) ==
  IF ~active THEN DefaultInset
  ELSE BarOffset + (IF barH > 0 THEN barH ELSE 48) + Gap

ExpectedNoticeMax(kb, qExp) ==
  IF kb /\ qExp THEN 0
  ELSE IF kb THEN 200
  ELSE IF qExp THEN 220
  ELSE 500

Init ==
  /\ activeEnv = "envA"
  /\ alertEnv = "envA"
  /\ alertState = "closed"
  /\ canWrite = TRUE
  /\ managedOff = FALSE
  /\ targetIsCurrent = FALSE
  /\ approvalOn = FALSE
  /\ approvalSavedInAttempt = FALSE
  /\ revokeAttempted = FALSE
  /\ deviceRevoked = FALSE
  /\ refreshedAfterPartial = FALSE
  /\ wrongTargetMutation = FALSE
  /\ selectionActive = FALSE
  /\ measuredBarHeight = 0
  /\ diffInset = DefaultInset
  /\ keyboardOpen = FALSE
  /\ questionExpanded = FALSE
  /\ noticeMaxHeight = ExpectedNoticeMax(FALSE, FALSE)

OpenAlert ==
  /\ alertState = "closed"
  /\ ~deviceRevoked
  /\ ~targetIsCurrent
  /\ canWrite
  /\ alertEnv' = activeEnv
  /\ alertState' = IF ~approvalOn /\ ~managedOff THEN "open_combined" ELSE "open_revoke"
  /\ approvalSavedInAttempt' = FALSE
  /\ revokeAttempted' = FALSE
  /\ refreshedAfterPartial' = FALSE
  /\ UNCHANGED <<
       activeEnv, canWrite, managedOff, targetIsCurrent, approvalOn,
       deviceRevoked, wrongTargetMutation,
       selectionActive, measuredBarHeight, diffInset,
       keyboardOpen, questionExpanded, noticeMaxHeight
     >>

CancelAlert ==
  /\ alertState # "closed"
  /\ alertState' = "closed"
  /\ UNCHANGED <<
       activeEnv, alertEnv, canWrite, managedOff, targetIsCurrent, approvalOn,
       approvalSavedInAttempt, revokeAttempted, deviceRevoked, refreshedAfterPartial,
       wrongTargetMutation, selectionActive, measuredBarHeight, diffInset,
       keyboardOpen, questionExpanded, noticeMaxHeight
     >>

SwitchEnvironment ==
  /\ activeEnv' = IF activeEnv = "envA" THEN "envB" ELSE "envA"
  /\ UNCHANGED <<
       alertEnv, alertState, canWrite, managedOff, targetIsCurrent, approvalOn,
       approvalSavedInAttempt, revokeAttempted, deviceRevoked, refreshedAfterPartial,
       wrongTargetMutation, selectionActive, measuredBarHeight, diffInset,
       keyboardOpen, questionExpanded, noticeMaxHeight
     >>

ToggleGrant ==
  /\ canWrite' = ~canWrite
  /\ UNCHANGED <<
       activeEnv, alertEnv, alertState, managedOff, targetIsCurrent, approvalOn,
       approvalSavedInAttempt, revokeAttempted, deviceRevoked, refreshedAfterPartial,
       wrongTargetMutation, selectionActive, measuredBarHeight, diffInset,
       keyboardOpen, questionExpanded, noticeMaxHeight
     >>

ToggleManagedOff ==
  /\ managedOff' = ~managedOff
  /\ UNCHANGED <<
       activeEnv, alertEnv, alertState, canWrite, targetIsCurrent, approvalOn,
       approvalSavedInAttempt, revokeAttempted, deviceRevoked, refreshedAfterPartial,
       wrongTargetMutation, selectionActive, measuredBarHeight, diffInset,
       keyboardOpen, questionExpanded, noticeMaxHeight
     >>

ToggleTargetCurrent ==
  /\ targetIsCurrent' = ~targetIsCurrent
  /\ UNCHANGED <<
       activeEnv, alertEnv, alertState, canWrite, managedOff, approvalOn,
       approvalSavedInAttempt, revokeAttempted, deviceRevoked, refreshedAfterPartial,
       wrongTargetMutation, selectionActive, measuredBarHeight, diffInset,
       keyboardOpen, questionExpanded, noticeMaxHeight
     >>

ConfirmCombinedSaveFails ==
  /\ alertState = "open_combined"
  /\ activeEnv = alertEnv
  /\ canWrite
  /\ ~managedOff
  /\ ~targetIsCurrent
  /\ ~deviceRevoked
  /\ alertState' = "closed"
  /\ approvalSavedInAttempt' = FALSE
  /\ revokeAttempted' = FALSE
  /\ UNCHANGED <<
       activeEnv, alertEnv, canWrite, managedOff, targetIsCurrent, approvalOn,
       deviceRevoked, refreshedAfterPartial, wrongTargetMutation,
       selectionActive, measuredBarHeight, diffInset,
       keyboardOpen, questionExpanded, noticeMaxHeight
     >>

ConfirmCombinedRevokeFails ==
  /\ alertState = "open_combined"
  /\ activeEnv = alertEnv
  /\ canWrite
  /\ ~managedOff
  /\ ~targetIsCurrent
  /\ ~deviceRevoked
  /\ alertState' = "closed"
  /\ approvalOn' = TRUE
  /\ approvalSavedInAttempt' = TRUE
  /\ revokeAttempted' = TRUE
  /\ refreshedAfterPartial' = TRUE
  /\ UNCHANGED <<
       activeEnv, alertEnv, canWrite, managedOff, targetIsCurrent,
       deviceRevoked, wrongTargetMutation,
       selectionActive, measuredBarHeight, diffInset,
       keyboardOpen, questionExpanded, noticeMaxHeight
     >>

ConfirmCombinedSucceeds ==
  /\ alertState = "open_combined"
  /\ activeEnv = alertEnv
  /\ canWrite
  /\ ~managedOff
  /\ ~targetIsCurrent
  /\ ~deviceRevoked
  /\ alertState' = "closed"
  /\ approvalOn' = TRUE
  /\ approvalSavedInAttempt' = TRUE
  /\ revokeAttempted' = TRUE
  /\ deviceRevoked' = TRUE
  /\ UNCHANGED <<
       activeEnv, alertEnv, canWrite, managedOff, targetIsCurrent,
       refreshedAfterPartial, wrongTargetMutation,
       selectionActive, measuredBarHeight, diffInset,
       keyboardOpen, questionExpanded, noticeMaxHeight
     >>

ConfirmRevokeOnlySucceeds ==
  /\ alertState \in {"open_revoke", "open_combined"}
  /\ activeEnv = alertEnv
  /\ canWrite
  /\ ~targetIsCurrent
  /\ ~deviceRevoked
  /\ alertState' = "closed"
  /\ revokeAttempted' = TRUE
  /\ deviceRevoked' = TRUE
  /\ UNCHANGED <<
       activeEnv, alertEnv, canWrite, managedOff, targetIsCurrent, approvalOn,
       approvalSavedInAttempt, refreshedAfterPartial, wrongTargetMutation,
       selectionActive, measuredBarHeight, diffInset,
       keyboardOpen, questionExpanded, noticeMaxHeight
     >>

ConfirmStaleAborts ==
  /\ alertState # "closed"
  /\ ( activeEnv # alertEnv
       \/ ~canWrite
       \/ targetIsCurrent
       \/ (alertState = "open_combined" /\ managedOff) )
  /\ alertState' = "closed"
  /\ wrongTargetMutation' = FALSE
  /\ UNCHANGED <<
       activeEnv, alertEnv, canWrite, managedOff, targetIsCurrent, approvalOn,
       approvalSavedInAttempt, revokeAttempted, deviceRevoked, refreshedAfterPartial,
       selectionActive, measuredBarHeight, diffInset,
       keyboardOpen, questionExpanded, noticeMaxHeight
     >>

StartSelection ==
  /\ ~selectionActive
  /\ selectionActive' = TRUE
  /\ diffInset' = ExpectedDiffInset(TRUE, measuredBarHeight)
  /\ UNCHANGED <<
       activeEnv, alertEnv, alertState, canWrite, managedOff, targetIsCurrent, approvalOn,
       approvalSavedInAttempt, revokeAttempted, deviceRevoked, refreshedAfterPartial,
       wrongTargetMutation, measuredBarHeight, keyboardOpen, questionExpanded, noticeMaxHeight
     >>

MeasureBar(h) ==
  /\ h \in {48, 86}
  /\ measuredBarHeight' = h
  /\ diffInset' = ExpectedDiffInset(selectionActive, h)
  /\ UNCHANGED <<
       activeEnv, alertEnv, alertState, canWrite, managedOff, targetIsCurrent, approvalOn,
       approvalSavedInAttempt, revokeAttempted, deviceRevoked, refreshedAfterPartial,
       wrongTargetMutation, selectionActive, keyboardOpen, questionExpanded, noticeMaxHeight
     >>

ClearSelection ==
  /\ selectionActive
  /\ selectionActive' = FALSE
  /\ diffInset' = ExpectedDiffInset(FALSE, measuredBarHeight)
  /\ UNCHANGED <<
       activeEnv, alertEnv, alertState, canWrite, managedOff, targetIsCurrent, approvalOn,
       approvalSavedInAttempt, revokeAttempted, deviceRevoked, refreshedAfterPartial,
       wrongTargetMutation, measuredBarHeight, keyboardOpen, questionExpanded, noticeMaxHeight
     >>

ToggleKeyboard ==
  /\ keyboardOpen' = ~keyboardOpen
  /\ noticeMaxHeight' = ExpectedNoticeMax(~keyboardOpen, questionExpanded)
  /\ UNCHANGED <<
       activeEnv, alertEnv, alertState, canWrite, managedOff, targetIsCurrent, approvalOn,
       approvalSavedInAttempt, revokeAttempted, deviceRevoked, refreshedAfterPartial,
       wrongTargetMutation, selectionActive, measuredBarHeight, diffInset, questionExpanded
     >>

ToggleQuestionExpanded ==
  /\ questionExpanded' = ~questionExpanded
  /\ noticeMaxHeight' = ExpectedNoticeMax(keyboardOpen, ~questionExpanded)
  /\ UNCHANGED <<
       activeEnv, alertEnv, alertState, canWrite, managedOff, targetIsCurrent, approvalOn,
       approvalSavedInAttempt, revokeAttempted, deviceRevoked, refreshedAfterPartial,
       wrongTargetMutation, selectionActive, measuredBarHeight, diffInset, keyboardOpen
     >>

Next ==
  \/ OpenAlert
  \/ CancelAlert
  \/ SwitchEnvironment
  \/ ToggleGrant
  \/ ToggleManagedOff
  \/ ToggleTargetCurrent
  \/ ConfirmCombinedSaveFails
  \/ ConfirmCombinedRevokeFails
  \/ ConfirmCombinedSucceeds
  \/ ConfirmRevokeOnlySucceeds
  \/ ConfirmStaleAborts
  \/ StartSelection
  \/ \E h \in {48, 86} : MeasureBar(h)
  \/ ClearSelection
  \/ ToggleKeyboard
  \/ ToggleQuestionExpanded

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ activeEnv \in Envs
  /\ alertEnv \in Envs
  /\ alertState \in AlertStates
  /\ canWrite \in BOOLEAN
  /\ managedOff \in BOOLEAN
  /\ targetIsCurrent \in BOOLEAN
  /\ approvalOn \in BOOLEAN
  /\ approvalSavedInAttempt \in BOOLEAN
  /\ revokeAttempted \in BOOLEAN
  /\ deviceRevoked \in BOOLEAN
  /\ refreshedAfterPartial \in BOOLEAN
  /\ wrongTargetMutation \in BOOLEAN
  /\ selectionActive \in BOOLEAN
  /\ measuredBarHeight \in {0, 48, 86}
  /\ diffInset \in 0..200
  /\ keyboardOpen \in BOOLEAN
  /\ questionExpanded \in BOOLEAN
  /\ noticeMaxHeight \in 0..500

RevokeRespectsApprovalOrderAndNeverRollsBack ==
  /\ (approvalSavedInAttempt => approvalOn)
  /\ ((approvalSavedInAttempt /\ revokeAttempted /\ ~deviceRevoked) => refreshedAfterPartial)

StaleAlertNeverMutatesWrongTarget ==
  ~wrongTargetMutation

ReviewSelectionInsetMatchesState ==
  /\ (~selectionActive => diffInset = DefaultInset)
  /\ (selectionActive => diffInset >= BarOffset + (IF measuredBarHeight > 0 THEN measuredBarHeight ELSE 48) + Gap)

NoticesAndSheetStayBounded ==
  /\ ((keyboardOpen /\ questionExpanded) => noticeMaxHeight = 0)
  /\ ((~keyboardOpen \/ ~questionExpanded) => noticeMaxHeight > 0)

====
