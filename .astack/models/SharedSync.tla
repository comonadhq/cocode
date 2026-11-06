------------------------------- MODULE SharedSync -------------------------------
EXTENDS Naturals, Sequences, FiniteSets

Units == {"old", "later"}
EmptyCache == [u \in Units |-> 0]
Visible(cloud) == [u \in Units |-> IF cloud[u] = 1 THEN 1 ELSE 0]
VARIABLE state
Init == state = [epoch |-> 1, head |-> 1, floor |-> 0,
                 log |-> <<[revision |-> 1, source |-> "old"]>>,
                 cloud |-> [u \in Units |-> IF u = "old" THEN 1 ELSE 0],
                 everDeleted |-> FALSE, laterCommitted |-> FALSE, restored |-> FALSE,
                 recoveryHeld |-> FALSE, activeGrant |-> TRUE, connected |-> TRUE,
                 localEpoch |-> 1, cursor |-> 0, cache |-> EmptyCache,
                 phase |-> "idle", mode |-> "none", targetEpoch |-> 1, targetHead |-> 0,
                 pending |-> EmptyCache, appliedMode |-> "none", appliedStartCursor |-> 0, appliedFloor |-> 0]

PublishLater == ~state.laterCommitted /\ ~state.recoveryHeld /\ state.head < 4
    /\ state' = [state EXCEPT !.head = @ + 1, !.laterCommitted = TRUE,
                  !.cloud["later"] = 1,
                  !.log = Append(@, [revision |-> state.head + 1, source |-> "later"])]
DeleteOld == ~state.everDeleted /\ ~state.recoveryHeld /\ state.head < 4
    /\ state' = [state EXCEPT !.head = @ + 1, !.everDeleted = TRUE, !.cloud["old"] = 2,
                  !.log = Append(@, [revision |-> state.head + 1, source |-> "old"])]
RetryDeletedUpload == state.everDeleted /\ state.cloud["old"] = 2 /\ UNCHANGED state
TrimLog == state.floor < state.head
    /\ state' = [state EXCEPT !.floor = state.head, !.log = <<>>]
Restore == ~state.restored
    /\ state' = [state EXCEPT !.epoch = 2, !.head = 1, !.floor = 0,
                  !.log = <<[revision |-> 1, source |-> "old"]>>,
                  !.cloud = [u \in Units |-> IF u = "old" THEN 1 ELSE 0],
                  !.restored = TRUE, !.recoveryHeld = TRUE]
RecoverControls == state.recoveryHeld /\ state.head < 4
    /\ state' = [state EXCEPT !.recoveryHeld = FALSE, !.head = @ + 1,
                  !.cloud["old"] = IF state.everDeleted THEN 2 ELSE 1,
                  !.log = Append(@, [revision |-> state.head + 1, source |-> "old"])]
RevokeGrant == state.activeGrant
    /\ state' = [state EXCEPT !.activeGrant = FALSE, !.phase = "held"]
Disconnect == state.connected /\ state' = [state EXCEPT !.connected = FALSE]
Connect == ~state.connected /\ state' = [state EXCEPT !.connected = TRUE]
BeginCatchup == state.connected /\ state.activeGrant /\ ~state.recoveryHeld
    /\ state.phase \in {"idle", "ready"}
    /\ state' = [state EXCEPT !.phase = "hydrating", !.targetEpoch = state.epoch,
                  !.targetHead = state.head,
                  !.mode = IF state.localEpoch # state.epoch \/ state.cursor < state.floor THEN "snapshot" ELSE "delta"]
ChangedUnits == {u \in Units: \E i \in DOMAIN state.log: state.log[i].revision > state.cursor /\ state.log[i].source = u}
HydrateCurrent == state.phase = "hydrating" /\ state.connected /\ state.activeGrant /\ ~state.recoveryHeld
    /\ state.targetEpoch = state.epoch /\ state.targetHead = state.head
    /\ (state.mode = "snapshot" \/ state.cursor >= state.floor)
    /\ state' = [state EXCEPT !.phase = "applying",
                  !.pending = IF state.mode = "snapshot" THEN Visible(state.cloud)
                               ELSE [u \in Units |-> IF u \in ChangedUnits THEN Visible(state.cloud)[u] ELSE state.cache[u]]]
ApplyAtomic == state.phase = "applying" /\ state.connected /\ state.activeGrant /\ ~state.recoveryHeld
    /\ state.targetEpoch = state.epoch /\ state.targetHead = state.head
    /\ (state.mode = "snapshot" \/ state.cursor >= state.floor)
    /\ state' = [state EXCEPT !.phase = "ready", !.cache = state.pending,
                  !.cursor = state.targetHead, !.localEpoch = state.targetEpoch,
                  !.appliedMode = state.mode, !.appliedStartCursor = state.cursor, !.appliedFloor = state.floor]
RestartChangedSnapshot == state.phase \in {"hydrating", "applying"}
    /\ (state.targetEpoch # state.epoch \/ state.targetHead # state.head \/ state.recoveryHeld
         \/ (state.mode = "delta" /\ state.cursor < state.floor))
    /\ state' = [state EXCEPT !.phase = "idle", !.pending = EmptyCache]
Next == PublishLater \/ DeleteOld \/ RetryDeletedUpload \/ TrimLog \/ Restore \/ RecoverControls
        \/ RevokeGrant \/ Disconnect \/ Connect \/ BeginCatchup \/ HydrateCurrent \/ ApplyAtomic
        \/ RestartChangedSnapshot \/ UNCHANGED state
TypeOK == state.epoch \in 1..2 /\ state.head \in 1..4 /\ state.floor \in 0..4
          /\ state.cloud \in [Units -> 0..2] /\ state.cache \in [Units -> 0..1]
          /\ state.pending \in [Units -> 0..1] /\ state.cursor \in 0..4
          /\ state.localEpoch \in 1..2 /\ state.targetEpoch \in 1..2 /\ state.targetHead \in 0..4
          /\ state.phase \in {"idle", "ready", "hydrating", "applying", "held"}
          /\ state.mode \in {"none", "snapshot", "delta"}
          /\ state.everDeleted \in BOOLEAN /\ state.laterCommitted \in BOOLEAN
          /\ state.restored \in BOOLEAN /\ state.recoveryHeld \in BOOLEAN
          /\ state.activeGrant \in BOOLEAN /\ state.connected \in BOOLEAN
          /\ state.appliedMode \in {"none", "snapshot", "delta"}
          /\ state.appliedStartCursor \in 0..4 /\ state.appliedFloor \in 0..4
          /\ \A i \in DOMAIN state.log: state.log[i].revision \in 1..4 /\ state.log[i].source \in Units
ReferenceOnlyLog == \A i \in DOMAIN state.log: DOMAIN state.log[i] = {"revision", "source"}
AtomicFreshView == state.phase # "ready" \/ state.localEpoch # state.epoch \/ state.cursor # state.head
                  \/ state.cache = Visible(state.cloud)
NoActiveResurrection == state.recoveryHeld \/ ~state.everDeleted \/ state.cloud["old"] = 2
HorizonSnapshot == state.appliedMode \in {"none", "snapshot"} \/ state.appliedStartCursor >= state.appliedFloor
RevocationHolds == state.activeGrant \/ state.phase = "held"
=============================================================================
