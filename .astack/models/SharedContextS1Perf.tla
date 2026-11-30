------------------------ MODULE SharedContextS1Perf ------------------------
EXTENDS Naturals

CONSTANTS
  IdleMaxHead,
  IdleMaxEpoch,
  IdleMinDelay,
  IdleMaxDelay,
  IdleJitterPct,
  IdleQuietCap,
  IdleWarmCalls,
  IdleHorizon,
  RelayLogRows,
  RelayLimit,
  RelayBacklog,
  RelayBatchSize,
  RelayRetryBase,
  RelayRetryMax,
  RelayHorizon,
  RelayMaxClaims,
  RelayMaxVisRev,
  RelayMaxQuietOps

VARIABLES
  s1Branch,
  idleNow,
  idleEpoch,
  idleHead,
  idleCursor,
  idleObsEpoch,
  idleObsHead,
  idleSyncPhase,
  idleSelEpoch,
  idleSelCursor,
  idleDelivered,
  idleDueAt,
  idleQuiet,
  idleTicks,
  idleCalls,
  idleBriefLag,
  relayNow,
  relayCursor,
  relayPulledRows,
  relayClaimStatements,
  relayAskAfter,
  relayFailures,
  relayClaims,
  relayHeadRev,
  relayStagedBytes,
  relayLeaseExpires,
  relaySnapActive,
  relaySnapRev,
  relaySnapAborted,
  relayQuietHeadMoves

Idle == INSTANCE SharedContextIdleSync WITH
  MaxHead <- IdleMaxHead,
  MaxEpoch <- IdleMaxEpoch,
  MinDelay <- IdleMinDelay,
  MaxDelay <- IdleMaxDelay,
  JitterPct <- IdleJitterPct,
  QuietCap <- IdleQuietCap,
  WarmCalls <- IdleWarmCalls,
  Horizon <- IdleHorizon,
  now <- idleNow,
  epoch <- idleEpoch,
  head <- idleHead,
  cursor <- idleCursor,
  obsEpoch <- idleObsEpoch,
  obsHead <- idleObsHead,
  syncPhase <- idleSyncPhase,
  selEpoch <- idleSelEpoch,
  selCursor <- idleSelCursor,
  delivered <- idleDelivered,
  dueAt <- idleDueAt,
  quiet <- idleQuiet,
  idleTicks <- idleTicks,
  idleCalls <- idleCalls,
  briefLag <- idleBriefLag

Relay == INSTANCE SharedContextRelayLoad WITH
  LogRows <- RelayLogRows,
  Limit <- RelayLimit,
  Backlog <- RelayBacklog,
  BatchSize <- RelayBatchSize,
  RetryBase <- RelayRetryBase,
  RetryMax <- RelayRetryMax,
  Horizon <- RelayHorizon,
  MaxClaims <- RelayMaxClaims,
  MaxVisRev <- RelayMaxVisRev,
  MaxQuietOps <- RelayMaxQuietOps,
  now <- relayNow,
  cursor <- relayCursor,
  pulledRows <- relayPulledRows,
  claimStatements <- relayClaimStatements,
  askAfter <- relayAskAfter,
  failures <- relayFailures,
  claims <- relayClaims,
  headRev <- relayHeadRev,
  stagedBytes <- relayStagedBytes,
  leaseExpires <- relayLeaseExpires,
  snapActive <- relaySnapActive,
  snapRev <- relaySnapRev,
  snapAborted <- relaySnapAborted,
  quietHeadMoves <- relayQuietHeadMoves

idleVars ==
  <<idleNow, idleEpoch, idleHead, idleCursor, idleObsEpoch, idleObsHead, idleSyncPhase, idleSelEpoch, idleSelCursor, idleDelivered, idleDueAt, idleQuiet, idleTicks, idleCalls, idleBriefLag>>
relayVars ==
  <<relayNow, relayCursor, relayPulledRows, relayClaimStatements, relayAskAfter, relayFailures, relayClaims, relayHeadRev, relayStagedBytes, relayLeaseExpires, relaySnapActive, relaySnapRev, relaySnapAborted, relayQuietHeadMoves>>
s1Vars == <<s1Branch, idleVars, relayVars>>

S1Branches == {"idle", "relay"}

IdleStub ==
  /\ idleNow = 0 /\ idleEpoch = 1 /\ idleHead = 0 /\ idleCursor = 0
  /\ idleObsEpoch = 0 /\ idleObsHead = 0 /\ idleSyncPhase = "idle"
  /\ idleSelEpoch = 0 /\ idleSelCursor = 0 /\ idleDelivered = "none"
  /\ idleDueAt = 1 /\ idleQuiet = 0 /\ idleTicks = 0 /\ idleCalls = 0 /\ idleBriefLag = 0

RelayStub ==
  /\ relayNow = 0 /\ relayCursor = 0 /\ relayPulledRows = 0 /\ relayClaimStatements = 0
  /\ relayAskAfter = 0 /\ relayFailures = 0 /\ relayClaims = 0
  /\ relayHeadRev = 0 /\ relayStagedBytes = 0 /\ relayLeaseExpires = 0
  /\ relaySnapActive = FALSE /\ relaySnapRev = 0 /\ relaySnapAborted = FALSE /\ relayQuietHeadMoves = 0

S1Init ==
  \/ (s1Branch = "idle" /\ Idle!Init /\ RelayStub)
  \/ (s1Branch = "relay" /\ Relay!Init /\ IdleStub)

S1Next ==
  \/ UNCHANGED s1Vars
  \/ (s1Branch = "idle" /\ Idle!Next /\ UNCHANGED <<s1Branch, relayVars>>)
  \/ (s1Branch = "relay" /\ Relay!Next /\ UNCHANGED <<s1Branch, idleVars>>)

S1Spec == S1Init /\ [][S1Next]_s1Vars

S1TypeOK == s1Branch \in S1Branches
S1IdleSync == s1Branch = "idle" => (Idle!TypeOK /\ Idle!IdleCallsBounded /\ Idle!NoStaleDelivery)
S1RelayLoad == s1Branch = "relay" => (Relay!TypeOK /\ Relay!PullReadsBounded /\ Relay!ClaimWritesBounded /\ Relay!ClaimsWithinRetrySchedule /\ Relay!QuietWritesKeepHeadFixed)
=============================================================================
