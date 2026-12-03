---- MODULE ProjectBrowserProfiles ----
EXTENDS FiniteSets

Profiles == {"default", "incognito", "work"}
FallbackProfiles == {"default", "work"}
MaybeProfile == Profiles \cup {"none"}
Projects == {"p1", "p2"}
Runtimes == {"desktop", "server"}

VARIABLES
  catalog,
  fallbackProfile,
  projectOverride,
  cocodeJsonLeak,
  unauthorizedListAllowed,
  lastExplicit,
  lastOpenedProfile,
  lastStaleSurfaced,
  staleOpened

vars == <<
  catalog,
  fallbackProfile,
  projectOverride,
  cocodeJsonLeak,
  unauthorizedListAllowed,
  lastExplicit,
  lastOpenedProfile,
  lastStaleSurfaced,
  staleOpened
>>

ValidFallback(cat, fb) ==
  IF fb \in cat /\ fb # "incognito" THEN fb ELSE "default"

EffectiveProfile(cat, fb, proj, explicit) ==
  IF explicit # "none" THEN explicit
  ELSE IF proj # "none" /\ proj \in cat THEN proj
  ELSE ValidFallback(cat, fb)

Init ==
  /\ catalog = {"default", "incognito", "work"}
  /\ fallbackProfile = "default"
  /\ projectOverride = [p \in Projects |-> "none"]
  /\ cocodeJsonLeak = FALSE
  /\ unauthorizedListAllowed = FALSE
  /\ lastExplicit = "none"
  /\ lastOpenedProfile = "default"
  /\ lastStaleSurfaced = FALSE
  /\ staleOpened = FALSE

SetProjectOverride(p, prof) ==
  /\ p \in Projects
  /\ prof \in Profiles
  /\ projectOverride' = [projectOverride EXCEPT ![p] = prof]
  /\ UNCHANGED <<
       catalog, fallbackProfile, cocodeJsonLeak, unauthorizedListAllowed,
       lastExplicit, lastOpenedProfile, lastStaleSurfaced, staleOpened
     >>

ClearProjectOverride(p) ==
  /\ p \in Projects
  /\ projectOverride' = [projectOverride EXCEPT ![p] = "none"]
  /\ UNCHANGED <<
       catalog, fallbackProfile, cocodeJsonLeak, unauthorizedListAllowed,
       lastExplicit, lastOpenedProfile, lastStaleSurfaced, staleOpened
     >>

RemoveWorkProfile ==
  /\ "work" \in catalog
  /\ catalog' = catalog \ {"work"}
  /\ fallbackProfile' = IF fallbackProfile = "work" THEN "default" ELSE fallbackProfile
  /\ UNCHANGED <<
       projectOverride, cocodeJsonLeak, unauthorizedListAllowed,
       lastExplicit, lastOpenedProfile, lastStaleSurfaced, staleOpened
     >>

RestoreWorkProfile ==
  /\ "work" \notin catalog
  /\ catalog' = catalog \cup {"work"}
  /\ UNCHANGED <<
       fallbackProfile, projectOverride, cocodeJsonLeak, unauthorizedListAllowed,
       lastExplicit, lastOpenedProfile, lastStaleSurfaced, staleOpened
     >>

OpenTabImplicit(p, rt) ==
  /\ p \in Projects
  /\ rt \in Runtimes
  /\ LET override == projectOverride[p]
         chosen == EffectiveProfile(catalog, fallbackProfile, override, "none")
         stale == (override # "none" /\ override \notin catalog)
     IN /\ lastExplicit' = "none"
        /\ lastOpenedProfile' = chosen
        /\ lastStaleSurfaced' = stale
        /\ staleOpened' = (chosen \notin catalog)
  /\ UNCHANGED <<
       catalog, fallbackProfile, projectOverride, cocodeJsonLeak, unauthorizedListAllowed
     >>

OpenTabExplicit(p, explicit) ==
  /\ p \in Projects
  /\ explicit \in catalog
  /\ lastExplicit' = explicit
  /\ lastOpenedProfile' = explicit
  /\ lastStaleSurfaced' = FALSE
  /\ staleOpened' = FALSE
  /\ UNCHANGED <<
       catalog, fallbackProfile, projectOverride, cocodeJsonLeak, unauthorizedListAllowed
     >>

ListProfilesUnauthorized ==
  /\ unauthorizedListAllowed' = FALSE
  /\ UNCHANGED <<
       catalog, fallbackProfile, projectOverride, cocodeJsonLeak,
       lastExplicit, lastOpenedProfile, lastStaleSurfaced, staleOpened
     >>

RejectCocodeJsonWrite ==
  /\ cocodeJsonLeak' = FALSE
  /\ UNCHANGED <<
       catalog, fallbackProfile, projectOverride, unauthorizedListAllowed,
       lastExplicit, lastOpenedProfile, lastStaleSurfaced, staleOpened
     >>

Next ==
  \/ \E p \in Projects, prof \in Profiles : SetProjectOverride(p, prof)
  \/ \E p \in Projects : ClearProjectOverride(p)
  \/ RemoveWorkProfile
  \/ RestoreWorkProfile
  \/ \E p \in Projects, rt \in Runtimes : OpenTabImplicit(p, rt)
  \/ \E p \in Projects, explicit \in catalog : OpenTabExplicit(p, explicit)
  \/ ListProfilesUnauthorized
  \/ RejectCocodeJsonWrite

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ catalog \subseteq Profiles
  /\ "default" \in catalog
  /\ "incognito" \in catalog
  /\ fallbackProfile \in FallbackProfiles
  /\ projectOverride \in [Projects -> MaybeProfile]
  /\ cocodeJsonLeak \in BOOLEAN
  /\ unauthorizedListAllowed \in BOOLEAN
  /\ lastExplicit \in MaybeProfile
  /\ lastOpenedProfile \in Profiles
  /\ lastStaleSurfaced \in BOOLEAN
  /\ staleOpened \in BOOLEAN

ProfileResolutionSafety ==
  /\ ~cocodeJsonLeak
  /\ ~unauthorizedListAllowed
  /\ ~staleOpened
  /\ (lastExplicit # "none" => lastOpenedProfile = lastExplicit)
====
