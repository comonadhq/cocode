---------------------- MODULE SharedContextRelayLoad ----------------------
EXTENDS Naturals

CONSTANTS LogRows, Limit, Backlog, BatchSize, RetryBase, RetryMax, Horizon, MaxClaims
VARIABLES now, cursor, pulledRows, claimStatements, askAfter, failures, claims

vars == <<now, cursor, pulledRows, claimStatements, askAfter, failures, claims>>

Min(a, b) == IF a < b THEN a ELSE b
Batches(n) == (n + BatchSize - 1) \div BatchSize
RetryDelay(f) == Min(RetryMax, RetryBase * (2 ^ (f - 1)))
Witness(c) == IF c > 0 THEN 1 ELSE 0

Init == /\ now = 0
        /\ cursor = 0
        /\ pulledRows = 0
        /\ claimStatements = 0
        /\ askAfter = 0
        /\ failures = 0
        /\ claims = 0

Pull == /\ pulledRows' = Witness(cursor) + Min(LogRows - cursor, Limit + 1)
        /\ cursor' = cursor + Min(LogRows - cursor, Limit)
        /\ UNCHANGED <<now, claimStatements, askAfter, failures, claims>>

FailedClaim == /\ now >= askAfter
               /\ claims' = claims + 1
               /\ failures' = failures + 1
               /\ askAfter' = now + RetryDelay(failures + 1)
               /\ claimStatements' = 3 * Batches(Backlog) + 1
               /\ UNCHANGED <<now, cursor, pulledRows>>

Tick == /\ now < Horizon
        /\ now' = now + 1
        /\ UNCHANGED <<cursor, pulledRows, claimStatements, askAfter, failures, claims>>

Next == Pull \/ FailedClaim \/ Tick
Spec == Init /\ [][Next]_vars

TypeOK == /\ now \in 0..Horizon
          /\ cursor \in 0..LogRows
          /\ pulledRows \in Nat
          /\ claimStatements \in Nat
          /\ askAfter \in Nat
          /\ failures \in Nat
          /\ claims \in Nat

PullReadsBounded == pulledRows <= Limit + 2
ClaimWritesBounded == claimStatements <= 3 * Batches(Backlog) + 1
ClaimsWithinRetrySchedule == claims <= MaxClaims
=============================================================================
