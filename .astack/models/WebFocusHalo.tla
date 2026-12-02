---- MODULE WebFocusHalo ----
EXTENDS Naturals, FiniteSets

ControlKinds == {
  "button_primary",
  "button_overlay_close",
  "button_overlay_nav",
  "switch_checked",
  "switch_unchecked",
  "switch_mixed",
  "badge_button",
  "badge_anchor",
  "badge_tooltip",
  "badge_static"
}

InteractiveKinds == ControlKinds \ {"badge_static"}
OverlayKinds == {"button_overlay_close", "button_overlay_nav"}
Palettes == {"grove_light", "cocode_chat_dark", "ocean_dark", "ember_light", "iris_dark"}
FocusModes == {"none", "pointer", "keyboard"}

VARIABLES
  controlKind,
  palette,
  focusMode,
  pressed,
  forcedColors,
  inOverflowHidden,
  outlinePaint,
  separatorPaint,
  unfocusedBorderIntact,
  edgesClipped

vars == <<
  controlKind,
  palette,
  focusMode,
  pressed,
  forcedColors,
  inOverflowHidden,
  outlinePaint,
  separatorPaint,
  unfocusedBorderIntact,
  edgesClipped
>>

ExpectedOutline(kind, mode, forced) ==
  IF mode # "keyboard" \/ kind = "badge_static" THEN "none"
  ELSE IF forced THEN "highlight"
  ELSE IF kind \in OverlayKinds THEN "white"
  ELSE "ring"

ExpectedSeparator(kind, mode, forced) ==
  IF mode # "keyboard" \/ kind = "badge_static" \/ forced THEN "none"
  ELSE IF kind \in OverlayKinds THEN "black"
  ELSE "background"

Init ==
  /\ controlKind = "button_primary"
  /\ palette = "grove_light"
  /\ focusMode = "none"
  /\ pressed = FALSE
  /\ forcedColors = FALSE
  /\ inOverflowHidden = FALSE
  /\ outlinePaint = "none"
  /\ separatorPaint = "none"
  /\ unfocusedBorderIntact = TRUE
  /\ edgesClipped = 0

SelectControl(kind) ==
  /\ kind \in ControlKinds
  /\ controlKind' = kind
  /\ focusMode' = "none"
  /\ pressed' = FALSE
  /\ outlinePaint' = "none"
  /\ separatorPaint' = "none"
  /\ unfocusedBorderIntact' = TRUE
  /\ edgesClipped' = 0
  /\ UNCHANGED <<palette, forcedColors, inOverflowHidden>>

SelectPalette(pal) ==
  /\ pal \in Palettes
  /\ palette' = pal
  /\ UNCHANGED <<controlKind, focusMode, pressed, forcedColors, inOverflowHidden, outlinePaint, separatorPaint, unfocusedBorderIntact, edgesClipped>>

KeyboardFocus ==
  /\ controlKind \in InteractiveKinds
  /\ focusMode' = "keyboard"
  /\ outlinePaint' = ExpectedOutline(controlKind, "keyboard", forcedColors)
  /\ separatorPaint' = ExpectedSeparator(controlKind, "keyboard", forcedColors)
  /\ edgesClipped' = 0
  /\ UNCHANGED <<controlKind, palette, pressed, forcedColors, inOverflowHidden, unfocusedBorderIntact>>

PointerClick ==
  /\ controlKind \in InteractiveKinds
  /\ focusMode' = "pointer"
  /\ pressed' = FALSE
  /\ outlinePaint' = "none"
  /\ separatorPaint' = "none"
  /\ unfocusedBorderIntact' = TRUE
  /\ edgesClipped' = 0
  /\ UNCHANGED <<controlKind, palette, forcedColors, inOverflowHidden>>

BlurControl ==
  /\ focusMode' = "none"
  /\ pressed' = FALSE
  /\ outlinePaint' = "none"
  /\ separatorPaint' = "none"
  /\ unfocusedBorderIntact' = TRUE
  /\ edgesClipped' = 0
  /\ UNCHANGED <<controlKind, palette, forcedColors, inOverflowHidden>>

TogglePressed ==
  /\ controlKind \in InteractiveKinds
  /\ pressed' = ~pressed
  /\ outlinePaint' = ExpectedOutline(controlKind, focusMode, forcedColors)
  /\ separatorPaint' = ExpectedSeparator(controlKind, focusMode, forcedColors)
  /\ UNCHANGED <<controlKind, palette, focusMode, forcedColors, inOverflowHidden, unfocusedBorderIntact, edgesClipped>>

ToggleForcedColors ==
  /\ forcedColors' = ~forcedColors
  /\ outlinePaint' = ExpectedOutline(controlKind, focusMode, ~forcedColors)
  /\ separatorPaint' = ExpectedSeparator(controlKind, focusMode, ~forcedColors)
  /\ UNCHANGED <<controlKind, palette, focusMode, pressed, inOverflowHidden, unfocusedBorderIntact, edgesClipped>>

ToggleOverflowContainer ==
  /\ inOverflowHidden' = ~inOverflowHidden
  /\ edgesClipped' = 0
  /\ UNCHANGED <<controlKind, palette, focusMode, pressed, forcedColors, outlinePaint, separatorPaint, unfocusedBorderIntact>>

Next ==
  \/ \E k \in ControlKinds : SelectControl(k)
  \/ \E p \in Palettes : SelectPalette(p)
  \/ KeyboardFocus
  \/ PointerClick
  \/ BlurControl
  \/ TogglePressed
  \/ ToggleForcedColors
  \/ ToggleOverflowContainer

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ controlKind \in ControlKinds
  /\ palette \in Palettes
  /\ focusMode \in FocusModes
  /\ pressed \in BOOLEAN
  /\ forcedColors \in BOOLEAN
  /\ inOverflowHidden \in BOOLEAN
  /\ outlinePaint \in {"none", "ring", "white", "highlight"}
  /\ separatorPaint \in {"none", "background", "black"}
  /\ unfocusedBorderIntact \in BOOLEAN
  /\ edgesClipped \in 0..4

KeyboardFocusHasContrastingStroke ==
  (focusMode = "keyboard" /\ controlKind \in InteractiveKinds) =>
    IF forcedColors THEN
      outlinePaint = "highlight" /\ separatorPaint = "none"
    ELSE IF controlKind \in OverlayKinds THEN
      outlinePaint = "white" /\ separatorPaint = "black"
    ELSE
      outlinePaint = "ring" /\ separatorPaint = "background"

PointerAndStaticNeverPaintHalo ==
  (focusMode # "keyboard" \/ controlKind = "badge_static") =>
    outlinePaint = "none" /\ separatorPaint = "none"

OverlayPreservesUnfocusedBorder ==
  (controlKind = "button_overlay_close" /\ focusMode # "keyboard") =>
    unfocusedBorderIntact

InsetHaloNeverClips ==
  (focusMode = "keyboard" /\ inOverflowHidden) => edgesClipped = 0

====
