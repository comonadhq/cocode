---------------------- MODULE CliExecutableImports ----------------------
EXTENDS Naturals

CONSTANTS Entry, OriginCli, NodeHttpClient, PlatformUndici, DiskLoader, Undici
VARIABLES phase, reachable

vars == <<phase, reachable>>

Modules == {Entry, OriginCli, NodeHttpClient, PlatformUndici, DiskLoader}
Edges == {<<Entry, OriginCli>>, <<Entry, NodeHttpClient>>,
          <<OriginCli, PlatformUndici>>, <<NodeHttpClient, PlatformUndici>>}
Redirect(target) == IF target = PlatformUndici THEN DiskLoader ELSE target

EsmExternals == IF PlatformUndici \in reachable THEN {Undici} ELSE {}
RequiredFromDisk == IF DiskLoader \in reachable THEN {Undici} ELSE {}

Init == /\ phase = "source"
        /\ reachable = {}

Bundle == /\ phase = "source"
          /\ reachable' = {Entry} \cup {Redirect(edge[2]) : edge \in Edges}
          /\ phase' = "bundled"

Next == Bundle \/ (/\ phase = "bundled" /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars

TypeOK == /\ phase \in {"source", "bundled"}
          /\ reachable \subseteq Modules

NoFileBackedEsmImport == phase = "bundled" => EsmExternals = {}
UndiciLoadedFromDisk == phase = "bundled" => Undici \in RequiredFromDisk
HttpClientsBundled == phase = "bundled" => {OriginCli, NodeHttpClient} \subseteq reachable
=============================================================================
