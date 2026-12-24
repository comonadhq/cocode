---- MODULE ScenarioMachine ----
EXTENDS Sequences, Naturals

VARIABLES path, faked, ran
vars == <<path, faked, ran>>
Commands == {"git", "gh"}
Has(folder, command) ==
  \/ folder = "fake" /\ command \in faked
  \/ folder = "signed-out" /\ command = "gh"
  \/ folder = "machine"
First(command) ==
  path[CHOOSE i \in 1..Len(path):
         /\ Has(path[i], command)
         /\ \A j \in 1..(i - 1): ~Has(path[j], command)]

Init ==
  /\ path = <<>>
  /\ faked \in SUBSET Commands
  /\ ran = [command \in Commands |-> [source |-> "none", faked |-> FALSE]]

Start ==
  /\ path = <<>>
  /\ path' = <<"fake", "signed-out", "machine">>
  /\ UNCHANGED <<faked, ran>>

Run ==
  /\ path # <<>>
  /\ \E command \in Commands:
       ran' = [ran EXCEPT ![command] =
                 [source |-> First(command), faked |-> command \in faked]]
  /\ UNCHANGED <<path, faked>>

RemoveFake ==
  /\ path # <<>>
  /\ \E command \in faked: faked' = faked \ {command}
  /\ UNCHANGED <<path, ran>>

Next == Start \/ Run \/ RemoveFake
Spec == Init /\ [][Next]_vars
FakeWins == \A command \in Commands:
  ran[command].faked => ran[command].source = "fake"
NoRealAccount == ran["gh"].source # "machine"
====
