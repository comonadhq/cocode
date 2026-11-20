------------------------- MODULE ConnectDeviceTrust -------------------------
EXTENDS Naturals, FiniteSets

CONSTANTS ConnectTrustKeys

VARIABLES connectTrustRequired, connectTrustCredential, connectTrustTrusted,
          connectTrustAdmitted, connectTrustSessions, connectTrustInFlight

connectTrustVars == <<connectTrustRequired, connectTrustCredential, connectTrustTrusted,
                      connectTrustAdmitted, connectTrustSessions, connectTrustInFlight>>

ConnectTrustCredentialStates == {"none", "free", "known", "waiting", "denied"}
ConnectTrustFlightStates == {"idle", "grandfather", "known"}

ConnectTrustLockFree == \A j \in ConnectTrustKeys : connectTrustInFlight[j] = "idle"

ConnectTrustInit ==
  /\ connectTrustRequired \in BOOLEAN
  /\ connectTrustCredential = [k \in ConnectTrustKeys |-> "none"]
  /\ connectTrustTrusted = {}
  /\ connectTrustAdmitted = {}
  /\ connectTrustSessions = {}
  /\ connectTrustInFlight = [k \in ConnectTrustKeys |-> "idle"]

ConnectTrustToggle ==
  /\ connectTrustRequired' = ~connectTrustRequired
  /\ UNCHANGED <<connectTrustCredential, connectTrustTrusted, connectTrustAdmitted,
                 connectTrustSessions, connectTrustInFlight>>

ConnectTrustMint(k) ==
  /\ ConnectTrustLockFree
  /\ connectTrustCredential' =
       [connectTrustCredential EXCEPT ![k] =
          IF ~connectTrustRequired THEN "free"
          ELSE IF k \in connectTrustTrusted THEN "known"
          ELSE IF @ \in {"waiting", "denied"} THEN @
          ELSE "waiting"]
  /\ UNCHANGED <<connectTrustRequired, connectTrustTrusted, connectTrustAdmitted,
                 connectTrustSessions, connectTrustInFlight>>

ConnectTrustApprove(k) ==
  /\ connectTrustCredential[k] = "waiting"
  /\ connectTrustTrusted' = connectTrustTrusted \cup {k}
  /\ connectTrustAdmitted' = connectTrustAdmitted \cup {k}
  /\ UNCHANGED <<connectTrustRequired, connectTrustCredential, connectTrustSessions,
                 connectTrustInFlight>>

ConnectTrustDeny(k) ==
  /\ connectTrustCredential[k] = "waiting"
  /\ k \notin connectTrustTrusted
  /\ connectTrustCredential' = [connectTrustCredential EXCEPT ![k] = "denied"]
  /\ UNCHANGED <<connectTrustRequired, connectTrustTrusted, connectTrustAdmitted,
                 connectTrustSessions, connectTrustInFlight>>

ConnectTrustSpend(k) ==
  /\ ConnectTrustLockFree
  /\ \/ connectTrustCredential[k] \in {"free", "known"}
     \/ /\ connectTrustCredential[k] = "waiting"
        /\ k \in connectTrustTrusted
  /\ connectTrustInFlight' =
       [connectTrustInFlight EXCEPT ![k] =
          IF connectTrustCredential[k] = "free" THEN "grandfather" ELSE "known"]
  /\ connectTrustCredential' = [connectTrustCredential EXCEPT ![k] = "none"]
  /\ UNCHANGED <<connectTrustRequired, connectTrustTrusted, connectTrustAdmitted,
                 connectTrustSessions>>

ConnectTrustFinish(k) ==
  /\ connectTrustInFlight[k] # "idle"
  /\ connectTrustTrusted' = connectTrustTrusted \cup {k}
  /\ connectTrustAdmitted' =
       IF connectTrustInFlight[k] = "grandfather"
       THEN connectTrustAdmitted \cup {k}
       ELSE connectTrustAdmitted
  /\ connectTrustSessions' = connectTrustSessions \cup {k}
  /\ connectTrustInFlight' = [connectTrustInFlight EXCEPT ![k] = "idle"]
  /\ UNCHANGED <<connectTrustRequired, connectTrustCredential>>

ConnectTrustRevoke(k) ==
  /\ ConnectTrustLockFree
  /\ connectTrustTrusted' = connectTrustTrusted \ {k}
  /\ connectTrustAdmitted' = connectTrustAdmitted \ {k}
  /\ connectTrustSessions' = connectTrustSessions \ {k}
  /\ connectTrustCredential' =
       [connectTrustCredential EXCEPT ![k] = IF @ = "denied" THEN @ ELSE "none"]
  /\ UNCHANGED <<connectTrustRequired, connectTrustInFlight>>

ConnectTrustExpire(k) ==
  /\ connectTrustCredential[k] # "none"
  /\ connectTrustCredential' = [connectTrustCredential EXCEPT ![k] = "none"]
  /\ UNCHANGED <<connectTrustRequired, connectTrustTrusted, connectTrustAdmitted,
                 connectTrustSessions, connectTrustInFlight>>

ConnectTrustNext ==
  \/ ConnectTrustToggle
  \/ \E k \in ConnectTrustKeys :
       \/ ConnectTrustMint(k)
       \/ ConnectTrustApprove(k)
       \/ ConnectTrustDeny(k)
       \/ ConnectTrustSpend(k)
       \/ ConnectTrustFinish(k)
       \/ ConnectTrustRevoke(k)
       \/ ConnectTrustExpire(k)

ConnectTrustSpec == ConnectTrustInit /\ [][ConnectTrustNext]_connectTrustVars

ConnectTrustTypeOK ==
  /\ connectTrustRequired \in BOOLEAN
  /\ connectTrustCredential \in [ConnectTrustKeys -> ConnectTrustCredentialStates]
  /\ connectTrustTrusted \subseteq ConnectTrustKeys
  /\ connectTrustAdmitted \subseteq ConnectTrustKeys
  /\ connectTrustSessions \subseteq ConnectTrustKeys
  /\ connectTrustInFlight \in [ConnectTrustKeys -> ConnectTrustFlightStates]

ConnectTrustSessionsAdmitted == connectTrustSessions \subseteq connectTrustAdmitted

ConnectTrustTrustedAdmitted == connectTrustTrusted \subseteq connectTrustAdmitted

ConnectTrustOneExchangeAtATime ==
  Cardinality({k \in ConnectTrustKeys : connectTrustInFlight[k] # "idle"}) <= 1
=============================================================================
