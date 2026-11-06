---------------------------- MODULE IntegrationCommit ----------------------------
EXTENDS Naturals

Cmds == {"c1", "c2"}
Threads == {"t1", "t2"}
Appends == {"a1"}
Keys == Cmds \cup Appends
PerCmd(value) == [c \in Cmds |-> value]
PerKey(value) == [k \in Keys |-> value]
Count(present) == IF present THEN 1 ELSE 0
Idle == [key |-> "none", thread |-> "none", expectedEvent |-> FALSE,
         expectedHeader |-> FALSE, expectedEffect |-> FALSE,
         event |-> FALSE, header |-> FALSE, effect |-> FALSE]
NoReply == [kind |-> "none", cmd |-> "none", thread |-> "none"]
Request(k, t, event, effect, header) ==
    [Idle EXCEPT !.key = k, !.thread = t, !.expectedEvent = event,
                 !.expectedEffect = effect, !.expectedHeader = header]

VARIABLE state
Init == state = [tx |-> Idle, receipt |-> PerCmd("none"), owner |-> PerCmd("none"),
                 commits |-> PerKey(0), expectedEvents |-> PerKey(0),
                 expectedHeaders |-> PerKey(0), expectedEffects |-> PerKey(0),
                 events |-> PerKey(0), headers |-> PerKey(0), outbox |-> PerKey(0),
                 published |-> PerKey(0), reply |-> NoReply]
Begin(c, t, event, effect, header) ==
    state.tx.key = "none" /\ state.receipt[c] = "none" /\ (header => event)
    /\ state' = [state EXCEPT !.tx = Request(c, t, event, effect, header)]
BeginAppend(a, event, effect, header) ==
    state.tx.key = "none" /\ state.commits[a] = 0 /\ (header => event)
    /\ state' = [state EXCEPT !.tx = Request(a, "none", event, effect, header)]
Replay(c, t) == state.tx.key = "none" /\ state.receipt[c] = t
    /\ state' = [state EXCEPT !.reply = [kind |-> "replayed", cmd |-> c, thread |-> t]]
Reject(c, t) == state.tx.key = "none" /\ state.receipt[c] \notin {"none", t}
    /\ state' = [state EXCEPT !.reply = [kind |-> "rejected", cmd |-> c, thread |-> t]]
StageEvent == state.tx.key # "none" /\ state.tx.expectedEvent /\ ~state.tx.event
    /\ state' = [state EXCEPT !.tx.event = TRUE]
StageHeader == state.tx.event /\ state.tx.expectedHeader /\ ~state.tx.header
    /\ state' = [state EXCEPT !.tx.header = TRUE]
StageEffect == state.tx.key # "none" /\ state.tx.expectedEffect /\ ~state.tx.effect
    /\ state' = [state EXCEPT !.tx.effect = TRUE]
Commit == state.tx.key # "none"
    /\ state.tx.event = state.tx.expectedEvent
    /\ (state.tx.expectedHeader => state.tx.header)
    /\ state.tx.effect = state.tx.expectedEffect
    /\ state' = [state EXCEPT
                  !.receipt = IF state.tx.key \in Cmds
                    THEN [state.receipt EXCEPT ![state.tx.key] = state.tx.thread]
                    ELSE state.receipt,
                  !.owner = IF state.tx.key \in Cmds
                    THEN IF state.owner[state.tx.key] = "none"
                      THEN [state.owner EXCEPT ![state.tx.key] = state.tx.thread]
                      ELSE state.owner
                    ELSE state.owner,
                  !.commits[state.tx.key] = @ + 1,
                  !.expectedEvents[state.tx.key] = @ + Count(state.tx.expectedEvent),
                  !.expectedHeaders[state.tx.key] = @ + Count(state.tx.expectedHeader),
                  !.expectedEffects[state.tx.key] = @ + Count(state.tx.expectedEffect),
                  !.events[state.tx.key] = @ + Count(state.tx.event),
                  !.headers[state.tx.key] = @ + Count(state.tx.header),
                  !.outbox[state.tx.key] = @ + Count(state.tx.effect),
                  !.tx = Idle]
Rollback == state.tx.key # "none" /\ state' = [state EXCEPT !.tx = Idle]
PublishEffect(k) == state.outbox[k] > state.published[k]
    /\ state' = [state EXCEPT !.published[k] = @ + 1]
Stutter == UNCHANGED state
Next == (\E c \in Cmds, t \in Threads:
           (\E event, effect, header \in BOOLEAN: Begin(c, t, event, effect, header))
           \/ Replay(c, t) \/ Reject(c, t))
        \/ (\E a \in Appends, event, effect, header \in BOOLEAN:
              BeginAppend(a, event, effect, header))
        \/ StageEvent \/ StageHeader \/ StageEffect \/ Commit \/ Rollback
        \/ (\E k \in Keys: PublishEffect(k)) \/ Stutter
TypeOK == state.tx \in [key: Keys \cup {"none"}, thread: Threads \cup {"none"},
                        expectedEvent: BOOLEAN, expectedHeader: BOOLEAN, expectedEffect: BOOLEAN,
                        event: BOOLEAN, header: BOOLEAN, effect: BOOLEAN]
          /\ state.receipt \in [Cmds -> Threads \cup {"none"}]
          /\ state.owner \in [Cmds -> Threads \cup {"none"}]
          /\ state.commits \in [Keys -> 0..2]
          /\ state.expectedEvents \in [Keys -> 0..2]
          /\ state.expectedHeaders \in [Keys -> 0..2]
          /\ state.expectedEffects \in [Keys -> 0..2]
          /\ state.events \in [Keys -> 0..2]
          /\ state.headers \in [Keys -> 0..2]
          /\ state.outbox \in [Keys -> 0..2]
          /\ state.published \in [Keys -> 0..2]
          /\ state.reply \in [kind: {"none", "replayed", "rejected"},
                              cmd: Cmds \cup {"none"}, thread: Threads \cup {"none"}]
HeadersCommitWithEvents == \A k \in Keys: state.headers[k] = state.expectedHeaders[k]
EffectsCommitWithEvents == \A k \in Keys: state.outbox[k] = state.expectedEffects[k]
EventsCommitWithBatch == \A k \in Keys: state.events[k] = state.expectedEvents[k]
ReceiptMatchesCommit == \A c \in Cmds: (state.receipt[c] # "none") = (state.commits[c] > 0)
CommandCommitsOnce == \A c \in Cmds: state.commits[c] <= 1
ReceiptOwnerStable == \A c \in Cmds: state.receipt[c] # "none" =>
    state.receipt[c] = state.owner[c]
ReplyMatchesReceiptOwner ==
    CASE state.reply.kind = "replayed" -> state.receipt[state.reply.cmd] = state.reply.thread
      [] state.reply.kind = "rejected" -> state.receipt[state.reply.cmd] \notin {"none", state.reply.thread}
      [] OTHER -> TRUE
PublishAfterCommit == \A k \in Keys: state.published[k] <= state.outbox[k]
=============================================================================
