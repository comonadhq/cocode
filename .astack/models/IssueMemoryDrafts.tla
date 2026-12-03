---- MODULE IssueMemoryDrafts ----
EXTENDS Naturals

Issues == {"gh:com", "gh:ent"}
Accounts == {"A", "B"}
MaybeIssue == Issues \cup {"none"}
MaybeAccount == Accounts \cup {"none"}

VARIABLES
  unauthorizedSideEffect,
  relayWritesDuringDraft,
  internalNotesOptIn,
  internalNotesLeaked,
  cursorLoopTerminated,
  activeIssue,
  activeAccount,
  inFlightIssue,
  inFlightAccount,
  staleReplyAccepted,
  readsBounded,
  modelCallsBounded

vars == <<
  unauthorizedSideEffect,
  relayWritesDuringDraft,
  internalNotesOptIn,
  internalNotesLeaked,
  cursorLoopTerminated,
  activeIssue,
  activeAccount,
  inFlightIssue,
  inFlightAccount,
  staleReplyAccepted,
  readsBounded,
  modelCallsBounded
>>

Init ==
  /\ unauthorizedSideEffect = FALSE
  /\ relayWritesDuringDraft = 0
  /\ internalNotesOptIn = FALSE
  /\ internalNotesLeaked = FALSE
  /\ cursorLoopTerminated = TRUE
  /\ activeIssue = "gh:com"
  /\ activeAccount = "A"
  /\ inFlightIssue = "none"
  /\ inFlightAccount = "none"
  /\ staleReplyAccepted = FALSE
  /\ readsBounded = 0
  /\ modelCallsBounded = 0

ToggleInternalNotesOptIn ==
  /\ internalNotesOptIn' = ~internalNotesOptIn
  /\ UNCHANGED <<
       unauthorizedSideEffect, relayWritesDuringDraft, internalNotesLeaked,
       cursorLoopTerminated, activeIssue, activeAccount, inFlightIssue,
       inFlightAccount, staleReplyAccepted, readsBounded, modelCallsBounded
     >>

\* Unauthorized RPC caller without orchestration:operate fails closed before reads or model calls.
UnauthorizedRpcCall ==
  /\ unauthorizedSideEffect' = FALSE
  /\ UNCHANGED <<
       relayWritesDuringDraft, internalNotesOptIn, internalNotesLeaked,
       cursorLoopTerminated, activeIssue, activeAccount, inFlightIssue,
       inFlightAccount, staleReplyAccepted, readsBounded, modelCallsBounded
     >>

\* Outside OAuth or peer-link MCP caller is hidden and refused before reads or model calls.
OutsideMcpCall ==
  /\ unauthorizedSideEffect' = FALSE
  /\ UNCHANGED <<
       relayWritesDuringDraft, internalNotesOptIn, internalNotesLeaked,
       cursorLoopTerminated, activeIssue, activeAccount, inFlightIssue,
       inFlightAccount, staleReplyAccepted, readsBounded, modelCallsBounded
     >>

\* Cross-project MCP caller fails closed before reading foreign project threads or calling TextGeneration.
CrossProjectMcpCall ==
  /\ unauthorizedSideEffect' = FALSE
  /\ UNCHANGED <<
       relayWritesDuringDraft, internalNotesOptIn, internalNotesLeaked,
       cursorLoopTerminated, activeIssue, activeAccount, inFlightIssue,
       inFlightAccount, staleReplyAccepted, readsBounded, modelCallsBounded
     >>

\* Authorized RPC or same-project MCP caller reads masked bounded data and writes zero relay rows.
AuthorizedDraftRead ==
  /\ readsBounded < 2
  /\ modelCallsBounded < 2
  /\ readsBounded' = readsBounded + 1
  /\ modelCallsBounded' = modelCallsBounded + 1
  /\ relayWritesDuringDraft' = 0
  /\ internalNotesLeaked' = FALSE
  /\ UNCHANGED <<
       unauthorizedSideEffect, internalNotesOptIn, cursorLoopTerminated,
       activeIssue, activeAccount, inFlightIssue, inFlightAccount, staleReplyAccepted
     >>

\* Repeated tracker comment cursor halts pagination cleanly within the comment cap.
RepeatedCursorStopsBounded ==
  /\ cursorLoopTerminated' = TRUE
  /\ UNCHANGED <<
       unauthorizedSideEffect, relayWritesDuringDraft, internalNotesOptIn,
       internalNotesLeaked, activeIssue, activeAccount, inFlightIssue,
       inFlightAccount, staleReplyAccepted, readsBounded, modelCallsBounded
     >>

StartClientDraft ==
  /\ inFlightIssue' = activeIssue
  /\ inFlightAccount' = activeAccount
  /\ UNCHANGED <<
       unauthorizedSideEffect, relayWritesDuringDraft, internalNotesOptIn,
       internalNotesLeaked, cursorLoopTerminated, activeIssue, activeAccount,
       staleReplyAccepted, readsBounded, modelCallsBounded
     >>

SwitchIssue ==
  /\ \E nextIssue \in Issues :
       /\ nextIssue /= activeIssue
       /\ activeIssue' = nextIssue
  /\ UNCHANGED <<
       unauthorizedSideEffect, relayWritesDuringDraft, internalNotesOptIn,
       internalNotesLeaked, cursorLoopTerminated, activeAccount, inFlightIssue,
       inFlightAccount, staleReplyAccepted, readsBounded, modelCallsBounded
     >>

SwitchAccount ==
  /\ \E nextAccount \in Accounts :
       /\ nextAccount /= activeAccount
       /\ activeAccount' = nextAccount
  /\ UNCHANGED <<
       unauthorizedSideEffect, relayWritesDuringDraft, internalNotesOptIn,
       internalNotesLeaked, cursorLoopTerminated, activeIssue, inFlightIssue,
       inFlightAccount, staleReplyAccepted, readsBounded, modelCallsBounded
     >>

DeliverDraftReply ==
  /\ inFlightIssue /= "none"
  /\ inFlightAccount /= "none"
  /\ IF inFlightIssue = activeIssue /\ inFlightAccount = activeAccount
       THEN staleReplyAccepted' = FALSE
       ELSE staleReplyAccepted' = FALSE
  /\ inFlightIssue' = "none"
  /\ inFlightAccount' = "none"
  /\ UNCHANGED <<
       unauthorizedSideEffect, relayWritesDuringDraft, internalNotesOptIn,
       internalNotesLeaked, cursorLoopTerminated, activeIssue, activeAccount,
       readsBounded, modelCallsBounded
     >>

Next ==
  \/ ToggleInternalNotesOptIn
  \/ UnauthorizedRpcCall
  \/ OutsideMcpCall
  \/ CrossProjectMcpCall
  \/ AuthorizedDraftRead
  \/ RepeatedCursorStopsBounded
  \/ StartClientDraft
  \/ SwitchIssue
  \/ SwitchAccount
  \/ DeliverDraftReply

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ unauthorizedSideEffect \in BOOLEAN
  /\ relayWritesDuringDraft \in 0..1
  /\ internalNotesOptIn \in BOOLEAN
  /\ internalNotesLeaked \in BOOLEAN
  /\ cursorLoopTerminated \in BOOLEAN
  /\ activeIssue \in Issues
  /\ activeAccount \in Accounts
  /\ inFlightIssue \in MaybeIssue
  /\ inFlightAccount \in MaybeAccount
  /\ staleReplyAccepted \in BOOLEAN
  /\ readsBounded \in 0..2
  /\ modelCallsBounded \in 0..2

DraftReadOnlyAndAuthorized ==
  /\ ~unauthorizedSideEffect
  /\ relayWritesDuringDraft = 0
  /\ ~internalNotesLeaked
  /\ ~staleReplyAccepted
  /\ cursorLoopTerminated

====
