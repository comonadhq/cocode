---- MODULE ScenarioMachine ----
EXTENDS Sequences, Naturals

VARIABLES path, user, faked, ran
vars == <<path, user, faked, ran>>
Commands == {"git", "gh"}
Has(folder, command) == folder = "machine" \/ command \in faked
First(command) ==
  path[CHOOSE i \in 1..Len(path):
         /\ Has(path[i], command)
         /\ \A j \in 1..(i - 1): ~Has(path[j], command)]
Account(source) == IF source = "fake" THEN "none" ELSE user

Init ==
  /\ path = <<>>
  /\ user = "none"
  /\ faked \in SUBSET Commands
  /\ ran = [command \in Commands |->
              [source |-> "none", account |-> "none", faked |-> FALSE]]

Start ==
  /\ path = <<>>
  /\ path' = <<"fake", "machine">>
  /\ user' = "scenario"
  /\ UNCHANGED <<faked, ran>>

Run ==
  /\ path # <<>>
  /\ \E command \in Commands:
       ran' = [ran EXCEPT ![command] =
                 [source |-> First(command),
                  account |-> Account(First(command)),
                  faked |-> command \in faked]]
  /\ UNCHANGED <<path, user, faked>>

RemoveFake ==
  /\ path # <<>>
  /\ \E command \in faked: faked' = faked \ {command}
  /\ UNCHANGED <<path, user, ran>>

Next == Start \/ Run \/ RemoveFake
Spec == Init /\ [][Next]_vars
FakeWins == \A command \in Commands:
  ran[command].faked => ran[command].source = "fake"
NoRealAccount == \A command \in Commands: ran[command].account # "machine"
====
