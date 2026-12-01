-------------------- MODULE SharedContextDayDreamPass --------------------
EXTENDS Naturals, Sequences, FiniteSets

CONSTANTS EnvA, EnvB, AInputs, BInputs, Fit, Fails, Cancel, Large, Old,
          BatchSize, Gap, Cap, DayLen, NightLen, Horizon, MaxPasses, MaxBatchEpochs
VARIABLES now, enabled, pass, serial, passNight, owner, inFlight, batchEpoch, done, skipped,
          rows, starts, early, wake, barren, worker, receipts, terminalFailedStopped

vars == <<now, enabled, pass, serial, passNight, owner, inFlight, batchEpoch, done, skipped,
          rows, starts, early, wake, barren, worker, receipts, terminalFailedStopped>>

Envs == {EnvA, EnvB}
Inputs == Fit \cup Fails \cup Cancel \cup Large \cup Old
Nights == 1..(Horizon \div NightLen + 1)
MaxBatches == Horizon + 1
NoWork == [active |-> FALSE, bId |-> 0, epoch |-> 0]
NightAt(t) == t \div NightLen + 1
Linked(e) == IF e = EnvA THEN AInputs ELSE BInputs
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
        /\ batchEpoch = 0
        /\ done = {}
        /\ skipped = {}
        /\ rows = {}
        /\ starts = <<>>
        /\ early = {}
        /\ wake = FALSE
        /\ barren = FALSE
        /\ worker = [e \in Envs |-> NoWork]
        /\ receipts = {}
        /\ terminalFailedStopped = FALSE

Begin == /\ enabled
         /\ serial < MaxPasses
         /\ pass' = "running"
         /\ serial' = serial + 1
         /\ passNight' = NightAt(now)
         /\ inFlight' = {}
         /\ batchEpoch' = 0
         /\ barren' = FALSE

StartPass == /\ passNight < NightAt(now)
             /\ owner = "none"
             /\ Begin
             /\ wake' = FALSE
             /\ UNCHANGED <<now, enabled, owner, done, skipped, rows, starts, early, worker,
                            receipts, terminalFailedStopped>>

RunNow == /\ pass # "running"
          /\ Begin
          /\ wake' = TRUE
          /\ UNCHANGED <<now, enabled, owner, done, skipped, rows, starts, early, worker,
                         receipts, terminalFailedStopped>>

TurnOff == /\ enabled
           /\ enabled' = FALSE
           /\ pass' = IF pass = "running" THEN "cancelled" ELSE pass
           /\ rows' = rows \ {<<i, serial, passNight>>: i \in inFlight}
           /\ owner' = "none"
           /\ inFlight' = {}
           /\ batchEpoch' = 0
           /\ wake' = FALSE
           /\ UNCHANGED <<now, serial, passNight, done, skipped, starts, early, barren, worker,
                          receipts, terminalFailedStopped>>

TurnOn == /\ ~enabled
          /\ enabled' = TRUE
          /\ passNight' = NightAt(now)
          /\ UNCHANGED <<now, pass, serial, owner, inFlight, batchEpoch, done, skipped, rows,
                         starts, early, wake, barren, worker, receipts, terminalFailedStopped>>

EarlyGate(e) == /\ PaceOpen
                /\ early' = early \cup {e}
                /\ UNCHANGED <<now, enabled, pass, serial, passNight, owner, inFlight, batchEpoch,
                               done, skipped, rows, starts, wake, barren, worker, receipts,
                               terminalFailedStopped>>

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
                      /\ UNCHANGED <<owner, inFlight, batchEpoch, rows, starts, skipped, worker>>
                 ELSE /\ Len(starts) < MaxBatches
                      /\ \E batch \in SUBSET Pool(e):
                           /\ batch # {}
                           /\ Cardinality(batch) <= BatchSize
                           /\ owner' = e
                           /\ inFlight' = batch
                           /\ batchEpoch' = 1
                           /\ rows' = rows \cup {<<i, serial, passNight>>: i \in batch}
                           /\ starts' = Append(starts, now)
                           /\ skipped' = skipped \cup (Large \cap Linked(e))
                           /\ worker' = [worker EXCEPT ![e] =
                                [active |-> TRUE, bId |-> Len(starts) + 1, epoch |-> 1]]
                           /\ wake' = FALSE
                           /\ UNCHANGED pass
            /\ UNCHANGED <<now, enabled, serial, passNight, done, barren, receipts,
                           terminalFailedStopped>>

ExpireLease == /\ owner # "none"
               /\ owner' = "none"
               /\ UNCHANGED <<now, enabled, pass, serial, passNight, inFlight, batchEpoch, done,
                              skipped, rows, starts, early, wake, barren, worker, receipts,
                              terminalFailedStopped>>

Reclaim(e) == /\ e \in early
              /\ owner = "none"
              /\ inFlight # {}
              /\ pass = "running"
              /\ batchEpoch < MaxBatchEpochs
              /\ early' = early \ {e}
              /\ LET carry == inFlight \cap Linked(e)
                 IN /\ rows' = rows \ {<<i, serial, passNight>>: i \in inFlight \ carry}
                    /\ inFlight' = carry
                    /\ IF carry = {}
                         THEN /\ owner' = "none"
                              /\ batchEpoch' = 0
                              /\ UNCHANGED worker
                         ELSE /\ owner' = e
                              /\ batchEpoch' = batchEpoch + 1
                              /\ worker' = [worker EXCEPT ![e] =
                                   [active |-> TRUE, bId |-> Len(starts), epoch |-> batchEpoch + 1]]
              /\ UNCHANGED <<now, enabled, pass, serial, passNight, done, skipped, starts, wake,
                             barren, receipts, terminalFailedStopped>>

Publish(e) == /\ worker[e].active
              /\ <<worker[e].bId, worker[e].epoch>> \notin receipts
              /\ owner = e
              /\ pass = "running"
              /\ worker[e].bId = Len(starts)
              /\ worker[e].epoch = batchEpoch
              /\ LET terminal == inFlight \cap (Fit \cup Fails)
                     advanced == terminal # {}
                 IN /\ done' = done \cup (inFlight \cap Fit)
                    /\ rows' = rows \ {<<i, serial, passNight>>: i \in inFlight \cap Cancel}
                    /\ barren' = ~advanced
                    /\ pass' = IF advanced THEN pass ELSE "stopped"
                    /\ terminalFailedStopped' =
                         (terminalFailedStopped \/ ((inFlight \cap Fails # {}) /\ pass' = "stopped"))
              /\ owner' = "none"
              /\ inFlight' = {}
              /\ batchEpoch' = 0
              /\ receipts' = receipts \cup {<<worker[e].bId, worker[e].epoch>>}
              /\ UNCHANGED <<now, enabled, serial, passNight, skipped, starts, early, wake, worker>>

ReplayPublish(e) == /\ worker[e].active
                    /\ <<worker[e].bId, worker[e].epoch>> \in receipts
                    /\ worker' = [worker EXCEPT ![e] = NoWork]
                    /\ UNCHANGED <<now, enabled, pass, serial, passNight, owner, inFlight,
                                   batchEpoch, done, skipped, rows, starts, early, wake, barren,
                                   receipts, terminalFailedStopped>>

StalePublish(e) == /\ worker[e].active
                   /\ <<worker[e].bId, worker[e].epoch>> \notin receipts
                   /\ ~(owner = e /\ pass = "running" /\ worker[e].bId = Len(starts)
                        /\ worker[e].epoch = batchEpoch)
                   /\ worker' = [worker EXCEPT ![e] = NoWork]
                   /\ UNCHANGED <<now, enabled, pass, serial, passNight, owner, inFlight,
                                  batchEpoch, done, skipped, rows, starts, early, wake, barren,
                                  receipts, terminalFailedStopped>>

Tick == /\ now < Horizon
        /\ now' = now + 1
        /\ early' = {}
        /\ UNCHANGED <<enabled, pass, serial, passNight, owner, inFlight, batchEpoch, done,
                       skipped, rows, starts, wake, barren, worker, receipts,
                       terminalFailedStopped>>

HorizonReached == now = Horizon /\ UNCHANGED vars

Next == \/ StartPass \/ RunNow \/ TurnOff \/ TurnOn \/ ExpireLease \/ Tick \/ HorizonReached
        \/ \E e \in Envs:
             EarlyGate(e) \/ Claim(e) \/ Reclaim(e) \/ Publish(e)
             \/ ReplayPublish(e) \/ StalePublish(e)
Spec == Init /\ [][Next]_vars

TypeOK == /\ now \in 0..Horizon
          /\ enabled \in BOOLEAN
          /\ pass \in {"none", "running", "done", "stopped", "cancelled"}
          /\ serial \in 0..MaxPasses
          /\ owner \in Envs \cup {"none"}
          /\ inFlight \subseteq Inputs
          /\ batchEpoch \in 0..MaxBatchEpochs
          /\ done \subseteq Fit
          /\ skipped \subseteq Large
          /\ rows \subseteq Inputs \X (1..MaxPasses) \X Nights
          /\ early \subseteq Envs
          /\ wake \in BOOLEAN
          /\ barren \in BOOLEAN
          /\ worker \in [Envs -> [active: BOOLEAN, bId: 0..MaxBatches, epoch: 0..MaxBatchEpochs]]
          /\ receipts \subseteq (1..MaxBatches) \X (1..MaxBatchEpochs)
          /\ terminalFailedStopped \in BOOLEAN

BatchesSpaced == \A i \in 1..(Len(starts) - 1): starts[i + 1] - starts[i] >= Gap
DailyCap == \A t \in 0..Horizon:
              Cardinality({i \in 1..Len(starts): starts[i] <= t /\ starts[i] + DayLen > t}) <= Cap
RetryOncePerNight == \A i \in Inputs, n \in Nights:
                       Cardinality({r \in rows: r[1] = i /\ r[3] = n}) <= 1
TooLargeNeverInBatch == \A r \in rows: r[1] \notin Large
WindowRespected == \A r \in rows: r[1] \notin Old
ScopedBatch == owner # "none" => inFlight \subseteq Linked(owner)
OneLiveBatch == owner # "none" => inFlight # {} /\ batchEpoch >= 1
NoBatchAfterStop == pass # "running" => owner = "none"
NoBatchAfterBarren == barren => owner = "none" /\ inFlight = {}
NoWakeAfterEnd == wake => pass = "running"
OffSettles == ~enabled => owner = "none" /\ inFlight = {} /\ ~wake
OnePublishPerBatch == \A r1, r2 \in receipts: r1[1] = r2[1] => r1[2] = r2[2]
TerminalFailureAdvances == ~terminalFailedStopped
=============================================================================
