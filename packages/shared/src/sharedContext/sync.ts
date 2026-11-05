import type {
  AccountId,
  AccountRevision,
  BindingView,
  EntityRef,
  HydratedEntity,
  SyncCursor,
  SyncEpoch,
} from "@cocode/contracts/sharedContext";

import { notImplemented } from "./sketchTodo.ts";

export type PartitionHoldReason =
  | "unlinked"
  | "account-switched"
  | "revoked"
  | "relink-required"
  | "recovery-hold";

export type PartitionMode = "snapshot-needed" | "reconciling" | "current" | "relay-unreachable";

export type PartitionState =
  | {
      readonly kind: "active";
      readonly accountId: AccountId;
      readonly epoch: SyncEpoch | null;
      readonly cursor: AccountRevision | null;
      readonly mode: PartitionMode;
    }
  | { readonly kind: "held"; readonly accountId: AccountId; readonly reason: PartitionHoldReason };

export type BindingObservation =
  | { readonly kind: "bound"; readonly binding: BindingView }
  | { readonly kind: "relay-unreachable" }
  | { readonly kind: "authority-lost"; readonly reason: "revoked" | "relink-required" }
  | { readonly kind: "recovery-hold" }
  | { readonly kind: "local-unlink" };

export const observeBinding = (
  _partitions: ReadonlyArray<PartitionState>,
  _observation: BindingObservation,
): ReadonlyArray<PartitionState> => notImplemented("observeBinding");

export type SyncPlan =
  | { readonly kind: "pull"; readonly cursor: SyncCursor }
  | { readonly kind: "snapshot" }
  | { readonly kind: "idle" };

export const planSync = (_partition: PartitionState): SyncPlan => notImplemented("planSync");

export const entityKey = (_ref: EntityRef): string => notImplemented("entityKey");

export interface CachedEntity {
  readonly key: string;
  readonly changedAt: AccountRevision;
  readonly entity: HydratedEntity;
}

export const mergeEntity = (
  _current: CachedEntity | undefined,
  _incoming: CachedEntity,
): CachedEntity => notImplemented("mergeEntity");

export type DeliveryGate =
  | { readonly kind: "deliver"; readonly freshness: "current" | "stale" }
  | {
      readonly kind: "hold";
      readonly reason: PartitionHoldReason | "reconciling" | "snapshot-needed" | "no-partition";
    };

export const deliveryGate = (_partition: PartitionState | null): DeliveryGate =>
  notImplemented("deliveryGate");

export type PublishGate =
  | { readonly kind: "publish"; readonly accountId: AccountId }
  | {
      readonly kind: "hold";
      readonly reason: PartitionHoldReason | "reconciling" | "relay-unreachable" | "no-partition";
    };

export const publishGate = (_partition: PartitionState | null): PublishGate =>
  notImplemented("publishGate");
