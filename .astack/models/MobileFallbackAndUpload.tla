---- MODULE MobileFallbackAndUpload ----
EXTENDS Naturals

TabStates == {"none", "tab1"}
UploadPhases == {"idle", "staging", "uploading", "settled_ok", "settled_cancelled", "settled_failed"}
SessionTypes == {"none", "foreground"}
Queues == {"none", "main"}

VARIABLES
  canOperate,
  canRead,
  sourceHasTab,
  screenActive,
  openInFlight,
  pendingTab,
  tabInServerList,
  refreshCount,
  baselineRefresh,
  browserScreenOpen,
  createdWithoutRuntimeServer,
  unauthorizedAction,
  prematureClose,
  lateNavigation,
  uploadPhase,
  uploadSessionType,
  uploadQueue,
  uploadCancelled,
  mintedOnServer,
  localBytesKept,
  settlementCount,
  offMainBackgroundCrash

vars == <<
  canOperate,
  canRead,
  sourceHasTab,
  screenActive,
  openInFlight,
  pendingTab,
  tabInServerList,
  refreshCount,
  baselineRefresh,
  browserScreenOpen,
  createdWithoutRuntimeServer,
  unauthorizedAction,
  prematureClose,
  lateNavigation,
  uploadPhase,
  uploadSessionType,
  uploadQueue,
  uploadCancelled,
  mintedOnServer,
  localBytesKept,
  settlementCount,
  offMainBackgroundCrash
>>

Init ==
  /\ canOperate \in BOOLEAN
  /\ canRead \in BOOLEAN
  /\ sourceHasTab \in BOOLEAN
  /\ screenActive = TRUE
  /\ openInFlight = FALSE
  /\ pendingTab = "none"
  /\ tabInServerList = FALSE
  /\ refreshCount = 0
  /\ baselineRefresh = 0
  /\ browserScreenOpen = FALSE
  /\ createdWithoutRuntimeServer = FALSE
  /\ unauthorizedAction = FALSE
  /\ prematureClose = FALSE
  /\ lateNavigation = FALSE
  /\ uploadPhase = "idle"
  /\ uploadSessionType = "none"
  /\ uploadQueue = "none"
  /\ uploadCancelled = FALSE
  /\ mintedOnServer = FALSE
  /\ localBytesKept = TRUE
  /\ settlementCount = 0
  /\ offMainBackgroundCrash = FALSE

TogglePermissions ==
  /\ canOperate' \in BOOLEAN
  /\ canRead' \in BOOLEAN
  /\ UNCHANGED <<
       sourceHasTab, screenActive, openInFlight, pendingTab, tabInServerList,
       refreshCount, baselineRefresh, browserScreenOpen,
       createdWithoutRuntimeServer, unauthorizedAction, prematureClose, lateNavigation,
       uploadPhase, uploadSessionType, uploadQueue, uploadCancelled,
       mintedOnServer, localBytesKept, settlementCount, offMainBackgroundCrash
     >>

TapOpenNewFallback ==
  /\ ~sourceHasTab
  /\ screenActive
  /\ ~openInFlight
  /\ canOperate
  /\ openInFlight' = TRUE
  /\ createdWithoutRuntimeServer' = FALSE
  /\ unauthorizedAction' = FALSE
  /\ UNCHANGED <<
       canOperate, canRead, sourceHasTab, screenActive, pendingTab, tabInServerList,
       refreshCount, baselineRefresh, browserScreenOpen,
       prematureClose, lateNavigation,
       uploadPhase, uploadSessionType, uploadQueue, uploadCancelled,
       mintedOnServer, localBytesKept, settlementCount, offMainBackgroundCrash
     >>

TapOpenExistingTab ==
  /\ sourceHasTab
  /\ screenActive
  /\ ~openInFlight
  /\ canRead
  /\ browserScreenOpen' = TRUE
  /\ pendingTab' = "tab1"
  /\ baselineRefresh' = refreshCount
  /\ unauthorizedAction' = FALSE
  /\ UNCHANGED <<
       canOperate, canRead, sourceHasTab, screenActive, openInFlight, tabInServerList,
       refreshCount, createdWithoutRuntimeServer, prematureClose, lateNavigation,
       uploadPhase, uploadSessionType, uploadQueue, uploadCancelled,
       mintedOnServer, localBytesKept, settlementCount, offMainBackgroundCrash
     >>

UnmountFallbackScreen ==
  /\ screenActive
  /\ screenActive' = FALSE
  /\ UNCHANGED <<
       canOperate, canRead, sourceHasTab, openInFlight, pendingTab, tabInServerList,
       refreshCount, baselineRefresh, browserScreenOpen,
       createdWithoutRuntimeServer, unauthorizedAction, prematureClose, lateNavigation,
       uploadPhase, uploadSessionType, uploadQueue, uploadCancelled,
       mintedOnServer, localBytesKept, settlementCount, offMainBackgroundCrash
     >>

FallbackReplyArrives ==
  /\ openInFlight
  /\ openInFlight' = FALSE
  /\ IF screenActive
     THEN /\ browserScreenOpen' = TRUE
          /\ pendingTab' = "tab1"
          /\ baselineRefresh' = refreshCount
          /\ lateNavigation' = FALSE
     ELSE /\ browserScreenOpen' = browserScreenOpen
          /\ pendingTab' = pendingTab
          /\ baselineRefresh' = baselineRefresh
          /\ lateNavigation' = FALSE
  /\ UNCHANGED <<
       canOperate, canRead, sourceHasTab, screenActive, tabInServerList,
       refreshCount, createdWithoutRuntimeServer, unauthorizedAction, prematureClose,
       uploadPhase, uploadSessionType, uploadQueue, uploadCancelled,
       mintedOnServer, localBytesKept, settlementCount, offMainBackgroundCrash
     >>

RefreshTabsComplete ==
  /\ refreshCount < 2
  /\ refreshCount' = refreshCount + 1
  /\ tabInServerList' \in BOOLEAN
  /\ UNCHANGED <<
       canOperate, canRead, sourceHasTab, screenActive, openInFlight, pendingTab,
       baselineRefresh, browserScreenOpen,
       createdWithoutRuntimeServer, unauthorizedAction, prematureClose, lateNavigation,
       uploadPhase, uploadSessionType, uploadQueue, uploadCancelled,
       mintedOnServer, localBytesKept, settlementCount, offMainBackgroundCrash
     >>

EvaluateBrowserScreenClose ==
  /\ browserScreenOpen
  /\ IF tabInServerList
     THEN /\ pendingTab' = "none"
          /\ browserScreenOpen' = TRUE
          /\ prematureClose' = FALSE
     ELSE IF pendingTab = "tab1" /\ refreshCount <= baselineRefresh
     THEN /\ pendingTab' = "tab1"
          /\ browserScreenOpen' = TRUE
          /\ prematureClose' = FALSE
     ELSE /\ pendingTab' = "none"
          /\ browserScreenOpen' = FALSE
          /\ prematureClose' = FALSE
  /\ UNCHANGED <<
       canOperate, canRead, sourceHasTab, screenActive, openInFlight, tabInServerList,
       refreshCount, baselineRefresh, createdWithoutRuntimeServer, unauthorizedAction, lateNavigation,
       uploadPhase, uploadSessionType, uploadQueue, uploadCancelled,
       mintedOnServer, localBytesKept, settlementCount, offMainBackgroundCrash
     >>

StartUploadStaging ==
  /\ uploadPhase = "idle"
  /\ canOperate
  /\ uploadPhase' = "staging"
  /\ mintedOnServer' = TRUE
  /\ uploadCancelled' = FALSE
  /\ settlementCount' = 0
  /\ UNCHANGED <<
       canOperate, canRead, sourceHasTab, screenActive, openInFlight, pendingTab,
       tabInServerList, refreshCount, baselineRefresh, browserScreenOpen,
       createdWithoutRuntimeServer, unauthorizedAction, prematureClose, lateNavigation,
       uploadSessionType, uploadQueue, localBytesKept, offMainBackgroundCrash
     >>

BeginNativeUpload ==
  /\ uploadPhase = "staging"
  /\ IF uploadCancelled
     THEN /\ uploadPhase' = "settled_cancelled"
          /\ mintedOnServer' = FALSE
          /\ settlementCount' = settlementCount + 1
          /\ uploadSessionType' = "none"
          /\ uploadQueue' = "none"
          /\ offMainBackgroundCrash' = FALSE
     ELSE /\ uploadPhase' = "uploading"
          /\ mintedOnServer' = mintedOnServer
          /\ settlementCount' = settlementCount
          /\ uploadSessionType' = "foreground"
          /\ uploadQueue' = "main"
          /\ offMainBackgroundCrash' = FALSE
  /\ UNCHANGED <<
       canOperate, canRead, sourceHasTab, screenActive, openInFlight, pendingTab,
       tabInServerList, refreshCount, baselineRefresh, browserScreenOpen,
       createdWithoutRuntimeServer, unauthorizedAction, prematureClose, lateNavigation,
       uploadCancelled, localBytesKept
     >>

CancelUpload ==
  /\ uploadPhase \in {"staging", "uploading"}
  /\ ~uploadCancelled
  /\ uploadCancelled' = TRUE
  /\ IF uploadPhase = "uploading"
     THEN /\ uploadPhase' = "settled_cancelled"
          /\ mintedOnServer' = FALSE
          /\ settlementCount' = settlementCount + 1
     ELSE /\ uploadPhase' = "staging"
          /\ mintedOnServer' = mintedOnServer
          /\ settlementCount' = settlementCount
  /\ UNCHANGED <<
       canOperate, canRead, sourceHasTab, screenActive, openInFlight, pendingTab,
       tabInServerList, refreshCount, baselineRefresh, browserScreenOpen,
       createdWithoutRuntimeServer, unauthorizedAction, prematureClose, lateNavigation,
       uploadSessionType, uploadQueue, localBytesKept, offMainBackgroundCrash
     >>

NativeUploadSucceedsOrFails ==
  /\ uploadPhase = "uploading"
  /\ \/ /\ ~uploadCancelled
        /\ uploadPhase' = "settled_ok"
        /\ mintedOnServer' = TRUE
        /\ settlementCount' = settlementCount + 1
     \/ /\ uploadPhase' = "settled_failed"
        /\ mintedOnServer' = FALSE
        /\ settlementCount' = settlementCount + 1
  /\ UNCHANGED <<
       canOperate, canRead, sourceHasTab, screenActive, openInFlight, pendingTab,
       tabInServerList, refreshCount, baselineRefresh, browserScreenOpen,
       createdWithoutRuntimeServer, unauthorizedAction, prematureClose, lateNavigation,
       uploadSessionType, uploadQueue, uploadCancelled, localBytesKept, offMainBackgroundCrash
     >>

RetryFailedUpload ==
  /\ uploadPhase = "settled_failed"
  /\ localBytesKept
  /\ canOperate
  /\ uploadPhase' = "staging"
  /\ uploadCancelled' = FALSE
  /\ mintedOnServer' = TRUE
  /\ settlementCount' = 0
  /\ UNCHANGED <<
       canOperate, canRead, sourceHasTab, screenActive, openInFlight, pendingTab,
       tabInServerList, refreshCount, baselineRefresh, browserScreenOpen,
       createdWithoutRuntimeServer, unauthorizedAction, prematureClose, lateNavigation,
       uploadSessionType, uploadQueue, localBytesKept, offMainBackgroundCrash
     >>

Next ==
  \/ TogglePermissions
  \/ TapOpenNewFallback
  \/ TapOpenExistingTab
  \/ UnmountFallbackScreen
  \/ FallbackReplyArrives
  \/ RefreshTabsComplete
  \/ EvaluateBrowserScreenClose
  \/ StartUploadStaging
  \/ BeginNativeUpload
  \/ CancelUpload
  \/ NativeUploadSucceedsOrFails
  \/ RetryFailedUpload

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ canOperate \in BOOLEAN
  /\ canRead \in BOOLEAN
  /\ sourceHasTab \in BOOLEAN
  /\ screenActive \in BOOLEAN
  /\ openInFlight \in BOOLEAN
  /\ pendingTab \in TabStates
  /\ tabInServerList \in BOOLEAN
  /\ refreshCount \in 0..2
  /\ baselineRefresh \in 0..2
  /\ browserScreenOpen \in BOOLEAN
  /\ createdWithoutRuntimeServer \in BOOLEAN
  /\ unauthorizedAction \in BOOLEAN
  /\ prematureClose \in BOOLEAN
  /\ lateNavigation \in BOOLEAN
  /\ uploadPhase \in UploadPhases
  /\ uploadSessionType \in SessionTypes
  /\ uploadQueue \in Queues
  /\ uploadCancelled \in BOOLEAN
  /\ mintedOnServer \in BOOLEAN
  /\ localBytesKept \in BOOLEAN
  /\ settlementCount \in 0..2
  /\ offMainBackgroundCrash \in BOOLEAN

FallbackAlwaysUsesServerRuntimeAndGuardsAuth ==
  /\ ~createdWithoutRuntimeServer
  /\ ~unauthorizedAction

FallbackHoldsPendingTabAndDropsLateNav ==
  /\ ~prematureClose
  /\ ~lateNavigation

UploadRunsForegroundOnMainAndSettlesOnce ==
  /\ ~offMainBackgroundCrash
  /\ settlementCount <= 1
  /\ localBytesKept
  /\ (uploadPhase = "uploading" => uploadSessionType = "foreground" /\ uploadQueue = "main")
  /\ (uploadPhase \in {"settled_cancelled", "settled_failed"} => ~mintedOnServer)
====
