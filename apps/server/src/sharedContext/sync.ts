import type {
  AccountId,
  AccountRevision,
  BindingView,
  BindingId,
  ChangeId,
  EntityRef,
  HydratedEntity,
  SyncCursor,
  SyncEpoch,
} from "@cocode/contracts/sharedContext";
import type { PartitionHoldReason } from "@cocode/contracts/sharedContextRpc";

export type { PartitionHoldReason } from "@cocode/contracts/sharedContextRpc";

export type PartitionMode = "snapshot-needed" | "reconciling" | "current" | "relay-unreachable";

export type PartitionState =
  | {
      readonly kind: "active";
      readonly accountId: AccountId;
      readonly epoch: SyncEpoch | null;
      readonly cursor: AccountRevision | null;
      readonly mode: PartitionMode;
      readonly bindingId: BindingId;
      readonly lastChangeId: ChangeId | null;
    }
  | { readonly kind: "held"; readonly accountId: AccountId; readonly reason: PartitionHoldReason };

export type BindingObservation =
  | { readonly kind: "bound"; readonly binding: BindingView }
  | { readonly kind: "relay-unreachable" }
  | { readonly kind: "authority-lost"; readonly reason: "revoked" | "relink-required" }
  | { readonly kind: "recovery-hold" }
  | { readonly kind: "local-unlink" };

export const observeBinding = (
  partitions: ReadonlyArray<PartitionState>,
  observation: BindingObservation,
): ReadonlyArray<PartitionState> => {
  switch (observation.kind) {
    case "relay-unreachable":
      return partitions.map((partition) =>
        partition.kind === "active" && partition.mode === "current"
          ? { ...partition, mode: "relay-unreachable" }
          : partition,
      );
    case "authority-lost":
      return partitions.map((partition) =>
        partition.kind === "active"
          ? { kind: "held", accountId: partition.accountId, reason: observation.reason }
          : partition,
      );
    case "recovery-hold":
    case "local-unlink":
      return partitions.map((partition) =>
        partition.kind === "active"
          ? {
              kind: "held",
              accountId: partition.accountId,
              reason: observation.kind === "local-unlink" ? "unlinked" : "recovery-hold",
            }
          : partition,
      );
    case "bound": {
      const binding = observation.binding;
      const old = partitions.find((partition) => partition.accountId === binding.accountId);
      const others = partitions
        .filter((partition) => partition.accountId !== binding.accountId)
        .map((partition): PartitionState =>
          partition.kind === "active"
            ? { kind: "held", accountId: partition.accountId, reason: "account-switched" }
            : partition,
        );
      let next: PartitionState;
      if (old?.kind === "held" && old.reason === "recovery-hold") {
        next = old;
      } else if (!binding.enabled) {
        next = { kind: "held", accountId: binding.accountId, reason: "revoked" };
      } else if (old?.kind !== "active" || old.bindingId !== binding.bindingId) {
        next = {
          kind: "active",
          accountId: binding.accountId,
          bindingId: binding.bindingId,
          epoch: null,
          cursor: null,
          lastChangeId: null,
          mode: "snapshot-needed",
        };
      } else if (
        (old.epoch !== null && old.epoch !== binding.epoch) ||
        (old.cursor !== null && old.cursor > binding.head) ||
        (old.cursor === binding.head &&
          old.lastChangeId !== null &&
          old.lastChangeId !== binding.headChangeId)
      ) {
        next = { kind: "held", accountId: binding.accountId, reason: "recovery-hold" };
      } else if (
        (old.mode === "current" || old.mode === "relay-unreachable") &&
        old.epoch === binding.epoch &&
        old.cursor === binding.head &&
        old.lastChangeId === binding.headChangeId
      ) {
        next = { ...old, mode: "current" };
      } else {
        next = { ...old, mode: old.mode === "snapshot-needed" ? "snapshot-needed" : "reconciling" };
      }
      return [...others, next];
    }
    default: {
      const unhandled: never = observation;
      return unhandled;
    }
  }
};

export type SyncPlan =
  | { readonly kind: "pull"; readonly cursor: SyncCursor }
  | { readonly kind: "snapshot" }
  | { readonly kind: "idle" };

export const planSync = (partition: PartitionState): SyncPlan => {
  if (partition.kind === "held")
    return { kind: partition.reason === "recovery-hold" ? "snapshot" : "idle" };
  if (partition.mode === "relay-unreachable") return { kind: "idle" };
  if (
    partition.mode === "snapshot-needed" ||
    partition.epoch === null ||
    partition.cursor === null ||
    (partition.cursor > 0 && partition.lastChangeId === null)
  ) {
    return { kind: "snapshot" };
  }
  if (partition.mode === "current") return { kind: "idle" };
  return {
    kind: "pull",
    cursor: {
      epoch: partition.epoch,
      revision: partition.cursor,
      changeId: partition.lastChangeId,
    },
  };
};

export const appliedCursor = (partition: PartitionState | undefined): SyncCursor | null =>
  partition?.kind === "active" && partition.epoch !== null && partition.cursor !== null
    ? { epoch: partition.epoch, revision: partition.cursor, changeId: partition.lastChangeId }
    : null;

export interface ProbeCadence {
  readonly dueAtMs: number;
  readonly quietProbes: number;
}

const PROBE_MIN_MS = 5_000;
const PROBE_MAX_MS = 300_000;
const PROBE_JITTER = 0.2;

export const nextProbe = (
  cadence: ProbeCadence,
  outcome: "changed" | "quiet",
  nowMs: number,
  jitter: number,
): ProbeCadence => {
  const quietProbes = outcome === "changed" ? 0 : cadence.quietProbes + 1;
  const delayMs = Math.min(PROBE_MAX_MS, PROBE_MIN_MS * 2 ** quietProbes);
  return { dueAtMs: nowMs + delayMs * (1 + PROBE_JITTER * jitter), quietProbes };
};

export const wakeProbe = (nowMs: number): ProbeCadence => ({ dueAtMs: nowMs, quietProbes: 0 });

export const entityKey = (ref: EntityRef): string => {
  switch (ref._tag) {
    case "record":
      return JSON.stringify([ref._tag, ref.recordId]);
    case "source":
      return JSON.stringify([ref._tag, ref.sourceUnitId]);
    case "shared-project":
      return JSON.stringify([ref._tag, ref.sharedProjectId]);
    case "link":
      return JSON.stringify([ref._tag, ref.environmentId, ref.localProjectId]);
    case "controls":
      return JSON.stringify([ref._tag]);
    case "suppression":
      return JSON.stringify([ref._tag, ref.suppressionId]);
    case "deletion":
      return JSON.stringify([ref._tag, ref.deletionId]);
    case "run":
      return JSON.stringify([ref._tag, ref.runId]);
    case "import-grant":
      return JSON.stringify([ref._tag, ref.importGrantId]);
    case "control-request":
      return JSON.stringify([ref._tag, ref.requestId]);
    default: {
      const unhandled: never = ref;
      return unhandled;
    }
  }
};

export interface CachedEntity {
  readonly key: string;
  readonly changedAt: AccountRevision;
  readonly entity: HydratedEntity;
}

export const mergeEntity = (
  current: CachedEntity | undefined,
  incoming: CachedEntity,
): CachedEntity => {
  if (current === undefined) return incoming;
  if (current.key !== incoming.key)
    throw new Error("Cannot merge different shared context entities");
  if (incoming.changedAt > current.changedAt) return incoming;
  if (incoming.changedAt < current.changedAt) return current;
  return incoming.entity._tag === "tombstone" ? incoming : current;
};

export type DeliveryGate =
  | { readonly kind: "deliver"; readonly freshness: "current" | "stale" }
  | {
      readonly kind: "hold";
      readonly reason: PartitionHoldReason | "reconciling" | "snapshot-needed" | "no-partition";
    };

export const deliveryGate = (partition: PartitionState | null): DeliveryGate => {
  if (partition === null) return { kind: "hold", reason: "no-partition" };
  if (partition.kind === "held") return { kind: "hold", reason: partition.reason };
  if (
    partition.mode === "snapshot-needed" ||
    partition.epoch === null ||
    partition.cursor === null ||
    (partition.cursor > 0 && partition.lastChangeId === null)
  ) {
    return { kind: "hold", reason: "snapshot-needed" };
  }
  if (partition.mode === "reconciling") return { kind: "hold", reason: "reconciling" };
  return { kind: "deliver", freshness: partition.mode === "current" ? "current" : "stale" };
};

export type PublishGate =
  | { readonly kind: "publish"; readonly accountId: AccountId }
  | {
      readonly kind: "hold";
      readonly reason:
        | PartitionHoldReason
        | "reconciling"
        | "snapshot-needed"
        | "relay-unreachable"
        | "no-partition";
    };

export const publishGate = (partition: PartitionState | null): PublishGate => {
  const delivery = deliveryGate(partition);
  if (delivery.kind === "hold") return delivery;
  if (delivery.freshness === "stale") return { kind: "hold", reason: "relay-unreachable" };
  if (partition === null) return { kind: "hold", reason: "no-partition" };
  return { kind: "publish", accountId: partition.accountId };
};
