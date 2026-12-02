# 0032. iOS Connect device management and iPhone reachability

Status: Accepted
Date: 2026-12-02

## Context

Session S2 (`#94`, `#97`, `#101`) established server-enforced Connect device approval, `current` device tagging, managed-policy denials, and the shared `@cocode/client-runtime/connect-devices` policy module. On iOS, however, users still received only native approval alerts (`ConnectDeviceApprovalCoordinator`) with no settings screen to inspect trusted or waiting devices, flip the approval setting, or revoke trusted devices (`#98`).

Separately, four iPhone reachability defects remained open from the ADR 0010 bottom-reach sweep (`#74`–`#77`):

1. Selecting a diff range in `ReviewSheet` mounted a floating `ReviewSelectionActionBar` (`bottom: max(safeArea.bottom, 10) + 18`) while the diff kept only default bottom clearance, covering the last diff rows (`#74`).
2. Ordinary composer notices on iOS rendered inside an unbounded `Animated.View`, overflowing behind the navigation bar with the keyboard open or at AX3/AX5 text sizes (`#75`).
3. `ReviewCommentComposerSheet` rendered inside non-scrolling `KeyboardSheetBody`, hiding the bottom of multiline comments under its toolbar on compact iPhones (`#76`), while migrating to `FitSheet` risked pushing Android's sticky toolbar inside `FitSheet.android.tsx`'s `ScrollView`.
4. `HomeScreen`'s empty state and `WorkspaceEmptyDetail` used centered non-scrolling `View` containers, hiding `Add environment` behind the tab bar or off-screen at AX3/AX5 (`#77`).

## Decisions

### D1. Pushed Connect devices screen with ordered revoke confirmation and live re-evaluation

`SettingsEnvironmentDetailRouteScreen` links to a pushed `SettingsConnectDevicesRouteScreen` when `connectDeviceApprovalSetting(config) !== null`. The screen renders the approval switch (`deriveConnectDeviceApprovalSwitchState`), waiting and trusted device rows from `connectDeviceRows` with verification codes and a `This device` pill on `row.current` (hiding its revoke button), and managed-policy reasons on the switch and Approve while keeping authorized Deny and Revoke available.

Revoking a trusted device uses `planConnectDeviceRevokeAlert` (a 3-button native alert when approval is off and unlocked; a 2-button alert otherwise) and `executeConnectDeviceRevoke`:

- [criterion:S5-IOS-1] For the combined "Turn on approval and revoke" action, `executeConnectDeviceRevoke` writes `requireConnectDeviceApproval: true` before revoking the device. If the settings write fails, it aborts without revoking. If revoke fails or its response is lost after approval was saved, it keeps saved approval on (no rollback write), refreshes the target environment's access snapshot before reporting a partial failure or refresh-confirmed completion, and Cancel performs zero writes.
- [criterion:S5-IOS-2] Before mutating after a native alert button press, `executeConnectDeviceRevoke` re-reads live state for the original `targetEnvironmentId` (active screen environment, connection, `access:write` grant, managed policy, and device `current` status) so changes while the alert stayed open never mutate the wrong host, unauthorized sessions, managed-off approval, or the current device.

### D2. Measured review range bar clearance, bounded iOS notice scroll, sticky-footer FitSheet, and scrollable empty states

- [criterion:S5-IOS-3] `ReviewSheet` measures `ReviewSelectionActionBar` via `onLayout` and computes `contentInsetBottom` through `deriveReviewDiffBottomInset`, reserving `reviewSelectionBarBottomOffset(safeAreaBottom) + barHeight + gap` while `selectionAction !== null` and immediately restoring `defaultBottomInset` when selection clears even if a delayed `onLayout` arrives afterward.
- [criterion:S5-IOS-4] On iOS, `ThreadDetailScreen` wraps only ordinary composer notices in a bounded `Animated.ScrollView` driven by `deriveComposerNoticeMaxHeight` while keeping `PendingApprovalCard` and `PendingUserInputCard` outside the notice scroll container so the rising question card is never clipped. When an expanded question and open keyboard leave zero notice height, `deriveComposerNoticeMaxHeight` clamps to `0` so the question stays usable until collapsed or the keyboard closes.
- [criterion:S5-IOS-5] `ReviewCommentComposerSheet` migrates from `KeyboardSheetBody` (deleted) to `FitSheet` with `avoidsKeyboard` and `stickyFooter` (registered in ADR 0010 D2 and `.astack/sheet-bottom-reach.check.mjs`, omitting `automaticallyAdjustKeyboardInsets` to prevent double-insetting inside `KeyboardAvoidingView`). `FitSheet.android.tsx` renders `stickyFooter` outside its `ScrollView` in the reversed `KeyboardAvoidingView` column so Android keeps its sticky editing toolbar while preserving `fitToContents` for existing callers.
- [criterion:S5-IOS-6] `HomeScreen`'s empty state wraps in `HomeScrollView` (preserving iOS `ScrollViewMarker` scroll-edge registration) and `WorkspaceEmptyDetail` wraps in `ScrollView`, both using `homeEmptyContentContainerStyle` (`flexGrow: 1, justifyContent: "center"`) so short content stays centered at default text and tall AX3/AX5 content scrolls cleanly between top and bottom clearances.

## Formal claim and verification

[IosConnectAndReachability.tla](../../.astack/models/IosConnectAndReachability.tla) and [IosConnectAndReachability.cfg](../../.astack/models/IosConnectAndReachability.cfg) check five safety invariants across bounded Connect-revoke state transitions and iOS reachability layout transitions:

- `TypeOK`
- `RevokeRespectsApprovalOrderAndNeverRollsBack`
- `StaleAlertNeverMutatesWrongTarget`
- `ReviewSelectionInsetMatchesState`
- `NoticesAndSheetStayBounded`

Controls are linked in [.astack/s5-ios-controls.json](../../.astack/s5-ios-controls.json) and verified by unit tests in `connectDeviceApproval.test.ts`, `reviewCommentSelection.test.ts`, `pendingUserInputLayout.test.ts`, `home-empty-state.test.ts`, `.astack/sheet-bottom-reach.check.mjs`, and live `iPhone 17e` and `iPhone 17` simulator walks at default, AX3, and AX5 text sizes.
