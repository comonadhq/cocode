-------------------- MODULE QuestionnaireDescriptions --------------------

OptionIds == {"a", "b"}
Labels == {"Keep", "Change"}
Descriptions == {"", "Costs less.", "Faster.\nUses more memory."} \cup Labels
Options == [OptionIds -> [label: Labels, description: Descriptions]]
EmptyOptions == [id \in OptionIds |-> [label |-> "", description |-> ""]]

VARIABLES source, stored, view, web, mobile, stage, webDone, mobileDone
vars == <<source, stored, view, web, mobile, stage, webDone, mobileDone>>

Init ==
    /\ source \in Options
    /\ source["a"].label # source["b"].label
    /\ stored = EmptyOptions
    /\ view = EmptyOptions
    /\ web = EmptyOptions
    /\ mobile = EmptyOptions
    /\ stage = "raw"
    /\ webDone = FALSE
    /\ mobileDone = FALSE

Store ==
    /\ stage = "raw"
    /\ stored' = [id \in OptionIds |->
          [label |-> source[id].label,
           description |-> IF source[id].description = ""
                           THEN source[id].label ELSE source[id].description]]
    /\ stage' = "stored"
    /\ UNCHANGED <<source, view, web, mobile, webDone, mobileDone>>

Project ==
    /\ stage = "stored"
    /\ view' = [id \in OptionIds |->
          [label |-> stored[id].label,
           description |-> IF stored[id].description = stored[id].label
                           THEN "" ELSE stored[id].description]]
    /\ stage' = "view"
    /\ UNCHANGED <<source, stored, web, mobile, webDone, mobileDone>>

RenderWeb ==
    /\ stage = "view"
    /\ ~webDone
    /\ web' = view
    /\ webDone' = TRUE
    /\ UNCHANGED <<source, stored, view, mobile, stage, mobileDone>>

RenderMobile ==
    /\ stage = "view"
    /\ ~mobileDone
    /\ mobile' = view
    /\ mobileDone' = TRUE
    /\ UNCHANGED <<source, stored, view, web, stage, webDone>>

Done ==
    /\ webDone /\ mobileDone
    /\ UNCHANGED vars

Next == Store \/ Project \/ RenderWeb \/ RenderMobile \/ Done
Spec == Init /\ [][Next]_vars

OptionDescriptionsPreserved ==
    stage = "view" =>
        /\ DOMAIN view = OptionIds
        /\ \A id \in OptionIds:
              /\ view[id].label = source[id].label
              /\ view[id].description = IF source[id].description = source[id].label
                                       THEN "" ELSE source[id].description

VisibleDescriptionsPreserved ==
    /\ (webDone => web = view)
    /\ (mobileDone => mobile = view)

=============================================================================
