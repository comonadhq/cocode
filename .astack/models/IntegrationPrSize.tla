--------------------------- MODULE IntegrationPrSize ---------------------------
EXTENDS Naturals, Sequences

LineCounts == {0, 9, 10, 29, 30, 99, 100, 499, 500, 999, 1000}
Rows == [lines: LineCounts, test: BOOLEAN]
Inputs == UNION {[1..n -> Rows] : n \in 0..2}
Labels == {"none", "XS", "S", "M", "L", "XL", "XXL"}
RECURSIVE Total(_, _), NonTestTotal(_, _)
Total(rows, n) == IF n = 0 THEN 0 ELSE Total(rows, n - 1) + rows[n].lines
NonTestTotal(rows, n) == IF n = 0 THEN 0 ELSE
    NonTestTotal(rows, n - 1) + (IF rows[n].test THEN 0 ELSE rows[n].lines)
Label(lines) == CASE lines < 10 -> "XS"
                 [] lines < 30 -> "S"
                 [] lines < 100 -> "M"
                 [] lines < 500 -> "L"
                 [] lines < 1000 -> "XL"
                 [] OTHER -> "XXL"

VARIABLE state
Init == \E rows \in Inputs:
    state = [rows |-> rows, phase |-> "all", allRead |-> 0, nonTestRead |-> 0,
             total |-> 0, nonTest |-> 0, failed |-> FALSE, label |-> "none"]
ReadAll == state.phase = "all" /\ state.allRead < Len(state.rows)
    /\ state' = [state EXCEPT !.allRead = @ + 1,
                  !.total = @ + state.rows[state.allRead + 1].lines]
FinishAll == state.phase = "all" /\ state.allRead = Len(state.rows)
    /\ state' = [state EXCEPT !.phase = "nonTest"]
ReadNonTest == state.phase = "nonTest" /\ state.nonTestRead < Len(state.rows)
    /\ state' = [state EXCEPT !.nonTestRead = @ + 1,
                  !.nonTest = @ + (IF state.rows[state.nonTestRead + 1].test
                                  THEN 0 ELSE state.rows[state.nonTestRead + 1].lines)]
FinishNonTest == state.phase = "nonTest" /\ state.nonTestRead = Len(state.rows)
    /\ state' = [state EXCEPT !.phase = "ready"]
FailSize == state.phase \in {"all", "nonTest"}
    /\ state' = [state EXCEPT !.phase = "failed", !.failed = TRUE]
PublishSize == state.phase = "ready"
    /\ LET effective == IF state.nonTest = 0 THEN state.total ELSE state.nonTest
       IN state' = [state EXCEPT !.phase = "published", !.label = Label(effective)]
Stutter == UNCHANGED state
Next == ReadAll \/ FinishAll \/ ReadNonTest \/ FinishNonTest \/ FailSize \/ PublishSize \/ Stutter
TypeOK == state.rows \in Inputs /\ state.allRead \in 0..Len(state.rows)
          /\ state.nonTestRead \in 0..Len(state.rows)
          /\ state.total \in 0..2000 /\ state.nonTest \in 0..2000
          /\ state.failed \in BOOLEAN /\ state.label \in Labels
          /\ state.phase \in {"all", "nonTest", "ready", "failed", "published"}
SizePrefixExact == state.total = Total(state.rows, state.allRead)
    /\ state.nonTest = NonTestTotal(state.rows, state.nonTestRead)
SizeCountsComplete == state.phase \in {"ready", "published"} =>
    state.allRead = Len(state.rows) /\ state.nonTestRead = Len(state.rows)
FailedSizeHasNoLabel == state.failed => state.label = "none"
SizeLabelExact == state.phase = "published" =>
    state.label = Label(IF NonTestTotal(state.rows, Len(state.rows)) = 0
                       THEN Total(state.rows, Len(state.rows))
                       ELSE NonTestTotal(state.rows, Len(state.rows)))
=============================================================================
