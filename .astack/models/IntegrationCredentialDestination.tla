------------------ MODULE IntegrationCredentialDestination ------------------

Destinations == {"saved", "new"}
Credentials == {"none", "redacted", "savedReference", "newReference", "entered"}
References == {"savedReference", "newReference"}
Operations == {"saveGenerator", "saveDevice", "list", "probe"}
Outcomes == {"pending", "denied", "none", "saved", "entered", "reference"}

VARIABLE state

Init == state \in [destination: Destinations, input: Credentials, operation: Operations,
                   settings: BOOLEAN, providers: BOOLEAN, outcome: {"pending"}]

Authorize == CASE state.operation = "list" ->
                    state.providers /\ (state.input \notin References \/ state.settings)
                [] state.operation = "saveGenerator" -> state.providers
                [] OTHER -> state.settings /\ (state.input \notin References \/ state.providers)

KeepSaved == state.destination = "saved"

ResolveDestination ==
  /\ state.outcome = "pending"
  /\ state' = [state EXCEPT !.outcome =
       IF ~Authorize THEN "denied"
       ELSE CASE state.input = "none" -> "none"
              [] state.input = "entered" -> "entered"
              [] state.input = "newReference" -> "reference"
              [] state.operation = "probe" /\ state.input = "savedReference" -> "reference"
              [] OTHER -> IF KeepSaved THEN "saved" ELSE "none"]

Next == ResolveDestination \/ UNCHANGED state
TypeOK == state \in [destination: Destinations, input: Credentials, operation: Operations,
                     settings: BOOLEAN, providers: BOOLEAN, outcome: Outcomes]
SavedCredentialStaysAtDestination == state.outcome = "saved" => state.destination = "saved"
NamedCredentialRequiresProvider ==
  state.input \in References /\ state.outcome \in {"saved", "reference"}
    => state.providers /\ (state.operation = "saveGenerator" \/ state.settings)
=============================================================================
