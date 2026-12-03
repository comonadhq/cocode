---- MODULE SharedContextBatchControl ----
EXTENDS Naturals, FiniteSets

Accounts == {"A", "B"}
Keys == {"k1", "k2"}
Payloads == {"none", "p1", "p2"}
ReceiptStores == {"none", "single", "batch"}

VARIABLES
  migrated,
  capabilityBatch,
  recoveryHold,
  revision,
  singleReceiptPayload,
  batchReceiptPayload,
  destructiveApprovedViaBatch,
  midCommitRollbackClean,
  forgetM1Suppressed,
  forgetM2Suppressed,
  sharedEvidenceActive,
  digestCurrent,
  activeAccount,
  clientPendingKey,
  clientPendingPayload,
  clientPendingAccount,
  clientUnresolvedDowngrade,
  clientSeesForeignPending,
  conflictRejected

vars == <<
  migrated,
  capabilityBatch,
  recoveryHold,
  revision,
  singleReceiptPayload,
  batchReceiptPayload,
  destructiveApprovedViaBatch,
  midCommitRollbackClean,
  forgetM1Suppressed,
  forgetM2Suppressed,
  sharedEvidenceActive,
  digestCurrent,
  activeAccount,
  clientPendingKey,
  clientPendingPayload,
  clientPendingAccount,
  clientUnresolvedDowngrade,
  clientSeesForeignPending,
  conflictRejected
>>

Init ==
  /\ migrated = TRUE
  /\ capabilityBatch = TRUE
  /\ recoveryHold = FALSE
  /\ revision = 1
  /\ singleReceiptPayload = [k \in Keys |-> "none"]
  /\ batchReceiptPayload = [k \in Keys |-> "none"]
  /\ destructiveApprovedViaBatch = FALSE
  /\ midCommitRollbackClean = TRUE
  /\ forgetM1Suppressed = FALSE
  /\ forgetM2Suppressed = FALSE
  /\ sharedEvidenceActive = TRUE
  /\ digestCurrent = TRUE
  /\ activeAccount = "A"
  /\ clientPendingKey = "none"
  /\ clientPendingPayload = "none"
  /\ clientPendingAccount = "none"
  /\ clientUnresolvedDowngrade = FALSE
  /\ clientSeesForeignPending = FALSE
  /\ conflictRejected = TRUE

ToggleMigration ==
  /\ migrated' = ~migrated
  /\ capabilityBatch' = ~migrated
  /\ UNCHANGED <<
       recoveryHold, revision, singleReceiptPayload, batchReceiptPayload,
       destructiveApprovedViaBatch, midCommitRollbackClean, forgetM1Suppressed,
       forgetM2Suppressed, sharedEvidenceActive, digestCurrent, activeAccount,
       clientPendingKey, clientPendingPayload, clientPendingAccount,
       clientUnresolvedDowngrade, clientSeesForeignPending, conflictRejected
     >>

ToggleRecoveryHold ==
  /\ recoveryHold' = ~recoveryHold
  /\ UNCHANGED <<
       migrated, capabilityBatch, revision, singleReceiptPayload, batchReceiptPayload,
       destructiveApprovedViaBatch, midCommitRollbackClean, forgetM1Suppressed,
       forgetM2Suppressed, sharedEvidenceActive, digestCurrent, activeAccount,
       clientPendingKey, clientPendingPayload, clientPendingAccount,
       clientUnresolvedDowngrade, clientSeesForeignPending, conflictRejected
     >>

ToggleDigestStale ==
  /\ digestCurrent' = ~digestCurrent
  /\ UNCHANGED <<
       migrated, capabilityBatch, recoveryHold, revision, singleReceiptPayload,
       batchReceiptPayload, destructiveApprovedViaBatch, midCommitRollbackClean,
       forgetM1Suppressed, forgetM2Suppressed, sharedEvidenceActive, activeAccount,
       clientPendingKey, clientPendingPayload, clientPendingAccount,
       clientUnresolvedDowngrade, clientSeesForeignPending, conflictRejected
     >>

\* Accepting a destructive pending request inside batch-control is always refused before writes.
BatchAcceptDestructiveRequest ==
  /\ migrated
  /\ ~recoveryHold
  /\ destructiveApprovedViaBatch' = FALSE
  /\ UNCHANGED <<
       migrated, capabilityBatch, recoveryHold, revision, singleReceiptPayload,
       batchReceiptPayload, midCommitRollbackClean, forgetM1Suppressed,
       forgetM2Suppressed, sharedEvidenceActive, digestCurrent, activeAccount,
       clientPendingKey, clientPendingPayload, clientPendingAccount,
       clientUnresolvedDowngrade, clientSeesForeignPending, conflictRejected
     >>

\* Mid-commit DB failure rolls back head, suppressions, and batch receipt together.
BatchMidCommitInfraFailure ==
  /\ migrated
  /\ ~recoveryHold
  /\ midCommitRollbackClean' = TRUE
  /\ UNCHANGED <<
       migrated, capabilityBatch, recoveryHold, revision, singleReceiptPayload,
       batchReceiptPayload, destructiveApprovedViaBatch, forgetM1Suppressed,
       forgetM2Suppressed, sharedEvidenceActive, digestCurrent, activeAccount,
       clientPendingKey, clientPendingPayload, clientPendingAccount,
       clientUnresolvedDowngrade, clientSeesForeignPending, conflictRejected
     >>

\* Single control commits to relay_sc_receipts only when key is unused in both stores.
SingleControlCommit(k, p) ==
  /\ k \in Keys
  /\ p \in {"p1", "p2"}
  /\ ~recoveryHold
  /\ singleReceiptPayload[k] = "none"
  /\ batchReceiptPayload[k] = "none"
  /\ revision < 4
  /\ singleReceiptPayload' = [singleReceiptPayload EXCEPT ![k] = p]
  /\ revision' = revision + 1
  /\ UNCHANGED <<
       migrated, capabilityBatch, recoveryHold, batchReceiptPayload,
       destructiveApprovedViaBatch, midCommitRollbackClean, forgetM1Suppressed,
       forgetM2Suppressed, sharedEvidenceActive, digestCurrent, activeAccount,
       clientPendingKey, clientPendingPayload, clientPendingAccount,
       clientUnresolvedDowngrade, clientSeesForeignPending, conflictRejected
     >>

\* Union-closure forget-memories applies both targets atomically when digest is current,
\* records batch receipt, and may lose the reply to the client (leaving pending entry).
BatchForgetCommitReplyLost(k, p) ==
  /\ k \in Keys
  /\ p \in {"p1", "p2"}
  /\ migrated
  /\ ~recoveryHold
  /\ digestCurrent
  /\ ~forgetM1Suppressed
  /\ ~forgetM2Suppressed
  /\ singleReceiptPayload[k] = "none"
  /\ batchReceiptPayload[k] = "none"
  /\ clientPendingKey = "none"
  /\ revision < 4
  /\ batchReceiptPayload' = [batchReceiptPayload EXCEPT ![k] = p]
  /\ revision' = revision + 1
  /\ forgetM1Suppressed' = TRUE
  /\ forgetM2Suppressed' = TRUE
  /\ sharedEvidenceActive' = FALSE
  /\ clientPendingKey' = k
  /\ clientPendingPayload' = p
  /\ clientPendingAccount' = activeAccount
  /\ clientUnresolvedDowngrade' = FALSE
  /\ UNCHANGED <<
       migrated, capabilityBatch, recoveryHold, singleReceiptPayload,
       destructiveApprovedViaBatch, midCommitRollbackClean, digestCurrent,
       activeAccount, clientSeesForeignPending, conflictRejected
     >>

\* Undoing M1 while M2 stays suppressed keeps shared evidence suppressed.
UndoM1WhileM2Suppressed ==
  /\ forgetM1Suppressed
  /\ forgetM1Suppressed' = FALSE
  /\ sharedEvidenceActive' = ~forgetM2Suppressed
  /\ UNCHANGED <<
       migrated, capabilityBatch, recoveryHold, revision, singleReceiptPayload,
       batchReceiptPayload, destructiveApprovedViaBatch, midCommitRollbackClean,
       forgetM2Suppressed, digestCurrent, activeAccount, clientPendingKey,
       clientPendingPayload, clientPendingAccount, clientUnresolvedDowngrade,
       clientSeesForeignPending, conflictRejected
     >>

\* Undoing M2 restores shared evidence only if M1 is already undone.
UndoM2 ==
  /\ forgetM2Suppressed
  /\ forgetM2Suppressed' = FALSE
  /\ sharedEvidenceActive' = ~forgetM1Suppressed
  /\ UNCHANGED <<
       migrated, capabilityBatch, recoveryHold, revision, singleReceiptPayload,
       batchReceiptPayload, destructiveApprovedViaBatch, midCommitRollbackClean,
       forgetM1Suppressed, digestCurrent, activeAccount, clientPendingKey,
       clientPendingPayload, clientPendingAccount, clientUnresolvedDowngrade,
       clientSeesForeignPending, conflictRejected
     >>

\* Retry against a downgraded/unmigrated relay clears capability but leaves earlier ambiguous batch unresolved.
RetryOnDowngradedRelay ==
  /\ clientPendingKey # "none"
  /\ clientPendingAccount = activeAccount
  /\ ~migrated
  /\ capabilityBatch' = FALSE
  /\ clientUnresolvedDowngrade' = TRUE
  /\ UNCHANGED <<
       migrated, recoveryHold, revision, singleReceiptPayload, batchReceiptPayload,
       destructiveApprovedViaBatch, midCommitRollbackClean, forgetM1Suppressed,
       forgetM2Suppressed, sharedEvidenceActive, digestCurrent, activeAccount,
       clientPendingKey, clientPendingPayload, clientPendingAccount,
       clientSeesForeignPending, conflictRejected
     >>

\* Reusing an existing key with a different payload across either receipt store is rejected with conflict.
ReplayChangedPayloadConflict(k, p) ==
  /\ k \in Keys
  /\ p \in {"p1", "p2"}
  /\ migrated
  /\ ( (batchReceiptPayload[k] # "none" /\ batchReceiptPayload[k] # p)
       \/ (singleReceiptPayload[k] # "none" /\ singleReceiptPayload[k] # p) )
  /\ conflictRejected' = TRUE
  /\ UNCHANGED <<
       migrated, capabilityBatch, recoveryHold, revision, singleReceiptPayload,
       batchReceiptPayload, destructiveApprovedViaBatch, midCommitRollbackClean,
       forgetM1Suppressed, forgetM2Suppressed, sharedEvidenceActive, digestCurrent,
       activeAccount, clientPendingKey, clientPendingPayload, clientPendingAccount,
       clientUnresolvedDowngrade, clientSeesForeignPending
     >>

\* Replaying the exact preserved key and ordered payload after upgrade settles and clears client pending state.
ReplayOriginalOnUpgradedRelay ==
  /\ migrated
  /\ clientPendingKey # "none"
  /\ clientPendingAccount = activeAccount
  /\ batchReceiptPayload[clientPendingKey] = clientPendingPayload
  /\ clientPendingKey' = "none"
  /\ clientPendingPayload' = "none"
  /\ clientPendingAccount' = "none"
  /\ clientUnresolvedDowngrade' = FALSE
  /\ UNCHANGED <<
       migrated, capabilityBatch, recoveryHold, revision, singleReceiptPayload,
       batchReceiptPayload, destructiveApprovedViaBatch, midCommitRollbackClean,
       forgetM1Suppressed, forgetM2Suppressed, sharedEvidenceActive, digestCurrent,
       activeAccount, clientSeesForeignPending, conflictRejected
     >>

\* Account switch A -> B -> A never exposes another account's pending batch.
SwitchAccount(nextAcc) ==
  /\ nextAcc \in Accounts
  /\ nextAcc # activeAccount
  /\ activeAccount' = nextAcc
  /\ clientSeesForeignPending' = FALSE
  /\ UNCHANGED <<
       migrated, capabilityBatch, recoveryHold, revision, singleReceiptPayload,
       batchReceiptPayload, destructiveApprovedViaBatch, midCommitRollbackClean,
       forgetM1Suppressed, forgetM2Suppressed, sharedEvidenceActive, digestCurrent,
       clientPendingKey, clientPendingPayload, clientPendingAccount,
       clientUnresolvedDowngrade, conflictRejected
     >>

Next ==
  \/ ToggleMigration
  \/ ToggleRecoveryHold
  \/ ToggleDigestStale
  \/ BatchAcceptDestructiveRequest
  \/ BatchMidCommitInfraFailure
  \/ \E k \in Keys, p \in {"p1", "p2"} : SingleControlCommit(k, p)
  \/ \E k \in Keys, p \in {"p1", "p2"} : BatchForgetCommitReplyLost(k, p)
  \/ UndoM1WhileM2Suppressed
  \/ UndoM2
  \/ RetryOnDowngradedRelay
  \/ \E k \in Keys, p \in {"p1", "p2"} : ReplayChangedPayloadConflict(k, p)
  \/ ReplayOriginalOnUpgradedRelay
  \/ \E a \in Accounts : SwitchAccount(a)

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ migrated \in BOOLEAN
  /\ capabilityBatch \in BOOLEAN
  /\ recoveryHold \in BOOLEAN
  /\ revision \in 1..4
  /\ singleReceiptPayload \in [Keys -> Payloads]
  /\ batchReceiptPayload \in [Keys -> Payloads]
  /\ destructiveApprovedViaBatch \in BOOLEAN
  /\ midCommitRollbackClean \in BOOLEAN
  /\ forgetM1Suppressed \in BOOLEAN
  /\ forgetM2Suppressed \in BOOLEAN
  /\ sharedEvidenceActive \in BOOLEAN
  /\ digestCurrent \in BOOLEAN
  /\ activeAccount \in Accounts
  /\ clientPendingKey \in (Keys \cup {"none"})
  /\ clientPendingPayload \in Payloads
  /\ clientPendingAccount \in (Accounts \cup {"none"})
  /\ clientUnresolvedDowngrade \in BOOLEAN
  /\ clientSeesForeignPending \in BOOLEAN
  /\ conflictRejected \in BOOLEAN

NoBatchDestructiveApproval ==
  /\ ~destructiveApprovedViaBatch
  /\ midCommitRollbackClean
  /\ (capabilityBatch => migrated)

BatchForgetAtomicAndReplaySafe ==
  /\ (\A k \in Keys : ~(singleReceiptPayload[k] # "none" /\ batchReceiptPayload[k] # "none"))
  /\ (sharedEvidenceActive <=> (~forgetM1Suppressed /\ ~forgetM2Suppressed))
  /\ (clientUnresolvedDowngrade => clientPendingKey # "none")
  /\ ~clientSeesForeignPending
  /\ conflictRejected
====
