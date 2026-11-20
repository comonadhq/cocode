--------------------------- MODULE CiPinsAndLaunch ---------------------------
CONSTANTS CiRefs, CiCommitRefs, CiPaths, CiBuildPaths, CiLaunchPaths
VARIABLES ciMerged, ciRan, ciChange, ciBuild, ciLaunchRan, ciCheck

ciVars == <<ciMerged, ciRan, ciChange, ciBuild, ciLaunchRan, ciCheck>>

CiNoChange == [refs |-> {}, paths |-> {}]
CiPinCheck(refs) == refs \subseteq CiCommitRefs
CiDesktopLaunch(paths) == paths \cap CiLaunchPaths # {}
CiBuildOutput(paths) == paths \cap CiBuildPaths # {} \/ CiDesktopLaunch(paths)
CiGatesOff(paths) == ~CiBuildOutput(paths) /\ ~CiDesktopLaunch(paths)

CiInit == /\ ciMerged = CiCommitRefs
          /\ ciRan = {}
          /\ ciChange = CiNoChange
          /\ ciBuild = "idle"
          /\ ciLaunchRan = FALSE
          /\ ciCheck = "idle"

CiOpen == /\ ciCheck = "idle"
          /\ \E refs \in SUBSET CiRefs, paths \in (SUBSET CiPaths) \ {{}} :
                ciChange' = [refs |-> refs, paths |-> paths]
          /\ ciBuild' = "pending"
          /\ ciCheck' = "pending"
          /\ ciLaunchRan' = FALSE
          /\ UNCHANGED <<ciMerged, ciRan>>

CiBuildJob == /\ ciBuild = "pending"
              /\ \/ /\ CiBuildOutput(ciChange.paths)
                    /\ ciLaunchRan' = CiDesktopLaunch(ciChange.paths)
                    /\ \E threadShown \in BOOLEAN :
                          ciBuild' = IF ciLaunchRan' /\ ~threadShown THEN "failure" ELSE "success"
                 \/ /\ ciBuild' = "skipped"
                    /\ UNCHANGED ciLaunchRan
              /\ UNCHANGED <<ciMerged, ciRan, ciChange, ciCheck>>

CiCheckJob == /\ ciCheck = "pending"
              /\ ciBuild \in {"success", "failure", "skipped"}
              /\ ciCheck' = IF /\ CiPinCheck(ciChange.refs)
                               /\ \/ ciBuild = "success"
                                  \/ ciBuild = "skipped" /\ CiGatesOff(ciChange.paths)
                            THEN "pass" ELSE "fail"
              /\ UNCHANGED <<ciMerged, ciRan, ciChange, ciBuild, ciLaunchRan>>

CiMerge == /\ ciCheck = "pass"
           /\ ciMerged' = ciChange.refs
           /\ ciChange' = CiNoChange
           /\ ciBuild' = "idle"
           /\ ciLaunchRan' = FALSE
           /\ ciCheck' = "idle"
           /\ UNCHANGED ciRan

CiClose == /\ ciCheck = "fail"
           /\ ciChange' = CiNoChange
           /\ ciBuild' = "idle"
           /\ ciLaunchRan' = FALSE
           /\ ciCheck' = "idle"
           /\ UNCHANGED <<ciMerged, ciRan>>

CiRunMain == /\ ciRan' = ciRan \cup ciMerged
             /\ UNCHANGED <<ciMerged, ciChange, ciBuild, ciLaunchRan, ciCheck>>

CiNext == CiOpen \/ CiBuildJob \/ CiCheckJob \/ CiMerge \/ CiClose \/ CiRunMain
CiSpec == CiInit /\ [][CiNext]_ciVars

CiTypeOK == /\ ciMerged \subseteq CiRefs
            /\ ciRan \subseteq CiRefs
            /\ ciChange \in [refs : SUBSET CiRefs, paths : SUBSET CiPaths]
            /\ ciBuild \in {"idle", "pending", "success", "failure", "skipped"}
            /\ ciLaunchRan \in BOOLEAN
            /\ ciCheck \in {"idle", "pending", "pass", "fail"}

CiMainPinned == ciMerged \subseteq CiCommitRefs
CiMainRunsOnlyCommits == ciRan \subseteq CiCommitRefs
CiLaunchGuarded == ciCheck = "pass" /\ CiDesktopLaunch(ciChange.paths) => ciLaunchRan
=============================================================================
