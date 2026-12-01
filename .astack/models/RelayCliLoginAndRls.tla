---- MODULE RelayCliLoginAndRls ----
EXTENDS Naturals

CONSTANTS
  Codes,
  MaxTime,
  Tables

VARIABLES
  now,
  status,
  kind,
  expClass,
  expTime,
  hasTokens,
  grantCount,
  grantedAfterExpiry,
  prunedLiveDenied,
  siblingSweepFailed,
  migrated,
  rlsEnabled,
  rlsForced,
  policyCount,
  nonOwnerReadAfterRls,
  ownerBlockedAfterRls

vars == <<
  now, status, kind, expClass, expTime, hasTokens, grantCount,
  grantedAfterExpiry, prunedLiveDenied, siblingSweepFailed,
  migrated, rlsEnabled, rlsForced, policyCount,
  nonOwnerReadAfterRls, ownerBlockedAfterRls
>>

StatusSet == {"absent", "pending", "approved", "denied", "consumed"}
KindSet == {"device", "loopback"}
ExpClassSet == {"normal", "malformed", "overflow"}

IsValidUnexpired(c) ==
  expClass[c] = "normal" /\ now < expTime[c]

IsPrunable(c) ==
  status[c] = "consumed" \/ ~IsValidUnexpired(c)

Init ==
  /\ now = 0
  /\ status = [c \in Codes |-> "absent"]
  /\ kind = [c \in Codes |-> "device"]
  /\ expClass = [c \in Codes |-> "normal"]
  /\ expTime = [c \in Codes |-> 0]
  /\ hasTokens = [c \in Codes |-> FALSE]
  /\ grantCount = [c \in Codes |-> 0]
  /\ grantedAfterExpiry = FALSE
  /\ prunedLiveDenied = FALSE
  /\ siblingSweepFailed = FALSE
  /\ migrated = FALSE
  /\ rlsEnabled = [t \in Tables |-> FALSE]
  /\ rlsForced = [t \in Tables |-> FALSE]
  /\ policyCount = [t \in Tables |-> 0]
  /\ nonOwnerReadAfterRls = FALSE
  /\ ownerBlockedAfterRls = FALSE

IssueDevice(c, ec) ==
  /\ status[c] = "absent"
  /\ ec \in ExpClassSet
  /\ status' = [status EXCEPT ![c] = "pending"]
  /\ kind' = [kind EXCEPT ![c] = "device"]
  /\ expClass' = [expClass EXCEPT ![c] = ec]
  /\ expTime' = [expTime EXCEPT ![c] = IF ec = "normal" THEN 1 ELSE 0]
  /\ hasTokens' = [hasTokens EXCEPT ![c] = FALSE]
  /\ grantCount' = [grantCount EXCEPT ![c] = 0]
  /\ UNCHANGED <<
       now, grantedAfterExpiry, prunedLiveDenied, siblingSweepFailed,
       migrated, rlsEnabled, rlsForced, policyCount,
       nonOwnerReadAfterRls, ownerBlockedAfterRls
     >>

IssueLoopback(c, ec) ==
  /\ status[c] = "absent"
  /\ ec \in ExpClassSet
  /\ status' = [status EXCEPT ![c] = "approved"]
  /\ kind' = [kind EXCEPT ![c] = "loopback"]
  /\ expClass' = [expClass EXCEPT ![c] = ec]
  /\ expTime' = [expTime EXCEPT ![c] = IF ec = "normal" THEN 1 ELSE 0]
  /\ hasTokens' = [hasTokens EXCEPT ![c] = TRUE]
  /\ grantCount' = [grantCount EXCEPT ![c] = 0]
  /\ UNCHANGED <<
       now, grantedAfterExpiry, prunedLiveDenied, siblingSweepFailed,
       migrated, rlsEnabled, rlsForced, policyCount,
       nonOwnerReadAfterRls, ownerBlockedAfterRls
     >>

ApproveDevice(c) ==
  /\ status[c] = "pending"
  /\ kind[c] = "device"
  /\ IsValidUnexpired(c)
  /\ status' = [status EXCEPT ![c] = "approved"]
  /\ hasTokens' = [hasTokens EXCEPT ![c] = TRUE]
  /\ UNCHANGED <<
       now, kind, expClass, expTime, grantCount,
       grantedAfterExpiry, prunedLiveDenied, siblingSweepFailed,
       migrated, rlsEnabled, rlsForced, policyCount,
       nonOwnerReadAfterRls, ownerBlockedAfterRls
     >>

DenyDevice(c) ==
  /\ status[c] = "pending"
  /\ kind[c] = "device"
  /\ IsValidUnexpired(c)
  /\ status' = [status EXCEPT ![c] = "denied"]
  /\ hasTokens' = [hasTokens EXCEPT ![c] = FALSE]
  /\ UNCHANGED <<
       now, kind, expClass, expTime, grantCount,
       grantedAfterExpiry, prunedLiveDenied, siblingSweepFailed,
       migrated, rlsEnabled, rlsForced, policyCount,
       nonOwnerReadAfterRls, ownerBlockedAfterRls
     >>

RedeemGrant(c) ==
  /\ status[c] = "approved"
  /\ IsValidUnexpired(c)
  /\ status' = [status EXCEPT ![c] = "consumed"]
  /\ hasTokens' = [hasTokens EXCEPT ![c] = FALSE]
  /\ grantCount' = [grantCount EXCEPT ![c] = grantCount[c] + 1]
  /\ grantedAfterExpiry' = grantedAfterExpiry \/ ~IsValidUnexpired(c)
  /\ UNCHANGED <<
       now, kind, expClass, expTime, prunedLiveDenied, siblingSweepFailed,
       migrated, rlsEnabled, rlsForced, policyCount,
       nonOwnerReadAfterRls, ownerBlockedAfterRls
     >>

RedeemExpiredLoopback(c) ==
  /\ status[c] = "approved"
  /\ kind[c] = "loopback"
  /\ ~IsValidUnexpired(c)
  /\ status' = [status EXCEPT ![c] = "consumed"]
  /\ hasTokens' = [hasTokens EXCEPT ![c] = FALSE]
  /\ UNCHANGED <<
       now, kind, expClass, expTime, grantCount,
       grantedAfterExpiry, prunedLiveDenied, siblingSweepFailed,
       migrated, rlsEnabled, rlsForced, policyCount,
       nonOwnerReadAfterRls, ownerBlockedAfterRls
     >>

RedeemWrongVerifierLoopback(c) ==
  /\ status[c] = "approved"
  /\ kind[c] = "loopback"
  /\ IsValidUnexpired(c)
  /\ UNCHANGED vars

CronPrune ==
  /\ LET
       nextStatus ==
         [c \in Codes |->
           IF status[c] # "absent" /\ IsPrunable(c) THEN "absent" ELSE status[c]]
     IN
       /\ status' = nextStatus
       /\ kind' =
            [c \in Codes |-> IF nextStatus[c] = "absent" THEN "device" ELSE kind[c]]
       /\ expClass' =
            [c \in Codes |-> IF nextStatus[c] = "absent" THEN "normal" ELSE expClass[c]]
       /\ expTime' =
            [c \in Codes |-> IF nextStatus[c] = "absent" THEN 0 ELSE expTime[c]]
       /\ hasTokens' =
            [c \in Codes |-> IF nextStatus[c] = "absent" THEN FALSE ELSE hasTokens[c]]
       /\ grantCount' =
            [c \in Codes |-> IF nextStatus[c] = "absent" THEN 0 ELSE grantCount[c]]
       /\ prunedLiveDenied' =
            prunedLiveDenied \/
            (\E c \in Codes :
              status[c] = "denied" /\ IsValidUnexpired(c) /\ nextStatus[c] = "absent")
  /\ UNCHANGED <<
       now, grantedAfterExpiry, siblingSweepFailed,
       migrated, rlsEnabled, rlsForced, policyCount,
       nonOwnerReadAfterRls, ownerBlockedAfterRls
     >>

ToggleSiblingSweepFailure ==
  /\ siblingSweepFailed' = ~siblingSweepFailed
  /\ UNCHANGED <<
       now, status, kind, expClass, expTime, hasTokens, grantCount,
       grantedAfterExpiry, prunedLiveDenied,
       migrated, rlsEnabled, rlsForced, policyCount,
       nonOwnerReadAfterRls, ownerBlockedAfterRls
     >>

Tick ==
  /\ now < MaxTime
  /\ now' = now + 1
  /\ UNCHANGED <<
       status, kind, expClass, expTime, hasTokens, grantCount,
       grantedAfterExpiry, prunedLiveDenied, siblingSweepFailed,
       migrated, rlsEnabled, rlsForced, policyCount,
       nonOwnerReadAfterRls, ownerBlockedAfterRls
     >>

ApplyRlsMigration ==
  /\ ~migrated
  /\ migrated' = TRUE
  /\ rlsEnabled' = [t \in Tables |-> TRUE]
  /\ rlsForced' = [t \in Tables |-> FALSE]
  /\ policyCount' = [t \in Tables |-> 0]
  /\ UNCHANGED <<
       now, status, kind, expClass, expTime, hasTokens, grantCount,
       grantedAfterExpiry, prunedLiveDenied, siblingSweepFailed,
       nonOwnerReadAfterRls, ownerBlockedAfterRls
     >>

QueryNonOwner(t) ==
  /\ migrated
  /\ nonOwnerReadAfterRls' =
       nonOwnerReadAfterRls \/ (~rlsEnabled[t] \/ policyCount[t] > 0)
  /\ UNCHANGED <<
       now, status, kind, expClass, expTime, hasTokens, grantCount,
       grantedAfterExpiry, prunedLiveDenied, siblingSweepFailed,
       migrated, rlsEnabled, rlsForced, policyCount, ownerBlockedAfterRls
     >>

QueryOwner(t) ==
  /\ migrated
  /\ ownerBlockedAfterRls' =
       ownerBlockedAfterRls \/ (rlsForced[t] /\ policyCount[t] = 0)
  /\ UNCHANGED <<
       now, status, kind, expClass, expTime, hasTokens, grantCount,
       grantedAfterExpiry, prunedLiveDenied, siblingSweepFailed,
       migrated, rlsEnabled, rlsForced, policyCount, nonOwnerReadAfterRls
     >>

Next ==
  \/ (\E c \in Codes, ec \in ExpClassSet : IssueDevice(c, ec) \/ IssueLoopback(c, ec))
  \/ (\E c \in Codes :
        ApproveDevice(c) \/ DenyDevice(c) \/ RedeemGrant(c) \/
        RedeemExpiredLoopback(c) \/ RedeemWrongVerifierLoopback(c))
  \/ CronPrune
  \/ ToggleSiblingSweepFailure
  \/ Tick
  \/ ApplyRlsMigration
  \/ (\E t \in Tables : QueryNonOwner(t) \/ QueryOwner(t))

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ now \in 0..MaxTime
  /\ status \in [Codes -> StatusSet]
  /\ kind \in [Codes -> KindSet]
  /\ expClass \in [Codes -> ExpClassSet]
  /\ expTime \in [Codes -> 0..MaxTime]
  /\ hasTokens \in [Codes -> BOOLEAN]
  /\ grantCount \in [Codes -> 0..2]
  /\ grantedAfterExpiry \in BOOLEAN
  /\ prunedLiveDenied \in BOOLEAN
  /\ siblingSweepFailed \in BOOLEAN
  /\ migrated \in BOOLEAN
  /\ rlsEnabled \in [Tables -> BOOLEAN]
  /\ rlsForced \in [Tables -> BOOLEAN]
  /\ policyCount \in [Tables -> 0..1]
  /\ nonOwnerReadAfterRls \in BOOLEAN
  /\ ownerBlockedAfterRls \in BOOLEAN

AtMostOneGrant ==
  \A c \in Codes : grantCount[c] <= 1

NoExpiredGrant ==
  ~grantedAfterExpiry

NoTokensAfterConsumed ==
  \A c \in Codes : status[c] = "consumed" => ~hasTokens[c]

LiveDeniedSurvivesCron ==
  ~prunedLiveDenied

LiveDeniedHasNoTokens ==
  \A c \in Codes : status[c] = "denied" => ~hasTokens[c]

RlsIsolatesNonOwner ==
  ~nonOwnerReadAfterRls

RlsPreservesOwner ==
  ~ownerBlockedAfterRls

====
