import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { requirePresent } from "@cocode/shared/testing/requirePresent";
import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as TestClock from "effect/testing/TestClock";

import * as RelayConfiguration from "../Config.ts";
import * as ManagedEndpointAllocations from "./ManagedEndpointAllocations.ts";
import * as ManagedEndpointConnectorTokens from "./ManagedEndpointConnectorTokens.ts";
import * as ManagedEndpointProvider from "./ManagedEndpointProvider.ts";
import * as ManagedEndpointReaper from "./ManagedEndpointReaper.ts";
import * as ManagedTunnelLimits from "./ManagedTunnelLimits.ts";

const NOW = "2026-08-25T12:00:00.000Z";
const NOW_MILLIS = DateTime.makeUnsafe(NOW).epochMilliseconds;
const PREFIX = "cocoderelay-managedendpoint-prod-";

interface TestTunnel extends ManagedEndpointProvider.ManagedEndpointTunnel {
  readonly id: string;
  readonly name: string;
  readonly status: "down" | "inactive" | "healthy" | "degraded";
}

function tunnel(input: {
  readonly id: string;
  readonly suffix: string;
  readonly status: "down" | "inactive" | "healthy" | "degraded";
  readonly timestamp?: string | null;
  readonly prefix?: string;
}): TestTunnel {
  return {
    id: input.id,
    name: `${input.prefix ?? PREFIX}${input.suffix}`,
    status: input.status,
    ...(input.timestamp === undefined
      ? {}
      : input.status === "inactive"
        ? { createdAt: input.timestamp }
        : { connsInactiveAt: input.timestamp }),
  };
}

function recoverableOwners(
  tunnels: ReadonlyArray<TestTunnel>,
): ReadonlyArray<ManagedEndpointAllocations.ManagedEndpointTunnelAllocation> {
  return tunnels.map((entry) => allocation({ tunnelId: entry.id, recoveryEnabled: true }));
}

function allocation(input: {
  readonly tunnelId: string | null;
  readonly recoveryEnabled: boolean;
}): ManagedEndpointAllocations.ManagedEndpointTunnelAllocation {
  return {
    userId: "user-1",
    environmentId: `environment-${input.tunnelId ?? "pending"}`,
    hostname: `${input.tunnelId ?? "pending"}.example.test`,
    tunnelId: input.tunnelId,
    tunnelName: `${PREFIX}aaaaaaaaaaaaaaaa`,
    dnsRecordId: "dns-1",
    readyAt: "2026-08-25T11:00:00.000Z",
    origin: { localHttpHost: "127.0.0.1", localHttpPort: 3773 },
    updatedAt: "2026-08-25T11:00:00.000Z",
    generation: 1,
    tunnelReleasedAt: null,
    connectorToken: null,
    recoveryEnabled: input.recoveryEnabled,
  };
}

function allocationKey(input: { readonly userId: string; readonly environmentId: string }) {
  return `${input.userId}:${input.environmentId}`;
}

function makeInMemoryAllocations(
  initial: ReadonlyArray<ManagedEndpointAllocations.ManagedEndpointTunnelAllocation>,
) {
  const allocations = new Map<string, ManagedEndpointAllocations.ManagedEndpointAllocation>();
  const recoveryEnabled = new Set<string>();
  let mutationCount = 0;

  for (const entry of initial) {
    const { recoveryEnabled: recoverable, ...stored } = entry;
    const key = allocationKey(stored);
    allocations.set(key, stored);
    if (recoverable) {
      recoveryEnabled.add(key);
    }
  }

  const mutate = (
    key: string,
    change: (
      current: ManagedEndpointAllocations.ManagedEndpointAllocation,
    ) => ManagedEndpointAllocations.ManagedEndpointAllocation,
  ) => {
    const current = allocations.get(key);
    if (current !== undefined) {
      allocations.set(key, {
        ...change(current),
        generation: current.generation + 1,
        updatedAt: `generation-${++mutationCount}`,
      });
    }
  };

  return ManagedEndpointAllocations.ManagedEndpointAllocations.of({
    getByTunnelName: (tunnelName) =>
      Effect.sync(
        () => [...allocations.values()].find((entry) => entry.tunnelName === tunnelName) ?? null,
      ),
    get: (input) => Effect.sync(() => allocations.get(allocationKey(input)) ?? null),
    reserve: (input) =>
      Effect.sync(() => {
        const key = allocationKey(input);
        const existing = allocations.get(key) ?? {
          ...input,
          tunnelId: null,
          dnsRecordId: null,
          readyAt: null,
          origin: null,
          updatedAt: `generation-${++mutationCount}`,
          generation: 0,
          tunnelReleasedAt: null,
          connectorToken: null,
        };
        allocations.set(key, existing);
        return existing;
      }),
    recordTunnel: (input) =>
      Effect.sync(() => {
        const key = allocationKey(input);
        const current = allocations.get(key);
        if (current?.generation !== input.generation) {
          return null;
        }
        mutate(key, (entry) => ({
          ...entry,
          tunnelId: input.tunnelId,
          tunnelReleasedAt: null,
          readyAt: entry.tunnelId === input.tunnelId ? entry.readyAt : null,
          connectorToken: entry.tunnelId === input.tunnelId ? entry.connectorToken : null,
        }));
        return allocations.get(key)?.generation ?? null;
      }),
    recordDns: (input) =>
      Effect.sync(() => {
        const key = allocationKey(input);
        const current = allocations.get(key);
        if (current?.generation !== input.generation || current.tunnelId !== input.tunnelId) {
          return null;
        }
        mutate(key, (entry) => ({
          ...entry,
          dnsRecordId: input.dnsRecordId,
        }));
        return allocations.get(key)?.generation ?? null;
      }),
    markReady: (input) =>
      Effect.sync(() => {
        const key = allocationKey(input);
        const current = allocations.get(key);
        if (current?.generation !== input.generation || current.tunnelId !== input.tunnelId) {
          return false;
        }
        mutate(key, (entry) => ({
          ...entry,
          readyAt: NOW,
          origin: input.origin,
          ...(input.connectorToken === undefined ? {} : { connectorToken: input.connectorToken }),
        }));
        return true;
      }),
    recordConnectorToken: (input) =>
      Effect.sync(() => {
        const key = allocationKey(input);
        const current = allocations.get(key);
        if (
          current?.generation === input.generation &&
          current.tunnelId === input.tunnelId &&
          current.tunnelReleasedAt === null
        ) {
          allocations.set(key, { ...current, connectorToken: input.connectorToken });
        }
      }),
    enableRecovery: (input) =>
      Effect.sync(() => {
        const key = allocationKey(input);
        const current = allocations.get(key);
        if (current?.tunnelId !== input.tunnelId) {
          return false;
        }
        recoveryEnabled.add(key);
        return true;
      }),
    listByTunnelNames: (tunnelNames) =>
      Effect.sync(() =>
        [...allocations.values()]
          .filter((entry) => tunnelNames.includes(entry.tunnelName))
          .map((entry) => ({
            ...entry,
            recoveryEnabled: recoveryEnabled.has(allocationKey(entry)),
          })),
      ),
    claimRelease: (input) =>
      Effect.sync(() => {
        const key = allocationKey(input);
        const current = allocations.get(key);
        if (
          current === undefined ||
          current.tunnelId !== input.tunnelId ||
          current.generation !== input.generation
        ) {
          return null;
        }
        mutate(key, (entry) => ({
          ...entry,
          connectorToken: null,
          ...(input.markReleased === true ? { tunnelReleasedAt: NOW } : {}),
        }));
        return allocations.get(key)?.generation ?? null;
      }),
    withClaimedTunnel: (input, effect) =>
      Effect.suspend(() => {
        const key = allocationKey(input);
        const current = allocations.get(key);
        return current?.tunnelId === input.tunnelId && current.generation === input.generation
          ? effect.pipe(
              Effect.asSome,
              Effect.onError(() =>
                Effect.sync(() => {
                  allocations.set(key, current);
                }),
              ),
            )
          : Effect.succeedNone;
      }),
    claimDeprovision: (input) =>
      Effect.sync(() => {
        const key = allocationKey(input);
        const current = allocations.get(key);
        if (current === undefined || current.generation !== input.generation) {
          return null;
        }
        mutate(key, (entry) => ({ ...entry, connectorToken: null }));
        return allocations.get(key)?.generation ?? null;
      }),
    removeClaimed: (input) =>
      Effect.sync(() => {
        const key = allocationKey(input);
        const current = allocations.get(key);
        if (current === undefined || current.generation !== input.generation) {
          return false;
        }
        allocations.delete(key);
        recoveryEnabled.delete(key);
        return true;
      }),
  });
}

function makeInMemoryDnsClient() {
  const records = new Map<string, { readonly id: string; readonly name: string }>();
  let nextId = 1;
  return ManagedEndpointProvider.ManagedEndpointDnsClient.of({
    listRecords: (hostname) =>
      Effect.sync(() => [...records.values()].filter((record) => record.name === hostname)),
    createRecord: (request) =>
      Effect.sync(() => {
        const record = { id: `dns-${nextId++}`, name: request.name };
        records.set(record.id, record);
        return { id: record.id };
      }),
    updateRecord: (dnsRecordId, request) =>
      Effect.sync(() => {
        records.set(dnsRecordId, { id: dnsRecordId, name: request.name });
      }),
    deleteRecord: (dnsRecordId) =>
      Effect.sync(() => {
        records.delete(dnsRecordId);
      }),
  });
}

function harness(input?: {
  readonly tunnels?: ReadonlyArray<TestTunnel>;
  readonly allocations?: ReadonlyArray<ManagedEndpointAllocations.ManagedEndpointTunnelAllocation>;
  readonly namespace?: string;
  readonly rateLimitedTunnelId?: string;
  readonly rateLimitCause?: unknown;
  readonly cleanupMode?: RelayConfiguration.ManagedEndpointCleanupMode;
  readonly legacyCleanupMode?: RelayConfiguration.ManagedEndpointCleanupMode;
  readonly legacyTunnelGraceMinutes?: number;
}) {
  const listRequests: ManagedEndpointProvider.ManagedEndpointTunnelListRequest[] = [];
  const deleted: string[] = [];
  const releases: Array<
    Parameters<ManagedEndpointProvider.ManagedEndpointProvider["Service"]["release"]>[0]
  > = [];
  const remaining = [...(input?.tunnels ?? [])];
  const configurations = new Map<
    string,
    { readonly ingress: ReadonlyArray<{ readonly hostname?: string; readonly service: string }> }
  >();
  let nextCreatedTunnelId = 1;
  const recorded = (input?.allocations ?? []).map((entry) => {
    const matching = remaining.find((candidate) => candidate.id === entry.tunnelId);
    return matching !== undefined ? { ...entry, tunnelName: matching.name } : entry;
  });
  const tunnelClient = ManagedEndpointProvider.ManagedEndpointTunnelClient.of({
    get: (tunnelId) =>
      Effect.suspend(() => {
        const found = remaining.find((candidate) => candidate.id === tunnelId);
        if (found === undefined) {
          return Effect.fail(
            new ManagedEndpointProvider.ManagedEndpointTunnelClientError({
              operation: "get",
              tunnelId,
              cause: { _tag: "NotFound" },
            }),
          );
        }
        return Effect.succeed(found);
      }),
    list: (request) =>
      Effect.sync(() => {
        listRequests.push(request);
        const matching = remaining.filter((entry) =>
          request.status === undefined ? true : entry.status === request.status,
        );
        const start = ((request.page ?? 1) - 1) * (request.perPage ?? 100);
        return {
          result: matching.slice(start, start + (request.perPage ?? 100)),
          resultInfo: {
            page: request.page ?? 1,
            perPage: request.perPage ?? 100,
            totalCount: matching.length,
          },
        };
      }),
    create: (request) =>
      Effect.sync(() => {
        const created: TestTunnel = {
          id: `created-${nextCreatedTunnelId++}`,
          name: request.name,
          status: "inactive",
          createdAt: NOW,
        };
        remaining.push(created);
        return created;
      }),
    putConfiguration: (tunnelId, tunnelConfig) =>
      Effect.sync(() => {
        configurations.set(tunnelId, tunnelConfig);
      }),
    getConfiguration: (tunnelId) =>
      Effect.sync(() => configurations.get(tunnelId) ?? { ingress: [] }),
    getToken: (tunnelId) => Effect.succeed(`connector-token-${tunnelId}`),
    delete: (tunnelId) =>
      tunnelId === input?.rateLimitedTunnelId
        ? Effect.fail(
            new ManagedEndpointProvider.ManagedEndpointTunnelClientError({
              operation: "delete",
              tunnelId,
              cause: input.rateLimitCause ?? {
                cause: {
                  _tag: "TooManyRequests",
                  message: "Cloudflare rate limit exceeded",
                  retryAfter: 60,
                },
              },
            }),
          )
        : Effect.sync(() => {
            deleted.push(tunnelId);
            const index = remaining.findIndex((candidate) => candidate.id === tunnelId);
            if (index !== -1) {
              remaining.splice(index, 1);
            }
          }),
    disconnect: () => Effect.die("the reaper never disconnects a tunnel"),
  });
  const allocationService = makeInMemoryAllocations(recorded);
  const config = RelayConfiguration.RelayConfiguration.of({
    relayIssuer: "https://relay.example.test",
    apns: {
      environment: "sandbox",
      teamId: "team-id",
      keyId: "key-id",
      privateKey: Redacted.make("private-key"),
      bundleId: "uk.co.comonad.cocode.dev",
    },
    apnsDeliveryJobSigningSecret: Redacted.make("job-secret"),
    supabaseIssuer: "https://rlzaoxidibcvuoizoimh.supabase.co/auth/v1",
    supabaseJwksUrl: "https://rlzaoxidibcvuoizoimh.supabase.co/auth/v1/.well-known/jwks.json",
    allowedUserIds: new Set(["11111111-1111-4111-8111-111111111111"]),
    hostedAppUrl: "https://code.comonad.co.uk",
    cloudMintPrivateKey: Redacted.make("cloud-private-key"),
    cloudMintPublicKey: "cloud-public-key",
    managedEndpointBaseDomain: "example.test",
    managedEndpointNamespace: input?.namespace ?? "prod",
    managedEndpointConnectorTokenKey: Redacted.make("connector-token-key"),
    managedEndpointCleanupMode: input?.cleanupMode ?? "enabled",
    legacyManagedEndpointCleanupMode: input?.legacyCleanupMode ?? "off",
    ...(input?.legacyTunnelGraceMinutes === undefined
      ? {}
      : { legacyTunnelGraceMinutes: input.legacyTunnelGraceMinutes }),
  });

  const baseDependencies = Layer.mergeAll(
    RelayConfiguration.layer(config),
    NodeCrypto.layer,
    ManagedEndpointProvider.layerTunnelClient(tunnelClient),
    ManagedEndpointProvider.layerDnsClient(makeInMemoryDnsClient()),
    Layer.succeed(ManagedEndpointAllocations.ManagedEndpointAllocations, allocationService),
    Layer.succeed(ManagedTunnelLimits.ManagedTunnelLimits, {
      withCapacity: (_limitInput, reserve) => reserve,
    }),
  );

  const realProviderLayer = ManagedEndpointProvider.layer.pipe(
    Layer.provide(ManagedEndpointConnectorTokens.layer),
    Layer.provide(baseDependencies),
  );
  const observedProviderLayer = Layer.effect(
    ManagedEndpointProvider.ManagedEndpointProvider,
    Effect.map(ManagedEndpointProvider.ManagedEndpointProvider, (real) => ({
      ...real,
      release: (request) =>
        Effect.sync(() => {
          releases.push(request);
        }).pipe(Effect.andThen(real.release(request))),
    })),
  ).pipe(Layer.provide(realProviderLayer));

  return {
    listRequests,
    deleted,
    releases,
    layer: ManagedEndpointReaper.layer.pipe(
      Layer.provide(Layer.merge(baseDependencies, observedProviderLayer)),
    ),
  };
}

describe("ManagedEndpointReaper", () => {
  it.effect("removes expired down and inactive tunnels from recoverable environments", () => {
    const state = harness({
      tunnels: [
        tunnel({
          id: "down-1",
          suffix: "aaaaaaaaaaaaaaaa",
          status: "down",
          timestamp: "2026-08-25T10:00:00.000Z",
        }),
        tunnel({
          id: "inactive-1",
          suffix: "bbbbbbbbbbbbbbbb",
          status: "inactive",
          timestamp: "2026-08-25T10:59:00.000Z",
        }),
      ],
      allocations: [
        allocation({ tunnelId: "down-1", recoveryEnabled: true }),
        allocation({ tunnelId: "inactive-1", recoveryEnabled: true }),
      ],
    });

    return Effect.gen(function* () {
      yield* TestClock.setTime(NOW_MILLIS);
      const reaper = yield* ManagedEndpointReaper.ManagedEndpointReaper;
      expect(yield* reaper.sweep).toMatchObject({
        scanned: 2,
        deleted: 2,
        skippedLegacy: 0,
        failed: 0,
      });
      expect(state.deleted).toEqual(["down-1", "inactive-1"]);
      expect(state.releases.some((release) => release.markReleased === true)).toBe(false);
      expect(state.releases.map((request) => request.expectedTunnelId)).toEqual([
        "down-1",
        "inactive-1",
      ]);
      expect(state.listRequests).toEqual([
        {
          isDeleted: false,
          includePrefix: PREFIX,
          status: "down",
          existedAt: "2026-08-25T10:00:00.000Z",
          wasInactiveAt: "2026-08-25T10:00:00.000Z",
          page: 1,
          perPage: 100,
        },
        {
          isDeleted: false,
          includePrefix: PREFIX,
          status: "inactive",
          existedAt: "2026-08-25T11:00:00.000Z",
          page: 1,
          perPage: 100,
        },
      ]);
    }).pipe(Effect.provide(state.layer));
  });

  it.effect("keeps recent tunnels, other stages, and tunnels without valid timestamps", () => {
    const state = harness({
      tunnels: [
        tunnel({
          id: "recent",
          suffix: "aaaaaaaaaaaaaaaa",
          status: "down",
          timestamp: "2026-08-25T10:00:01.000Z",
        }),
        tunnel({
          id: "other-stage",
          prefix: `${PREFIX}julius-`,
          suffix: "bbbbbbbbbbbbbbbb",
          status: "down",
          timestamp: "2026-08-25T09:00:00.000Z",
        }),
        tunnel({
          id: "missing-time",
          suffix: "cccccccccccccccc",
          status: "inactive",
          timestamp: null,
        }),
      ],
    });

    return Effect.gen(function* () {
      yield* TestClock.setTime(NOW_MILLIS);
      const reaper = yield* ManagedEndpointReaper.ManagedEndpointReaper;
      expect(yield* reaper.sweep).toMatchObject({
        scanned: 0,
        deleted: 0,
        skippedLegacy: 0,
        failed: 0,
      });
      expect(state.deleted).toEqual([]);
    }).pipe(Effect.provide(state.layer));
  });

  it.effect("keeps tunnels owned by environments that cannot recover yet", () => {
    const state = harness({
      tunnels: [
        tunnel({
          id: "legacy",
          suffix: "aaaaaaaaaaaaaaaa",
          status: "down",
          timestamp: "2026-08-25T09:00:00.000Z",
        }),
      ],
      allocations: [allocation({ tunnelId: "legacy", recoveryEnabled: false })],
    });

    return Effect.gen(function* () {
      yield* TestClock.setTime(NOW_MILLIS);
      const reaper = yield* ManagedEndpointReaper.ManagedEndpointReaper;
      expect(yield* reaper.sweep).toMatchObject({
        scanned: 1,
        deleted: 0,
        skippedLegacy: 1,
        failed: 0,
      });
      expect(state.deleted).toEqual([]);
    }).pipe(Effect.provide(state.layer));
  });

  describe("legacy cleanup", () => {
    const legacyTunnels = [
      tunnel({
        id: "legacy-recent",
        suffix: "1111111111111111",
        status: "down",
        timestamp: "2026-08-20T12:00:00.000Z",
      }),
      tunnel({
        id: "legacy-old",
        suffix: "2222222222222222",
        status: "down",
        timestamp: "2026-07-16T12:00:00.000Z",
      }),
      tunnel({
        id: "legacy-never",
        suffix: "3333333333333333",
        status: "inactive",
        timestamp: "2026-07-16T12:00:00.000Z",
      }),
    ];
    const legacyOwners = legacyTunnels.map((entry) =>
      allocation({ tunnelId: entry.id, recoveryEnabled: false }),
    );

    it.effect("deletes only legacy tunnels past the grace period", () => {
      const state = harness({
        tunnels: legacyTunnels,
        allocations: legacyOwners,
        legacyCleanupMode: "enabled",
      });
      return Effect.gen(function* () {
        yield* TestClock.setTime(NOW_MILLIS);
        const reaper = yield* ManagedEndpointReaper.ManagedEndpointReaper;
        expect(yield* reaper.sweep).toMatchObject({
          wouldDeleteLegacy: 2,
          deletedLegacy: 2,
          deleted: 2,
        });
        expect([...state.deleted].sort()).toEqual(["legacy-never", "legacy-old"]);
        expect(state.releases.every((release) => release.markReleased === true)).toBe(true);
        for (const release of state.releases) {
          expect(release.expectedInactiveBefore).toBe("2026-08-18T12:00:00.000Z");
        }
      }).pipe(Effect.provide(state.layer));
    });

    it.effect.each([{ stage: "prod", expected: 2 }] as const)(
      "applies the grace-period override only off prod ($stage)",
      ({ stage, expected }) => {
        const stageLegacyTunnels = legacyTunnels.map((entry) => ({
          ...entry,
          name: entry.name.replace(PREFIX, `cocoderelay-managedendpoint-${stage}-`),
        }));
        const state = harness({
          namespace: stage,
          tunnels: stageLegacyTunnels,
          allocations: legacyOwners,
          legacyCleanupMode: "dry-run",
          legacyTunnelGraceMinutes: 10,
        });
        return Effect.gen(function* () {
          yield* TestClock.setTime(NOW_MILLIS);
          const reaper = yield* ManagedEndpointReaper.ManagedEndpointReaper;
          expect((yield* reaper.sweep).wouldDeleteLegacy).toBe(expected);
        }).pipe(Effect.provide(state.layer));
      },
    );
  });

  it.effect.each([["a structured Cloudflare rate limit error", undefined]] as const)(
    "stops the sweep after %s",
    ([, rateLimitCause]) => {
      const state = harness({
        tunnels: [
          tunnel({
            id: "limited",
            suffix: "aaaaaaaaaaaaaaaa",
            status: "down",
            timestamp: "2026-08-25T09:00:00.000Z",
          }),
          tunnel({
            id: "next",
            suffix: "bbbbbbbbbbbbbbbb",
            status: "down",
            timestamp: "2026-08-25T09:00:00.000Z",
          }),
        ],
        allocations: [
          allocation({ tunnelId: "limited", recoveryEnabled: true }),
          allocation({ tunnelId: "next", recoveryEnabled: true }),
        ],
        rateLimitedTunnelId: "limited",
        rateLimitCause,
      });

      return Effect.gen(function* () {
        yield* TestClock.setTime(NOW_MILLIS);
        const reaper = yield* ManagedEndpointReaper.ManagedEndpointReaper;
        expect(yield* reaper.sweep).toMatchObject({
          attempted: 1,
          deleted: 0,
          failed: 1,
          truncated: true,
        });
        expect(state.deleted).toEqual([]);
      }).pipe(Effect.provide(state.layer));
    },
  );

  it.effect("collects every page before deletions shift Cloudflare pagination", () => {
    const entries = Array.from({ length: 120 }, (_, index) =>
      tunnel({
        id: `tunnel-${index}`,
        suffix: index.toString(16).padStart(16, "0"),
        status: "down",
        timestamp: "2026-08-25T09:00:00.000Z",
      }),
    );
    const state = harness({
      tunnels: entries,
      allocations: entries.map((entry, index) =>
        allocation({ tunnelId: entry.id, recoveryEnabled: index < 50 || index >= 100 }),
      ),
    });

    return Effect.gen(function* () {
      yield* TestClock.setTime(NOW_MILLIS);
      const reaper = yield* ManagedEndpointReaper.ManagedEndpointReaper;
      expect(yield* reaper.sweep).toMatchObject({
        scanned: 120,
        deleted: 70,
        skippedLegacy: 50,
        failed: 0,
      });
      expect(state.deleted).toContain("tunnel-119");
    }).pipe(Effect.provide(state.layer));
  });

  it.effect("reads every later page over consecutive sweeps of a large backlog", () => {
    const state = harness({
      cleanupMode: "dry-run",
      tunnels: Array.from({ length: 850 }, (_, index) =>
        tunnel({
          id: `tunnel-${index}`,
          suffix: index.toString(16).padStart(16, "0"),
          status: "down",
          timestamp: "2026-08-25T09:00:00.000Z",
        }),
      ),
      allocations: [],
    });

    return Effect.gen(function* () {
      const reaper = yield* ManagedEndpointReaper.ManagedEndpointReaper;
      for (const sweep of [0, 1]) {
        yield* TestClock.setTime(NOW_MILLIS + sweep * 5 * 60 * 1_000);
        yield* reaper.sweep;
      }
      const pages = state.listRequests
        .filter((request) => request.status === "down")
        .map((request) => request.page);
      expect(new Set(pages)).toEqual(new Set([1, 2, 3, 4, 5, 6, 7, 8, 9]));
    }).pipe(Effect.provide(state.layer));
  });

  it.effect("reports candidates without mutating them in dry-run mode", () => {
    const state = harness({
      cleanupMode: "dry-run",
      tunnels: [
        tunnel({
          id: "expired",
          suffix: "aaaaaaaaaaaaaaaa",
          status: "down",
          timestamp: "2026-08-25T09:00:00.000Z",
        }),
      ],
      allocations: [allocation({ tunnelId: "expired", recoveryEnabled: true })],
    });

    return Effect.gen(function* () {
      yield* TestClock.setTime(NOW_MILLIS);
      const reaper = yield* ManagedEndpointReaper.ManagedEndpointReaper;
      expect(yield* reaper.sweep).toMatchObject({
        mode: "dry-run",
        scanned: 1,
        attempted: 0,
        deleted: 0,
        wouldDelete: 1,
      });
      expect(state.deleted).toEqual([]);
      expect(state.releases).toEqual([]);
    }).pipe(Effect.provide(state.layer));
  });

  it.effect("rotates the attempt budget across both statuses over consecutive sweeps", () => {
    const limit = ManagedEndpointReaper.MANAGED_ENDPOINT_SWEEP_ATTEMPT_LIMIT;
    const entries = (["down", "inactive"] as const).flatMap((status) =>
      Array.from({ length: limit }, (_, index) =>
        tunnel({
          id: `${status}-${index}`,
          suffix: `${status === "down" ? "a" : "b"}${index.toString(16).padStart(15, "0")}`,
          status,
          timestamp: "2026-08-25T10:00:00.000Z",
        }),
      ),
    );
    const state = harness({ tunnels: entries, allocations: recoverableOwners(entries) });

    return Effect.gen(function* () {
      const reaper = yield* ManagedEndpointReaper.ManagedEndpointReaper;
      yield* TestClock.setTime(NOW_MILLIS);
      yield* reaper.sweep;
      const firstStatus = requirePresent(state.deleted[0]).split("-")[0];
      expect(state.deleted).toHaveLength(limit);
      expect(state.deleted.every((id) => id.startsWith(`${firstStatus}-`))).toBe(true);

      state.deleted.length = 0;
      yield* TestClock.setTime(NOW_MILLIS + 5 * 60 * 1_000);
      yield* reaper.sweep;
      expect(state.deleted).toHaveLength(limit);
      expect(state.deleted.every((id) => !id.startsWith(`${firstStatus}-`))).toBe(true);
    }).pipe(Effect.provide(state.layer));
  });
});
