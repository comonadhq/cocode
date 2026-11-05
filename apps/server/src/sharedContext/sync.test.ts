import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";
import {
  BindingView,
  BindingId,
  ChangeId,
  AccountId,
  AccountRevision,
  SyncEpoch,
  EntityRef,
  HydratedEntity,
} from "@cocode/contracts/sharedContext";

import {
  deliveryGate,
  entityKey,
  mergeEntity,
  observeBinding,
  planSync,
  publishGate,
  type CachedEntity,
  type PartitionState,
} from "./sync.ts";

const parseAccountId = Schema.decodeSync(AccountId);
const parseSyncEpoch = Schema.decodeSync(SyncEpoch);
const parseAccountRevision = Schema.decodeSync(AccountRevision);
const parseBindingId = Schema.decodeSync(BindingId);
const parseChangeId = Schema.decodeSync(ChangeId);
const parseEntityRef = Schema.decodeSync(EntityRef);
const parseHydratedEntity = Schema.decodeSync(HydratedEntity);
const parseBindingView = Schema.decodeSync(BindingView);

const accountId = parseAccountId("account-a");
const epoch = parseSyncEpoch(1);
const cursor = parseAccountRevision(8);

const currentPartition = (): Extract<PartitionState, { kind: "active" }> => ({
  kind: "active",
  accountId,
  epoch,
  cursor,
  mode: "current",
  bindingId: parseBindingId("binding-a"),
  lastChangeId: parseChangeId("change-8"),
});

describe("shared context partition authority", () => {
  it("[control:sc-offline-partition-gates] preserves cached position on network loss and holds it after revocation", () => {
    const offline = observeBinding([currentPartition()], { kind: "relay-unreachable" });
    expect(offline).toEqual([
      {
        kind: "active",
        accountId: "account-a",
        epoch: 1,
        cursor: 8,
        mode: "relay-unreachable",
        bindingId: "binding-a",
        lastChangeId: "change-8",
      },
    ]);
    expect(observeBinding(offline, { kind: "authority-lost", reason: "revoked" })).toEqual([
      { kind: "held", accountId: "account-a", reason: "revoked" },
    ]);
    expect(
      observeBinding([{ kind: "held", accountId, reason: "revoked" }], {
        kind: "relay-unreachable",
      }),
    ).toEqual([{ kind: "held", accountId: "account-a", reason: "revoked" }]);
  });
  it("[control:sc-reconcile-publication-gate] holds reconciliation and lets only a current partition publish", () => {
    const offline: PartitionState = { ...currentPartition(), mode: "relay-unreachable" };
    const reconciling: PartitionState = { ...currentPartition(), mode: "reconciling" };
    const initial: PartitionState = {
      kind: "active",
      accountId,
      epoch: null,
      cursor: null,
      mode: "snapshot-needed",
      bindingId: parseBindingId("binding-a"),
      lastChangeId: null,
    };
    expect([
      deliveryGate(currentPartition()),
      deliveryGate(offline),
      deliveryGate(reconciling),
      deliveryGate(initial),
      deliveryGate(null),
      publishGate(currentPartition()),
      publishGate(offline),
      publishGate(reconciling),
      publishGate(initial),
    ]).toEqual([
      { kind: "deliver", freshness: "current" },
      { kind: "deliver", freshness: "stale" },
      { kind: "hold", reason: "reconciling" },
      { kind: "hold", reason: "snapshot-needed" },
      { kind: "hold", reason: "no-partition" },
      { kind: "publish", accountId: "account-a" },
      { kind: "hold", reason: "relay-unreachable" },
      { kind: "hold", reason: "reconciling" },
      { kind: "hold", reason: "snapshot-needed" },
    ]);
    expect([
      planSync(currentPartition()),
      planSync(offline),
      planSync(reconciling),
      planSync(initial),
      planSync({ kind: "held", accountId, reason: "revoked" }),
    ]).toEqual([
      { kind: "pull", cursor: { epoch: 1, revision: 8, changeId: "change-8" } },
      { kind: "idle" },
      { kind: "pull", cursor: { epoch: 1, revision: 8, changeId: "change-8" } },
      { kind: "snapshot" },
      { kind: "idle" },
    ]);
  });
});

describe("shared context cache merge", () => {
  it("[control:sc-delete-merge-tombstone] merges revisions independently of order and retains a tombstone against stale replay", () => {
    const ref = parseEntityRef({ _tag: "shared-project", sharedProjectId: "p" });
    const original: CachedEntity = {
      key: entityKey(ref),
      changedAt: parseAccountRevision(1),
      entity: parseHydratedEntity({
        _tag: "shared-project",
        project: { sharedProjectId: "p", name: "Old", changedAt: 1 },
      }),
    };
    const update: CachedEntity = {
      ...original,
      changedAt: parseAccountRevision(2),
      entity: parseHydratedEntity({
        _tag: "shared-project",
        project: { sharedProjectId: "p", name: "Updated", changedAt: 2 },
      }),
    };
    const deleted: CachedEntity = {
      ...original,
      changedAt: parseAccountRevision(3),
      entity: parseHydratedEntity({ _tag: "tombstone", ref, changedAt: 3 }),
    };
    const expected = {
      key: '["shared-project","p"]',
      changedAt: 3,
      entity: {
        _tag: "tombstone",
        ref: { _tag: "shared-project", sharedProjectId: "p" },
        changedAt: 3,
      },
    };
    expect(mergeEntity(mergeEntity(original, update), deleted)).toEqual(expected);
    expect(mergeEntity(mergeEntity(deleted, update), original)).toEqual(expected);
    expect(mergeEntity(original, mergeEntity(update, deleted))).toEqual(expected);
    expect(mergeEntity(deleted, deleted)).toEqual(expected);
    expect(
      mergeEntity(update, {
        ...deleted,
        changedAt: update.changedAt,
        entity: parseHydratedEntity({ _tag: "tombstone", ref, changedAt: 2 }),
      }),
    ).toEqual({
      ...expected,
      changedAt: 2,
      entity: {
        _tag: "tombstone",
        ref: { _tag: "shared-project", sharedProjectId: "p" },
        changedAt: 2,
      },
    });
    expect(mergeEntity(undefined, update)).toEqual({
      key: '["shared-project","p"]',
      changedAt: 2,
      entity: {
        _tag: "shared-project",
        project: { sharedProjectId: "p", name: "Updated", changedAt: 2 },
      },
    });
    expect(
      entityKey(parseEntityRef({ _tag: "link", environmentId: "a:b", localProjectId: "c" })),
    ).toBe('["link","a:b","c"]');
    expect(
      entityKey(parseEntityRef({ _tag: "link", environmentId: "a", localProjectId: "b:c" })),
    ).toBe('["link","a","b:c"]');
  });
});

describe("shared context binding reconciliation", () => {
  it("[control:sc-restore-lineage-gate] holds known rollback and lineage breaks until explicit recovery", () => {
    const bound = (overrides: object = {}) =>
      ({
        kind: "bound",
        binding: parseBindingView({
          accountId: "account-a",
          environmentId: "env-a",
          enabled: true,
          epoch: 1,
          head: 8,
          bindingId: "binding-a",
          headChangeId: "change-8",
          ...overrides,
        }),
      }) satisfies Parameters<typeof observeBinding>[1];
    const expected = [{ kind: "held", accountId: "account-a", reason: "recovery-hold" }];
    for (const observation of [
      bound({ epoch: 2 }),
      bound({ head: 7 }),
      bound({ headChangeId: "restored-8" }),
    ]) {
      const held = observeBinding([currentPartition()], observation);
      expect(held).toEqual(expected);
      expect(deliveryGate(held[0] ?? null)).toEqual({ kind: "hold", reason: "recovery-hold" });
      expect(publishGate(held[0] ?? null)).toEqual({ kind: "hold", reason: "recovery-hold" });
      expect(observeBinding(held, bound())).toEqual(expected);
    }
    expect(observeBinding([currentPartition()], bound())).toEqual([
      {
        kind: "active",
        accountId: "account-a",
        epoch: 1,
        cursor: 8,
        mode: "reconciling",
        bindingId: "binding-a",
        lastChangeId: "change-8",
      },
    ]);
    expect(
      observeBinding(
        [currentPartition()],
        bound({ accountId: "account-b", bindingId: "binding-b" }),
      ),
    ).toEqual([
      { kind: "held", accountId: "account-a", reason: "account-switched" },
      {
        kind: "active",
        accountId: "account-b",
        epoch: null,
        cursor: null,
        mode: "snapshot-needed",
        bindingId: "binding-b",
        lastChangeId: null,
      },
    ]);
    expect(observeBinding([currentPartition()], bound({ bindingId: "new-grant" }))).toEqual([
      {
        kind: "active",
        accountId: "account-a",
        epoch: null,
        cursor: null,
        mode: "snapshot-needed",
        bindingId: "new-grant",
        lastChangeId: null,
      },
    ]);
    expect(observeBinding([currentPartition()], { kind: "local-unlink" })).toEqual([
      { kind: "held", accountId: "account-a", reason: "unlinked" },
    ]);
  });
});

describe("shared context recovery planning", () => {
  it("[control:sc-horizon-unknown-witness] requires a snapshot for an unknown positive cursor witness and holds recovery delivery", () => {
    const missingWitness = { ...currentPartition(), lastChangeId: null };
    expect(planSync(missingWitness)).toEqual({ kind: "snapshot" });
    expect(deliveryGate(missingWitness)).toEqual({ kind: "hold", reason: "snapshot-needed" });
    expect(publishGate(missingWitness)).toEqual({ kind: "hold", reason: "snapshot-needed" });
    const recovery = { kind: "held", accountId, reason: "recovery-hold" } satisfies PartitionState;
    expect(planSync(recovery)).toEqual({ kind: "snapshot" });
    expect(deliveryGate(recovery)).toEqual({ kind: "hold", reason: "recovery-hold" });
    expect(
      deliveryGate({ ...currentPartition(), cursor: parseAccountRevision(0), lastChangeId: null }),
    ).toEqual({ kind: "deliver", freshness: "current" });
  });
});
