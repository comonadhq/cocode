------------------------- MODULE IntegrationViewerBoundaries -------------------------
EXTENDS Naturals

VARIABLE state

Diff == [kind: {"diff"}, folded: BOOLEAN, matches: BOOLEAN,
         managed: BOOLEAN, completed: BOOLEAN, revealed: BOOLEAN]
Editor == [kind: {"editor"}, findOpen: BOOLEAN,
           target: {"find", "code", "beside", "outside"},
           sent: BOOLEAN, receiver: {"none", "find", "editor", "other"}]
Catalog == [kind: {"catalog"}, exitOkay: BOOLEAN, parseError: BOOLEAN,
            keysEqual: BOOLEAN, checked: BOOLEAN, accepted: BOOLEAN]
Delegate == [kind: {"delegate"}, wire: {"object", "quoted", "invalid"},
             valid: BOOLEAN, selected: {"one", "two"}, attempted: BOOLEAN,
             advertised: {"object", "union"}, decoded: {"none", "one", "two"}]
Device == [kind: {"device"}, ios: BOOLEAN, live: BOOLEAN, allowed: BOOLEAN,
           delivered: BOOLEAN, aggregateReads: 0..1]

Init ==
  \/ state \in {s \in Diff : ~s.completed /\ ~s.revealed}
  \/ state \in {s \in Editor : ~s.sent /\ s.receiver = "none"}
  \/ state \in {s \in Catalog : ~s.checked /\ ~s.accepted}
  \/ state \in {s \in Delegate : ~s.attempted /\ s.advertised = "object" /\ s.decoded = "none"}
  \/ state \in {s \in Device : ~s.delivered /\ s.aggregateReads = 0}

RevealDiffMatch ==
  /\ state.kind = "diff"
  /\ state' = [state EXCEPT !.completed = TRUE,
       !.revealed = state.matches /\ (~state.folded \/ state.managed)]

ReceiveEditorInput ==
  /\ state.kind = "editor"
  /\ state' = [state EXCEPT !.sent = TRUE,
       !.receiver = CASE state.target = "find" /\ state.findOpen -> "find"
                      [] state.target \in {"code", "beside"} -> "editor"
                      [] OTHER -> "other"]

ValidateCatalogSource ==
  /\ state.kind = "catalog"
  /\ state' = [state EXCEPT !.checked = TRUE,
       !.accepted = state.exitOkay /\ ~state.parseError /\ state.keysEqual]

DecodeDelegateTarget ==
  /\ state.kind = "delegate"
  /\ state' = [state EXCEPT !.attempted = TRUE,
       !.decoded = IF state.valid /\ state.wire # "invalid" THEN state.selected ELSE "none"]

DeliverDevice ==
  /\ state.kind = "device" /\ state.allowed
  /\ state' = [state EXCEPT !.delivered = TRUE,
       !.aggregateReads = IF state.ios /\ state.live THEN 1 ELSE 0]

Next ==
  \/ RevealDiffMatch \/ ReceiveEditorInput \/ ValidateCatalogSource
  \/ DecodeDelegateTarget \/ DeliverDevice \/ UNCHANGED state

TypeOK == state \in Diff \cup Editor \cup Catalog \cup Delegate \cup Device

ManagedFindRevealsMatches ==
  IF state.kind = "diff" /\ state.completed THEN
    /\ state.revealed => state.matches
    /\ state.matches /\ state.managed => state.revealed
  ELSE TRUE

EditorInputKeepsItsReceiver ==
  IF state.kind = "editor" /\ state.sent THEN
    /\ state.target \in {"code", "beside"} => state.receiver = "editor"
    /\ state.target = "find" /\ state.findOpen => state.receiver = "find"
  ELSE TRUE

CatalogRequiresParsedSource ==
  IF state.kind = "catalog" THEN
    state.accepted => state.checked /\ state.exitOkay /\ ~state.parseError /\ state.keysEqual
  ELSE TRUE

DelegateKeepsObjectContract ==
  IF state.kind = "delegate" THEN
    /\ state.advertised = "object"
    /\ state.decoded # "none" => state.attempted /\ state.valid /\ state.wire # "invalid"
    /\ state.attempted /\ state.valid /\ state.wire # "invalid" => state.decoded = state.selected
  ELSE TRUE

ActivityReadsOnlyForLiveDevice ==
  IF state.kind = "device" THEN
    /\ state.aggregateReads = 1 => state.delivered /\ state.ios /\ state.live /\ state.allowed
    /\ state.delivered /\ state.ios /\ state.live => state.aggregateReads = 1
  ELSE TRUE
======================================================================================
