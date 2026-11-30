----------------------- MODULE SharedContextIdleSync -----------------------
EXTENDS Naturals

CONSTANTS MaxHead, MaxEpoch, MinDelay, MaxDelay, JitterPct, QuietCap, WarmCalls, Horizon
VARIABLES
  now,
  epoch,
  head,
  cursor,
  obsEpoch,
  obsHead,
  syncPhase,
  selEpoch,
  selCursor,
  delivered,
  dueAt,
  quiet,
  idleTicks,
  idleCalls,
  briefLag

vars ==
  <<now, epoch, head, cursor, obsEpoch, obsHead, syncPhase, selEpoch, selCursor, delivered, dueAt, quiet, idleTicks, idleCalls, briefLag>>

Min(a, b) == IF a < b THEN a ELSE b
Delay(q) == Min(MaxDelay, MinDelay * 2 ^ q)
Spread(d) == (d * JitterPct) \div 100
Jittered(d) == (d - Spread(d))..(d + Spread(d))
MinGap == MaxDelay - Spread(MaxDelay)
LastPublish == Horizon - MaxDelay - Spread(MaxDelay)
KnownLag == obsEpoch = epoch /\ obsHead > cursor
CanServeCached == ~KnownLag
FenceMatches == selEpoch = epoch /\ selCursor = cursor /\ CanServeCached

Init == /\ now = 0
        /\ epoch = 1
        /\ head \in 0..MaxHead
        /\ cursor \in 0..head
        /\ obsEpoch = 0
        /\ obsHead = 0
        /\ syncPhase = "idle"
        /\ selEpoch = 0
        /\ selCursor = 0
        /\ delivered = "none"
        /\ dueAt = 1
        /\ quiet = 0
        /\ idleTicks = 0
        /\ idleCalls = 0
        /\ briefLag = 0

Publish == /\ head < MaxHead
           /\ now <= LastPublish
           /\ head' = head + 1
           /\ UNCHANGED <<now, epoch, cursor, obsEpoch, obsHead, syncPhase, selEpoch, selCursor, delivered, dueAt, quiet, idleTicks, idleCalls, briefLag>>

RebindEpoch == /\ epoch < MaxEpoch
               /\ now <= LastPublish
               /\ epoch' = epoch + 1
               /\ head' \in 0..MaxHead
               /\ cursor' = 0
               /\ obsEpoch' = 0
               /\ obsHead' = 0
               /\ syncPhase' = "idle"
               /\ delivered' = "none"
               /\ dueAt' = now + 1
               /\ quiet' = 0
               /\ idleTicks' = 0
               /\ idleCalls' = 0
               /\ briefLag' = 0
               /\ UNCHANGED <<now, selEpoch, selCursor>>

Pull(at) == /\ cursor' = head
            /\ obsEpoch' = epoch
            /\ obsHead' = head
            /\ syncPhase' = "idle"
            /\ quiet' = 0
            /\ dueAt' \in {at + d : d \in Jittered(Delay(0))}
            /\ idleTicks' = 0
            /\ idleCalls' = 0

Probe == IF cursor < head
           THEN Pull(now + 1)
           ELSE /\ obsEpoch' = epoch
                /\ obsHead' = head
                /\ quiet' = Min(quiet + 1, QuietCap)
                /\ dueAt' \in {now + 1 + d : d \in Jittered(Delay(Min(quiet + 1, QuietCap)))}
                /\ idleTicks' = idleTicks + 1
                /\ idleCalls' = idleCalls + 1
                /\ UNCHANGED <<cursor, syncPhase>>

Wait == /\ idleTicks' = idleTicks + 1
        /\ UNCHANGED <<cursor, obsEpoch, obsHead, syncPhase, dueAt, quiet, idleCalls>>

Tick == /\ now < Horizon
        /\ now' = now + 1
        /\ IF now + 1 >= dueAt THEN Probe ELSE Wait
        /\ UNCHANGED <<epoch, head, selEpoch, selCursor, delivered, briefLag>>

ConsumerObserve == /\ syncPhase = "idle"
                   /\ obsEpoch' = epoch
                   /\ obsHead' = head
                   /\ syncPhase' = "observed"
                   /\ UNCHANGED <<now, epoch, head, cursor, selEpoch, selCursor, delivered, dueAt, quiet, idleTicks, idleCalls, briefLag>>

ConsumerTimeout == /\ syncPhase = "observed"
                   /\ syncPhase' = "timedout"
                   /\ UNCHANGED <<now, epoch, head, cursor, obsEpoch, obsHead, selEpoch, selCursor, delivered, dueAt, quiet, idleTicks, idleCalls, briefLag>>

ConsumerApply == /\ syncPhase \in {"observed", "timedout"}
                 /\ IF cursor < head
                      THEN Pull(now)
                      ELSE /\ obsEpoch' = epoch
                           /\ obsHead' = head
                           /\ syncPhase' = "idle"
                           /\ UNCHANGED <<cursor, dueAt, quiet, idleTicks, idleCalls>>
                 /\ UNCHANGED <<now, epoch, head, selEpoch, selCursor, delivered, briefLag>>

ConsumerSelect == /\ selEpoch = 0
                  /\ CanServeCached
                  /\ selEpoch' = epoch
                  /\ selCursor' = cursor
                  /\ UNCHANGED <<now, epoch, head, cursor, obsEpoch, obsHead, syncPhase, delivered, dueAt, quiet, idleTicks, idleCalls, briefLag>>

ConsumerDeliver == /\ selEpoch /= 0
                   /\ selEpoch' = 0
                   /\ selCursor' = 0
                   /\ IF FenceMatches
                        THEN /\ delivered' = "served"
                             /\ briefLag' = IF KnownLag \/ selEpoch /= epoch \/ selCursor /= cursor THEN 1 ELSE 0
                        ELSE /\ delivered' = "withheld"
                             /\ briefLag' = 0
                   /\ UNCHANGED <<now, epoch, head, cursor, obsEpoch, obsHead, syncPhase, dueAt, quiet, idleTicks, idleCalls>>

ConsumerWithhold == /\ selEpoch = 0
                    /\ ~CanServeCached
                    /\ delivered' = "withheld"
                    /\ briefLag' = 0
                    /\ UNCHANGED <<now, epoch, head, cursor, obsEpoch, obsHead, syncPhase, selEpoch, selCursor, dueAt, quiet, idleTicks, idleCalls>>

Next == Publish \/ RebindEpoch \/ Tick \/ ConsumerObserve \/ ConsumerTimeout \/ ConsumerApply \/ ConsumerSelect \/ ConsumerDeliver \/ ConsumerWithhold
Spec == Init /\ [][Next]_vars /\ WF_vars(Tick)

TypeOK == /\ now \in 0..Horizon
          /\ epoch \in 1..MaxEpoch
          /\ head \in 0..MaxHead
          /\ cursor \in 0..head
          /\ obsEpoch \in 0..MaxEpoch
          /\ obsHead \in 0..MaxHead
          /\ syncPhase \in {"idle", "observed", "timedout"}
          /\ selEpoch \in 0..MaxEpoch
          /\ selCursor \in 0..MaxHead
          /\ delivered \in {"none", "served", "withheld"}
          /\ dueAt \in (now + 1)..(Horizon + MaxDelay + Spread(MaxDelay))
          /\ quiet \in 0..QuietCap
          /\ idleTicks \in 0..now
          /\ idleCalls \in 0..idleTicks
          /\ briefLag \in 0..MaxHead

IdleCallsBounded == idleCalls <= WarmCalls + idleTicks \div MinGap
NoStaleDelivery == briefLag = 0
EventuallyCurrent == <>[](cursor = head)
=============================================================================
