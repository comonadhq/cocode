---------------------------- MODULE EventLogPrune ----------------------------
EXTENDS Naturals, Integers

CONSTANTS PruneMaxSeq, PruneLegacySeqs

VARIABLE pruneState

PruneSeqs == 1..PruneMaxSeq
PruneMin(a, b) == IF a < b THEN a ELSE b
PruneMax(a, b) == IF a > b THEN a ELSE b
PruneRange(low, high) == {s \in PruneSeqs : low < s /\ s <= high}
PruneIdleReader == [phase |-> "idle", cursor |-> 0, through |-> 0, seen |-> {}]

PruneInit ==
  pruneState = [head |-> 0, log |-> {}, cursor |-> 0, mark |-> -1, due |-> FALSE,
                published |-> 0, pending |-> 0, deleting |-> FALSE,
                reader |-> PruneIdleReader, outcome |-> "none"]

PruneAppend ==
  /\ pruneState.head < PruneMaxSeq
  /\ pruneState' = [pruneState EXCEPT !.head = @ + 1, !.log = @ \cup {pruneState.head + 1}]

PruneCapture ==
  /\ pruneState.cursor < pruneState.head
  /\ pruneState' = [pruneState EXCEPT !.cursor = @ + 1]

PruneAge ==
  /\ pruneState.mark >= 0
  /\ ~pruneState.due
  /\ pruneState' = [pruneState EXCEPT !.due = TRUE]

PruneFirstMark ==
  /\ pruneState.mark = -1
  /\ pruneState' = [pruneState EXCEPT !.mark = pruneState.head]

PrunePublish ==
  /\ pruneState.due
  /\ ~pruneState.deleting
  /\ LET through == PruneMin(PruneMin(pruneState.mark, pruneState.head), pruneState.cursor - 1)
     IN pruneState' = [pruneState EXCEPT
          !.published = PruneMax(@, through),
          !.pending = through,
          !.deleting = TRUE,
          !.mark = pruneState.head,
          !.due = FALSE]

PruneDelete ==
  /\ pruneState.deleting
  /\ pruneState' = [pruneState EXCEPT
       !.log = {s \in @ : s > pruneState.pending \/ s = pruneState.head},
       !.deleting = FALSE]

PruneLegacy ==
  LET bound == PruneMin(pruneState.head, pruneState.cursor - 1)
      gone == {s \in pruneState.log \cap PruneLegacySeqs : s <= bound}
  IN /\ gone # {}
     /\ pruneState' = [pruneState EXCEPT !.log = @ \ gone]

PruneResumeStart(c) ==
  /\ pruneState.reader.phase = "idle"
  /\ c \in 0..pruneState.head
  /\ IF c < pruneState.head /\ c < pruneState.published
       THEN pruneState' = [pruneState EXCEPT !.outcome = "snapshot"]
       ELSE pruneState' = [pruneState EXCEPT !.reader =
              [phase |-> "checked", cursor |-> c, through |-> pruneState.head, seen |-> {}]]

PruneResumeRead ==
  /\ pruneState.reader.phase = "checked"
  /\ pruneState' = [pruneState EXCEPT !.reader = [@ EXCEPT
       !.phase = "read",
       !.seen = pruneState.log \cap PruneRange(pruneState.reader.cursor, pruneState.reader.through)]]

PruneResumeFinish ==
  /\ pruneState.reader.phase = "read"
  /\ LET r == pruneState.reader
     IN pruneState' = [pruneState EXCEPT
          !.reader = PruneIdleReader,
          !.outcome = IF r.cursor < r.through /\ r.cursor < pruneState.published THEN "snapshot"
                      ELSE IF PruneRange(r.cursor, r.through) \ PruneLegacySeqs \subseteq r.seen
                           THEN "replay"
                           ELSE "partial"]

PruneNext ==
  \/ PruneAppend
  \/ PruneCapture
  \/ PruneAge
  \/ PruneFirstMark
  \/ PrunePublish
  \/ PruneDelete
  \/ PruneLegacy
  \/ \E c \in 0..PruneMaxSeq : PruneResumeStart(c)
  \/ PruneResumeRead
  \/ PruneResumeFinish

PruneSpec == PruneInit /\ [][PruneNext]_pruneState

PruneTypeOK ==
  /\ pruneState.head \in 0..PruneMaxSeq
  /\ pruneState.log \subseteq 1..pruneState.head
  /\ pruneState.cursor \in 0..pruneState.head
  /\ pruneState.mark \in -1..pruneState.head
  /\ pruneState.due \in BOOLEAN
  /\ pruneState.published \in 0..pruneState.head
  /\ pruneState.pending \in -1..pruneState.head
  /\ pruneState.deleting \in BOOLEAN
  /\ pruneState.reader.phase \in {"idle", "checked", "read"}
  /\ pruneState.outcome \in {"none", "snapshot", "replay", "partial"}

PruneCaptureSafe ==
  \A s \in 1..pruneState.head : s >= pruneState.cursor => s \in pruneState.log

PruneBoundaryCovers ==
  \A s \in 1..pruneState.head :
    s \notin pruneState.log => (s <= pruneState.published \/ s \in PruneLegacySeqs)

PruneReplayComplete == pruneState.outcome # "partial"
=============================================================================
