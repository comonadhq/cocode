-------------------- MODULE SharedContextDayDreamPass --------------------
EXTENDS Naturals, Sequences, FiniteSets

CONSTANTS EnvA, EnvB, AInputs, Fit, Fails, Large, Old,
          BatchSize, Gap, Cap, DayLen, NightLen, Horizon, MaxPasses
VARIABLES now, enabled, pass, serial, passNight, owner, inFlight, done, skipped, rows, starts,
          early, wake, barren

vars == <<now, enabled, pass, serial, passNight, owner, inFlight, done, skipped, rows, starts,
          early, wake, barren>>

Envs == {EnvA, EnvB}
Inputs == Fit \cup Fails \cup Large \cup Old
Nights == 1..(Horizon \div NightLen + 1)
NightAt(t) == t \div NightLen + 1
Linked(e) == IF e = EnvA THEN AInputs ELSE Inputs \ AInputs
GapOpen == IF Len(starts) = 0 THEN TRUE ELSE starts[Len(starts)] + Gap <= now
PaceOpen == GapOpen /\ Cardinality({i \in 1..Len(starts): starts[i] + DayLen > now}) < Cap
Selectable(i) == i \notin Large /\ i \notin Old
TriedTonight(i) == \E r \in rows: r[1] = i /\ r[3] = passNight
Pool(e) == {i \in Linked(e): Selectable(i) /\ i \notin done /\ ~TriedTonight(i)}
PoolAll == Pool(EnvA) \cup Pool(EnvB)

Init == /\ now = 0
        /\ enabled = TRUE
        /\ pass = "none"
        /\ serial = 0
        /\ passNight = 0
        /\ owner = "none"
        /\ inFlight = {}
        /\ done = {}
        /\ skipped = {}
        /\ rows = {}
        /\ starts = <<>>
        /\ early = {}
        /\ wake = FALSE
        /\ barren = FALSE

Begin == /\ enabled
         /\ serial < MaxPasses
         /\ pass' = "running"
         /\ serial' = serial + 1
         /\ passNight' = NightAt(now)
         /\ inFlight' = {}
         /\ barren' = FALSE

StartPass == /\ passNight < NightAt(now)
             /\ owner = "none"
             /\ Begin
             /\ wake' = FALSE
             /\ UNCHANGED <<now, enabled, owner, done, skipped, rows, starts, early>>

RunNow == /\ pass # "running"
          /\ Begin
          /\ wake' = TRUE
          /\ UNCHANGED <<now, enabled, owner, done, skipped, rows, starts, early>>

TurnOff == /\ enabled
           /\ enabled' = FALSE
           /\ pass' = IF pass = "running" THEN "cancelled" ELSE pass
           /\ rows' = rows \ {<<i, serial, passNight>>: i \in inFlight}
           /\ owner' = "none"
           /\ inFlight' = {}
           /\ wake' = FALSE
           /\ UNCHANGED <<now, serial, passNight, done, skipped, starts, early, barren>>

TurnOn == /\ ~enabled
          /\ enabled' = TRUE
          /\ passNight' = NightAt(now)
          /\ UNCHANGED <<now, pass, serial, owner, inFlight, done, skipped, rows, starts, early,
                         wake, barren>>

EarlyGate(e) == /\ PaceOpen
                /\ early' = early \cup {e}
                /\ UNCHANGED <<now, enabled, pass, serial, passNight, owner, inFlight, done, skipped,
                               rows, starts, wake, barren>>

Claim(e) == /\ e \in early
            /\ pass = "running"
            /\ owner = "none"
            /\ inFlight = {}
            /\ PaceOpen
            /\ early' = early \ {e}
            /\ IF Pool(e) = {}
                 THEN /\ IF PoolAll = {}
                           THEN pass' = "done" /\ wake' = FALSE
                           ELSE UNCHANGED <<pass, wake>>
                      /\ UNCHANGED <<owner, inFlight, rows, starts, skipped>>
                 ELSE \E batch \in SUBSET Pool(e):
                        /\ batch # {}
                        /\ Cardinality(batch) <= BatchSize
                        /\ owner' = e
                        /\ inFlight' = batch
                        /\ rows' = rows \cup {<<i, serial, passNight>>: i \in batch}
                        /\ starts' = Append(starts, now)
                        /\ skipped' = skipped \cup (Large \cap Linked(e))
                        /\ wake' = FALSE
                        /\ UNCHANGED pass
            /\ UNCHANGED <<now, enabled, serial, passNight, done, barren>>

ExpireLease == /\ owner # "none"
               /\ owner' = "none"
               /\ UNCHANGED <<now, enabled, pass, serial, passNight, inFlight, done, skipped, rows,
                              starts, early, wake, barren>>

Reclaim(e) == /\ e \in early
              /\ owner = "none"
              /\ inFlight # {}
              /\ pass = "running"
              /\ early' = early \ {e}
              /\ LET carry == inFlight \cap Linked(e)
                 IN /\ rows' = rows \ {<<i, serial, passNight>>: i \in inFlight \ carry}
                    /\ inFlight' = carry
                    /\ owner' = IF carry = {} THEN "none" ELSE e
              /\ UNCHANGED <<now, enabled, pass, serial, passNight, done, skipped, starts, wake,
                             barren>>

Publish(e) == /\ owner = e
              /\ done' = done \cup (inFlight \cap Fit)
              /\ barren' = (inFlight \cap Fit = {})
              /\ pass' = IF inFlight \cap Fit = {} THEN "stopped" ELSE pass
              /\ owner' = "none"
              /\ inFlight' = {}
              /\ UNCHANGED <<now, enabled, serial, passNight, skipped, rows, starts, early, wake>>

Tick == /\ now < Horizon
        /\ now' = now + 1
        /\ early' = {}
        /\ UNCHANGED <<enabled, pass, serial, passNight, owner, inFlight, done, skipped, rows,
                       starts, wake, barren>>

HorizonReached == now = Horizon /\ UNCHANGED vars

Next == \/ StartPass \/ RunNow \/ TurnOff \/ TurnOn \/ ExpireLease \/ Tick \/ HorizonReached
        \/ \E e \in Envs: EarlyGate(e) \/ Claim(e) \/ Reclaim(e) \/ Publish(e)
Spec == Init /\ [][Next]_vars

TypeOK == /\ now \in 0..Horizon
          /\ enabled \in BOOLEAN
          /\ pass \in {"none", "running", "done", "stopped", "cancelled"}
          /\ serial \in 0..MaxPasses
          /\ owner \in Envs \cup {"none"}
          /\ inFlight \subseteq Inputs
          /\ done \subseteq Fit
          /\ skipped \subseteq Large
          /\ rows \subseteq Inputs \X (1..MaxPasses) \X Nights
          /\ early \subseteq Envs
          /\ wake \in BOOLEAN
          /\ barren \in BOOLEAN

BatchesSpaced == \A i \in 1..(Len(starts) - 1): starts[i + 1] - starts[i] >= Gap
DailyCap == \A t \in 0..Horizon:
              Cardinality({i \in 1..Len(starts): starts[i] <= t /\ starts[i] + DayLen > t}) <= Cap
RetryOncePerNight == \A i \in Inputs, n \in Nights:
                       Cardinality({r \in rows: r[1] = i /\ r[3] = n}) <= 1
TooLargeNeverInBatch == \A r \in rows: r[1] \notin Large
WindowRespected == \A r \in rows: r[1] \notin Old
ScopedBatch == owner # "none" => inFlight \subseteq Linked(owner)
OneLiveBatch == owner # "none" => inFlight # {}
NoBatchAfterStop == pass # "running" => owner = "none"
NoBatchAfterBarren == barren => owner = "none" /\ inFlight = {}
NoWakeAfterEnd == wake => pass = "running"
OffSettles == ~enabled => owner = "none" /\ inFlight = {} /\ ~wake
=============================================================================
