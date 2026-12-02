# Signing and releases

Releases for `comonadhq/cocode` use the secrets below. A missing required secret fails the job. The Apple Developer team is Comonad Limited, team id `2NXKTJVY86`. Expo's `owner` is `comonad`.

## macOS

`.github/workflows/release.yml` builds one desktop target: a macOS arm64 DMG and zip, signed with the Comonad Limited Developer ID and notarised with the App Store Connect API key. The desktop job fails when any of the six secrets is empty. After packaging it runs `stapler validate` and `spctl --assess` on the app inside the zip. The macOS CLI archive is signed and notarised with the same secrets, and fails closed the same way. The Linux CLI archives are not signed.

| Secret             | Role                                                                      |
| ------------------ | ------------------------------------------------------------------------- |
| `CSC_LINK`         | Base64 Developer ID Application `.p12` for Comonad Limited (`2NXKTJVY86`) |
| `CSC_KEY_PASSWORD` | Password for that `.p12`                                                  |
| `APPLE_API_KEY`    | Contents of the App Store Connect API `.p8`                               |
| `APPLE_API_KEY_ID` | Key id                                                                    |
| `APPLE_API_ISSUER` | Issuer id                                                                 |
| `APPLE_TEAM_ID`    | `2NXKTJVY86`                                                              |

The workflow writes `APPLE_API_KEY` to a mode `0600` file under `$RUNNER_TEMP` and exports that path as `APPLE_API_KEY`. electron-builder and `notarytool --key` both receive the path, not the key contents.

`CSC_LINK` stays base64. electron-builder reads it with `CSC_KEY_PASSWORD`. The CLI archive imports the same `.p12` into a temporary keychain, then notarizes with `notarytool --key` pointed at the `.p8` path.

`MACOS_PROVISIONING_PROFILE`, when present, adds the passkey entitlement. It is not required for Developer ID signing.

## iOS

`.github/workflows/mobile-eas-production.yml` builds iOS only, production profile only, and submits to TestFlight. The release workflow calls it after the GitHub Release. `workflow_dispatch` retries a build or publishes an OTA. A push to `main` publishes an OTA for the production channel when a finished build matches the fingerprint, and does not rebuild production iOS.

`EXPO_TOKEN` is a robot on the Expo organization `comonad`. The job fails when it is unset. The workflow writes the build URL into the step summary. `--no-wait` returns before App Store processing finishes; open that URL to see a red submit.

`APPLE_TEAM_ID` is injected for `apps/mobile/app.config.ts`. The config's `ios.appleTeamId` is that secret, or `2NXKTJVY86` when the environment variable is empty. `owner` is `comonad`.

Build numbers stay on EAS (`cli.appVersionSource: remote`, production `autoIncrement: true`). The marketing version stays in `app.config.ts` until it is changed on purpose.

Production iOS uses bundle id `uk.co.comonad.cocode` (with `.widgets` and `.sharing` extensions sharing the App Group `group.uk.co.comonad.cocode`) and submits to App Store Connect app `6827015960`. The submission authenticates with `APPLE_API_KEY`, `APPLE_API_KEY_ID`, and `APPLE_API_ISSUER`, which the workflow writes into the submit profile at run time. Distribution certificate and provisioning profiles live on EAS.
