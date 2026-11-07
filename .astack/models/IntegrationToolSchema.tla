------------------------- MODULE IntegrationToolSchema -------------------------
EXTENDS Naturals

ValueSets == {{"string"}, {"url", "number"}}
Values == {"string", "url", "number", "null", "jsonString"}

VARIABLE state
Init == \E values \in ValueSets, optional \in BOOLEAN, nullable \in BOOLEAN,
           nested \in BOOLEAN, fallback \in BOOLEAN:
    state = [values |-> values, optional |-> optional, nullable |-> nullable,
             nested |-> nested, fallback |-> fallback,
             directNulls |-> (IF optional THEN 1 ELSE 0) +
                            (IF nullable /\ ~nested THEN 1 ELSE 0),
             nestedNulls |-> IF nullable /\ nested THEN 1 ELSE 0,
             phase |-> "raw", output |-> {}, advertisedRequired |-> FALSE]
RemoveOmission == state.phase = "raw"
    /\ state' = [state EXCEPT !.phase = "value",
                  !.directNulls = @ - (IF state.optional THEN 1 ELSE 0)]
CompactSchema == state.phase = "value"
    /\ LET flattened == state.values \cup
               (IF state.directNulls + state.nestedNulls > 0 THEN {"null"} ELSE {}) \cup
               (IF state.fallback THEN {"jsonString"} ELSE {})
       IN state' = [state EXCEPT !.phase = "compacted",
                     !.output = flattened \ {"jsonString"},
                     !.advertisedRequired = ~state.optional]
Stutter == UNCHANGED state
Next == RemoveOmission \/ CompactSchema \/ Stutter
TypeOK == state.values \in ValueSets /\ state.optional \in BOOLEAN
          /\ state.nullable \in BOOLEAN /\ state.nested \in BOOLEAN
          /\ state.fallback \in BOOLEAN /\ state.directNulls \in 0..2
          /\ state.nestedNulls \in 0..1 /\ state.output \subseteq Values
          /\ state.advertisedRequired \in BOOLEAN
          /\ state.phase \in {"raw", "value", "compacted"}
SchemaNullPreserved == state.phase = "compacted" =>
    ("null" \in state.output) = state.nullable
SchemaValuesPreserved == state.phase = "compacted" =>
    state.output \ {"null"} = state.values
SchemaRequiredPreserved == state.phase = "compacted" =>
    state.advertisedRequired = ~state.optional
=============================================================================
