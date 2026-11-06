---------------------- MODULE IntegrationDeviceDiscovery ----------------------
EXTENDS Naturals

IosIds == {"used", "new"}
HubIds == {"used", "android"}
GridIds == {"used", "new", "watch"}
Ids == HubIds \cup GridIds

VARIABLE state
Init == \E hub \in SUBSET HubIds, grid \in SUBSET GridIds, ios \in BOOLEAN:
    state = [hub |-> hub, grid |-> grid, ios |-> ios,
             phase |-> "pending", catalog |-> hub]
Discover == state.phase = "pending"
    /\ state' = [state EXCEPT !.phase = "listed",
                  !.catalog = @ \cup (IF state.ios THEN state.grid \cap IosIds ELSE {})]
DiscoveryFailed == state.phase = "pending"
    /\ state' = [state EXCEPT !.phase = "failed"]
Stutter == UNCHANGED state
Next == Discover \/ DiscoveryFailed \/ Stutter
TypeOK == state.hub \subseteq HubIds /\ state.grid \subseteq GridIds
          /\ state.ios \in BOOLEAN /\ state.catalog \subseteq Ids
          /\ state.phase \in {"pending", "listed", "failed"}
AvailableIosListed == (state.phase = "listed" /\ state.ios) =>
    state.grid \cap IosIds \subseteq state.catalog
HubEntriesRetained == state.hub \subseteq state.catalog
OnlyAvailablePlatformsListed == state.catalog \subseteq
    (state.hub \cup (IF state.ios THEN state.grid \cap IosIds ELSE {}))
DiscoveryFailurePreservesCatalog == state.phase = "failed" => state.catalog = state.hub
=============================================================================
