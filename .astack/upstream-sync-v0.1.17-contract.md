# Upstream sync through v0.1.17 and 0c1f6cd8dd

The selected snapshot imports the audited upstream range from `v0.1.16` through `v0.1.17` and post-release commit `0c1f6cd8dd`, including the five carry-over features from `PR #143..v0.1.16`. Excluded upstream integrations, tracking vendors, Nitro mobile targets, Android shipping additions, and upstream branding stay outside CoCode. [criterion:V17-SELECTION]

The artifact relation uses `findTrackingViolations` to compare selected repository files with the excluded vendor list. It compares violations by value.

The migration relation uses `migrationManifest` to keep installed migration identities `1` through `139` fixed and append the 34 new upstream operations at `140` through `173`, with `152_HomeWidgets` preceding `153_HomeWidgetInlineWorkOutput`. [criterion:V17-MIGRATIONS]

Home Screen Widgets and iOS App Intents integrate into the existing Expo mobile app through `withHomeWidgetsAndIntents.cjs` and `cocode-home-widgets` without adding a second mobile app target. The Expo plugin wires Swift sources idempotently into both targets, widget state preserves offline caches, and intent catalogs offer only unarchived projects. [criterion:V17-EXPO-WIDGETS]

Client runtime permissions, shared context delivery, and fork contracts stay intact across server, web, desktop, and mobile surfaces after adopting keyed client-runtime services and shared packages. [criterion:V17-FORK-CONTRACTS]
