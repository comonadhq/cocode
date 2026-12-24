import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Hex from "effect/encoding/Hex";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import type { EnvironmentId, ProjectId, RunId, ThreadId } from "@cocode/contracts/baseSchemas";
import type { OrchestrationV2AppThread } from "@cocode/contracts/orchestrationV2";
import type { ProviderDriverKind } from "@cocode/contracts/providerInstance";
import type {
  SharedContextStatusInput,
  SharedContextStatusResult,
  SharedContextPreviewEntry,
  SharedContextPreviewResult,
  SharedContextEnqueueImportResult,
  SharedContextPreviewTextResult,
  SharedContextLocalDeletionResult,
} from "@cocode/contracts/sharedContextRpc";
import type {
  AccountControlState,
  AccountId,
  AccountRevision,
  ImportGrantId,
  ArtifactKey,
  ProjectLink,
  UnitRange,
  ProviderRootId,
  SharedProjectId,
  SourceUnitId,
  WorkScope,
  WorkScopeId,
} from "@cocode/contracts/sharedContext";
import {
  AgentProposalCommand,
  IdempotencyKey,
  ControlRequestId,
  ImportPreviewId,
  ImportGeneration,
  ContentDigest,
  SourceStreamKey,
  type SourceUnitManifest,
} from "@cocode/contracts/sharedContext";
import type {
  BriefAudience,
  CacheSnapshot,
  CachedSource,
  DeliveredRef,
  EnvelopeSpec,
  Freshness,
  RetrievalQuery,
  RetrievalResult,
  SelectedBrief,
} from "./brief.ts";
import {
  authorizeView,
  bodyStateOf,
  boundSourceCitations,
  exposureAllowed,
  resolveSourceCitation,
  selectLines,
  selectRetrieval,
  selectWithheld,
  sourceBlockReason,
} from "./brief.ts";
import type { PreviewEntry } from "@cocode/shared/sharedContext/importArtifacts";
import { bindGrant } from "@cocode/shared/sharedContext/importArtifacts";
import {
  CREDENTIAL_DETECTION_LIMITS,
  maskCredentials,
  planChunks,
} from "@cocode/shared/sharedContext/capture";
import type { PartitionHoldReason, PartitionMode } from "./sync.ts";

import type { McpInvocationScope } from "../mcp/McpInvocationContext.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as GitWorkflowService from "../git/GitWorkflowService.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ProviderSessionManager from "../orchestration-v2/ProviderSessionManager.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as DistillRunner from "./DistillRunner.ts";
import * as Store from "./SharedContextStore.ts";
import * as SharedContextWorkers from "./SharedContextWorkers.ts";
import * as Relay from "./SharedContextRelayClient.ts";
import { DeliveryId, SharedContextStoreError } from "./SharedContextTypes.ts";
import type { RelayCallFailure } from "./SharedContextRelayClient.ts";
import * as Scanner from "./imports/ProviderArtifactScanner.ts";
import type { ProviderArtifactScannerError } from "./imports/ProviderArtifactScanner.ts";
export { DeliveryId, SharedContextStoreError } from "./SharedContextTypes.ts";

export type SharedContextAvailability =
  | { readonly kind: "signed-out" }
  | { readonly kind: "relink-required" }
  | { readonly kind: "held"; readonly accountId: AccountId; readonly reason: PartitionHoldReason }
  | {
      readonly kind: "active";
      readonly accountId: AccountId;
      readonly mode: PartitionMode;
      readonly lastSyncedRevision: AccountRevision | null;
    };

export type ProjectSharedContextStatus = SharedContextStatusResult;

export interface TurnContextRequest {
  readonly runId: RunId;
  readonly currentRequestText: string;
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  readonly driver: ProviderDriverKind;
  readonly turnKind: "ordinary" | "native-command";
  readonly audience: BriefAudience;
  readonly branch: string | null;
  readonly defaultBranch?: string | null;
  readonly explicitWorkScope: WorkScopeId | null;
  readonly envelope: EnvelopeSpec;
  readonly maxBytes: number;
  readonly reservedBytes?: number;
  readonly providerContext?: string;
}

export const FRESH_VIEW_BUDGET_MS = { turn: 800, retrieve: 2_000, propose: 2_000 } as const;
export type FreshViewCaller = keyof typeof FRESH_VIEW_BUDGET_MS | "status-check";

export type FreshView =
  | {
      readonly kind: "none";
      readonly reason: "signed-out" | "partition-held" | "not-linked" | "no-cache";
      readonly accountId?: AccountId;
      readonly partition?: Store.ActivePartitionState;
    }
  | {
      readonly kind: "withheld";
      readonly reason: "sync-pending";
      readonly accountId: AccountId;
      readonly partition: Store.ActivePartitionState;
      readonly applied: AccountRevision | null;
      readonly observedHead: AccountRevision;
      readonly link: ProjectLink | null;
      readonly controls: AccountControlState | null;
    }
  | {
      readonly kind: "view";
      readonly accountId: AccountId;
      readonly partition: Store.ActivePartitionState;
      readonly link: ProjectLink;
      readonly cache: CacheSnapshot;
      readonly defaultBranch?: string | null | undefined;
      readonly freshness: Freshness;
    };

export type TurnContextDecision =
  | {
      readonly kind: "deliver";
      readonly deliveryId: DeliveryId;
      readonly text: string;
      readonly delivered: ReadonlyArray<DeliveredRef>;
    }
  | { readonly kind: "defer"; readonly deliveryId: DeliveryId; readonly reason: "native-command" }
  | {
      readonly kind: "none";
      readonly reason:
        | "no-match"
        | "already-delivered"
        | "not-linked"
        | "exposure-off"
        | "signed-out";
    }
  | {
      readonly kind: "unavailable";
      readonly deliveryId: DeliveryId;
      readonly reason:
        | Extract<SelectedBrief, { kind: "unavailable" }>["reason"]
        | "no-cache"
        | "partition-held"
        | "sync-pending";
    };

export type DeliveryEvent =
  | { readonly kind: "sent"; readonly deliveryId: DeliveryId }
  | { readonly kind: "send-refused"; readonly deliveryId: DeliveryId }
  | { readonly kind: "budget-refused"; readonly deliveryId: DeliveryId }
  | { readonly kind: "provider-reset"; readonly threadId: ThreadId };

export type BodyRead =
  | { readonly kind: "available"; readonly manifest: SourceUnitManifest; readonly text: string }
  | { readonly kind: "too-large"; readonly byteLength: number }
  | {
      readonly kind: "unavailable";
      readonly reason: "deleted" | "stale" | "held" | "offline";
    };

export type RetrievalOutcome =
  | RetrievalResult
  | {
      readonly kind: "unavailable-for-caller";
      readonly reason: "external-client" | "peer-link" | "no-thread";
    }
  | {
      readonly kind: "context-unavailable";
      readonly reason:
        | "not-linked"
        | "exposure-off"
        | "partition-held"
        | "no-cache"
        | "sync-pending";
    };

export type ProposalOutcome =
  | { readonly kind: "pending-user-decision"; readonly requestId: ControlRequestId }
  | {
      readonly kind: "unavailable";
      readonly reason:
        | RelayCallFailure
        | "partition-held"
        | "not-linked"
        | "exposure-off"
        | "no-cache"
        | "sync-pending";
    }
  | {
      readonly kind: "unavailable-for-caller";
      readonly reason: "external-client" | "peer-link" | "no-thread";
    };

export type ImportPreviewEntry = SharedContextPreviewEntry;
export type ImportPreviewView = Extract<SharedContextPreviewResult, { readonly kind: "preview" }>;
export type ImportUnavailableReason =
  | RelayCallFailure
  | ProviderArtifactScannerError["reason"]
  | "not-linked"
  | "partition-held"
  | "no-cache"
  | "root-not-granted";
export type ImportPreviewOutcome = SharedContextPreviewResult;
export type SelectedImportOutcome = SharedContextEnqueueImportResult;
export type ImportPreviewTextOutcome = SharedContextPreviewTextResult;

export type LocalDeletionDisclosure = SharedContextLocalDeletionResult;

export class SharedContext extends Context.Service<
  SharedContext,
  {
    readonly status: (
      input: typeof SharedContextStatusInput.Type,
    ) => Effect.Effect<ProjectSharedContextStatus, SharedContextStoreError>;
    readonly prepareTurnContext: (
      request: TurnContextRequest,
    ) => Effect.Effect<TurnContextDecision, SharedContextStoreError>;
    readonly recordDelivery: (event: DeliveryEvent) => Effect.Effect<void, SharedContextStoreError>;
    readonly sourceBody: (input: {
      readonly projectId: ProjectId;
      readonly sourceUnitId: SourceUnitId;
    }) => Effect.Effect<BodyRead, SharedContextStoreError>;
    readonly retrieve: (
      scope: McpInvocationScope,
      query: RetrievalQuery,
    ) => Effect.Effect<
      RetrievalOutcome,
      SharedContextStoreError,
      ProviderSessionManager.ProviderSessionManagerV2
    >;
    readonly propose: (
      scope: McpInvocationScope,
      command: AgentProposalCommand,
    ) => Effect.Effect<
      ProposalOutcome,
      SharedContextStoreError,
      ProviderSessionManager.ProviderSessionManagerV2
    >;
    readonly previewImport: (input: {
      readonly rootId: ProviderRootId;
      readonly projectId: ProjectId;
      readonly continuation?: string | undefined;
    }) => Effect.Effect<ImportPreviewOutcome, SharedContextStoreError>;
    readonly enqueueImport: (input: {
      readonly previewId: ImportPreviewId;
      readonly importGrantId: ImportGrantId;
    }) => Effect.Effect<SelectedImportOutcome, SharedContextStoreError>;
    readonly previewText: (input: {
      readonly previewId: ImportPreviewId;
      readonly artifactKey: ArtifactKey;
      readonly offset: number;
      readonly maxBytes: number;
    }) => Effect.Effect<ImportPreviewTextOutcome, SharedContextStoreError>;
    readonly localDeletionEffect: (
      target:
        | { readonly kind: "thread"; readonly threadId: ThreadId; readonly accountId?: AccountId }
        | {
            readonly kind: "project";
            readonly projectId: ProjectId;
            readonly accountId?: AccountId;
          },
    ) => Effect.Effect<LocalDeletionDisclosure, SharedContextStoreError>;
    readonly removeHeldPartition: (input: {
      readonly accountId: AccountId;
    }) => Effect.Effect<void, SharedContextStoreError>;
  }
>()("cocode/sharedContext/SharedContext") {}

function selectedWorkScope(
  cache: CacheSnapshot | null,
  environmentId: EnvironmentId,
  projectId: ProjectId,
  explicit: WorkScopeId | null,
): WorkScopeId | null {
  if (explicit !== null || cache === null) return explicit;
  const link = cache.links.find(
    (item) =>
      item.environmentId === environmentId &&
      item.localProjectId === projectId &&
      item.state === "active",
  );
  if (link === undefined) return null;
  return (
    cache.controls.workScopeSelections?.find(
      (item) =>
        item.environmentId === environmentId &&
        item.localProjectId === projectId &&
        item.sharedProjectId === link.sharedProjectId &&
        item.linkGeneration === link.generation,
    )?.workScopeId ?? null
  );
}

const contextKeyFor = Schema.encodeSync(
  Schema.fromJsonString(
    Schema.Struct({
      driver: Schema.String,
      providerContext: Schema.NullOr(Schema.String),
      branch: Schema.NullOr(Schema.String),
      sharedProjectId: Schema.NullOr(Schema.String),
      linkGeneration: Schema.NullOr(Schema.Number),
      scope: Schema.NullOr(Schema.String),
    }),
  ),
);

const candidateHasForeignBranchMatch = (
  cache: CacheSnapshot,
  input: {
    readonly sharedProjectId: SharedProjectId;
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
    readonly branch: string;
  },
): boolean => {
  const scopes = new Map<WorkScopeId, WorkScope>();
  for (const record of cache.records) {
    if (
      record.body._tag === "working-snapshot" &&
      record.body.workScope.sharedProjectId === input.sharedProjectId &&
      !scopes.has(record.body.workScope.workScopeId)
    )
      scopes.set(record.body.workScope.workScopeId, record.body.workScope);
  }
  for (const source of cache.sources) {
    const scope = source.manifest.workScope;
    if (
      scope !== undefined &&
      scope.sharedProjectId === input.sharedProjectId &&
      !scopes.has(scope.workScopeId)
    )
      scopes.set(scope.workScopeId, scope);
  }
  const own = [...scopes.values()].filter(
    (scope) => scope.environmentId === input.environmentId && scope.threadId === input.threadId,
  );
  if (own.length === 1) return false;
  return [...scopes.values()].some((scope) => scope.branch === input.branch);
};
const sameDelivered = (
  left: ReadonlyArray<DeliveredRef>,
  right: ReadonlyArray<DeliveredRef>,
): boolean =>
  left.length === right.length &&
  left.every((ref, index) => {
    const other = right[index];
    return ref.kind === "record"
      ? other?.kind === "record" &&
          ref.ref.recordId === other.ref.recordId &&
          ref.ref.revision === other.ref.revision
      : other?.kind === "source" && ref.sourceUnitId === other.sourceUnitId;
  });

const isAgentProposalCommand = Schema.is(AgentProposalCommand);

const IMPORT_PREVIEW_RESPONSE_MAX_BYTES = 131_072;
const encodePreviewResponse = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const pageMaskedText = (text: string, offset: number, maxBytes: number) => {
  const bytes = new TextEncoder().encode(text);
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    offset > bytes.length ||
    !Number.isSafeInteger(maxBytes) ||
    maxBytes <= 0 ||
    maxBytes > 65_536
  )
    return null;
  const continuation = (index: number) => {
    const byte = bytes[index];
    return byte !== undefined && (byte & 0xc0) === 0x80;
  };
  if (continuation(offset)) return null;
  let end = Math.min(bytes.length, offset + maxBytes);
  while (end > offset && continuation(end)) end -= 1;
  if (end === offset && offset !== bytes.length) return null;
  return {
    maskedText: new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(offset, end)),
    nextOffset: end === bytes.length ? null : end,
    maskedByteLength: bytes.length,
  };
};
const previewRanges = (entry: PreviewEntry): ReadonlyArray<UnitRange> => {
  switch (entry.parsed.kind) {
    case "memory":
      return entry.parsed.entries.map((item) => item.range);
    case "plan":
      return entry.parsed.sections.map((item) => item.range);
    case "transcript":
      return entry.parsed.turns.map((item) => item.range);
    case "project-reference":
      return [
        {
          first: 0,
          last: Math.max(
            0,
            entry.reviewedText.split("\n").length - (entry.reviewedText.endsWith("\n") ? 2 : 1),
          ),
        },
      ];
    case "unsupported":
      return [];
    default: {
      const unhandled: never = entry.parsed;
      return unhandled;
    }
  }
};

const make = Effect.gen(function* () {
  const store = yield* Store.SharedContextStore;
  const identity = yield* ServerEnvironment.ServerEnvironmentIdentity;
  const digests = yield* Digest.Digest;
  const random = yield* SecureRandom.SecureRandom;
  const relay = yield* Relay.SharedContextRelayClient;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const scanner = yield* Scanner.ProviderArtifactScanner;
  const projects = yield* Effect.serviceOption(ProjectService.ProjectService);
  const projectStore = yield* Effect.serviceOption(ProjectStore.ProjectStoreV2);
  const gitWorkflow = yield* Effect.serviceOption(GitWorkflowService.GitWorkflowService);
  const runner = yield* Effect.serviceOption(DistillRunner.DistillRunner);
  const lookupDefaultBranch = Effect.fn("SharedContext.lookupDefaultBranch")(function* (
    localProjectId: ProjectId,
    worktreePath?: string | null,
  ) {
    if (Option.isNone(gitWorkflow)) return null;
    let cwd = worktreePath ?? null;
    if (cwd === null && Option.isSome(projectStore)) {
      const project = yield* projectStore.value
        .get(localProjectId)
        .pipe(Effect.catchCause(() => Effect.succeedNone));
      cwd = Option.isSome(project) ? project.value.workspaceRoot : null;
    }
    if (cwd === null) return null;
    const resolved = cwd;
    return yield* gitWorkflow.value.resolvePrimaryRemoteName(resolved).pipe(
      Effect.flatMap((remoteName) =>
        gitWorkflow.value.resolveDefaultBranchName(resolved, remoteName),
      ),
      Effect.catchCause(() => Effect.succeed(null)),
    );
  });
  const resolveDefaultBranch = Effect.fn("SharedContext.resolveDefaultBranch")(function* (input: {
    readonly explicit: string | null | undefined;
    readonly cache: CacheSnapshot;
    readonly sharedProjectId: SharedProjectId;
    readonly environmentId: EnvironmentId;
    readonly localProjectId: ProjectId;
    readonly threadId: ThreadId;
    readonly branch: string | null;
    readonly explicitWorkScope: WorkScopeId | null;
    readonly worktreePath?: string | null;
  }) {
    if (input.explicit !== undefined) return input.explicit;
    if (input.branch === null || input.explicitWorkScope !== null) return null;
    if (
      !candidateHasForeignBranchMatch(input.cache, {
        sharedProjectId: input.sharedProjectId,
        environmentId: input.environmentId,
        threadId: input.threadId,
        branch: input.branch,
      })
    )
      return null;
    return yield* lookupDefaultBranch(input.localProjectId, input.worktreePath);
  });
  const scope = yield* Effect.scope;
  const services = yield* Effect.context<Effect.Services<typeof SharedContextWorkers.syncOnce>>();
  const synchronize = SharedContextWorkers.syncOnce.pipe(Effect.provide(services));
  const readLastSyncProbe = SharedContextWorkers.lastSyncProbe.pipe(Effect.provide(services));
  interface InFlightSync {
    readonly key: string;
    readonly stamp: Relay.RelayConnectionStamp | null;
    readonly done: Deferred.Deferred<SharedContextWorkers.SyncStep, SharedContextStoreError>;
    readonly fiber: Ref.Ref<Fiber.Fiber<void, never> | null>;
  }
  const inFlight = yield* Ref.make<InFlightSync | null>(null);
  const partitionKey = (
    partition: Store.ActivePartitionState | null,
    stamp: Relay.RelayConnectionStamp | null,
  ): string =>
    partition === null
      ? `uninitialized:${stamp ?? "none"}`
      : `${partition.accountId}:${partition.bindingId}:${partition.epoch ?? "null"}:${stamp ?? "none"}`;
  const startOrJoinSync = Effect.fn("SharedContext.startOrJoinSync")(function* (
    key: string,
    stamp: Relay.RelayConnectionStamp | null,
  ) {
    return yield* Effect.uninterruptible(
      Effect.gen(function* () {
        while (true) {
          const existing = yield* Ref.get(inFlight);
          if (existing !== null && existing.key === key && existing.stamp === stamp)
            return existing.done;
          if (existing !== null) {
            const removed = yield* Ref.modify(inFlight, (current) =>
              current === existing ? ([true, null] as const) : ([false, current] as const),
            );
            if (removed) {
              const existingFiber = yield* Ref.get(existing.fiber);
              if (existingFiber !== null) yield* Fiber.interrupt(existingFiber);
            }
            continue;
          }
          const done = yield* Deferred.make<
            SharedContextWorkers.SyncStep,
            SharedContextStoreError
          >();
          const startGate = yield* Deferred.make<void>();
          const fiberRef = yield* Ref.make<Fiber.Fiber<void, never> | null>(null);
          const entry: InFlightSync = { key, stamp, done, fiber: fiberRef };
          const installed = yield* Ref.modify(inFlight, (current) =>
            current === null ? ([true, entry] as const) : ([false, current] as const),
          );
          if (!installed) continue;
          const runSync = Effect.gen(function* () {
            yield* Deferred.await(startGate);
            let lastStep: SharedContextWorkers.SyncStep = { kind: "idle" };
            while (true) {
              const step = yield* synchronize;
              lastStep = step;
              if (step.kind === "applied" && !step.caughtUp) continue;
              if (step.kind === "snapshot-page" && !step.done) continue;
              return lastStep;
            }
          });
          const fiber = yield* runSync.pipe(
            Effect.interruptible,
            Effect.exit,
            Effect.flatMap((exit) =>
              Effect.gen(function* () {
                yield* Ref.update(inFlight, (current) => (current === entry ? null : current));
                yield* Deferred.done(done, exit);
              }),
            ),
            Effect.forkIn(scope),
          );
          yield* Ref.set(fiberRef, fiber);
          yield* Deferred.succeed(startGate, undefined);
          return done;
        }
      }),
    );
  });
  const resolveFreshView = Effect.fn("SharedContext.freshView")(function* (input: {
    readonly caller: FreshViewCaller;
    readonly turn?: Store.TurnReadHint;
    readonly environmentId: EnvironmentId;
    readonly projectId: ProjectId;
  }) {
    const stamp = yield* relay.connection.pipe(
      Effect.catchTags({ SharedContextRelayCallError: () => Effect.succeed(null) }),
    );
    const { partition, observedHead } = yield* store.readActivePartition;
    const nowMs = yield* Clock.currentTimeMillis;
    const lastProbe = yield* readLastSyncProbe;
    const canSkipSync =
      input.caller !== "status-check" &&
      partition !== null &&
      partition.mode === "current" &&
      partition.epoch !== null &&
      partition.cursor !== null &&
      stamp !== null &&
      (yield* Ref.get(inFlight)) === null &&
      !Store.knownHeadAhead({
        applied: partition.cursor,
        bindingId: partition.bindingId,
        epoch: partition.epoch,
        observed: observedHead,
      }) &&
      lastProbe !== null &&
      lastProbe.stamp === stamp &&
      lastProbe.accountId === partition.accountId &&
      lastProbe.bindingId === partition.bindingId &&
      lastProbe.epoch === partition.epoch &&
      nowMs - lastProbe.atMs < SharedContextWorkers.PROBE_MIN_MS;
    let step: SharedContextWorkers.SyncStep | null = null;
    if (!canSkipSync) {
      const done = yield* startOrJoinSync(partitionKey(partition, stamp), stamp);
      const budgetMs = input.caller === "status-check" ? null : FRESH_VIEW_BUDGET_MS[input.caller];
      const waited =
        budgetMs === null
          ? yield* Deferred.await(done).pipe(Effect.asSome)
          : yield* Deferred.await(done).pipe(Effect.timeoutOption(budgetMs));
      step = Option.getOrNull(waited);
    }
    const destination = { environmentId: input.environmentId, localProjectId: input.projectId };
    const turn = input.turn;
    let defaultBranch = turn?.defaultBranch;
    let snapshot = yield* store.readFreshSnapshot({
      ...destination,
      turn: turn === undefined ? undefined : { ...turn, probeDefaultBranch: true },
    });
    if (snapshot.kind === "view" && snapshot.branchCandidate && turn !== undefined) {
      defaultBranch = yield* lookupDefaultBranch(input.projectId);
      if (defaultBranch !== null && turn.branch !== defaultBranch)
        snapshot = yield* store.readFreshSnapshot({
          ...destination,
          turn: { ...turn, defaultBranch },
        });
    }
    let view: FreshView;
    switch (snapshot.kind) {
      case "signed-out":
        view = { kind: "none", reason: "signed-out" };
        break;
      case "partition-held":
        view = { kind: "none", reason: "partition-held", accountId: snapshot.accountId };
        break;
      case "no-cache":
        view = {
          kind: "none",
          reason: "no-cache",
          accountId: snapshot.accountId,
          partition: snapshot.partition,
        };
        break;
      case "not-linked":
        view = {
          kind: "none",
          reason: "not-linked",
          accountId: snapshot.accountId,
          partition: snapshot.partition,
        };
        break;
      case "withheld":
        view = {
          kind: "withheld",
          reason: "sync-pending",
          accountId: snapshot.accountId,
          partition: snapshot.partition,
          applied: snapshot.applied,
          observedHead: snapshot.observedHead,
          link: snapshot.link,
          controls: snapshot.controls,
        };
        break;
      case "view": {
        const cursor = snapshot.partition.cursor;
        if (cursor === null) {
          view = {
            kind: "none",
            reason: "no-cache",
            accountId: snapshot.accountId,
            partition: snapshot.partition,
          };
          break;
        }
        const freshness: Freshness =
          snapshot.partition.mode === "current"
            ? { kind: "current", revision: cursor }
            : { kind: "stale", reason: "relay-unreachable", lastSyncedRevision: cursor };
        view = {
          kind: "view",
          accountId: snapshot.accountId,
          partition: snapshot.partition,
          link: snapshot.link,
          cache: snapshot.cache,
          defaultBranch,
          freshness,
        };
        break;
      }
      default: {
        const unhandled: never = snapshot;
        return unhandled;
      }
    }
    return { view, step } as const;
  });
  const newDeliveryId = random.randomBytes(24).pipe(
    Effect.map((bytes) => DeliveryId.make(`shared-context:${Hex.encode(bytes)}`)),
    Effect.mapError((cause) => new SharedContextStoreError({ operation: "deliveryId", cause })),
  );
  const principal = Effect.fn("SharedContext.threadPrincipal")(function* (
    scope: McpInvocationScope,
  ) {
    if (scope.client !== undefined)
      return {
        kind: "unavailable-for-caller",
        reason: scope.client.linked === true ? "peer-link" : "external-client",
      } as const;
    if (
      scope.thread === undefined ||
      !scope.capabilities.has("orchestration") ||
      scope.environmentId !== (yield* identity.getEnvironmentId)
    )
      return { kind: "unavailable-for-caller", reason: "no-thread" } as const;
    const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
    const thread = scope.thread;
    const owner = manager
      .acquireMcpCaller({
        threadId: thread.threadId,
        credentialId: thread.providerSessionId,
        providerInstanceId: thread.providerInstanceId,
      })
      .pipe(Effect.option);
    const live = yield* Effect.scoped(owner);
    if (Option.isNone(live))
      return { kind: "unavailable-for-caller", reason: "no-thread" } as const;
    const projection = yield* projections
      .getThreadProjection(thread.threadId)
      .pipe(
        Effect.mapError(
          (cause) => new SharedContextStoreError({ operation: "threadPrincipal", cause }),
        ),
      );
    const host = projection.providerThreads.find(
      (candidate) =>
        candidate.providerSessionId === live.value.providerSessionId &&
        candidate.driver === live.value.driver &&
        candidate.providerInstanceId === thread.providerInstanceId &&
        candidate.appThreadId === thread.threadId &&
        candidate.status !== "closed" &&
        candidate.status !== "archived" &&
        candidate.status !== "error",
    );
    if (
      projection.thread.deletedAt !== null ||
      projection.thread.archivedAt !== null ||
      host === undefined
    )
      return { kind: "unavailable-for-caller", reason: "no-thread" } as const;
    const now = yield* DateTime.now;
    const share = projection.thread.guestShare;
    const run = [...projection.runs]
      .filter(
        (candidate) =>
          candidate.providerThreadId === host.id &&
          (candidate.status === "running" ||
            candidate.status === "waiting" ||
            candidate.status === "starting"),
      )
      .sort((left, right) => right.ordinal - left.ordinal)[0];
    const message =
      run === undefined
        ? undefined
        : projection.messages.find((candidate) => candidate.id === run.userMessageId);
    const audience: BriefAudience =
      share !== undefined &&
      share !== null &&
      Date.parse(share.expiresAt) > DateTime.toEpochMillis(now)
        ? { kind: "guest-shared-thread", threadId: projection.thread.id }
        : message?.scheduledTaskId !== undefined
          ? {
              kind: "webhook-task",
              threadId: projection.thread.id,
              scheduledTaskId: message.scheduledTaskId,
            }
          : { kind: "private-thread", threadId: projection.thread.id };
    const acquireCurrentOwner = owner.pipe(
      Effect.map(
        (current) =>
          Option.isSome(current) &&
          current.value.providerSessionId === live.value.providerSessionId,
      ),
    );
    return {
      kind: "principal",
      projection,
      driver: host.driver,
      audience,
      acquireCurrentOwner,
    } as const;
  });
  const hydrateSourceBody = Effect.fn("SharedContext.hydrateSourceBody")(function* (input: {
    readonly partition: Store.ActivePartitionState;
    readonly link: ProjectLink;
    readonly source: CachedSource;
  }) {
    const { partition, link, source } = input;
    const state = bodyStateOf(source);
    if (state.kind === "cached")
      return {
        kind: "available",
        manifest: source.manifest,
        text: state.maskedText,
      } satisfies BodyRead;
    if (state.kind === "too-large")
      return { kind: "too-large", byteLength: state.byteLength } satisfies BodyRead;
    if (partition.epoch === null) return { kind: "unavailable", reason: "held" } satisfies BodyRead;
    const stamp = yield* relay.connection.pipe(
      Effect.catchTags({ SharedContextRelayCallError: () => Effect.succeed(null) }),
    );
    if (stamp === null) return { kind: "unavailable", reason: "offline" } satisfies BodyRead;
    const witness: Store.BodyFetchWitness = {
      bindingId: partition.bindingId,
      accountId: partition.accountId,
      epoch: partition.epoch,
      sourceUnitId: source.manifest.sourceUnitId,
      changedAt: source.changedAt,
      contentDigest: source.manifest.contentDigest,
      byteLength: source.manifest.byteLength,
      link: {
        environmentId: link.environmentId,
        localProjectId: link.localProjectId,
        sharedProjectId: link.sharedProjectId,
        generation: link.generation,
      },
    };
    const fetched = yield* relay
      .hydrate(
        {
          refs: [{ _tag: "source", sourceUnitId: source.manifest.sourceUnitId }],
          sourceBodies: "bounded",
        },
        stamp,
      )
      .pipe(
        Effect.map((result) => ({ kind: "ok" as const, result })),
        Effect.catchTags({
          SharedContextRelayCallError: (error) =>
            SharedContextWorkers.recordRelayFailure(error.failure).pipe(
              Effect.provide(services),
              Effect.as({ kind: "error" as const, failure: error.failure }),
            ),
        }),
      );
    if (fetched.kind === "error") {
      const held =
        fetched.failure === "authority-revoked" ||
        fetched.failure === "relink-required" ||
        fetched.failure === "recovery-hold" ||
        fetched.failure === "not-enabled";
      return { kind: "unavailable", reason: held ? "held" : "offline" } satisfies BodyRead;
    }
    const hydrated = fetched.result;
    const entry =
      hydrated.entities.find(
        ({ entity }) =>
          entity._tag === "tombstone" &&
          entity.ref._tag === "source" &&
          entity.ref.sourceUnitId === source.manifest.sourceUnitId,
      ) ??
      hydrated.entities.find(
        ({ entity }) =>
          entity._tag === "source" && entity.manifest.sourceUnitId === source.manifest.sourceUnitId,
      ) ??
      hydrated.entities[0];
    if (entry === undefined) return { kind: "unavailable", reason: "stale" } satisfies BodyRead;
    const verdict = yield* store.storeHydratedBody({
      witness,
      responseEpoch: hydrated.epoch,
      entity: entry.entity,
      changedAt: entry.changedAt,
    });
    if (verdict.kind === "store")
      return {
        kind: "available",
        manifest: source.manifest,
        text: verdict.maskedText,
      } satisfies BodyRead;
    if (entry.entity._tag === "tombstone") {
      yield* startOrJoinSync(partitionKey(partition, stamp), stamp);
      return { kind: "unavailable", reason: "deleted" } satisfies BodyRead;
    }
    switch (verdict.reason) {
      case "tombstone":
      case "deleted":
        return { kind: "unavailable", reason: "deleted" } satisfies BodyRead;
      case "too-large":
        return { kind: "too-large", byteLength: source.manifest.byteLength } satisfies BodyRead;
      case "binding-changed":
      case "account-changed":
      case "partition-held":
        return { kind: "unavailable", reason: "held" } satisfies BodyRead;
      case "head-ahead":
        yield* startOrJoinSync(partitionKey(partition, stamp), stamp);
        return { kind: "unavailable", reason: "stale" } satisfies BodyRead;
      case "row-changed":
      case "suppressed":
      case "link-changed":
      case "epoch-changed":
      case "other-source":
      case "revision-changed":
      case "not-returned":
      case "digest-mismatch":
      case "length-mismatch":
        return { kind: "unavailable", reason: "stale" } satisfies BodyRead;
      default: {
        const unhandled: never = verdict.reason;
        return unhandled;
      }
    }
  });
  const importContext = Effect.fn("SharedContext.importContext")(function* (
    requireOnline: boolean,
  ) {
    yield* synchronize;
    const active = (yield* store.readPartitions).filter((state) => state.kind === "active");
    const partition = active.length === 1 ? active[0] : undefined;
    if (partition === undefined || partition.kind !== "active")
      return { kind: "unavailable", reason: "partition-held" } as const;
    if (requireOnline && partition.mode === "relay-unreachable")
      return { kind: "unavailable", reason: "relay-unreachable" } as const;
    const cache = yield* store.cacheSnapshot({
      accountId: partition.accountId,
      sharedProjectId: null,
    });
    if (cache === null || partition.cursor === null)
      return { kind: "unavailable", reason: "no-cache" } as const;
    return {
      kind: "ready",
      partition,
      cache,
      atRevision: partition.cursor,
      environmentId: yield* identity.getEnvironmentId,
    } as const;
  });
  const readProjectMemoryDelivery = Effect.fn("SharedContext.readProjectMemoryDelivery")(function* (
    fresh: Extract<FreshView, { kind: "view" | "withheld" }>,
    environmentId: EnvironmentId,
    projectId: ProjectId,
    thread: OrchestrationV2AppThread,
    memoryRunId: RunId,
  ) {
    const { accountId, partition, link } = fresh;
    const threadId = thread.id;
    const receipt = yield* store.readDelivery({ accountId, threadId, turnOnly: true });
    const turn = receipt?.turn;
    if (
      receipt?.channel !== "turn" ||
      turn?.runId !== memoryRunId ||
      link === null ||
      turn.projectId !== projectId ||
      turn.sharedProjectId !== link.sharedProjectId ||
      turn.linkGeneration !== link.generation ||
      turn.bindingId !== partition.bindingId ||
      turn.epoch !== partition.epoch
    )
      return;
    const destination = { threadId, runId: turn.runId };
    if (
      fresh.kind === "withheld" ||
      partition.mode !== "current" ||
      partition.cursor === null ||
      (receipt.atRevision !== null && receipt.atRevision > partition.cursor)
    )
      return { ...destination, kind: "sync-pending" } as const;
    const audience: BriefAudience =
      turn.scheduledTaskId !== undefined
        ? { kind: "webhook-task", threadId, scheduledTaskId: turn.scheduledTaskId }
        : thread.guestShare != null &&
            Date.parse(thread.guestShare.expiresAt) > DateTime.toEpochMillis(yield* DateTime.now)
          ? { kind: "guest-shared-thread", threadId }
          : { kind: "private-thread", threadId };
    if (!exposureAllowed(fresh.cache.controls, { environmentId, audience }))
      return { ...destination, kind: "exposure-off" } as const;
    if (turn.reason !== undefined) return { ...destination, kind: turn.reason };
    if (receipt.state !== "delivered") return { ...destination, kind: "not-sent" } as const;
    if (turn.memories.length === 0) return { ...destination, kind: "no-match" } as const;
    const explicitWorkScope = selectedWorkScope(fresh.cache, environmentId, projectId, null);
    const defaultBranch = yield* resolveDefaultBranch({
      explicit: fresh.defaultBranch,
      cache: fresh.cache,
      sharedProjectId: link.sharedProjectId,
      environmentId,
      localProjectId: projectId,
      threadId,
      branch: thread.branch,
      explicitWorkScope,
    });
    const view = authorizeView(fresh.cache, {
      accountId,
      bindingId: partition.bindingId,
      caller: "thread",
      environmentId,
      localProjectId: projectId,
      audience,
      branch: thread.branch,
      defaultBranch,
      explicitWorkScope,
    });
    if (view.kind !== "view") return;
    const memories = turn.memories.map((ref) => {
      const record = view.view.records.find(
        (item) =>
          item.scope === "project" &&
          (item.authority === "memory" || item.authority === "correction") &&
          item.ref.recordId === ref.recordId &&
          item.ref.revision === ref.revision,
      );
      return {
        ref,
        statement:
          record === undefined
            ? null
            : maskCredentials(record.text, { detectors: [], marks: [] }).text,
      };
    });
    return { ...destination, kind: "sent", memories } as const;
  });

  return SharedContext.of({
    status: Effect.fn("SharedContext.status")(function* (input) {
      const environmentId = yield* identity.getEnvironmentId;
      const thread =
        input.memoryRunId === undefined ||
        input.threadId === undefined ||
        input.accountId === undefined
          ? null
          : yield* projections
              .findThread(input.threadId)
              .pipe(
                Effect.mapError(
                  (cause) => new SharedContextStoreError({ operation: "receiptThread", cause }),
                ),
              );
      const { view: fresh, step } = yield* resolveFreshView({
        caller: "status-check",
        ...(thread === null
          ? {}
          : { turn: { threadId: thread.id, branch: thread.branch, explicitWorkScope: null } }),
        environmentId,
        projectId: input.projectId,
      });
      const states = yield* store.readPartitions;
      const active = states.filter((state) => state.kind === "active");
      const partition =
        fresh.kind === "view" || fresh.kind === "withheld"
          ? fresh.partition
          : active.length === 1
            ? active[0]
            : (states.find((state) => state.accountId === input.accountId) ?? states[0]);
      const availability: SharedContextAvailability =
        step?.kind === "relay-failed" && step.failure === "relink-required"
          ? { kind: "relink-required" }
          : partition === undefined
            ? { kind: "signed-out" }
            : partition.kind === "held"
              ? { kind: "held", accountId: partition.accountId, reason: partition.reason }
              : {
                  kind: "active",
                  accountId: partition.accountId,
                  mode: partition.mode,
                  lastSyncedRevision: partition.cursor,
                };
      let link: ProjectLink | undefined;
      let capturePaused: boolean | undefined;
      let cache: CacheSnapshot | null = null;
      if (fresh.kind === "view") {
        link = fresh.link;
        capturePaused = fresh.cache.controls.capturePaused;
        cache = fresh.cache;
      } else if (fresh.kind === "withheld") {
        link = fresh.link ?? undefined;
        capturePaused = fresh.controls?.capturePaused;
      } else if (partition !== undefined) {
        cache = yield* store.cacheSnapshot({
          accountId: partition.accountId,
          sharedProjectId: null,
        });
        link = cache?.links.find(
          (candidate) =>
            candidate.localProjectId === input.projectId &&
            candidate.environmentId === environmentId &&
            candidate.state === "active",
        );
        capturePaused = cache?.controls.capturePaused;
      }
      let threadCapture: SharedContextStatusResult["threadCapture"];
      if (
        input.threadId !== undefined &&
        availability.kind === "active" &&
        fresh.kind !== "withheld" &&
        partition?.kind === "active" &&
        partition.mode === "current" &&
        partition.cursor !== null &&
        (input.accountId === undefined || input.accountId === partition.accountId) &&
        cache !== null
      ) {
        const policy = cache.threadCapturePolicies?.find(
          (candidate) =>
            candidate.environmentId === environmentId && candidate.threadId === input.threadId,
        );
        if (policy !== undefined) {
          threadCapture = {
            threadId: input.threadId,
            excluded: policy.excluded,
            appliedAt: policy.changedAt,
            bindingId: partition.bindingId,
            ...(partition.epoch === null ? {} : { epoch: partition.epoch }),
          };
        } else if (cache.controlsChangedAt !== undefined && cache.controlsChangedAt > 0) {
          threadCapture = {
            threadId: input.threadId,
            excluded: false,
            appliedAt: cache.controlsChangedAt,
            bindingId: partition.bindingId,
            ...(partition.epoch === null ? {} : { epoch: partition.epoch }),
          };
        }
      }
      const projectMemoryDelivery =
        input.memoryRunId !== undefined &&
        thread !== null &&
        thread.projectId === input.projectId &&
        thread.deletedAt === null &&
        fresh.kind !== "none" &&
        availability.kind === "active" &&
        input.accountId === fresh.accountId
          ? yield* readProjectMemoryDelivery(
              fresh,
              environmentId,
              input.projectId,
              thread,
              input.memoryRunId,
            )
          : undefined;
      const localProjects = Option.isNone(projects)
        ? []
        : (yield* projects.value
            .listShells()
            .pipe(
              Effect.mapError(
                (cause) => new SharedContextStoreError({ operation: "localProjects", cause }),
              ),
            )).map((project) => ({ localProjectId: project.id, name: project.title }));
      return {
        projectId: input.projectId,
        availability,
        localProjects,
        distillOffers: [],
        ...(Option.isNone(runner) ? {} : { dayDream: yield* runner.value.status }),
        relayUnreachable: step?.kind === "relay-unreachable",
        link:
          link === undefined
            ? { kind: "unlinked" }
            : {
                kind: "linked",
                sharedProjectId: link.sharedProjectId,
                captureEnabled: link.captureEnabled && capturePaused === false,
              },
        ...(threadCapture === undefined ? {} : { threadCapture }),
        ...(projectMemoryDelivery === undefined ? {} : { projectMemoryDelivery }),
        uploads:
          partition === undefined
            ? { pending: 0, held: [], rejected: 0, rejectedReasons: [] }
            : yield* store.uploadSummary({ accountId: partition.accountId }),
      };
    }),
    prepareTurnContext: Effect.fn("SharedContext.prepareTurnContext")(function* (request) {
      const environmentId = yield* identity.getEnvironmentId;
      const { view: fresh } = yield* resolveFreshView({
        caller: "turn",
        turn: {
          threadId: request.threadId,
          branch: request.branch,
          defaultBranch: request.defaultBranch,
          explicitWorkScope: request.explicitWorkScope,
        },
        environmentId,
        projectId: request.projectId,
      });
      if (fresh.kind === "none") {
        const reason = fresh.reason;
        switch (reason) {
          case "signed-out":
            return { kind: "none", reason: "signed-out" };
          case "not-linked":
            return { kind: "none", reason: "not-linked" };
          case "partition-held":
          case "no-cache": {
            const deliveryId = yield* newDeliveryId;
            if (fresh.accountId !== undefined) {
              yield* store.writeDelivery({
                accountId: fresh.accountId,
                deliveryId,
                threadId: request.threadId,
                state: "unavailable",
                delivered: [],
                atRevision: fresh.partition?.cursor ?? null,
                channel: "turn",
                contextKey: contextKeyFor({
                  driver: request.driver,
                  providerContext: request.providerContext ?? null,
                  branch: request.branch,
                  sharedProjectId: null,
                  linkGeneration: null,
                  scope: request.explicitWorkScope,
                }),
              });
            }
            return { kind: "unavailable", deliveryId, reason };
          }
          default: {
            const unhandled: never = reason;
            return unhandled;
          }
        }
      }
      const deliveryId = yield* newDeliveryId;
      const explicitWorkScope =
        fresh.kind === "view"
          ? selectedWorkScope(
              fresh.cache,
              environmentId,
              request.projectId,
              request.explicitWorkScope,
            )
          : request.explicitWorkScope;
      const turn =
        fresh.link === null
          ? undefined
          : {
              runId: request.runId,
              projectId: request.projectId,
              sharedProjectId: fresh.link.sharedProjectId,
              linkGeneration: fresh.link.generation,
              bindingId: fresh.partition.bindingId,
              epoch: fresh.partition.epoch,
              ...(request.audience.kind === "webhook-task"
                ? { scheduledTaskId: request.audience.scheduledTaskId }
                : {}),
            };
      const save = (
        contextKey: string,
        state: Store.DeliveryState,
        delivered: ReadonlyArray<DeliveredRef>,
        atRevision: AccountRevision | null,
        reason?: NonNullable<Store.DeliveryRecord["turn"]>["reason"],
      ) =>
        store.writeDelivery({
          ...(turn === undefined
            ? {}
            : {
                turn: {
                  ...turn,
                  memories: [],
                  completeRecordsOnly: false,
                  ...(reason === undefined ? {} : { reason }),
                },
              }),
          accountId: fresh.accountId,
          deliveryId,
          threadId: request.threadId,
          state,
          delivered,
          atRevision,
          channel: "turn",
          contextKey,
        });
      if (fresh.kind === "withheld") {
        const withheldContextKey = contextKeyFor({
          driver: request.driver,
          providerContext: request.providerContext ?? null,
          branch: request.branch,
          sharedProjectId: fresh.link?.sharedProjectId ?? null,
          linkGeneration: fresh.link?.generation ?? null,
          scope: explicitWorkScope,
        });
        if (fresh.controls === null) {
          yield* save(withheldContextKey, "unavailable", [], fresh.applied);
          return { kind: "unavailable", deliveryId, reason: "sync-pending" };
        }
        if (fresh.link === null) return { kind: "none", reason: "not-linked" };
        if (!exposureAllowed(fresh.controls, { environmentId, audience: request.audience }))
          return { kind: "none", reason: "exposure-off" };
        if (request.turnKind === "native-command") {
          yield* save(withheldContextKey, "pending", [], null);
          return { kind: "defer", deliveryId, reason: "native-command" };
        }
        const selected = selectWithheld(
          {
            sharedProjectId: fresh.link.sharedProjectId,
            applied: fresh.applied,
            observedHead: fresh.observedHead,
          },
          {
            envelope: {
              frame: (body) =>
                request.envelope.frame(
                  `<cocode-shared-context-receipt delivery-id="${deliveryId}">\n${body}\n</cocode-shared-context-receipt>`,
                ),
            },
            maxBytes: request.maxBytes - (request.reservedBytes ?? 0),
          },
        );
        if (selected.kind === "unavailable") {
          yield* save(withheldContextKey, "unavailable", [], null);
          return { kind: "unavailable", deliveryId, reason: selected.reason };
        }
        yield* save(withheldContextKey, "selected", [], null, "sync-pending");
        return { kind: "deliver", deliveryId, text: selected.text, delivered: [] };
      }
      const partition = fresh.partition;
      const defaultBranch = yield* resolveDefaultBranch({
        explicit: fresh.defaultBranch,
        cache: fresh.cache,
        sharedProjectId: fresh.link.sharedProjectId,
        environmentId,
        localProjectId: request.projectId,
        threadId: request.threadId,
        branch: request.branch,
        explicitWorkScope,
      });
      const view = authorizeView(fresh.cache, {
        accountId: partition.accountId,
        bindingId: partition.bindingId,
        caller: "thread",
        environmentId,
        localProjectId: request.projectId,
        audience: request.audience,
        branch: request.branch,
        defaultBranch,
        explicitWorkScope,
      });
      if (view.kind === "unavailable") {
        const unavailableContextKey = contextKeyFor({
          driver: request.driver,
          providerContext: request.providerContext ?? null,
          branch: request.branch,
          sharedProjectId: fresh.link.sharedProjectId,
          linkGeneration: fresh.link.generation,
          scope: explicitWorkScope,
        });
        switch (view.reason) {
          case "no-active-link":
            return { kind: "none", reason: "not-linked" };
          case "exposure-off":
            yield* save(unavailableContextKey, "unavailable", [], partition.cursor, "exposure-off");
            return { kind: "none", reason: "exposure-off" };
          case "no-cache":
          case "partition-held":
            yield* save(unavailableContextKey, "unavailable", [], partition.cursor);
            return { kind: "unavailable", deliveryId, reason: view.reason };
          case "external-caller":
            return { kind: "none", reason: "exposure-off" };
          default: {
            const unhandled: never = view.reason;
            return unhandled;
          }
        }
      }
      const resolvedTopicId =
        view.view.workScope.kind === "attached" ? view.view.workScope.scope.workScopeId : null;
      const contextKey = contextKeyFor({
        driver: request.driver,
        providerContext: request.providerContext ?? null,
        branch: request.branch,
        sharedProjectId: fresh.link.sharedProjectId,
        linkGeneration: fresh.link.generation,
        scope: resolvedTopicId,
      });
      if (request.turnKind === "native-command") {
        yield* save(contextKey, "pending", [], null);
        return { kind: "defer", deliveryId, reason: "native-command" };
      }
      const selected = selectLines(view.view, {
        currentRequestText: request.currentRequestText,
        envelope: {
          frame: (body) =>
            request.envelope.frame(
              `<cocode-shared-context-receipt delivery-id="${deliveryId}">\n${body}\n</cocode-shared-context-receipt>`,
            ),
        },
        maxBytes: request.maxBytes - (request.reservedBytes ?? 0),
      });
      if (selected.kind === "none") {
        yield* save(contextKey, "unavailable", [], partition.cursor, selected.reason);
        return selected;
      }
      if (selected.kind === "unavailable") {
        yield* save(contextKey, "unavailable", [], partition.cursor);
        return { kind: "unavailable", deliveryId, reason: selected.reason };
      }
      const completeRecordsOnly =
        selected.coverage.freshness.kind === "current" &&
        selected.coverage.detailOmissions === undefined &&
        selected.coverage.gaps.length === 0 &&
        selected.coverage.unsummarized.length === 0 &&
        selected.omitted.length === 0 &&
        selected.delivered.every((ref) => ref.kind === "record");
      const previous = yield* store.readLatestSentForContext({
        accountId: partition.accountId,
        threadId: request.threadId,
        contextKey,
      });
      if (
        previous?.state === "delivered" &&
        previous.turn?.bindingId === partition.bindingId &&
        previous.turn.epoch === partition.epoch &&
        previous.turn.completeRecordsOnly === completeRecordsOnly &&
        (previous.atRevision === partition.cursor || completeRecordsOnly) &&
        previous.contextKey === contextKey &&
        sameDelivered(previous.delivered, selected.delivered)
      ) {
        yield* save(
          contextKey,
          "unavailable",
          [],
          partition.cursor,
          selected.projectLessons === undefined ? "no-match" : "already-delivered",
        );
        return { kind: "none", reason: "already-delivered" };
      }
      const committed = yield* store.commitFencedDelivery({
        record: {
          accountId: fresh.accountId,
          deliveryId,
          threadId: request.threadId,
          state: "selected",
          delivered: selected.delivered,
          ...(turn === undefined
            ? {}
            : {
                turn: {
                  ...turn,
                  memories: selected.projectLessons?.refs ?? [],
                  completeRecordsOnly,
                },
              }),
          atRevision: partition.cursor,
          channel: "turn",
          contextKey,
          ...(selected.sourceCitations === undefined
            ? {}
            : { sourceCitations: selected.sourceCitations }),
        },
        fence: {
          bindingId: partition.bindingId,
          epoch: partition.epoch,
          cursor: partition.cursor,
        },
      });
      if (committed.kind === "fenced") {
        const fencedPartition = committed.partition;
        const fencedObserved = committed.observed;
        if (
          fencedPartition?.kind === "active" &&
          fencedPartition.accountId === fresh.accountId &&
          fencedPartition.bindingId === partition.bindingId &&
          fencedObserved !== null &&
          Store.knownHeadAhead({
            applied: fencedPartition.cursor,
            bindingId: fencedPartition.bindingId,
            epoch: fencedPartition.epoch,
            observed: fencedObserved,
          })
        ) {
          const withheld = selectWithheld(
            {
              sharedProjectId: fresh.link.sharedProjectId,
              applied: fencedPartition.cursor,
              observedHead: fencedObserved.head,
            },
            {
              envelope: {
                frame: (body) =>
                  request.envelope.frame(
                    `<cocode-shared-context-receipt delivery-id="${deliveryId}">\n${body}\n</cocode-shared-context-receipt>`,
                  ),
              },
              maxBytes: request.maxBytes - (request.reservedBytes ?? 0),
            },
          );
          if (withheld.kind === "unavailable") {
            yield* save(contextKey, "unavailable", [], null);
            return { kind: "unavailable", deliveryId, reason: withheld.reason };
          }
          yield* save(contextKey, "selected", [], null, "sync-pending");
          return { kind: "deliver", deliveryId, text: withheld.text, delivered: [] };
        }
        if (fencedPartition === null) return { kind: "none", reason: "signed-out" };
        const reason = fencedPartition.kind === "held" ? "partition-held" : "sync-pending";
        yield* save(contextKey, "unavailable", [], null);
        return { kind: "unavailable", deliveryId, reason };
      }
      return { kind: "deliver", deliveryId, text: selected.text, delivered: selected.delivered };
    }),
    recordDelivery: Effect.fn("SharedContext.recordDelivery")(function* (event) {
      for (const partition of yield* store.readPartitions) {
        if (event.kind === "provider-reset") {
          yield* store.markThreadDeliveriesStale({
            accountId: partition.accountId,
            threadId: event.threadId,
          });
          continue;
        }
        const record = yield* store.readDelivery({
          accountId: partition.accountId,
          deliveryId: event.deliveryId,
        });
        if (record?.state !== "selected") continue;
        yield* store.writeDelivery({
          ...record,
          state:
            event.kind === "sent"
              ? "delivered"
              : event.kind === "budget-refused"
                ? "unavailable"
                : "pending",
        });
      }
    }),
    sourceBody: Effect.fn("SharedContext.sourceBody")(function* (input) {
      const environmentId = yield* identity.getEnvironmentId;
      const snapshot = yield* store.readFreshSnapshot({
        environmentId,
        localProjectId: input.projectId,
      });
      switch (snapshot.kind) {
        case "signed-out":
        case "partition-held":
        case "no-cache":
        case "not-linked":
          return { kind: "unavailable", reason: "held" } satisfies BodyRead;
        case "withheld":
          return { kind: "unavailable", reason: "stale" } satisfies BodyRead;
        case "view": {
          const source = snapshot.cache.sources.find(
            (candidate) => candidate.manifest.sourceUnitId === input.sourceUnitId,
          );
          if (source === undefined)
            return { kind: "unavailable", reason: "deleted" } satisfies BodyRead;
          const blocked = sourceBlockReason(snapshot.cache, source);
          if (blocked === "deleted")
            return { kind: "unavailable", reason: "deleted" } satisfies BodyRead;
          if (blocked !== null) return { kind: "unavailable", reason: "stale" } satisfies BodyRead;
          return yield* hydrateSourceBody({
            partition: snapshot.partition,
            link: snapshot.link,
            source,
          });
        }
        default: {
          const unhandled: never = snapshot;
          return unhandled;
        }
      }
    }),
    retrieve: Effect.fn("SharedContext.retrieve")(function* (scope, query) {
      const caller = yield* principal(scope);
      if (caller.kind === "unavailable-for-caller") return caller;
      const { view: fresh } = yield* resolveFreshView({
        caller: "retrieve",
        environmentId: scope.environmentId,
        projectId: caller.projection.thread.projectId,
      });
      if (fresh.kind === "none")
        return {
          kind: "context-unavailable",
          reason: fresh.reason === "signed-out" ? "partition-held" : fresh.reason,
        };
      if (fresh.kind === "withheld") {
        if (fresh.controls !== null && fresh.link === null)
          return { kind: "context-unavailable", reason: "not-linked" };
        if (
          fresh.controls !== null &&
          fresh.link !== null &&
          !exposureAllowed(fresh.controls, {
            environmentId: scope.environmentId,
            audience: caller.audience,
          })
        )
          return { kind: "context-unavailable", reason: "exposure-off" };
        return { kind: "context-unavailable", reason: "sync-pending" };
      }
      let activeFresh = fresh;
      const retrieveExplicitScope = selectedWorkScope(
        activeFresh.cache,
        scope.environmentId,
        caller.projection.thread.projectId,
        null,
      );
      const defaultBranch = yield* resolveDefaultBranch({
        explicit: undefined,
        cache: activeFresh.cache,
        sharedProjectId: activeFresh.link.sharedProjectId,
        environmentId: scope.environmentId,
        localProjectId: caller.projection.thread.projectId,
        threadId: caller.projection.thread.id,
        branch: caller.projection.thread.branch,
        explicitWorkScope: retrieveExplicitScope,
        worktreePath: caller.projection.thread.worktreePath,
      });
      const view = authorizeView(activeFresh.cache, {
        accountId: activeFresh.partition.accountId,
        bindingId: activeFresh.partition.bindingId,
        environmentId: scope.environmentId,
        localProjectId: caller.projection.thread.projectId,
        caller: "thread",
        audience: caller.audience,
        branch: caller.projection.thread.branch,
        defaultBranch,
        explicitWorkScope: retrieveExplicitScope,
      });
      if (view.kind === "unavailable")
        return {
          kind: "context-unavailable",
          reason:
            view.reason === "no-active-link"
              ? "not-linked"
              : view.reason === "external-caller"
                ? "exposure-off"
                : view.reason,
        };
      let activeView = view.view;
      let effectiveQuery = query;
      if (query.kind === "source") {
        const threadDeliveries = yield* store.readThreadDeliveries({
          accountId: activeFresh.partition.accountId,
          threadId: caller.projection.thread.id,
        });
        const bound = boundSourceCitations(threadDeliveries);
        const allKnown = [
          ...activeFresh.cache.sources.map((item) => item.manifest.sourceUnitId),
          ...activeFresh.cache.suppressions.flatMap((suppression) =>
            suppression.units.map((unit) => unit.sourceUnitId),
          ),
        ];
        const resolution = resolveSourceCitation(
          query.sourceUnitId,
          activeView.retrievalSources.map((item) => item.manifest.sourceUnitId),
          { bound, allKnown },
        );
        if (resolution.kind === "ambiguous")
          return { kind: "unavailable", reason: "ambiguous-source" };
        if (resolution.kind === "not-found") return { kind: "not-found" };
        if (resolution.kind === "bound-ineligible") {
          const cached = activeFresh.cache.sources.find(
            (item) => item.manifest.sourceUnitId === resolution.sourceUnitId,
          );
          if (cached === undefined || sourceBlockReason(activeFresh.cache, cached) === "deleted")
            return { kind: "unavailable", reason: "deleted" };
          return { kind: "not-found" };
        }
        effectiveQuery = { ...query, sourceUnitId: resolution.sourceUnitId };
        const candidate = activeView.retrievalSources.find(
          (item) => item.manifest.sourceUnitId === resolution.sourceUnitId,
        );
        if (candidate !== undefined) {
          const state = bodyStateOf(candidate);
          if (state.kind === "too-large") return { kind: "unavailable", reason: "body-too-large" };
          if (
            state.kind === "missing" &&
            (query.range === null ||
              (query.range.first === candidate.manifest.range.first &&
                query.range.last === candidate.manifest.range.last))
          ) {
            const hydratedBody = yield* hydrateSourceBody({
              partition: activeFresh.partition,
              link: activeFresh.link,
              source: candidate,
            });
            if (hydratedBody.kind === "too-large")
              return { kind: "unavailable", reason: "body-too-large" };
            if (hydratedBody.kind === "unavailable") {
              if (hydratedBody.reason === "deleted")
                return { kind: "unavailable", reason: "deleted" };
              if (hydratedBody.reason === "held")
                return { kind: "context-unavailable", reason: "partition-held" };
              return { kind: "unavailable", reason: "body-not-cached" };
            }
            const refreshed = yield* store.readFreshSnapshot({
              environmentId: scope.environmentId,
              localProjectId: caller.projection.thread.projectId,
            });
            if (refreshed.kind !== "view")
              return {
                kind: "context-unavailable",
                reason:
                  refreshed.kind === "signed-out" || refreshed.kind === "partition-held"
                    ? "partition-held"
                    : refreshed.kind === "not-linked"
                      ? "not-linked"
                      : refreshed.kind === "withheld"
                        ? "sync-pending"
                        : "no-cache",
              };
            const refreshedExplicitScope = selectedWorkScope(
              refreshed.cache,
              scope.environmentId,
              caller.projection.thread.projectId,
              null,
            );
            const refreshedDefaultBranch = yield* resolveDefaultBranch({
              explicit: undefined,
              cache: refreshed.cache,
              sharedProjectId: refreshed.link.sharedProjectId,
              environmentId: scope.environmentId,
              localProjectId: caller.projection.thread.projectId,
              threadId: caller.projection.thread.id,
              branch: caller.projection.thread.branch,
              explicitWorkScope: refreshedExplicitScope,
              worktreePath: caller.projection.thread.worktreePath,
            });
            const refreshedView = authorizeView(refreshed.cache, {
              accountId: refreshed.partition.accountId,
              bindingId: refreshed.partition.bindingId,
              environmentId: scope.environmentId,
              localProjectId: caller.projection.thread.projectId,
              caller: "thread",
              audience: caller.audience,
              branch: caller.projection.thread.branch,
              defaultBranch: refreshedDefaultBranch,
              explicitWorkScope: refreshedExplicitScope,
            });
            if (refreshedView.kind === "unavailable")
              return {
                kind: "context-unavailable",
                reason:
                  refreshedView.reason === "no-active-link"
                    ? "not-linked"
                    : refreshedView.reason === "external-caller"
                      ? "exposure-off"
                      : refreshedView.reason,
              };
            activeFresh = {
              kind: "view",
              accountId: refreshed.accountId,
              partition: refreshed.partition,
              link: refreshed.link,
              cache: refreshed.cache,
              freshness: activeFresh.freshness,
            };
            activeView = refreshedView.view;
          }
        }
      }
      const partition = activeFresh.partition;
      const deliveryId = yield* newDeliveryId;
      const result = selectRetrieval(activeView, effectiveQuery, {
        maxBytes: 16_000,
        envelope: {
          frame: (body) =>
            `<cocode-shared-context-data>\n<cocode-shared-context-receipt delivery-id="${deliveryId}">\n${body}\n</cocode-shared-context-receipt>\n</cocode-shared-context-data>`,
        },
      });
      return yield* Effect.scoped(
        Effect.gen(function* () {
          if (!(yield* caller.acquireCurrentOwner))
            return { kind: "unavailable-for-caller", reason: "no-thread" } as const;
          if (result.kind !== "results") return result;
          const committed = yield* store.commitFencedDelivery({
            record: {
              accountId: partition.accountId,
              deliveryId,
              threadId: caller.projection.thread.id,
              state: "delivered",
              delivered: result.delivered,
              atRevision: partition.cursor,
              channel: "retrieval",
              contextKey: "retrieval",
              ...(result.sourceCitations === undefined
                ? {}
                : { sourceCitations: result.sourceCitations }),
            },
            fence: {
              bindingId: partition.bindingId,
              epoch: partition.epoch,
              cursor: partition.cursor,
            },
          });
          if (committed.kind === "fenced") {
            return {
              kind: "context-unavailable",
              reason:
                committed.partition === null || committed.partition.kind === "held"
                  ? "partition-held"
                  : "sync-pending",
            } satisfies RetrievalOutcome;
          }
          return result;
        }),
      );
    }),
    propose: Effect.fn("SharedContext.propose")(
      function* (scope, command) {
        const caller = yield* principal(scope);
        if (caller.kind === "unavailable-for-caller") return caller;
        if (!isAgentProposalCommand(command))
          return { kind: "unavailable", reason: "protocol-error" } as const;
        const { view: fresh } = yield* resolveFreshView({
          caller: "propose",
          environmentId: scope.environmentId,
          projectId: caller.projection.thread.projectId,
        });
        if (fresh.kind === "none")
          return {
            kind: "unavailable",
            reason: fresh.reason === "signed-out" ? "partition-held" : fresh.reason,
          } as const;
        if (fresh.kind === "withheld") {
          if (fresh.controls !== null && fresh.link === null)
            return { kind: "unavailable", reason: "not-linked" } as const;
          if (
            fresh.controls !== null &&
            fresh.link !== null &&
            !exposureAllowed(fresh.controls, {
              environmentId: scope.environmentId,
              audience: caller.audience,
            })
          )
            return { kind: "unavailable", reason: "exposure-off" } as const;
          return { kind: "unavailable", reason: "sync-pending" } as const;
        }
        const partition = fresh.partition;
        if (partition.mode === "relay-unreachable")
          return { kind: "unavailable", reason: "relay-unreachable" } as const;
        const view = authorizeView(fresh.cache, {
          accountId: partition.accountId,
          bindingId: partition.bindingId,
          caller: "thread",
          environmentId: scope.environmentId,
          localProjectId: caller.projection.thread.projectId,
          audience: caller.audience,
          branch: caller.projection.thread.branch,
          explicitWorkScope: null,
        });
        if (view.kind === "unavailable")
          return {
            kind: "unavailable",
            reason:
              view.reason === "no-active-link"
                ? "not-linked"
                : view.reason === "external-caller"
                  ? "exposure-off"
                  : view.reason,
          } as const;
        const stamp = yield* relay.connection;
        if (stamp === null) return { kind: "unavailable", reason: "connection-changed" } as const;
        const idempotencyKey = IdempotencyKey.make(yield* newDeliveryId);
        if (!(yield* caller.acquireCurrentOwner))
          return { kind: "unavailable-for-caller", reason: "no-thread" } as const;
        const receipt = yield* relay.publish(
          {
            idempotencyKey,
            batch: {
              _tag: "propose-control",
              proposer: {
                _tag: "thread-agent",
                threadId: caller.projection.thread.id,
                driver: caller.driver,
              },
              localProjectId: caller.projection.thread.projectId,
              command,
            },
          },
          stamp,
        );
        const item = receipt.items[0];
        if (
          receipt.items.length === 1 &&
          item?.index === 0 &&
          (item.result._tag === "proposal" || item.result._tag === "duplicate") &&
          item.result.ref._tag === "control-request"
        )
          return {
            kind: "pending-user-decision",
            requestId: ControlRequestId.make(item.result.ref.requestId),
          } as const;
        return { kind: "unavailable", reason: "protocol-error" } as const;
      },
      Effect.scoped,
      Effect.catchTags({
        SharedContextRelayCallError: (error) =>
          SharedContextWorkers.recordRelayFailure(error.failure).pipe(
            Effect.provide(services),
            Effect.as({ kind: "unavailable", reason: error.failure } as const),
          ),
      }),
    ),
    previewImport: Effect.fn("SharedContext.previewImport")(
      function* (input) {
        const context = yield* importContext(true);
        if (context.kind === "unavailable") return context;
        const root = context.cache.controls.providerRoots.find(
          (candidate) =>
            candidate.rootId === input.rootId &&
            candidate.environmentId === context.environmentId &&
            candidate.state === "active",
        );
        if (root === undefined) return { kind: "unavailable", reason: "root-not-granted" } as const;
        const link = context.cache.links.find(
          (candidate) =>
            candidate.environmentId === context.environmentId &&
            candidate.localProjectId === input.projectId &&
            candidate.state === "active",
        );
        if (link === undefined) return { kind: "unavailable", reason: "not-linked" } as const;
        const stamp = yield* relay.connection;
        if (stamp === null) return { kind: "unavailable", reason: "connection-changed" } as const;
        const scanBinding = {
          accountId: context.partition.accountId,
          bindingId: context.partition.bindingId,
          environmentId: context.environmentId,
        };
        const discovery = yield* scanner.discover({
          binding: scanBinding,
          root,
          ...(input.continuation === undefined ? {} : { continuation: input.continuation }),
        });
        const generation = ImportGeneration.make(
          1 +
            Math.max(
              0,
              ...(context.cache.importGrants ?? [])
                .filter(
                  (grant) =>
                    grant.rootId === root.rootId && grant.environmentId === context.environmentId,
                )
                .map((grant) => grant.generation),
            ),
        );
        const previewId = ImportPreviewId.make(yield* newDeliveryId);
        const preview = yield* scanner.buildPreview({
          binding: scanBinding,
          root,
          discovery,
          previewId,
          sharedProjectId: link.sharedProjectId,
          generation,
        });
        if ((yield* relay.connection) !== stamp)
          return yield* new Relay.SharedContextRelayCallError({
            operation: "previewImport",
            failure: "connection-changed",
          });
        yield* store.savePreview(preview.stored);
        let response: ImportPreviewView = {
          kind: "preview",
          previewId,
          rootId: root.rootId,
          atRevision: context.atRevision,
          entries: [],
          outcomes: [],
          coverage: preview.coverage,
          continuation: preview.continuation,
          limitations: [...CREDENTIAL_DETECTION_LIMITS, ...preview.limitations],
          volume: preview.volume,
          omittedEntries: preview.stored.entries.length,
          omittedOutcomes: preview.outcomes.length,
          responseMaxBytes: IMPORT_PREVIEW_RESPONSE_MAX_BYTES,
        };
        const fits = (value: ImportPreviewView) =>
          new TextEncoder().encode(encodePreviewResponse(value)).length <=
          IMPORT_PREVIEW_RESPONSE_MAX_BYTES;
        if (!fits(response)) return { kind: "unavailable", reason: "capacity" } as const;
        for (const entry of preview.stored.entries) {
          const masked = maskCredentials(entry.reviewedText, { detectors: [], marks: [] });
          const page = pageMaskedText(masked.text, 0, 1_024);
          if (page === null) continue;
          const { reviewedText: _reviewedText, parsed: _parsed, ...metadata } = entry;
          const next: ImportPreviewView = {
            ...response,
            entries: [
              ...response.entries,
              {
                ...metadata,
                reviewedMaskedText: page.maskedText,
                textComplete: page.nextOffset === null,
                maskedByteLength: page.maskedByteLength,
                nextTextOffset: page.nextOffset,
                masking: masked.ranges,
                sourceKind: entry.parsed.kind,
                ranges: previewRanges(entry),
              },
            ],
            omittedEntries: response.omittedEntries - 1,
          };
          if (fits(next)) response = next;
        }
        for (const outcome of preview.outcomes) {
          const next = {
            ...response,
            outcomes: [...response.outcomes, outcome],
            omittedOutcomes: response.omittedOutcomes - 1,
          };
          if (fits(next)) response = next;
        }
        if (response.omittedEntries > 0 || response.omittedOutcomes > 0)
          response = { ...response, coverage: "partial" };
        return response;
      },
      Effect.catchTags({
        ProviderArtifactScannerError: (error) =>
          Effect.succeed({ kind: "unavailable", reason: error.reason } as const),
        SharedContextRelayCallError: (error) =>
          SharedContextWorkers.recordRelayFailure(error.failure).pipe(
            Effect.provide(services),
            Effect.as({ kind: "unavailable", reason: error.failure } as const),
          ),
      }),
    ),
    enqueueImport: Effect.fn("SharedContext.enqueueImport")(function* (input) {
      const context = yield* importContext(true);
      if (context.kind === "unavailable") return context;
      const grant = context.cache.importGrants?.find(
        (candidate) =>
          candidate.importGrantId === input.importGrantId &&
          candidate.previewId === input.previewId &&
          candidate.bindingId === context.partition.bindingId &&
          candidate.environmentId === context.environmentId &&
          candidate.grantedBy === context.partition.accountId &&
          candidate.state !== "revoked",
      );
      if (grant === undefined)
        return { kind: "unavailable", reason: "grant-not-authorized" } as const;
      if (
        !context.cache.controls.providerRoots.some(
          (root) =>
            root.rootId === grant.rootId &&
            root.environmentId === context.environmentId &&
            root.state === "active",
        )
      )
        return { kind: "unavailable", reason: "root-not-granted" } as const;
      if (
        !context.cache.links.some(
          (link) =>
            link.sharedProjectId === grant.sharedProjectId &&
            link.environmentId === context.environmentId &&
            link.state === "active",
        )
      )
        return { kind: "unavailable", reason: "not-linked" } as const;
      const preview = yield* store.loadPreview({
        accountId: context.partition.accountId,
        previewId: input.previewId,
      });
      if (preview === null)
        return {
          kind: "new-preview-required",
          artifactKeys: grant.selections.map((selection) => selection.artifactKey),
        } as const;
      const bound = bindGrant(preview.entries, grant);
      if (bound.kind === "new-preview-required") return bound;
      const digest = (bytes: Uint8Array) =>
        digests.digest(Digest.sha256, bytes).pipe(
          Effect.map((hash) => ContentDigest.make(Hex.encode(hash))),
          Effect.mapError(
            (cause) => new SharedContextStoreError({ operation: "importDigest", cause }),
          ),
        );
      const units: Store.CapturedUnit[] = [];
      for (const unit of bound.units) {
        const body = maskCredentials(unit.text, { detectors: [], marks: [] });
        const bytes = new TextEncoder().encode(body.text);
        const chunks = yield* Effect.forEach(planChunks(body), (chunk) =>
          Effect.map(digest(chunk.bytes), (digest) => ({
            index: chunk.index,
            digest,
            byteLength: chunk.bytes.length,
          })),
        );
        const manifest: SourceUnitManifest = {
          sourceUnitId: unit.sourceUnitId,
          sharedProjectId: grant.sharedProjectId,
          streamKey: SourceStreamKey.make(
            `${grant.environmentId}:${grant.rootId}:${unit.artifactKey}:${grant.generation}:${unit.revision}`,
          ),
          range: unit.range,
          origin: {
            _tag: "import",
            environmentId: context.environmentId,
            importGrantId: grant.importGrantId,
            previewId: grant.previewId,
            artifactRevision: unit.revision,
            sourceFingerprint: unit.fingerprint,
            importGeneration: grant.generation,
            rootId: grant.rootId,
            artifactKey: unit.artifactKey,
          },
          sourceClass: "imported-artifact",
          gaps: [],
          masking: body.ranges,
          chunks,
          contentDigest: yield* digest(bytes),
          byteLength: bytes.length,
        };
        units.push({ accountId: context.partition.accountId, manifest, body });
      }
      yield* store.commitCapture({ throughSequence: null, units, gaps: [] });
      return { kind: "queued", units: units.length } as const;
    }),
    previewText: Effect.fn("SharedContext.previewText")(function* (input) {
      const context = yield* importContext(false);
      if (context.kind === "unavailable") return context;
      const preview = yield* store.loadPreview({
        accountId: context.partition.accountId,
        previewId: input.previewId,
      });
      const entry = preview?.entries.find(
        (candidate) =>
          candidate.artifact.artifactKey === input.artifactKey &&
          candidate.accountId === context.partition.accountId &&
          candidate.bindingId === context.partition.bindingId &&
          candidate.environmentId === context.environmentId,
      );
      if (entry === undefined)
        return { kind: "unavailable", reason: "new-preview-required" } as const;
      if (
        !context.cache.controls.providerRoots.some(
          (root) =>
            root.rootId === entry.artifact.rootId &&
            root.environmentId === context.environmentId &&
            root.state === "active",
        )
      )
        return { kind: "unavailable", reason: "root-not-granted" } as const;
      if (
        !context.cache.links.some(
          (link) =>
            link.sharedProjectId === entry.sharedProjectId &&
            link.environmentId === context.environmentId &&
            link.state === "active",
        )
      )
        return { kind: "unavailable", reason: "not-linked" } as const;
      const page = pageMaskedText(
        maskCredentials(entry.reviewedText, { detectors: [], marks: [] }).text,
        input.offset,
        input.maxBytes,
      );
      return page === null
        ? ({ kind: "unavailable", reason: "invalid-text-range" } as const)
        : ({
            kind: "text",
            previewId: input.previewId,
            artifactKey: input.artifactKey,
            fingerprint: entry.fingerprint,
            offsetUnit: "masked-utf8-bytes",
            offset: input.offset,
            ...page,
          } as const);
    }),
    localDeletionEffect: Effect.fn("SharedContext.localDeletionEffect")(function* (target) {
      const environmentId = yield* identity.getEnvironmentId;
      const allPartitions = yield* store.readPartitionsWithObservedHead;
      const scopedPartitions =
        target.accountId === undefined
          ? allPartitions
          : allPartitions.filter((entry) => entry.partition.accountId === target.accountId);
      const retained = new Map<SharedProjectId, Set<string>>();
      const matchedAccounts = new Set<AccountId>();
      for (const { partition } of scopedPartitions) {
        const history = yield* store.retainedHistory({ accountId: partition.accountId });
        for (const source of history.sources) {
          const origin = source.origin;
          const applies =
            target.kind === "thread"
              ? origin._tag === "capture" &&
                origin.environmentId === environmentId &&
                origin.threadId === target.threadId
              : origin._tag === "capture"
                ? origin.environmentId === environmentId &&
                  origin.localProjectId === target.projectId
                : history.links.some(
                    (link) =>
                      link.environmentId === environmentId &&
                      link.localProjectId === target.projectId &&
                      link.sharedProjectId === source.sharedProjectId,
                  );
          if (!applies) continue;
          const units = retained.get(source.sharedProjectId) ?? new Set<string>();
          units.add(`${partition.accountId}:${source.sourceUnitId}`);
          retained.set(source.sharedProjectId, units);
          matchedAccounts.add(partition.accountId);
        }
      }
      const projects = [...retained]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([sharedProjectId, units]) => ({ sharedProjectId, sourceUnits: units.size }));
      if (projects.length > 0) {
        const matchedAccountId =
          target.accountId ?? (matchedAccounts.size === 1 ? [...matchedAccounts][0] : undefined);
        return {
          kind: "shared-history-retained",
          projects,
          deletionControl: "account-controls",
          ...(matchedAccountId === undefined ? {} : { accountId: matchedAccountId }),
        };
      }
      const isVerifiedCurrentPartition = (entry: Store.PartitionWithObservedHead): boolean =>
        entry.partition.kind === "active" &&
        entry.partition.mode === "current" &&
        entry.partition.cursor !== null &&
        !Store.knownHeadAhead({
          applied: entry.partition.cursor,
          bindingId: entry.partition.bindingId,
          epoch: entry.partition.epoch,
          observed: entry.observedHead,
        });
      const hasUnresolvedOtherPartition = allPartitions.length > scopedPartitions.length;
      let verified: boolean;
      if (hasUnresolvedOtherPartition) {
        verified = false;
      } else if (scopedPartitions.length > 0) {
        if (scopedPartitions.every(isVerifiedCurrentPartition)) {
          // Confirm the live relay head so publishes after the last probe cannot hide retained history.
          const currentEntry = scopedPartitions.length === 1 ? scopedPartitions[0] : undefined;
          if (currentEntry?.partition.kind !== "active") {
            verified = false;
          } else {
            const p = currentEntry.partition;
            const liveBinding = yield* relay
              .binding(
                p.epoch !== null && p.cursor !== null && p.lastChangeId !== null
                  ? { epoch: p.epoch, revision: p.cursor, changeId: p.lastChangeId }
                  : null,
              )
              .pipe(
                Effect.timeoutOption(FRESH_VIEW_BUDGET_MS.turn),
                Effect.catchTags({
                  SharedContextRelayCallError: () => Effect.succeedNone,
                }),
              );
            verified =
              Option.isSome(liveBinding) &&
              liveBinding.value.enabled &&
              liveBinding.value.accountId === p.accountId &&
              liveBinding.value.bindingId === p.bindingId &&
              liveBinding.value.epoch === p.epoch &&
              liveBinding.value.head === p.cursor &&
              liveBinding.value.headChangeId === p.lastChangeId;
          }
        } else {
          verified = false;
        }
      } else if (target.accountId !== undefined) {
        verified = false;
      } else {
        verified = yield* relay.connection.pipe(
          Effect.map((stamp) => stamp === null),
          Effect.catchTags({ SharedContextRelayCallError: () => Effect.succeed(false) }),
        );
      }
      const matchedAccountId =
        scopedPartitions.length === 1 ? scopedPartitions[0]?.partition.accountId : undefined;
      return {
        kind: "no-shared-history",
        verified,
        ...(matchedAccountId === undefined ? {} : { accountId: matchedAccountId }),
      };
    }),
    removeHeldPartition: Effect.fn("SharedContext.removeHeldPartition")(function* (input) {
      const partition = (yield* store.readPartitions).find(
        (state) => state.accountId === input.accountId,
      );
      if (partition?.kind === "active")
        return yield* new SharedContextStoreError({
          operation: "removeHeldPartition",
          cause: "Active account data cannot be removed through held-account cleanup.",
        });
      yield* store.dropPartition(input.accountId);
    }),
  });
});

export const layer = Layer.effect(SharedContext, make).pipe(
  Layer.provideMerge(SharedContextWorkers.layerReconciliation),
  Layer.provideMerge(SharedContextWorkers.layerClaimGates),
);
