import { EnvironmentId } from "@cocode/contracts/baseSchemas";
import {
  ControlReceipt,
  ControlRejection,
  ImportGrantId,
  RecordId,
  SuppressionId,
} from "@cocode/contracts/sharedContext";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";
import {
  ACCOUNT_CACHE,
  ALL_ACCOUNT_RESOURCES,
  IDLE_BUSY_STATE,
  MAX_CACHED_LIST_KEYS,
  REVALIDATE_STALE_MS,
  SESSION_CACHE_TTL_MS,
  acceptsCheck,
  acceptsRead,
  bumpGeneration,
  checkKey,
  checkWins,
  environmentSetKey,
  evictListKeys,
  flowControlLocked,
  invalidatedBy,
  isRowBusy,
  nextPartition,
  parseEnvironmentSetKey,
  readTicket,
  receivedAtOnClientClock,
  resourceKey,
  resourceOfKey,
  sameCheckKey,
  samePartition,
  shouldRevalidate,
  touchListKey,
  type AccountResource,
  type BusyState,
  type CheckKey,
  type CheckReference,
  type StoredSyncTime,
} from "./sharedContextAccountCache.ts";

const decodeReceipt = Schema.decodeSync(ControlReceipt);
const utc = (iso: string) => DateTime.makeUnsafe(iso);

const envA = EnvironmentId.make("env-a");
const envB = EnvironmentId.make("env-b");
const envC = EnvironmentId.make("env-c");

const receiptWith = (outcome: typeof ControlReceipt.Encoded.outcome) =>
  decodeReceipt({
    actor: "account-a",
    accountRevision: 7,
    outcome,
  });

const sortedResources = (resources: ReadonlySet<AccountResource>) => [...resources].sort();

describe("sharedContextAccountCache", () => {
  it("exposes session TTL, stale revalidation window, and bounded key limit constants", () => {
    expect(SESSION_CACHE_TTL_MS).toBe(600_000);
    expect(REVALIDATE_STALE_MS).toBe(30_000);
    expect(MAX_CACHED_LIST_KEYS).toBe(20);
    expect(ACCOUNT_CACHE).toEqual({
      idleTtl: "10 minutes",
      idleTtlMs: 600_000,
      maxKeysPerPartition: 20,
      revalidateAfterMs: 30_000,
    });

    const loadedAt = utc("2026-11-14T10:00:00.000Z");
    expect(shouldRevalidate(loadedAt, utc("2026-11-14T09:59:59.000Z"))).toBe(false);
    expect(shouldRevalidate(loadedAt, utc("2026-11-14T10:00:00.000Z"))).toBe(false);
    expect(shouldRevalidate(loadedAt, utc("2026-11-14T10:00:30.000Z"))).toBe(false);
    expect(shouldRevalidate(loadedAt, utc("2026-11-14T10:00:30.001Z"))).toBe(true);
  });

  describe("[control:sco-s1-cache-session-unit] partition epochs, read tickets, and generation guards", () => {
    it("isolates reads across A -> B -> A session switches and relay origin changes while preserving same-session refreshes", () => {
      const relayA = "https://relay-a.example.test";
      const relayB = "https://relay-b.example.test";
      const key = resourceKey({
        resource: "records",
        kinds: ["review-item", "plan-proposal"],
        after: null,
      });

      const sessionA1 = nextPartition(null, relayA);
      const sessionB = nextPartition(sessionA1, relayA);
      const sessionA2 = nextPartition(sessionB, relayA);
      const sessionOriginB = nextPartition(sessionA2, relayB);

      expect(sessionA1).toEqual({ relayOrigin: relayA, sessionEpoch: 1 });
      expect(sessionB).toEqual({ relayOrigin: relayA, sessionEpoch: 2 });
      expect(sessionA2).toEqual({ relayOrigin: relayA, sessionEpoch: 3 });
      expect(sessionOriginB).toEqual({ relayOrigin: relayB, sessionEpoch: 4 });
      expect(samePartition(sessionA1, sessionA2)).toBe(false);
      expect(samePartition(sessionA2, { relayOrigin: relayA, sessionEpoch: 3 })).toBe(true);

      const ticketA1 = readTicket(sessionA1, key, 1);
      const ticketB = readTicket(sessionB, key, 1);
      const ticketA2 = readTicket(sessionA2, key, 1);
      const ticketOriginB = readTicket(sessionOriginB, key, 1);
      const forgedWrongOrigin = readTicket({ relayOrigin: relayB, sessionEpoch: 3 }, key, 1);

      expect(acceptsRead(ticketA2, ticketA1)).toBe(false);
      expect(acceptsRead(ticketA2, ticketB)).toBe(false);
      expect(acceptsRead(ticketA2, ticketOriginB)).toBe(false);
      expect(acceptsRead(ticketA2, forgedWrongOrigin)).toBe(false);
      expect(acceptsRead(ticketA2, readTicket(sessionA2, key, 1))).toBe(true);

      // Same-session token refresh keeps the active partition and ticket.
      const bumped = bumpGeneration(ticketA2);
      expect(bumped.generation).toBe(2);
      expect(ticketA2.generation).toBe(1);
      expect(acceptsRead(bumped, ticketA2)).toBe(false);
      expect(acceptsRead(bumped, readTicket(sessionA2, key, 2))).toBe(true);

      const otherKey = resourceKey({
        resource: "records",
        kinds: ["memory"],
        after: null,
      });
      expect(acceptsRead(bumped, readTicket(sessionA2, otherKey, 2))).toBe(false);
    });

    it("canonicalizes resource keys without delimiter collisions and identifies their resource family", () => {
      const overviewKey = resourceKey({ resource: "overview" });
      const reviewA = resourceKey({
        resource: "records",
        kinds: ["review-item", "plan-proposal"],
        after: null,
      });
      const reviewB = resourceKey({
        resource: "records",
        kinds: ["plan-proposal", "review-item", "review-item"],
        after: null,
      });
      const afterNullLiteral = resourceKey({
        resource: "records",
        kinds: ["review-item", "plan-proposal"],
        after: RecordId.make("null"),
      });
      const importsNull = resourceKey({ resource: "imports", after: null });
      const importsCursor = resourceKey({
        resource: "imports",
        after: ImportGrantId.make("grant-1"),
      });
      const suppressionsNull = resourceKey({ resource: "suppressions", after: null });
      const suppressionsCursor = resourceKey({
        resource: "suppressions",
        after: SuppressionId.make("sup-1"),
      });

      expect(reviewA).toBe(reviewB);
      expect(reviewA).not.toBe(afterNullLiteral);
      expect(
        new Set([
          overviewKey,
          reviewA,
          afterNullLiteral,
          importsNull,
          importsCursor,
          suppressionsNull,
          suppressionsCursor,
        ]).size,
      ).toBe(7);

      expect(resourceOfKey(overviewKey)).toBe("overview");
      expect(resourceOfKey(reviewA)).toBe("records");
      expect(resourceOfKey(importsCursor)).toBe("imports");
      expect(resourceOfKey(suppressionsCursor)).toBe("suppressions");
      expect(resourceOfKey("not-a-resource-key")).toBeNull();
    });
  });

  describe("bounded 20-key LRU eviction", () => {
    it("evicts oldest unmounted keys first while keeping mounted keys and respecting recency", () => {
      const keys = Array.from({ length: 23 }, (_, index) => `list-${index}`);

      // Keys 0 and 1 are mounted, so eviction must skip them and evict 2, 3, 4.
      const mounted = new Set(["list-0", "list-1"]);
      const first = evictListKeys(keys, mounted);
      expect(first.evicted).toEqual(["list-2", "list-3", "list-4"]);
      expect(first.kept).toHaveLength(MAX_CACHED_LIST_KEYS);
      expect(first.kept.includes("list-0")).toBe(true);
      expect(first.kept.includes("list-1")).toBe(true);
      expect(first.kept.includes("list-22")).toBe(true);

      // Touching list-2 moves it to most-recently-used so list-3, list-4, list-5 are evicted instead.
      const touched = touchListKey(keys, "list-2");
      expect(touched.at(-1)).toBe("list-2");
      const second = evictListKeys(touched, mounted);
      expect(second.evicted).toEqual(["list-3", "list-4", "list-5"]);
      expect(second.kept.includes("list-2")).toBe(true);
    });

    it("never evicts mounted keys even when more than 20 keys are mounted", () => {
      const keys = Array.from({ length: 23 }, (_, index) => `list-${index}`);
      const allMounted = new Set(keys);
      const allKept = evictListKeys(keys, allMounted);
      expect(allKept.evicted).toEqual([]);
      expect(allKept.kept).toEqual(keys);

      const twentyOneMounted = new Set(keys.slice(0, 21));
      const onlyUnmountedEvicted = evictListKeys(keys, twentyOneMounted);
      expect(onlyUnmountedEvicted.evicted).toEqual(["list-21", "list-22"]);
      expect(onlyUnmountedEvicted.kept).toEqual(keys.slice(0, 21));
    });

    it("returns keys unchanged when at or below maxKeys and deduplicates keeping newest position", () => {
      const twenty = Array.from({ length: 20 }, (_, index) => `list-${index}`);
      expect(evictListKeys(twenty, new Set())).toEqual({ kept: twenty, evicted: [] });

      const withDup = ["a", "b", "c", "a"];
      expect(evictListKeys(withDup, new Set(), 2)).toEqual({
        kept: ["c", "a"],
        evicted: ["b"],
      });
    });
  });

  describe("[control:sco-s1-replay-refresh-unit] receipt-driven invalidation", () => {
    it("invalidates only overview plus ref-driven lists for applied outcomes", () => {
      expect(sortedResources(invalidatedBy(receiptWith({ _tag: "applied", refs: [] })))).toEqual([
        "overview",
      ]);

      const overviewOnlyRefs: ReadonlyArray<
        Extract<typeof ControlReceipt.Encoded.outcome, { readonly _tag: "applied" }>["refs"][number]
      > = [
        { _tag: "shared-project", sharedProjectId: "proj-1" },
        { _tag: "link", environmentId: "env-a", localProjectId: "local-1" },
        { _tag: "controls" },
        { _tag: "deletion", deletionId: "del-1" },
        { _tag: "run", runId: "run-1" },
        { _tag: "control-request", requestId: "req-1" },
      ];
      for (const ref of overviewOnlyRefs) {
        expect(
          sortedResources(invalidatedBy(receiptWith({ _tag: "applied", refs: [ref] }))),
        ).toEqual(["overview"]);
      }

      expect(
        sortedResources(
          invalidatedBy(
            receiptWith({ _tag: "applied", refs: [{ _tag: "record", recordId: "rec-1" }] }),
          ),
        ),
      ).toEqual(["overview", "records"]);

      expect(
        sortedResources(
          invalidatedBy(
            receiptWith({ _tag: "applied", refs: [{ _tag: "source", sourceUnitId: "src-1" }] }),
          ),
        ),
      ).toEqual(["overview", "records"]);

      expect(
        sortedResources(
          invalidatedBy(
            receiptWith({
              _tag: "applied",
              refs: [{ _tag: "suppression", suppressionId: "sup-1" }],
            }),
          ),
        ),
      ).toEqual(["overview", "records", "suppressions"]);

      expect(
        sortedResources(
          invalidatedBy(
            receiptWith({
              _tag: "applied",
              refs: [{ _tag: "import-grant", importGrantId: "grant-1" }],
            }),
          ),
        ),
      ).toEqual(["imports", "overview"]);

      expect(
        sortedResources(
          invalidatedBy(
            receiptWith({
              _tag: "applied",
              refs: [
                { _tag: "record", recordId: "rec-1" },
                { _tag: "import-grant", importGrantId: "grant-1" },
                { _tag: "suppression", suppressionId: "sup-1" },
              ],
            }),
          ),
        ),
      ).toEqual(["imports", "overview", "records", "suppressions"]);

      expect(
        sortedResources(
          invalidatedBy(
            receiptWith({
              _tag: "batch",
              items: [
                { _tag: "applied", refs: [{ _tag: "record", recordId: "rec-1" }] },
                { _tag: "rejected", reason: "stale-revision" },
                { _tag: "applied", refs: [{ _tag: "suppression", suppressionId: "sup-1" }] },
              ],
            }),
          ),
        ),
      ).toEqual(["overview", "records", "suppressions"]);

      expect(
        sortedResources(
          invalidatedBy(
            receiptWith({
              _tag: "batch",
              items: [{ _tag: "rejected", reason: "requires-reviewed-digest" }],
            }),
          ),
        ),
      ).toEqual([]);
    });

    it("invalidates all four resource families on deletion-accepted and only overview on run-joined", () => {
      expect(
        sortedResources(
          invalidatedBy(
            receiptWith({
              _tag: "deletion-accepted",
              deletionId: "del-1",
              state: "accepted",
            }),
          ),
        ),
      ).toEqual([...ALL_ACCOUNT_RESOURCES].sort());

      expect(
        sortedResources(
          invalidatedBy(
            receiptWith({
              _tag: "run-joined",
              runId: "run-1",
              state: { _tag: "pending", reason: "no-eligible-environment" },
            }),
          ),
        ),
      ).toEqual(["overview"]);
    });

    it("invalidates all four resource families on replayed receipts and fences pre-replay in-flight reads", () => {
      const affected = invalidatedBy(receiptWith({ _tag: "replayed", originalRevision: 6 }));
      expect(sortedResources(affected)).toEqual([...ALL_ACCOUNT_RESOURCES].sort());

      const partition = nextPartition(null, "https://relay.example.test");
      const primedKeys = [
        resourceKey({ resource: "overview" }),
        resourceKey({ resource: "records", kinds: ["review-item"], after: null }),
        resourceKey({ resource: "records", kinds: ["memory", "correction"], after: null }),
        resourceKey({ resource: "imports", after: null }),
        resourceKey({ resource: "suppressions", after: null }),
      ];

      const preReplayTickets = new Map(primedKeys.map((key) => [key, readTicket(partition, key)]));
      const currentTickets = new Map(preReplayTickets);
      for (const [key, ticket] of currentTickets) {
        const family = resourceOfKey(key);
        if (family !== null && affected.has(family)) {
          currentTickets.set(key, bumpGeneration(ticket));
        }
      }

      for (const key of primedKeys) {
        const pre = preReplayTickets.get(key)!;
        const post = currentTickets.get(key)!;
        expect(acceptsRead(post, pre)).toBe(false);
        expect(acceptsRead(post, readTicket(partition, key, post.generation))).toBe(true);
      }
    });

    it("reloads overview only for stale-revision, stale-preview, and proposal-superseded rejections", () => {
      const reloading: ReadonlySet<ControlRejection> = new Set([
        "stale-revision",
        "stale-preview",
        "proposal-superseded",
      ]);
      for (const reason of ControlRejection.literals) {
        const resources = sortedResources(invalidatedBy(receiptWith({ _tag: "rejected", reason })));
        expect(resources).toEqual(reloading.has(reason) ? ["overview"] : []);
      }
    });
  });

  describe("[control:sco-s1-check-scope-unit] scoped checks and SCP-CHECK-WINS clock conversion", () => {
    const relayA = "https://relay-a.example.test";
    const relayB = "https://relay-b.example.test";

    const activeKey: CheckKey = {
      kind: "environment",
      environmentId: envA,
      bindingStamp: "binding-2",
    };

    const storedBase: StoredSyncTime = {
      receivedAt: utc("2026-11-14T10:26:00.000Z"),
      asOf: utc("2026-11-14T10:30:00.000Z"),
      overviewLoadedAt: utc("2026-11-14T10:30:00.000Z"),
    };

    const partitions = () => {
      const session1 = nextPartition(null, relayA);
      const session2 = nextPartition(session1, relayA);
      const otherOrigin = nextPartition(session2, relayB);
      return { session1, session2, otherOrigin };
    };

    const makeCheck = (
      partition: ReturnType<typeof nextPartition>,
      iso: string | null,
      overrides: Partial<CheckReference> = {},
    ): CheckReference => ({
      partition,
      key: activeKey,
      readAt: iso === null ? null : utc(iso),
      ...overrides,
    });

    it("rejects checks from a stale binding stamp, wrong kind, wrong environment, or inactive session/origin", () => {
      const { session1, session2, otherOrigin } = partitions();
      const staleBinding = makeCheck(session1, "2026-11-14T10:45:00.000Z", {
        key: { kind: "environment", environmentId: envA, bindingStamp: "binding-1" },
      });
      const wrongKind = makeCheck(session1, "2026-11-14T10:45:00.000Z", {
        key: { kind: "models", environmentId: envA, bindingStamp: "binding-2" },
      });
      const wrongEnv = makeCheck(session1, "2026-11-14T10:45:00.000Z", {
        key: { kind: "environment", environmentId: envB, bindingStamp: "binding-2" },
      });
      const oldSession = makeCheck(session1, "2026-11-14T10:45:00.000Z");
      const oldOrigin = makeCheck(otherOrigin, "2026-11-14T10:45:00.000Z");

      expect(sameCheckKey(activeKey, staleBinding.key)).toBe(false);
      expect(checkKey(activeKey)).not.toBe(checkKey(staleBinding.key));
      expect(checkKey(activeKey)).not.toBe(checkKey(wrongKind.key));

      expect(
        checkWins({ activePartition: session1, activeKey, check: staleBinding, stored: null }),
      ).toBe(false);
      expect(
        checkWins({ activePartition: session1, activeKey, check: wrongKind, stored: null }),
      ).toBe(false);
      expect(
        checkWins({ activePartition: session1, activeKey, check: wrongEnv, stored: null }),
      ).toBe(false);
      expect(
        checkWins({ activePartition: session2, activeKey, check: oldSession, stored: null }),
      ).toBe(false);
      expect(
        checkWins({ activePartition: session2, activeKey, check: oldOrigin, stored: null }),
      ).toBe(false);
    });

    it("preserves SCP-CHECK-WINS clock conversion across positive, equal, older, missing, and skewed clocks", () => {
      const { session1 } = partitions();
      // Aligned clock: receivedOnClient = 10:26:00.
      expect(
        checkWins({
          activePartition: session1,
          activeKey,
          check: makeCheck(session1, "2026-11-14T10:28:00.000Z"),
          stored: storedBase,
        }),
      ).toBe(true);
      expect(
        checkWins({
          activePartition: session1,
          activeKey,
          check: makeCheck(session1, "2026-11-14T10:26:00.000Z"),
          stored: storedBase,
        }),
      ).toBe(false);
      expect(
        checkWins({
          activePartition: session1,
          activeKey,
          check: makeCheck(session1, "2026-11-14T10:20:00.000Z"),
          stored: storedBase,
        }),
      ).toBe(false);
      expect(
        checkWins({
          activePartition: session1,
          activeKey,
          check: makeCheck(session1, null),
          stored: storedBase,
        }),
      ).toBe(false);
      expect(
        checkWins({
          activePartition: session1,
          activeKey,
          check: makeCheck(session1, null),
          stored: null,
        }),
      ).toBe(false);
      expect(
        checkWins({
          activePartition: session1,
          activeKey,
          check: null,
          stored: null,
        }),
      ).toBe(false);

      // Client clock 10 minutes behind relay: receivedOnClient = 10:16:00.
      const behindClock: StoredSyncTime = {
        ...storedBase,
        overviewLoadedAt: utc("2026-11-14T10:20:00.000Z"),
      };
      expect(DateTime.formatIso(receivedAtOnClientClock(behindClock))).toBe(
        "2026-11-14T10:16:00.000Z",
      );
      expect(
        checkWins({
          activePartition: session1,
          activeKey,
          check: makeCheck(session1, "2026-11-14T10:21:00.000Z"),
          stored: behindClock,
        }),
      ).toBe(true);
      expect(
        checkWins({
          activePartition: session1,
          activeKey,
          check: makeCheck(session1, "2026-11-14T10:16:00.000Z"),
          stored: behindClock,
        }),
      ).toBe(false);

      // Client clock 10 minutes ahead of relay: receivedOnClient = 10:36:00.
      const aheadClock: StoredSyncTime = {
        ...storedBase,
        overviewLoadedAt: utc("2026-11-14T10:40:00.000Z"),
      };
      expect(DateTime.formatIso(receivedAtOnClientClock(aheadClock))).toBe(
        "2026-11-14T10:36:00.000Z",
      );
      expect(
        checkWins({
          activePartition: session1,
          activeKey,
          check: makeCheck(session1, "2026-11-14T10:30:00.000Z"),
          stored: aheadClock,
        }),
      ).toBe(false);
      expect(
        checkWins({
          activePartition: session1,
          activeKey,
          check: makeCheck(session1, "2026-11-14T10:36:00.000Z"),
          stored: aheadClock,
        }),
      ).toBe(false);
      expect(
        checkWins({
          activePartition: session1,
          activeKey,
          check: makeCheck(session1, "2026-11-14T10:36:00.001Z"),
          stored: aheadClock,
        }),
      ).toBe(true);
    });

    it("rejects out-of-order older or equal Checks for the same active key while ignoring stale previous checks", () => {
      const { session1 } = partitions();
      const newer = makeCheck(session1, "2026-11-14T10:28:00.000Z");
      const older = makeCheck(session1, "2026-11-14T10:27:00.000Z");
      const equal = makeCheck(session1, "2026-11-14T10:28:00.000Z");
      const newest = makeCheck(session1, "2026-11-14T10:29:00.000Z");

      expect(
        acceptsCheck({
          activePartition: session1,
          activeKey,
          incoming: older,
          existing: newer,
        }),
      ).toBe(false);
      expect(
        acceptsCheck({
          activePartition: session1,
          activeKey,
          incoming: equal,
          existing: newer,
        }),
      ).toBe(false);
      expect(
        acceptsCheck({
          activePartition: session1,
          activeKey,
          incoming: newest,
          existing: newer,
        }),
      ).toBe(true);

      // A newer-timestamped Check from an old binding cannot block a valid Check for the new binding.
      const oldBindingPrevious = makeCheck(session1, "2026-11-14T11:00:00.000Z", {
        key: { kind: "environment", environmentId: envA, bindingStamp: "binding-1" },
      });
      expect(
        acceptsCheck({
          activePartition: session1,
          activeKey,
          incoming: older,
          existing: oldBindingPrevious,
        }),
      ).toBe(true);

      // An older requestSeq arriving with a later completion timestamp must still be rejected.
      expect(
        acceptsCheck({
          activePartition: session1,
          activeKey,
          incoming: { ...newest, requestSeq: 1 },
          existing: { ...newer, requestSeq: 2 },
        }),
      ).toBe(false);
    });
  });

  describe("flowControlLocked and isRowBusy (Web vs iOS LockPolicy)", () => {
    it("leaves every row unlocked when idle and locks all rows during a dialog", () => {
      expect(flowControlLocked("initiating-row", IDLE_BUSY_STATE, "row-a")).toBe(false);
      expect(flowControlLocked("every-flow-row", IDLE_BUSY_STATE, "row-a")).toBe(false);
      expect(isRowBusy(IDLE_BUSY_STATE, "row-a")).toBe(false);

      const dialogBusy: BusyState = { inFlight: { kind: "dialog" }, reloading: new Set() };
      expect(flowControlLocked("initiating-row", dialogBusy, "row-a")).toBe(true);
      expect(flowControlLocked("initiating-row", dialogBusy, "row-b")).toBe(true);
      expect(flowControlLocked("every-flow-row", dialogBusy, "row-a")).toBe(true);
      expect(flowControlLocked("every-flow-row", dialogBusy, "row-b")).toBe(true);
    });

    it("locks only the initiating row on Web and every flow row on iOS during one-click row flows", () => {
      const rowBusy: BusyState = {
        inFlight: { kind: "row", key: "row-a" },
        reloading: new Set(),
      };

      expect(flowControlLocked("initiating-row", rowBusy, "row-a")).toBe(true);
      expect(flowControlLocked("initiating-row", rowBusy, "row-b")).toBe(false);

      expect(flowControlLocked("every-flow-row", rowBusy, "row-a")).toBe(true);
      expect(flowControlLocked("every-flow-row", rowBusy, "row-b")).toBe(true);

      expect(isRowBusy(rowBusy, "row-a")).toBe(true);
      expect(isRowBusy(rowBusy, "row-b")).toBe(false);
    });

    it("keeps only reloading rows locked and busy until their invalidated data reloads", () => {
      const reloadingBusy: BusyState = {
        inFlight: null,
        reloading: new Set(["row-a"]),
      };

      expect(flowControlLocked("initiating-row", reloadingBusy, "row-a")).toBe(true);
      expect(flowControlLocked("initiating-row", reloadingBusy, "row-b")).toBe(false);
      expect(flowControlLocked("every-flow-row", reloadingBusy, "row-a")).toBe(true);
      expect(flowControlLocked("every-flow-row", reloadingBusy, "row-b")).toBe(false);
      expect(isRowBusy(reloadingBusy, "row-a")).toBe(true);
      expect(isRowBusy(reloadingBusy, "row-b")).toBe(false);
    });
  });

  describe("environmentSetKey for Mobile Atom.family stability", () => {
    it("produces a sorted unique newline-joined key invariant to permutations and duplicates", () => {
      const a = environmentSetKey([envC, envA, envB]);
      const b = environmentSetKey([envB, envC, envA]);
      const c = environmentSetKey([envA, envB, envA, envC, envB]);

      expect(a).toBe("env-a\nenv-b\nenv-c");
      expect(a).toBe(b);
      expect(a).toBe(c);
      expect(parseEnvironmentSetKey(a)).toEqual([envA, envB, envC]);

      const empty = environmentSetKey([]);
      expect(empty).toBe("");
      expect(parseEnvironmentSetKey(empty)).toEqual([]);
    });
  });
});
