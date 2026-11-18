---------------------------- MODULE IntegrationDpop ----------------------------
EXTENDS Naturals

Routes == {"exchange", "protected"}
Phases == {"received", "verified", "refused", "granted"}

VARIABLE state

Init == state \in [route: Routes, phase: {"received"}, valid: BOOLEAN,
                   used: BOOLEAN, writes: {0}]
CheckProof == /\ state.phase = "received"
              /\ state' = [state EXCEPT !.phase = IF state.valid THEN "verified" ELSE "refused"]
Exchange == /\ state.phase = "verified" /\ state.route = "exchange"
            /\ state' = [state EXCEPT !.phase = "granted"]
Consume == /\ state.phase = "verified" /\ state.route = "protected" /\ ~state.used
           /\ state' = [state EXCEPT !.phase = "granted", !.used = TRUE, !.writes = 1]
RejectReplay == /\ state.phase = "verified" /\ state.route = "protected" /\ state.used
                /\ state' = [state EXCEPT !.phase = "refused"]

Next == CheckProof \/ Exchange \/ Consume \/ RejectReplay \/ UNCHANGED state
TypeOK == state \in [route: Routes, phase: Phases, valid: BOOLEAN, used: BOOLEAN, writes: 0..1]
CredentialExchangeNoWrite == state.route = "exchange" => state.writes = 0
ProtectedAccessConsumesProof == (state.route = "protected" /\ state.phase = "granted")
                                  => (state.valid /\ state.used /\ state.writes = 1)
=============================================================================
