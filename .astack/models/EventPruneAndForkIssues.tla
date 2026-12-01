---- MODULE EventPruneAndForkIssues ----
EXTENDS Naturals, FiniteSets

\* Finite model of S3 (#99, #93):
\* 1. Tiered command-receipt pruning with unsettled-work protection, CAS generation delete,
\*    bounded [first_event_sequence, result_sequence] atomic replay, submitRunOutput replay,
\*    and inclusive shared_context_capture_headers pruning when captureCursor > 0.
\* 2. Cross-server fork new-issue scope resolution failing closed on omitted scope unless
\*    explicitly bound in Settings or proven on the same server.

EventSeqs == 1..4
CursorVals == 0..4
Generations == 0..2
ForkKinds == {"same_server", "cross_server", "unproven"}
ExplicitScopes == {"none", "upstream", "unknown"}
ResolvedTargets == {"none", "settings", "origin", "upstream", "scope_required", "unknown_error"}

VARIABLES
  \* Event log & command receipt state for one reusable command ID
  events,           \* SUBSET EventSeqs: live orchestration_events rows
  headers,          \* SUBSET EventSeqs: live shared_context_capture_headers rows
  captureCursor,    \* 0..4: shared_context_capture_cursor (0 = missing or 0)
  receiptGen,       \* 0 = absent, 1 = gen1 [1..2], 2 = gen2 [3..3]
  receiptAgeDue,    \* BOOLEAN: receipt accepted_at <= cutoff
  receiptProtected, \* BOOLEAN: unsettled outbox / webhook / runtime-request owns receipt
  \* Observed replay & submitRunOutput results
  replayValid,      \* BOOLEAN: every observed EventSink.readCommandReplay stayed atomic & bounded
  submitResult,     \* "idle" | "replayed" | "retry_error" | "substitute_null"
  \* Cross-server fork new-issue resolution state
  settingsBound,
  forkKind,
  explicitScope,
  resolvedTarget

vars == <<
  events, headers, captureCursor, receiptGen, receiptAgeDue, receiptProtected,
  replayValid, submitResult, settingsBound, forkKind, explicitScope, resolvedTarget
>>

ReceiptRange(g) ==
  IF g = 1 THEN {1, 2}
  ELSE IF g = 2 THEN {3}
  ELSE {}

ReceiptResultSeq(g) ==
  IF g = 1 THEN 2
  ELSE IF g = 2 THEN 3
  ELSE 0

ReceiptThrough ==
  IF captureCursor > 0 THEN captureCursor ELSE 0

EventThrough ==
  IF captureCursor > 0 THEN captureCursor - 1 ELSE 0

Init ==
  /\ events = {1, 2, 4}
  /\ headers = {1, 2, 3, 4}
  /\ captureCursor = 0
  /\ receiptGen = 1
  /\ receiptAgeDue = FALSE
  /\ receiptProtected = TRUE
  /\ replayValid = TRUE
  /\ submitResult = "idle"
  /\ settingsBound \in BOOLEAN
  /\ forkKind \in ForkKinds
  /\ explicitScope \in ExplicitScopes
  /\ resolvedTarget = "none"

\* Capture cursor advances monotonically.
AdvanceCaptureCursor(next) ==
  /\ next \in CursorVals
  /\ next > captureCursor
  /\ captureCursor' = next
  /\ UNCHANGED <<
       events, headers, receiptGen, receiptAgeDue, receiptProtected,
       replayValid, submitResult, settingsBound, forkKind, explicitScope, resolvedTarget
     >>

\* Receipt ages past its tier cutoff (1d visit / 30d other).
AgeReceipt ==
  /\ receiptGen > 0
  /\ ~receiptAgeDue
  /\ receiptAgeDue' = TRUE
  /\ UNCHANGED <<
       events, headers, captureCursor, receiptGen, receiptProtected,
       replayValid, submitResult, settingsBound, forkKind, explicitScope, resolvedTarget
     >>

\* Unsettled outbox / webhook / runtime-request settles, lifting receipt protection.
SettleProtectedWork ==
  /\ receiptProtected
  /\ receiptProtected' = FALSE
  /\ UNCHANGED <<
       events, headers, captureCursor, receiptGen, receiptAgeDue,
       replayValid, submitResult, settingsBound, forkKind, explicitScope, resolvedTarget
     >>

\* PruneReceipt: generation-exact CAS delete gated by protection, age cutoff, and positive cursor bound.
PruneReceipt ==
  /\ receiptGen > 0
  /\ ~receiptProtected
  /\ receiptAgeDue
  /\ ReceiptResultSeq(receiptGen) <= ReceiptThrough
  /\ receiptGen' = 0
  /\ receiptAgeDue' = FALSE
  /\ UNCHANGED <<
       events, headers, captureCursor, receiptProtected,
       replayValid, submitResult, settingsBound, forkKind, explicitScope, resolvedTarget
     >>

\* ReinsertReceiptGen2: after gen1 receipt is pruned, reusing the command ID creates gen2 [3..3].
ReinsertReceiptGen2 ==
  /\ receiptGen = 0
  /\ 3 \notin events
  /\ events' = events \cup {3}
  /\ receiptGen' = 2
  /\ receiptAgeDue' = FALSE
  /\ UNCHANGED <<
       headers, captureCursor, receiptProtected,
       replayValid, submitResult, settingsBound, forkKind, explicitScope, resolvedTarget
     >>

\* PruneCoveredEvent: deletes an event <= captureCursor - 1 unless pinned by the live receipt range or head (4).
PruneCoveredEvent(seq) ==
  /\ seq \in events
  /\ seq /= 4
  /\ seq <= EventThrough
  /\ ~(receiptGen > 0 /\ seq \in ReceiptRange(receiptGen))
  /\ events' = events \ {seq}
  /\ UNCHANGED <<
       headers, captureCursor, receiptGen, receiptAgeDue, receiptProtected,
       replayValid, submitResult, settingsBound, forkKind, explicitScope, resolvedTarget
     >>

\* PruneCaptureHeader: deletes headers with sequence <= captureCursor ONLY when captureCursor > 0.
PruneCaptureHeader(seq) ==
  /\ captureCursor > 0
  /\ seq \in headers
  /\ seq <= captureCursor
  /\ headers' = headers \ {seq}
  /\ UNCHANGED <<
       events, captureCursor, receiptGen, receiptAgeDue, receiptProtected,
       replayValid, submitResult, settingsBound, forkKind, explicitScope, resolvedTarget
     >>

\* Atomic readCommandReplay: reads live receipt and its exact [first, result] range in one read-only tx.
ReadCommandReplay ==
  /\ IF receiptGen = 0 THEN
       replayValid' = replayValid
     ELSE
       LET observed == events \cap ReceiptRange(receiptGen)
       IN replayValid' = (replayValid /\ observed = ReceiptRange(receiptGen))
  /\ UNCHANGED <<
       events, headers, captureCursor, receiptGen, receiptAgeDue, receiptProtected,
       submitResult, settingsBound, forkKind, explicitScope, resolvedTarget
     >>

\* ThreadManagementService.submitRunOutput replays atomically or returns retry_error (never substitute_null).
SubmitRunOutput ==
  /\ IF receiptGen = 0 THEN
       submitResult' = "retry_error"
     ELSE
       submitResult' = "replayed"
  /\ UNCHANGED <<
       events, headers, captureCursor, receiptGen, receiptAgeDue, receiptProtected,
       replayValid, settingsBound, forkKind, explicitScope, resolvedTarget
     >>

\* IssueService.newIssueScope: Settings leads, explicit scopes resolve or fail unknown,
\* omitted scope on cross-server or unproven fork fails closed with scope_required.
ResolveNewIssueScope(sBound, fKind, eScope) ==
  /\ sBound \in BOOLEAN
  /\ fKind \in ForkKinds
  /\ eScope \in ExplicitScopes
  /\ settingsBound' = sBound
  /\ forkKind' = fKind
  /\ explicitScope' = eScope
  /\ resolvedTarget' =
       IF eScope = "upstream" THEN "upstream"
       ELSE IF eScope = "unknown" THEN "unknown_error"
       ELSE IF sBound THEN "settings"
       ELSE IF fKind = "same_server" THEN "origin"
       ELSE "scope_required"
  /\ UNCHANGED <<
       events, headers, captureCursor, receiptGen, receiptAgeDue, receiptProtected,
       replayValid, submitResult
     >>

Next ==
  \/ \E next \in CursorVals : AdvanceCaptureCursor(next)
  \/ AgeReceipt
  \/ SettleProtectedWork
  \/ PruneReceipt
  \/ ReinsertReceiptGen2
  \/ \E seq \in EventSeqs : PruneCoveredEvent(seq)
  \/ \E seq \in EventSeqs : PruneCaptureHeader(seq)
  \/ ReadCommandReplay
  \/ SubmitRunOutput
  \/ \E s \in BOOLEAN, f \in ForkKinds, e \in ExplicitScopes : ResolveNewIssueScope(s, f, e)

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ events \subseteq EventSeqs
  /\ headers \subseteq EventSeqs
  /\ captureCursor \in CursorVals
  /\ receiptGen \in Generations
  /\ receiptAgeDue \in BOOLEAN
  /\ receiptProtected \in BOOLEAN
  /\ replayValid \in BOOLEAN
  /\ submitResult \in {"idle", "replayed", "retry_error", "substitute_null"}
  /\ settingsBound \in BOOLEAN
  /\ forkKind \in ForkKinds
  /\ explicitScope \in ExplicitScopes
  /\ resolvedTarget \in ResolvedTargets

ReplayAtomicAndBounded ==
  /\ replayValid
  /\ (receiptGen > 0 => ReceiptRange(receiptGen) \subseteq events)

ProtectedReceiptNeverPruned ==
  receiptProtected => receiptGen /= 0

CaptureHeadersRespectCursor ==
  /\ (captureCursor = 0 => headers = EventSeqs)
  /\ (\A seq \in EventSeqs : seq > captureCursor => seq \in headers)

SubmitOutputNeverSubstitutesNull ==
  submitResult /= "substitute_null"

CrossServerForkNeverAutoTargetsUpstream ==
  (~settingsBound /\ forkKind \in {"cross_server", "unproven"} /\ explicitScope = "none")
    => resolvedTarget /= "upstream"

====
