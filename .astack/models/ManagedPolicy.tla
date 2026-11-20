---------------------------- MODULE ManagedPolicy ----------------------------
EXTENDS Naturals, FiniteSets

CONSTANTS PolicyThreads, PolicyKeys, PolicyCeiling, PolicyLockedValue, PolicyUserValue

VARIABLES policyPhase, policyCreated, policyMode, policyLegacy, policyQueued,
          policyRunning, policyRunMode, policyConnectAllowed, policyLinked,
          policySessions, policyStored, policyRead

policyVars == <<policyPhase, policyCreated, policyMode, policyLegacy, policyQueued,
                policyRunning, policyRunMode, policyConnectAllowed, policyLinked,
                policySessions, policyStored, policyRead>>

PolicyModes == 0..3
PolicyValues == {PolicyLockedValue, PolicyUserValue}

PolicyThreadVars == <<policyCreated, policyMode, policyLegacy, policyQueued, policyRunning,
                      policyRunMode>>
PolicyConnectVars == <<policyConnectAllowed, policyLinked, policySessions>>
PolicySettingVars == <<policyStored, policyRead>>

PolicyInit ==
  /\ policyPhase = "boot"
  /\ policyCreated = {}
  /\ policyMode = [t \in PolicyThreads |-> 0]
  /\ policyLegacy = {}
  /\ policyQueued = {}
  /\ policyRunning = {}
  /\ policyRunMode = [t \in PolicyThreads |-> 0]
  /\ policyConnectAllowed \in BOOLEAN
  /\ policyLinked \in BOOLEAN
  /\ policySessions \in SUBSET PolicyKeys
  /\ policyStored = PolicyUserValue
  /\ policyRead = PolicyLockedValue

PolicyLegacyThread(t) ==
  /\ policyPhase = "boot"
  /\ t \notin policyCreated
  /\ policyCreated' = policyCreated \cup {t}
  /\ policyMode' = [policyMode EXCEPT ![t] = 3]
  /\ policyLegacy' = policyLegacy \cup {t}
  /\ UNCHANGED <<policyPhase, policyQueued, policyRunning, policyRunMode>>
  /\ UNCHANGED PolicyConnectVars
  /\ UNCHANGED PolicySettingVars

PolicyBoot ==
  /\ policyPhase = "boot"
  /\ policyPhase' = "running"
  /\ policyLinked' = (policyLinked /\ policyConnectAllowed)
  /\ policySessions' = IF policyConnectAllowed THEN policySessions ELSE {}
  /\ UNCHANGED policyConnectAllowed
  /\ UNCHANGED PolicyThreadVars
  /\ UNCHANGED PolicySettingVars

PolicyCreate(t, m) ==
  /\ policyPhase = "running"
  /\ t \notin policyCreated
  /\ m <= PolicyCeiling
  /\ policyCreated' = policyCreated \cup {t}
  /\ policyMode' = [policyMode EXCEPT ![t] = m]
  /\ UNCHANGED <<policyPhase, policyLegacy, policyQueued, policyRunning, policyRunMode>>
  /\ UNCHANGED PolicyConnectVars
  /\ UNCHANGED PolicySettingVars

PolicySetMode(t, m) ==
  /\ policyPhase = "running"
  /\ t \in policyCreated
  /\ m <= PolicyCeiling
  /\ policyMode' = [policyMode EXCEPT ![t] = m]
  /\ policyLegacy' = policyLegacy \ {t}
  /\ UNCHANGED <<policyPhase, policyCreated, policyQueued, policyRunning, policyRunMode>>
  /\ UNCHANGED PolicyConnectVars
  /\ UNCHANGED PolicySettingVars

PolicyEnqueue(t) ==
  /\ t \in policyCreated
  /\ t \notin policyQueued
  /\ policyQueued' = policyQueued \cup {t}
  /\ UNCHANGED <<policyPhase, policyCreated, policyMode, policyLegacy, policyRunning,
                 policyRunMode>>
  /\ UNCHANGED PolicyConnectVars
  /\ UNCHANGED PolicySettingVars

PolicyStart(t) ==
  /\ policyPhase = "running"
  /\ t \in policyQueued
  /\ t \notin policyRunning
  /\ policyMode[t] <= PolicyCeiling
  /\ policyRunning' = policyRunning \cup {t}
  /\ policyQueued' = policyQueued \ {t}
  /\ policyRunMode' = [policyRunMode EXCEPT ![t] = policyMode[t]]
  /\ UNCHANGED <<policyPhase, policyCreated, policyMode, policyLegacy>>
  /\ UNCHANGED PolicyConnectVars
  /\ UNCHANGED PolicySettingVars

PolicyFinish(t) ==
  /\ t \in policyRunning
  /\ policyRunning' = policyRunning \ {t}
  /\ UNCHANGED <<policyPhase, policyCreated, policyMode, policyLegacy, policyQueued,
                 policyRunMode>>
  /\ UNCHANGED PolicyConnectVars
  /\ UNCHANGED PolicySettingVars

PolicyLink ==
  /\ policyPhase = "running"
  /\ policyConnectAllowed
  /\ policyLinked' = TRUE
  /\ UNCHANGED <<policyPhase, policyConnectAllowed, policySessions>>
  /\ UNCHANGED PolicyThreadVars
  /\ UNCHANGED PolicySettingVars

PolicyMint(k) ==
  /\ policyPhase = "running"
  /\ policyConnectAllowed
  /\ policyLinked
  /\ policySessions' = policySessions \cup {k}
  /\ UNCHANGED <<policyPhase, policyConnectAllowed, policyLinked>>
  /\ UNCHANGED PolicyThreadVars
  /\ UNCHANGED PolicySettingVars

PolicyReadSetting ==
  /\ policyPhase = "running"
  /\ policyRead' = PolicyLockedValue
  /\ UNCHANGED <<policyPhase, policyStored>>
  /\ UNCHANGED PolicyThreadVars
  /\ UNCHANGED PolicyConnectVars

PolicyWriteSetting(v) ==
  /\ policyPhase = "running"
  /\ v = PolicyLockedValue
  /\ UNCHANGED <<policyPhase, policyStored, policyRead>>
  /\ UNCHANGED PolicyThreadVars
  /\ UNCHANGED PolicyConnectVars

PolicyNext ==
  \/ PolicyBoot
  \/ PolicyLink
  \/ PolicyReadSetting
  \/ \E v \in PolicyValues : PolicyWriteSetting(v)
  \/ \E k \in PolicyKeys : PolicyMint(k)
  \/ \E t \in PolicyThreads :
       \/ PolicyLegacyThread(t)
       \/ PolicyEnqueue(t)
       \/ PolicyStart(t)
       \/ PolicyFinish(t)
       \/ \E m \in PolicyModes : PolicyCreate(t, m) \/ PolicySetMode(t, m)

PolicySpec == PolicyInit /\ [][PolicyNext]_policyVars

PolicyTypeOK ==
  /\ policyPhase \in {"boot", "running"}
  /\ policyCreated \subseteq PolicyThreads
  /\ policyMode \in [PolicyThreads -> PolicyModes]
  /\ policyLegacy \subseteq policyCreated
  /\ policyQueued \subseteq policyCreated
  /\ policyRunning \subseteq policyCreated
  /\ policyRunMode \in [PolicyThreads -> PolicyModes]
  /\ policyConnectAllowed \in BOOLEAN
  /\ policyLinked \in BOOLEAN
  /\ policySessions \subseteq PolicyKeys
  /\ policyStored \in PolicyValues
  /\ policyRead \in PolicyValues

PolicyRunsUnderCeiling == \A t \in policyRunning : policyRunMode[t] <= PolicyCeiling

PolicyAboveCeilingIsLegacy ==
  \A t \in policyCreated : policyMode[t] > PolicyCeiling => t \in policyLegacy

PolicyConnectOff ==
  (policyPhase = "running" /\ ~policyConnectAllowed) => (~policyLinked /\ policySessions = {})

PolicyLockedRead == policyRead = PolicyLockedValue

PolicyUserValueKept == policyStored = PolicyUserValue
=============================================================================
