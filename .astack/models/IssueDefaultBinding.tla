------------------------- MODULE IssueDefaultBinding -------------------------
EXTENDS Naturals, Sequences

IssueDefaultScopes == {"team", "fork", "upstream"}
IssueDefaultRequests == IssueDefaultScopes \cup {"none", "other"}
IssueDefaultPhases == {"pending", "bound", "filed", "refused"}
IssueDefaultOrders == UNION {[1..n -> IssueDefaultScopes] : n \in 0..3}
IssueDefaultRange(order) == {order[i] : i \in DOMAIN order}

VARIABLE issueDefaultState

IssueDefaultStateAt(orders, targets, phases) ==
  [settingsTeam: BOOLEAN, sameHostOrigin: BOOLEAN, request: IssueDefaultRequests,
   order: orders, target: targets, phase: phases]

IssueDefaultInit == issueDefaultState \in IssueDefaultStateAt({<<>>}, {"none"}, {"pending"})

IssueDefaultBind ==
  /\ issueDefaultState.phase = "pending"
  /\ LET gitHost == IF issueDefaultState.sameHostOrigin
                    THEN <<"fork", "upstream">>
                    ELSE <<"upstream">>
     IN issueDefaultState' =
          [issueDefaultState EXCEPT
             !.order = IF issueDefaultState.settingsTeam THEN <<"team">> \o gitHost ELSE gitHost,
             !.phase = "bound"]

IssueDefaultResolve ==
  /\ issueDefaultState.phase = "bound"
  /\ LET s == issueDefaultState
     IN issueDefaultState' =
          IF s.request = "none"
          THEN [s EXCEPT !.target = s.order[1], !.phase = "filed"]
          ELSE IF s.request \in IssueDefaultRange(s.order)
               THEN [s EXCEPT !.target = s.request, !.phase = "filed"]
               ELSE [s EXCEPT !.phase = "refused"]

IssueDefaultNext == IssueDefaultBind \/ IssueDefaultResolve
IssueDefaultSpec == IssueDefaultInit /\ [][IssueDefaultNext]_issueDefaultState

IssueDefaultTypeOK ==
  issueDefaultState \in IssueDefaultStateAt(IssueDefaultOrders,
                                            IssueDefaultScopes \cup {"none"},
                                            IssueDefaultPhases)

IssueDefaultOwn(s) == IF s.settingsTeam THEN "team"
                      ELSE IF s.sameHostOrigin THEN "fork" ELSE "upstream"

IssueDefaultOwnRepository ==
  LET s == issueDefaultState
  IN (s.phase = "filed" /\ s.request = "none") => s.target = IssueDefaultOwn(s)

IssueDefaultNamedScope ==
  LET s == issueDefaultState
  IN /\ (s.phase = "filed" /\ s.request # "none") => s.target = s.request
     /\ s.phase \in {"filed", "refused"} =>
          ((s.phase = "refused") <=> (s.request \notin IssueDefaultRange(s.order) \cup {"none"}))
=============================================================================
