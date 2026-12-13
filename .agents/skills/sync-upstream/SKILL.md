---
name: sync-upstream
description: Audit, selectively integrate, verify and release changes from the original upstream project into CoCode. Use for a fork refresh, a mirror gap, a selection review or recovery of a partial release.
---

# Sync CoCode with upstream

Start in audit mode. A request to audit or plan permits read-only discovery and external audit files.
Keep private references, the decision ledger and generated snapshots outside the worktree.
Read [the sync guide](../../../docs/cocode/upstream-sync.md), the repository instructions and ADRs 0004 and 0030.
Open the [release guide](../../../docs/operations/release.md) and the current workflows before candidate preparation.

## Establish the source

1. Record the clean fork base, latest installed release, local changes and stashes. Preserve the maintainer's work.
2. Load the last durable record. Compare its reviewed raw endpoint with the integration history and released tree.
   Keep deferred parts and later exceptions separate. If the record is missing, reconstruct the range from recorded raw IDs and decisions.
   Stop selection if the evidence disagrees. A synthetic commit date cannot identify a raw boundary.
3. Resolve the upstream stable tag, public tip, private raw mirror and renamed mirror to full Git IDs in isolated storage.
   Examine the renamed commit's `Upstream-Commit` trailer. Examine ancestry and the license. Report any gap.
   A stale mirror permits an audit. Require mirror coverage for each selected part before integration.
4. Pin the three rename inputs from the sync guide by SHA-256. Rebuild the raw base, target and mirror in empty external directories.
   Use `git archive` for each snapshot. Run the fork rename script on it. Run the checker with `--mirror`.
   Compare the rebuilt mirror with its published Git tree. Include modes, symlinks, Git line endings and submodule pointers.
   Stop on different content or a rename collision. Never execute code from an unreviewed archive.
5. From the fork root, run the following commands. Use absolute external paths and full raw commit IDs.

```sh
scripts=.agents/skills/sync-upstream/scripts
vp test run --project root "$scripts/selection.test.mjs"
node "$scripts/selection.mjs" "$SOURCE" "$BASE" "$TIP" > "$WORK/history.json"
git -C "$SOURCE" rev-list --reverse "$BASE..$TIP" > "$WORK/ids"
```

Compare every ID in order. Identify the stable tag by ancestry. Keep later changes in a separate pool.

The inventory records each parent, path, mode, blob and line count. A rename appears as deletion and addition.
Inspect merge resolutions against each parent. Retain empty commits and changes that cancel each other.

## Decide what enters

Group the choices by behavior. Include useful fixes under maintenance labels.
For each behavior, show the existing CoCode result, upstream change, dependencies, conflicts, recommendation and test.
Keep an explicit record of the maintainer's selection. Hold unverified fixes and performance claims until a test or measurement supports them.

Keep the fork's account, provider, authority, questionnaire, event, deployment, translation and platform decisions.
Preserve fork tests and installed migrations. Allocate each accepted database operation the next free ID.

Use the named exports of [selection.mjs](scripts/selection.mjs) from a local Node module. See [the fixtures](scripts/selection.test.mjs).
Keep the source split separate from the decisions.

On the next sync, include the historical rows for unfinished parts, later exceptions and all their prerequisites.
Keep each retained commit's complete split. Combine overlapping ranges by raw ID and part key. Reject inconsistent copies.
Compare earlier shipments with their recorded releases before using them as prerequisites.
Rebind the parts to the current fork. Recheck changed inputs against the current behavior.
Mark verified equivalents as `covered` in the new review. Keep the original shipment and receipts in the previous record.
With unchanged inputs, `selectParts` accepts shipped prerequisites and omits them from the import.

- Call `bindParts(history, {fork, rules}, split)`. Use the fork base and the digest of the ordered rename input digests.
  Each split entry has `key` (full raw SHA, slash, stable part ID), zero-based `touch`, renamed `target` and prerequisite keys in `requires`.
  Include all operations. Use multiple entries for different behaviors on one path. Use touch zero for an empty commit.
- Record `key`, `input`, `requires`, `kind`, `reason` and `evidence` per decision. Cite the owner choice and verification artifact.
  Use `import`, `adapt`, `covered`, `skip` or `defer`. State when to reconsider a deferral.
  Compare input digests before reuse. Recheck changed dependencies, policy, migrations and downstream callers.
- During an audit, mark unresolved parts with `kind: "defer"` and `review: "pending"`.
  Keep these parts out of the draft. Resolve each review before you request release approval.
  Remove the review field only after you record the disposition and its reason.
  An approved deferral stays in `remainingParts`. A pending review blocks `selectionDigest`.
- Call `selectParts(parts, decisions)`. Resolve every error before you apply changes. A returned path permits only the approved hunks.
  Compare the result with the reviewed behavior list. Reject unapproved edits within an accepted file.

## Integrate the selection

Use one integration branch after the maintainer authorizes implementation.
Build the selected snapshot from the renamed base and accepted deltas. Use the fork as the local side of each three-way comparison.
Keep unrelated changes out. Resolve overlaps against the current local behavior. Record each source part, target path, commit and proof.
Examine the fork base again before delivery. Repeat affected comparisons after a base change.

Start each behavior with a test that fails.
Give each behavior a distinct control ID, even when one upstream commit covers several behaviors.
Check that each control links to its own test file and acceptance criterion.
Run focused tests and the current rename, tracking, license and workflow checks.
Test an isolated upgrade, retry and downgrade with the released server. Document any forward-only boundary.
Test old and new clients over local and remote routes. Test each changed client with the repository's real-client skills.
Run `vp run check:changed` and `astack check proof --base main` on the same revision.
Report counts, missing evidence, measured changes and remaining parts. Keep incomplete candidates local.

## Release and resume

Before approval, run `selectParts(parts, decisions)`. Record `selectionDigest(decisions)` as `release.selection`.
Present this digest with the candidate tree, commit, version, native fingerprint, rollback evidence and production effects.
If a decision changes, verify the new candidate and obtain approval for its selection before publication.
Follow the current grants for a PR, merge, hosted changes and release. A merge can deploy the relay and an iOS update.
Installed servers also read the [model catalog](../../../apps/server/src/provider/ModelManifest.ts) from main.
Verify those results before issuing one release trigger. Check the merge tree against the approved tree.
Read every channel's remote state before retrying work. A lost local receipt does not imply a failed publication.

Use `resumeRelease(release, receipts)` to find missing evidence. The result lists outstanding checks, never commands to repeat.
Use the approved `tree`, published `commit`, `version` and a map of SHA-256 `artifacts` by channel.
Start the artifact map with the approved manifest digest in `modelCatalog`.
Add the digest for each job when you can verify its result. Omit artifacts that do not exist yet.
Bind each receipt to those values with `selection`, `channel`, `artifact` and `run`.
Copy `selection` from the approved release record. Verify fingerprints, digests and run identities independently.
Use the digest of the recorded workflow result for a deliberate skip or a verification job.
Compare the SHA-256 of the published model manifest with the approved file. Record this check as `modelCatalog`.
Check the previous host with a warm cache, a fresh download and the bundled fallback.
A correction needs a newer timestamp to replace a cached manifest.
Check relay, OTA, GitHub release assets, npm, smoke, TestFlight, hosted web and finalization.
Verify TestFlight independently of npm. Wait for smoke and npm before the web alias.
If finalization pushes a version commit, record its full ID as `followUpCommit`.
Use `git rev-parse "$followUpCommit^{tree}"` to get `followUpTree`. Check the version changes against the released files.
Verify `followUpModelCatalog`, `followUpRelay` and `followUpOta` against that commit and tree. Keep the original release receipts unchanged.
Stop on a mismatch. Never overwrite a published version. Use the release guide for approved recovery.

Persist receipts after each check. Call `recordShipment` only for the verified candidate after every required channel passes.
Call `saveRecord(path, previousDigest, record)` with the digest of the exact previous bytes, or null on creation.
Use a durable private directory. On a conflicting write, reread and reconcile both records.
Retain the stable endpoint, individual later exceptions and `remainingParts` even when the next interval is empty.
Report the stage, exact revisions, open decisions and next authorized action.
