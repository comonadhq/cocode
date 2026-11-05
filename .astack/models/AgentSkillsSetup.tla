------------------------- MODULE AgentSkillsSetup -------------------------

CONSTANTS Repository, DocumentPaths, DomainPaths, Roles

VARIABLES documents, pointers, repository, labels, domainPaths, prRequests, phase
vars == <<documents, pointers, repository, labels, domainPaths, prRequests, phase>>

Init ==
    /\ documents = {}
    /\ pointers = {}
    /\ repository = ""
    /\ labels = [role \in Roles |-> ""]
    /\ domainPaths = {}
    /\ prRequests = FALSE
    /\ phase = "unconfigured"

Install ==
    /\ phase = "unconfigured"
    /\ documents' = DocumentPaths
    /\ phase' = "documents"
    /\ UNCHANGED <<pointers, repository, labels, domainPaths, prRequests>>

Wire ==
    /\ phase = "documents"
    /\ pointers' = DocumentPaths
    /\ phase' = "linked"
    /\ UNCHANGED <<documents, repository, labels, domainPaths, prRequests>>

Resolve ==
    /\ phase = "linked"
    /\ repository' = Repository
    /\ labels' = [role \in Roles |-> role]
    /\ domainPaths' = DomainPaths
    /\ prRequests' = FALSE
    /\ phase' = "ready"
    /\ UNCHANGED <<documents, pointers>>

Done ==
    /\ phase = "ready"
    /\ UNCHANGED vars

Next == Install \/ Wire \/ Resolve \/ Done
Spec == Init /\ [][Next]_vars

RoutesPreserved ==
    phase = "ready" =>
        /\ pointers = DocumentPaths
        /\ pointers \subseteq documents
        /\ repository = Repository
        /\ domainPaths = DomainPaths
        /\ ~prRequests

RoleNamesPreserved ==
    phase = "ready" =>
        /\ DOMAIN labels = Roles
        /\ \A role \in Roles: labels[role] = role

=============================================================================
