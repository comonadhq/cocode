---- MODULE LinuxCliArchive ----
VARIABLES node, builder, stage
vars == <<node, builder, stage>>

Nodes == {"26.13", "26.15"}
Loads == ~(builder = "injected" /\ node = "26.15")
FitsPages == ~(builder = "own" /\ node = "26.13")

Init ==
  /\ node \in Nodes
  /\ builder = "none"
  /\ stage = "bundled"

Build ==
  /\ stage = "bundled"
  /\ builder' = "own"
  /\ stage' = "built"
  /\ UNCHANGED node

CheckPages ==
  /\ stage = "built"
  /\ stage' = IF FitsPages THEN "archived" ELSE "stopped"
  /\ UNCHANGED <<node, builder>>

Smoke ==
  /\ stage = "archived"
  /\ stage' = IF Loads THEN "published" ELSE "stopped"
  /\ UNCHANGED <<node, builder>>

Next == Build \/ CheckPages \/ Smoke
        \/ (stage \in {"published", "stopped"} /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars

PublishedLoads == stage = "published" => Loads
PublishedFitsPages == stage = "published" => FitsPages
CurrentNodePublishes == node = "26.15" => stage # "stopped"
====
