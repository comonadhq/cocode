import * as Effect from "effect/Effect";
import { flow } from "effect/Function";
import * as Context from "effect/Context";
import * as Clock from "effect/Clock";
import * as Layer from "effect/Layer";
import * as Random from "effect/Random";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";
import * as Digest from "effect/crypto/Digest";
import * as Hex from "effect/encoding/Hex";
import * as Base64 from "effect/encoding/Base64";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { verifyImportManifest } from "@cocode/shared/sharedContext/importArtifacts";
import { DAY_DREAM_BOUNDS } from "@cocode/shared/sharedContext/routine";
import { stableStringify } from "@cocode/shared/relaySigning";
import type * as SqlClient from "effect/sql/SqlClient";
import {
  type EnvironmentId,
  OrchestrationV2DomainEventJson,
  ProviderDriverKind,
} from "@cocode/contracts";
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
} from "@cocode/contracts/sharedContext";
import type {
  AccountRevision,
  DayDreamRunId,
  AccountId,
  EntityRef,
  HydratedEntity,
  SyncCursor,
  SnapshotRequest,
  SnapshotPage,
  BindingView,
  ClaimResult,
  DayDreamRun,
  SharedProjectId,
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
import { readCaptureHeader } from "./SharedContextCapturePolicy.ts";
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

interface SyncCadenceState {
  readonly probe: ProbeCadence;
  readonly stamp: SharedContextRelayClient.RelayConnectionStamp | null;
}

class SyncCadence extends Context.Service<SyncCadence, Ref.Ref<SyncCadenceState>>()(
  "cocode/sharedContext/SharedContextWorkers/SyncCadence",
) {}

interface HeldRetry {
  readonly askAfterMs: number;
  readonly failures: number;
  readonly reason: string;
}

type HeldWork = "upload" | "publication";

class HeldRetries extends Context.Service<HeldRetries, Ref.Ref<ReadonlyMap<string, HeldRetry>>>()(
  "cocode/sharedContext/SharedContextWorkers/HeldRetries",
) {}

export const layerReconciliation = Layer.mergeAll(
  Layer.effect(ReconciliationGate, Semaphore.make(1)),
  Layer.effect(
    SyncCadence,
    Ref.make<SyncCadenceState>({ probe: { dueAtMs: 0, quietProbes: 0 }, stamp: null }),
  ),
  Layer.effect(HeldRetries, Ref.make<ReadonlyMap<string, HeldRetry>>(new Map())),
);

interface ClaimGate {
  readonly askAfterMs: number;
  readonly routineChangedAt: AccountRevision;
  readonly observed: string;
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

const claimRetryDelayMs = (failures: number): number =>
  Math.min(CLAIM_RETRY_MAX_MS, CLAIM_RETRY_BASE_MS * 2 ** (failures - 1));

const heldKey = (work: HeldWork, accountId: AccountId) => `${work}:${accountId}`;

const waitingRetry = Effect.fn("SharedContextWorkers.waitingRetry")(function* (
  work: HeldWork,
  accountId: AccountId,
) {
  const retry = (yield* Ref.get(yield* HeldRetries)).get(heldKey(work, accountId));
  return retry !== undefined && (yield* Clock.currentTimeMillis) < retry.askAfterMs
    ? retry
    : undefined;
});

const holdRetry = Effect.fn("SharedContextWorkers.holdRetry")(function* (
  work: HeldWork,
  accountId: AccountId,
  reason: string,
) {
  const nowMs = yield* Clock.currentTimeMillis;
  yield* Ref.update(yield* HeldRetries, (current) => {
    const failures = (current.get(heldKey(work, accountId))?.failures ?? 0) + 1;
    return new Map(current).set(heldKey(work, accountId), {
      askAfterMs: nowMs + claimRetryDelayMs(failures),
      failures,
      reason,
    });
  });
});

const clearRetry = Effect.fn("SharedContextWorkers.clearRetry")(function* (
  work: HeldWork,
  accountId: AccountId,
) {
  yield* Ref.update(yield* HeldRetries, (current) => {
    const next = new Map(current);
    next.delete(heldKey(work, accountId));
    return next;
  });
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
  readonly nowMs: number;
}): boolean =>
  input.gate === undefined ||
  input.gate.routineChangedAt !== input.routineChangedAt ||
  input.nowMs >= input.gate.askAfterMs ||
  (input.waiting.length > 0 && input.observed !== input.gate.observed);

export const captureOnce: Effect.Effect<
  CaptureStep,
  SharedContextStoreError | EventStore.EventStoreV2Error,
  | SharedContextStore.SharedContextStore
  | EventStore.EventStoreV2
  | SqlClient.SqlClient
  | ServerEnvironment.ServerEnvironmentIdentity
  | Digest.Digest
> = Effect.gen(function* () {
  const store = yield* SharedContextStore.SharedContextStore;
  const eventStore = yield* EventStore.EventStoreV2;
  const afterSequence = yield* store.captureCursor;
  const committed = yield* eventStore.read({ afterSequence, limit: 64 }).pipe(Stream.runCollect);
  const last = committed.at(-1);
  if (last === undefined) return { kind: "idle" } as const;
  const encode = Schema.encodeEffect(Schema.fromJsonString(OrchestrationV2DomainEventJson));
  let units = 0;
  for (const stored of committed) {
    const header = yield* readCaptureHeader(stored.sequence);
    if (header === null) {
      yield* store.commitCapture({ throughSequence: stored.sequence, units: [], gaps: [] });
      continue;
    }
    const result = yield* capture({
      projectId: header.projectId,
      threadId: header.threadId,
      driver: stored.event.driver ?? ProviderDriverKind.make("cocode"),
      sourceKey: stored.event.id,
      sourceClass: header.sourceClass,
      text: yield* encode(stored.event),
      ordinal: stored.sequence,
      header,
      throughSequence: stored.sequence,
    });
    if (result.kind === "captured") units += result.units;
  }
  return { kind: "captured", throughSequence: last.sequence, units } as const;
}).pipe(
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
) {
  const store = yield* SharedContextStore.SharedContextStore;
  const partitions = yield* store.readPartitions;
  const next = partitions.map((partition): PartitionState => {
    if (partition.kind === "held" || (accountId !== undefined && partition.accountId !== accountId))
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
export const recordRelayFailure = flow(applyRelayFailure, (program) =>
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
> = Effect.gen(function* () {
  const store = yield* SharedContextStore.SharedContextStore;
  const relay = yield* SharedContextRelayClient.SharedContextRelayClient;
  let accountId: AccountId | undefined;
  const program = Effect.gen(function* () {
    const stamp = yield* relay.connection;
    if (stamp === null) {
      yield* store.writePartitions(
        observeBinding(yield* store.readPartitions, { kind: "local-unlink" }),
      );
      return { kind: "idle" } satisfies SyncStep;
    }
    const binding = yield* relay.binding(
      appliedCursor((yield* store.readPartitions).find((state) => state.kind === "active")),
    );
    if ((yield* relay.connection) !== stamp)
      return yield* new SharedContextRelayClient.SharedContextRelayCallError({
        operation: "syncOnce",
        failure: "connection-changed",
      });
    accountId = binding.accountId;
    yield* store.writePartitions(
      observeBinding(yield* store.readPartitions, { kind: "bound", binding }),
    );
    const observed = (yield* store.readPartitions).find(
      (state) => state.accountId === binding.accountId,
    );
    if (binding.enabled && observed?.kind === "held" && observed.reason === "recovery-hold")
      yield* store.releaseRecoveryHold({
        accountId: binding.accountId,
        bindingId: binding.bindingId,
      });
    const partition = (yield* store.readPartitions).find(
      (state) => state.accountId === binding.accountId,
    );
    if (partition === undefined || partition.kind === "held")
      return { kind: "held", reason: partition?.reason ?? "no-partition" } satisfies SyncStep;
    const plan = planSync(partition);
    if (plan.kind === "idle") return { kind: "idle" } satisfies SyncStep;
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
        const position = {
          epoch: pulled.epoch,
          revision: pulled.through,
          changeId: pulled.throughChangeId,
        };
        const refs = [
          ...new Map(pulled.entries.map((entry) => [entityKey(entry.ref), entry.ref])).values(),
        ];
        if (pulled.head > plan.cursor.revision)
          yield* store.applySyncPage({
            accountId: binding.accountId,
            bindingId: binding.bindingId,
            through: plan.cursor,
            entities: [],
            mode: "reconciling",
            replaceSnapshot: false,
          });
        const entities = yield* hydrate(refs, position);
        if ((yield* relay.connection) !== stamp)
          return yield* new SharedContextRelayClient.SharedContextRelayCallError({
            operation: "syncOnce",
            failure: "connection-changed",
          });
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
        return pulled.through === plan.cursor.revision
          ? ({ kind: "idle" } satisfies SyncStep)
          : ({ kind: "applied", through: pulled.through, caughtUp } satisfies SyncStep);
      }
      if (pulled.reason === "epoch-changed")
        return yield* new SharedContextRelayClient.SharedContextRelayCallError({
          operation: "syncOnce",
          failure: "recovery-hold",
        });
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
        (partition.cursor !== null && page.revision < partition.cursor)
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
        if (!entities.some((entry) => entry.entity._tag === "controls"))
          return yield* new SharedContextRelayClient.SharedContextRelayCallError({
            operation: "syncOnce",
            failure: "protocol-error",
          });
        if ((yield* relay.connection) !== stamp)
          return yield* new SharedContextRelayClient.SharedContextRelayCallError({
            operation: "syncOnce",
            failure: "connection-changed",
          });
        yield* store.applySyncPage({
          accountId: binding.accountId,
          bindingId: binding.bindingId,
          through: position,
          entities,
          mode: "current",
          replaceSnapshot: true,
        });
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
    return { kind: "held", reason: "snapshot-page-limit" } satisfies SyncStep;
  });
  const step = yield* program.pipe(
    Effect.catchTags({
      SharedContextRelayCallError: Effect.fn("SharedContextWorkers.syncFailure")(function* (
        error: SharedContextRelayClient.SharedContextRelayCallError,
      ) {
        yield* applyRelayFailure(error.failure, accountId);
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
      return link.captureEnabled ? null : "capture-disabled-after-capture";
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
  | HeldRetries
> = Effect.gen(function* () {
  const store = yield* SharedContextStore.SharedContextStore;
  const relay = yield* SharedContextRelayClient.SharedContextRelayClient;
  const digests = yield* Digest.Digest;
  let accountId: AccountId | undefined;
  const program = Effect.gen(function* () {
    const waiting = (yield* store.readPartitions).find((state) => state.kind === "active");
    if (
      waiting === undefined ||
      (yield* store.pendingUploads({ accountId: waiting.accountId, limit: 1 })).length === 0
    )
      return { kind: "idle" } satisfies UploadStep;
    const retry = yield* waitingRetry("upload", waiting.accountId);
    if (retry !== undefined) return { kind: "held", reason: retry.reason } satisfies UploadStep;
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
    const stamp = yield* relay.connection;
    if (stamp === null) {
      yield* store.writePartitions(
        observeBinding(yield* store.readPartitions, { kind: "local-unlink" }),
      );
      return { kind: "idle" } satisfies UploadStep;
    }
    const binding = yield* relay.binding(appliedCursor(waiting));
    if ((yield* relay.connection) !== stamp)
      return yield* new SharedContextRelayClient.SharedContextRelayCallError({
        operation: "uploadOnce",
        failure: "connection-changed",
      });
    accountId = binding.accountId;
    yield* store.writePartitions(
      observeBinding(yield* store.readPartitions, { kind: "bound", binding }),
    );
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
    for (const item of selected) {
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
        )
          return yield* new SharedContextRelayClient.SharedContextRelayCallError({
            operation: "uploadOnce",
            failure: "integrity",
          });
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
              (error) => error.failure === "capacity" || error.failure === "integrity",
              (error) =>
                Effect.succeed(
                  error.failure === "capacity"
                    ? ({ _tag: "held", reason: "capacity" } satisfies ItemResult)
                    : ({ _tag: "rejected", reason: "integrity-mismatch" } satisfies ItemResult),
                ),
            ),
          );
        if (typeof staged !== "boolean") {
          yield* store.settleUploads({
            accountId: binding.accountId,
            results: (staged._tag === "held" ? selected : [item]).map((upload) => ({
              itemId: upload.itemId,
              result: staged,
            })),
          });
          if (staged._tag === "held") yield* holdRetry("upload", binding.accountId, staged.reason);
          return { kind: "held", reason: staged.reason } satisfies UploadStep;
        }
        if (!staged) {
          yield* holdRetry("upload", binding.accountId, "incomplete-upload");
          return { kind: "held", reason: "incomplete-upload" } satisfies UploadStep;
        }
      }
    }
    const items = selected.map((item) => item.manifest);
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
    if (receipt.items.length !== selected.length)
      return yield* new SharedContextRelayClient.SharedContextRelayCallError({
        operation: "uploadOnce",
        failure: "protocol-error",
      });
    for (const item of receipt.items) {
      const upload = selected[item.index];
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
        const upload = selected[item.index];
        return upload === undefined ? [] : [{ itemId: upload.itemId, result: item.result }];
      }),
    });
    const relayHeld = receipt.items.find((item) => item.result._tag === "held");
    if (relayHeld?.result._tag === "held")
      yield* holdRetry("upload", binding.accountId, relayHeld.result.reason);
    else yield* clearRetry("upload", binding.accountId);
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
        yield* applyRelayFailure(error.failure, accountId);
        if (accountId !== undefined && error.failure !== "relay-unreachable")
          yield* holdRetry("upload", accountId, error.failure);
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
    state.stamp === stamp ? state : { probe: wakeProbe(nowMs), stamp },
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
  | HeldRetries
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
  const program = Effect.gen(function* () {
    const stamp = yield* relay.connection;
    if (stamp === null)
      return { kind: "ineligible", reason: "relink-required" } satisfies RoutineStep;
    const bindingMatches = relay
      .binding(appliedCursor(partition))
      .pipe(
        Effect.map(
          (binding) =>
            binding.enabled &&
            binding.accountId === accountId &&
            binding.bindingId === partition.bindingId,
        ),
      );
    let journal = yield* journalStore.read(accountId);
    if (journal !== null && journal.bindingId !== partition.bindingId)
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
      if (!claimMayBeDue({ gate, waiting, observed, routineChangedAt, nowMs }))
        return { kind: "idle" } satisfies RoutineStep;
      if ((yield* runner.status)._tag !== "ready")
        return { kind: "ineligible", reason: "no-model" } satisfies RoutineStep;
      if (!(yield* bindingMatches))
        return { kind: "ineligible", reason: "binding-changed" } satisfies RoutineStep;
      const holdClaims = (askAfterMs: number, failures: number) =>
        Ref.update(claimGates, (current) =>
          new Map(current).set(accountId, {
            askAfterMs,
            routineChangedAt,
            observed,
            failures,
          }),
        );
      const failures = (gate?.failures ?? 0) + 1;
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
        bindingId: partition.bindingId,
        runId: claim.run.runId,
        claimEpoch: claim.claimEpoch,
        inputs: claim.inputs,
        result: null,
      };
      if (!(yield* journalStore.begin(journal))) return { kind: "idle" } satisfies RoutineStep;
      const hydrated = yield* relay.hydrate(
        {
          refs: claim.inputs.map((input) => ({ _tag: "source", sourceUnitId: input.sourceUnitId })),
          sourceBodies: "bounded",
        },
        stamp,
      );
      const inputs = hydrated.entities.flatMap(({ entity }) =>
        entity._tag === "source" &&
        entity.maskedText !== null &&
        claim.inputs.some((ref) => ref.sourceUnitId === entity.manifest.sourceUnitId)
          ? [{ manifest: entity.manifest, maskedText: entity.maskedText }]
          : [],
      );
      const generate = runner
        .distill({ inputs, contextRecords: claim.contextRecords })
        .pipe(Effect.map((output) => ({ kind: "generated" as const, output })));
      const renewWhileRunning = Effect.gen(function* () {
        while (true) {
          yield* Effect.sleep(Math.floor(DAY_DREAM_BOUNDS.timeoutMs / 3));
          const renewed = yield* relay.renewClaim(
            { runId: claim.run.runId, claimEpoch: claim.claimEpoch },
            stamp,
          );
          if (renewed._tag === "fenced") return { kind: "fenced" } as const;
        }
      });
      const generated = yield* Effect.raceFirst(generate, renewWhileRunning);
      if (generated.kind === "fenced") {
        yield* journalStore.clear(journal);
        return { kind: "fenced", runId: journal.runId } satisfies RoutineStep;
      }
      const output = generated.output;
      const outcomes: InputOutcome[] = [
        ...output.outcomes,
        ...claim.inputs
          .filter((ref) => !inputs.some((item) => item.manifest.sourceUnitId === ref.sourceUnitId))
          .map((input): InputOutcome => ({ input, outcome: "cancelled", reason: "deleted" })),
      ];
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
      const renewed = yield* relay.renewClaim(
        { runId: journal.runId, claimEpoch: journal.claimEpoch },
        stamp,
      );
      if (renewed._tag === "fenced") {
        yield* journalStore.clear(journal);
        return { kind: "fenced", runId: journal.runId } satisfies RoutineStep;
      }
    } else {
      if ((yield* waitingRetry("publication", accountId)) !== undefined)
        return { kind: "ineligible", reason: "publication-held" } satisfies RoutineStep;
      if (!(yield* bindingMatches))
        return { kind: "ineligible", reason: "binding-changed" } satisfies RoutineStep;
    }
    const result: PublicationEnvelope =
      journal.result ?? failedRun(journal, `shared-run:${journal.runId}:${journal.claimEpoch}`);
    if (journal.result === null && !(yield* journalStore.complete({ ...journal, result })))
      return { kind: "fenced", runId: journal.runId } satisfies RoutineStep;
    const current = yield* journalStore.read(accountId);
    if (
      current === null ||
      current.accountId !== accountId ||
      current.bindingId !== partition.bindingId ||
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
    const publicationHeld = holdRetry("publication", accountId, "publication-held").pipe(
      Effect.as({ kind: "ineligible", reason: "publication-held" } satisfies RoutineStep),
    );
    const publishRun = (envelope: PublicationEnvelope) =>
      relay
        .publish(envelope, stamp)
        .pipe(
          Effect.tapError((error) =>
            error.failure === "relay-unreachable"
              ? Effect.void
              : holdRetry("publication", accountId, error.failure),
          ),
        );
    const receipt = yield* publishRun(result);
    if (isHeld(receipt)) return yield* publicationHeld;
    yield* clearRetry("publication", accountId);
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
        yield* recordRelayFailure(error.failure, accountId);
        return { kind: "ineligible", reason: error.failure } satisfies RoutineStep;
      }),
    }),
  );
}).pipe(Effect.withSpan("SharedContextWorkers.routineOnce"));
