---- MODULE BrowserDraftIsolation ----
VARIABLES origin, saved, loaded

Files == {"writer", "sidebar"}
Empty == "empty"
Init ==
  /\ origin \in {Empty, "previous"}
  /\ saved = [file \in Files |-> Empty]
  /\ loaded = saved

Flush(file) ==
  /\ saved' = [saved EXCEPT ![file] = file]
  /\ UNCHANGED <<origin, loaded>>

Open(file) ==
  /\ loaded' = [loaded EXCEPT ![file] = saved[file]]
  /\ UNCHANGED <<origin, saved>>

Next == \E file \in Files : Flush(file) \/ Open(file)
Spec == Init /\ [][Next]_<<origin, saved, loaded>>
PrivateWrites == origin \notin Files /\ \A file \in Files : saved[file] \in {Empty, file}
PrivateReads == \A file \in Files : loaded[file] \in {Empty, file}
====
