# Repo tooling installs with Bun, and commit checks block bad commits

A fresh clone, CI, the release run, Vercel and EAS install with a frozen Bun lockfile. The install check fails on an unused patch, an unmet peer outside the allowed pairs and a patch of a fork tarball. The lockfile check fails when a lockfile-only install changes `bun.lock`. [criterion:BUN-INSTALL]

The pre-commit hook, `vp run check:changed`, CI and the release run fail on an Oxlint warning or a React Doctor error. They also fail on a React Doctor scan that skipped a check or aborted. They call the same commit checks, so they give the same verdict for one scan. [criterion:BUN-GATES]

The artifact relation uses `checkDoctor` to turn the repo tree into one gate result. The result passes only a complete scan with no error. The model `BunCommitChecks` gives each surface the verdict of one shared gate, and makes sure that the surfaces agree.
