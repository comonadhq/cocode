# Contributing

CoCode is an MIT-licensed open-source project maintained by Comonad.

## Report bugs and propose ideas

Open a GitHub issue to report a bug, ask a question, or propose a new feature. Search existing issues and documentation before you open a new thread.

## Developer setup

Follow the [development runbook](docs/operations/development.md#first-checkout) to install Vite+ (`vp`), run the local dev stack, and execute targeted tests. Read [AGENTS.md](AGENTS.md) for codebase layout, conventions, and verification rules before making changes.

## What to submit

- **Focused bug fixes and small improvements**: welcome as direct pull requests. Include a clear reproduction and a focused test for logic, state, or protocol fixes.
- **Larger features and behavior changes**: open an issue and agree on the problem and direction with maintainers before you write the implementation.

## Pull request guidelines

1. **Solve one underlying problem per PR**: include the contract, server, client, test, and documentation changes that belong to that single problem. Move unrelated refactors or second fixes into separate PRs.
2. **Explain the problem first**: start the PR description with the problem and its impact, then describe how your change solves it.
3. **Show verification**: run focused checks for the paths you changed (`vp run check:changed` and targeted `vp test run` commands) and report the observed results. Do not run repo-wide check suites unnecessarily. CI runs the full matrix.
4. **Attach visual proof for UI changes**: add before and after screenshots to the PR description, or a short video for timing or motion changes. Upload evidence directly to GitHub instead of committing PR-only assets to the repository.
5. **Follow documentation rules**: keep internal docs for architectural decisions and hard-to-discover constraints, and update user guides only when user-facing behavior changes. See [AGENTS.md](AGENTS.md#documentation).

## Review expectations

Comonad maintains CoCode with limited review capacity. Opening a pull request does not guarantee a merge. Maintainers may ask for a smaller scope, defer a change, or close a PR that falls outside project goals.

## License

By contributing to CoCode, you agree that your contributions are licensed under the MIT license in [`LICENSE`](LICENSE).
