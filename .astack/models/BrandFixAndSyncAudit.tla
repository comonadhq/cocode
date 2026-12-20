---- MODULE BrandFixAndSyncAudit ----
EXTENDS Naturals

VARIABLES
  wordmarkRuleActive,
  brandSurfacesClean,
  queuedEditChecked,
  boringSidebarGrouped

vars == <<wordmarkRuleActive, brandSurfacesClean, queuedEditChecked, boringSidebarGrouped>>

Init ==
  /\ wordmarkRuleActive = TRUE
  /\ brandSurfacesClean = FALSE
  /\ queuedEditChecked = FALSE
  /\ boringSidebarGrouped = FALSE

CleanBrandSurfaces ==
  /\ brandSurfacesClean = FALSE
  /\ wordmarkRuleActive' = TRUE
  /\ brandSurfacesClean' = TRUE
  /\ UNCHANGED <<queuedEditChecked, boringSidebarGrouped>>

CheckQueuedEditAttachments ==
  /\ queuedEditChecked = FALSE
  /\ queuedEditChecked' = TRUE
  /\ UNCHANGED <<wordmarkRuleActive, brandSurfacesClean, boringSidebarGrouped>>

GroupBoringSidebar ==
  /\ boringSidebarGrouped = FALSE
  /\ boringSidebarGrouped' = TRUE
  /\ UNCHANGED <<wordmarkRuleActive, brandSurfacesClean, queuedEditChecked>>

Done ==
  /\ brandSurfacesClean = TRUE
  /\ queuedEditChecked = TRUE
  /\ boringSidebarGrouped = TRUE
  /\ UNCHANGED vars

Next ==
  \/ CleanBrandSurfaces
  \/ CheckQueuedEditAttachments
  \/ GroupBoringSidebar
  \/ Done

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ wordmarkRuleActive \in BOOLEAN
  /\ brandSurfacesClean \in BOOLEAN
  /\ queuedEditChecked \in BOOLEAN
  /\ boringSidebarGrouped \in BOOLEAN

BrandGuardEnforced ==
  brandSurfacesClean => wordmarkRuleActive

====
