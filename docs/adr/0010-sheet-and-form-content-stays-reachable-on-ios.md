# 0010. Sheet and form content stays reachable on iOS

Status: Accepted
Date: 2026-11-09

## Context

The iOS client shows short flows in the shared [Sheet](../../apps/mobile/src/components/ui/Sheet.tsx).
It is the `FormSheet` component of our `react-native-screens` build.
The shared context forms, the link request sheet, the terminal output sheet, the worktree setup sheet and the subagent work sheet use it.

On 2026-11-09 the "Link a project" form did not scroll to its "Link project" button when the list held many projects.
On an iPhone simulator the sheet root measured 1638 pt, the same height as its scroll content.
The scroll view frame was as tall as its content, so it had nothing to scroll.

On the first layout pass the host has no size yet, so a `flex-1` root takes the height of its content.
The root keeps that height after the host gets the sheet size.
We pinned the root to the host edges. Then it measured 315 pt at the half detent and 596 pt at the full detent.
The list then scrolled to the button. The upstream project made the same change.

A sweep of the iOS client found a second cause of the same symptom.
React Native adds no keyboard inset to a scroll view unless `automaticallyAdjustKeyboardInsets` is set.
On four surfaces the last text field or the last button stayed under the keyboard at the end of the scroll range.

### D1. A component sheet pins its root to the FormSheet host

The root view of [Sheet](../../apps/mobile/src/components/ui/Sheet.tsx) uses `absolute inset-0`, not `flex-1`.
The Android sheet and the Android inspector sheet already do this.
The iOS [inspector sheet](../../apps/mobile/src/features/layout/workspace-inspector-sheet.tsx) keeps `flex-1`, because its only child is a stack, and each screen of that stack uses absolute positions.
On the simulator its Files and Git panes scroll to their last rows.

[criterion:SHEET-ROOT-PINNED] At every sheet detent the scroll view in a component sheet is no taller than the sheet. So it can scroll its last row into view.

### D2. A scroll view whose last controls can sit under the keyboard adjusts its insets

These scroll views set `automaticallyAdjustKeyboardInsets`:

- `LinkRequestSheet`, the [link request sheet](../../apps/mobile/src/features/threads/LinkRequestCard.tsx)
- `ServerSettingsDetail`, the [worktrees and other server settings pages](../../apps/mobile/src/features/settings/SettingsServerControlsRouteScreen.tsx)
- `SettingsProviderAccountsRouteScreen`, the [providers page](../../apps/mobile/src/features/settings/SettingsProviderAccountsRouteScreen.tsx)
- `AddProjectShell`, the [add project pages](../../apps/mobile/src/features/projects/AddProjectScreen.tsx)
- `McpSignInSheet`, the [sign-in sheet for an MCP server](../../apps/mobile/src/features/threads/McpSignInSheet.tsx)

`ReviewCommentComposerSheet`, the [add comment sheet](../../apps/mobile/src/features/review/ReviewCommentComposerSheet.tsx), uses `FitSheet` with `avoidsKeyboard` and `stickyFooter` (without double-insetting via `automaticallyAdjustKeyboardInsets`) so `KeyboardAvoidingView` keeps both its scrollable comment body and pinned `Add image` / `Comment` toolbar above the keyboard on iOS and Android.

[criterion:KEYBOARD-INSET-REACH] While the keyboard is open, the user can scroll the last text field and the last button of these surfaces above the keyboard.

#### Formal claim

[SheetBottomReach.tla](../../.astack/models/SheetBottomReach.tla) models the sheet host, the root, the keyboard and the scroll inset.
The [config](../../.astack/models/SheetBottomReach.cfg) gives content of 8 units, sheet heights of 3 and 6 units, and a keyboard of 2 units.
`BottomReachable` says that at the end of the scroll range the last row and the keyboard fit in the visible part of the root.
A root that keeps the height it measured before the host had a size violates it.
A keyboard that adds no inset violates it too.
The safety model needs no fairness assumption.

#### Category composition

The artifact arrow `Sheet` maps `SheetProps` to `BoundedSheetRoot`, a native sheet whose root has the bounds of the host.
The arrow does not change the props, the header, the close action or the dismiss rules.
The D2 surfaces `LinkRequestSheet`, `ServerSettingsDetail`, `SettingsProviderAccountsRouteScreen`, `AddProjectShell` and `McpSignInSheet` are artifact arrows from `FormSurface` to `KeyboardInsetScroll`.
`KeyboardInsetScroll` is a scroll view whose bottom inset grows by the keyboard overlap while the keyboard is open.
It declares no custom composition, identity operator, functor or monad.

#### Implementation correspondence

`SizeHost` maps to a detent change of the `FormSheet` host, which sets the host size from the sheet content view bounds.
In `SizeHost`, `root' = h` maps to the `absolute inset-0` root of [Sheet](../../apps/mobile/src/components/ui/Sheet.tsx).
`ShowKeyboard` and `HideKeyboard` map to the keyboard frame change that React Native applies to a scroll view with `automaticallyAdjustKeyboardInsets`.
`inset' = Keyboard` maps to that prop on the five D2 scroll views.
The [control](../../.astack/sheet-bottom-reach.check.mjs) reads the source of the six views and fails when the root pin or a keyboard inset is missing.

#### Verification

The [matrix](../../.astack/sheet-bottom-reach-controls.json) links each criterion to its control.
The model and the control do not render layout.
The iPhone simulator walks before and after the change show the layout.

### D3. The model picker pins at most half of its column

The [model picker](../../apps/mobile/src/features/threads/ThreadSettingsSheet.tsx) pins its options under the model list on a tall sheet.
The pinned panel takes at most half of the measured column and scrolls inside that height.
Shared context is one row in the panel and opens its own page in the picker stack.
An earlier panel also held the shared context section. It could not shrink, so the list had no height and showed no models.

For every column height the pinned panel takes at most half, so the model list keeps the other half.

The [picker contract](../../.astack/model-picker-contract.md) holds the criterion.
Its [control](../../.astack/model-picker.check.mjs) reads the picker source. It fails when the cap is missing or the panel holds the shared context section.
[ProfileAndPicker.tla](../../.astack/models/ProfileAndPicker.tla) models the cap. The iPhone simulator walk shows the models.

## Consequences

New fork content in the model picker opens on its own page and never enters the pinned panel.
A new component sheet keeps the pinned root through [Sheet](../../apps/mobile/src/components/ui/Sheet.tsx).
A new direct `FormSheet` child needs bounded children, as D1 says.
A new form in a scroll view needs the keyboard inset when its last controls can reach the bottom of the screen.
