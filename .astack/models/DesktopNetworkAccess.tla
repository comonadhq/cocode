---- MODULE DesktopNetworkAccess ----

VARIABLES source, follows, connect, listening
vars == <<source, follows, connect, listening>>
Sources == {"desktop-off", "desktop-on", "default"}
Bound(host) == IF host = "desktop-on" THEN {"loopback", "lan"} ELSE {"loopback"}

Init ==
  /\ source \in Sources
  /\ follows = "unresolved"
  /\ connect = FALSE
  /\ listening = {}

Resolve ==
  /\ follows = "unresolved"
  /\ follows' = IF source = "default" THEN "connect" ELSE "host"
  /\ listening' = Bound(source)
  /\ UNCHANGED <<source, connect>>

Connect ==
  /\ follows # "unresolved"
  /\ connect' = ~connect
  /\ listening' = IF follows = "connect" /\ connect'
                    THEN {"loopback", "lan"}
                    ELSE Bound(source)
  /\ UNCHANGED <<source, follows>>

Next == Resolve \/ Connect
Spec == Init /\ [][Next]_vars
OffStaysOnLoopback == source = "desktop-off" => listening \subseteq {"loopback"}
DefaultHostOpens == (source = "default" /\ connect) => "lan" \in listening
====
