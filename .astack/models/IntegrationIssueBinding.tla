----------------------- MODULE IntegrationIssueBinding -----------------------

Scopes == {"scopeA", "scopeB"}
Bindings == Scopes \cup {"disconnected"}
Modes == {"read", "write", "unlink"}
Phases == {"pending", "granted", "refused"}

VARIABLE state

StateAt(phases) == [bound: Bindings, requested: Scopes, stored: Scopes, exactMatch: BOOLEAN,
                    mode: Modes, authorized: BOOLEAN, phase: phases]
Init == state \in StateAt({"pending"})

CanUnlink == state.authorized /\ state.exactMatch /\ state.requested = state.stored
CanResolve == IF state.mode = "unlink" THEN CanUnlink
              ELSE state.authorized /\ (state.mode = "read" \/ state.requested = state.bound)

Resolve == /\ state.phase = "pending"
           /\ state' = [state EXCEPT !.phase = IF CanResolve THEN "granted" ELSE "refused"]

Next == Resolve \/ UNCHANGED state
TypeOK == state \in StateAt(Phases)
IssueWriteMatchesScope == (state.mode = "write" /\ state.phase = "granted")
                          => (state.authorized /\ state.requested = state.bound)
ThreadUnlinkUsesStoredIdentity == (state.mode = "unlink" /\ state.phase # "pending")
                                 => ((state.phase = "granted") <=> CanUnlink)
=============================================================================
