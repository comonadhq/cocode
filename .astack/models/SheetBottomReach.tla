--------------------------- MODULE SheetBottomReach ---------------------------
EXTENDS Integers

CONSTANTS Content, Heights, Keyboard

VARIABLES host, root, keyboard, inset

vars == <<host, root, keyboard, inset>>

Unsized == 0

Init == /\ host = Unsized
        /\ root = Unsized
        /\ keyboard = FALSE
        /\ inset = 0

SizeHost(h) == /\ host' = h
               /\ root' = h
               /\ UNCHANGED <<keyboard, inset>>

ShowKeyboard == /\ ~keyboard
                /\ keyboard' = TRUE
                /\ inset' = Keyboard
                /\ UNCHANGED <<host, root>>

HideKeyboard == /\ keyboard
                /\ keyboard' = FALSE
                /\ inset' = 0
                /\ UNCHANGED <<host, root>>

Next == (\E h \in Heights : SizeHost(h)) \/ ShowKeyboard \/ HideKeyboard
Spec == Init /\ [][Next]_vars

TypeOK == /\ host \in {Unsized} \cup Heights
          /\ root \in {Unsized, Content} \cup Heights
          /\ keyboard \in BOOLEAN
          /\ inset \in {0, Keyboard}

Visible == IF root < host THEN root ELSE host
Covered == IF keyboard THEN Keyboard ELSE 0
Range == IF Content + inset > root THEN Content + inset - root ELSE 0
LastRowBottom == Content - Range

BottomReachable == host # Unsized => LastRowBottom + Covered <= Visible
=============================================================================
