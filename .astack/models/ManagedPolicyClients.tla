------------------------- MODULE ManagedPolicyClients -------------------------
EXTENDS Naturals, FiniteSets

CONSTANTS ClientPolicySurfaces, ClientPolicyKeys, ClientPolicyCeiling

VARIABLES clientPolicyConnectAllowed, clientPolicyLocked, clientPolicyRendered,
          clientPolicyOffersApprove, clientPolicyShowsReason, clientPolicyEditable,
          clientPolicyPending, clientPolicyTrusted, clientPolicyApproved,
          clientPolicyLockedWrites, clientPolicyDraftMode, clientPolicySent

clientPolicyVars == <<clientPolicyConnectAllowed, clientPolicyLocked, clientPolicyRendered,
                      clientPolicyOffersApprove, clientPolicyShowsReason, clientPolicyEditable,
                      clientPolicyPending, clientPolicyTrusted, clientPolicyApproved,
                      clientPolicyLockedWrites, clientPolicyDraftMode, clientPolicySent>>

ClientPolicyModes == 0..3

ClientPolicyPolicyVars == <<clientPolicyConnectAllowed, clientPolicyLocked>>
ClientPolicySurfaceVars == <<clientPolicyRendered, clientPolicyOffersApprove,
                             clientPolicyShowsReason, clientPolicyEditable>>
ClientPolicyDeviceVars == <<clientPolicyPending, clientPolicyTrusted, clientPolicyApproved>>
ClientPolicySettingVars == <<clientPolicyLockedWrites>>
ClientPolicyModeVars == <<clientPolicyDraftMode, clientPolicySent>>

ClientPolicyInit ==
  /\ clientPolicyConnectAllowed \in BOOLEAN
  /\ clientPolicyLocked \in BOOLEAN
  /\ clientPolicyRendered = {}
  /\ clientPolicyOffersApprove = [s \in ClientPolicySurfaces |-> FALSE]
  /\ clientPolicyShowsReason = [s \in ClientPolicySurfaces |-> FALSE]
  /\ clientPolicyEditable = FALSE
  /\ clientPolicyPending \in SUBSET ClientPolicyKeys
  /\ clientPolicyTrusted \in SUBSET ClientPolicyKeys
  /\ clientPolicyApproved = {}
  /\ clientPolicyLockedWrites = 0
  /\ clientPolicyDraftMode \in ClientPolicyModes
  /\ clientPolicySent = {}

ClientPolicyRender(s) ==
  /\ clientPolicyRendered' = clientPolicyRendered \cup {s}
  /\ clientPolicyOffersApprove' = [clientPolicyOffersApprove EXCEPT ![s] = clientPolicyConnectAllowed]
  /\ clientPolicyShowsReason' = [clientPolicyShowsReason EXCEPT ![s] = ~clientPolicyConnectAllowed]
  /\ UNCHANGED clientPolicyEditable
  /\ UNCHANGED ClientPolicyPolicyVars
  /\ UNCHANGED ClientPolicyDeviceVars
  /\ UNCHANGED ClientPolicySettingVars
  /\ UNCHANGED ClientPolicyModeVars

ClientPolicyRenderSetting ==
  /\ clientPolicyEditable' = ~clientPolicyLocked
  /\ UNCHANGED <<clientPolicyRendered, clientPolicyOffersApprove, clientPolicyShowsReason>>
  /\ UNCHANGED ClientPolicyPolicyVars
  /\ UNCHANGED ClientPolicyDeviceVars
  /\ UNCHANGED ClientPolicySettingVars
  /\ UNCHANGED ClientPolicyModeVars

ClientPolicyWriteSetting ==
  /\ clientPolicyEditable
  /\ clientPolicyLockedWrites' = IF clientPolicyLocked THEN 1 ELSE 0
  /\ UNCHANGED ClientPolicyPolicyVars
  /\ UNCHANGED ClientPolicySurfaceVars
  /\ UNCHANGED ClientPolicyDeviceVars
  /\ UNCHANGED ClientPolicyModeVars

ClientPolicyRequest(k) ==
  /\ clientPolicyConnectAllowed
  /\ k \notin clientPolicyTrusted
  /\ clientPolicyPending' = clientPolicyPending \cup {k}
  /\ UNCHANGED <<clientPolicyTrusted, clientPolicyApproved>>
  /\ UNCHANGED ClientPolicyPolicyVars
  /\ UNCHANGED ClientPolicySurfaceVars
  /\ UNCHANGED ClientPolicySettingVars
  /\ UNCHANGED ClientPolicyModeVars

ClientPolicyApprove(s, k) ==
  /\ s \in clientPolicyRendered
  /\ clientPolicyOffersApprove[s]
  /\ k \in clientPolicyPending
  /\ clientPolicyPending' = clientPolicyPending \ {k}
  /\ clientPolicyTrusted' = clientPolicyTrusted \cup {k}
  /\ clientPolicyApproved' = clientPolicyApproved \cup {k}
  /\ UNCHANGED ClientPolicyPolicyVars
  /\ UNCHANGED ClientPolicySurfaceVars
  /\ UNCHANGED ClientPolicySettingVars
  /\ UNCHANGED ClientPolicyModeVars

ClientPolicyDeny(s, k) ==
  /\ s \in clientPolicyRendered
  /\ k \in clientPolicyPending
  /\ clientPolicyPending' = clientPolicyPending \ {k}
  /\ UNCHANGED <<clientPolicyTrusted, clientPolicyApproved>>
  /\ UNCHANGED ClientPolicyPolicyVars
  /\ UNCHANGED ClientPolicySurfaceVars
  /\ UNCHANGED ClientPolicySettingVars
  /\ UNCHANGED ClientPolicyModeVars

ClientPolicyRevoke(s, k) ==
  /\ s \in clientPolicyRendered
  /\ k \in clientPolicyTrusted
  /\ clientPolicyTrusted' = clientPolicyTrusted \ {k}
  /\ UNCHANGED <<clientPolicyPending, clientPolicyApproved>>
  /\ UNCHANGED ClientPolicyPolicyVars
  /\ UNCHANGED ClientPolicySurfaceVars
  /\ UNCHANGED ClientPolicySettingVars
  /\ UNCHANGED ClientPolicyModeVars

ClientPolicyPickMode(m) ==
  /\ m <= ClientPolicyCeiling
  /\ clientPolicyDraftMode' = m
  /\ UNCHANGED clientPolicySent
  /\ UNCHANGED ClientPolicyPolicyVars
  /\ UNCHANGED ClientPolicySurfaceVars
  /\ UNCHANGED ClientPolicyDeviceVars
  /\ UNCHANGED ClientPolicySettingVars

ClientPolicySend ==
  /\ clientPolicyDraftMode <= ClientPolicyCeiling
  /\ clientPolicySent' = clientPolicySent \cup {clientPolicyDraftMode}
  /\ UNCHANGED clientPolicyDraftMode
  /\ UNCHANGED ClientPolicyPolicyVars
  /\ UNCHANGED ClientPolicySurfaceVars
  /\ UNCHANGED ClientPolicyDeviceVars
  /\ UNCHANGED ClientPolicySettingVars

ClientPolicyNext ==
  \/ ClientPolicyRenderSetting
  \/ ClientPolicyWriteSetting
  \/ ClientPolicySend
  \/ \E m \in ClientPolicyModes : ClientPolicyPickMode(m)
  \/ \E k \in ClientPolicyKeys : ClientPolicyRequest(k)
  \/ \E s \in ClientPolicySurfaces :
       \/ ClientPolicyRender(s)
       \/ \E k \in ClientPolicyKeys :
            ClientPolicyApprove(s, k) \/ ClientPolicyDeny(s, k) \/ ClientPolicyRevoke(s, k)

ClientPolicySpec == ClientPolicyInit /\ [][ClientPolicyNext]_clientPolicyVars

ClientPolicyTypeOK ==
  /\ clientPolicyConnectAllowed \in BOOLEAN
  /\ clientPolicyLocked \in BOOLEAN
  /\ clientPolicyRendered \subseteq ClientPolicySurfaces
  /\ clientPolicyOffersApprove \in [ClientPolicySurfaces -> BOOLEAN]
  /\ clientPolicyShowsReason \in [ClientPolicySurfaces -> BOOLEAN]
  /\ clientPolicyEditable \in BOOLEAN
  /\ clientPolicyPending \subseteq ClientPolicyKeys
  /\ clientPolicyTrusted \subseteq ClientPolicyKeys
  /\ clientPolicyApproved \subseteq ClientPolicyKeys
  /\ clientPolicyLockedWrites \in {0, 1}
  /\ clientPolicyDraftMode \in ClientPolicyModes
  /\ clientPolicySent \subseteq ClientPolicyModes

ClientPolicyNoApprovalWhenOff == ~clientPolicyConnectAllowed => clientPolicyApproved = {}

ClientPolicyReasonShown ==
  \A s \in clientPolicyRendered :
    ~clientPolicyConnectAllowed => (clientPolicyShowsReason[s] /\ ~clientPolicyOffersApprove[s])

ClientPolicyNoLockedWrite == clientPolicyLockedWrites = 0

ClientPolicySendsUnderCeiling == \A m \in clientPolicySent : m <= ClientPolicyCeiling
=============================================================================
