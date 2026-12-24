# Contract of the fixes before release v0.1.34

[ADR 0026](../docs/adr/0026-shared-context-capture-hydration-briefs-and-mcp.md) D1 holds the rules for masked text.
[ADR 0038](../docs/adr/0038-profile-is-a-settings-page-and-sign-out-ends-one-device.md) holds the rules for Profile.

[criterion:HOST-STAYS-DEREGISTERED] A host that left the account links again only when a person asks for it on that host. A relay that does not answer never counts as a deregistration.

[criterion:TUNNEL-LIMIT-OF-ACCOUNT] The relay sends the tunnel limit of the account with its environments. A client uses the default when a relay omits it.

[criterion:SIGN-IN-UNCONFIRMED] A screen asks for a sign-in only when it knows that the person is signed out.

[criterion:DANGER-TEXT-CONTRAST] Danger text on cards and menus has a contrast of 4.5 to 1 or more in each built-in theme.

[criterion:MASKED-KEY] A private key shows no key line in the upload queue, also when a cut removed one of its marker lines. A second masking changes nothing.

[criterion:FILE-OF-ONE-THREAD] A file goes only when no thread shows it. A message that names a file of another thread gets its own copy.

[criterion:PHONE-LEAVES-LIST] A phone that signs out repeats a failed removal for a bounded time. A person can remove another phone of the account.

[criterion:IOS-MODEL-VISIBILITY] A person can hide and show a model on iPhone with the setting that the web uses.

[criterion:IOS-SCENARIO-LOCAL] An iOS scenario runs on a local simulator.

[criterion:SERVER-CACHE-FILES] The desktop package caches each server file of the bundle.

[criterion:GENERATED-PICTURE-PATH] A picture of an Antigravity helper agent counts as generated only for its image tool and only with a local path.

[criterion:ARM64-PAGE-CHECK] The archive build stops for an arm64 program that does not fit 64 KiB pages.

[criterion:SHEET-REACH-IN-CI] CI checks that the listed iOS sheets and forms keep their last control above the keyboard.
