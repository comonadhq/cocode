import * as Effect from "effect/Effect";
import * as Function from "effect/Function";
import * as Context from "effect/Context";
import * as Clock from "effect/Clock";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Random from "effect/Random";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";
import * as Digest from "effect/crypto/Digest";
import * as Hex from "effect/encoding/Hex";
import * as Base64 from "effect/encoding/Base64";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { acceptsThreadCapturedUnit } from "@cocode/shared/sharedContext/capture";
import { verifyImportManifest } from "@cocode/shared/sharedContext/importArtifacts";
import { DAY_DREAM_BOUNDS } from "@cocode/shared/sharedContext/routine";
import { stableStringify } from "@cocode/shared/relaySigning";
import type * as SqlClient from "effect/sql/SqlClient";
import { type EnvironmentId, TurnItemId } from "@cocode/contracts/baseSchemas";
import { OrchestrationV2DomainEventJson } from "@cocode/contracts/orchestrationV2";
import { ProviderDriverKind } from "@cocode/contracts/providerInstance";
import {
  BindingId,
  SourceUnitManifest,
  IdempotencyKey,
  type InputOutcome,
  PublicationEnvelope,
  type PublicationReceipt,
  type PublicationRejection,
  type EnvironmentBatch,
  type ItemResult,
  THREAD_CAPTURE_RECENT_REENABLES_LIMIT,
  THREAD_CAPTURE_REENABLES_MAX_BYTES,
} from "@cocode/contracts/sharedContext";
import type {
  AccountRevision,
  DayDreamRunId,
  AccountId,
  EntityRef,
  HydratedEntity,
  SyncCursor,
  SyncEpoch,
  SnapshotRequest,
  SnapshotPage,
  BindingView,
  ClaimResult,
  DayDreamRun,
  SharedProjectId,
  ThreadCapturePolicy,
} from "@cocode/contracts/sharedContext";
import {
  appliedCursor,
  entityKey,
  nextProbe,
  observeBinding,
  planSync,
  wakeProbe,
  type CachedEntity,
  type PartitionHoldReason,
  type PartitionState,
  type ProbeCadence,
} from "./sync.ts";

import * as EventStore from "../orchestration-v2/EventStore.ts";
import * as DistillRunner from "./DistillRunner.ts";
import { SharedContextStoreError } from "./SharedContextTypes.ts";
import * as SharedContextRelayClient from "./SharedContextRelayClient.ts";
import * as SharedContextStore from "./SharedContextStore.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import {
  committedSegmentKind,
  committedSegmentsFor,
  readCaptureHeader,
  readInterruptedPendingCaptures,
} from "./SharedContextCapturePolicy.ts";
import { capture } from "./SharedContextCapture.ts";
import * as RoutineStore from "./SharedContextRoutineStore.ts";
import type { CacheSnapshot } from "./brief.ts";

export type CaptureStep =
  | { readonly kind: "captured"; readonly throughSequence: number; readonly units: number }
  | { readonly kind: "idle" };

export type SyncStep =
  | { readonly kind: "applied"; readonly through: AccountRevision; readonly caughtUp: boolean }
  | { readonly kind: "snapshot-page"; readonly refs: number; readonly done: boolean }
  | {
      readonly kind: "held";
      readonly reason: PartitionHoldReason | "no-partition" | "snapshot-page-limit";
    }
  | {
      readonly kind: "relay-failed";
      readonly failure: Exclude<SharedContextRelayClient.RelayCallFailure, "relay-unreachable">;
    }
  | { readonly kind: "relay-unreachable" }
  | { readonly kind: "idle" };

const appliedChanges = (step: SyncStep): boolean =>
  step.kind === "applied" || step.kind === "snapshot-page";

export type UploadStep =
  | { readonly kind: "published"; readonly items: number }
  | { readonly kind: "held"; readonly reason: string }
  | { readonly kind: "behind" }
  | { readonly kind: "idle" };

export type RoutineStep =
  | { readonly kind: "published"; readonly runId: DayDreamRunId }
  | { readonly kind: "failed"; readonly runId: DayDreamRunId }
  | { readonly kind: "fenced"; readonly runId: DayDreamRunId }
  | { readonly kind: "ineligible"; readonly reason: string }
  | { readonly kind: "idle" };

class ReconciliationGate extends Context.Service<ReconciliationGate, Semaphore.Semaphore>()(
  "cocode/sharedContext/SharedContextWorkers/ReconciliationGate",
) {}

export const PROBE_MIN_MS = 5_000;
const PROBE_MAX_MS = 300_000;
const RENEW_RETRY_BASE_MS = 5_000;

export interface LastSyncProbe {
  readonly atMs: number;
  readonly stamp: SharedContextRelayClient.RelayConnectionStamp;
  readonly accountId: AccountId;
  readonly bindingId: BindingId;
  readonly epoch: SyncEpoch;
}

interface SyncCadenceState {
  readonly probe: ProbeCadence;
  readonly stamp: SharedContextRelayClient.RelayConnectionStamp | null;
  readonly lastProbe: LastSyncProbe | null;
}

class SyncCadence extends Context.Service<SyncCadence, Ref.Ref<SyncCadenceState>>()(
  "cocode/sharedContext/SharedContextWorkers/SyncCadence",
) {}

export const lastSyncProbe: Effect.Effect<LastSyncProbe | null, never, SyncCadence> =
  Effect.flatMap(SyncCadence, (cadence) =>
    Ref.get(cadence).pipe(Effect.map((state) => state.lastProbe)),
  );

export type RetryWork = "upload" | "publication" | "claim" | "body-backfill";

export interface RetryGateKey {
  readonly work: RetryWork;
  readonly connectionStamp: string;
  readonly accountId: AccountId | null;
}

export interface RetryGate {
  readonly askAfterMs: number;
  readonly failures: number;
  readonly reason: string;
}

interface RetryGatesState {
  readonly gates: ReadonlyMap<string, RetryGate>;
  readonly activeBinding: {
    readonly connectionStamp: string;
    readonly accountId: AccountId;
    readonly bindingId: BindingId;
  } | null;
  readonly bindingSeq: number;
}

class RetryGates extends Context.Service<RetryGates, Ref.Ref<RetryGatesState>>()(
  "cocode/sharedContext/SharedContextWorkers/RetryGates",
) {}

export const layerReconciliation = Layer.mergeAll(
  Layer.effect(ReconciliationGate, Semaphore.make(1)),
  Layer.effect(
    SyncCadence,
    Ref.make<SyncCadenceState>({
      probe: { dueAtMs: 0, quietProbes: 0 },
      stamp: null,
      lastProbe: null,
    }),
  ),
  Layer.effect(
    RetryGates,
    Ref.make<RetryGatesState>({ gates: new Map(), activeBinding: null, bindingSeq: 0 }),
  ),
);

interface ClaimGate {
  readonly askAfterMs: number;
  readonly routineChangedAt: AccountRevision;
  readonly observed: string;
  readonly connectionStamp: string;
  readonly bindingId: BindingId;
  readonly readiness: string;
  readonly failures: number;
}

class ClaimGates extends Context.Service<ClaimGates, Ref.Ref<ReadonlyMap<AccountId, ClaimGate>>>()(
  "cocode/sharedContext/SharedContextWorkers/ClaimGates",
) {}

export const layerClaimGates = Layer.effect(
  ClaimGates,
  Ref.make<ReadonlyMap<AccountId, ClaimGate>>(new Map()),
);

export const CLAIM_RECHECK_MS = 15 * 60_000;
export const CLAIM_RETRY_BASE_MS = 60_000;
const CLAIM_RETRY_MAX_MS = 60 * 60_000;

const probeRetryDelayMs = (failures: number): number =>
  Math.min(PROBE_MAX_MS, PROBE_MIN_MS * 2 ** (failures - 1));

const claimRetryDelayMs = (failures: number): number =>
  Math.min(CLAIM_RETRY_MAX_MS, CLAIM_RETRY_BASE_MS * 2 ** (failures - 1));

const retryGateKey = (key: RetryGateKey): string =>
  JSON.stringify([key.work, key.connectionStamp, key.accountId ?? "pre-binding"]);

const retryBindingSeq = Effect.flatMap(RetryGates, (gates) =>
  Ref.get(gates).pipe(Effect.map((state) => state.bindingSeq)),
);

const noteBindingDiscovered = Effect.fn("SharedContextWorkers.noteBindingDiscovered")(
  function* (input: {
    readonly connectionStamp: string;
    readonly accountId: AccountId;
    readonly bindingId: BindingId;
  }) {
    yield* Ref.update(yield* RetryGates, (state) => {
      const unchanged =
        state.activeBinding !== null &&
        state.activeBinding.connectionStamp === input.connectionStamp &&
        state.activeBinding.accountId === input.accountId &&
        state.activeBinding.bindingId === input.bindingId;
      const nextGates = new Map(state.gates);
      for (const work of ["upload", "publication", "claim", "body-backfill"] as const) {
        nextGates.delete(
          retryGateKey({ work, connectionStamp: input.connectionStamp, accountId: null }),
        );
      }
      if (unchanged) return { ...state, gates: nextGates };
      return {
        gates: nextGates,
        activeBinding: input,
        bindingSeq: state.bindingSeq + 1,
      };
    });
  },
);

const waitingRetry = Effect.fn("SharedContextWorkers.waitingRetry")(function* (key: RetryGateKey) {
  const retry = (yield* Ref.get(yield* RetryGates)).gates.get(retryGateKey(key));
  return retry !== undefined && (yield* Clock.currentTimeMillis) < retry.askAfterMs
    ? retry
    : undefined;
});

const holdRetry = Effect.fn("SharedContextWorkers.holdRetry")(function* (
  key: RetryGateKey,
  reason: string,
  schedule: "probe" | "claim",
  expectedBindingSeq?: number,
) {
  const nowMs = yield* Clock.currentTimeMillis;
  yield* Ref.update(yield* RetryGates, (state) => {
    if (expectedBindingSeq !== undefined && state.bindingSeq !== expectedBindingSeq) return state;
    const encoded = retryGateKey(key);
    const failures = (state.gates.get(encoded)?.failures ?? 0) + 1;
    const delayMs =
      schedule === "probe" ? probeRetryDelayMs(failures) : claimRetryDelayMs(failures);
    const nextGates = new Map(state.gates);
    nextGates.set(encoded, { askAfterMs: nowMs + delayMs, failures, reason });
    return { ...state, gates: nextGates };
  });
});

const clearRetry = Effect.fn("SharedContextWorkers.clearRetry")(function* (
  key: RetryGateKey,
  onlyReason?: string,
) {
  yield* Ref.update(yield* RetryGates, (state) => {
    const encoded = retryGateKey(key);
    const existing = state.gates.get(encoded);
    if (existing === undefined || (onlyReason !== undefined && existing.reason !== onlyReason))
      return state;
    const nextGates = new Map(state.gates);
    nextGates.delete(encoded);
    return { ...state, gates: nextGates };
  });
});

const setLastProbe = Effect.fn("SharedContextWorkers.setLastProbe")(function* (
  lastProbe: LastSyncProbe | null,
) {
  yield* Ref.update(yield* SyncCadence, (state) => ({ ...state, lastProbe }));
});

const moveProbe = Effect.fn("SharedContextWorkers.moveProbe")(function* (
  outcome: "changed" | "quiet",
) {
  const nowMs = yield* Clock.currentTimeMillis;
  const jitter = (yield* Random.next) * 2 - 1;
  yield* Ref.update(yield* SyncCadence, (state) => ({
    ...state,
    probe: nextProbe(state.probe, outcome, nowMs, jitter),
  }));
});

const nextClaimAskMs = (
  claim: Exclude<ClaimResult, { readonly _tag: "claimed" }>,
  nowMs: number,
  runsWait: boolean,
): number => {
  switch (claim._tag) {
    case "held-by-other":
      return nowMs + CLAIM_RETRY_BASE_MS;
    case "nothing-due": {
      const recheckMs = nowMs + CLAIM_RECHECK_MS;
      if (claim.nextDueAt === undefined) return recheckMs;
      const dueMs = Date.parse(claim.nextDueAt);
      return runsWait ? Math.min(dueMs, recheckMs) : dueMs;
    }
    case "ineligible":
      return nowMs + CLAIM_RECHECK_MS;
    default: {
      const unhandled: never = claim;
      return unhandled;
    }
  }
};

const localLeaseDeadlineMs = (
  leaseExpiresAt: string,
  relayNow: string | undefined,
  callStartedAtMs: number,
): number => {
  const parsedLeaseMs = Date.parse(leaseExpiresAt);
  if (!Number.isFinite(parsedLeaseMs)) return callStartedAtMs + DAY_DREAM_BOUNDS.timeoutMs;
  if (relayNow !== undefined) {
    const parsedRelayNowMs = Date.parse(relayNow);
    if (Number.isFinite(parsedRelayNowMs)) {
      return callStartedAtMs + Math.max(0, parsedLeaseMs - parsedRelayNowMs);
    }
  }
  // Pre-S1 relays omit relayNow; keep shorter same-clock leases while falling back to a conservative relative budget under clock skew.
  const rawRemainingMs = parsedLeaseMs - callStartedAtMs;
  return rawRemainingMs > 0 && rawRemainingMs <= DAY_DREAM_BOUNDS.timeoutMs
    ? callStartedAtMs + rawRemainingMs
    : callStartedAtMs + DAY_DREAM_BOUNDS.timeoutMs;
};

const waitingRuns = (input: {
  readonly runs: ReadonlyArray<DayDreamRun>;
  readonly environmentId: EnvironmentId;
  readonly nowMs: number;
}): ReadonlyArray<DayDreamRun> =>
  input.runs.filter((run) => {
    switch (run.state._tag) {
      case "pending":
        return true;
      case "claimed":
        return (
          run.state.environmentId === input.environmentId ||
          Date.parse(run.state.leaseExpiresAt) <= input.nowMs
        );
      case "published":
      case "cancelled":
        return false;
      default: {
        const unhandled: never = run.state;
        return unhandled;
      }
    }
  });

const observedForClaim = (
  waiting: ReadonlyArray<DayDreamRun>,
  linked: ReadonlyArray<SharedProjectId>,
) =>
  stableStringify({
    runs: waiting.map((run) => [run.runId, run.state, run.joinedRequests]),
    linked,
  });

const claimMayBeDue = (input: {
  readonly gate: ClaimGate | undefined;
  readonly waiting: ReadonlyArray<DayDreamRun>;
  readonly observed: string;
  readonly routineChangedAt: AccountRevision;
  readonly connectionStamp: string;
  readonly bindingId: BindingId;
  readonly readiness: string;
  readonly nowMs: number;
}): boolean =>
  input.gate === undefined ||
  input.gate.bindingId !== input.bindingId ||
  input.gate.readiness !== input.readiness ||
  (input.gate.failures > 0 && input.gate.connectionStamp !== input.connectionStamp) ||
  input.gate.routineChangedAt !== input.routineChangedAt ||
  input.nowMs >= input.gate.askAfterMs ||
  (input.waiting.length > 0 && input.observed !== input.gate.observed);

const encodeDomainEvent = Schema.encodeEffect(
  Schema.fromJsonString(OrchestrationV2DomainEventJson),
);

export const captureOnce: Effect.Effect<
  CaptureStep,
  SharedContextStoreError | EventStore.EventStoreV2Error,
  | SharedContextStore.SharedContextStore
  | EventStore.EventStoreV2
  | SqlClient.SqlClient
  | ServerEnvironment.ServerEnvironmentIdentity
  | Digest.Digest
  | ReconciliationGate
> = Effect.gen(function* () {
  const store = yield* SharedContextStore.SharedContextStore;
  const eventStore = yield* EventStore.EventStoreV2;
  const afterSequence = yield* store.captureCursor;
  const interrupted = yield* readInterruptedPendingCaptures(64);
  const committed = yield* eventStore.read({ afterSequence, limit: 64 }).pipe(Stream.runCollect);
  const last = committed.at(-1);
  if (interrupted.length === 0 && last === undefined) return { kind: "idle" } as const;
  let units = 0;
  for (const pending of interrupted) {
    const turnItemId = pending.logicalKey.startsWith("turn-item:")
      ? TurnItemId.make(pending.logicalKey.slice("turn-item:".length))
      : undefined;
    const segmentKind =
      pending.header.segmentKind ?? committedSegmentKind(pending.header.sourceClass);
    const result = yield* capture({
      projectId: pending.header.projectId,
      threadId: pending.header.threadId,
      driver: pending.driver,
      sourceKey: `${pending.logicalKey}:interrupted`,
      sourceClass: pending.header.sourceClass,
      text: pending.eventJson,
      ...(pending.header.maskedSegments !== undefined
        ? { maskedSegments: pending.header.maskedSegments }
        : {
            segments: committedSegmentsFor(segmentKind, pending.eventJson),
            ...(pending.preMasked === undefined ? {} : { preMasked: pending.preMasked }),
          }),
      ordinal: pending.lastSequence,
      header: pending.header,
      ...(turnItemId === undefined ? {} : { turnItemId }),
      settlePending: { logicalKey: pending.logicalKey },
    });
    if (result.kind === "captured") units += result.units;
  }
  for (const stored of committed) {
    const header = yield* readCaptureHeader(stored.sequence);
    if (header === null) {
      yield* store.commitCapture({ throughSequence: stored.sequence, units: [], gaps: [] });
      continue;
    }
    const turnItemId =
      stored.event.type === "turn-item.updated" ? stored.event.payload.id : undefined;
    if (
      turnItemId !== undefined &&
      (yield* store.hasNativeCapture({
        accountId: header.stamp.accountId,
        threadId: header.threadId,
        turnItemId,
      }))
    ) {
      yield* store.commitCapture({ throughSequence: stored.sequence, units: [], gaps: [] });
      continue;
    }
    const text = yield* encodeDomainEvent(stored.event);
    const segmentKind = header.segmentKind ?? committedSegmentKind(header.sourceClass);
    const result = yield* capture({
      projectId: header.projectId,
      threadId: header.threadId,
      driver: stored.event.driver ?? ProviderDriverKind.make("cocode"),
      sourceKey: stored.event.id,
      sourceClass: header.sourceClass,
      text,
      ...(header.maskedSegments !== undefined
        ? { maskedSegments: header.maskedSegments }
        : { segments: committedSegmentsFor(segmentKind, text) }),
      ordinal: stored.sequence,
      header,
      ...(turnItemId === undefined ? {} : { turnItemId }),
      throughSequence: stored.sequence,
    });
    if (result.kind === "captured") units += result.units;
  }
  return { kind: "captured", throughSequence: last?.sequence ?? afterSequence, units } as const;
}).pipe(
  (program) => Effect.flatMap(ReconciliationGate, (gate) => gate.withPermit(program)),
  Effect.mapError((cause) => new SharedContextStoreError({ operation: "captureOnce", cause })),
  Effect.withSpan("SharedContextWorkers.captureOnce"),
);

const hydratedRef = (value: HydratedEntity): EntityRef => {
  switch (value._tag) {
    case "record":
      return { _tag: "record", recordId: value.record.recordId };
    case "source":
      return { _tag: "source", sourceUnitId: value.manifest.sourceUnitId };
    case "shared-project":
      return { _tag: "shared-project", sharedProjectId: value.project.sharedProjectId };
    case "link":
      return {
        _tag: "link",
        environmentId: value.link.environmentId,
        localProjectId: value.link.localProjectId,
      };
    case "controls":
      return { _tag: "controls" };
    case "suppression":
      return { _tag: "suppression", suppressionId: value.suppression.suppressionId };
    case "deletion":
      return { _tag: "deletion", deletionId: value.deletion.deletionId };
    case "run":
      return { _tag: "run", runId: value.run.runId };
    case "import-grant":
      return { _tag: "import-grant", importGrantId: value.grant.importGrantId };
    case "control-request":
      return { _tag: "control-request", requestId: value.request.requestId };
    case "tombstone":
      return value.ref;
    default: {
      const unhandled: never = value;
      return unhandled;
    }
  }
};
const applyRelayFailure = Effect.fn("SharedContextWorkers.recordRelayFailure")(function* (
  failure: SharedContextRelayClient.RelayCallFailure,
  accountId?: AccountId,
  expectedBindingId?: BindingId,
) {
  const store = yield* SharedContextStore.SharedContextStore;
  const partitions = yield* store.readPartitions;
  const next = partitions.map((partition): PartitionState => {
    if (
      partition.kind === "held" ||
      (accountId !== undefined && partition.accountId !== accountId) ||
      (expectedBindingId !== undefined && partition.bindingId !== expectedBindingId)
    )
      return partition;
    switch (failure) {
      case "relay-unreachable":
        return partition.mode === "current"
          ? { ...partition, mode: "relay-unreachable" }
          : partition;
      case "authority-revoked":
        return { kind: "held", accountId: partition.accountId, reason: "revoked" };
      case "relink-required":
        return { kind: "held", accountId: partition.accountId, reason: "relink-required" };
      case "recovery-hold":
        return { kind: "held", accountId: partition.accountId, reason: "recovery-hold" };
      case "connection-changed":
        return { kind: "held", accountId: partition.accountId, reason: "account-switched" };
      case "not-enabled":
      case "snapshot-changed":
        return { ...partition, mode: "snapshot-needed" };
      case "protocol-error":
      case "policy":
      case "capacity":
      case "integrity":
        return { ...partition, mode: "reconciling" };
      default: {
        const unhandled: never = failure;
        return unhandled;
      }
    }
  });
  yield* store.writePartitions(next);
});
export const recordRelayFailure = Function.flow(applyRelayFailure, (program) =>
  Effect.flatMap(ReconciliationGate, (gate) => gate.withPermit(program)),
);
const encodeUploadIdentity = Schema.encodeEffect(
  Schema.fromJsonString(
    Schema.Struct({ bindingId: BindingId, items: Schema.Array(SourceUnitManifest) }),
  ),
);
const decodeUploadKey = Schema.decodeEffect(IdempotencyKey);

export const syncOnce: Effect.Effect<
  SyncStep,
  SharedContextStoreError,
  | SharedContextStore.SharedContextStore
  | SharedContextRelayClient.SharedContextRelayClient
  | ReconciliationGate
  | SyncCadence
  | RetryGates
> = Effect.gen(function* () {
  const store = yield* SharedContextStore.SharedContextStore;
  const relay = yield* SharedContextRelayClient.SharedContextRelayClient;
  let accountId: AccountId | undefined;
  let discoveredBindingId: BindingId | undefined;
  let startedPartition: Extract<PartitionState, { readonly kind: "active" }> | undefined;
  const program = Effect.gen(function* () {
    const stamp = yield* relay.connection;
    if (stamp === null) {
      yield* setLastProbe(null);
      yield* store.writePartitions(
        observeBinding(yield* store.readPartitions, { kind: "local-unlink" }),
      );
      return { kind: "idle" } satisfies SyncStep;
    }
    const beforePartitions = yield* store.readPartitions;
    startedPartition = beforePartitions.find((state) => state.kind === "active");
    const wasUnreachable = startedPartition?.mode === "relay-unreachable";
    const binding = yield* relay.binding(appliedCursor(startedPartition));
    if ((yield* relay.connection) !== stamp)
      return yield* new SharedContextRelayClient.SharedContextRelayCallError({
        operation: "syncOnce",
        failure: "connection-changed",
      });
    const activeAfterBinding = (yield* store.readPartitions).find(
      (state) => state.kind === "active",
    );
    if (
      startedPartition !== undefined &&
      activeAfterBinding !== undefined &&
      (activeAfterBinding.accountId !== startedPartition.accountId ||
        activeAfterBinding.bindingId !== startedPartition.bindingId)
    )
      return yield* new SharedContextRelayClient.SharedContextRelayCallError({
        operation: "syncOnce",
        failure: "connection-changed",
      });
    accountId = binding.accountId;
    discoveredBindingId = binding.bindingId;
    const beforeBinding = (yield* store.readPartitions).find(
      (state) => state.accountId === binding.accountId,
    );
    yield* store.writePartitions(
      observeBinding(yield* store.readPartitions, { kind: "bound", binding }),
    );
    const partition = (yield* store.readPartitions).find(
      (state) => state.accountId === binding.accountId,
    );
    // Hold a fresh rollback for callers; recover an existing hold only when a full snapshot verifies.
    const recoveringFromHold =
      binding.enabled &&
      beforeBinding?.kind === "held" &&
      beforeBinding.reason === "recovery-hold" &&
      partition?.kind === "held" &&
      partition.reason === "recovery-hold";
    if (binding.enabled && partition?.kind === "active") {
      yield* store.recordObservedHead({
        accountId: binding.accountId,
        observed: { bindingId: binding.bindingId, epoch: binding.epoch, head: binding.head },
      });
      yield* noteBindingDiscovered({
        connectionStamp: stamp,
        accountId: binding.accountId,
        bindingId: binding.bindingId,
      });
    }
    if (partition === undefined || (partition.kind === "held" && !recoveringFromHold)) {
      yield* setLastProbe(null);
      return { kind: "held", reason: partition?.reason ?? "no-partition" } satisfies SyncStep;
    }
    const clearUploadGatesAfterSync = Effect.gen(function* () {
      const uploadKey: RetryGateKey = {
        work: "upload",
        connectionStamp: stamp,
        accountId: binding.accountId,
      };
      yield* clearRetry(uploadKey, "relay-unreachable");
      yield* clearRetry(uploadKey, "policy");
    });
    const markCurrentProbe = Effect.gen(function* () {
      yield* setLastProbe({
        atMs: yield* Clock.currentTimeMillis,
        stamp,
        accountId: binding.accountId,
        bindingId: binding.bindingId,
        epoch: binding.epoch,
      });
      if (wasUnreachable) {
        yield* clearRetry(
          { work: "upload", connectionStamp: stamp, accountId: binding.accountId },
          "relay-unreachable",
        );
        yield* clearRetry(
          { work: "publication", connectionStamp: stamp, accountId: binding.accountId },
          "relay-unreachable",
        );
      }
    });
    const plan = planSync(partition);
    if (plan.kind === "idle") {
      if (partition.kind === "active" && partition.mode === "current") yield* markCurrentProbe;
      else yield* setLastProbe(null);
      return { kind: "idle" } satisfies SyncStep;
    }
    const hydrate = Effect.fn("SharedContextWorkers.syncHydrate")(function* (
      refs: ReadonlyArray<EntityRef>,
      position: SyncCursor,
    ) {
      const result: CachedEntity[] = [];
      for (let offset = 0; offset < refs.length; offset += 100) {
        const selected = refs.slice(offset, offset + 100);
        const page = yield* relay.hydrate({ refs: selected, sourceBodies: "bounded" }, stamp);
        if (
          page.epoch !== position.epoch ||
          page.revision !== position.revision ||
          page.changeId !== position.changeId
        )
          return yield* new SharedContextRelayClient.SharedContextRelayCallError({
            operation: "syncOnce",
            failure: "snapshot-changed",
          });
        const expected = new Set(selected.map(entityKey));
        for (const entry of page.entities) {
          const key = entityKey(hydratedRef(entry.entity));
          if (!expected.delete(key) || entry.changedAt > position.revision)
            return yield* new SharedContextRelayClient.SharedContextRelayCallError({
              operation: "syncOnce",
              failure: "protocol-error",
            });
          result.push({ key, changedAt: entry.changedAt, entity: entry.entity });
        }
        if (expected.size !== 0)
          return yield* new SharedContextRelayClient.SharedContextRelayCallError({
            operation: "syncOnce",
            failure: "protocol-error",
          });
      }
      return result;
    });
    if (plan.kind === "pull") {
      const pulled = yield* relay.pull({ cursor: plan.cursor, limit: 100 }, stamp);
      if (pulled._tag === "changes") {
        if (
          pulled.epoch !== binding.epoch ||
          pulled.through < plan.cursor.revision ||
          pulled.through > pulled.head
        )
          return yield* new SharedContextRelayClient.SharedContextRelayCallError({
            operation: "syncOnce",
            failure: "recovery-hold",
          });
        if (pulled.head > binding.head) {
          yield* store.recordObservedHead({
            accountId: binding.accountId,
            observed: { bindingId: binding.bindingId, epoch: pulled.epoch, head: pulled.head },
          });
        }
        const position = {
          epoch: pulled.epoch,
          revision: pulled.through,
          changeId: pulled.throughChangeId,
        };
        const refs = [
          ...new Map(pulled.entries.map((entry) => [entityKey(entry.ref), entry.ref])).values(),
        ];
        const ensureSameActivePartition = Effect.fn(
          "SharedContextWorkers.ensureSameActivePartition",
        )(function* (expectedEpoch: SyncEpoch | null) {
          if ((yield* relay.connection) !== stamp)
            return yield* new SharedContextRelayClient.SharedContextRelayCallError({
              operation: "syncOnce",
              failure: "connection-changed",
            });
          const current = (yield* store.readPartitions).find((state) => state.kind === "active");
          if (
            current === undefined ||
            current.accountId !== binding.accountId ||
            current.bindingId !== binding.bindingId ||
            (expectedEpoch !== null && current.epoch !== null && current.epoch !== expectedEpoch)
          )
            return yield* new SharedContextRelayClient.SharedContextRelayCallError({
              operation: "syncOnce",
              failure: "connection-changed",
            });
        });
        if (pulled.head > plan.cursor.revision) {
          yield* ensureSameActivePartition(plan.cursor.epoch);
          yield* store.applySyncPage({
            accountId: binding.accountId,
            bindingId: binding.bindingId,
            through: plan.cursor,
            entities: [],
            mode: "reconciling",
            replaceSnapshot: false,
          });
        }
        const entities = yield* hydrate(refs, position);
        const existingPolicies = yield* store.readThreadCapturePolicies(binding.accountId);
        if (
          losesKnownThreadCaptureFence({
            existingPolicies,
            incomingControls: extractControlsEntity(entities),
            recoveringFromHold: false,
          })
        )
          return yield* new SharedContextRelayClient.SharedContextRelayCallError({
            operation: "syncOnce",
            failure: "recovery-hold",
          });
        yield* ensureSameActivePartition(position.epoch);
        const caughtUp =
          pulled.through === pulled.head && pulled.throughChangeId === pulled.headChangeId;
        yield* store.applySyncPage({
          accountId: binding.accountId,
          bindingId: binding.bindingId,
          through: position,
          entities,
          mode: caughtUp ? "current" : "reconciling",
          replaceSnapshot: false,
        });
        if (caughtUp) yield* markCurrentProbe;
        else yield* setLastProbe(null);
        const step: SyncStep =
          pulled.through === plan.cursor.revision
            ? { kind: "idle" }
            : { kind: "applied", through: pulled.through, caughtUp };
        if (appliedChanges(step)) yield* clearUploadGatesAfterSync;
        return step;
      }
      if (pulled.reason === "epoch-changed")
        return yield* new SharedContextRelayClient.SharedContextRelayCallError({
          operation: "syncOnce",
          failure: "recovery-hold",
        });
      if (partition.kind === "active")
        yield* store.writePartitions([{ ...partition, mode: "snapshot-needed" }]);
    }
    let after: EntityRef | null = null;
    let position: SyncCursor | undefined;
    const refs = new Map<string, EntityRef>();
    for (let pageIndex = 0; pageIndex < 512; pageIndex += 1) {
      let request: SnapshotRequest;
      if (after === null) request = { after: null, limit: 100 };
      else {
        if (position === undefined)
          return yield* new SharedContextRelayClient.SharedContextRelayCallError({
            operation: "syncOnce",
            failure: "protocol-error",
          });
        request = { after, position, limit: 100 };
      }
      const page: SnapshotPage = yield* relay.snapshot(request, stamp);
      if (
        page.epoch !== binding.epoch ||
        (partition.kind === "active" &&
          partition.cursor !== null &&
          page.revision < partition.cursor)
      )
        return yield* new SharedContextRelayClient.SharedContextRelayCallError({
          operation: "syncOnce",
          failure: "recovery-hold",
        });
      if (position === undefined)
        position = { epoch: page.epoch, revision: page.revision, changeId: page.changeId };
      else if (
        position.epoch !== page.epoch ||
        position.revision !== page.revision ||
        position.changeId !== page.changeId
      )
        return yield* new SharedContextRelayClient.SharedContextRelayCallError({
          operation: "syncOnce",
          failure: "snapshot-changed",
        });
      for (const ref of page.refs) refs.set(entityKey(ref), ref);
      if (page.nextAfter === null) {
        const entities = yield* hydrate([...refs.values()], position);
        const incomingControls = extractControlsEntity(entities);
        if (incomingControls === undefined)
          return yield* new SharedContextRelayClient.SharedContextRelayCallError({
            operation: "syncOnce",
            failure: "protocol-error",
          });
        const existingPolicies = yield* store.readThreadCapturePolicies(binding.accountId);
        if (
          losesKnownThreadCaptureFence({
            existingPolicies,
            incomingControls,
            recoveringFromHold,
          })
        )
          return yield* new SharedContextRelayClient.SharedContextRelayCallError({
            operation: "syncOnce",
            failure: "recovery-hold",
          });
        if ((yield* relay.connection) !== stamp)
          return yield* new SharedContextRelayClient.SharedContextRelayCallError({
            operation: "syncOnce",
            failure: "connection-changed",
          });
        const storedPartitions = yield* store.readPartitions;
        if (recoveringFromHold) {
          const heldSnapshot = storedPartitions.find(
            (state) => state.accountId === binding.accountId,
          );
          if (
            heldSnapshot?.kind !== "held" ||
            heldSnapshot.reason !== "recovery-hold" ||
            storedPartitions.some((state) => state.kind === "active")
          )
            return yield* new SharedContextRelayClient.SharedContextRelayCallError({
              operation: "syncOnce",
              failure: "connection-changed",
            });
        } else {
          const activeSnapshot = storedPartitions.find((state) => state.kind === "active");
          if (
            activeSnapshot === undefined ||
            activeSnapshot.accountId !== binding.accountId ||
            activeSnapshot.bindingId !== binding.bindingId ||
            (activeSnapshot.epoch !== null && activeSnapshot.epoch !== position.epoch)
          )
            return yield* new SharedContextRelayClient.SharedContextRelayCallError({
              operation: "syncOnce",
              failure: "connection-changed",
            });
        }
        yield* store.applySyncPage({
          accountId: binding.accountId,
          bindingId: binding.bindingId,
          through: position,
          entities,
          mode: "current",
          replaceSnapshot: true,
          ...(recoveringFromHold ? { releaseRecoveryHold: true } : {}),
        });
        if (recoveringFromHold) {
          yield* store.recordObservedHead({
            accountId: binding.accountId,
            observed: { bindingId: binding.bindingId, epoch: binding.epoch, head: binding.head },
          });
          yield* noteBindingDiscovered({
            connectionStamp: stamp,
            accountId: binding.accountId,
            bindingId: binding.bindingId,
          });
        }
        yield* markCurrentProbe;
        yield* clearUploadGatesAfterSync;
        return { kind: "snapshot-page", refs: refs.size, done: true } satisfies SyncStep;
      }
      const last = page.refs.at(-1);
      if (
        last === undefined ||
        entityKey(last) !== entityKey(page.nextAfter) ||
        (after !== null && entityKey(after) === entityKey(page.nextAfter))
      )
        return yield* new SharedContextRelayClient.SharedContextRelayCallError({
          operation: "syncOnce",
          failure: "protocol-error",
        });
      after = page.nextAfter;
    }
    yield* setLastProbe(null);
    return { kind: "held", reason: "snapshot-page-limit" } satisfies SyncStep;
  });
  const step = yield* program.pipe(
    Effect.catchTags({
      SharedContextRelayCallError: Effect.fn("SharedContextWorkers.syncFailure")(function* (
        error: SharedContextRelayClient.SharedContextRelayCallError,
      ) {
        yield* setLastProbe(null);
        const targetAccountId = accountId ?? startedPartition?.accountId;
        const targetBindingId = discoveredBindingId ?? startedPartition?.bindingId;
        if (targetAccountId !== undefined)
          yield* applyRelayFailure(error.failure, targetAccountId, targetBindingId);
        return error.failure === "relay-unreachable"
          ? ({ kind: "relay-unreachable" } satisfies SyncStep)
          : ({ kind: "relay-failed", failure: error.failure } satisfies SyncStep);
      }),
    }),
  );
  if (appliedChanges(step)) yield* moveProbe("changed");
  return step;
}).pipe(
  (program) => Effect.flatMap(ReconciliationGate, (gate) => gate.withPermit(program)),
  Effect.withSpan("SharedContextWorkers.syncOnce"),
);

const utf8Encoder = new TextEncoder();

const reenableWireBytes = (policy: ThreadCapturePolicy): number =>
  utf8Encoder.encode(policy.environmentId).byteLength +
  utf8Encoder.encode(policy.threadId).byteLength +
  96;

const couldBeEvictedFromHydration = (
  existing: ThreadCapturePolicy,
  incomingReenables: ReadonlyArray<ThreadCapturePolicy>,
  incomingReenableBytes: number,
): boolean => {
  if (incomingReenables.length === 0) return false;
  let minChangedAt = Number.POSITIVE_INFINITY;
  let hasNewerOrEqual = false;
  for (const row of incomingReenables) {
    if (row.changedAt < minChangedAt) minChangedAt = row.changedAt;
    if (row.changedAt >= existing.changedAt) hasNewerOrEqual = true;
  }
  if (
    incomingReenables.length >= THREAD_CAPTURE_RECENT_REENABLES_LIMIT &&
    minChangedAt >= existing.changedAt
  ) {
    return true;
  }
  return (
    hasNewerOrEqual &&
    incomingReenableBytes + reenableWireBytes(existing) > THREAD_CAPTURE_REENABLES_MAX_BYTES
  );
};

const losesKnownThreadCaptureFence = (input: {
  readonly existingPolicies: ReadonlyArray<ThreadCapturePolicy>;
  readonly incomingControls: Extract<HydratedEntity, { readonly _tag: "controls" }> | undefined;
  readonly recoveringFromHold: boolean;
}): boolean => {
  if (input.incomingControls === undefined || input.existingPolicies.length === 0) return false;
  const incoming = input.incomingControls.threadCapturePolicies;
  // Pre-fence relay downgrade omits threadCapturePolicies after fences were already enforced.
  if (incoming === undefined) return true;
  if (!input.recoveringFromHold) return false;
  // Backup restore cannot drop an exclusion, regress fence revisions, or drop a known re-enable fence.
  if (incoming.length === 0) return true;
  const incomingByKey = new Map(
    incoming.map((policy) => [`${policy.environmentId}:${policy.threadId}`, policy]),
  );
  const incomingReenables = incoming.filter((policy) => !policy.excluded);
  let incomingReenableBytes = 0;
  for (const row of incomingReenables) {
    incomingReenableBytes += reenableWireBytes(row);
  }
  for (const existing of input.existingPolicies) {
    const next = incomingByKey.get(`${existing.environmentId}:${existing.threadId}`);
    if (next === undefined) {
      if (
        existing.excluded ||
        !couldBeEvictedFromHydration(existing, incomingReenables, incomingReenableBytes)
      ) {
        return true;
      }
      continue;
    }
    if (next.lastExcludedAt < existing.lastExcludedAt || next.changedAt < existing.changedAt) {
      return true;
    }
    if (!next.excluded && next.changedAt <= next.lastExcludedAt) {
      return true;
    }
  }
  return false;
};

const extractControlsEntity = (
  entities: ReadonlyArray<CachedEntity>,
): Extract<HydratedEntity, { readonly _tag: "controls" }> | undefined => {
  for (const entry of entities) {
    if (entry.entity._tag === "controls") return entry.entity;
  }
  return undefined;
};

const uploadRejection = (
  manifest: SourceUnitManifest,
  binding: BindingView,
  cache: CacheSnapshot,
): PublicationRejection | null => {
  const origin = manifest.origin;
  switch (origin._tag) {
    case "capture": {
      if (origin.bindingId !== binding.bindingId) return "grant-mismatch";
      const link = cache.links.find(
        (link) =>
          link.environmentId === origin.environmentId &&
          link.localProjectId === origin.localProjectId &&
          link.state === "active",
      );
      if (link === undefined || link.sharedProjectId !== manifest.sharedProjectId)
        return "link-inactive";
      if (link.generation !== origin.linkGeneration) return "link-generation-stale";
      if (!link.captureEnabled) return "capture-disabled-after-capture";
      const fence =
        cache.threadCapturePolicies?.find(
          (policy) =>
            policy.environmentId === origin.environmentId && policy.threadId === origin.threadId,
        ) ?? null;
      return acceptsThreadCapturedUnit({ policyRevision: origin.policyRevision, fence })
        ? null
        : "capture-disabled-after-capture";
    }
    case "import": {
      const grant = cache.importGrants?.find(
        (grant) => grant.importGrantId === origin.importGrantId,
      );
      if (
        grant === undefined ||
        grant.bindingId !== binding.bindingId ||
        grant.environmentId !== binding.environmentId ||
        grant.grantedBy !== binding.accountId ||
        verifyImportManifest(grant, manifest) !== "matches" ||
        !cache.controls.providerRoots.some(
          (root) =>
            root.rootId === grant.rootId &&
            root.environmentId === binding.environmentId &&
            root.state === "active",
        ) ||
        !cache.links.some(
          (link) =>
            link.environmentId === binding.environmentId &&
            link.sharedProjectId === manifest.sharedProjectId &&
            link.state === "active",
        )
      )
        return "grant-mismatch";
      return null;
    }
    default: {
      const unhandled: never = origin;
      return unhandled;
    }
  }
};

export const uploadOnce: Effect.Effect<
  UploadStep,
  SharedContextStoreError,
  | SharedContextStore.SharedContextStore
  | SharedContextRelayClient.SharedContextRelayClient
  | Digest.Digest
  | ReconciliationGate
  | RetryGates
> = Effect.gen(function* () {
  const store = yield* SharedContextStore.SharedContextStore;
  const relay = yield* SharedContextRelayClient.SharedContextRelayClient;
  const digests = yield* Digest.Digest;
  let accountId: AccountId | undefined;
  let discoveredBindingId: BindingId | undefined;
  let waitingAccountId: AccountId | undefined;
  let waitingBindingId: BindingId | undefined;
  let connectionStamp: string | undefined;
  let startedSeq = yield* retryBindingSeq;
  const program = Effect.gen(function* () {
    const waiting = (yield* store.readPartitions).find((state) => state.kind === "active");
    if (
      waiting === undefined ||
      (yield* store.pendingUploads({ accountId: waiting.accountId, limit: 1 })).length === 0
    )
      return { kind: "idle" } satisfies UploadStep;
    waitingAccountId = waiting.accountId;
    waitingBindingId = waiting.bindingId;
    const cached = yield* store.cacheSnapshot({
      accountId: waiting.accountId,
      sharedProjectId: null,
    });
    if (cached === null) return { kind: "held", reason: "snapshot-needed" } satisfies UploadStep;
    const pending = yield* store.pendingUploads({
      accountId: waiting.accountId,
      limit: 32,
      origins: cached.controls.capturePaused ? "imports" : "all",
    });
    const first = pending[0];
    if (first === undefined) return { kind: "idle" } satisfies UploadStep;
    const disconnectedRetry = yield* waitingRetry({
      work: "upload",
      connectionStamp: "disconnected",
      accountId: null,
    });
    if (disconnectedRetry !== undefined)
      return { kind: "held", reason: disconnectedRetry.reason } satisfies UploadStep;
    const stamp = yield* relay.connection;
    if (stamp === null) {
      yield* store.writePartitions(
        observeBinding(yield* store.readPartitions, { kind: "local-unlink" }),
      );
      return { kind: "idle" } satisfies UploadStep;
    }
    connectionStamp = stamp;
    yield* clearRetry({ work: "upload", connectionStamp: "disconnected", accountId: null });
    const retry =
      (yield* waitingRetry({
        work: "upload",
        connectionStamp: stamp,
        accountId: waiting.accountId,
      })) ??
      (yield* waitingRetry({
        work: "upload",
        connectionStamp: stamp,
        accountId: null,
      }));
    if (retry !== undefined) return { kind: "held", reason: retry.reason } satisfies UploadStep;
    const binding = yield* relay.binding(appliedCursor(waiting));
    if ((yield* relay.connection) !== stamp)
      return yield* new SharedContextRelayClient.SharedContextRelayCallError({
        operation: "uploadOnce",
        failure: "connection-changed",
      });
    accountId = binding.accountId;
    discoveredBindingId = binding.bindingId;
    yield* store.writePartitions(
      observeBinding(yield* store.readPartitions, { kind: "bound", binding }),
    );
    if (binding.enabled) {
      yield* store.recordObservedHead({
        accountId: binding.accountId,
        observed: { bindingId: binding.bindingId, epoch: binding.epoch, head: binding.head },
      });
      yield* noteBindingDiscovered({
        connectionStamp: stamp,
        accountId: binding.accountId,
        bindingId: binding.bindingId,
      });
      startedSeq = yield* retryBindingSeq;
    }
    const partition = (yield* store.readPartitions).find(
      (state) => state.accountId === binding.accountId,
    );
    if (partition === undefined || partition.kind === "held")
      return { kind: "held", reason: partition?.reason ?? "no-partition" } satisfies UploadStep;
    if (partition.mode !== "current") return { kind: "behind" } satisfies UploadStep;
    const origin = first.manifest.origin;
    const candidates = pending.filter((item) =>
      origin._tag === "capture"
        ? item.manifest.origin._tag === "capture"
        : item.manifest.origin._tag === "import" &&
          item.manifest.origin.importGrantId === origin.importGrantId,
    );
    const decisions = candidates.map((item) => ({
      item,
      rejection: uploadRejection(item.manifest, binding, cached),
    }));
    const rejections = decisions.flatMap(({ item, rejection }) =>
      rejection === null
        ? []
        : [{ itemId: item.itemId, result: { _tag: "rejected" as const, reason: rejection } }],
    );
    if (rejections.length !== 0)
      yield* store.settleUploads({ accountId: binding.accountId, results: rejections });
    const selected = decisions.flatMap(({ item, rejection }) => (rejection === null ? [item] : []));
    if (selected.length === 0)
      return {
        kind: "held",
        reason: rejections[0]?.result.reason ?? "no-eligible-uploads",
      } satisfies UploadStep;
    const uploadGateKey: RetryGateKey = {
      work: "upload",
      connectionStamp: stamp,
      accountId: binding.accountId,
    };
    const stagedItems: Array<(typeof selected)[number]> = [];
    const stageRejections: Array<{ readonly itemId: string; readonly result: ItemResult }> = [];
    for (const item of selected) {
      let itemRejected = false;
      for (const chunk of item.chunks) {
        const expected = item.manifest.chunks[chunk.index];
        const digest = yield* digests.digest(Digest.sha256, chunk.bytes).pipe(
          Effect.mapError(
            (cause) =>
              new SharedContextRelayClient.SharedContextRelayCallError({
                operation: "uploadOnce",
                failure: "integrity",
                cause,
              }),
          ),
        );
        if (
          expected === undefined ||
          expected.index !== chunk.index ||
          expected.byteLength !== chunk.bytes.length ||
          expected.digest !== Hex.encode(digest)
        ) {
          stageRejections.push({
            itemId: item.itemId,
            result: { _tag: "rejected", reason: "integrity-mismatch" },
          });
          itemRejected = true;
          break;
        }
        const staged = yield* relay
          .stageChunk(
            {
              manifest: item.manifest,
              index: chunk.index,
              digest: expected.digest,
              base64: Base64.encode(chunk.bytes),
            },
            stamp,
          )
          .pipe(
            Effect.catchIf(
              (error) =>
                error.failure === "capacity" ||
                error.failure === "integrity" ||
                error.failure === "policy",
              (error) =>
                Effect.succeed(
                  error.failure === "capacity"
                    ? ({ _tag: "held", reason: "capacity" } satisfies ItemResult)
                    : error.failure === "integrity"
                      ? ({ _tag: "rejected", reason: "integrity-mismatch" } satisfies ItemResult)
                      : error.rejection !== undefined
                        ? ({ kind: "policy-rejected", reason: error.rejection } as const)
                        : ({ kind: "policy-held" } as const),
                ),
            ),
          );
        if (typeof staged !== "boolean") {
          if ("kind" in staged) {
            if (staged.kind === "policy-rejected") {
              stageRejections.push({
                itemId: item.itemId,
                result: { _tag: "rejected", reason: staged.reason },
              });
              itemRejected = true;
              break;
            }
            if (stageRejections.length > 0) {
              yield* store.settleUploads({
                accountId: binding.accountId,
                results: stageRejections,
              });
            }
            yield* holdRetry(uploadGateKey, "policy", "claim", startedSeq);
            return { kind: "held", reason: "policy" } satisfies UploadStep;
          }
          const rejectedIds = new Set(stageRejections.map((entry) => entry.itemId));
          yield* store.settleUploads({
            accountId: binding.accountId,
            results: [
              ...stageRejections,
              ...(staged._tag === "held"
                ? selected.filter((upload) => !rejectedIds.has(upload.itemId))
                : [item]
              ).map((upload) => ({
                itemId: upload.itemId,
                result: staged,
              })),
            ],
          });
          if (staged._tag === "held")
            yield* holdRetry(uploadGateKey, staged.reason, "claim", startedSeq);
          return { kind: "held", reason: staged.reason } satisfies UploadStep;
        }
        if (!staged) {
          if (stageRejections.length > 0) {
            yield* store.settleUploads({
              accountId: binding.accountId,
              results: stageRejections,
            });
          }
          yield* holdRetry(uploadGateKey, "incomplete-upload", "claim", startedSeq);
          return { kind: "held", reason: "incomplete-upload" } satisfies UploadStep;
        }
      }
      if (!itemRejected) stagedItems.push(item);
    }
    if (stageRejections.length > 0) {
      yield* store.settleUploads({
        accountId: binding.accountId,
        results: stageRejections,
      });
    }
    if (stagedItems.length === 0) {
      const firstRejected = stageRejections[0]?.result;
      return {
        kind: "held",
        reason: firstRejected?._tag === "rejected" ? firstRejected.reason : "policy",
      } satisfies UploadStep;
    }
    const items = stagedItems.map((item) => item.manifest);
    const identity = yield* encodeUploadIdentity({ bindingId: binding.bindingId, items }).pipe(
      Effect.mapError(
        (cause) =>
          new SharedContextRelayClient.SharedContextRelayCallError({
            operation: "uploadOnce",
            failure: "protocol-error",
            cause,
          }),
      ),
    );
    const digest = yield* digests.digest(Digest.sha256, new TextEncoder().encode(identity)).pipe(
      Effect.mapError(
        (cause) =>
          new SharedContextRelayClient.SharedContextRelayCallError({
            operation: "uploadOnce",
            failure: "protocol-error",
            cause,
          }),
      ),
    );
    const idempotencyKey = yield* decodeUploadKey(`shared-upload:${Hex.encode(digest)}`).pipe(
      Effect.mapError(
        (cause) =>
          new SharedContextRelayClient.SharedContextRelayCallError({
            operation: "uploadOnce",
            failure: "protocol-error",
            cause,
          }),
      ),
    );
    const batch: EnvironmentBatch =
      origin._tag === "capture"
        ? { _tag: "captured", items }
        : { _tag: "imported", importGrantId: origin.importGrantId, items };
    const receipt = yield* relay.publish({ idempotencyKey, batch }, stamp);
    if ((yield* relay.connection) !== stamp)
      return yield* new SharedContextRelayClient.SharedContextRelayCallError({
        operation: "uploadOnce",
        failure: "connection-changed",
      });
    const results = new Map<number, ItemResult>();
    if (receipt.items.length !== stagedItems.length)
      return yield* new SharedContextRelayClient.SharedContextRelayCallError({
        operation: "uploadOnce",
        failure: "protocol-error",
      });
    for (const item of receipt.items) {
      const upload = stagedItems[item.index];
      if (
        upload === undefined ||
        results.has(item.index) ||
        item.result._tag === "preserved-correction"
      )
        return yield* new SharedContextRelayClient.SharedContextRelayCallError({
          operation: "uploadOnce",
          failure: "protocol-error",
        });
      const result = item.result;
      if (
        (result._tag === "published" ||
          result._tag === "duplicate" ||
          result._tag === "review" ||
          result._tag === "proposal") &&
        (result.ref._tag !== "source" || result.ref.sourceUnitId !== upload.manifest.sourceUnitId)
      )
        return yield* new SharedContextRelayClient.SharedContextRelayCallError({
          operation: "uploadOnce",
          failure: "protocol-error",
        });
      results.set(item.index, result);
    }
    yield* store.settleUploads({
      accountId: binding.accountId,
      results: receipt.items.flatMap((item) => {
        const upload = stagedItems[item.index];
        return upload === undefined ? [] : [{ itemId: upload.itemId, result: item.result }];
      }),
    });
    const relayHeld = receipt.items.find((item) => item.result._tag === "held");
    if (relayHeld?.result._tag === "held")
      yield* holdRetry(uploadGateKey, relayHeld.result.reason, "claim", startedSeq);
    else yield* clearRetry(uploadGateKey);
    const held = receipt.items.find(
      (item) => item.result._tag === "held" || item.result._tag === "rejected",
    );
    if (held !== undefined && (held.result._tag === "held" || held.result._tag === "rejected"))
      return { kind: "held", reason: held.result.reason } satisfies UploadStep;
    return { kind: "published", items: receipt.items.length } satisfies UploadStep;
  });
  return yield* program.pipe(
    Effect.catchTags({
      SharedContextRelayCallError: Effect.fn("SharedContextWorkers.uploadFailure")(function* (
        error: SharedContextRelayClient.SharedContextRelayCallError,
      ) {
        const targetAccountId = accountId ?? waitingAccountId;
        const targetBindingId = discoveredBindingId ?? waitingBindingId;
        if (targetAccountId !== undefined)
          yield* applyRelayFailure(error.failure, targetAccountId, targetBindingId);
        yield* holdRetry(
          {
            work: "upload",
            connectionStamp: connectionStamp ?? "disconnected",
            accountId: accountId ?? null,
          },
          error.failure,
          error.failure === "relay-unreachable" ? "probe" : "claim",
          startedSeq,
        );
        return { kind: "held", reason: error.failure } satisfies UploadStep;
      }),
    }),
  );
}).pipe(
  (program) => Effect.flatMap(ReconciliationGate, (gate) => gate.withPermit(program)),
  Effect.withSpan("SharedContextWorkers.uploadOnce"),
);

const probeOnce = Effect.gen(function* () {
  if (!appliedChanges(yield* syncOnce)) yield* moveProbe("quiet");
}).pipe(Effect.withSpan("SharedContextWorkers.probeOnce"));

export const syncTick = Effect.gen(function* () {
  const cadence = yield* SyncCadence;
  const stamp = yield* (yield* SharedContextRelayClient.SharedContextRelayClient).connection.pipe(
    Effect.catchTags({ SharedContextRelayCallError: () => Effect.succeed(null) }),
  );
  const nowMs = yield* Clock.currentTimeMillis;
  const { probe } = yield* Ref.updateAndGet(cadence, (state) =>
    state.stamp === stamp ? state : { probe: wakeProbe(nowMs), stamp, lastProbe: null },
  );
  if (nowMs >= probe.dueAtMs) yield* probeOnce;
  const captured = yield* captureOnce;
  if (captured.kind === "captured" && captured.units > 0)
    yield* Ref.update(cadence, (state) => ({ ...state, probe: wakeProbe(nowMs) }));
  if ((yield* uploadOnce).kind === "behind") {
    yield* probeOnce;
    yield* uploadOnce;
  }
}).pipe(Effect.withSpan("SharedContextWorkers.syncTick"));

const encodeRoutineResult = Schema.encodeEffect(Schema.fromJsonString(PublicationEnvelope));
const failedRun = (journal: RoutineStore.RoutineJournal, idempotencyKey: string) =>
  ({
    idempotencyKey: IdempotencyKey.make(idempotencyKey),
    batch: {
      _tag: "run-result",
      runId: journal.runId,
      claimEpoch: journal.claimEpoch,
      candidates: [],
      outcomes: journal.inputs.map((input) => ({
        input,
        outcome: "failed",
        reason: "generation-failed",
      })),
    },
  }) satisfies PublicationEnvelope;
const isHeld = (receipt: PublicationReceipt) =>
  receipt.items.some((item) => item.result._tag === "held");
const rejectedBatch = (receipt: PublicationReceipt) => {
  const reasons = receipt.items.flatMap((item) =>
    item.result._tag === "rejected" ? [item.result.reason] : [],
  );
  if (reasons.some((reason) => reason === "stale-claim" || reason === "routine-disabled"))
    return "fenced";
  return reasons.includes("integrity-mismatch") ? "terminal" : null;
};
export const routineOnce: Effect.Effect<
  RoutineStep,
  SharedContextStoreError,
  | SharedContextStore.SharedContextStore
  | SharedContextRelayClient.SharedContextRelayClient
  | DistillRunner.DistillRunner
  | RoutineStore.SharedContextRoutineStore
  | ReconciliationGate
  | ClaimGates
  | RetryGates
  | ServerEnvironment.ServerEnvironmentIdentity
> = Effect.gen(function* () {
  const store = yield* SharedContextStore.SharedContextStore;
  const relay = yield* SharedContextRelayClient.SharedContextRelayClient;
  const runner = yield* DistillRunner.DistillRunner;
  const journalStore = yield* RoutineStore.SharedContextRoutineStore;
  const claimGates = yield* ClaimGates;
  const identity = yield* ServerEnvironment.ServerEnvironmentIdentity;
  const partition = (yield* store.readPartitions).find((item) => item.kind === "active");
  if (partition === undefined || partition.kind !== "active" || partition.mode !== "current")
    return { kind: "idle" } satisfies RoutineStep;
  const accountId = partition.accountId;
  const expectedBindingId = partition.bindingId;
  let startedSeq = yield* retryBindingSeq;
  const program = Effect.gen(function* () {
    const stamp = yield* relay.connection;
    if (stamp === null)
      return { kind: "ineligible", reason: "relink-required" } satisfies RoutineStep;
    const isStillActive = Effect.gen(function* () {
      if ((yield* relay.connection) !== stamp) return false;
      const live = (yield* store.readPartitions).find((item) => item.kind === "active");
      return (
        live !== undefined && live.accountId === accountId && live.bindingId === expectedBindingId
      );
    });
    const bindingMatches = relay.binding(appliedCursor(partition)).pipe(
      Effect.tap((binding) =>
        binding.enabled &&
        binding.accountId === accountId &&
        binding.bindingId === expectedBindingId
          ? Effect.gen(function* () {
              if ((yield* relay.connection) !== stamp) return;
              yield* store.recordObservedHead({
                accountId: binding.accountId,
                observed: {
                  bindingId: binding.bindingId,
                  epoch: binding.epoch,
                  head: binding.head,
                },
              });
              yield* noteBindingDiscovered({
                connectionStamp: stamp,
                accountId: binding.accountId,
                bindingId: binding.bindingId,
              });
              startedSeq = yield* retryBindingSeq;
            })
          : Effect.void,
      ),
      Effect.map(
        (binding) =>
          binding.enabled &&
          binding.accountId === accountId &&
          binding.bindingId === expectedBindingId,
      ),
    );
    const publicationGateKey: RetryGateKey = {
      work: "publication",
      connectionStamp: stamp,
      accountId,
    };
    let journal = yield* journalStore.read(accountId);
    if (journal !== null && journal.bindingId !== expectedBindingId)
      return { kind: "ineligible", reason: "binding-changed" } satisfies RoutineStep;
    if (journal === null) {
      const controls = yield* journalStore.controls(accountId);
      if (controls === null || !controls.routine.enabled)
        return { kind: "ineligible", reason: "routine-disabled" } satisfies RoutineStep;
      const environmentId = yield* identity.getEnvironmentId;
      const linked = yield* journalStore.linkedProjects(accountId, environmentId);
      if (linked.length === 0)
        return { kind: "ineligible", reason: "no-active-link" } satisfies RoutineStep;
      const routineChangedAt = controls.routine.changedAt;
      const nowMs = yield* Clock.currentTimeMillis;
      const gate = (yield* Ref.get(claimGates)).get(accountId);
      const waiting = waitingRuns({
        runs: yield* journalStore.runs(accountId),
        environmentId,
        nowMs,
      });
      const observed = observedForClaim(waiting, linked);
      const readiness = yield* runner.status;
      const readinessDigest = stableStringify(readiness);
      if (
        !claimMayBeDue({
          gate,
          waiting,
          observed,
          routineChangedAt,
          connectionStamp: stamp,
          bindingId: expectedBindingId,
          readiness: readinessDigest,
          nowMs,
        })
      )
        return { kind: "idle" } satisfies RoutineStep;
      const sameGateContext =
        gate !== undefined &&
        gate.connectionStamp === stamp &&
        gate.bindingId === expectedBindingId &&
        gate.readiness === readinessDigest;
      const failures = (sameGateContext ? gate.failures : 0) + 1;
      const holdClaims = Effect.fn("SharedContextWorkers.holdClaims")(function* (
        askAfterMs: number,
        nextFailures: number,
      ) {
        if (!(yield* isStillActive)) return;
        if (stableStringify(yield* runner.status) !== readinessDigest) return;
        yield* Ref.update(claimGates, (current) =>
          new Map(current).set(accountId, {
            askAfterMs,
            routineChangedAt,
            observed,
            connectionStamp: stamp,
            bindingId: expectedBindingId,
            readiness: readinessDigest,
            failures: nextFailures,
          }),
        );
      });
      if (readiness._tag !== "ready") {
        yield* holdClaims(nowMs + CLAIM_RECHECK_MS, 0);
        return { kind: "ineligible", reason: "no-model" } satisfies RoutineStep;
      }
      const matches = yield* bindingMatches.pipe(
        Effect.tapError((error) =>
          error._tag === "SharedContextRelayCallError"
            ? holdClaims(nowMs + claimRetryDelayMs(failures), failures)
            : Effect.void,
        ),
      );
      if (!matches) {
        yield* holdClaims(nowMs + claimRetryDelayMs(failures), failures);
        return { kind: "ineligible", reason: "binding-changed" } satisfies RoutineStep;
      }
      const claimStartedAtMs = yield* Clock.currentTimeMillis;
      const claim = yield* relay
        .claim({ purpose: "day-dream", claimGate: true }, stamp)
        .pipe(Effect.tapError(() => holdClaims(nowMs + claimRetryDelayMs(failures), failures)));
      if (claim._tag === "claimed")
        yield* Ref.update(claimGates, (current) => {
          const next = new Map(current);
          next.delete(accountId);
          return next;
        });
      else yield* holdClaims(nextClaimAskMs(claim, nowMs, waiting.length > 0), 0);
      if (claim._tag === "ineligible")
        return { kind: "ineligible", reason: claim.reason } satisfies RoutineStep;
      if (claim._tag !== "claimed") return { kind: "idle" } satisfies RoutineStep;
      journal = {
        accountId,
        bindingId: expectedBindingId,
        runId: claim.run.runId,
        claimEpoch: claim.claimEpoch,
        inputs: claim.inputs,
        result: null,
      };
      if (!(yield* journalStore.begin(journal))) return { kind: "idle" } satisfies RoutineStep;
      const isTooLargeForDayDream = (manifest: SourceUnitManifest): boolean =>
        manifest.byteLength > DAY_DREAM_BOUNDS.maxInputBytes || (manifest.fragment?.count ?? 1) > 1;
      const hydrated = yield* relay.hydrate(
        {
          refs: claim.inputs.map((input) => ({ _tag: "source", sourceUnitId: input.sourceUnitId })),
          sourceBodies: "bounded",
        },
        stamp,
      );
      const tombstones = new Set<string>();
      const batchSources = new Map<
        string,
        { readonly manifest: SourceUnitManifest; readonly maskedText: string | null }
      >();
      for (const { entity } of hydrated.entities) {
        if (entity._tag === "tombstone" && entity.ref._tag === "source")
          tombstones.add(entity.ref.sourceUnitId);
        else if (entity._tag === "source")
          batchSources.set(entity.manifest.sourceUnitId, {
            manifest: entity.manifest,
            maskedText: entity.maskedText,
          });
      }
      const inputs: DistillRunner.DistillInput[] = [];
      const preOutcomes = new Map<string, InputOutcome>();
      const needsSingleRef: (typeof claim.inputs)[number][] = [];
      for (const ref of claim.inputs) {
        if (preOutcomes.has(ref.sourceUnitId)) continue;
        if (tombstones.has(ref.sourceUnitId)) {
          preOutcomes.set(ref.sourceUnitId, {
            input: ref,
            outcome: "cancelled",
            reason: "deleted",
          });
          continue;
        }
        const source = batchSources.get(ref.sourceUnitId);
        if (source !== undefined) {
          if (isTooLargeForDayDream(source.manifest)) {
            preOutcomes.set(ref.sourceUnitId, {
              input: ref,
              outcome: "ineligible",
              reason: "budget",
              detail: "too-large",
            });
          } else if (source.maskedText !== null) {
            inputs.push({ manifest: source.manifest, maskedText: source.maskedText });
          } else {
            needsSingleRef.push(ref);
          }
        } else {
          needsSingleRef.push(ref);
        }
      }
      const fatalRenewFailure = (failure: SharedContextRelayClient.RelayCallFailure): boolean =>
        failure === "connection-changed" ||
        failure === "authority-revoked" ||
        failure === "relink-required" ||
        failure === "recovery-hold" ||
        failure === "not-enabled";
      const backfillGateKey: RetryGateKey = {
        work: "body-backfill",
        connectionStamp: stamp,
        accountId,
      };
      for (const ref of needsSingleRef) {
        if ((yield* waitingRetry(backfillGateKey)) !== undefined) {
          preOutcomes.set(ref.sourceUnitId, {
            input: ref,
            outcome: "failed",
            reason: "unavailable",
          });
          continue;
        }
        const single = yield* relay
          .hydrate(
            {
              refs: [{ _tag: "source", sourceUnitId: ref.sourceUnitId }],
              sourceBodies: "bounded",
            },
            stamp,
          )
          .pipe(
            Effect.map((result) => ({ kind: "ok" as const, result })),
            Effect.catchTags({
              SharedContextRelayCallError: (error) =>
                fatalRenewFailure(error.failure)
                  ? Effect.succeed({ kind: "fatal" as const, error })
                  : holdRetry(backfillGateKey, error.failure, "probe", startedSeq).pipe(
                      Effect.as({ kind: "error" as const }),
                    ),
            }),
          );
        if (single.kind === "fatal") {
          yield* journalStore.clear(journal);
          return yield* single.error;
        }
        if (single.kind === "error") {
          preOutcomes.set(ref.sourceUnitId, {
            input: ref,
            outcome: "failed",
            reason: "unavailable",
          });
          continue;
        }
        yield* clearRetry(backfillGateKey);
        const entry =
          single.result.entities.find(
            ({ entity }) =>
              entity._tag === "tombstone" &&
              entity.ref._tag === "source" &&
              entity.ref.sourceUnitId === ref.sourceUnitId,
          ) ??
          single.result.entities.find(
            ({ entity }) =>
              entity._tag === "source" && entity.manifest.sourceUnitId === ref.sourceUnitId,
          );
        if (entry?.entity._tag === "tombstone") {
          preOutcomes.set(ref.sourceUnitId, {
            input: ref,
            outcome: "cancelled",
            reason: "deleted",
          });
        } else if (entry?.entity._tag === "source") {
          if (isTooLargeForDayDream(entry.entity.manifest)) {
            preOutcomes.set(ref.sourceUnitId, {
              input: ref,
              outcome: "ineligible",
              reason: "budget",
              detail: "too-large",
            });
          } else if (entry.entity.maskedText !== null) {
            inputs.push({ manifest: entry.entity.manifest, maskedText: entry.entity.maskedText });
          } else {
            preOutcomes.set(ref.sourceUnitId, {
              input: ref,
              outcome: "failed",
              reason: "unavailable",
            });
          }
        } else {
          preOutcomes.set(ref.sourceUnitId, {
            input: ref,
            outcome: "failed",
            reason: "unavailable",
          });
        }
      }
      let leaseExpiresAtMs = localLeaseDeadlineMs(
        claim.leaseExpiresAt,
        claim.relayNow,
        claimStartedAtMs,
      );
      // Runs inside routineOnce's span on each renewal heartbeat/retry.
      const attemptRenew = Effect.fnUntraced(function* (remainingMs: number) {
        const startedAtMs = yield* Clock.currentTimeMillis;
        const call = relay
          .renewClaim({ runId: claim.run.runId, claimEpoch: claim.claimEpoch }, stamp)
          .pipe(
            Effect.map((result) => ({ kind: "ok" as const, result, startedAtMs })),
            Effect.catchTags({
              SharedContextRelayCallError: (error) =>
                Effect.succeed({ kind: "error" as const, error }),
            }),
          );
        return remainingMs <= 2_147_483_647
          ? yield* call.pipe(
              Effect.timeoutOption(remainingMs),
              Effect.map(Option.getOrElse(() => ({ kind: "expired" as const }))),
            )
          : yield* call;
      });
      const { partition: livePartition } = yield* store.readActivePartition;
      const currentCache = yield* store.cacheSnapshot({ accountId, sharedProjectId: null });
      if (
        livePartition === null ||
        livePartition.accountId !== accountId ||
        livePartition.bindingId !== expectedBindingId ||
        livePartition.mode !== "current" ||
        livePartition.epoch === null ||
        livePartition.epoch !== hydrated.epoch ||
        currentCache === null
      ) {
        yield* journalStore.clear(journal);
        return { kind: "ineligible", reason: "authority-unavailable" } satisfies RoutineStep;
      }
      if (!currentCache.controls.routine.enabled) {
        yield* journalStore.clear(journal);
        return { kind: "ineligible", reason: "routine-disabled" } satisfies RoutineStep;
      }
      const activeLocalLinks = currentCache.links.filter(
        (link) => link.environmentId === environmentId && link.state === "active",
      );
      const authorizedProjects = new Set(activeLocalLinks.map((link) => link.sharedProjectId));
      const suppressedRecordIds = new Set(
        currentCache.suppressions
          .filter((suppression) => suppression.state === "active")
          .map((suppression) => suppression.record.recordId),
      );
      const deletedRecordIds = new Set(
        currentCache.deletions.flatMap((deletion) =>
          deletion.scope._tag === "record" ? [deletion.scope.recordId] : [],
        ),
      );
      const locallyAuthorizedInputs: DistillRunner.DistillInput[] = [];
      for (const item of inputs) {
        if (!authorizedProjects.has(item.manifest.sharedProjectId)) {
          preOutcomes.set(item.manifest.sourceUnitId, {
            input: { sourceUnitId: item.manifest.sourceUnitId },
            outcome: "cancelled",
            reason: "link-revoked",
          });
          continue;
        }
        locallyAuthorizedInputs.push(item);
      }
      const locallySelectedProjects = new Set(
        locallyAuthorizedInputs.map((item) => item.manifest.sharedProjectId),
      );
      if (locallyAuthorizedInputs.length > 0) {
        const linksToCheck = activeLocalLinks.filter((link) =>
          locallySelectedProjects.has(link.sharedProjectId),
        );
        const authorityRefs: EntityRef[] = [
          { _tag: "controls" },
          { _tag: "run", runId: claim.run.runId },
          ...linksToCheck.map((link) => ({
            _tag: "link" as const,
            environmentId: link.environmentId,
            localProjectId: link.localProjectId,
          })),
        ];
        const authorityCheck = yield* relay
          .hydrate({ refs: authorityRefs, sourceBodies: "none" }, stamp)
          .pipe(
            Effect.map((result) => ({ kind: "ok" as const, result })),
            Effect.catchTags({
              SharedContextRelayCallError: (error) =>
                Effect.succeed({ kind: "error" as const, error }),
            }),
          );
        if (authorityCheck.kind === "error") {
          yield* journalStore.clear(journal);
          if (fatalRenewFailure(authorityCheck.error.failure)) return yield* authorityCheck.error;
          return { kind: "ineligible", reason: "authority-unavailable" } satisfies RoutineStep;
        }
        if (authorityCheck.result.epoch !== livePartition.epoch) {
          yield* journalStore.clear(journal);
          return { kind: "fenced", runId: journal.runId } satisfies RoutineStep;
        }
        const liveControls = authorityCheck.result.entities.find(
          ({ entity }) => entity._tag === "controls",
        )?.entity;
        if (liveControls?._tag !== "controls" || !liveControls.controls.routine.enabled) {
          yield* journalStore.clear(journal);
          return {
            kind: "ineligible",
            reason:
              liveControls?._tag === "controls" ? "routine-disabled" : "authority-unavailable",
          } satisfies RoutineStep;
        }
        const liveRun = authorityCheck.result.entities.find(
          ({ entity }) => entity._tag === "run" && entity.run.runId === claim.run.runId,
        )?.entity;
        if (
          liveRun?._tag !== "run" ||
          liveRun.run.state._tag !== "claimed" ||
          liveRun.run.state.environmentId !== environmentId ||
          liveRun.run.state.claimEpoch !== claim.claimEpoch
        ) {
          yield* journalStore.clear(journal);
          return { kind: "fenced", runId: journal.runId } satisfies RoutineStep;
        }
        const verifiedProjects = new Set<SharedProjectId>();
        for (const { entity } of authorityCheck.result.entities) {
          if (
            entity._tag === "link" &&
            entity.link.environmentId === environmentId &&
            entity.link.state === "active"
          ) {
            verifiedProjects.add(entity.link.sharedProjectId);
          }
        }
        for (const sharedProjectId of locallySelectedProjects) {
          if (!verifiedProjects.has(sharedProjectId)) {
            authorizedProjects.delete(sharedProjectId);
          }
        }
      }
      const authorizedInputs: DistillRunner.DistillInput[] = [];
      for (const item of locallyAuthorizedInputs) {
        if (!authorizedProjects.has(item.manifest.sharedProjectId)) {
          preOutcomes.set(item.manifest.sourceUnitId, {
            input: { sourceUnitId: item.manifest.sourceUnitId },
            outcome: "cancelled",
            reason: "link-revoked",
          });
          continue;
        }
        authorizedInputs.push(item);
      }
      const selectedProjects = new Set(
        authorizedInputs.map((item) => item.manifest.sharedProjectId),
      );
      const selectedTopics = new Set(
        authorizedInputs.flatMap((item) =>
          item.manifest.workScopeId === undefined
            ? []
            : [`${item.manifest.sharedProjectId}:${item.manifest.workScopeId}`],
        ),
      );
      const authorizedContextRecords = claim.contextRecords.filter((record) => {
        if (suppressedRecordIds.has(record.recordId) || deletedRecordIds.has(record.recordId))
          return false;
        switch (record.body._tag) {
          case "accepted-plan":
            return selectedProjects.has(record.body.sharedProjectId);
          case "working-snapshot":
            return selectedTopics.has(
              `${record.body.workScope.sharedProjectId}:${record.body.workScope.workScopeId}`,
            );
          case "memory":
          case "correction":
            return record.body.scope._tag === "personal"
              ? true
              : record.body.scope._tag === "project"
                ? selectedProjects.has(record.body.scope.sharedProjectId)
                : selectedTopics.has(
                    `${record.body.scope.sharedProjectId}:${record.body.scope.workScopeId}`,
                  );
          case "plan-proposal":
          case "progress":
          case "review-item":
            return false;
          default: {
            const unhandled: never = record.body;
            return unhandled;
          }
        }
      });
      const heartbeatIntervalMs = Math.floor(DAY_DREAM_BOUNDS.timeoutMs / 3);
      const generate =
        authorizedInputs.length === 0
          ? Effect.succeed({
              kind: "generated" as const,
              output: { candidates: [], outcomes: [], failure: null },
            })
          : runner
              .distill({
                inputs: authorizedInputs,
                contextRecords: authorizedContextRecords,
                authorizedProjects,
              })
              .pipe(Effect.map((output) => ({ kind: "generated" as const, output })));
      const renewWhileRunning = Effect.gen(function* () {
        let retryAttempt = 0;
        while (true) {
          const currentMs = yield* Clock.currentTimeMillis;
          const remainingMs = leaseExpiresAtMs - currentMs;
          if (remainingMs <= 0) return { kind: "fenced" as const };
          const waitMs =
            retryAttempt === 0
              ? Math.min(heartbeatIntervalMs, Math.max(1, Math.floor(remainingMs / 2)))
              : Math.min(RENEW_RETRY_BASE_MS * 2 ** (retryAttempt - 1), remainingMs);
          yield* Effect.sleep(waitMs);
          if (!(yield* isStillActive)) return { kind: "fenced" as const };
          const leftMs = leaseExpiresAtMs - (yield* Clock.currentTimeMillis);
          if (leftMs <= 0) return { kind: "fenced" as const };
          const attempt = yield* attemptRenew(leftMs);
          if (attempt.kind === "expired") return { kind: "fenced" as const };
          if (attempt.kind === "error") {
            if (fatalRenewFailure(attempt.error.failure))
              return { kind: "fatal" as const, error: attempt.error };
            retryAttempt += 1;
            continue;
          }
          if (attempt.result._tag === "fenced") return { kind: "fenced" as const };
          const nextLeaseMs = localLeaseDeadlineMs(
            attempt.result.leaseExpiresAt,
            attempt.result.relayNow,
            attempt.startedAtMs,
          );
          if (nextLeaseMs > leaseExpiresAtMs) leaseExpiresAtMs = nextLeaseMs;
          retryAttempt = 0;
        }
      });
      const generated = yield* Effect.raceFirst(generate, renewWhileRunning);
      if (generated.kind === "fenced") {
        yield* journalStore.clear(journal);
        return { kind: "fenced", runId: journal.runId } satisfies RoutineStep;
      }
      if (generated.kind === "fatal") {
        yield* journalStore.clear(journal);
        return yield* generated.error;
      }
      const output = generated.output;
      const runnerOutcomes = new Map(
        output.outcomes.map((outcome) => [outcome.input.sourceUnitId, outcome]),
      );
      const outcomes: InputOutcome[] = claim.inputs.map(
        (input): InputOutcome =>
          runnerOutcomes.get(input.sourceUnitId) ??
          preOutcomes.get(input.sourceUnitId) ?? {
            input,
            outcome: "failed",
            reason: "unavailable",
          },
      );
      journal = {
        ...journal,
        result: {
          idempotencyKey: IdempotencyKey.make(`shared-run:${claim.run.runId}:${claim.claimEpoch}`),
          batch: {
            _tag: "run-result",
            runId: claim.run.runId,
            claimEpoch: claim.claimEpoch,
            candidates: output.candidates.map((item) => item.candidate),
            outcomes,
          },
        },
      };
      if (!(yield* journalStore.complete(journal)))
        return { kind: "fenced", runId: journal.runId } satisfies RoutineStep;
      const completedJournal = journal;
      const confirmLeaseBeforePublish = Effect.gen(function* () {
        let retryAttempt = 0;
        while (true) {
          if (!(yield* isStillActive)) return { kind: "fenced" as const };
          const stored = yield* journalStore.read(accountId);
          if (
            stored === null ||
            stored.bindingId !== expectedBindingId ||
            stored.runId !== completedJournal.runId ||
            stored.claimEpoch !== completedJournal.claimEpoch
          )
            return { kind: "fenced" as const };
          const remainingMs = leaseExpiresAtMs - (yield* Clock.currentTimeMillis);
          if (remainingMs <= 0) return { kind: "fenced" as const };
          const attempt = yield* attemptRenew(remainingMs);
          if (attempt.kind === "expired") return { kind: "fenced" as const };
          if (attempt.kind === "error") {
            if (fatalRenewFailure(attempt.error.failure))
              return { kind: "fatal" as const, error: attempt.error };
            const leftMs = leaseExpiresAtMs - (yield* Clock.currentTimeMillis);
            if (leftMs <= 0) return { kind: "fenced" as const };
            retryAttempt += 1;
            yield* Effect.sleep(Math.min(RENEW_RETRY_BASE_MS * 2 ** (retryAttempt - 1), leftMs));
            continue;
          }
          if (attempt.result._tag === "fenced") return { kind: "fenced" as const };
          const nextLeaseMs = localLeaseDeadlineMs(
            attempt.result.leaseExpiresAt,
            attempt.result.relayNow,
            attempt.startedAtMs,
          );
          if (nextLeaseMs > leaseExpiresAtMs) leaseExpiresAtMs = nextLeaseMs;
          return { kind: "renewed" as const };
        }
      });
      const confirmed = yield* confirmLeaseBeforePublish;
      if (confirmed.kind === "fenced") {
        yield* journalStore.clear(journal);
        return { kind: "fenced", runId: journal.runId } satisfies RoutineStep;
      }
      if (confirmed.kind === "fatal") {
        yield* journalStore.clear(journal);
        return yield* confirmed.error;
      }
    } else {
      if ((yield* waitingRetry(publicationGateKey)) !== undefined)
        return { kind: "ineligible", reason: "publication-held" } satisfies RoutineStep;
      const matches = yield* bindingMatches.pipe(
        Effect.tapError((error) =>
          error._tag === "SharedContextRelayCallError"
            ? holdRetry(
                publicationGateKey,
                error.failure,
                error.failure === "relay-unreachable" ? "probe" : "claim",
                startedSeq,
              )
            : Effect.void,
        ),
      );
      if (!matches) {
        yield* holdRetry(publicationGateKey, "binding-changed", "claim", startedSeq);
        return { kind: "ineligible", reason: "binding-changed" } satisfies RoutineStep;
      }
    }
    const result: PublicationEnvelope =
      journal.result ?? failedRun(journal, `shared-run:${journal.runId}:${journal.claimEpoch}`);
    if (journal.result === null && !(yield* journalStore.complete({ ...journal, result })))
      return { kind: "fenced", runId: journal.runId } satisfies RoutineStep;
    const current = yield* journalStore.read(accountId);
    if (
      current === null ||
      current.accountId !== accountId ||
      current.bindingId !== expectedBindingId ||
      current.runId !== journal.runId ||
      current.claimEpoch !== journal.claimEpoch ||
      current.result === null
    )
      return { kind: "fenced", runId: journal.runId } satisfies RoutineStep;
    const [storedResult, intendedResult] = yield* Effect.all([
      encodeRoutineResult(current.result),
      encodeRoutineResult(result),
    ]).pipe(
      Effect.mapError(
        (cause) => new SharedContextStoreError({ operation: "routinePublication", cause }),
      ),
    );
    if (storedResult !== intendedResult)
      return { kind: "fenced", runId: journal.runId } satisfies RoutineStep;
    const publicationHeld = holdRetry(
      publicationGateKey,
      "publication-held",
      "claim",
      startedSeq,
    ).pipe(Effect.as({ kind: "ineligible", reason: "publication-held" } satisfies RoutineStep));
    const publishRun = (envelope: PublicationEnvelope) =>
      relay
        .publish(envelope, stamp)
        .pipe(
          Effect.tapError((error) =>
            holdRetry(
              publicationGateKey,
              error.failure,
              error.failure === "relay-unreachable" ? "probe" : "claim",
              startedSeq,
            ),
          ),
        );
    const receipt = yield* publishRun(result);
    if (isHeld(receipt)) return yield* publicationHeld;
    yield* clearRetry(publicationGateKey);
    const rejection = rejectedBatch(receipt);
    if (rejection === "terminal") {
      const failed = yield* publishRun(
        failedRun(journal, `shared-run:${journal.runId}:${journal.claimEpoch}:failed`),
      );
      if (isHeld(failed)) return yield* publicationHeld;
      yield* journalStore.clear(journal);
      return rejectedBatch(failed) === "fenced"
        ? ({ kind: "fenced", runId: journal.runId } satisfies RoutineStep)
        : ({ kind: "failed", runId: journal.runId } satisfies RoutineStep);
    }
    yield* journalStore.clear(journal);
    return rejection === "fenced"
      ? ({ kind: "fenced", runId: journal.runId } satisfies RoutineStep)
      : ({ kind: "published", runId: journal.runId } satisfies RoutineStep);
  });
  return yield* program.pipe(
    Effect.catchTags({
      SharedContextRelayCallError: Effect.fn("SharedContextWorkers.routineFailure")(function* (
        error: SharedContextRelayClient.SharedContextRelayCallError,
      ) {
        yield* recordRelayFailure(error.failure, accountId, expectedBindingId);
        return { kind: "ineligible", reason: error.failure } satisfies RoutineStep;
      }),
    }),
  );
}).pipe(Effect.withSpan("SharedContextWorkers.routineOnce"));
