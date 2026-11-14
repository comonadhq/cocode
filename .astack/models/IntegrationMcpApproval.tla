------------------------- MODULE IntegrationMcpApproval -------------------------
EXTENDS Naturals

Scopes == {"manage", "read", "operate"}
Access == {"none", "read", "write"}
Required(a) == IF a = "write" THEN {"read", "operate"} ELSE {"read"}

VARIABLE state
Init == /\ state \in [phase : {"route"}, linked : BOOLEAN, ownsOrigin : BOOLEAN,
                     peer : BOOLEAN, selected : {1, 2}, credential : {1, 2},
                     held : SUBSET Scopes, validCsrf : BOOLEAN,
                     session : {1}, detailsSession : {0}, choice : {"none"},
                     route : {"unset"}, granted : {{}}, approved : {FALSE}]

Route == /\ state.phase = "route"
         /\ state' = [state EXCEPT
              !.route = IF state.linked /\ state.ownsOrigin /\ ~state.peer
                        THEN "hosted" ELSE "local",
              !.phase = "consent"]
Load == /\ state.phase = "consent"
        /\ state.selected = state.credential
        /\ {"manage", "read"} \subseteq state.held
        /\ state' = [state EXCEPT !.detailsSession = state.session, !.choice = "none"]
Choose == /\ state.phase = "consent"
          /\ \E a \in Access \ {"none"}: state' = [state EXCEPT !.choice = a]
SwitchSession == /\ state.phase = "consent" /\ state.session = 1
                 /\ state' = [state EXCEPT !.session = 2]
Approve == /\ state.phase = "consent" /\ state.choice # "none"
           /\ state.selected = state.credential /\ state.validCsrf
           /\ state.detailsSession = state.session
           /\ {"manage", "read"} \subseteq state.held
           /\ Required(state.choice) \subseteq state.held
           /\ state' = [state EXCEPT !.phase = "done", !.approved = TRUE,
                                     !.granted = Required(state.choice)]
Deny == /\ state.phase = "consent"
        /\ state' = [state EXCEPT !.phase = "done"]
Stutter == UNCHANGED state
Next == Route \/ Load \/ Choose \/ SwitchSession \/ Approve \/ Deny \/ Stutter

TypeOK == /\ state.phase \in {"route", "consent", "done"}
          /\ state.held \subseteq Scopes /\ state.granted \subseteq Scopes
          /\ state.session \in {1, 2} /\ state.detailsSession \in {0, 1, 2}
          /\ state.choice \in Access /\ state.route \in {"unset", "local", "hosted"}
HostedOnlyManaged == state.route = "hosted" => state.linked /\ state.ownsOrigin /\ ~state.peer
ApprovalScopeCeiling == state.granted \subseteq state.held
ApprovalSessionBound == state.approved => state.selected = state.credential
                        /\ state.validCsrf /\ state.detailsSession = state.session
                        /\ {"manage", "read"} \subseteq state.held
ApprovalNeedsChoice == state.approved => state.choice # "none"
=============================================================================
