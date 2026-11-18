------------------------- MODULE IntegrationScopedRoutes -------------------------
EXTENDS Naturals

VARIABLE state

Pairing == [kind: {"pairing"}, scheme: {"http", "https", "app", "invalid"},
            loopback: BOOLEAN, sameEnvironment: BOOLEAN, evaluated: BOOLEAN, shareable: BOOLEAN]
Retry == [kind: {"retry"}, first: {"failed", "ready", "pending"},
          second: {"failed", "ready", "pending"}, firstReads: 0..1, secondReads: 0..1]
Title == [kind: {"title"}, rendered: BOOLEAN, drawn: BOOLEAN, hiddenCopy: BOOLEAN]
Socket == [kind: {"socket"}, managed: BOOLEAN, sameAuthority: BOOLEAN,
           primary: BOOLEAN, bootstrap: BOOLEAN, peerLocal: BOOLEAN, forwarded: BOOLEAN,
           clientPrefersPlain: BOOLEAN, upgraded: BOOLEAN, compressed: BOOLEAN]
Icon == [kind: {"icon"}, imageOnly: BOOLEAN, empty: BOOLEAN, queried: BOOLEAN,
         prefiltered: BOOLEAN, typedRankingKept: BOOLEAN]

Language == [kind: {"language"}, saved: {"en", "foreign", "system"},
             foreignCatalog: BOOLEAN, configured: BOOLEAN,
             visible: {"unset", "en", "foreign"}, validationPassed: BOOLEAN]

Init ==
  \/ state \in {s \in Pairing : ~s.evaluated /\ ~s.shareable}
  \/ state \in {s \in Retry : s.firstReads = 0 /\ s.secondReads = 0}
  \/ state \in {s \in Title : ~s.rendered /\ ~s.drawn /\ ~s.hiddenCopy}
  \/ state \in {s \in Socket : ~s.upgraded /\ s.compressed}
  \/ state \in {s \in Icon : ~s.queried /\ ~s.prefiltered /\ s.typedRankingKept}
  \/ state \in {s \in Language : ~s.configured /\ s.visible = "unset" /\ ~s.validationPassed}

SharePairingOrigin ==
  /\ state.kind = "pairing"
  /\ state' = [state EXCEPT !.evaluated = TRUE,
       !.shareable = state.sameEnvironment /\ state.scheme \in {"http", "https"} /\ ~state.loopback]

RetryCandidates ==
  /\ state.kind = "retry"
  /\ state' = [state EXCEPT
       !.firstReads = IF state.first = "failed" THEN 1 ELSE state.firstReads,
       !.secondReads = IF state.second = "failed" THEN 1 ELSE state.secondReads,
       !.first = IF state.first = "failed" THEN "pending" ELSE state.first,
       !.second = IF state.second = "failed" THEN "pending" ELSE state.second]

ExposeDrawnTitle ==
  /\ state.kind = "title"
  /\ state' = [state EXCEPT !.rendered = TRUE, !.drawn = TRUE, !.hiddenCopy = FALSE]

NegotiateSocket ==
  /\ state.kind = "socket"
  /\ state' = [state EXCEPT !.upgraded = TRUE,
       !.compressed = ~(state.managed /\ state.sameAuthority /\ state.primary /\
         state.bootstrap /\ state.peerLocal /\ ~state.forwarded /\ state.clientPrefersPlain)]

BrowseIcons ==
  /\ state.kind = "icon"
  /\ state' = [state EXCEPT !.queried = TRUE,
       !.prefiltered = state.imageOnly /\ state.empty, !.typedRankingKept = TRUE]

ConfigureEnglish ==
  /\ state.kind = "language"
  /\ state' = [state EXCEPT !.configured = TRUE, !.visible = "en",
       !.validationPassed = ~state.foreignCatalog]

Next ==
  \/ SharePairingOrigin \/ RetryCandidates \/ ExposeDrawnTitle \/ NegotiateSocket
  \/ BrowseIcons \/ ConfigureEnglish \/ UNCHANGED state

TypeOK == state \in Pairing \cup Retry \cup Title \cup Socket \cup Icon \cup Language

PairingOriginIsShareable ==
  IF state.kind = "pairing" /\ state.evaluated THEN
    state.shareable = (state.sameEnvironment /\ state.scheme \in {"http", "https"} /\ ~state.loopback)
  ELSE TRUE

OnlyFailedScopeBeginsRead ==
  IF state.kind = "retry" THEN
    /\ state.firstReads = 1 => state.first = "pending"
    /\ state.secondReads = 1 => state.second = "pending"
  ELSE TRUE

TitleUsesDrawnText ==
  IF state.kind = "title" /\ state.rendered THEN state.drawn /\ ~state.hiddenCopy ELSE TRUE

OnlyOwnedLocalSocketCanUsePlainFrames ==
  IF state.kind = "socket" /\ state.upgraded THEN
    ~state.compressed =>
      state.managed /\ state.sameAuthority /\ state.primary /\ state.bootstrap /\
      state.peerLocal /\ ~state.forwarded /\ state.clientPrefersPlain
  ELSE TRUE

TypedIconSearchKeepsRanking ==
  IF state.kind = "icon" /\ state.queried THEN
    /\ state.prefiltered = (state.imageOnly /\ state.empty)
    /\ ~state.empty => state.typedRankingKept
  ELSE TRUE

UserInterfaceStaysEnglish ==
  IF state.kind = "language" /\ state.configured THEN
    /\ state.visible = "en"
    /\ state.validationPassed = ~state.foreignCatalog
  ELSE TRUE
==================================================================================
