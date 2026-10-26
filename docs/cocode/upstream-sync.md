# Upstream sync

`pingdotgg/t3code` stays the upstream remote. This fork does not merge that history directly. The rename codemod would conflict on every identifier.

Two branches carry upstream:

- `upstream/main` is a mirror of upstream `main`. Nothing in this repository rewrites it.
- `upstream-cocode` is a synthetic history. Each sync commit's tree is upstream `main` after `scripts/cocode-rename.mjs`. Its parent is the previous `upstream-cocode` commit, not the upstream commit, so a merge into this fork conflicts on behavior rather than on the rename.

`scripts/sync-upstream.sh` fetches `https://github.com/pingdotgg/t3code.git`, updates both branches, and prints the upstream SHA it applied. `.github/workflows/sync-upstream.yml` runs that script every week and on `workflow_dispatch`, then pushes the two branches.

The allow-list in `scripts/cocode-rename.rules.json` keeps the upstream remote URL, the MIT copyright line, and the Blacksmith `github.repository == 'pingdotgg/t3code'` checks in CI. Release and EAS workflows are not those checks. They target `vahaah/cocode`.

Merge `upstream-cocode` into the fork branch when you want upstream code. Do not commit the codemod's output by hand on top of an upstream merge.
