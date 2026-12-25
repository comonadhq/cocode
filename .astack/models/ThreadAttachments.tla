-------------------------- MODULE ThreadAttachments --------------------------
EXTENDS Naturals

VARIABLES holders, file, run, cleanup, tries, decode, preview, answered

vars == <<holders, file, run, cleanup, tries, decode, preview, answered>>
threads == {"owner", "other"}
none == "none"

Init ==
  /\ holders = threads
  /\ file = TRUE
  /\ run = none
  /\ cleanup = none
  /\ tries = 0
  /\ decode = none
  /\ preview = FALSE
  /\ answered = none

StartRun ==
  /\ run = none /\ "owner" \in holders
  /\ run' = "preparing"
  /\ UNCHANGED <<holders, file, cleanup, tries, decode, preview, answered>>

DeliverPrompt ==
  /\ run = "preparing"
  /\ run' = "running"
  /\ UNCHANGED <<holders, file, cleanup, tries, decode, preview, answered>>

EndRun ==
  /\ run \in {"preparing", "running"}
  /\ run' = none
  /\ UNCHANGED <<holders, file, cleanup, tries, decode, preview, answered>>

Remove(thread) ==
  /\ IF thread = "owner" /\ run # none
     THEN /\ answered' = "in-use"
          /\ UNCHANGED <<holders, cleanup, tries, preview>>
     ELSE /\ answered' = "done"
          /\ holders' = holders \ {thread}
          /\ cleanup' = IF thread \in holders THEN "pending" ELSE cleanup
          /\ tries' = IF thread \in holders THEN 0 ELSE tries
          /\ preview' = IF thread = "owner" THEN FALSE ELSE preview
  /\ UNCHANGED <<file, run, decode>>

CleanUp ==
  /\ cleanup = "pending"
  /\ \/ /\ file' = IF holders = {} THEN FALSE ELSE file
        /\ cleanup' = none
        /\ tries' = 0
     \/ /\ tries' = tries + 1
        /\ cleanup' = IF tries = 1 THEN "failed" ELSE "pending"
        /\ UNCHANGED file
  /\ UNCHANGED <<holders, run, decode, preview, answered>>

RestartServer ==
  /\ run' = none
  /\ decode' = none
  /\ cleanup' = IF cleanup = "failed" THEN "pending" ELSE cleanup
  /\ tries' = IF cleanup = "failed" THEN 0 ELSE tries
  /\ UNCHANGED <<holders, file, preview, answered>>

StartDecode ==
  /\ decode = none /\ "owner" \in holders
  /\ decode' = "reading"
  /\ UNCHANGED <<holders, file, run, cleanup, tries, preview, answered>>

SavePreview ==
  /\ decode = "reading"
  /\ decode' = none
  /\ preview' = (preview \/ "owner" \in holders)
  /\ UNCHANGED <<holders, file, run, cleanup, tries, answered>>

Next ==
  \/ StartRun \/ DeliverPrompt \/ EndRun
  \/ \E thread \in threads : Remove(thread)
  \/ CleanUp \/ RestartServer \/ StartDecode \/ SavePreview

CleanUpWorks == CleanUp /\ cleanup' = none
RestartAfterFailure == RestartServer /\ cleanup = "failed"
Spec == Init /\ [][Next]_vars /\ SF_vars(CleanUpWorks) /\ WF_vars(RestartAfterFailure)

TypeOK ==
  /\ holders \subseteq threads
  /\ file \in BOOLEAN /\ preview \in BOOLEAN
  /\ run \in {none, "preparing", "running"}
  /\ cleanup \in {none, "pending", "failed"} /\ tries \in 0..2
  /\ decode \in {none, "reading"}
  /\ answered \in {none, "in-use", "done"}

FileOutlivesRecord == holders # {} => file
RunKeepsItsFile == run # none => file
PreviewNeedsRecord == preview => "owner" \in holders
NoFileIsForgotten == (holders = {} /\ file) => cleanup # none
TheLastFileGoes == (holders = {}) ~> ~file
=============================================================================
