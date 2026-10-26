#!/usr/bin/env bash
# Mirror pingdotgg/t3code into upstream/main and write a renamed tree onto upstream-cocode.
set -euo pipefail

root="$(git rev-parse --show-toplevel)"
cd "$root"

remote_url="https://github.com/pingdotgg/t3code.git"
if git remote get-url upstream >/dev/null 2>&1; then
  git remote set-url upstream "$remote_url"
else
  git remote add upstream "$remote_url"
fi

git fetch upstream main
git update-ref refs/heads/upstream/main FETCH_HEAD
upstream_sha="$(git rev-parse refs/heads/upstream/main)"

work="$(mktemp -d)"
cleanup() { git worktree remove --force "$work" >/dev/null 2>&1 || rm -rf "$work"; }
trap cleanup EXIT

git worktree add --detach "$work" "$upstream_sha" >/dev/null
node "$root/scripts/cocode-rename.mjs" "$work" >/dev/null

git -C "$work" add -A
tree="$(git -C "$work" write-tree)"

# A fresh checkout has the synthetic branch only as a remote-tracking ref.
if ! git show-ref --verify --quiet refs/heads/upstream-cocode \
  && ! git show-ref --verify --quiet refs/remotes/origin/upstream-cocode; then
  git fetch origin refs/heads/upstream-cocode:refs/remotes/origin/upstream-cocode || true
fi

parent=()
if git show-ref --verify --quiet refs/heads/upstream-cocode; then
  parent=(-p "$(git rev-parse refs/heads/upstream-cocode)")
elif git show-ref --verify --quiet refs/remotes/origin/upstream-cocode; then
  parent=(-p "$(git rev-parse refs/remotes/origin/upstream-cocode)")
fi

commit="$(git commit-tree "$tree" "${parent[@]}" -m "$(cat <<EOF
chore: rename upstream ${upstream_sha} to CoCode

Tree is pingdotgg/t3code@${upstream_sha} after scripts/cocode-rename.mjs.
EOF
)")"

git update-ref refs/heads/upstream-cocode "$commit"
printf 'upstream/main %s\nupstream-cocode %s\n' "$upstream_sha" "$commit"
