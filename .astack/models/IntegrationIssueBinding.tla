----------------------- MODULE IntegrationIssueBinding -----------------------

Scopes == {"scopeA", "scopeB"}
Modes == {"read", "write"}
Phases == {"pending", "granted", "refused"}

VARIABLE state

Init == state \in [bound: Scopes, requested: Scopes, mode: Modes, authorized: BOOLEAN,
                   phase: {"pending"}]

Resolve == /\ state.phase = "pending"
           /\ state' = [state EXCEPT !.phase =
                     IF state.authorized /\ (state.mode = "read" \/ state.requested = state.bound)
                     THEN "granted"
                     ELSE "refused"]

Next == Resolve \/ UNCHANGED state
TypeOK == state \in [bound: Scopes, requested: Scopes, mode: Modes, authorized: BOOLEAN,
                     phase: Phases]
IssueWriteMatchesScope == (state.mode = "write" /\ state.phase = "granted")
                          => (state.authorized /\ state.requested = state.bound)
=============================================================================
