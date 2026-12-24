import { describe, expect, it } from "@effect/vitest";
import { asc } from "drizzle-orm";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";

import * as RelayConfiguration from "../Config.ts";
import * as RelayDb from "../db.ts";
import * as EnvironmentLinks from "../environments/EnvironmentLinks.ts";
import * as ManagedEndpointAllocations from "../environments/ManagedEndpointAllocations.ts";
import * as PgliteRelayDb from "../persistence/pgliteRelayDb.testkit.ts";
import { relayEnvironmentLinks, relayManagedEndpointAllocations } from "../persistence/schema.ts";
import * as HeldHooks from "./HeldHooks.ts";
import * as HookInbox from "./HookInbox.ts";
import type { HeldHook } from "./HookInboxStore.ts";

const settings = RelayConfiguration.RelayConfiguration.of({
  relayIssuer: "https://relay.example.test",
  apns: null,
  supabaseIssuer: "https://supabase.example.test/auth/v1",
  supabaseJwksUrl: "https://supabase.example.test/auth/v1/.well-known/jwks.json",
  allowedUserIds: new Set(),
  hostedAppUrl: "https://code.example.test",
  apnsDeliveryJobSigningSecret: Redacted.make("apns-delivery-secret"),
  cloudMintPrivateKey: Redacted.make("cloud-mint-private-key"),
  cloudMintPublicKey: "cloud-mint-public-key",
  managedEndpointBaseDomain: "example.test",
  managedEndpointNamespace: "dev",
  managedEndpointConnectorTokenKey: Redacted.make("unused"),
});

const environmentId = "env-hook";
const ownKey = "0123456789abcdef";
const otherKey = "fedcba9876543210";
const timestamp = "2026-05-25T00:00:00.000Z";

function makeInMemoryHookInbox(pendingKeys: ReadonlyArray<string> = []) {
  const stored = new Map<string, Array<HeldHook & { readonly baseUrl: string }>>();
  for (const key of pendingKeys) {
    stored.set(key, []);
  }
  const cleared: Array<string> = [];
  const woken: Array<string> = [];
  const service = HookInbox.HookInbox.of({
    hold: ({ endpointKey, baseUrl, hook }) =>
      Effect.sync(() => {
        const list = stored.get(endpointKey) ?? [];
        list.push({ ...hook, baseUrl });
        stored.set(endpointKey, list);
        return true;
      }),
    wake: ({ endpointKey }) =>
      Effect.sync(() => {
        woken.push(endpointKey);
        return stored.has(endpointKey);
      }),
    clear: ({ endpointKey }) =>
      Effect.sync(() => {
        cleared.push(endpointKey);
        stored.delete(endpointKey);
      }),
  });
  return { cleared, woken, layer: Layer.succeed(HookInbox.HookInbox, service) };
}

const seedState = (options: { readonly ownReady?: boolean }) =>
  Effect.gen(function* () {
    const db = yield* RelayDb.RelayDb;
    yield* db.insert(relayEnvironmentLinks).values([
      {
        userId: "user_1",
        environmentId,
        environmentLabel: "Hook env",
        environmentPublicKey: "own-key",
        endpointHttpBaseUrl: `https://${ownKey}.example.test/`,
        endpointWsBaseUrl: `wss://${ownKey}.example.test/ws`,
        endpointProviderKind: "cloudflare_tunnel",
        managedTunnelsEnabled: true,
        holdWebhooksWhileOffline: true,
        createdAt: timestamp,
        updatedAt: timestamp,
      },
      {
        userId: "user_2",
        environmentId,
        environmentLabel: "Hook env",
        environmentPublicKey: "other-key",
        endpointHttpBaseUrl: `https://${otherKey}.example.test/`,
        endpointWsBaseUrl: `wss://${otherKey}.example.test/ws`,
        endpointProviderKind: "cloudflare_tunnel",
        managedTunnelsEnabled: true,
        holdWebhooksWhileOffline: true,
        createdAt: timestamp,
        updatedAt: timestamp,
      },
    ]);
    yield* db.insert(relayManagedEndpointAllocations).values([
      {
        userId: "user_1",
        environmentId,
        hostname: `${ownKey}.example.test`,
        tunnelId: `tunnel-${ownKey}`,
        tunnelName: `cocoderelay-managedendpoint-dev-${ownKey}`,
        dnsRecordId: "dns-record-id",
        readyAt: (options.ownReady ?? true) ? timestamp : null,
        tunnelReleasedAt: null,
        origin: { localHttpHost: "127.0.0.1", localHttpPort: 3773 },
        generation: 1,
        createdAt: timestamp,
        updatedAt: timestamp,
      },
      {
        userId: "user_2",
        environmentId,
        hostname: `${otherKey}.example.test`,
        tunnelId: `tunnel-${otherKey}`,
        tunnelName: `cocoderelay-managedendpoint-dev-${otherKey}`,
        dnsRecordId: "dns-record-id",
        readyAt: timestamp,
        tunnelReleasedAt: null,
        origin: { localHttpHost: "127.0.0.1", localHttpPort: 3773 },
        generation: 1,
        createdAt: timestamp,
        updatedAt: timestamp,
      },
    ]);
  });

const withService = <A, E>(
  options: { readonly ownReady?: boolean; readonly pendingKeys?: ReadonlyArray<string> },
  body: (input: {
    readonly heldHooks: HeldHooks.HeldHooks["Service"];
    readonly cleared: Array<string>;
    readonly woken: Array<string>;
    readonly db: RelayDb.RelayDb["Service"];
  }) => Effect.Effect<A, E>,
) => {
  const inbox = makeInMemoryHookInbox(options.pendingKeys);
  const serviceLayer = HeldHooks.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        RelayConfiguration.layer(settings),
        EnvironmentLinks.layer,
        ManagedEndpointAllocations.layer,
        inbox.layer,
      ),
    ),
    Layer.provideMerge(PgliteRelayDb.layerMigrated),
  );
  return Effect.gen(function* () {
    yield* seedState(options);
    const db = yield* RelayDb.RelayDb;
    const heldHooks = yield* HeldHooks.HeldHooks;
    return yield* body({ heldHooks, cleared: inbox.cleared, woken: inbox.woken, db });
  }).pipe(Effect.provide(serviceLayer));
};

describe("HeldHooks", () => {
  it.effect("opting out clears only the caller's own endpoints", () =>
    withService({}, ({ heldHooks, cleared, db }) =>
      Effect.gen(function* () {
        yield* heldHooks.setHoldWhileOffline({
          environmentId,
          environmentPublicKey: "own-key",
          holdWebhooksWhileOffline: false,
        });
        expect(cleared).toEqual([ownKey]);
        const rows = yield* db
          .select({
            userId: relayEnvironmentLinks.userId,
            holdWebhooksWhileOffline: relayEnvironmentLinks.holdWebhooksWhileOffline,
          })
          .from(relayEnvironmentLinks)
          .orderBy(asc(relayEnvironmentLinks.userId));
        expect(rows).toEqual([
          { userId: "user_1", holdWebhooksWhileOffline: false },
          { userId: "user_2", holdWebhooksWhileOffline: true },
        ]);
      }),
    ),
  );
});
