------------------------- MODULE IntegrationSelection -------------------------
EXTENDS Naturals

Rows == {"take", "adapt", "skip", "defer", "covered"}
Accepted == {"take", "adapt"}
UnenvCandidates == {"2.0.0-rc.24", "2.0.0-rc.25"}
PinnedPreset == "2.16.2"
PresetPeer == "2.0.0-rc.24"

VARIABLE state
Init == state = [present |-> {}, preset |-> PinnedPreset, unenv |-> "unresolved"]
ImportRow(r) == r \notin state.present /\ r \in Accepted
    /\ state' = [state EXCEPT !.present = @ \cup {r}]
ResolveReleasePeers(version) == state.unenv = "unresolved" /\ version = PresetPeer
    /\ state' = [state EXCEPT !.unenv = version]
Stutter == UNCHANGED state
Next == (\E r \in Rows: ImportRow(r))
    \/ (\E version \in UnenvCandidates: ResolveReleasePeers(version)) \/ Stutter
TypeOK == state.present \subseteq Rows
    /\ state.preset = PinnedPreset /\ state.unenv \in {"unresolved"} \cup UnenvCandidates
ExclusionsStayOut == state.present \subseteq Accepted
ReleasePeersCompatible == state.preset = PinnedPreset /\ state.unenv \in {"unresolved", PresetPeer}
=============================================================================
