----------------------- MODULE PublicReleaseBoundary -----------------------
EXTENDS Naturals

VARIABLES mainWf, mainRm, pr, ciCheck

vars == <<mainWf, mainRm, pr, ciCheck>>

WorkflowDomain == [
  hasSecret : BOOLEAN,
  untrusted : BOOLEAN,
  envValid : BOOLEAN,
  callSecrets : BOOLEAN,
  inheritSafe : BOOLEAN
]

ReadmeDomain == [
  present : BOOLEAN,
  blocks : 0..2,
  malformed : BOOLEAN,
  outsideLeak : BOOLEAN
]

SecretsGate(wf) ==
  /\ ~wf.callSecrets
  /\ (~wf.hasSecret \/ (~wf.untrusted /\ wf.envValid /\ wf.inheritSafe))

CreditGate(rm) ==
  /\ rm.present
  /\ rm.blocks = 1
  /\ ~rm.malformed
  /\ ~rm.outsideLeak

SafeWf == [
  hasSecret |-> TRUE,
  untrusted |-> FALSE,
  envValid |-> TRUE,
  callSecrets |-> FALSE,
  inheritSafe |-> TRUE
]

SafeRm == [
  present |-> TRUE,
  blocks |-> 1,
  malformed |-> FALSE,
  outsideLeak |-> FALSE
]

IdlePr == [wf |-> SafeWf, rm |-> SafeRm]

Init ==
  /\ mainWf = SafeWf
  /\ mainRm = SafeRm
  /\ pr = IdlePr
  /\ ciCheck = "idle"

OpenPr ==
  /\ ciCheck = "idle"
  /\ \E wf \in WorkflowDomain, rm \in ReadmeDomain :
        pr' = [wf |-> wf, rm |-> rm]
  /\ ciCheck' = "pending"
  /\ UNCHANGED <<mainWf, mainRm>>

CheckPr ==
  /\ ciCheck = "pending"
  /\ ciCheck' = IF /\ SecretsGate(pr.wf)
                   /\ CreditGate(pr.rm)
                THEN "pass" ELSE "fail"
  /\ UNCHANGED <<mainWf, mainRm, pr>>

MergePr ==
  /\ ciCheck = "pass"
  /\ mainWf' = pr.wf
  /\ mainRm' = pr.rm
  /\ pr' = IdlePr
  /\ ciCheck' = "idle"

RejectPr ==
  /\ ciCheck = "fail"
  /\ pr' = IdlePr
  /\ ciCheck' = "idle"
  /\ UNCHANGED <<mainWf, mainRm>>

Next == OpenPr \/ CheckPr \/ MergePr \/ RejectPr
Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ mainWf \in WorkflowDomain
  /\ mainRm \in ReadmeDomain
  /\ pr \in [wf : WorkflowDomain, rm : ReadmeDomain]
  /\ ciCheck \in {"idle", "pending", "pass", "fail"}

MainSecretsScoped == SecretsGate(mainWf)
MainCreditBounded == CreditGate(mainRm)
UntrustedNeverGetsSecrets ==
  (ciCheck = "pass" /\ pr.wf.untrusted) => ~pr.wf.hasSecret
=============================================================================
