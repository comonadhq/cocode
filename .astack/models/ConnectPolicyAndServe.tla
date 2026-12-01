------------------------ MODULE ConnectPolicyAndServe ------------------------
EXTENDS FiniteSets

CONSTANTS Keys

VARIABLES connectAllowed, approvalRequired, pendingOffEvent, cred, trusted,
          connectSessions, pairingSessions, approvedUnderPolicyOff,
          runtimeRunning, recoveryPending,
          serveRecord, serveLive, serveHostMatches, serveClosedUnsafe

vars == <<connectAllowed, approvalRequired, pendingOffEvent, cred, trusted,
          connectSessions, pairingSessions, approvedUnderPolicyOff,
          runtimeRunning, recoveryPending,
          serveRecord, serveLive, serveHostMatches, serveClosedUnsafe>>

CredStates == {"none", "waiting", "denied", "approved"}
ServeRecordStates == {"none", "intent", "owned"}
ServeLiveStates == {"none", "cocode", "manual"}

AuthVars == <<connectAllowed, approvalRequired, pendingOffEvent, cred, trusted,
              connectSessions, pairingSessions, approvedUnderPolicyOff>>
RuntimeVars == <<runtimeRunning, recoveryPending>>
ServeVars == <<serveRecord, serveLive, serveHostMatches, serveClosedUnsafe>>

Init ==
  /\ connectAllowed \in BOOLEAN
  /\ approvalRequired \in BOOLEAN
  /\ pendingOffEvent = (~approvalRequired)
  /\ cred \in [Keys -> {"none", "waiting"}]
  /\ trusted = {}
  /\ connectSessions = {}
  /\ pairingSessions = Keys
  /\ approvedUnderPolicyOff = {}
  /\ runtimeRunning = FALSE
  /\ recoveryPending = FALSE
  /\ serveRecord \in {"none", "intent", "owned"}
  /\ serveLive \in {"none", "cocode", "manual"}
  /\ serveHostMatches \in BOOLEAN
  /\ serveClosedUnsafe = FALSE

ToggleApproval ==
  /\ approvalRequired' = ~approvalRequired
  /\ pendingOffEvent' = IF approvalRequired THEN TRUE ELSE pendingOffEvent
  /\ UNCHANGED <<connectAllowed, cred, trusted, connectSessions, pairingSessions,
                 approvedUnderPolicyOff>>
  /\ UNCHANGED RuntimeVars
  /\ UNCHANGED ServeVars

MintConnect(k) ==
  /\ connectAllowed
  /\ cred' =
       [cred EXCEPT ![k] =
          IF ~approvalRequired THEN "none"
          ELSE IF k \in trusted THEN "none"
          ELSE IF @ \in {"waiting", "denied"} THEN @
          ELSE "waiting"]
  /\ UNCHANGED <<connectAllowed, approvalRequired, pendingOffEvent, trusted,
                 connectSessions, pairingSessions, approvedUnderPolicyOff>>
  /\ UNCHANGED RuntimeVars
  /\ UNCHANGED ServeVars

ApproveConnectDevice(k) ==
  /\ connectAllowed
  /\ cred[k] = "waiting"
  /\ trusted' = trusted \cup {k}
  /\ cred' = [cred EXCEPT ![k] = "approved"]
  /\ approvedUnderPolicyOff' =
       IF ~connectAllowed THEN approvedUnderPolicyOff \cup {k} ELSE approvedUnderPolicyOff
  /\ UNCHANGED <<connectAllowed, approvalRequired, pendingOffEvent,
                 connectSessions, pairingSessions>>
  /\ UNCHANGED RuntimeVars
  /\ UNCHANGED ServeVars

DenyConnectDevice(k) ==
  /\ cred[k] = "waiting"
  /\ k \notin trusted
  /\ cred' = [cred EXCEPT ![k] = "denied"]
  /\ UNCHANGED <<connectAllowed, approvalRequired, pendingOffEvent, trusted,
                 connectSessions, pairingSessions, approvedUnderPolicyOff>>
  /\ UNCHANGED RuntimeVars
  /\ UNCHANGED ServeVars

SpendConnectCredential(k) ==
  /\ connectAllowed
  /\ cred[k] = "approved"
  /\ k \in trusted
  /\ cred' = [cred EXCEPT ![k] = "none"]
  /\ connectSessions' = connectSessions \cup {k}
  /\ UNCHANGED <<connectAllowed, approvalRequired, pendingOffEvent, trusted,
                 pairingSessions, approvedUnderPolicyOff>>
  /\ UNCHANGED RuntimeVars
  /\ UNCHANGED ServeVars

ReleaseWaitingConnectRequests ==
  /\ pendingOffEvent
  /\ pendingOffEvent' = FALSE
  /\ cred' =
       IF approvalRequired
       THEN cred
       ELSE [k \in Keys |-> IF cred[k] = "waiting" THEN "none" ELSE cred[k]]
  /\ UNCHANGED <<connectAllowed, approvalRequired, trusted, connectSessions,
                 pairingSessions, approvedUnderPolicyOff>>
  /\ UNCHANGED RuntimeVars
  /\ UNCHANGED ServeVars

RevokeConnectDevice(caller, target) ==
  /\ caller # target
  /\ trusted' = trusted \ {target}
  /\ connectSessions' = connectSessions \ {target}
  /\ cred' = [cred EXCEPT ![target] = IF @ = "denied" THEN @ ELSE "none"]
  /\ UNCHANGED <<connectAllowed, approvalRequired, pendingOffEvent,
                 pairingSessions, approvedUnderPolicyOff>>
  /\ UNCHANGED RuntimeVars
  /\ UNCHANGED ServeVars

StartManagedRuntime ==
  /\ connectAllowed
  /\ ~runtimeRunning
  /\ runtimeRunning' = TRUE
  /\ UNCHANGED recoveryPending
  /\ UNCHANGED AuthVars
  /\ UNCHANGED ServeVars

QueueRuntimeRecovery ==
  /\ runtimeRunning
  /\ ~recoveryPending
  /\ recoveryPending' = TRUE
  /\ UNCHANGED runtimeRunning
  /\ UNCHANGED AuthVars
  /\ UNCHANGED ServeVars

FinishRuntimeRecovery ==
  /\ connectAllowed
  /\ runtimeRunning
  /\ recoveryPending
  /\ recoveryPending' = FALSE
  /\ UNCHANGED runtimeRunning
  /\ UNCHANGED AuthVars
  /\ UNCHANGED ServeVars

TeardownManagedRuntime ==
  /\ runtimeRunning \/ recoveryPending
  /\ runtimeRunning' = FALSE
  /\ recoveryPending' = FALSE
  /\ UNCHANGED AuthVars
  /\ UNCHANGED ServeVars

PublishServeIntent ==
  /\ serveRecord = "none"
  /\ serveLive = "none"
  /\ serveRecord' = "intent"
  /\ UNCHANGED <<serveLive, serveHostMatches, serveClosedUnsafe>>
  /\ UNCHANGED AuthVars
  /\ UNCHANGED RuntimeVars

PublishServeComplete ==
  /\ serveRecord = "intent"
  /\ serveLive = "none"
  /\ serveRecord' = "owned"
  /\ serveLive' = "cocode"
  /\ UNCHANGED <<serveHostMatches, serveClosedUnsafe>>
  /\ UNCHANGED AuthVars
  /\ UNCHANGED RuntimeVars

SweepRecordedServe ==
  /\ serveRecord # "none"
  /\ IF serveLive = "none"
     THEN /\ serveRecord' = "none"
          /\ UNCHANGED <<serveLive, serveHostMatches, serveClosedUnsafe>>
     ELSE IF serveLive = "cocode" /\ serveHostMatches
     THEN /\ serveRecord' = "none"
          /\ serveLive' = "none"
          /\ UNCHANGED <<serveHostMatches, serveClosedUnsafe>>
     ELSE /\ UNCHANGED ServeVars
  /\ UNCHANGED AuthVars
  /\ UNCHANGED RuntimeVars

Next ==
  \/ ToggleApproval
  \/ ReleaseWaitingConnectRequests
  \/ StartManagedRuntime
  \/ QueueRuntimeRecovery
  \/ FinishRuntimeRecovery
  \/ TeardownManagedRuntime
  \/ PublishServeIntent
  \/ PublishServeComplete
  \/ SweepRecordedServe
  \/ \E k \in Keys :
       \/ MintConnect(k)
       \/ ApproveConnectDevice(k)
       \/ DenyConnectDevice(k)
       \/ SpendConnectCredential(k)
       \/ \E caller \in Keys : RevokeConnectDevice(caller, k)

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ connectAllowed \in BOOLEAN
  /\ approvalRequired \in BOOLEAN
  /\ pendingOffEvent \in BOOLEAN
  /\ cred \in [Keys -> CredStates]
  /\ trusted \subseteq Keys
  /\ connectSessions \subseteq Keys
  /\ pairingSessions \subseteq Keys
  /\ approvedUnderPolicyOff \subseteq Keys
  /\ runtimeRunning \in BOOLEAN
  /\ recoveryPending \in BOOLEAN
  /\ serveRecord \in ServeRecordStates
  /\ serveLive \in ServeLiveStates
  /\ serveHostMatches \in BOOLEAN
  /\ serveClosedUnsafe \in BOOLEAN

PolicyBlocksConnectApproval ==
  ~connectAllowed => approvedUnderPolicyOff = {}

PolicyBlocksRuntimeStart ==
  ~connectAllowed => ~runtimeRunning

ConnectRevokeSparesPairingLinks ==
  pairingSessions = Keys

ServeNeverClosesManualOrMismatch ==
  ~serveClosedUnsafe

TrustedUnspentCoherence ==
  \A k \in Keys : cred[k] = "approved" => k \in trusted
=============================================================================
