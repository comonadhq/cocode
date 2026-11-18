------------------------- MODULE ReleaseBuildInputs -------------------------
CONSTANTS CssPackageEntry, CssDistribution, CssPatch, ReleaseHandler, WebApplication, WebTest
VARIABLES cliSource, roots

vars == <<cliSource, roots>>

Init == /\ cliSource = "pending"
        /\ roots = {}

ChooseCliSource == /\ cliSource = "pending"
                   /\ cliSource' = CssDistribution
                   /\ UNCHANGED roots

ChooseHostedProject == /\ roots = {}
                       /\ roots' = {ReleaseHandler}
                       /\ UNCHANGED cliSource

Next == ChooseCliSource \/ ChooseHostedProject \/
        (/\ cliSource # "pending" /\ roots # {} /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars

TypeOK == /\ cliSource \in {"pending", CssPackageEntry, CssDistribution}
          /\ roots \subseteq {ReleaseHandler, WebApplication, WebTest}

EmbeddedCssData == IF cliSource = CssDistribution THEN {CssPatch} ELSE {}
ModuleRelativeCssData == IF cliSource = CssPackageEntry THEN {CssPatch} ELSE {}
CliDataSelfContained == cliSource # "pending" =>
                        /\ CssPatch \in EmbeddedCssData
                        /\ ModuleRelativeCssData = {}

ReleaseHandlerRetained == roots # {} => ReleaseHandler \in roots
WebRootsExcluded == roots \cap {WebApplication, WebTest} = {}
=============================================================================
