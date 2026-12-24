# Release

Releases run from `.github/workflows/release.yml` on `comonadhq/cocode`. Push a `vX.Y.Z` tag of a commit on main, or dispatch the workflow from main with the version (`1.2.3`). A dispatch builds that branch head and publishes it as `vX.Y.Z`. Signing, the Apple team, and TestFlight are in [Signing and releases](../cocode/signing-and-releases.md).

There is one desktop target: macOS arm64, built by `desktop_mac_arm64`. The `cli_linux` job builds only the CLI archive for Linux, with x64 on `ubuntu-24.04` and arm64 on `ubuntu-24.04-arm`. Linux has no desktop app and no update feed. Each Linux archive carries `lib/libatomic.so.1` and its license, because Node links it and fresh Ubuntu servers lack it. The CLI archive smoke script checks that `cocode` loads that copy. The GitHub Release contains the DMG, the zip and its blockmap, `latest-mac.yml`, `cocode-<version>-darwin-arm64.tar.gz`, `cocode-<version>-linux-x64.tar.gz`, `cocode-<version>-linux-arm64.tar.gz`, and `SHA256SUMS`. Publish fails if one of these assets is missing. `make_latest` stays false when an older tag is re-run, so the updater feed does not move backwards.

Node 26.13 built Linux arm64 programs that cannot load on kernels with 16 KiB or 64 KiB pages ([nodejs/node#67048](https://github.com/nodejs/node/issues/67048)). Node 26.15.1 builds them correctly. `scripts/build-cli-archive.ts` still fails on an arm64 program whose LOAD segments do not fit 64 KiB pages, so a Node update cannot bring the defect back. Do not inject the bundle with postject: with Node 26.15.1 it breaks the lookup of `napi_` symbols, and no native package loads.

`scripts/install.sh` is a public bootstrap at `https://code.comonad.co.uk/install.sh`. It installs the darwin-arm64, linux-x64, or linux-arm64 archive after checking `SHA256SUMS`, and it sends `COCODE_ACCESS_TOKEN` on those downloads. It rejects Intel Macs and musl Linux such as Alpine. `/releases/*` answers 401 without a Supabase access token. Installed desktop apps send that token on `/releases/desktop/*`.

## Server recovery after a database migration

Keep a verified backup before the upgrade. Repair a bad release with a newer release, not with the previous version.
Servers from `v0.1.30` on refuse a database with a migration that they do not know. `v0.1.34` adds migrations 175 to 186, so `v0.1.33` does not start on its data.
Servers up to `v0.1.29` only log a warning and continue. The server in `v0.1.28` also ignores gate scripts and can start tasks that should skip a run.
Do not start an older CLI or desktop host on that database.
Restore a verified pre-upgrade backup only after the owner approves the loss of subsequent changes.

## npm package

`build_bundle` builds the version-matched `cocode.tgz` with `node scripts/build-npm-launcher.ts` and uploads it as the `npm-launcher` artifact. `publish_cli` publishes the `@comonad/cocode` package after `release`, and `deploy_web` waits for it. It checks out only what it needs to set up Node.js, downloads that exact upload by the artifact ID that `build_bundle` outputs (never by name), checks that the tarball version is the release version, and runs `npm publish` on the tarball. The package name comes from `BRAND_NPM_PACKAGE`. The npm package `cocode` belongs to someone else. The package holds only the launcher `scripts/npm-launcher/cocode.mjs`, which installs the `cocode` command.

On the first run of a version, the launcher downloads that version's archive from the release feed. It compares the archive with `SHA256SUMS`, then unpacks it into `<CoCode home>/runtime/versions/<version>`. This is the layout that `install.sh` and `cocode update` use. Later runs start that copy and make no requests.

The feed needs a sign-in, so the launcher uses `COCODE_ACCESS_TOKEN` when it is set. Otherwise it runs the device code sign-in of `cocode connect` against the relay URL that `build-npm-launcher.ts` writes into the package. That sign-in returns the user's Supabase access token, which the feed accepts for users in `COCODE_RELEASES_ALLOWED_USER_IDS`. The relay approves a code only for users on its own allow list, so a user must be on both lists. The launcher keeps the token in memory only. It stops before the sign-in on Windows, Intel Macs, and musl Linux.

A re-run of a version that is already on npm skips the publish. A re-run of an older tag publishes under the `previous` dist-tag, so `latest` does not move back. `NPM_CONFIG_PROVENANCE` is automatically enabled (`"true"`) on public repositories (`github.event.repository.private == false`) and set to `"false"` on private forks.

### Set up npm

Do these steps once, before the next release. Until npm accepts the publish, `publish_cli` fails and `deploy_web` does not run.

1. Create the `comonad` organization on npmjs.com. It owns the `@comonad` scope. Public packages are free.
2. Publish the first version. Trusted publishing works only for a package that already exists. Do one of these:
   - Make a granular access token that can publish to the `@comonad` scope. Save it as the `NPM_TOKEN` secret in the `production` environment. Then run a release. The job uses the token only when the secret is set.
   - Publish by hand while you are signed in to npm: run `node scripts/build-npm-launcher.ts --version <version> --relay-url <relay origin>`, then `node apps/server/scripts/cli.ts publish --packages-dir npm-packages`. Use the version of a published GitHub Release.
3. On npmjs.com, open the settings of `@comonad/cocode` and add a trusted publisher:
   - Provider: GitHub Actions
   - Organization or user: `comonadhq`
   - Repository: `cocode`
   - Workflow filename: `release.yml`
   - Environment: `production` (matching `publish_cli` in `.github/workflows/release.yml`)
   - Allowed actions: allow `npm publish`. A configuration made after 3 September 2026 allows only `npm stage publish` by default, and a staged publish waits for a maintainer to approve it.

   Run a release within 2 days. npm expires a configuration that has no successful publish in that time.

4. After a release publishes through the trusted publisher, delete the `NPM_TOKEN` secret and revoke the token. Then set the package's publishing access to "Require two-factor authentication and disallow tokens". Trusted publishing still works with that setting.

Trusted publishing needs npm 11.5.1 or later and Node 22.14 or later. npm also requires that `repository.url` in the package is `comonadhq/cocode`. `build-npm-launcher.ts` writes that URL.

## Hosted web app, iOS, and the relay

The hosted web app is built with `vercel deploy --prod --skip-domain` and aliased to `code.comonad.co.uk` and `latest.code.comonad.co.uk` only after the GitHub Release exists and npm has the launcher. `.github/workflows/rollback-web.yml` points both domains at an existing deployment URL and does not rebuild.

iOS production builds are `.github/workflows/mobile-eas-production.yml`. The release workflow calls it after publish and submits to TestFlight. A push to `main` publishes an OTA when a finished production build already matches the fingerprint. It does not rebuild production iOS. A missing `EXPO_TOKEN` fails the job.

The relay deploys from `.github/workflows/deploy-relay.yml` on every push to `main`, separate from this workflow. Comonad's Supabase auth project setup lives in the private companion operations docs in `comonadhq/cocode-upstream`.

`finalize` pushes `chore(release): prepare vX.Y.Z` only when `RELEASE_APP_ID` is set. Without that GitHub App the release still exists and the version bump is skipped.
