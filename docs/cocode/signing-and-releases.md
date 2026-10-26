# Signing and releases

Releases for `vahaah/cocode` use the secrets below. An empty secret skips that step. The Apple Developer team is Comonad Limited, team id `2NXKTJVY86`. Expo's `owner` is `comonad`.

## macOS

The Release workflow builds one desktop target: a macOS arm64 (Apple silicon) DMG, signed with the Comonad Limited Developer ID and notarised with the App Store Connect API key. The Intel macOS and Linux jobs in `.github/workflows/release.yml` are disabled with `if: ${{ false && ... }}`; to bring one back, drop the `false &&` and add the job to the `release` job's `needs` and `if`.

`.github/workflows/release-desktop.yml` signs and notarizes when all six secrets are set.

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

If any of the six is missing, the macOS artifact is not Developer ID signed and the log says which check failed. `MACOS_PROVISIONING_PROFILE`, when present, adds the passkey entitlement. It is not required for Developer ID signing.

## iOS (Android is off)

`.github/workflows/mobile-eas-preview.yml` and `.github/workflows/mobile-eas-production.yml` pass `EXPO_TOKEN` to EAS. That token is a robot on the Expo organization `comonad`. When it is unset, the job logs that EAS is skipped and does not call Expo.

`APPLE_TEAM_ID` is also injected for `apps/mobile/app.config.ts`. The config's `ios.appleTeamId` is that secret, or `2NXKTJVY86` when the environment variable is empty. `owner` is `comonad`.

The mobile workflows build iOS only. Android project config stays in place. To build Android again, set the repository variable `MOBILE_ANDROID_ENABLED` to `true`: production then reconciles `android:production`, a manual dispatch accepts `android` or `all`, and preview deploys build both platforms. With the variable unset, a manual `android` dispatch fails and `all` builds iOS.

### TestFlight

Production iOS builds use bundle id `uk.co.comonad.cocode` (with `.widgets` and `.sharing` extensions sharing the App Group `group.uk.co.comonad.cocode`) and submit to App Store Connect app `6827015960`. The production workflow builds and submits on manual dispatch (`mode=build`) and on `v*` tags. The submission authenticates with the `APPLE_API_KEY`, `APPLE_API_KEY_ID` and `APPLE_API_ISSUER` secrets, which the workflow writes into the submit profile at run time. Distribution certificate and provisioning profiles live on EAS.
