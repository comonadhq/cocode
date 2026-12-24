import type { EnvironmentId } from "@cocode/contracts/baseSchemas";
import {
  BatchControl,
  DirectAccountControlCommand,
  IdempotencyKey,
  OVERVIEW_SUPPRESSION_LIMIT,
  RECORD_IDS_LIMIT,
  SharedRecordKind,
  type AccountOverview,
  type AccountQuery,
  type AccountRevision,
  type ContentDigest,
  type ImportGrant,
  type ImportGrantId,
  type RecordId,
  type SharedRecord,
  type Suppression,
  type SuppressionId,
  type SuppressionsQuery,
} from "@cocode/contracts/sharedContext";
import { decodeRelayJwt } from "@cocode/shared/relayJwt";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as HttpClientError from "effect/http/HttpClientError";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Atom from "effect/reactivity/Atom";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { msg } from "gt-i18n";
import { type ManagedRelaySession, managedRelaySessionAtom } from "./managedRelayState.ts";
import {
  ManagedRelayClient,
  ManagedRelaySharedContextError,
  type SuppressionsQueryResponse,
} from "./managedRelay.ts";
import {
  ALL_ACCOUNT_RESOURCES,
  IDLE_BUSY_STATE,
  MAX_CACHED_LIST_KEYS,
  SESSION_CACHE_TTL_MS,
  acceptsRead,
  bumpGeneration,
  checkKey,
  checkWins,
  evictListKeys,
  invalidatedBy,
  nextPartition,
  readTicket,
  resourceKey,
  samePartition,
  shouldRevalidate,
  touchListKey,
  type AccountResource,
  type BusyScope,
  type BusyState,
  type CachePartition,
  type CachedCheck,
  type CheckKey,
  type CheckOutcome,
  type StoredSyncTime,
} from "./sharedContextAccountCache.ts";
import { createRuntimeCommand } from "../state/runtime.ts";

export const DEFAULT_SHARED_CONTEXT_LIMIT_BYTES = 26_214_400;

export const PendingBatchEntry = Schema.Struct({
  accountId: Schema.String,
  relayOrigin: Schema.String,
  idempotencyKey: IdempotencyKey,
  payloadKey: Schema.String,
  command: BatchControl,
  ambiguous: Schema.Boolean,
  unresolvedDowngrade: Schema.Boolean,
});
export type PendingBatchEntry = typeof PendingBatchEntry.Type;

export interface PendingBatchStore {
  readonly load: (
    accountId: string,
    relayOrigin: string,
  ) => Effect.Effect<ReadonlyArray<PendingBatchEntry>>;
  readonly save: (
    accountId: string,
    relayOrigin: string,
    entries: ReadonlyArray<PendingBatchEntry>,
  ) => Effect.Effect<void>;
  readonly upsert?: (entry: PendingBatchEntry) => Effect.Effect<void>;
  readonly remove?: (
    accountId: string,
    relayOrigin: string,
    payloadKey: string,
  ) => Effect.Effect<void>;
}

export interface SharedContextAccountManagerOptions {
  readonly pendingBatchStore?: PendingBatchStore;
}

const PendingBatchEntriesJson = Schema.fromJsonString(Schema.Array(PendingBatchEntry));
const decodePendingBatchEntries = Schema.decodeUnknownSync(PendingBatchEntriesJson);
const encodePendingBatchEntries = Schema.encodeSync(PendingBatchEntriesJson);
const PENDING_BATCH_STORAGE_PREFIX = "cocode.shared-context.pending-batches.v1";

const pendingBatchStorageKey = (accountId: string, relayOrigin: string): string =>
  `${PENDING_BATCH_STORAGE_PREFIX}:${encodeURIComponent(accountId)}:${encodeURIComponent(relayOrigin)}`;

class WebStoragePendingBatchError extends Schema.TaggedError<WebStoragePendingBatchError>()(
  "WebStoragePendingBatchError",
  {
    operation: Schema.Literals(["load", "save"]),
    cause: Schema.Defect(),
  },
) {}

const EMPTY_PENDING_BATCH_ENTRIES: ReadonlyArray<PendingBatchEntry> = [];

function webStorageLockManager(): {
  readonly request: <A>(name: string, callback: () => A | Promise<A>) => Promise<A>;
} | null {
  if (typeof navigator !== "object" || navigator === null || !("locks" in navigator)) {
    return null;
  }
  const locks = navigator.locks;
  if (typeof locks !== "object" || locks === null || typeof locks.request !== "function") {
    return null;
  }
  return locks;
}

function runWithWebStorageLock<A>(
  lockName: string,
  operation: "load" | "save",
  run: () => A,
): Effect.Effect<A, WebStoragePendingBatchError> {
  const locks = webStorageLockManager();
  if (locks !== null) {
    return Effect.tryPromise({
      try: () => locks.request(lockName, () => run()),
      catch: (cause) => new WebStoragePendingBatchError({ operation, cause }),
    });
  }
  return Effect.try({
    try: run,
    catch: (cause) => new WebStoragePendingBatchError({ operation, cause }),
  });
}

export function createWebStoragePendingBatchStore(
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem">,
): PendingBatchStore {
  const readScopedEntries = (
    accountId: string,
    relayOrigin: string,
  ): ReadonlyArray<PendingBatchEntry> => {
    const raw = storage.getItem(pendingBatchStorageKey(accountId, relayOrigin));
    if (raw === null) return EMPTY_PENDING_BATCH_ENTRIES;
    return decodePendingBatchEntries(raw).filter(
      (entry) => entry.accountId === accountId && entry.relayOrigin === relayOrigin,
    );
  };

  const readScopedEntriesSafe = (
    accountId: string,
    relayOrigin: string,
  ): ReadonlyArray<PendingBatchEntry> => {
    try {
      return readScopedEntries(accountId, relayOrigin);
    } catch {
      return EMPTY_PENDING_BATCH_ENTRIES;
    }
  };

  const writeScopedEntries = (
    accountId: string,
    relayOrigin: string,
    entries: ReadonlyArray<PendingBatchEntry>,
  ): void => {
    const storageKey = pendingBatchStorageKey(accountId, relayOrigin);
    const scoped = entries.filter(
      (entry) => entry.accountId === accountId && entry.relayOrigin === relayOrigin,
    );
    if (scoped.length === 0) {
      storage.removeItem(storageKey);
    } else {
      storage.setItem(storageKey, encodePendingBatchEntries(scoped));
    }
  };

  return {
    load: (accountId, relayOrigin) =>
      runWithWebStorageLock(pendingBatchStorageKey(accountId, relayOrigin), "load", () =>
        readScopedEntries(accountId, relayOrigin),
      ).pipe(
        Effect.tapError((error) =>
          Effect.logWarning("[shared-context] pending batch storage load failed", error),
        ),
        Effect.orElseSucceed(() => EMPTY_PENDING_BATCH_ENTRIES),
      ),
    save: (accountId, relayOrigin, entries) =>
      runWithWebStorageLock(pendingBatchStorageKey(accountId, relayOrigin), "save", () =>
        writeScopedEntries(accountId, relayOrigin, entries),
      ).pipe(
        Effect.tapError((error) =>
          Effect.logWarning("[shared-context] pending batch storage save failed", error),
        ),
        Effect.ignore,
      ),
    upsert: (entry) =>
      runWithWebStorageLock(
        pendingBatchStorageKey(entry.accountId, entry.relayOrigin),
        "save",
        () => {
          const existing = readScopedEntriesSafe(entry.accountId, entry.relayOrigin);
          const next = [...existing.filter((item) => item.payloadKey !== entry.payloadKey), entry];
          writeScopedEntries(entry.accountId, entry.relayOrigin, next);
        },
      ).pipe(
        Effect.tapError((error) =>
          Effect.logWarning("[shared-context] pending batch storage upsert failed", error),
        ),
        Effect.ignore,
      ),
    remove: (accountId, relayOrigin, payloadKey) =>
      runWithWebStorageLock(pendingBatchStorageKey(accountId, relayOrigin), "save", () => {
        const existing = readScopedEntriesSafe(accountId, relayOrigin);
        const next = existing.filter((item) => item.payloadKey !== payloadKey);
        writeScopedEntries(accountId, relayOrigin, next);
      }).pipe(
        Effect.tapError((error) =>
          Effect.logWarning("[shared-context] pending batch storage remove failed", error),
        ),
        Effect.ignore,
      ),
  };
}

export class SharedContextSessionError extends Schema.TaggedError<SharedContextSessionError>()(
  "SharedContextSessionError",
  {
    reason: Schema.Literals(["sign-in-required", "session-changed", "unexpected-response"]),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message() {
    switch (this.reason) {
      case "sign-in-required":
        return "Sign in again to use shared context.";
      case "session-changed":
        return "Your account changed. Open shared context again.";
      case "unexpected-response":
        return "Shared context returned a different result. Refresh and try again.";
      default: {
        const unhandled: never = this.reason;
        return unhandled;
      }
    }
  }
}

const requireCurrent = (registry: AtomRegistry.AtomRegistry, session: ManagedRelaySession) =>
  registry.get(managedRelaySessionAtom) === session
    ? Effect.void
    : Effect.fail(new SharedContextSessionError({ reason: "session-changed" }));

const userToken = Effect.fn("SharedContextAccount.userToken")(function* (
  registry: AtomRegistry.AtomRegistry,
  session: ManagedRelaySession,
) {
  yield* requireCurrent(registry, session);
  const token = yield* session.readClerkToken();
  if (token === null) return yield* new SharedContextSessionError({ reason: "sign-in-required" });
  const claims = yield* decodeRelayJwt(token).pipe(
    Effect.mapError(
      (cause) => new SharedContextSessionError({ reason: "sign-in-required", cause }),
    ),
  );
  if (
    claims.sub !== session.accountId ||
    claims.role !== "authenticated" ||
    (claims.aud !== "authenticated" &&
      !(Array.isArray(claims.aud) && claims.aud.includes("authenticated")))
  )
    return yield* new SharedContextSessionError({ reason: "sign-in-required" });
  yield* requireCurrent(registry, session);
  return token;
});

export const querySharedContextAccount = Effect.fn("SharedContextAccount.query")(function* (
  registry: AtomRegistry.AtomRegistry,
  session: ManagedRelaySession,
  query: AccountQuery,
) {
  const relay = yield* ManagedRelayClient;
  const userAccessToken = yield* userToken(registry, session);
  const result = yield* relay.sharedContextQuery({ userAccessToken, query });
  yield* requireCurrent(registry, session);
  if (result._tag === "overview" && result.overview.accountId !== session.accountId)
    return yield* new SharedContextSessionError({ reason: "unexpected-response" });
  return result;
});

const querySharedContextSuppressions = Effect.fn("SharedContextAccount.querySuppressions")(
  function* (
    registry: AtomRegistry.AtomRegistry,
    session: ManagedRelaySession,
    query: SuppressionsQuery,
  ) {
    const relay = yield* ManagedRelayClient;
    const userAccessToken = yield* userToken(registry, session);
    if (relay.querySuppressions !== undefined) {
      const result: SuppressionsQueryResponse = yield* relay.querySuppressions({
        userAccessToken,
        query,
      });
      yield* requireCurrent(registry, session);
      return result;
    }
    const result = yield* relay.sharedContextQuery({ userAccessToken, query });
    yield* requireCurrent(registry, session);
    if (
      result._tag === "suppressions" ||
      result._tag === "not-found" ||
      result._tag === "not-enabled"
    ) {
      return result as SuppressionsQueryResponse;
    }
    return yield* new SharedContextSessionError({ reason: "unexpected-response" });
  },
);

const contestedOffPage = (page: ReadonlyArray<SharedRecord>): ReadonlyArray<RecordId> => {
  const onPage = new Set(page.map((record) => record.recordId));
  return [
    ...new Set(
      page.flatMap(({ body }) =>
        body._tag === "review-item" && body.contests !== null && !onPage.has(body.contests.recordId)
          ? [body.contests.recordId]
          : [],
      ),
    ),
  ];
};

const RELAY_UNDECODABLE_PAYLOAD_STATUS = 400;

export type ContestedRecords =
  | { readonly kind: "loaded"; readonly records: ReadonlyArray<SharedRecord> }
  | { readonly kind: "failed" };

const NO_CONTESTED_RECORDS: ContestedRecords = { kind: "loaded", records: [] };

const queryContestedRecords = Effect.fn("SharedContextAccount.contestedRecords")(function* (
  registry: AtomRegistry.AtomRegistry,
  session: ManagedRelaySession,
  page: ReadonlyArray<SharedRecord>,
) {
  const recordIds = contestedOffPage(page);
  if (recordIds.length === 0) return NO_CONTESTED_RECORDS;
  return yield* querySharedContextAccount(registry, session, {
    _tag: "record-ids",
    recordIds,
  }).pipe(
    Effect.flatMap((result) =>
      result._tag === "records"
        ? Effect.succeed<ContestedRecords>({ kind: "loaded", records: result.records })
        : Effect.fail(new SharedContextSessionError({ reason: "unexpected-response" })),
    ),
    Effect.catchIf(
      (error) =>
        error._tag === "ManagedRelaySharedContextError" &&
        HttpClientError.isHttpClientError(error.cause) &&
        error.cause.response?.status === RELAY_UNDECODABLE_PAYLOAD_STATUS,
      () => Effect.succeed(NO_CONTESTED_RECORDS),
    ),
    Effect.orElseSucceed((): ContestedRecords => ({ kind: "failed" })),
  );
});

const controlSharedContextAccount = Effect.fn("SharedContextAccount.control")(function* (
  registry: AtomRegistry.AtomRegistry,
  input: {
    readonly session: ManagedRelaySession;
    readonly command: DirectAccountControlCommand;
    readonly idempotencyKey: IdempotencyKey;
    readonly reviewedPreviewDigest?: ContentDigest;
  },
) {
  const relay = yield* ManagedRelayClient;
  const userAccessToken = yield* userToken(registry, input.session);
  const receipt = yield* relay.sharedContextControl({
    userAccessToken,
    command: input.command,
    idempotencyKey: input.idempotencyKey,
    ...(input.reviewedPreviewDigest === undefined
      ? {}
      : { reviewedPreviewDigest: input.reviewedPreviewDigest }),
  });
  yield* requireCurrent(registry, input.session);
  if (receipt.actor !== input.session.accountId)
    return yield* new SharedContextSessionError({ reason: "unexpected-response" });
  return receipt;
});

export interface SharedContextAccountData {
  readonly overview: AccountOverview;
  readonly records: ReadonlyArray<SharedRecord>;
  readonly nextRecords: RecordId | null;
  readonly recordSuppressions?: ReadonlyArray<Suppression>;
  readonly contestedRecords: ContestedRecords;
  readonly importGrants: ReadonlyArray<ImportGrant>;
  readonly nextImportGrants: ImportGrantId | null;
}

interface SharedContextSessionView {
  readonly session: ManagedRelaySession;
  readonly sessionKey: string;
  readonly pending: boolean;
}

interface SharedContextPartitionSessionView extends SharedContextSessionView {
  readonly partition: CachePartition;
}

interface RecordsRequest {
  readonly kinds: ReadonlyArray<SharedRecordKind>;
  readonly after: RecordId | null;
}

export type ListState =
  | { readonly kind: "loaded" }
  | { readonly kind: "loading" }
  | { readonly kind: "failed"; readonly message: string };

export interface AccountLists {
  readonly records: ListState;
  readonly imports: ListState;
}

export interface PageAccountLists extends AccountLists {
  readonly suppressions: ListState;
}

interface LoadedAccount {
  readonly data: SharedContextAccountData;
  readonly recordKinds: ReadonlyArray<SharedRecordKind>;
  readonly recordsAfter: RecordId | null;
  readonly importsAfter: ImportGrantId | null;
  readonly checkedAt: DateTime.Utc;
  readonly lists: AccountLists;
}

interface LoadedPageAccount extends Omit<LoadedAccount, "lists"> {
  readonly lists: PageAccountLists;
  readonly suppressionsAfter: SuppressionId | null;
  readonly suppressions: ReadonlyArray<Suppression>;
  readonly nextSuppressions: SuppressionId | null;
  readonly suppressionPagesSupported: boolean;
}

interface Refresh {
  readonly refreshing: boolean;
  readonly refreshError: string | null;
}

export type SharedContextAccountOverview =
  | { readonly kind: "signed-out" }
  | (SharedContextPartitionSessionView & { readonly kind: "loading" })
  | (SharedContextPartitionSessionView & {
      readonly kind: "failed";
      readonly message: string;
      readonly retrying: boolean;
    })
  | (SharedContextPartitionSessionView & { readonly kind: "disabled" })
  | (SharedContextPartitionSessionView &
      Refresh & {
        readonly kind: "ready";
        readonly overview: AccountOverview;
        readonly checkedAt: DateTime.Utc;
      });

export type SharedContextAccountView =
  | { readonly kind: "signed-out" }
  | (SharedContextSessionView & { readonly kind: "loading" })
  | (SharedContextSessionView & {
      readonly kind: "failed";
      readonly message: string;
      readonly retrying: boolean;
    })
  | (SharedContextSessionView & { readonly kind: "disabled" })
  | (SharedContextSessionView & LoadedAccount & Refresh & { readonly kind: "ready" });

export type SharedContextPageView =
  | { readonly kind: "signed-out" }
  | (SharedContextPartitionSessionView & { readonly kind: "loading" })
  | (SharedContextPartitionSessionView & {
      readonly kind: "failed";
      readonly message: string;
      readonly retrying: boolean;
    })
  | (SharedContextPartitionSessionView & { readonly kind: "disabled" })
  | (SharedContextPartitionSessionView & LoadedPageAccount & Refresh & { readonly kind: "ready" });

export interface PageMountOptions {
  readonly records?: boolean;
  readonly imports?: boolean;
  readonly suppressions?: boolean;
}

export interface RecordCheckInput {
  readonly partition: CachePartition;
  readonly key: CheckKey;
  readonly readAt: DateTime.Utc | null;
  readonly requestSeq?: number;
  readonly outcome: CheckOutcome;
  readonly activeBindingStamp?: string;
  readonly stored?: StoredSyncTime | null;
}

export interface ClearChecksFilter {
  readonly environmentId?: EnvironmentId;
  readonly kind?: CheckKey["kind"];
  readonly bindingStamp?: string;
}

export interface BusyToken {
  readonly id: number;
  readonly partition: CachePartition;
  readonly scope: BusyScope;
}

interface ActiveSession {
  readonly session: ManagedRelaySession;
  readonly partition: CachePartition;
  readonly partitionId: string;
  readonly sessionKey: string;
}

interface SessionTrackerState {
  readonly lastPartition: CachePartition | null;
  readonly active: ActiveSession | null;
}

interface ReviewCounts {
  readonly reviewItems: number;
  readonly planProposals: number | undefined;
}

interface ReadyOverviewEntry {
  readonly kind: "ready";
  readonly overview: AccountOverview;
  readonly checkedAt: DateTime.Utc;
  readonly wave: number;
  readonly generation: number;
}

interface DisabledOverviewEntry {
  readonly kind: "disabled";
  readonly checkedAt: DateTime.Utc;
  readonly wave: number;
  readonly generation: number;
}

type OverviewCacheEntry = ReadyOverviewEntry | DisabledOverviewEntry;

interface RecordsCacheEntry {
  readonly key: string;
  readonly request: RecordsRequest;
  readonly records: ReadonlyArray<SharedRecord>;
  readonly next: RecordId | null;
  readonly accountRevision: AccountRevision | null;
  readonly suppressions: ReadonlyArray<Suppression> | undefined;
  readonly contested: ContestedRecords;
  readonly loadedAt: DateTime.Utc;
  readonly wave: number;
  readonly generation: number;
  readonly boundCounts: ReviewCounts | null;
}

interface ImportsCacheEntry {
  readonly key: string;
  readonly after: ImportGrantId | null;
  readonly grants: ReadonlyArray<ImportGrant>;
  readonly next: ImportGrantId | null;
  readonly loadedAt: DateTime.Utc;
  readonly generation: number;
}

interface SuppressionsCacheEntry {
  readonly key: string;
  readonly after: SuppressionId | null;
  readonly suppressions: ReadonlyArray<Suppression>;
  readonly next: SuppressionId | null;
  readonly loadedAt: DateTime.Utc;
  readonly generation: number;
}

interface PartitionState {
  readonly generations: ReadonlyMap<string, number>;
  readonly wave: number;
  readonly overview: OverviewCacheEntry | null;
  readonly fallbackRecords: RecordsCacheEntry | null;
  readonly fallbackImports: ImportsCacheEntry | null;
  readonly fallbackSuppressions: SuppressionsCacheEntry | null;
  readonly recordsByKey: ReadonlyMap<string, RecordsCacheEntry>;
  readonly importsByKey: ReadonlyMap<string, ImportsCacheEntry>;
  readonly suppressionsByKey: ReadonlyMap<string, SuppressionsCacheEntry>;
  readonly listKeyOrder: ReadonlyArray<string>;
  readonly staleKeys: ReadonlySet<string>;
  readonly recordsRequest: RecordsRequest;
  readonly importsAfter: ImportGrantId | null;
  readonly suppressionsAfter: SuppressionId | null;
  readonly suppressionsAfterChangedAt: AccountRevision | null;
  readonly pendingRequests: ReadonlyMap<string, IdempotencyKey>;
  readonly pendingBatches: ReadonlyMap<string, PendingBatchEntry>;
  readonly pendingBatchesHydrated: boolean;
  readonly pendingControls: number;
  readonly checks: ReadonlyMap<string, CachedCheck>;
  readonly busy: BusyState;
  readonly activeBusyTokenId: number | null;
  readonly reloadingTargets: ReadonlyMap<string, ReadonlySet<AccountResource>>;
  readonly coherenceRetriedWaves: ReadonlySet<number>;
  readonly controlSemaphore: Semaphore.Semaphore;
}

const LOADED: ListState = { kind: "loaded" };
const OVERVIEW_KEY = resourceKey({ resource: "overview" });
const EMPTY_CHECKS: ReadonlyMap<string, CachedCheck> = new Map();
const EMPTY_PENDING_BATCHES: ReadonlyArray<PendingBatchEntry> = [];
const IDLE_RESULT: AsyncResult.AsyncResult<null, never> = AsyncResult.success(null);

const recordsKeyOf = (request: RecordsRequest): string =>
  resourceKey({ resource: "records", kinds: request.kinds, after: request.after });

const importsKeyOf = (after: ImportGrantId | null): string =>
  resourceKey({ resource: "imports", after });

const suppressionsKeyOf = (after: SuppressionId | null): string =>
  resourceKey({ resource: "suppressions", after });

const initialPartitionState = (): PartitionState => ({
  generations: new Map(),
  wave: 0,
  overview: null,
  fallbackRecords: null,
  fallbackImports: null,
  fallbackSuppressions: null,
  recordsByKey: new Map(),
  importsByKey: new Map(),
  suppressionsByKey: new Map(),
  listKeyOrder: [],
  staleKeys: new Set(),
  recordsRequest: { kinds: SharedRecordKind.literals, after: null },
  importsAfter: null,
  suppressionsAfter: null,
  suppressionsAfterChangedAt: null,
  pendingRequests: new Map(),
  pendingBatches: new Map(),
  pendingBatchesHydrated: false,
  pendingControls: 0,
  checks: new Map(),
  busy: IDLE_BUSY_STATE,
  activeBusyTokenId: null,
  reloadingTargets: new Map(),
  coherenceRetriedWaves: new Set(),
  controlSemaphore: Semaphore.makeUnsafe(1),
});

const failureMessage = (cause: Cause.Cause<unknown>): string => {
  const error = Cause.squash(cause);
  return error instanceof Error ? error.message : msg("Could not load shared context. Try again.");
};

const currentFailure = (result: AsyncResult.AsyncResult<unknown, unknown>): string | null =>
  AsyncResult.isFailure(result) ? failureMessage(result.cause) : null;

const settledFailure = (result: AsyncResult.AsyncResult<unknown, unknown>): string | null =>
  result.waiting ? null : currentFailure(result);

const unloadedList = (
  list: AsyncResult.AsyncResult<unknown, unknown>,
  account: AsyncResult.AsyncResult<unknown, unknown>,
): ListState => {
  const message = settledFailure(list) ?? settledFailure(account);
  return message === null ? { kind: "loading" } : { kind: "failed", message };
};

const normalizeOrigin = (relayUrl: string): string => {
  try {
    return new URL(relayUrl).origin;
  } catch {
    return relayUrl;
  }
};

const formatPartitionId = (partition: CachePartition): string =>
  `${partition.sessionEpoch}:${partition.relayOrigin}`;

const countsOf = (overview: AccountOverview): ReviewCounts => ({
  reviewItems: overview.reviewItems,
  planProposals: overview.planProposals,
});

const sameCounts = (left: ReviewCounts, right: ReviewCounts): boolean =>
  left.reviewItems === right.reviewItems && left.planProposals === right.planProposals;

const isEntryWaiting = (
  result: AsyncResult.AsyncResult<unknown, unknown>,
  entry: { readonly generation: number } | undefined,
  state: PartitionState,
  key: string,
): boolean => {
  if (!result.waiting) return false;
  if (entry === undefined) return true;
  const currentGeneration = state.generations.get(key) ?? 0;
  return entry.generation !== currentGeneration || state.staleKeys.has(key);
};

const isRecordsCoherent = (entry: RecordsCacheEntry, overview: ReadyOverviewEntry): boolean =>
  entry.wave === overview.wave &&
  (entry.accountRevision === null || entry.accountRevision === overview.overview.revision) &&
  (entry.boundCounts === null || sameCounts(entry.boundCounts, countsOf(overview.overview)));

const isSuppressionPagesSupported = (overview: OverviewCacheEntry | null): boolean =>
  overview?.kind === "ready" && overview.overview.capabilities?.suppressionPages === true;

const suppressionChangedAtFor = (
  state: PartitionState,
  after: SuppressionId,
): AccountRevision | undefined => {
  if (state.overview?.kind === "ready") {
    const match = state.overview.overview.suppressions.find((item) => item.suppressionId === after);
    if (match !== undefined) return match.changedAt;
  }
  for (const entry of state.suppressionsByKey.values()) {
    const match = entry.suppressions.find((item) => item.suppressionId === after);
    if (match !== undefined) return match.changedAt;
  }
  if (state.fallbackSuppressions !== null) {
    const match = state.fallbackSuppressions.suppressions.find(
      (item) => item.suppressionId === after,
    );
    if (match !== undefined) return match.changedAt;
  }
  return undefined;
};

const reviewItemCount = (records: ReadonlyArray<SharedRecord>): number => {
  let count = 0;
  for (const record of records) {
    if (record.body._tag === "review-item") count += 1;
  }
  return count;
};

const coldStraddleRetryResources = (
  overview: ReadyOverviewEntry,
  entry: RecordsCacheEntry,
): ReadonlySet<AccountResource> | null => {
  if (entry.wave !== overview.wave) return null;
  if (entry.accountRevision !== null && entry.accountRevision !== overview.overview.revision) {
    return entry.accountRevision < overview.overview.revision
      ? new Set<AccountResource>(["records"])
      : new Set<AccountResource>(["overview", "records"]);
  }
  if (!isRecordsCoherent(entry, overview)) return null;
  if (entry.records.some((record) => record.changedAt > overview.overview.revision)) {
    return new Set<AccountResource>(["overview", "records"]);
  }
  if (
    entry.request.after === null &&
    entry.next === null &&
    overview.overview.revision > 1 &&
    entry.request.kinds.includes("review-item") &&
    reviewItemCount(entry.records) !== overview.overview.reviewItems
  ) {
    return new Set<AccountResource>(["overview", "records"]);
  }
  return null;
};

function isAtomObserved(registry: AtomRegistry.AtomRegistry, atom: Atom.Atom<unknown>): boolean {
  const node = registry.getNodes().get(atom);
  if (node === undefined) return false;
  const visited = new Set([node]);
  const stack = [node];
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (current.listeners.size > 0) return true;
    for (const child of current.children) {
      if (!visited.has(child)) {
        visited.add(child);
        stack.push(child);
      }
    }
  }
  return false;
}

function isAtomWaiting(
  registry: AtomRegistry.AtomRegistry,
  atom: Atom.Atom<AsyncResult.AsyncResult<unknown, unknown>>,
): boolean {
  const node = registry.getNodes().get(atom);
  if (node === undefined) return false;
  const current = node.valueOption();
  return (
    Option.isSome(current) && AsyncResult.isAsyncResult(current.value) && current.value.waiting
  );
}

function isAtomSettledFailure(
  registry: AtomRegistry.AtomRegistry,
  atom: Atom.Atom<AsyncResult.AsyncResult<unknown, unknown>>,
): boolean {
  const node = registry.getNodes().get(atom);
  if (node === undefined) return false;
  const current = node.valueOption();
  return (
    Option.isSome(current) &&
    AsyncResult.isAsyncResult(current.value) &&
    AsyncResult.isFailure(current.value) &&
    !current.value.waiting
  );
}

const nowUtcFromRuntime = <R, ER>(
  rt: AsyncResult.AsyncResult<Context.Context<R>, ER>,
): DateTime.Utc => {
  if (AsyncResult.isSuccess(rt)) {
    const clock = Context.getOption(rt.value, Clock.Clock);
    if (Option.isSome(clock)) {
      return DateTime.makeUnsafe(clock.value.currentTimeMillisUnsafe());
    }
  }
  return DateTime.nowUnsafe();
};

const isManagedRelaySharedContextError = Schema.is(ManagedRelaySharedContextError);
const encodeCommand = Schema.encodeSync(Schema.fromJsonString(DirectAccountControlCommand));
const decodeRequestId = Schema.decodeSync(IdempotencyKey);

const pageOptionsKey = (options?: PageMountOptions): string =>
  `${options?.records === false ? 0 : 1}:${options?.imports === true ? 1 : 0}:${options?.suppressions === true ? 1 : 0}`;

const normalizePageOptions = (options?: PageMountOptions) => ({
  records: options?.records !== false,
  imports: options?.imports === true,
  suppressions: options?.suppressions === true,
});

export function createSharedContextAccountManager(
  runtime: Atom.AtomRuntime<ManagedRelayClient | SecureRandom.SecureRandom>,
  options?: SharedContextAccountManagerOptions,
) {
  const pendingBatchStore = options?.pendingBatchStore;
  let busySequence = 0;

  // Eager keepAlive tracker guarantees session and relay-origin transitions advance
  // sessionEpoch even while every view is unmounted (SCO-S1-CACHE-SESSION).
  const sessionTrackerAtom = Atom.make((get): SessionTrackerState => {
    const session = get(managedRelaySessionAtom);
    const rt = get(runtime);
    const relayOrigin = AsyncResult.isSuccess(rt)
      ? normalizeOrigin(Context.get(rt.value, ManagedRelayClient).relayUrl)
      : null;
    const previous = Option.getOrUndefined(get.self<SessionTrackerState>());
    const lastPartition = previous?.lastPartition ?? null;
    if (session === null || relayOrigin === null) {
      return { lastPartition, active: null };
    }
    const prevActive = previous?.active ?? null;
    if (
      prevActive !== null &&
      prevActive.session === session &&
      prevActive.partition.relayOrigin === relayOrigin
    ) {
      return previous!;
    }
    const partition = nextPartition(lastPartition, relayOrigin);
    return {
      lastPartition: partition,
      active: {
        session,
        partition,
        partitionId: formatPartitionId(partition),
        sessionKey: `shared-context-partition-${partition.sessionEpoch}`,
      },
    };
  }).pipe(Atom.keepAlive, Atom.setLazy(false));

  const partitionStateAtom = Atom.family((_partitionId: string) =>
    Atom.make<PartitionState>(initialPartitionState()).pipe(Atom.setIdleTTL(SESSION_CACHE_TTL_MS)),
  );
  const recordsRequestAtom = Atom.family((_partitionId: string) =>
    Atom.make<RecordsRequest>({ kinds: SharedRecordKind.literals, after: null }).pipe(
      Atom.setIdleTTL(SESSION_CACHE_TTL_MS),
    ),
  );
  const importsAfterAtom = Atom.family((_partitionId: string) =>
    Atom.make<ImportGrantId | null>(null).pipe(Atom.setIdleTTL(SESSION_CACHE_TTL_MS)),
  );
  const suppressionsAfterAtom = Atom.family((_partitionId: string) =>
    Atom.make<SuppressionId | null>(null).pipe(Atom.setIdleTTL(SESSION_CACHE_TTL_MS)),
  );
  const overviewTriggerAtom = Atom.family((_partitionId: string) =>
    Atom.make(0).pipe(Atom.setIdleTTL(SESSION_CACHE_TTL_MS)),
  );
  const recordsTriggerAtom = Atom.family((_partitionId: string) =>
    Atom.make(0).pipe(Atom.setIdleTTL(SESSION_CACHE_TTL_MS)),
  );
  const importsTriggerAtom = Atom.family((_partitionId: string) =>
    Atom.make(0).pipe(Atom.setIdleTTL(SESSION_CACHE_TTL_MS)),
  );
  const suppressionsTriggerAtom = Atom.family((_partitionId: string) =>
    Atom.make(0).pipe(Atom.setIdleTTL(SESSION_CACHE_TTL_MS)),
  );

  const activeForPartition = (
    registry: AtomRegistry.AtomRegistry,
    partition: CachePartition,
  ): ActiveSession | null => {
    const active = registry.get(sessionTrackerAtom).active;
    return active !== null && samePartition(active.partition, partition) ? active : null;
  };

  const hydratePendingBatches = Effect.fn("SharedContextAccount.hydratePendingBatches")(function* (
    registry: AtomRegistry.AtomRegistry,
    active: ActiveSession,
    options?: { readonly force?: boolean },
  ) {
    const force = options?.force === true;
    const state = registry.get(partitionStateAtom(active.partitionId));
    if (!force && state.pendingBatchesHydrated) return;
    const loaded =
      pendingBatchStore === undefined
        ? []
        : yield* pendingBatchStore.load(active.session.accountId, active.partition.relayOrigin);
    const live = activeForPartition(registry, active.partition);
    if (live === null || live.session !== active.session) return;
    registry.update(partitionStateAtom(active.partitionId), (current) => {
      if (!force && current.pendingBatchesHydrated) return current;
      const nextBatches = new Map(current.pendingBatches);
      const nextRequests = new Map(current.pendingRequests);
      for (const entry of loaded) {
        if (
          entry.accountId !== active.session.accountId ||
          entry.relayOrigin !== active.partition.relayOrigin
        ) {
          continue;
        }
        const existing = nextBatches.get(entry.payloadKey);
        if (existing === undefined) {
          nextBatches.set(entry.payloadKey, entry);
        } else if (entry.unresolvedDowngrade && !existing.unresolvedDowngrade) {
          nextBatches.set(entry.payloadKey, { ...existing, unresolvedDowngrade: true });
        }
        if (!nextRequests.has(entry.payloadKey)) {
          nextRequests.set(entry.payloadKey, entry.idempotencyKey);
        }
      }
      return {
        ...current,
        pendingBatches: nextBatches,
        pendingRequests: nextRequests,
        pendingBatchesHydrated: true,
      };
    });
  });

  const persistPendingBatches = Effect.fn("SharedContextAccount.persistPendingBatches")(function* (
    registry: AtomRegistry.AtomRegistry,
    active: ActiveSession,
  ) {
    if (pendingBatchStore === undefined) return;
    const entries = [
      ...registry.get(partitionStateAtom(active.partitionId)).pendingBatches.values(),
    ];
    yield* pendingBatchStore.save(active.session.accountId, active.partition.relayOrigin, entries);
  });

  const upsertPendingBatch = Effect.fn("SharedContextAccount.upsertPendingBatch")(function* (
    registry: AtomRegistry.AtomRegistry,
    active: ActiveSession,
    entry: PendingBatchEntry,
  ) {
    if (pendingBatchStore === undefined) return;
    if (pendingBatchStore.upsert !== undefined) {
      yield* pendingBatchStore.upsert(entry);
      return;
    }
    yield* persistPendingBatches(registry, active);
  });

  const removePendingBatch = Effect.fn("SharedContextAccount.removePendingBatch")(function* (
    registry: AtomRegistry.AtomRegistry,
    active: ActiveSession,
    payloadKey: string,
  ) {
    if (pendingBatchStore === undefined) return;
    if (pendingBatchStore.remove !== undefined) {
      yield* pendingBatchStore.remove(
        active.session.accountId,
        active.partition.relayOrigin,
        payloadKey,
      );
      return;
    }
    yield* persistPendingBatches(registry, active);
  });

  const mountedListKeys = (
    registry: AtomRegistry.AtomRegistry,
    partitionId: string,
    state: PartitionState,
  ): ReadonlySet<string> => {
    const mounted = new Set<string>();
    if (isAtomObserved(registry, recordsFetchAtom(partitionId))) {
      mounted.add(recordsKeyOf(state.recordsRequest));
    }
    if (isAtomObserved(registry, importsFetchAtom(partitionId))) {
      mounted.add(importsKeyOf(state.importsAfter));
    }
    if (isAtomObserved(registry, suppressionsFetchAtom(partitionId))) {
      mounted.add(suppressionsKeyOf(state.suppressionsAfter));
    }
    return mounted;
  };

  const applyEviction = (
    registry: AtomRegistry.AtomRegistry,
    partitionId: string,
    state: PartitionState,
    touchedKey: string,
    maps: {
      readonly recordsByKey: Map<string, RecordsCacheEntry>;
      readonly importsByKey: Map<string, ImportsCacheEntry>;
      readonly suppressionsByKey: Map<string, SuppressionsCacheEntry>;
      readonly staleKeys: Set<string>;
    },
  ): ReadonlyArray<string> => {
    const ordered = touchListKey(state.listKeyOrder, touchedKey);
    const { kept, evicted } = evictListKeys(
      ordered,
      mountedListKeys(registry, partitionId, state),
      MAX_CACHED_LIST_KEYS,
    );
    for (const evictedKey of evicted) {
      maps.recordsByKey.delete(evictedKey);
      maps.importsByKey.delete(evictedKey);
      maps.suppressionsByKey.delete(evictedKey);
      maps.staleKeys.delete(evictedKey);
    }
    return kept;
  };

  const markResourceReloadSettled = (
    registry: AtomRegistry.AtomRegistry,
    partition: CachePartition,
    resource: AccountResource,
  ) => {
    const active = activeForPartition(registry, partition);
    if (active === null) return;
    registry.update(partitionStateAtom(active.partitionId), (state) => {
      if (state.reloadingTargets.size === 0) return state;
      let changed = false;
      const nextTargets = new Map<string, ReadonlySet<AccountResource>>();
      const nextReloading = new Set(state.busy.reloading);
      for (const [rowKey, pending] of state.reloadingTargets) {
        if (!pending.has(resource)) {
          nextTargets.set(rowKey, pending);
          continue;
        }
        changed = true;
        const remaining = new Set(pending);
        remaining.delete(resource);
        if (remaining.size === 0) {
          nextReloading.delete(rowKey);
        } else {
          nextTargets.set(rowKey, remaining);
        }
      }
      if (!changed) return state;
      return {
        ...state,
        busy: { ...state.busy, reloading: nextReloading },
        reloadingTargets: nextTargets,
      };
    });
  };

  const triggerAtomFor = (partitionId: string, resource: AccountResource) => {
    switch (resource) {
      case "overview":
        return overviewTriggerAtom(partitionId);
      case "records":
        return recordsTriggerAtom(partitionId);
      case "imports":
        return importsTriggerAtom(partitionId);
      case "suppressions":
        return suppressionsTriggerAtom(partitionId);
      default: {
        const unhandled: never = resource;
        return unhandled;
      }
    }
  };

  const fetchAtomFor = (
    partitionId: string,
    resource: AccountResource,
  ): Atom.Atom<AsyncResult.AsyncResult<unknown, unknown>> => {
    switch (resource) {
      case "overview":
        return overviewFetchAtom(partitionId);
      case "records":
        return recordsFetchAtom(partitionId);
      case "imports":
        return importsFetchAtom(partitionId);
      case "suppressions":
        return suppressionsFetchAtom(partitionId);
      default: {
        const unhandled: never = resource;
        return unhandled;
      }
    }
  };

  const invalidateResources = (
    registry: AtomRegistry.AtomRegistry,
    active: ActiveSession,
    resources: ReadonlySet<AccountResource>,
    options?: {
      readonly clearChecks?: boolean;
      readonly reloadingRowKey?: string;
      readonly forceBumpWave?: boolean;
    },
  ) => {
    if (resources.size === 0) {
      if (options?.clearChecks) {
        registry.update(partitionStateAtom(active.partitionId), (state) => ({
          ...state,
          checks: new Map(),
        }));
      }
      return;
    }
    const { partition, partitionId } = active;
    const bumpWave =
      options?.forceBumpWave === true || (resources.has("overview") && resources.has("records"));
    const mountedReloading = new Set<AccountResource>();
    for (const resource of resources) {
      if (isAtomObserved(registry, fetchAtomFor(partitionId, resource))) {
        mountedReloading.add(resource);
      }
    }
    Atom.batch(() => {
      registry.update(partitionStateAtom(partitionId), (state) => {
        const nextGenerations = new Map(state.generations);
        const nextStale = new Set(state.staleKeys);
        const touchKey = (key: string) => {
          const current = readTicket(partition, key, nextGenerations.get(key) ?? 0);
          nextGenerations.set(key, bumpGeneration(current).generation);
          nextStale.add(key);
        };
        if (resources.has("overview")) {
          touchKey(OVERVIEW_KEY);
        }
        if (resources.has("records")) {
          touchKey(recordsKeyOf(state.recordsRequest));
          for (const key of state.recordsByKey.keys()) touchKey(key);
        }
        if (resources.has("imports")) {
          touchKey(importsKeyOf(state.importsAfter));
          for (const key of state.importsByKey.keys()) touchKey(key);
        }
        if (resources.has("suppressions")) {
          touchKey(suppressionsKeyOf(state.suppressionsAfter));
          for (const key of state.suppressionsByKey.keys()) touchKey(key);
        }
        let nextBusy = state.busy;
        let nextTargets = state.reloadingTargets;
        if (options?.reloadingRowKey !== undefined && mountedReloading.size > 0) {
          const nextReloading = new Set(state.busy.reloading);
          nextReloading.add(options.reloadingRowKey);
          nextBusy = { ...state.busy, reloading: nextReloading };
          const updatedTargets = new Map(state.reloadingTargets);
          updatedTargets.set(options.reloadingRowKey, mountedReloading);
          nextTargets = updatedTargets;
        }
        return {
          ...state,
          generations: nextGenerations,
          wave: bumpWave ? state.wave + 1 : state.wave,
          staleKeys: nextStale,
          checks: options?.clearChecks ? new Map() : state.checks,
          busy: nextBusy,
          reloadingTargets: nextTargets,
        };
      });
      // Only mounted resources trigger inside Atom.batch; batchRebuildNode eagerly rebuilds
      // every stale node, so unmounted triggers must run outside to stay lazy until mount.
      for (const resource of mountedReloading) {
        const trigger = triggerAtomFor(partitionId, resource);
        registry.set(trigger, registry.get(trigger) + 1);
      }
    });
    for (const resource of resources) {
      if (mountedReloading.has(resource)) continue;
      const trigger = triggerAtomFor(partitionId, resource);
      registry.set(trigger, registry.get(trigger) + 1);
    }
  };

  const overviewFetchAtom = Atom.family((partitionId: string) =>
    runtime
      .atom((get) => {
        get(overviewTriggerAtom(partitionId));
        const active = get.once(sessionTrackerAtom).active;
        if (active === null || active.partitionId !== partitionId) {
          return Effect.fail(new SharedContextSessionError({ reason: "session-changed" }));
        }
        const { session, partition } = active;
        const startState = get.once(partitionStateAtom(partitionId));
        const ticket = readTicket(
          partition,
          OVERVIEW_KEY,
          startState.generations.get(OVERVIEW_KEY) ?? 0,
        );
        const fetchWave = startState.wave;

        return Effect.gen(function* () {
          const result = yield* querySharedContextAccount(get.registry, session, {
            _tag: "overview",
            summary: true,
          });
          const live = activeForPartition(get.registry, partition);
          if (live === null) {
            return yield* new SharedContextSessionError({ reason: "session-changed" });
          }
          const latestState = get.registry.get(partitionStateAtom(partitionId));
          const currentTicket = readTicket(
            partition,
            OVERVIEW_KEY,
            latestState.generations.get(OVERVIEW_KEY) ?? 0,
          );
          if (!acceptsRead(currentTicket, ticket)) {
            return latestState.overview;
          }
          const checkedAt = yield* DateTime.now;
          if (result._tag === "not-enabled") {
            const disabled: DisabledOverviewEntry = {
              kind: "disabled",
              checkedAt,
              wave: fetchWave,
              generation: ticket.generation,
            };
            get.registry.update(partitionStateAtom(partitionId), (state) => {
              const staleKeys = new Set(state.staleKeys);
              staleKeys.delete(OVERVIEW_KEY);
              return {
                ...state,
                overview: disabled,
                fallbackRecords: null,
                fallbackImports: null,
                fallbackSuppressions: null,
                recordsByKey: new Map(),
                importsByKey: new Map(),
                suppressionsByKey: new Map(),
                listKeyOrder: [],
                staleKeys,
              };
            });
            return disabled;
          }
          if (result._tag !== "overview") {
            return yield* new SharedContextSessionError({ reason: "unexpected-response" });
          }
          const entry: ReadyOverviewEntry = {
            kind: "ready",
            overview: result.overview,
            checkedAt,
            wave: fetchWave,
            generation: ticket.generation,
          };
          let coherenceRetry: ReadonlySet<AccountResource> | null = null;
          get.registry.update(partitionStateAtom(partitionId), (state) => {
            const staleKeys = new Set(state.staleKeys);
            staleKeys.delete(OVERVIEW_KEY);
            const nextRecordsByKey = new Map(state.recordsByKey);
            const counts = countsOf(result.overview);
            for (const [key, rec] of state.recordsByKey) {
              if (rec.wave === fetchWave && rec.boundCounts === null) {
                nextRecordsByKey.set(key, { ...rec, boundCounts: counts });
              }
            }
            const activeRecKey = recordsKeyOf(state.recordsRequest);
            const activeRec = nextRecordsByKey.get(activeRecKey);
            let nextFallback = state.fallbackRecords;
            if (activeRec !== undefined && isRecordsCoherent(activeRec, entry)) {
              nextFallback = activeRec;
            }
            if (activeRec !== undefined && !state.coherenceRetriedWaves.has(fetchWave)) {
              coherenceRetry = coldStraddleRetryResources(entry, activeRec);
            }
            const nextRetried =
              coherenceRetry !== null
                ? new Set([...state.coherenceRetriedWaves, fetchWave])
                : state.coherenceRetriedWaves;
            return {
              ...state,
              overview: entry,
              recordsByKey: nextRecordsByKey,
              fallbackRecords: nextFallback,
              staleKeys,
              coherenceRetriedWaves: nextRetried,
            };
          });
          if (coherenceRetry !== null) {
            const stillLive = activeForPartition(get.registry, partition);
            if (stillLive !== null) {
              invalidateResources(get.registry, stillLive, coherenceRetry);
            }
          }
          if (!get.registry.get(partitionStateAtom(partitionId)).pendingBatchesHydrated) {
            const stillLive = activeForPartition(get.registry, partition);
            if (stillLive !== null) {
              yield* hydratePendingBatches(get.registry, stillLive);
            }
          }
          return entry;
        }).pipe(
          Effect.onExit((exit) =>
            Effect.sync(() => {
              if (Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)) return;
              const live = activeForPartition(get.registry, partition);
              if (live === null) return;
              const latest = get.registry.get(partitionStateAtom(partitionId));
              const currentTicket = readTicket(
                partition,
                OVERVIEW_KEY,
                latest.generations.get(OVERVIEW_KEY) ?? 0,
              );
              if (acceptsRead(currentTicket, ticket)) {
                markResourceReloadSettled(get.registry, partition, "overview");
              }
            }),
          ),
        );
      })
      .pipe(Atom.setIdleTTL(SESSION_CACHE_TTL_MS)),
  );

  const recordsFetchAtom = Atom.family((partitionId: string) =>
    runtime
      .atom((get) => {
        const request = get(recordsRequestAtom(partitionId));
        get(recordsTriggerAtom(partitionId));
        const active = get.once(sessionTrackerAtom).active;
        if (active === null || active.partitionId !== partitionId) {
          return Effect.fail(new SharedContextSessionError({ reason: "session-changed" }));
        }
        const { session, partition } = active;
        const startState = get.once(partitionStateAtom(partitionId));
        const key = recordsKeyOf(request);
        const cached = startState.recordsByKey.get(key);
        const now = nowUtcFromRuntime(get.once(runtime));
        const isStale = startState.staleKeys.has(key);
        const waveMatches =
          startState.overview?.kind !== "ready" || cached?.wave === startState.overview.wave;
        if (
          cached !== undefined &&
          !isStale &&
          waveMatches &&
          !shouldRevalidate(cached.loadedAt, now)
        ) {
          return Effect.succeed(cached);
        }

        const ticket = readTicket(partition, key, startState.generations.get(key) ?? 0);
        const fetchWave = startState.wave;

        return Effect.gen(function* () {
          const result = yield* querySharedContextAccount(get.registry, session, {
            _tag: "records",
            sharedProjectId: null,
            kinds: request.kinds,
            after: request.after,
            limit: RECORD_IDS_LIMIT,
          });
          const live = activeForPartition(get.registry, partition);
          if (live === null) {
            return yield* new SharedContextSessionError({ reason: "session-changed" });
          }
          if (result._tag === "not-enabled") return null;
          if (result._tag !== "records") {
            return yield* new SharedContextSessionError({ reason: "unexpected-response" });
          }
          const contested = yield* queryContestedRecords(get.registry, session, result.records);
          const stillLive = activeForPartition(get.registry, partition);
          if (stillLive === null) {
            return yield* new SharedContextSessionError({ reason: "session-changed" });
          }
          const latestState = get.registry.get(partitionStateAtom(partitionId));
          const currentTicket = readTicket(partition, key, latestState.generations.get(key) ?? 0);
          if (!acceptsRead(currentTicket, ticket)) {
            return latestState.recordsByKey.get(key) ?? null;
          }
          const loadedAt = yield* DateTime.now;
          let coherenceRetry: ReadonlySet<AccountResource> | null = null;
          let committed: RecordsCacheEntry | null = null;
          get.registry.update(partitionStateAtom(partitionId), (state) => {
            const ov = state.overview;
            const boundCounts =
              ov?.kind === "ready" && ov.wave === fetchWave ? countsOf(ov.overview) : null;
            const entry: RecordsCacheEntry = {
              key,
              request,
              records: result.records,
              next: result.next,
              accountRevision: result.accountRevision ?? null,
              suppressions: result.suppressions,
              contested,
              loadedAt,
              wave: fetchWave,
              generation: ticket.generation,
              boundCounts,
            };
            committed = entry;
            const recordsByKey = new Map(state.recordsByKey);
            const importsByKey = new Map(state.importsByKey);
            const suppressionsByKey = new Map(state.suppressionsByKey);
            const staleKeys = new Set(state.staleKeys);
            recordsByKey.set(key, entry);
            staleKeys.delete(key);
            const listKeyOrder = applyEviction(get.registry, partitionId, state, key, {
              recordsByKey,
              importsByKey,
              suppressionsByKey,
              staleKeys,
            });
            const isCurrentRequest = recordsKeyOf(state.recordsRequest) === key;
            const coherentWithCurrentOverview =
              ov?.kind === "ready" && isRecordsCoherent(entry, ov);
            const nextFallback =
              isCurrentRequest && coherentWithCurrentOverview ? entry : state.fallbackRecords;
            if (
              isCurrentRequest &&
              ov?.kind === "ready" &&
              !state.coherenceRetriedWaves.has(fetchWave)
            ) {
              coherenceRetry = coldStraddleRetryResources(ov, entry);
            }
            const nextRetried =
              coherenceRetry !== null
                ? new Set([...state.coherenceRetriedWaves, fetchWave])
                : state.coherenceRetriedWaves;
            return {
              ...state,
              recordsByKey,
              importsByKey,
              suppressionsByKey,
              listKeyOrder,
              staleKeys,
              fallbackRecords: nextFallback,
              coherenceRetriedWaves: nextRetried,
            };
          });
          if (coherenceRetry !== null) {
            const activeAfter = activeForPartition(get.registry, partition);
            if (activeAfter !== null) {
              invalidateResources(get.registry, activeAfter, coherenceRetry);
            }
          }
          return committed;
        }).pipe(
          Effect.onExit((exit) =>
            Effect.sync(() => {
              if (Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)) return;
              const live = activeForPartition(get.registry, partition);
              if (live === null) return;
              const latest = get.registry.get(partitionStateAtom(partitionId));
              const currentTicket = readTicket(partition, key, latest.generations.get(key) ?? 0);
              if (acceptsRead(currentTicket, ticket)) {
                markResourceReloadSettled(get.registry, partition, "records");
              }
            }),
          ),
        );
      })
      .pipe(Atom.setIdleTTL(SESSION_CACHE_TTL_MS)),
  );

  const importsFetchAtom = Atom.family((partitionId: string) =>
    runtime
      .atom((get) => {
        const after = get(importsAfterAtom(partitionId));
        get(importsTriggerAtom(partitionId));
        const active = get.once(sessionTrackerAtom).active;
        if (active === null || active.partitionId !== partitionId) {
          return Effect.fail(new SharedContextSessionError({ reason: "session-changed" }));
        }
        const { session, partition } = active;
        const startState = get.once(partitionStateAtom(partitionId));
        const key = importsKeyOf(after);
        const cached = startState.importsByKey.get(key);
        const now = nowUtcFromRuntime(get.once(runtime));
        if (
          cached !== undefined &&
          !startState.staleKeys.has(key) &&
          !shouldRevalidate(cached.loadedAt, now)
        ) {
          return Effect.succeed(cached);
        }

        const ticket = readTicket(partition, key, startState.generations.get(key) ?? 0);

        return Effect.gen(function* () {
          const result = yield* querySharedContextAccount(get.registry, session, {
            _tag: "import-grants",
            environmentId: null,
            after,
            limit: 50,
          });
          const live = activeForPartition(get.registry, partition);
          if (live === null) {
            return yield* new SharedContextSessionError({ reason: "session-changed" });
          }
          if (result._tag === "not-enabled") return null;
          if (result._tag !== "import-grants") {
            return yield* new SharedContextSessionError({ reason: "unexpected-response" });
          }
          const latestState = get.registry.get(partitionStateAtom(partitionId));
          const currentTicket = readTicket(partition, key, latestState.generations.get(key) ?? 0);
          if (!acceptsRead(currentTicket, ticket)) {
            return latestState.importsByKey.get(key) ?? null;
          }
          const loadedAt = yield* DateTime.now;
          const entry: ImportsCacheEntry = {
            key,
            after,
            grants: result.grants,
            next: result.next,
            loadedAt,
            generation: ticket.generation,
          };
          get.registry.update(partitionStateAtom(partitionId), (state) => {
            const recordsByKey = new Map(state.recordsByKey);
            const importsByKey = new Map(state.importsByKey);
            const suppressionsByKey = new Map(state.suppressionsByKey);
            const staleKeys = new Set(state.staleKeys);
            importsByKey.set(key, entry);
            staleKeys.delete(key);
            const listKeyOrder = applyEviction(get.registry, partitionId, state, key, {
              recordsByKey,
              importsByKey,
              suppressionsByKey,
              staleKeys,
            });
            return {
              ...state,
              recordsByKey,
              importsByKey,
              suppressionsByKey,
              listKeyOrder,
              staleKeys,
              fallbackImports:
                importsKeyOf(state.importsAfter) === key ? entry : state.fallbackImports,
            };
          });
          return entry;
        }).pipe(
          Effect.onExit((exit) =>
            Effect.sync(() => {
              if (Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)) return;
              const live = activeForPartition(get.registry, partition);
              if (live === null) return;
              const latest = get.registry.get(partitionStateAtom(partitionId));
              const currentTicket = readTicket(partition, key, latest.generations.get(key) ?? 0);
              if (acceptsRead(currentTicket, ticket)) {
                markResourceReloadSettled(get.registry, partition, "imports");
              }
            }),
          ),
        );
      })
      .pipe(Atom.setIdleTTL(SESSION_CACHE_TTL_MS)),
  );

  const suppressionsFetchAtom = Atom.family((partitionId: string) =>
    runtime
      .atom((get) => {
        const after = get(suppressionsAfterAtom(partitionId));
        get(suppressionsTriggerAtom(partitionId));
        const active = get.once(sessionTrackerAtom).active;
        if (active === null || active.partitionId !== partitionId) {
          return Effect.fail(new SharedContextSessionError({ reason: "session-changed" }));
        }
        const { session, partition } = active;
        const startState = get.once(partitionStateAtom(partitionId));
        // Hard capability fence: never issue suppressions queries to relays without suppressionPages.
        if (!isSuppressionPagesSupported(startState.overview)) {
          return Effect.succeed(null);
        }
        const key = suppressionsKeyOf(after);
        const cached = startState.suppressionsByKey.get(key);
        const now = nowUtcFromRuntime(get.once(runtime));
        if (
          cached !== undefined &&
          !startState.staleKeys.has(key) &&
          !shouldRevalidate(cached.loadedAt, now)
        ) {
          return Effect.succeed(cached);
        }

        const ticket = readTicket(partition, key, startState.generations.get(key) ?? 0);

        return Effect.gen(function* () {
          const afterChangedAt =
            after === null
              ? undefined
              : (startState.suppressionsAfterChangedAt ??
                suppressionChangedAtFor(startState, after));
          const result = yield* querySharedContextSuppressions(get.registry, session, {
            _tag: "suppressions",
            after,
            ...(afterChangedAt === undefined ? {} : { afterChangedAt }),
            limit: OVERVIEW_SUPPRESSION_LIMIT,
          }).pipe(
            Effect.catchIf(
              (error) =>
                error._tag === "ManagedRelaySharedContextError" &&
                (error.failure === "unavailable" ||
                  (HttpClientError.isHttpClientError(error.cause) &&
                    error.cause.response?.status === RELAY_UNDECODABLE_PAYLOAD_STATUS)),
              () => Effect.succeed({ _tag: "unsupported-query" as const }),
            ),
          );
          const live = activeForPartition(get.registry, partition);
          if (live === null) {
            return yield* new SharedContextSessionError({ reason: "session-changed" });
          }
          const latestState = get.registry.get(partitionStateAtom(partitionId));
          const currentTicket = readTicket(partition, key, latestState.generations.get(key) ?? 0);
          if (!acceptsRead(currentTicket, ticket)) {
            return latestState.suppressionsByKey.get(key) ?? null;
          }
          if (result._tag === "unsupported-query") {
            yield* Effect.yieldNow;
            const stillLive = activeForPartition(get.registry, partition);
            if (stillLive !== null) {
              Atom.batch(() => {
                get.registry.update(partitionStateAtom(partitionId), (state) => {
                  const staleKeys = new Set(state.staleKeys);
                  staleKeys.delete(key);
                  const nextOverview =
                    state.overview?.kind === "ready"
                      ? {
                          ...state.overview,
                          overview: {
                            ...state.overview.overview,
                            capabilities: {
                              ...state.overview.overview.capabilities,
                              suppressionPages: false,
                            },
                          },
                        }
                      : state.overview;
                  return {
                    ...state,
                    overview: nextOverview,
                    suppressionsAfter: null,
                    suppressionsAfterChangedAt: null,
                    suppressionsByKey: new Map(),
                    staleKeys,
                    fallbackSuppressions: null,
                  };
                });
                if (after !== null) {
                  get.registry.set(suppressionsAfterAtom(partitionId), null);
                }
                invalidateResources(
                  get.registry,
                  stillLive,
                  new Set<AccountResource>(["overview"]),
                );
              });
            }
            return null;
          }
          if (result._tag === "not-found") {
            yield* Effect.yieldNow;
            const stillLive = activeForPartition(get.registry, partition);
            if (stillLive !== null) {
              Atom.batch(() => {
                get.registry.update(partitionStateAtom(partitionId), (state) => {
                  const staleKeys = new Set(state.staleKeys);
                  staleKeys.delete(key);
                  return {
                    ...state,
                    suppressionsAfter: null,
                    suppressionsAfterChangedAt: null,
                    suppressionsByKey: new Map(),
                    staleKeys,
                    fallbackSuppressions: null,
                  };
                });
                if (after !== null) {
                  get.registry.set(suppressionsAfterAtom(partitionId), null);
                }
                invalidateResources(
                  get.registry,
                  stillLive,
                  new Set<AccountResource>(["overview", "suppressions"]),
                );
              });
            }
            return null;
          }
          if (result._tag === "not-enabled") {
            yield* Effect.yieldNow;
            const stillLive = activeForPartition(get.registry, partition);
            if (stillLive !== null) {
              invalidateResources(get.registry, stillLive, new Set<AccountResource>(["overview"]));
            }
            return null;
          }
          const loadedAt = yield* DateTime.now;
          const entry: SuppressionsCacheEntry = {
            key,
            after,
            suppressions: result.suppressions,
            next: result.next,
            loadedAt,
            generation: ticket.generation,
          };
          get.registry.update(partitionStateAtom(partitionId), (state) => {
            const recordsByKey = new Map(state.recordsByKey);
            const importsByKey = new Map(state.importsByKey);
            const suppressionsByKey = new Map(state.suppressionsByKey);
            const staleKeys = new Set(state.staleKeys);
            suppressionsByKey.set(key, entry);
            staleKeys.delete(key);
            const listKeyOrder = applyEviction(get.registry, partitionId, state, key, {
              recordsByKey,
              importsByKey,
              suppressionsByKey,
              staleKeys,
            });
            return {
              ...state,
              recordsByKey,
              importsByKey,
              suppressionsByKey,
              listKeyOrder,
              staleKeys,
              fallbackSuppressions:
                suppressionsKeyOf(state.suppressionsAfter) === key
                  ? entry
                  : state.fallbackSuppressions,
            };
          });
          return entry;
        }).pipe(
          Effect.onExit((exit) =>
            Effect.sync(() => {
              if (Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)) return;
              const live = activeForPartition(get.registry, partition);
              if (live === null) return;
              const latest = get.registry.get(partitionStateAtom(partitionId));
              const currentTicket = readTicket(partition, key, latest.generations.get(key) ?? 0);
              if (acceptsRead(currentTicket, ticket)) {
                markResourceReloadSettled(get.registry, partition, "suppressions");
              }
            }),
          ),
        );
      })
      .pipe(Atom.setIdleTTL(SESSION_CACHE_TTL_MS)),
  );

  const revalidateOnMount = (
    registry: AtomRegistry.AtomRegistry,
    active: ActiveSession,
    now: DateTime.Utc,
    mounted: {
      readonly records: boolean;
      readonly imports: boolean;
      readonly suppressions: boolean;
    },
  ) => {
    const { partitionId } = active;
    const state = registry.get(partitionStateAtom(partitionId));
    const toRefresh = new Set<AccountResource>();
    const overviewReadyOrDisabled = state.overview !== null;
    const overviewNeedsRefresh =
      !isAtomWaiting(registry, overviewFetchAtom(partitionId)) &&
      ((overviewReadyOrDisabled &&
        (state.staleKeys.has(OVERVIEW_KEY) || shouldRevalidate(state.overview.checkedAt, now))) ||
        (!overviewReadyOrDisabled &&
          isAtomSettledFailure(registry, overviewFetchAtom(partitionId))));
    if (overviewNeedsRefresh) {
      toRefresh.add("overview");
    }

    const rKey = recordsKeyOf(state.recordsRequest);
    const cachedRecords = state.recordsByKey.get(rKey);
    const recordsWillFetchCold =
      mounted.records && state.overview?.kind !== "disabled" && cachedRecords === undefined;
    if (
      mounted.records &&
      state.overview?.kind !== "disabled" &&
      !isAtomWaiting(registry, recordsFetchAtom(partitionId))
    ) {
      if (
        (cachedRecords !== undefined &&
          (state.staleKeys.has(rKey) || shouldRevalidate(cachedRecords.loadedAt, now))) ||
        (cachedRecords === undefined &&
          isAtomSettledFailure(registry, recordsFetchAtom(partitionId)))
      ) {
        toRefresh.add("records");
      }
    }

    if (
      mounted.imports &&
      state.overview?.kind !== "disabled" &&
      !isAtomWaiting(registry, importsFetchAtom(partitionId))
    ) {
      const iKey = importsKeyOf(state.importsAfter);
      const cachedImports = state.importsByKey.get(iKey);
      if (
        (cachedImports !== undefined &&
          (state.staleKeys.has(iKey) || shouldRevalidate(cachedImports.loadedAt, now))) ||
        (cachedImports === undefined &&
          isAtomSettledFailure(registry, importsFetchAtom(partitionId)))
      ) {
        toRefresh.add("imports");
      }
    }

    if (
      mounted.suppressions &&
      isSuppressionPagesSupported(state.overview) &&
      !isAtomWaiting(registry, suppressionsFetchAtom(partitionId))
    ) {
      const sKey = suppressionsKeyOf(state.suppressionsAfter);
      const cachedSuppressions = state.suppressionsByKey.get(sKey);
      if (
        (cachedSuppressions !== undefined &&
          (state.staleKeys.has(sKey) || shouldRevalidate(cachedSuppressions.loadedAt, now))) ||
        (cachedSuppressions === undefined &&
          isAtomSettledFailure(registry, suppressionsFetchAtom(partitionId)))
      ) {
        toRefresh.add("suppressions");
      }
    }

    if (toRefresh.size > 0) {
      invalidateResources(registry, active, toRefresh, {
        forceBumpWave:
          toRefresh.has("overview") && (toRefresh.has("records") || recordsWillFetchCold),
      });
    }
  };

  const accountAtom = Atom.make((get): SharedContextAccountOverview => {
    const tracker = get(sessionTrackerAtom);
    const session = get(managedRelaySessionAtom);
    const rt = get(runtime);
    if (session === null) return { kind: "signed-out" };
    const active = tracker.active;
    if (active === null) {
      return {
        kind: "loading",
        session,
        sessionKey: "shared-context-initializing",
        partition: nextPartition(tracker.lastPartition, ""),
        pending: false,
      };
    }
    if (Option.isNone(get.self())) {
      revalidateOnMount(get.registry, active, nowUtcFromRuntime(rt), {
        records: false,
        imports: false,
        suppressions: false,
      });
    }
    const { partition, partitionId, sessionKey } = active;
    const state = get(partitionStateAtom(partitionId));
    const overviewResult = get(overviewFetchAtom(partitionId));
    const base: SharedContextPartitionSessionView = {
      session,
      sessionKey,
      partition,
      pending: state.pendingControls > 0,
    };
    if (state.overview?.kind === "disabled") {
      return { ...base, kind: "disabled" };
    }
    if (state.overview?.kind === "ready") {
      return {
        ...base,
        kind: "ready",
        overview: state.overview.overview,
        checkedAt: state.overview.checkedAt,
        refreshing: isEntryWaiting(overviewResult, state.overview, state, OVERVIEW_KEY),
        refreshError: currentFailure(overviewResult),
      };
    }
    return AsyncResult.isFailure(overviewResult)
      ? {
          ...base,
          kind: "failed",
          message: failureMessage(overviewResult.cause),
          retrying: overviewResult.waiting,
        }
      : { ...base, kind: "loading" };
  });

  const buildPageView = (
    get: Atom.AtomContext,
    mounted: {
      readonly records: boolean;
      readonly imports: boolean;
      readonly suppressions: boolean;
    },
  ): SharedContextPageView => {
    const tracker = get(sessionTrackerAtom);
    const session = get(managedRelaySessionAtom);
    const rt = get(runtime);
    if (session === null) return { kind: "signed-out" };
    const active = tracker.active;
    if (active === null) {
      return {
        kind: "loading",
        session,
        sessionKey: "shared-context-initializing",
        partition: nextPartition(tracker.lastPartition, ""),
        pending: false,
      };
    }
    const { partition, partitionId, sessionKey } = active;

    if (Option.isNone(get.self())) {
      revalidateOnMount(get.registry, active, nowUtcFromRuntime(rt), {
        records: mounted.records,
        imports: mounted.imports,
        suppressions: mounted.suppressions,
      });
    }

    const state = get(partitionStateAtom(partitionId));
    const overviewResult = get(overviewFetchAtom(partitionId));
    const base: SharedContextPartitionSessionView = {
      session,
      sessionKey,
      partition,
      pending: state.pendingControls > 0,
    };
    if (state.overview?.kind === "disabled") {
      return { ...base, kind: "disabled" };
    }

    // Parallel cold mount: records and explicitly mounted imports start without waiting on overview.
    const recordsResult = mounted.records ? get(recordsFetchAtom(partitionId)) : IDLE_RESULT;
    const importsResult = mounted.imports ? get(importsFetchAtom(partitionId)) : IDLE_RESULT;
    // Suppressions wait for overview capability advertisement so old relays receive zero queries.
    const suppressionPagesSupported = isSuppressionPagesSupported(state.overview);
    const suppressionsResult =
      mounted.suppressions && suppressionPagesSupported
        ? get(suppressionsFetchAtom(partitionId))
        : IDLE_RESULT;

    if (state.overview?.kind !== "ready") {
      return AsyncResult.isFailure(overviewResult)
        ? {
            ...base,
            kind: "failed",
            message: failureMessage(overviewResult.cause),
            retrying: overviewResult.waiting,
          }
        : { ...base, kind: "loading" };
    }

    const overviewEntry = state.overview;
    const activeRecordsKey = recordsKeyOf(state.recordsRequest);
    const currentRecords = state.recordsByKey.get(activeRecordsKey);
    const coherentCurrent =
      currentRecords !== undefined && isRecordsCoherent(currentRecords, overviewEntry)
        ? currentRecords
        : undefined;
    const coherentFallback =
      state.fallbackRecords !== null && isRecordsCoherent(state.fallbackRecords, overviewEntry)
        ? state.fallbackRecords
        : undefined;
    const shownRecords = coherentCurrent ?? coherentFallback;

    const activeImportsKey = importsKeyOf(state.importsAfter);
    const shownImports =
      state.importsByKey.get(activeImportsKey) ?? state.fallbackImports ?? undefined;

    const activeSuppressionsKey = suppressionsKeyOf(state.suppressionsAfter);
    const shownSuppressions = suppressionPagesSupported
      ? (state.suppressionsByKey.get(activeSuppressionsKey) ??
        state.fallbackSuppressions ??
        undefined)
      : undefined;

    const records = shownRecords ?? {
      request: state.recordsRequest,
      records: [],
      next: null,
      suppressions: undefined,
      contested: NO_CONTESTED_RECORDS,
    };
    const imports = shownImports ?? {
      after: state.importsAfter,
      grants: [],
      next: null,
    };
    const suppressionsList = suppressionPagesSupported
      ? (shownSuppressions?.suppressions ?? overviewEntry.overview.suppressions)
      : overviewEntry.overview.suppressions;
    const nextSuppressions = suppressionPagesSupported ? (shownSuppressions?.next ?? null) : null;
    const suppressionsAfter = suppressionPagesSupported
      ? (shownSuppressions?.after ?? state.suppressionsAfter)
      : null;

    const recordsListState: ListState = !mounted.records
      ? LOADED
      : shownRecords === undefined
        ? unloadedList(recordsResult, overviewResult)
        : LOADED;
    const importsListState: ListState = !mounted.imports
      ? LOADED
      : shownImports === undefined
        ? unloadedList(importsResult, overviewResult)
        : LOADED;
    const suppressionsListState: ListState =
      !mounted.suppressions || !suppressionPagesSupported
        ? LOADED
        : shownSuppressions === undefined
          ? unloadedList(suppressionsResult, overviewResult)
          : LOADED;

    const overviewWaiting = isEntryWaiting(overviewResult, overviewEntry, state, OVERVIEW_KEY);
    const recordsWaiting = isEntryWaiting(recordsResult, currentRecords, state, activeRecordsKey);
    const currentImports = state.importsByKey.get(activeImportsKey);
    const importsWaiting = isEntryWaiting(importsResult, currentImports, state, activeImportsKey);
    const currentSuppressions = state.suppressionsByKey.get(activeSuppressionsKey);
    const suppressionsWaiting = isEntryWaiting(
      suppressionsResult,
      currentSuppressions,
      state,
      activeSuppressionsKey,
    );
    const overviewHasSuccess = AsyncResult.isSuccess(overviewResult) || !overviewWaiting;
    const refreshing =
      overviewWaiting ||
      (overviewHasSuccess &&
        ((mounted.records && shownRecords !== undefined && recordsWaiting) ||
          (mounted.imports && shownImports !== undefined && importsWaiting) ||
          (mounted.suppressions &&
            suppressionPagesSupported &&
            shownSuppressions !== undefined &&
            suppressionsWaiting)));

    const refreshError =
      currentFailure(overviewResult) ??
      (mounted.records && shownRecords !== undefined ? currentFailure(recordsResult) : null) ??
      (mounted.imports && shownImports !== undefined ? currentFailure(importsResult) : null) ??
      (mounted.suppressions && suppressionPagesSupported && shownSuppressions !== undefined
        ? currentFailure(suppressionsResult)
        : null);

    return {
      ...base,
      kind: "ready",
      data: {
        overview: overviewEntry.overview,
        records: records.records,
        nextRecords: records.next,
        ...(records.suppressions === undefined ? {} : { recordSuppressions: records.suppressions }),
        contestedRecords: records.contested,
        importGrants: imports.grants,
        nextImportGrants: imports.next,
      },
      recordKinds: records.request.kinds,
      recordsAfter: records.request.after,
      importsAfter: imports.after,
      suppressionsAfter,
      suppressions: suppressionsList,
      nextSuppressions,
      suppressionPagesSupported,
      checkedAt: overviewEntry.checkedAt,
      lists: {
        records: recordsListState,
        imports: importsListState,
        suppressions: suppressionsListState,
      },
      refreshing,
      refreshError,
    };
  };

  const pageAtomFamily = Atom.family((key: string) => {
    const [r, i, s] = key.split(":");
    const mounted = { records: r === "1", imports: i === "1", suppressions: s === "1" };
    return Atom.make((get): SharedContextPageView => buildPageView(get, mounted));
  });

  const pageAtom = (options?: PageMountOptions): Atom.Atom<SharedContextPageView> =>
    pageAtomFamily(pageOptionsKey(normalizePageOptions(options)));

  const checksAtom = Atom.make((get): ReadonlyMap<string, CachedCheck> => {
    const active = get(sessionTrackerAtom).active;
    if (active === null) return EMPTY_CHECKS;
    return get(partitionStateAtom(active.partitionId)).checks;
  });

  const busyAtom = Atom.make((get): BusyState => {
    const active = get(sessionTrackerAtom).active;
    if (active === null) return IDLE_BUSY_STATE;
    return get(partitionStateAtom(active.partitionId)).busy;
  });

  const pendingBatchesAtom = Atom.make((get): ReadonlyArray<PendingBatchEntry> => {
    const active = get(sessionTrackerAtom).active;
    if (active === null) return EMPTY_PENDING_BATCHES;
    const batches = get(partitionStateAtom(active.partitionId)).pendingBatches;
    return batches.size === 0 ? EMPTY_PENDING_BATCHES : [...batches.values()];
  });

  const reloadFailedOverview = (
    registry: AtomRegistry.AtomRegistry,
    active: ActiveSession,
    bumpWaveWithRecords: boolean,
  ): boolean => {
    const overviewAtom = overviewFetchAtom(active.partitionId);
    if (isAtomSettledFailure(registry, overviewAtom)) {
      invalidateResources(
        registry,
        active,
        new Set<AccountResource>(bumpWaveWithRecords ? ["overview", "records"] : ["overview"]),
      );
      return true;
    }
    return false;
  };

  const requireActiveSession = (
    registry: AtomRegistry.AtomRegistry,
    session: ManagedRelaySession,
  ): ActiveSession | null => {
    const active = registry.get(sessionTrackerAtom).active;
    return active !== null && active.session === session ? active : null;
  };

  const clearStaleCapability = (
    registry: AtomRegistry.AtomRegistry,
    partitionId: string,
    tag: DirectAccountControlCommand["_tag"],
  ) => {
    const capabilityKey =
      tag === "set-thread-capture"
        ? "threadCaptureExclusion"
        : tag === "rename-shared-project"
          ? "renameSharedProject"
          : tag === "batch-control"
            ? "batchControl"
            : null;
    if (capabilityKey === null) return;
    registry.update(partitionStateAtom(partitionId), (state) => {
      if (state.overview?.kind !== "ready") return state;
      if (state.overview.overview.capabilities?.[capabilityKey] !== true) return state;
      return {
        ...state,
        overview: {
          ...state.overview,
          overview: {
            ...state.overview.overview,
            capabilities: {
              ...state.overview.overview.capabilities,
              [capabilityKey]: false,
            },
          },
        },
      };
    });
  };

  const control = createRuntimeCommand(runtime, {
    label: "shared-context:account-control",
    execute: Effect.fn("SharedContextAccount.submit")(function* (
      input: {
        readonly session: ManagedRelaySession;
        readonly command: DirectAccountControlCommand;
        readonly idempotencyKey?: IdempotencyKey;
        readonly reviewedPreviewDigest?: ContentDigest;
        readonly busyScope?: BusyScope;
      },
      registry: AtomRegistry.AtomRegistry,
    ) {
      const active = requireActiveSession(registry, input.session);
      if (active === null) {
        return yield* new SharedContextSessionError({ reason: "session-changed" });
      }
      const { partition, partitionId } = active;
      const semaphore = registry.get(partitionStateAtom(partitionId)).controlSemaphore;
      return yield* semaphore.withPermit(
        Effect.gen(function* () {
          const liveBefore = activeForPartition(registry, partition);
          if (liveBefore === null || liveBefore.session !== input.session) {
            return yield* new SharedContextSessionError({ reason: "session-changed" });
          }
          const isBatch = input.command._tag === "batch-control";
          if (isBatch) {
            yield* hydratePendingBatches(registry, liveBefore, { force: true });
          }
          const liveAfterHydrate = activeForPartition(registry, partition);
          if (liveAfterHydrate === null || liveAfterHydrate.session !== input.session) {
            return yield* new SharedContextSessionError({ reason: "session-changed" });
          }
          const key =
            input.reviewedPreviewDigest === undefined
              ? encodeCommand(input.command)
              : `${encodeCommand(input.command)}:${input.reviewedPreviewDigest}`;
          const clearPendingBatchEntry = Effect.fn("SharedContextAccount.clearPendingBatchEntry")(
            function* (live: typeof liveAfterHydrate) {
              registry.update(partitionStateAtom(partitionId), (state) => {
                const nextRequests = new Map(state.pendingRequests);
                nextRequests.delete(key);
                const nextBatches = new Map(state.pendingBatches);
                nextBatches.delete(key);
                return {
                  ...state,
                  pendingRequests: nextRequests,
                  pendingBatches: nextBatches,
                };
              });
              yield* removePendingBatch(registry, live, key);
            },
          );
          const markPendingBatchDowngraded = Effect.fn(
            "SharedContextAccount.markPendingBatchDowngraded",
          )(function* (live: typeof liveAfterHydrate) {
            let updated: PendingBatchEntry | undefined;
            registry.update(partitionStateAtom(partitionId), (state) => {
              const current = state.pendingBatches.get(key);
              if (current === undefined) return state;
              updated = { ...current, unresolvedDowngrade: true };
              const nextBatches = new Map(state.pendingBatches);
              nextBatches.set(key, updated);
              return { ...state, pendingBatches: nextBatches };
            });
            if (updated !== undefined) {
              yield* upsertPendingBatch(registry, live, updated);
            }
          });
          const stateBefore = registry.get(partitionStateAtom(partitionId));
          const existingBatch = isBatch ? stateBefore.pendingBatches.get(key) : undefined;
          const wasAlreadyAmbiguous = existingBatch !== undefined && existingBatch.ambiguous;
          const explicitKeyConflictsStored =
            isBatch &&
            input.idempotencyKey !== undefined &&
            existingBatch === undefined &&
            [...stateBefore.pendingBatches.values()].some(
              (entry) => entry.idempotencyKey === input.idempotencyKey,
            );
          let idempotencyKey =
            input.idempotencyKey ??
            existingBatch?.idempotencyKey ??
            stateBefore.pendingRequests.get(key);
          if (idempotencyKey === undefined) {
            const random = yield* SecureRandom.SecureRandom;
            idempotencyKey = decodeRequestId(yield* random.uuidV4());
          }
          if (isBatch && !explicitKeyConflictsStored) {
            const batchCommand = input.command;
            const entry: PendingBatchEntry = {
              accountId: input.session.accountId,
              relayOrigin: partition.relayOrigin,
              idempotencyKey,
              payloadKey: key,
              command: batchCommand,
              ambiguous: true,
              unresolvedDowngrade: existingBatch?.unresolvedDowngrade ?? false,
            };
            registry.update(partitionStateAtom(partitionId), (state) => {
              const nextRequests = new Map(state.pendingRequests);
              nextRequests.set(key, idempotencyKey);
              const nextBatches = new Map(state.pendingBatches);
              nextBatches.set(key, entry);
              return { ...state, pendingRequests: nextRequests, pendingBatches: nextBatches };
            });
            yield* upsertPendingBatch(registry, liveAfterHydrate, entry);
          } else if (!isBatch && stateBefore.pendingRequests.get(key) === undefined) {
            registry.update(partitionStateAtom(partitionId), (state) => {
              const nextRequests = new Map(state.pendingRequests);
              nextRequests.set(key, idempotencyKey);
              return { ...state, pendingRequests: nextRequests };
            });
          }
          registry.update(partitionStateAtom(partitionId), (state) => ({
            ...state,
            pendingControls: state.pendingControls + 1,
          }));
          return yield* controlSharedContextAccount(registry, {
            session: input.session,
            command: input.command,
            idempotencyKey,
            ...(input.reviewedPreviewDigest === undefined
              ? {}
              : { reviewedPreviewDigest: input.reviewedPreviewDigest }),
          }).pipe(
            Effect.tapError((error) =>
              Effect.gen(function* () {
                if (!isManagedRelaySharedContextError(error) || error.failure !== "unavailable") {
                  return;
                }
                const liveOnError = activeForPartition(registry, partition);
                if (liveOnError === null || liveOnError.session !== input.session) return;
                if (
                  input.command._tag === "set-thread-capture" ||
                  input.command._tag === "rename-shared-project"
                ) {
                  registry.update(partitionStateAtom(partitionId), (state) => {
                    const nextRequests = new Map(state.pendingRequests);
                    nextRequests.delete(key);
                    return { ...state, pendingRequests: nextRequests };
                  });
                  clearStaleCapability(registry, partitionId, input.command._tag);
                  return;
                }
                if (isBatch) {
                  clearStaleCapability(registry, partitionId, "batch-control");
                  if (wasAlreadyAmbiguous) {
                    yield* markPendingBatchDowngraded(liveOnError);
                  } else if (!explicitKeyConflictsStored) {
                    yield* clearPendingBatchEntry(liveOnError);
                  }
                }
              }),
            ),
            Effect.flatMap((receipt) =>
              Effect.gen(function* () {
                const liveAfter = activeForPartition(registry, partition);
                if (liveAfter === null || liveAfter.session !== input.session) {
                  return yield* new SharedContextSessionError({ reason: "session-changed" });
                }
                const downgradedBatch =
                  isBatch &&
                  receipt.outcome._tag === "rejected" &&
                  receipt.outcome.reason === "not-enabled";
                if (downgradedBatch) {
                  clearStaleCapability(registry, partitionId, "batch-control");
                  if (wasAlreadyAmbiguous) {
                    yield* markPendingBatchDowngraded(liveAfter);
                    invalidateResources(
                      registry,
                      liveAfter,
                      new Set<AccountResource>(["overview"]),
                    );
                    return yield* new ManagedRelaySharedContextError({
                      operation: "control",
                      failure: "unavailable",
                      cause: new Error(
                        "Batch control outcome is unresolved because this relay no longer supports batch controls.",
                      ),
                    });
                  }
                  if (!explicitKeyConflictsStored) {
                    yield* clearPendingBatchEntry(liveAfter);
                  }
                  invalidateResources(registry, liveAfter, new Set<AccountResource>(["overview"]));
                  return receipt;
                }
                if (
                  isBatch &&
                  receipt.outcome._tag === "rejected" &&
                  receipt.outcome.reason === "idempotency-conflict"
                ) {
                  if (!explicitKeyConflictsStored) {
                    yield* clearPendingBatchEntry(liveAfter);
                  }
                  return receipt;
                }
                if (isBatch) {
                  if (!explicitKeyConflictsStored) {
                    yield* clearPendingBatchEntry(liveAfter);
                  }
                } else {
                  registry.update(partitionStateAtom(partitionId), (state) => {
                    const nextRequests = new Map(state.pendingRequests);
                    nextRequests.delete(key);
                    return { ...state, pendingRequests: nextRequests };
                  });
                }
                const downgradedCapture =
                  input.command._tag === "set-thread-capture" &&
                  receipt.outcome._tag === "rejected" &&
                  receipt.outcome.reason === "not-enabled";
                if (downgradedCapture) {
                  clearStaleCapability(registry, partitionId, input.command._tag);
                }
                const resources = downgradedCapture
                  ? new Set<AccountResource>(["overview"])
                  : invalidatedBy(receipt);
                invalidateResources(
                  registry,
                  liveAfter,
                  resources,
                  input.busyScope?.kind === "row"
                    ? { reloadingRowKey: input.busyScope.key }
                    : undefined,
                );
                return receipt;
              }),
            ),
            Effect.onExit(() =>
              Effect.sync(() => {
                registry.update(partitionStateAtom(partitionId), (state) => ({
                  ...state,
                  pendingControls: Math.max(0, state.pendingControls - 1),
                }));
              }),
            ),
          );
        }),
      );
    }),
  });

  const query = createRuntimeCommand(runtime, {
    label: "shared-context:account-query",
    execute: Effect.fn("SharedContextAccount.queryCommand")(function* (
      input: { readonly session: ManagedRelaySession; readonly query: AccountQuery },
      registry: AtomRegistry.AtomRegistry,
    ) {
      return yield* querySharedContextAccount(registry, input.session, input.query).pipe(
        Effect.tapError((error) =>
          Effect.sync(() => {
            if (
              input.query._tag === "forget-batch-preview" &&
              isManagedRelaySharedContextError(error) &&
              error.failure === "unavailable"
            ) {
              const active = requireActiveSession(registry, input.session);
              if (active !== null) {
                clearStaleCapability(registry, active.partitionId, "batch-control");
              }
            }
          }),
        ),
        Effect.tap((result) =>
          Effect.sync(() => {
            if (input.query._tag === "forget-batch-preview" && result._tag === "not-enabled") {
              const active = requireActiveSession(registry, input.session);
              if (active !== null) {
                clearStaleCapability(registry, active.partitionId, "batch-control");
              }
            }
          }),
        ),
      );
    }),
  });

  const querySuppressions = createRuntimeCommand(runtime, {
    label: "shared-context:account-query-suppressions",
    execute: (
      input: { readonly session: ManagedRelaySession; readonly query: SuppressionsQuery },
      registry,
    ) => querySharedContextSuppressions(registry, input.session, input.query),
  });

  const recordsPage = (
    registry: AtomRegistry.AtomRegistry,
    session: ManagedRelaySession,
    after: RecordId | null,
    kinds?: ReadonlyArray<SharedRecordKind>,
  ) => {
    const active = requireActiveSession(registry, session);
    if (active === null) return;
    const { partitionId } = active;
    const current = registry.get(recordsRequestAtom(partitionId));
    const nextRequest: RecordsRequest = {
      kinds: kinds ?? current.kinds,
      after,
    };
    const sameKey = recordsKeyOf(current) === recordsKeyOf(nextRequest);
    Atom.batch(() => {
      registry.update(partitionStateAtom(partitionId), (state) => ({
        ...state,
        recordsRequest: nextRequest,
      }));
      const reloadedBoth = reloadFailedOverview(registry, active, true);
      if (!sameKey) {
        registry.set(recordsRequestAtom(partitionId), nextRequest);
      } else if (!reloadedBoth && isAtomSettledFailure(registry, recordsFetchAtom(partitionId))) {
        const trigger = recordsTriggerAtom(partitionId);
        registry.set(trigger, registry.get(trigger) + 1);
      }
    });
  };

  const importsPage = (
    registry: AtomRegistry.AtomRegistry,
    session: ManagedRelaySession,
    after: ImportGrantId | null,
  ) => {
    const active = requireActiveSession(registry, session);
    if (active === null) return;
    const { partitionId } = active;
    const current = registry.get(importsAfterAtom(partitionId));
    Atom.batch(() => {
      registry.update(partitionStateAtom(partitionId), (state) => ({
        ...state,
        importsAfter: after,
      }));
      reloadFailedOverview(registry, active, false);
      if (current !== after) {
        registry.set(importsAfterAtom(partitionId), after);
      } else if (isAtomSettledFailure(registry, importsFetchAtom(partitionId))) {
        const trigger = importsTriggerAtom(partitionId);
        registry.set(trigger, registry.get(trigger) + 1);
      }
    });
  };

  const suppressionsPage = (
    registry: AtomRegistry.AtomRegistry,
    session: ManagedRelaySession,
    after: SuppressionId | null,
  ) => {
    const active = requireActiveSession(registry, session);
    if (active === null) return;
    const { partitionId } = active;
    const state = registry.get(partitionStateAtom(partitionId));
    if (!isSuppressionPagesSupported(state.overview)) return;
    const current = registry.get(suppressionsAfterAtom(partitionId));
    const afterChangedAt = after === null ? null : (suppressionChangedAtFor(state, after) ?? null);
    Atom.batch(() => {
      registry.update(partitionStateAtom(partitionId), (prev) => ({
        ...prev,
        suppressionsAfter: after,
        suppressionsAfterChangedAt: afterChangedAt,
      }));
      reloadFailedOverview(registry, active, false);
      if (current !== after) {
        registry.set(suppressionsAfterAtom(partitionId), after);
      } else if (isAtomSettledFailure(registry, suppressionsFetchAtom(partitionId))) {
        const trigger = suppressionsTriggerAtom(partitionId);
        registry.set(trigger, registry.get(trigger) + 1);
      }
    });
  };

  const recordCheck = (registry: AtomRegistry.AtomRegistry, input: RecordCheckInput): boolean => {
    const active = activeForPartition(registry, input.partition);
    if (active === null || input.readAt === null) return false;
    const activeKey: CheckKey =
      input.activeBindingStamp === undefined
        ? input.key
        : { ...input.key, bindingStamp: input.activeBindingStamp };
    const state = registry.get(partitionStateAtom(active.partitionId));
    const key = checkKey(input.key);
    const existing = state.checks.get(key) ?? null;
    const accepted = checkWins({
      activePartition: active.partition,
      activeKey,
      check: {
        partition: input.partition,
        key: input.key,
        readAt: input.readAt,
        ...(input.requestSeq === undefined ? {} : { requestSeq: input.requestSeq }),
      },
      stored: input.stored ?? null,
      previous: existing,
    });
    if (!accepted) return false;
    const entry: CachedCheck = {
      partition: input.partition,
      key: input.key,
      readAt: input.readAt,
      ...(input.requestSeq === undefined ? {} : { requestSeq: input.requestSeq }),
      outcome: input.outcome,
    };
    registry.update(partitionStateAtom(active.partitionId), (prev) => {
      const nextChecks = new Map(prev.checks);
      nextChecks.set(key, entry);
      return { ...prev, checks: nextChecks };
    });
    return true;
  };

  const clearChecks = (registry: AtomRegistry.AtomRegistry, filter?: ClearChecksFilter) => {
    const active = registry.get(sessionTrackerAtom).active;
    if (active === null) return;
    registry.update(partitionStateAtom(active.partitionId), (state) => {
      if (state.checks.size === 0) return state;
      if (filter === undefined) return { ...state, checks: new Map() };
      const nextChecks = new Map<string, CachedCheck>();
      for (const [key, entry] of state.checks) {
        const matchesEnv =
          filter.environmentId === undefined || entry.key.environmentId === filter.environmentId;
        const matchesKind = filter.kind === undefined || entry.key.kind === filter.kind;
        const matchesBinding =
          filter.bindingStamp === undefined || entry.key.bindingStamp === filter.bindingStamp;
        if (!(matchesEnv && matchesKind && matchesBinding)) {
          nextChecks.set(key, entry);
        }
      }
      return { ...state, checks: nextChecks };
    });
  };

  const revalidate = (registry: AtomRegistry.AtomRegistry) => {
    const active = registry.get(sessionTrackerAtom).active;
    if (active === null) return;
    const rt = registry.get(runtime);
    const now = nowUtcFromRuntime(rt);
    const { partitionId } = active;
    revalidateOnMount(registry, active, now, {
      records: isAtomObserved(registry, recordsFetchAtom(partitionId)),
      imports: isAtomObserved(registry, importsFetchAtom(partitionId)),
      suppressions: isAtomObserved(registry, suppressionsFetchAtom(partitionId)),
    });
  };

  const refresh = (registry: AtomRegistry.AtomRegistry) => {
    const active = registry.get(sessionTrackerAtom).active;
    if (active === null) return;
    invalidateResources(registry, active, new Set<AccountResource>(ALL_ACCOUNT_RESOURCES), {
      clearChecks: true,
    });
  };

  const beginBusy = (registry: AtomRegistry.AtomRegistry, scope: BusyScope): BusyToken | null => {
    const active = registry.get(sessionTrackerAtom).active;
    if (active === null) return null;
    const state = registry.get(partitionStateAtom(active.partitionId));
    if (state.busy.inFlight !== null) return null;
    const id = ++busySequence;
    registry.update(partitionStateAtom(active.partitionId), (prev) => ({
      ...prev,
      busy: { ...prev.busy, inFlight: scope },
      activeBusyTokenId: id,
    }));
    return { id, partition: active.partition, scope };
  };

  const endBusy = (
    registry: AtomRegistry.AtomRegistry,
    token: BusyToken | null,
    options?: { readonly keepReloading?: boolean },
  ) => {
    if (token === null) return;
    const active = activeForPartition(registry, token.partition);
    if (active === null) return;
    registry.update(partitionStateAtom(active.partitionId), (state) => {
      if (state.activeBusyTokenId !== token.id) return state;
      const nextReloading = new Set(state.busy.reloading);
      const nextTargets = new Map(state.reloadingTargets);
      if (token.scope.kind === "row") {
        if (options?.keepReloading === true) {
          if (!nextTargets.has(token.scope.key)) {
            nextReloading.delete(token.scope.key);
          }
        } else {
          nextReloading.delete(token.scope.key);
          nextTargets.delete(token.scope.key);
        }
      }
      return {
        ...state,
        busy: { inFlight: null, reloading: nextReloading },
        activeBusyTokenId: null,
        reloadingTargets: nextTargets,
      };
    });
  };

  return {
    accountAtom,
    pageAtom,
    recordsPage,
    importsPage,
    suppressionsPage,
    checksAtom,
    recordCheck,
    clearChecks,
    revalidate,
    refresh,
    control,
    query,
    querySuppressions,
    busyAtom,
    pendingBatchesAtom,
    beginBusy,
    endBusy,
  };
}

export type SharedContextAccountManager = ReturnType<typeof createSharedContextAccountManager>;
