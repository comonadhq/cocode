# 0007. The shared context page keeps no state in the URL

Status: Accepted
Date: 2026-11-07
Amended by: 0025

## Context

Shared context was a nested dialog under Settings > Environments.
The dialog opened from `open || requested`, and `requested` read the `#shared-context` hash.
`SettingsPageContainer` clears that hash after a section handles it, so the dialog closed without `onOpenChange`.
The closed backdrop stayed at opacity 0 and still took pointer events, so a press on the Shared context sidebar item blocked Settings.

Web and iOS also built separate panels from one generic section shape, so their wording and states drifted.
[ADR 0003](./0003-shared-context-uses-account-authority-through-the-relay.md) still governs account authority and the separate opt-ins. This record changes only where the page keeps its state.

### D1. The shared context page keeps no page state in the URL

Shared context is its own settings page at [`/settings/shared-context`](../../apps/web/src/routes/_chat.settings.shared-context.tsx).
The sidebar item, settings search and the command palette open that route.
Old `/settings/connections#shared-context` links redirect to it through `movedSettingsPath` and keep their search.
A URL hash only moves focus to a section, and the settings page clears it. A hash never opens or closes a flow step.

A flow dialog renders only while the in-memory [flow](../../packages/client-runtime/src/relay/sharedContextFlow.ts) holds a step.
Each outcome clears pending, and a change of account session drops the flow with its step.
Web and iOS render one typed page model from [`buildPage`](../../packages/client-runtime/src/relay/sharedContextPage.ts), so both clients show the same sections and wording.

> Amended 2026-11-30: [ADR 0025](./0025-shared-context-direct-controls-and-thread-capture.md) D4 organizes `/settings/shared-context` into three in-memory views (`Overview and memories`, `Sources and Day dream`, `Devices and sync`) built by [`buildView`](../../packages/client-runtime/src/relay/sharedContextPage/views.ts) and adds a one-shot session-scoped focus handoff (`requestFocus` / `consumeFocus` / `clearFocus`) for Settings search and Command Palette navigation, keeping zero view or flow state in the URL.

[criterion:SCP-URL] The page takes its flow dialog open state only from the in-memory flow step. A URL hash never opens a dialog, and no dialog backdrop remains after a step closes.

#### Formal claim

[SharedContextPage.tla](../../.astack/models/SharedContextPage.tla) models the page entry, the URL hash, three in-memory views, one-shot session-scoped focus handoff, one flow step, one call at a time, the relay archive revision and the account session.
The [config](../../.astack/models/SharedContextPage.cfg) gives three sessions and archive revisions 0 to 2.
`Enter`, `FollowHash` and `ClearHash` change only the hash and start a fresh flow. Only `OpenForm` and `PreviewArrives` open a step.
`SwitchView`, `RequestFocus`, `CancelFocus` and `ConsumeFocus` manage in-memory view selection and one-shot focus handoff without writing view state into the hash.

`StepOwnsOpenState` says that the dialog is open exactly while a step is open. `BackdropOnlyWithStep` says that a backdrop exists only while a step is open.
`DestroySendsFreshPreview` says that a destructive confirm sends the digest of the preview that the open step fetched.
`FreshPreviewOnly` says that a stale rejection removes Confirm.
`StepInCurrentSession` and `NoSendAfterSwitch` say that no step and no command outlives its account session.
`ViewNeverInUrl`, `OffPageViewReset` and `NoStaleFocusMove` say that URL hashes never hold view state, leaving the page resets the view, and a stale cross-session focus handoff never moves the view.
All ten invariants hold across 55,789 distinct states (686,740 generated, depth 25, 0 errors).

The negative controls make `Enter` open the dialog from the `#shared-context` hash (violating `StepOwnsOpenState`) and drop the session equality check in `ConsumeFocus` (violating `NoStaleFocusMove`).
The safety model needs no fairness assumption.

#### Category composition

`describeView` is a pure arrow from `SharedContextAccountView` to `ViewState`.
`buildPage` is a pure arrow from `SharedContextAccountData` to `Page`, with a fixed `PageContext` and record filter.
Neither arrow reads the URL, the clock or a port, so the URL cannot change the page model.
Equality is structural equality of the returned values.
The proof declares no composite, identity operator, functor or monad, so all eight category laws are inapplicable.
The flow ports send relay queries and controls at the edge, and React renders the dialog from the flow snapshot.

#### Implementation correspondence

`Enter` maps to the route component `SharedContextSettingsPage` and to the `movedSettingsPath` redirect for old hash links.
`ClearHash` maps to `clearTargetHash` in `SettingsPageContainer`.
`OpenForm`, `RequestPreview` and `PreviewArrives` map to `runIntent` through `createFlow`.
`Close` maps to the flow's `close`, which `SharedContextFlowDialog` calls from `onOpenChange`.

`Confirm`, `SaveApplied` and `SaveStale` map to `save`, which removes Confirm after a `stale-preview` rejection.
`SwitchSession` maps to `ReadyPage`, which the page keys by `sessionKey`, and to the `isCurrent` port of the flow.
The iOS screen creates the same flow in `useSharedContextFlow` and opens its native sheets from the same step.

#### Verification

The [matrix](../../.astack/shared-context-controls.json) links `SCP-URL` and the page criteria of the [shared context contract](../../.astack/shared-context-contract.md) to client-runtime and web browser tests.
`SharedContextEntry.browser.test.tsx` presses the sidebar item in the real Settings route tree. Then it makes sure that a Settings control still takes the click.
`SharedContextSettingsPage.browser.test.tsx` makes sure that no backdrop or popup remains after each way that a step closes.
The model does not prove React rendering, focus return or the native iOS sheets. The browser tests and signed-in walks on web and iOS cover them.
