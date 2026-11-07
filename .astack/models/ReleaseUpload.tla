------------------------- MODULE ReleaseUpload -------------------------
EXTENDS FiniteSets

CONSTANTS Sources, ApiTests, ReleaseHandler, InstallHook
VARIABLES phase, uploaded

vars == <<phase, uploaded>>

Init == /\ phase = "pending"
        /\ uploaded = {}

SelectUpload == /\ phase = "pending"
                /\ uploaded' \in SUBSET Sources
                /\ uploaded' \cap ApiTests = {}
                /\ Sources \ ApiTests \subseteq uploaded'
                /\ phase' = "selected"

Next == SelectUpload \/ (/\ phase = "selected" /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars

TypeOK == /\ phase \in {"pending", "selected"}
          /\ uploaded \subseteq Sources

TestsExcluded == phase = "selected" => uploaded \cap ApiTests = {}
RequiredArtifactsRetained == phase = "selected" =>
                              {ReleaseHandler, InstallHook} \subseteq uploaded
OtherSourcesRetained == phase = "selected" => Sources \ ApiTests \subseteq uploaded
=============================================================================
