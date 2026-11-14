----------------------- MODULE SharedContextIdleSync -----------------------
EXTENDS Naturals

CONSTANTS MaxHead, MinDelay, MaxDelay, JitterPct, QuietCap, WarmCalls, Horizon
VARIABLES now, head, cursor, dueAt, quiet, idleTicks, idleCalls, briefLag

vars == <<now, head, cursor, dueAt, quiet, idleTicks, idleCalls, briefLag>>

Min(a, b) == IF a < b THEN a ELSE b
Delay(q) == Min(MaxDelay, MinDelay * 2 ^ q)
Spread(d) == (d * JitterPct) \div 100
Jittered(d) == (d - Spread(d))..(d + Spread(d))
MinGap == MaxDelay - Spread(MaxDelay)
LastPublish == Horizon - MaxDelay - Spread(MaxDelay)

Init == /\ now = 0
        /\ head \in 0..MaxHead
        /\ cursor \in 0..head
        /\ dueAt = 1
        /\ quiet = 0
        /\ idleTicks = 0
        /\ idleCalls = 0
        /\ briefLag = 0

Publish == /\ head < MaxHead
           /\ now <= LastPublish
           /\ head' = head + 1
           /\ UNCHANGED <<now, cursor, dueAt, quiet, idleTicks, idleCalls, briefLag>>

Pull(at) == /\ cursor' = head
            /\ quiet' = 0
            /\ dueAt' \in {at + d : d \in Jittered(Delay(0))}
            /\ idleTicks' = 0
            /\ idleCalls' = 0

Probe == IF cursor < head
           THEN Pull(now + 1)
           ELSE /\ quiet' = Min(quiet + 1, QuietCap)
                /\ dueAt' \in {now + 1 + d : d \in Jittered(Delay(Min(quiet + 1, QuietCap)))}
                /\ idleTicks' = idleTicks + 1
                /\ idleCalls' = idleCalls + 1
                /\ UNCHANGED cursor

Wait == /\ idleTicks' = idleTicks + 1
        /\ UNCHANGED <<cursor, dueAt, quiet, idleCalls>>

Tick == /\ now < Horizon
        /\ now' = now + 1
        /\ IF now + 1 >= dueAt THEN Probe ELSE Wait
        /\ UNCHANGED <<head, briefLag>>

ConsumerSync == /\ IF cursor < head
                     THEN Pull(now)
                     ELSE UNCHANGED <<cursor, dueAt, quiet, idleTicks, idleCalls>>
                /\ briefLag' = head - cursor'
                /\ UNCHANGED <<now, head>>

Next == Publish \/ Tick \/ ConsumerSync
Spec == Init /\ [][Next]_vars /\ WF_vars(Tick)

TypeOK == /\ now \in 0..Horizon
          /\ head \in 0..MaxHead
          /\ cursor \in 0..head
          /\ dueAt \in (now + 1)..(Horizon + MaxDelay + Spread(MaxDelay))
          /\ quiet \in 0..QuietCap
          /\ idleTicks \in 0..now
          /\ idleCalls \in 0..idleTicks
          /\ briefLag \in 0..MaxHead

IdleCallsBounded == idleCalls <= WarmCalls + idleTicks \div MinGap
NoStaleDelivery == briefLag = 0
EventuallyCurrent == <>[](cursor = head)
=============================================================================
