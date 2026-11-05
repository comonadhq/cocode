# Recover shared context after a database restore

Use this procedure after the owner approves a relay database restore.
Keep relay traffic stopped until you establish the recovered authority state.
An environment with a surviving cursor can detect a changed revision lineage.
A new environment cannot detect a silent rollback without an independent witness.

1. Keep the current database and trusted control records outside the restore target.
2. Restore into an isolated database first.
3. Hold each affected account before you allow relay traffic.
4. Rotate each account epoch beyond every previously issued epoch.
5. Recover the latest capture settings, project links, exposure grants, routine settings, suppressions, deletions, and environment revocations.
6. Make sure deleted source chunks and record bodies remain absent.
7. Keep accounts held if you cannot establish their latest authority state.
8. Release each verified account with its expected epoch.
9. Require returning environments to complete a fresh snapshot before automatic use.

Use the affected account identifier as a PostgreSQL parameter.
The hold and epoch changes belong in one transaction that locks `relay_sc_account_heads`.
Set `recovery_hold` to `deletion-state-unverified` while you recover authority.
Increase `epoch` even when the restored revision exceeds an environment cursor.
Release only with the verified account identifier, expected epoch, and expected hold value.

A matching row count alone does not establish complete authority recovery.
Compare recovered controls and deletion records with a trusted witness taken after the latest accepted control.
Use a sufficiently recent complete backup when it supplies that state.
An older backup with no later witness must remain held.

The local control uses real PostgreSQL backup and restore operations:

```sh
COCODE_TEST_PG_CONTROL=restore node infra/relay/scripts/shared-context-postgres.ts
```

It creates its own temporary database and removes it after the check.
It examines reused revision lineage, held reads and writes, restored controls, and a fresh epoch snapshot.
Hosted backup verification and production writes require their separate owner approvals.
