import { EnvironmentId } from "@cocode/contracts/baseSchemas";
import type {
  ControlReceipt,
  ControlRejection,
  EntityRef,
  ImportGrantId,
  RecordId,
  SharedRecordKind,
  SingleControlOutcome,
  SuppressionId,
} from "@cocode/contracts/sharedContext";
import type { SharedContextStatusResult } from "@cocode/contracts/sharedContextRpc";
import * as Brand from "effect/Brand";
import * as DateTime from "effect/DateTime";

export const SESSION_CACHE_TTL_MS = 10 * 60 * 1_000;
export const REVALIDATE_STALE_MS = 30_000;
export const MAX_CACHED_LIST_KEYS = 20;

export const ACCOUNT_CACHE = {
  idleTtl: "10 minutes",
  idleTtlMs: SESSION_CACHE_TTL_MS,
  maxKeysPerPartition: MAX_CACHED_LIST_KEYS,
  revalidateAfterMs: REVALIDATE_STALE_MS,
} as const;

export interface CachePartition {
  readonly relayOrigin: string;
  readonly sessionEpoch: number;
}

export const ALL_ACCOUNT_RESOURCES = ["overview", "records", "imports", "suppressions"] as const;
export type AccountResource = (typeof ALL_ACCOUNT_RESOURCES)[number];

export type ResourceKey =
  | { readonly resource: "overview" }
  | {
      readonly resource: "records";
      readonly kinds: ReadonlyArray<SharedRecordKind>;
      readonly after: RecordId | null;
    }
  | { readonly resource: "imports"; readonly after: ImportGrantId | null }
  | { readonly resource: "suppressions"; readonly after: SuppressionId | null };

export interface ReadTicket {
  readonly partition: CachePartition;
  readonly key: string;
  readonly generation: number;
}

export interface EvictListKeysResult {
  readonly kept: ReadonlyArray<string>;
  readonly evicted: ReadonlyArray<string>;
}

export const samePartition = (left: CachePartition, right: CachePartition): boolean =>
  left.relayOrigin === right.relayOrigin && left.sessionEpoch === right.sessionEpoch;

export const nextPartition = (
  previous: CachePartition | null,
  relayOrigin: string,
): CachePartition => ({
  relayOrigin,
  sessionEpoch: (previous?.sessionEpoch ?? 0) + 1,
});

export function resourceKey(key: ResourceKey): string {
  switch (key.resource) {
    case "overview":
      return JSON.stringify(["overview"]);
    case "records":
      return JSON.stringify(["records", [...new Set(key.kinds)].sort(), key.after]);
    case "imports":
      return JSON.stringify(["imports", key.after]);
    case "suppressions":
      return JSON.stringify(["suppressions", key.after]);
    default: {
      const unhandled: never = key;
      return unhandled;
    }
  }
}

export function resourceOfKey(key: string): AccountResource | null {
  if (key === '["overview"]') return "overview";
  if (key.startsWith('["records",')) return "records";
  if (key.startsWith('["imports",')) return "imports";
  if (key.startsWith('["suppressions",')) return "suppressions";
  return null;
}

export const readTicket = (partition: CachePartition, key: string, generation = 0): ReadTicket => ({
  partition,
  key,
  generation,
});

export const bumpGeneration = (ticket: ReadTicket): ReadTicket => ({
  ...ticket,
  generation: ticket.generation + 1,
});

export const acceptsRead = (current: ReadTicket, incoming: ReadTicket): boolean =>
  samePartition(current.partition, incoming.partition) &&
  incoming.key === current.key &&
  incoming.generation === current.generation;

export const shouldRevalidate = (
  loadedAt: DateTime.Utc,
  now: DateTime.Utc,
  staleMs: number = REVALIDATE_STALE_MS,
): boolean => DateTime.toEpochMillis(now) - DateTime.toEpochMillis(loadedAt) > staleMs;

export function touchListKey(
  orderedKeys: ReadonlyArray<string>,
  key: string,
): ReadonlyArray<string> {
  const next = orderedKeys.filter((existing) => existing !== key);
  next.push(key);
  return next;
}

export function evictListKeys(
  orderedKeys: ReadonlyArray<string>,
  mountedKeys: ReadonlySet<string>,
  maxKeys: number = MAX_CACHED_LIST_KEYS,
): EvictListKeysResult {
  // Deduplicate keeping each key's most recent position in oldest-to-newest order.
  const dedupedSet = new Set<string>();
  for (const key of orderedKeys) {
    dedupedSet.delete(key);
    dedupedSet.add(key);
  }
  const deduped = [...dedupedSet];
  const limit = Math.max(0, maxKeys);
  const excess = deduped.length - limit;
  if (excess <= 0) return { kept: deduped, evicted: [] };

  const kept: Array<string> = [];
  const evicted: Array<string> = [];
  for (const key of deduped) {
    if (evicted.length < excess && !mountedKeys.has(key)) {
      evicted.push(key);
    } else {
      kept.push(key);
    }
  }
  return { kept, evicted };
}

const RELOADING_REJECTIONS: ReadonlySet<ControlRejection> = new Set([
  "stale-revision",
  "stale-preview",
  "proposal-superseded",
]);

const resourcesOfRef = (ref: EntityRef): ReadonlyArray<AccountResource> => {
  switch (ref._tag) {
    case "record":
    case "source":
      return ["records"];
    case "suppression":
      return ["records", "suppressions"];
    case "import-grant":
      return ["imports"];
    case "shared-project":
    case "link":
    case "controls":
    case "deletion":
    case "run":
    case "control-request":
      return [];
    default: {
      const unhandled: never = ref;
      return unhandled;
    }
  }
};

const invalidatedBySingle = (outcome: SingleControlOutcome): ReadonlySet<AccountResource> => {
  switch (outcome._tag) {
    case "applied":
      return new Set<AccountResource>(["overview", ...outcome.refs.flatMap(resourcesOfRef)]);
    case "deletion-accepted":
      return new Set<AccountResource>(ALL_ACCOUNT_RESOURCES);
    case "run-joined":
      return new Set<AccountResource>(["overview"]);
    case "replayed":
      return new Set<AccountResource>(ALL_ACCOUNT_RESOURCES);
    case "rejected":
      return RELOADING_REJECTIONS.has(outcome.reason)
        ? new Set<AccountResource>(["overview"])
        : new Set<AccountResource>();
    default: {
      const unhandled: never = outcome;
      return unhandled;
    }
  }
};

export function invalidatedBy(receipt: ControlReceipt): ReadonlySet<AccountResource> {
  const outcome = receipt.outcome;
  if (outcome._tag === "batch") {
    const resources = new Set<AccountResource>();
    for (const item of outcome.items) {
      for (const resource of invalidatedBySingle(item)) resources.add(resource);
    }
    return resources;
  }
  return invalidatedBySingle(outcome);
}

export interface CheckKey {
  readonly kind: "environment" | "models";
  readonly environmentId: EnvironmentId;
  readonly bindingStamp: string;
}

export type CheckOutcome =
  | { readonly kind: "ok"; readonly status: SharedContextStatusResult }
  | { readonly kind: "failed"; readonly message: string };

export interface CheckReference {
  readonly partition: CachePartition;
  readonly key: CheckKey;
  readonly readAt: DateTime.Utc | null;
  readonly requestSeq?: number;
}

export interface CachedCheck {
  readonly partition: CachePartition;
  readonly key: CheckKey;
  readonly readAt: DateTime.Utc;
  readonly requestSeq?: number;
  readonly outcome: CheckOutcome;
}

export interface StoredSyncTime {
  readonly receivedAt: DateTime.Utc;
  readonly asOf: DateTime.Utc;
  readonly overviewLoadedAt: DateTime.Utc;
}

export interface CheckWinsInput {
  readonly activePartition: CachePartition;
  readonly activeKey: CheckKey;
  readonly check: CheckReference | null;
  readonly stored: StoredSyncTime | null;
  readonly previous?: CheckReference | null;
}

export const checkKey = (key: CheckKey): string =>
  JSON.stringify([key.kind, key.environmentId, key.bindingStamp]);

export const sameCheckKey = (left: CheckKey, right: CheckKey): boolean =>
  left.kind === right.kind &&
  left.environmentId === right.environmentId &&
  left.bindingStamp === right.bindingStamp;

// Converts relay-clock receipt time onto the client clock using the overview load offset (SCP-CHECK-WINS).
export const receivedAtOnClientClock = (stored: StoredSyncTime): DateTime.Utc =>
  DateTime.addDuration(stored.receivedAt, DateTime.distance(stored.asOf, stored.overviewLoadedAt));

export function checkWins(input: CheckWinsInput): boolean {
  const { activePartition, activeKey, check, stored, previous } = input;
  if (check === null || check.readAt === null) return false;
  if (!samePartition(check.partition, activePartition)) return false;
  if (!sameCheckKey(check.key, activeKey)) return false;
  if (
    previous != null &&
    samePartition(previous.partition, activePartition) &&
    sameCheckKey(previous.key, activeKey)
  ) {
    if (
      check.requestSeq !== undefined &&
      previous.requestSeq !== undefined &&
      check.requestSeq <= previous.requestSeq
    ) {
      return false;
    }
    if (previous.readAt !== null && !DateTime.isGreaterThan(check.readAt, previous.readAt)) {
      return false;
    }
  }
  if (stored !== null && !DateTime.isGreaterThan(check.readAt, receivedAtOnClientClock(stored))) {
    return false;
  }
  return true;
}

export const acceptsCheck = (input: {
  readonly activePartition: CachePartition;
  readonly activeKey: CheckKey;
  readonly incoming: CheckReference;
  readonly existing: CheckReference | null;
}): boolean =>
  checkWins({
    activePartition: input.activePartition,
    activeKey: input.activeKey,
    check: input.incoming,
    stored: null,
    previous: input.existing,
  });

export type BusyScope =
  | { readonly kind: "dialog" }
  | { readonly kind: "row"; readonly key: string };

export interface BusyState {
  readonly inFlight: BusyScope | null;
  readonly reloading: ReadonlySet<string>;
}

export const IDLE_BUSY_STATE: BusyState = {
  inFlight: null,
  reloading: new Set(),
};

export type LockPolicy = "initiating-row" | "every-flow-row";

export const flowControlLocked = (policy: LockPolicy, busy: BusyState, rowKey: string): boolean => {
  if (busy.reloading.has(rowKey)) return true;
  const inFlight = busy.inFlight;
  if (inFlight === null) return false;
  switch (inFlight.kind) {
    case "dialog":
      return true;
    case "row":
      return policy === "every-flow-row" || inFlight.key === rowKey;
    default: {
      const unhandled: never = inFlight;
      return unhandled;
    }
  }
};

export const isRowBusy = (busy: BusyState, rowKey: string): boolean =>
  busy.reloading.has(rowKey) || (busy.inFlight?.kind === "row" && busy.inFlight.key === rowKey);

export type EnvironmentSetKey = Brand.Branded<string, "EnvironmentSetKey">;
const makeEnvironmentSetKey = Brand.nominal<EnvironmentSetKey>();

export function environmentSetKey(ids: ReadonlyArray<EnvironmentId>): EnvironmentSetKey {
  return makeEnvironmentSetKey([...new Set(ids)].sort().join("\n"));
}

export function parseEnvironmentSetKey(key: EnvironmentSetKey): ReadonlyArray<EnvironmentId> {
  return key === "" ? [] : key.split("\n").map((id) => EnvironmentId.make(id));
}
