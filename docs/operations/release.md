# Release

Releases run from `.github/workflows/release.yml` on `vahaah/cocode`. Push a `vX.Y.Z` tag of a commit on main, or dispatch the workflow from main with the version (`1.2.3`). A dispatch builds that branch head and publishes it as `vX.Y.Z`. Signing, the Apple team, and TestFlight are in [Signing and releases](../cocode/signing-and-releases.md).

There is one desktop target: macOS arm64, built by `desktop_mac_arm64`. The `cli_linux` job builds only the CLI archive for Linux, with x64 on `ubuntu-24.04` and arm64 on `ubuntu-24.04-arm`. Linux has no desktop app and no update feed. Each Linux archive carries `lib/libatomic.so.1` and its license, because Node links it and fresh Ubuntu servers lack it. The CLI archive smoke script checks that `cocode` loads that copy. The GitHub Release contains the DMG, the zip and its blockmap, `latest-mac.yml`, `cocode-<version>-darwin-arm64.tar.gz`, `cocode-<version>-linux-x64.tar.gz`, `cocode-<version>-linux-arm64.tar.gz`, and `SHA256SUMS`. Publish fails if one of these assets is missing. `make_latest` stays false when an older tag is re-run, so the updater feed does not move backwards.

The CLI is not published to npm. `scripts/install.sh` is a public bootstrap at `https://code.comonad.co.uk/install.sh`. It installs the darwin-arm64, linux-x64, or linux-arm64 archive after checking `SHA256SUMS`, and it sends `COCODE_ACCESS_TOKEN` on those downloads. It rejects Intel Macs and musl Linux such as Alpine. `/releases/*` answers 401 without a Supabase access token. Installed desktop apps send that token on `/releases/desktop/*`.

The hosted web app is built with `vercel deploy --prod --skip-domain` and aliased to `code.comonad.co.uk` and `latest.code.comonad.co.uk` only after the GitHub Release exists. `.github/workflows/rollback-web.yml` points both domains at an existing deployment URL and does not rebuild.

iOS production builds are `.github/workflows/mobile-eas-production.yml`. The release workflow calls it after publish and submits to TestFlight. A push to `main` publishes an OTA when a finished production build already matches the fingerprint. It does not rebuild production iOS. A missing `EXPO_TOKEN` fails the job.

The relay deploys from `.github/workflows/deploy-relay.yml` on every push to `main`, separate from this workflow. Auth baked into a release build is the Supabase project in [Supabase auth](../cocode/supabase-setup.md).

`finalize` pushes `chore(release): prepare vX.Y.Z` only when `RELEASE_APP_ID` is set. Without that GitHub App the release still exists and the version bump is skipped.
