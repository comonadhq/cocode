---------------------- MODULE SharedContextRelayLoad ----------------------
EXTENDS Naturals

CONSTANTS LogRows, Limit, Backlog, BatchSize, RetryBase, RetryMax, Horizon, MaxClaims, MaxVisRev, MaxQuietOps
VARIABLES
  now,
  cursor,
  pulledRows,
  claimStatements,
  askAfter,
  failures,
  claims,
  headRev,
  stagedBytes,
  leaseExpires,
  snapActive,
  snapRev,
  snapAborted,
  quietHeadMoves

vars ==
  <<now, cursor, pulledRows, claimStatements, askAfter, failures, claims, headRev, stagedBytes, leaseExpires, snapActive, snapRev, snapAborted, quietHeadMoves>>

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
        /\ headRev = 0
        /\ stagedBytes = 0
        /\ leaseExpires = 0
        /\ snapActive = FALSE
        /\ snapRev = 0
        /\ snapAborted = FALSE
        /\ quietHeadMoves = 0

Pull == /\ pulledRows' = Witness(cursor) + Min(LogRows - cursor, Limit + 1)
        /\ cursor' = cursor + Min(LogRows - cursor, Limit)
        /\ UNCHANGED <<now, claimStatements, askAfter, failures, claims, headRev, stagedBytes, leaseExpires, snapActive, snapRev, snapAborted, quietHeadMoves>>

FailedClaim == /\ now >= askAfter
               /\ claims' = claims + 1
               /\ failures' = failures + 1
               /\ askAfter' = now + RetryDelay(failures + 1)
               /\ claimStatements' = 3 * Batches(Backlog) + 1
               /\ UNCHANGED <<now, cursor, pulledRows, headRev, stagedBytes, leaseExpires, snapActive, snapRev, snapAborted, quietHeadMoves>>

StartSnapshot == /\ ~snapActive
                 /\ snapActive' = TRUE
                 /\ snapRev' = headRev
                 /\ snapAborted' = FALSE
                 /\ UNCHANGED <<now, cursor, pulledRows, claimStatements, askAfter, failures, claims, headRev, stagedBytes, leaseExpires, quietHeadMoves>>

StageChunk == /\ stagedBytes < MaxQuietOps
              /\ stagedBytes' = stagedBytes + 1
              /\ headRev' = headRev
              /\ quietHeadMoves' = quietHeadMoves + (headRev' - headRev)
              /\ UNCHANGED <<now, cursor, pulledRows, claimStatements, askAfter, failures, claims, leaseExpires, snapActive, snapRev, snapAborted>>

RenewClaim == /\ leaseExpires < MaxQuietOps
              /\ leaseExpires' = leaseExpires + 1
              /\ headRev' = headRev
              /\ quietHeadMoves' = quietHeadMoves + (headRev' - headRev)
              /\ UNCHANGED <<now, cursor, pulledRows, claimStatements, askAfter, failures, claims, stagedBytes, snapActive, snapRev, snapAborted>>

PublishVisible == /\ headRev < MaxVisRev
                  /\ headRev' = headRev + 1
                  /\ UNCHANGED <<now, cursor, pulledRows, claimStatements, askAfter, failures, claims, stagedBytes, leaseExpires, snapActive, snapRev, snapAborted, quietHeadMoves>>

SnapshotContinue == /\ snapActive
                    /\ snapActive' = FALSE
                    /\ snapAborted' = (headRev # snapRev)
                    /\ UNCHANGED <<now, cursor, pulledRows, claimStatements, askAfter, failures, claims, headRev, stagedBytes, leaseExpires, snapRev, quietHeadMoves>>

Tick == /\ now < Horizon
        /\ now' = now + 1
        /\ UNCHANGED <<cursor, pulledRows, claimStatements, askAfter, failures, claims, headRev, stagedBytes, leaseExpires, snapActive, snapRev, snapAborted, quietHeadMoves>>

Next == Pull \/ FailedClaim \/ StartSnapshot \/ StageChunk \/ RenewClaim \/ PublishVisible \/ SnapshotContinue \/ Tick
Spec == Init /\ [][Next]_vars

TypeOK == /\ now \in 0..Horizon
          /\ cursor \in 0..LogRows
          /\ pulledRows \in Nat
          /\ claimStatements \in Nat
          /\ askAfter \in Nat
          /\ failures \in Nat
          /\ claims \in Nat
          /\ headRev \in 0..(MaxVisRev + 2 * MaxQuietOps)
          /\ stagedBytes \in 0..MaxQuietOps
          /\ leaseExpires \in 0..MaxQuietOps
          /\ snapActive \in BOOLEAN
          /\ snapRev \in 0..(MaxVisRev + 2 * MaxQuietOps)
          /\ snapAborted \in BOOLEAN
          /\ quietHeadMoves \in Nat

PullReadsBounded == pulledRows <= Limit + 2
ClaimWritesBounded == claimStatements <= 3 * Batches(Backlog) + 1
ClaimsWithinRetrySchedule == claims <= MaxClaims
QuietWritesKeepHeadFixed == quietHeadMoves = 0 /\ (snapAborted => headRev # snapRev)
=============================================================================
