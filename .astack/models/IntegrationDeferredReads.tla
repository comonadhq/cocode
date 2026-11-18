---------------------- MODULE IntegrationDeferredReads ----------------------

VARIABLE state

Transcripts == [mode: {"import"}, sameProject: BOOLEAN, matchingHistory: BOOLEAN,
                createsThread: BOOLEAN, certified: BOOLEAN, counted: BOOLEAN]
Browser == [mode: {"title"}, sameNavigation: BOOLEAN, sameFailure: BOOLEAN,
            successor: BOOLEAN, published: BOOLEAN]
Projection == [mode: {"projection"}, pending: BOOLEAN, recent: BOOLEAN, retained: BOOLEAN,
               validPayload: BOOLEAN, matchingMessage: BOOLEAN, returned: BOOLEAN, itemFound: BOOLEAN]
Git == [mode: {"git"}, rootsComplete: BOOLEAN, hasUntrackedRoots: BOOLEAN, skipped: BOOLEAN]
Routing == [mode: {"route"}, sameInstance: BOOLEAN, sameSettings: BOOLEAN,
            knownRoute: BOOLEAN, usesReportedRoute: BOOLEAN]

Compaction == [mode: {"compact"}, historical: BOOLEAN, visible: BOOLEAN, offered: BOOLEAN]

Init ==
  \/ state \in [mode: {"import"}, sameProject: BOOLEAN, matchingHistory: BOOLEAN,
                createsThread: BOOLEAN, certified: {FALSE}, counted: {FALSE}]
  \/ state \in [mode: {"title"}, sameNavigation: BOOLEAN, sameFailure: BOOLEAN,
                successor: BOOLEAN, published: {FALSE}]
  \/ state \in [mode: {"projection"}, pending: BOOLEAN, recent: BOOLEAN, retained: BOOLEAN,
                validPayload: BOOLEAN, matchingMessage: BOOLEAN, returned: {FALSE}, itemFound: {FALSE}]
  \/ state \in [mode: {"git"}, rootsComplete: BOOLEAN, hasUntrackedRoots: BOOLEAN, skipped: {FALSE}]
  \/ state \in [mode: {"route"}, sameInstance: BOOLEAN, sameSettings: BOOLEAN,
                knownRoute: BOOLEAN, usesReportedRoute: {FALSE}]
  \/ state \in [mode: {"compact"}, historical: BOOLEAN, visible: BOOLEAN, offered: {FALSE}]

CertifyImport ==
  /\ state.mode = "import" /\ state.sameProject /\ state.matchingHistory
  /\ state' = [state EXCEPT !.certified = TRUE, !.counted = state.createsThread]

PublishTitle ==
  /\ state.mode = "title" /\ state.sameNavigation /\ state.sameFailure /\ state.successor
  /\ state' = [state EXCEPT !.published = TRUE]

ReadProjection ==
  /\ state.mode = "projection"
  /\ state' = [state EXCEPT !.returned = state.retained /\ (state.pending \/ state.recent),
               !.itemFound = state.validPayload /\ state.matchingMessage]

SkipUntrackedScan ==
  /\ state.mode = "git" /\ state.rootsComplete /\ ~state.hasUntrackedRoots
  /\ state' = [state EXCEPT !.skipped = TRUE]

UseReportedRoute ==
  /\ state.mode = "route" /\ state.sameInstance /\ state.sameSettings /\ state.knownRoute
  /\ state' = [state EXCEPT !.usesReportedRoute = TRUE]

OfferCompaction ==
  /\ state.mode = "compact" /\ (state.historical \/ state.visible)
  /\ state' = [state EXCEPT !.offered = TRUE]

Next == CertifyImport \/ PublishTitle \/ ReadProjection \/ SkipUntrackedScan
        \/ UseReportedRoute \/ OfferCompaction \/ UNCHANGED state
TypeOK == state \in Transcripts \cup Browser \cup Projection \cup Git \cup Routing \cup Compaction

ImportCertifiesRetainedHistory ==
  IF state.mode = "import" THEN
    /\ state.certified => state.sameProject /\ state.matchingHistory
    /\ state.counted => state.certified /\ state.createsThread
  ELSE TRUE
PublishedTitleFollowsNavigation ==
  IF state.mode = "title" THEN state.published => state.sameNavigation /\ state.sameFailure /\ state.successor
  ELSE TRUE
BoundedReadKeepsMatchingItems ==
  IF state.mode = "projection" THEN
    /\ state.returned => state.retained /\ (state.pending \/ state.recent)
    /\ state.itemFound => state.validPayload /\ state.matchingMessage
  ELSE TRUE
SkippedUntrackedScanHasEvidence ==
  IF state.mode = "git" THEN state.skipped => state.rootsComplete /\ ~state.hasUntrackedRoots
  ELSE TRUE
ProviderRouteMatchesSettings ==
  IF state.mode = "route" THEN state.usesReportedRoute => state.sameInstance /\ state.sameSettings /\ state.knownRoute
  ELSE TRUE
CompactionRequiresConversation ==
  IF state.mode = "compact" THEN state.offered => state.historical \/ state.visible ELSE TRUE
=============================================================================
