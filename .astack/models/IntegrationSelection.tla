------------------------- MODULE IntegrationSelection -------------------------
EXTENDS Naturals

Rows == {"take", "adapt", "skip", "defer", "covered"}
Accepted == {"take", "adapt"}

VARIABLE state
Init == state = [present |-> {}]
ImportRow(r) == r \notin state.present /\ r \in Accepted
    /\ state' = [state EXCEPT !.present = @ \cup {r}]
Stutter == UNCHANGED state
Next == (\E r \in Rows: ImportRow(r)) \/ Stutter
TypeOK == state.present \subseteq Rows
ExclusionsStayOut == state.present \subseteq Accepted
=============================================================================
