------------------------- MODULE AgentSkillsSetup -------------------------

CONSTANTS Repository, DocumentPaths, DomainPaths, Roles, WayfinderLabels, DecisionRecord

VARIABLES documents, pointers, repository, labels, domainPaths, prRequests, wayfinderLabels, decisionRecord, phase
vars == <<documents, pointers, repository, labels, domainPaths, prRequests, wayfinderLabels, decisionRecord, phase>>

Init ==
    /\ documents = {}
    /\ pointers = {}
    /\ repository = ""
    /\ labels = [role \in Roles |-> ""]
    /\ domainPaths = {}
    /\ prRequests = FALSE
    /\ wayfinderLabels = {}
    /\ decisionRecord = ""
    /\ phase = "unconfigured"

Install ==
    /\ phase = "unconfigured"
    /\ documents' = DocumentPaths
    /\ phase' = "documents"
    /\ UNCHANGED <<pointers, repository, labels, domainPaths, prRequests, wayfinderLabels, decisionRecord>>

Wire ==
    /\ phase = "documents"
    /\ pointers' = DocumentPaths
    /\ phase' = "linked"
    /\ UNCHANGED <<documents, repository, labels, domainPaths, prRequests, wayfinderLabels, decisionRecord>>

Resolve ==
    /\ phase = "linked"
    /\ repository' = Repository
    /\ labels' = [role \in Roles |-> role]
    /\ domainPaths' = DomainPaths
    /\ prRequests' = FALSE
    /\ wayfinderLabels' = WayfinderLabels
    /\ decisionRecord' = DecisionRecord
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
        /\ decisionRecord = DecisionRecord
        /\ ~prRequests

RoleNamesPreserved ==
    phase = "ready" =>
        /\ wayfinderLabels = WayfinderLabels
        /\ DOMAIN labels = Roles
        /\ \A role \in Roles: labels[role] = role

=============================================================================
