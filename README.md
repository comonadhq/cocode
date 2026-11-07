# CoCode

CoCode is Comonad's agent harness. The hosted web app is [https://code.comonad.co.uk](https://code.comonad.co.uk). Desktop and mobile (`uk.co.comonad.cocode`) talk to a CoCode server on your machine. Sign-in is Supabase email OTP. Remote access goes through Comonad's relay.

It drives the provider CLIs already installed on that machine: Claude Code, Codex, Cursor, Grok Build, OpenCode, Google Antigravity, and fx.

This repository is Comonad's fork. The MIT license and its copyright notice stay in `LICENSE`. Upstream history is mirrored on `upstream/main` and renamed onto `upstream-cocode`. See [docs/cocode/upstream-sync.md](docs/cocode/upstream-sync.md).

## Run

```bash
git clone https://github.com/vahaah/cocode
cd cocode
vp i
vp run dev
```

The dev server prints a pairing URL. Open it before the web UI can talk to the server. State lives under `~/.cocode` (or the worktree `.cocode` when `vp run dev` is used). On first launch, a previous home directory is renamed to `~/.cocode` when that path is absent and it is the only copy. Previous environment variables are copied into unset `COCODE_*` variables.

The server binary is `cocode`.

## Docs

- [Supabase auth](docs/cocode/supabase-setup.md)
- [Signing and releases](docs/cocode/signing-and-releases.md)
- [Upstream sync](docs/cocode/upstream-sync.md)
- [Install](docs/user/install.md)
- [Development](docs/operations/development.md)

Desktop releases are macOS on Apple silicon (arm64) only, signed with a Developer ID and notarised. The `cocode` CLI ships for macOS arm64, Linux x64 and Linux arm64. Intel macOS and the Linux desktop app are switched off in `.github/workflows/release.yml`. Mobile releases are EAS builds for the Comonad Expo organization. The Apple Developer team is Comonad Limited.
