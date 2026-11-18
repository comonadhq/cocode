------------------------- MODULE ReleaseBuildInputs -------------------------
CONSTANTS CssPackageEntry, CssDistribution, CssPatch, ReleaseHandler, WebApplication, WebTest
CONSTANTS ManifestVersion, TagVersion, ExplicitVersion
VARIABLES cliSource, roots, version

vars == <<cliSource, roots, version>>
VersionSources == {"manifest", "tagged", "explicit"}
SelectedVersion(source) == CASE source = "explicit" -> ExplicitVersion
                               [] source = "tagged" -> TagVersion
                               [] OTHER -> ManifestVersion

Init == /\ cliSource = "pending"
        /\ roots = {}
        /\ version = [source |-> "pending", reported |-> ""]

ChooseCliSource == /\ cliSource = "pending"
                   /\ cliSource' = CssDistribution
                   /\ \E source \in VersionSources :
                          version' = [source |-> source, reported |-> SelectedVersion(source)]
                   /\ UNCHANGED roots

ChooseHostedProject == /\ roots = {}
                       /\ roots' = {ReleaseHandler}
                       /\ UNCHANGED <<cliSource, version>>

Next == ChooseCliSource \/ ChooseHostedProject \/
        (/\ cliSource # "pending" /\ roots # {} /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars

TypeOK == /\ cliSource \in {"pending", CssPackageEntry, CssDistribution}
          /\ roots \subseteq {ReleaseHandler, WebApplication, WebTest}
          /\ version \in [source : VersionSources \cup {"pending"},
                          reported : {ManifestVersion, TagVersion, ExplicitVersion, ""}]

EmbeddedCssData == IF cliSource = CssDistribution THEN {CssPatch} ELSE {}
ModuleRelativeCssData == IF cliSource = CssPackageEntry THEN {CssPatch} ELSE {}
CliDataSelfContained == cliSource # "pending" =>
                        /\ CssPatch \in EmbeddedCssData
                        /\ ModuleRelativeCssData = {}
CliVersionPreserved == cliSource # "pending" =>
                        /\ version.source \in VersionSources
                        /\ version.reported = SelectedVersion(version.source)

ReleaseHandlerRetained == roots # {} => ReleaseHandler \in roots
WebRootsExcluded == roots \cap {WebApplication, WebTest} = {}
=============================================================================
