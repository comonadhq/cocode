# Release

Releases for this fork run from `.github/workflows/release.yml` on `vahaah/cocode`. Signing secrets, the Apple team, and EAS are in [Signing and releases](../cocode/signing-and-releases.md).

Desktop artifacts are macOS and Linux. There is no Windows installer, Windows signing, or Windows test workflow.

Mobile builds are `.github/workflows/mobile-eas-preview.yml` and `.github/workflows/mobile-eas-production.yml`. Expo `owner` is `comonad`.

Auth baked into a release build is the Supabase project in [Supabase auth](../cocode/supabase-setup.md). The workflow reads `COCODE_SUPABASE_URL`, `COCODE_SUPABASE_PUBLISHABLE_KEY`, and `COCODE_RELAY_URL`.

The `cocode` npm package is a launcher. It publishes after the GitHub Release exists, because the launcher downloads that release's CLI archive. Hosted web aliases move after the release is published. Register a trusted publisher for package `cocode` on `.github/workflows/release.yml` before the first npm publish. A missing publisher fails `publish_cli` with that filename in the error.

`publish_aur` runs only when `AUR_SSH_PRIVATE_KEY` is set and the channel is not preview. Leave that secret unset. This fork does not publish a public AUR package, a winget package, a scoop package, or a Discord announcement.
