--------------------- MODULE SharedContextThreadCapture ---------------------
EXTENDS Integers, FiniteSets

CONSTANTS Threads, MaxRev, MaxExclusions

VARIABLES rev, policy, serverSyncedRev, serverPolicy, recoveryHold,
          relayFenceDropped, savedPolicy, currentUnit, legacyUnit, badStage,
          badPublish, badHoldUpload, leakedExcludedUnit

vars == <<rev, policy, serverSyncedRev, serverPolicy, recoveryHold,
          relayFenceDropped, savedPolicy, currentUnit, legacyUnit, badStage,
          badPublish, badHoldUpload, leakedExcludedUnit>>

Revs == 0..MaxRev
PolicyStates == {"absent", "excluded", "reenabled"}
AbsentPolicy == [state |-> "absent", changedAt |-> 0, lastExcludedAt |-> 0]
InitPolicies == [t \in Threads |-> AbsentPolicy]
NoUnit == [present |-> FALSE, thread |-> CHOOSE t \in Threads : TRUE,
           policyRev |-> 0, excludedAtCapture |-> FALSE, phase |-> "queued"]

ActiveExcludedCount ==
  Cardinality({t \in Threads : policy[t].state = "excluded"})

FenceBaseAllows(p, policyRev) ==
  \/ p.state = "absent"
  \/ /\ p.state = "reenabled"
     /\ policyRev > p.lastExcludedAt

FenceAllows(p, policyRev) ==
  /\ FenceBaseAllows(p, policyRev)
  /\ (p.state = "reenabled" => policyRev >= p.changedAt)

Init ==
  /\ rev = 0
  /\ policy = InitPolicies
  /\ serverSyncedRev = 0
  /\ serverPolicy = InitPolicies
  /\ recoveryHold = FALSE
  /\ relayFenceDropped = FALSE
  /\ savedPolicy = InitPolicies
  /\ currentUnit = NoUnit
  /\ legacyUnit = NoUnit
  /\ badStage = FALSE
  /\ badPublish = FALSE
  /\ badHoldUpload = FALSE
  /\ leakedExcludedUnit = FALSE

DisableThread(t) ==
  /\ ~relayFenceDropped
  /\ rev < MaxRev
  /\ policy[t].state # "excluded"
  /\ ActiveExcludedCount < MaxExclusions
  /\ rev' = rev + 1
  /\ policy' = [policy EXCEPT ![t] = [state |-> "excluded",
                                      changedAt |-> rev + 1,
                                      lastExcludedAt |-> rev + 1]]
  /\ UNCHANGED <<serverSyncedRev, serverPolicy, recoveryHold,
                 relayFenceDropped, savedPolicy, currentUnit, legacyUnit,
                 badStage, badPublish, badHoldUpload, leakedExcludedUnit>>

EnableThread(t) ==
  /\ ~relayFenceDropped
  /\ rev < MaxRev
  /\ policy[t].state = "excluded"
  /\ rev' = rev + 1
  /\ policy' = [policy EXCEPT ![t] = [state |-> "reenabled",
                                      changedAt |-> rev + 1,
                                      lastExcludedAt |-> policy[t].lastExcludedAt]]
  /\ UNCHANGED <<serverSyncedRev, serverPolicy, recoveryHold,
                 relayFenceDropped, savedPolicy, currentUnit, legacyUnit,
                 badStage, badPublish, badHoldUpload, leakedExcludedUnit>>

OtherAccountControl ==
  /\ ~relayFenceDropped
  /\ rev < MaxRev
  /\ rev' = rev + 1
  /\ UNCHANGED <<policy, serverSyncedRev, serverPolicy, recoveryHold,
                 relayFenceDropped, savedPolicy, currentUnit, legacyUnit,
                 badStage, badPublish, badHoldUpload, leakedExcludedUnit>>

SyncCurrentServer ==
  /\ ~(recoveryHold /\ \E t \in Threads :
         \/ (serverPolicy[t].state # "absent" /\ policy[t].state = "absent")
         \/ (serverPolicy[t].state # "absent" /\
             (policy[t].lastExcludedAt < serverPolicy[t].lastExcludedAt \/
              policy[t].changedAt < serverPolicy[t].changedAt))
         \/ (serverPolicy[t].state = "excluded" /\
             policy[t].state = "reenabled" /\
             policy[t].changedAt <= serverPolicy[t].lastExcludedAt))
  /\ serverSyncedRev' = rev
  /\ serverPolicy' = policy
  /\ recoveryHold' = FALSE
  /\ UNCHANGED <<rev, policy, relayFenceDropped, savedPolicy, currentUnit,
                 legacyUnit, badStage, badPublish, badHoldUpload,
                 leakedExcludedUnit>>

RestoreRollback ==
  /\ ~recoveryHold
  /\ ~relayFenceDropped
  /\ recoveryHold' = TRUE
  /\ serverSyncedRev' = 0
  /\ UNCHANGED <<rev, policy, serverPolicy, relayFenceDropped, savedPolicy,
                 currentUnit, legacyUnit, badStage, badPublish, badHoldUpload,
                 leakedExcludedUnit>>

RestorePrePolicyBackup ==
  /\ ~recoveryHold
  /\ ~relayFenceDropped
  /\ \E t \in Threads : serverPolicy[t].state # "absent"
  /\ recoveryHold' = TRUE
  /\ serverSyncedRev' = 0
  /\ relayFenceDropped' = TRUE
  /\ savedPolicy' = policy
  /\ policy' = InitPolicies
  /\ UNCHANGED <<rev, serverPolicy, currentUnit, legacyUnit, badStage,
                 badPublish, badHoldUpload, leakedExcludedUnit>>

RestoreOlderReenableBackup(t) ==
  /\ ~recoveryHold
  /\ ~relayFenceDropped
  /\ policy[t].state = "excluded"
  /\ serverPolicy[t].state = "excluded"
  /\ serverPolicy[t].lastExcludedAt >= 3
  /\ recoveryHold' = TRUE
  /\ serverSyncedRev' = 0
  /\ relayFenceDropped' = TRUE
  /\ savedPolicy' = policy
  /\ policy' = [policy EXCEPT ![t] = [state |-> "reenabled",
                                      changedAt |-> 2,
                                      lastExcludedAt |-> 1]]
  /\ UNCHANGED <<rev, serverPolicy, currentUnit, legacyUnit, badStage,
                 badPublish, badHoldUpload, leakedExcludedUnit>>

RestoreOlderExcludedBackup(t) ==
  /\ ~recoveryHold
  /\ ~relayFenceDropped
  /\ policy[t].state = "excluded"
  /\ serverPolicy[t].state = "excluded"
  /\ serverPolicy[t].lastExcludedAt >= 3
  /\ recoveryHold' = TRUE
  /\ serverSyncedRev' = 0
  /\ relayFenceDropped' = TRUE
  /\ savedPolicy' = policy
  /\ policy' = [policy EXCEPT ![t] = [state |-> "excluded",
                                      changedAt |-> 1,
                                      lastExcludedAt |-> 1]]
  /\ UNCHANGED <<rev, serverPolicy, currentUnit, legacyUnit, badStage,
                 badPublish, badHoldUpload, leakedExcludedUnit>>

ReconcileRestoredFences ==
  /\ relayFenceDropped
  /\ policy' = savedPolicy
  /\ savedPolicy' = InitPolicies
  /\ relayFenceDropped' = FALSE
  /\ UNCHANGED <<rev, serverSyncedRev, serverPolicy, recoveryHold, currentUnit,
                 legacyUnit, badStage, badPublish, badHoldUpload,
                 leakedExcludedUnit>>

CurrentCapture(t) ==
  /\ ~currentUnit.present
  /\ ~recoveryHold
  /\ serverPolicy[t].state # "excluded"
  /\ currentUnit' = [present |-> TRUE,
                     thread |-> t,
                     policyRev |-> serverSyncedRev,
                     excludedAtCapture |-> (policy[t].state = "excluded" \/ (relayFenceDropped /\ savedPolicy[t].state = "excluded")),
                     phase |-> "queued"]
  /\ UNCHANGED <<rev, policy, serverSyncedRev, serverPolicy, recoveryHold,
                 relayFenceDropped, savedPolicy, legacyUnit, badStage,
                 badPublish, badHoldUpload, leakedExcludedUnit>>

CurrentStage ==
  /\ currentUnit.present
  /\ currentUnit.phase = "queued"
  /\ ~recoveryHold
  /\ FenceAllows(serverPolicy[currentUnit.thread], currentUnit.policyRev)
  /\ FenceAllows(policy[currentUnit.thread], currentUnit.policyRev)
  /\ currentUnit' = [currentUnit EXCEPT !.phase = "staged"]
  /\ badStage' = (badStage \/ policy[currentUnit.thread].state = "excluded"
                  \/ (relayFenceDropped /\ savedPolicy[currentUnit.thread].state = "excluded"))
  /\ badHoldUpload' = (badHoldUpload \/ recoveryHold \/ relayFenceDropped)
  /\ UNCHANGED <<rev, policy, serverSyncedRev, serverPolicy, recoveryHold,
                 relayFenceDropped, savedPolicy, legacyUnit, badPublish,
                 leakedExcludedUnit>>

CurrentPublish ==
  /\ currentUnit.present
  /\ currentUnit.phase = "staged"
  /\ ~recoveryHold
  /\ FenceAllows(serverPolicy[currentUnit.thread], currentUnit.policyRev)
  /\ FenceAllows(policy[currentUnit.thread], currentUnit.policyRev)
  /\ currentUnit' = NoUnit
  /\ badPublish' = (badPublish \/ policy[currentUnit.thread].state = "excluded"
                    \/ (relayFenceDropped /\ savedPolicy[currentUnit.thread].state = "excluded"))
  /\ badHoldUpload' = (badHoldUpload \/ recoveryHold \/ relayFenceDropped)
  /\ leakedExcludedUnit' = (leakedExcludedUnit \/ currentUnit.excludedAtCapture)
  /\ UNCHANGED <<rev, policy, serverSyncedRev, serverPolicy, recoveryHold,
                 relayFenceDropped, savedPolicy, legacyUnit, badStage>>

CurrentDrop ==
  /\ currentUnit.present
  /\ currentUnit' = NoUnit
  /\ UNCHANGED <<rev, policy, serverSyncedRev, serverPolicy, recoveryHold,
                 relayFenceDropped, savedPolicy, legacyUnit, badStage,
                 badPublish, badHoldUpload, leakedExcludedUnit>>

LegacyCapture(t, r) ==
  /\ ~legacyUnit.present
  /\ r \in 0..rev
  /\ legacyUnit' = [present |-> TRUE,
                    thread |-> t,
                    policyRev |-> r,
                    excludedAtCapture |-> (policy[t].state = "excluded" \/ (relayFenceDropped /\ savedPolicy[t].state = "excluded")),
                    phase |-> "queued"]
  /\ UNCHANGED <<rev, policy, serverSyncedRev, serverPolicy, recoveryHold,
                 relayFenceDropped, savedPolicy, currentUnit, badStage,
                 badPublish, badHoldUpload, leakedExcludedUnit>>

LegacyStage ==
  /\ legacyUnit.present
  /\ legacyUnit.phase = "queued"
  /\ ~relayFenceDropped
  /\ FenceBaseAllows(policy[legacyUnit.thread], legacyUnit.policyRev)
  /\ (policy[legacyUnit.thread].state = "reenabled" => legacyUnit.policyRev >= policy[legacyUnit.thread].changedAt)
  /\ legacyUnit' = [legacyUnit EXCEPT !.phase = "staged"]
  /\ badStage' = (badStage \/ policy[legacyUnit.thread].state = "excluded")
  /\ leakedExcludedUnit' = (leakedExcludedUnit \/ legacyUnit.excludedAtCapture)
  /\ UNCHANGED <<rev, policy, serverSyncedRev, serverPolicy, recoveryHold,
                 relayFenceDropped, savedPolicy, currentUnit, badPublish,
                 badHoldUpload>>

LegacyPublish ==
  /\ legacyUnit.present
  /\ legacyUnit.phase = "staged"
  /\ ~relayFenceDropped
  /\ FenceAllows(policy[legacyUnit.thread], legacyUnit.policyRev)
  /\ legacyUnit' = NoUnit
  /\ badPublish' = (badPublish \/ policy[legacyUnit.thread].state = "excluded")
  /\ leakedExcludedUnit' = (leakedExcludedUnit \/ legacyUnit.excludedAtCapture)
  /\ UNCHANGED <<rev, policy, serverSyncedRev, serverPolicy, recoveryHold,
                 relayFenceDropped, savedPolicy, currentUnit, badStage,
                 badHoldUpload>>

LegacyDrop ==
  /\ legacyUnit.present
  /\ legacyUnit' = NoUnit
  /\ UNCHANGED <<rev, policy, serverSyncedRev, serverPolicy, recoveryHold,
                 relayFenceDropped, savedPolicy, currentUnit, badStage,
                 badPublish, badHoldUpload, leakedExcludedUnit>>

Next ==
  \/ \E t \in Threads : DisableThread(t)
  \/ \E t \in Threads : EnableThread(t)
  \/ OtherAccountControl
  \/ SyncCurrentServer
  \/ RestoreRollback
  \/ RestorePrePolicyBackup
  \/ \E t \in Threads : RestoreOlderReenableBackup(t)
  \/ \E t \in Threads : RestoreOlderExcludedBackup(t)
  \/ ReconcileRestoredFences
  \/ \E t \in Threads : CurrentCapture(t)
  \/ CurrentStage
  \/ CurrentPublish
  \/ CurrentDrop
  \/ \E t \in Threads, r \in Revs : LegacyCapture(t, r)
  \/ LegacyStage
  \/ LegacyPublish
  \/ LegacyDrop

Spec == Init /\ [][Next]_vars

PolicyRecord == [state : PolicyStates, changedAt : Revs, lastExcludedAt : Revs]
UnitRecord == [present : BOOLEAN, thread : Threads, policyRev : Revs,
               excludedAtCapture : BOOLEAN, phase : {"queued", "staged"}]

TypeOK ==
  /\ rev \in Revs
  /\ policy \in [Threads -> PolicyRecord]
  /\ serverSyncedRev \in Revs
  /\ serverPolicy \in [Threads -> PolicyRecord]
  /\ recoveryHold \in BOOLEAN
  /\ relayFenceDropped \in BOOLEAN
  /\ savedPolicy \in [Threads -> PolicyRecord]
  /\ currentUnit \in UnitRecord
  /\ legacyUnit \in UnitRecord
  /\ badStage \in BOOLEAN
  /\ badPublish \in BOOLEAN
  /\ badHoldUpload \in BOOLEAN
  /\ leakedExcludedUnit \in BOOLEAN

PolicyMonotonic ==
  \A t \in Threads :
    \/ (policy[t].state = "absent" /\ policy[t].changedAt = 0 /\ policy[t].lastExcludedAt = 0)
    \/ (policy[t].state = "excluded" /\ policy[t].lastExcludedAt > 0 /\ policy[t].changedAt = policy[t].lastExcludedAt)
    \/ (policy[t].state = "reenabled" /\ policy[t].lastExcludedAt > 0 /\ policy[t].changedAt > policy[t].lastExcludedAt)

ExclusionCapHolds == ActiveExcludedCount <= MaxExclusions
NoStageWhileExcluded == ~badStage
NoPublishWhileExcluded == ~badPublish
NoUploadDuringRecoveryHold == ~badHoldUpload
NoExcludedIntervalLeak == ~leakedExcludedUnit
=============================================================================
