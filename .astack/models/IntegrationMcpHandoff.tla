------------------------- MODULE IntegrationMcpHandoff -------------------------
EXTENDS Naturals

VARIABLE state
Init == state \in [phase : {"ready"}, selected : {1, 2}, clicked : {0},
                  handed : {0}, requiresCopy : BOOLEAN, copied : {FALSE}, opened : {FALSE}]
Begin == /\ state.phase = "ready"
         /\ state' = [state EXCEPT !.phase = "planned", !.clicked = state.selected]
Copy == /\ state.phase = "planned" /\ state.requiresCopy /\ ~state.copied
        /\ \E success \in BOOLEAN:
              state' = [state EXCEPT !.copied = success,
                                    !.phase = IF success THEN "planned" ELSE "failed"]
SwitchEnvironment == /\ \E e \in {1, 2}: state' = [state EXCEPT !.selected = e]
Open == /\ state.phase = "planned" /\ (~state.requiresCopy \/ state.copied)
        /\ state' = [state EXCEPT !.phase = "opened", !.opened = TRUE, !.handed = state.clicked]
Next == Begin \/ Copy \/ SwitchEnvironment \/ Open
TypeOK == /\ state.phase \in {"ready", "planned", "failed", "opened"}
          /\ state.selected \in {1, 2} /\ state.clicked \in {0, 1, 2}
          /\ state.handed \in {0, 1, 2} /\ state.copied \in BOOLEAN /\ state.opened \in BOOLEAN
CopiedBeforeOpen == state.opened => ~state.requiresCopy \/ state.copied
HandoffEnvironmentStable == state.opened => state.handed = state.clicked /\ state.clicked # 0
FailedCopyDoesNotOpen == state.phase = "failed" => ~state.opened
=============================================================================
