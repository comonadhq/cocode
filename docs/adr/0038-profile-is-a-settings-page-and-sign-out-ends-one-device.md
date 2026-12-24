# 0038. Profile is a Settings page, and sign out ends one device

Status: Accepted
Date: 2026-12-24
Supersedes: none
Amends: none

## Context

The CoCode Connect account had a different surface on each client.
iOS showed an email, a sign-out button and a server list in a component sheet.
Web and desktop showed a dialog with two tabs, and the only sign-out was in a menu that phone browsers hide.
An upstream sync replaced the iOS page with color classes that no CoCode theme defines, so its text was black on black in dark mode.

Every client called `auth.signOut()` with no scope.
Supabase then ends the session on every device, and no client said so.
On iOS the cleanup after a sign-out asked for a token that was already gone.
The phone stayed registered with the relay and kept its alerts.

## Decisions

### D1. Profile is a Settings route on every client, and one shared model decides its state

iOS uses `SettingsProfile`. Web and desktop share `/settings/profile`.
The iOS account sheet stays for sign-in only, because Welcome opens it outside the navigator.
[describeProfile](../../packages/client-runtime/src/relay/accountProfile.ts) is pure and starts no request.
Each client reads its sources and draws the view that it returns.

[criterion:PROFILE-ONE-ACCOUNT] Every row on the page belongs to the account whose identity shows.
[criterion:PROFILE-STATUS-TIME] A row says online or offline only with a readable check time. Otherwise it says unknown.
[criterion:PROFILE-DEREGISTER] A failed deregister hides no row. A new link of the same environment shows again, also with the same link date.

### D2. Sign out ends this device, and a second action ends the other devices

`endSession` sends the scope `local` or `others`, and never `global`.
For the other devices it calls `auth.admin.signOut` with the person's own token.
A command line login shares the session of the hosted web app in the browser that approved it. From that app the second action cannot end the login, and its dialog and result say so. A page on localhost has its own session, so it shows no such text.
`auth.signOut({ scope: "others" })` reports success for a 401, 403 or 404 and when no session is stored, so its result proves nothing.

[criterion:PROFILE-SIGN-OUT-FAILURE] A sign-out that fails never shows as done, and a failure that keeps the session starts no cleanup.
[criterion:PROFILE-SIGN-OUT-RETRY] A retry after a failed sign-out repeats only the sign-out.

### D3. Cleanup unregisters the phone with the token of the account that left

The account source keeps the last token of an account only until the cleanup takes it.
The call runs from each signed-in state, also when the activation failed.
It leaves after a registration that is in flight, so a late registration cannot write the row again.

The relay checks only the signature and the expiry of that token, so the call is still valid after the sign-out.
A failed call repeats at most three times within 20 seconds, while the page already shows the sign-out.
A new sign-in on that phone waits for the cleanup, so a repeat cannot remove a new registration.
The token stays in memory, so nothing repeats the call after those 20 seconds or after the app closes.

[criterion:PROFILE-UNREGISTER-TOKEN] Sign-out and an account switch unregister the phone with the token of the account that left.
[criterion:PROFILE-UNREGISTER-REPEAT] A failed unregister call repeats at most three times, and the last call ends within 20 seconds of the first.

## Domain and effects

Terms. Profile page, Registered environment, Phone registration

```domain
context CoCode Connect
agg AccountProfile @ packages/client-runtime/src/relay/accountProfile.ts: ProfileView, SignOutReach -> SignedOutEvent
inv OneAccountOnScreen AccountProfile: every row belongs to the account whose identity shows
inv StatusHasTime AccountProfile: online and offline always carry a check time
inv FailureIsNotSignedOut AccountProfile: a failed sign-out or session read never shows as signed out
cap AuthSession [network] @ packages/client-runtime/src/googleSignIn.ts: signOut(write)
cap RelayLinks [network] @ packages/client-runtime/src/relay/managedRelayState.ts: list(read), unlink(write)
cap PhoneRegistry [network] @ apps/mobile/src/features/agent-awareness/remoteRegistration.ts: unregister(write)
step describeProfile : ProfileSources -> ProfileView
step endSession : SignOutReach -> Eff<AuthSession.signOut, SignOutFailed, void>
step cleanUpCloudAccount : SignedOutEvent -> Eff<PhoneRegistry.unregister, CleanupFailed, void>
step deregisterEnvironment : Registration -> Eff<RelayLinks, RelayRefused, void>
law L1 OneAccountOnScreen rows of another account give no open view   check: prop profile-one-account
law L2 StatusHasTime a row with no readable time says unknown   check: prop profile-status-time
law L3 FailureIsNotSignedOut a failure that keeps the session starts no cleanup   check: prop profile-sign-out-failure
law L4 AuthSession a retry after a failed sign-out repeats only the sign-out   check: prop profile-sign-out-retry
law L5 RelayLinks a failed unlink hides no row, and a relink shows with the same link date   check: prop profile-deregister-failure
law L6 PhoneRegistry cleanup unregisters with the token of the account that left   check: prop profile-unregister-token
law L7 PhoneRegistry a failed unregister repeats at most three times within 20 seconds   check: prop profile-unregister-repeat
rung R2
```

## Consequences

A person who signed out to end every session must use the second action.
Its dialog says that registered phones keep their notifications.
Remove on the Profile page takes another phone off the list. That phone can register again while it is still signed in.

When each unregister call fails, that phone keeps its alerts until someone signs in on it again or removes it in Profile on another device.
A person who wants to end a command line login must sign out of the hosted web app in the browser that approved it.

Trusted devices stay in each environment, as ADR 0020 says. The page links to them and never lists them as phones.
Escape in the sign-out dialog closes that dialog and leaves Settings open, as ADR 0004 requires of account dialogs.
Later upstream syncs give a delete conflict for the removed account files. Keep them deleted.

## Proof

[ProfileAndPicker.tla](../../.astack/models/ProfileAndPicker.tla) models the leave flow, late replies and a relink.
The [matrix](../../.astack/profile-and-picker-controls.json) links each criterion to its test.

## Alternatives considered

- Keep the profile in the iOS sheet. Rejected because the sheet has no navigator, so no row can link to a page.
- Improve the web dialog. Rejected because it has no URL and no search entry, and phone browsers cannot reach it.
- Keep the scope `global` and say so. Rejected because a person who signs out on one laptop does not expect the phone to stop.
- Store the token of the account that left and repeat the call at the next start. Rejected because a signed-out phone must keep no credential of that account.
- Show usage totals. Rejected because usage belongs to environments and not to the account.
