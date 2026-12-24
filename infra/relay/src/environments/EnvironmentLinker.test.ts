// oxlint-disable-next-line effecttsgo/node-builtin-import -- Effect's Crypto has no generateKeyPairSync or sign.
import * as NodeCrypto from "node:crypto";
import * as NodeCryptoLayer from "@effect/platform-node/NodeCrypto";
import { EnvironmentId } from "@cocode/contracts/baseSchemas";
import type {
  RelayEnvironmentLinkProofPayload,
  RelayEnvironmentLinkRequest,
} from "@cocode/contracts/relay";
import { RELAY_LINK_PROOF_TYP } from "@cocode/shared/relayJwt";
import { requirePresent } from "@cocode/shared/testing/requirePresent";
import { describe, expect, it } from "@effect/vitest";
import { and, eq } from "drizzle-orm";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import * as CloudMintSigner from "../auth/CloudMintSigner.ts";
import * as DpopProofs from "../auth/DpopProofs.ts";
import * as RelayTokens from "../auth/RelayTokens.ts";
import * as RelayConfiguration from "../Config.ts";
import * as RelayDb from "../db.ts";
import * as PgliteRelayDb from "../persistence/pgliteRelayDb.testkit.ts";
import {
  relayEnvironmentCredentials,
  relayEnvironmentLinks,
  relayManagedEndpointAllocations,
} from "../persistence/schema.ts";
import * as EnvironmentCredentials from "./EnvironmentCredentials.ts";
import * as EnvironmentLinker from "./EnvironmentLinker.ts";
import * as EnvironmentLinks from "./EnvironmentLinks.ts";
import * as ManagedEndpointAllocations from "./ManagedEndpointAllocations.ts";
import * as ManagedEndpointConnectorTokens from "./ManagedEndpointConnectorTokens.ts";
import * as ManagedEndpointProvider from "./ManagedEndpointProvider.ts";
import * as ManagedTunnelLimits from "./ManagedTunnelLimits.ts";

const relayKeyPair = NodeCrypto.generateKeyPairSync("ed25519", {
  privateKeyEncoding: { format: "pem", type: "pkcs8" },
  publicKeyEncoding: { format: "pem", type: "spki" },
});
const environmentKeyPair = NodeCrypto.generateKeyPairSync("ed25519", {
  privateKeyEncoding: { format: "pem", type: "pkcs8" },
  publicKeyEncoding: { format: "pem", type: "spki" },
});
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
  cloudMintPrivateKey: Redacted.make(relayKeyPair.privateKey),
  cloudMintPublicKey: relayKeyPair.publicKey,
  managedEndpointBaseDomain: "example.test",
  managedEndpointNamespace: "test",
  managedEndpointConnectorTokenKey: Redacted.make("unused"),
});
const isEnvironmentLinkProofInvalid = Schema.is(EnvironmentLinker.EnvironmentLinkProofInvalid);

function signTestJwt(payload: object, typ: string, privateKey: string): string {
  const header = Buffer.from(JSON.stringify({ alg: "EdDSA", typ })).toString("base64url");
  const encodedPayload = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const signingInput = `${header}.${encodedPayload}`;
  return `${signingInput}.${NodeCrypto.sign(null, Buffer.from(signingInput), privateKey).toString("base64url")}`;
}

const makeRequest = (options?: { readonly managedTunnelsEnabled?: boolean }) =>
  Effect.gen(function* () {
    const now = yield* DateTime.now;
    const expiresAt = DateTime.add(now, { minutes: 5 });
    const random = yield* SecureRandom.SecureRandom;
    const challengeJti = yield* random.uuidV4();
    const proofJti = yield* random.uuidV4();
    const relayTokens = yield* RelayTokens.RelayTokens;
    const challenge = yield* relayTokens.issueLinkChallenge({
      userId: "user_123",
      request: {
        notificationsEnabled: true,
        liveActivitiesEnabled: true,
        managedTunnelsEnabled: true,
      },
      jti: challengeJti,
      issuedAtEpochSeconds: Math.floor(now.epochMilliseconds / 1_000),
      expiresAtEpochSeconds: Math.floor(expiresAt.epochMilliseconds / 1_000),
    });
    const envId = EnvironmentId.make("env-link-test");
    const payload = {
      iss: "cocode-env:env-link-test",
      aud: "https://relay.example.test",
      sub: "env-link-test",
      jti: proofJti,
      iat: Math.floor(now.epochMilliseconds / 1_000),
      exp: Math.floor(expiresAt.epochMilliseconds / 1_000),
      challenge,
      environmentId: envId,
      descriptor: {
        environmentId: envId,
        label: "Link Test Environment",
        platform: { os: "darwin", arch: "arm64" },
        serverVersion: "0.0.0-test",
        capabilities: { repositoryIdentity: true },
      },
      environmentPublicKey: environmentKeyPair.publicKey.trim(),
      endpoint: {
        httpBaseUrl: "https://env.example.test/",
        wsBaseUrl: "wss://env.example.test/",
        providerKind: "manual",
      },
      origin: { localHttpHost: "127.0.0.1", localHttpPort: 3773 },
      scopes: ["agent_activity_notifications", "managed_tunnels"],
    } satisfies RelayEnvironmentLinkProofPayload;
    return {
      request: {
        proof: signTestJwt(payload, RELAY_LINK_PROOF_TYP, environmentKeyPair.privateKey),
        notificationsEnabled: true,
        liveActivitiesEnabled: true,
        managedTunnelsEnabled: options?.managedTunnelsEnabled ?? false,
      } satisfies RelayEnvironmentLinkRequest,
      payload,
    };
  });

function makeCloudflareBoundary(options?: {
  readonly initialTunnels?: ReadonlyArray<{ readonly id: string; readonly name: string }>;
  readonly shouldFailDelete?: (tunnelId: string) => boolean;
  readonly connectedTunnelId?: string;
}) {
  let connectedTunnelId = options?.connectedTunnelId;
  const disconnectedTunnels: Array<string> = [];
  const tunnels = new Map<string, { readonly id: string; readonly name: string }>(
    (options?.initialTunnels ?? []).map((entry) => [entry.id, entry]),
  );
  const configurations = new Map<
    string,
    { readonly ingress: ReadonlyArray<{ readonly hostname?: string; readonly service: string }> }
  >();
  const dnsRecords = new Map<string, { readonly id: string; readonly name: string }>();
  const deleteAttempts: Array<string> = [];
  const deletedTunnels: Array<string> = [];
  let nextTunnelIndex = 1;
  let nextDnsIndex = 1;

  const tunnelClient = ManagedEndpointProvider.ManagedEndpointTunnelClient.of({
    get: (tunnelId) =>
      Effect.suspend(() => {
        const found = tunnels.get(tunnelId);
        return found === undefined
          ? Effect.fail(
              new ManagedEndpointProvider.ManagedEndpointTunnelClientError({
                operation: "get",
                tunnelId,
                cause: { _tag: "NotFound" },
              }),
            )
          : Effect.succeed({ ...found, status: "down" });
      }),
    list: (request) =>
      Effect.sync(() => ({
        result: [...tunnels.values()].filter(
          (entry) => request.name === undefined || entry.name === request.name,
        ),
      })),
    create: (request) =>
      Effect.sync(() => {
        const created = { id: `tunnel-${nextTunnelIndex++}`, name: request.name };
        tunnels.set(created.id, created);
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
      Effect.suspend(() => {
        deleteAttempts.push(tunnelId);
        if (options?.shouldFailDelete?.(tunnelId) === true) {
          return Effect.fail(
            new ManagedEndpointProvider.ManagedEndpointTunnelClientError({
              operation: "delete",
              tunnelId,
              cause: new Error("simulated tunnel delete failure"),
            }),
          );
        }
        if (tunnelId === connectedTunnelId) {
          return Effect.fail(
            new ManagedEndpointProvider.ManagedEndpointTunnelClientError({
              operation: "delete",
              tunnelId,
              cause: {
                _tag: "BadRequest",
                code: 1022,
                message: "This tunnel has active connections.",
              },
            }),
          );
        }
        tunnels.delete(tunnelId);
        configurations.delete(tunnelId);
        deletedTunnels.push(tunnelId);
        return Effect.void;
      }),
    disconnect: (tunnelId) =>
      Effect.sync(() => {
        disconnectedTunnels.push(tunnelId);
        if (tunnelId === connectedTunnelId) connectedTunnelId = undefined;
      }),
  });

  const dnsClient = ManagedEndpointProvider.ManagedEndpointDnsClient.of({
    listRecords: (hostname) =>
      Effect.sync(() => [...dnsRecords.values()].filter((record) => record.name === hostname)),
    createRecord: (request) =>
      Effect.sync(() => {
        const record = { id: `dns-${nextDnsIndex++}`, name: request.name };
        dnsRecords.set(record.id, record);
        return { id: record.id };
      }),
    updateRecord: (dnsRecordId, request) =>
      Effect.suspend(() => {
        if (!dnsRecords.has(dnsRecordId)) {
          return Effect.fail(
            new ManagedEndpointProvider.ManagedEndpointDnsClientError({
              operation: "update-record",
              hostname: request.name,
              dnsRecordId,
              cause: { _tag: "NotFound" },
            }),
          );
        }
        dnsRecords.set(dnsRecordId, { id: dnsRecordId, name: request.name });
        return Effect.void;
      }),
    deleteRecord: (dnsRecordId) =>
      Effect.sync(() => {
        dnsRecords.delete(dnsRecordId);
      }),
  });

  return { deleteAttempts, deletedTunnels, disconnectedTunnels, tunnelClient, dnsClient };
}

function layerTest(options?: Parameters<typeof makeCloudflareBoundary>[0]) {
  const cloudflare = makeCloudflareBoundary(options);
  const managedProviderLayer = ManagedEndpointProvider.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        ManagedEndpointProvider.layerTunnelClient(cloudflare.tunnelClient),
        ManagedEndpointProvider.layerDnsClient(cloudflare.dnsClient),
        ManagedEndpointAllocations.layer,
        ManagedEndpointConnectorTokens.layer,
        ManagedTunnelLimits.layer,
      ),
    ),
  );
  const layer = EnvironmentLinker.layer.pipe(
    Layer.provideMerge(RelayTokens.layer.pipe(Layer.provide(CloudMintSigner.layer))),
    Layer.provideMerge(
      Layer.mergeAll(
        DpopProofs.layer,
        EnvironmentLinks.layer,
        EnvironmentCredentials.layer,
        ManagedEndpointAllocations.layer,
        managedProviderLayer,
      ),
    ),
    Layer.provide(RelayConfiguration.layer(config)),
    Layer.provideMerge(PgliteRelayDb.layerMigrated),
    Layer.provideMerge(NodeCryptoLayer.layer),
  );
  return { ...cloudflare, layer };
}

describe("EnvironmentLinker", () => {
  it.effect(
    "rolls back the account link when its credential cannot commit [control:sc-binding-atomic]",
    () =>
      Effect.gen(function* () {
        const db = yield* RelayDb.RelayDb;
        const { request } = yield* makeRequest();
        const linker = yield* EnvironmentLinker.EnvironmentLinker;
        yield* db.$client`CREATE FUNCTION reject_test_credential() RETURNS trigger LANGUAGE plpgsql AS
        'BEGIN RAISE EXCEPTION ''credential fixture failure''; END'`;
        yield* db.$client`CREATE TRIGGER reject_test_credential BEFORE INSERT ON relay_environment_credentials
        FOR EACH ROW EXECUTE FUNCTION reject_test_credential()`;
        const failure = yield* Effect.flip(linker.link({ userId: "user_123", request }));
        expect(failure._tag).toBe("EnvironmentCredentialCreatePersistenceError");
        expect(yield* db.select().from(relayEnvironmentLinks)).toEqual([]);
        expect(yield* db.select().from(relayEnvironmentCredentials)).toEqual([]);
        yield* db.$client`DROP TRIGGER reject_test_credential ON relay_environment_credentials`;
        const { request: retryRequest } = yield* makeRequest();
        const linked = yield* linker.link({ userId: "user_123", request: retryRequest });
        const credentials = yield* EnvironmentCredentials.EnvironmentCredentials;
        const binding = yield* credentials.authenticateBound(linked.environmentCredential);
        expect(binding.kind).toBe("bound");
        if (binding.kind !== "bound") throw new Error("Expected a committed account credential.");
        expect(binding.principal.accountId).toBe("user_123");
        expect(yield* db.select().from(relayEnvironmentLinks)).toHaveLength(1);
        expect(yield* db.select().from(relayEnvironmentCredentials)).toHaveLength(1);
      }).pipe(Effect.provide(layerTest().layer)),
  );

  it.effect("uses verified JWT claims when linking an environment", () =>
    Effect.gen(function* () {
      const { request, payload } = yield* makeRequest();
      const linker = yield* EnvironmentLinker.EnvironmentLinker;
      const links = yield* EnvironmentLinks.EnvironmentLinks;
      const credentials = yield* EnvironmentCredentials.EnvironmentCredentials;
      const result = yield* linker.link({ userId: "user_123", request });
      expect(result.environmentId).toBe(payload.environmentId);
      const binding = yield* credentials.authenticateBound(result.environmentCredential);
      expect(binding.kind).toBe("bound");
      if (binding.kind === "bound") {
        expect(binding.principal.accountId).toBe("user_123");
        expect(binding.principal.environmentId).toBe(payload.environmentId);
      }
      const persisted = yield* links.getForUser({
        userId: "user_123",
        environmentId: payload.environmentId,
      });
      expect(persisted?.environmentId).toBe(payload.environmentId);
      expect(persisted?.environmentPublicKey).toBe(payload.environmentPublicKey);
    }).pipe(Effect.provide(layerTest().layer)),
  );

  it.effect("links a publish-only environment with a non-secure nominal endpoint", () => {
    const testEnv = layerTest({
      initialTunnels: [{ id: "prior-tunnel", name: "prior-tunnel-name" }],
    });
    return Effect.gen(function* () {
      const db = yield* RelayDb.RelayDb;
      yield* db.insert(relayManagedEndpointAllocations).values({
        userId: "user_123",
        environmentId: "env-link-test",
        hostname: "managed.example.test",
        tunnelId: "prior-tunnel",
        tunnelName: "prior-tunnel-name",
        dnsRecordId: null,
        readyAt: null,
        origin: null,
        generation: 1,
        tunnelReleasedAt: null,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      });
      const now = yield* DateTime.now;
      const expiresAt = DateTime.add(now, { minutes: 5 });
      const relayTokens = yield* RelayTokens.RelayTokens;
      const challenge = yield* relayTokens.issueLinkChallenge({
        userId: "user_123",
        request: {
          notificationsEnabled: true,
          liveActivitiesEnabled: true,
          managedTunnelsEnabled: false,
        },
        jti: "publish-only-challenge-jti",
        issuedAtEpochSeconds: Math.floor(now.epochMilliseconds / 1_000),
        expiresAtEpochSeconds: Math.floor(expiresAt.epochMilliseconds / 1_000),
      });
      const envId = EnvironmentId.make("env-link-test");
      const payload = {
        iss: "cocode-env:env-link-test",
        aud: "https://relay.example.test",
        sub: "env-link-test",
        jti: "publish-only-proof-jti",
        iat: Math.floor(now.epochMilliseconds / 1_000),
        exp: Math.floor(expiresAt.epochMilliseconds / 1_000),
        challenge,
        environmentId: envId,
        descriptor: {
          environmentId: envId,
          label: "Link Test Environment",
          platform: { os: "darwin", arch: "arm64" },
          serverVersion: "0.0.0-test",
          capabilities: { repositoryIdentity: true },
        },
        environmentPublicKey: environmentKeyPair.publicKey.trim(),
        endpoint: {
          httpBaseUrl: "http://127.0.0.1:3773/",
          wsBaseUrl: "ws://127.0.0.1:3773/",
          providerKind: "manual",
        },
        origin: { localHttpHost: "127.0.0.1", localHttpPort: 3773 },
        scopes: ["agent_activity_notifications"],
      } satisfies RelayEnvironmentLinkProofPayload;
      const request = {
        proof: signTestJwt(payload, RELAY_LINK_PROOF_TYP, environmentKeyPair.privateKey),
        notificationsEnabled: true,
        liveActivitiesEnabled: true,
        managedTunnelsEnabled: false,
      } satisfies RelayEnvironmentLinkRequest;
      const linker = yield* EnvironmentLinker.EnvironmentLinker;
      const links = yield* EnvironmentLinks.EnvironmentLinks;
      const credentials = yield* EnvironmentCredentials.EnvironmentCredentials;
      const result = yield* linker.link({ userId: "user_123", request });
      expect((yield* credentials.authenticateBound(result.environmentCredential)).kind).toBe(
        "bound",
      );
      expect(result.endpointRuntime).toBeNull();
      const persisted = yield* links.getForUser({
        userId: "user_123",
        environmentId: "env-link-test",
      });
      expect(persisted?.endpoint.httpBaseUrl).toBe("http://127.0.0.1:3773/");
      expect(testEnv.deletedTunnels).toEqual(["prior-tunnel"]);
      expect(yield* db.select().from(relayManagedEndpointAllocations)).toEqual([]);
    }).pipe(Effect.provide(testEnv.layer));
  });

  it.effect("rejects a tampered compact proof before persistence", () =>
    Effect.gen(function* () {
      const db = yield* RelayDb.RelayDb;
      const { request } = yield* makeRequest();
      const segments = request.proof.split(".");
      const signature = requirePresent(segments[2]);
      segments[2] = `${signature.startsWith("A") ? "B" : "A"}${signature.slice(1)}`;
      const tampered = { ...request, proof: segments.join(".") };
      const linker = yield* EnvironmentLinker.EnvironmentLinker;
      const result = yield* Effect.result(linker.link({ userId: "user_123", request: tampered }));
      expect(Result.isFailure(result)).toBe(true);
      if (Result.isFailure(result)) {
        expect(isEnvironmentLinkProofInvalid(result.failure)).toBe(true);
        if (isEnvironmentLinkProofInvalid(result.failure)) {
          expect(result.failure).toMatchObject({
            userId: "user_123",
            environmentId: "env-link-test",
            reason: "invalid_signature_or_scope",
            stage: "verify_proof",
            cause: { _tag: "RelayJwtError" },
          });
        }
      }
      expect(yield* db.select().from(relayEnvironmentLinks)).toEqual([]);
    }).pipe(Effect.provide(layerTest().layer)),
  );

  it.effect("refuses to move an active link to a different environment key", () => {
    const testEnv = layerTest({
      initialTunnels: [{ id: "active-tunnel", name: "active-tunnel-name" }],
    });
    return Effect.gen(function* () {
      const db = yield* RelayDb.RelayDb;
      yield* db.insert(relayEnvironmentLinks).values({
        userId: "user_123",
        environmentId: "env-link-test",
        environmentLabel: "Link Test Environment",
        environmentPublicKey: "another-environment-key",
        endpointHttpBaseUrl: "https://managed.example.test/",
        endpointWsBaseUrl: "wss://managed.example.test/ws",
        endpointProviderKind: "cloudflare_tunnel",
        managedTunnelsEnabled: true,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      });
      yield* db.insert(relayManagedEndpointAllocations).values({
        userId: "user_123",
        environmentId: "env-link-test",
        hostname: "managed.example.test",
        tunnelId: "active-tunnel",
        tunnelName: "active-tunnel-name",
        dnsRecordId: null,
        readyAt: "2026-01-01T00:00:00.000Z",
        origin: { localHttpHost: "127.0.0.1", localHttpPort: 3773 },
        generation: 1,
        tunnelReleasedAt: null,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      });
      const linker = yield* EnvironmentLinker.EnvironmentLinker;
      const links = yield* EnvironmentLinks.EnvironmentLinks;
      const refused = yield* linker
        .link({ userId: "user_123", request: (yield* makeRequest()).request })
        .pipe(Effect.flip);
      expect(refused).toMatchObject({
        _tag: "EnvironmentLinkProofInvalid",
        reason: "environment_key_mismatch",
      });
      expect(testEnv.deletedTunnels).toEqual([]);
      expect(
        (yield* links.getForUser({ userId: "user_123", environmentId: "env-link-test" }))
          ?.environmentPublicKey,
      ).toBe("another-environment-key");

      yield* db
        .update(relayEnvironmentLinks)
        .set({ environmentPublicKey: environmentKeyPair.publicKey.trim() })
        .where(
          and(
            eq(relayEnvironmentLinks.userId, "user_123"),
            eq(relayEnvironmentLinks.environmentId, "env-link-test"),
          ),
        );
      yield* linker.link({ userId: "user_123", request: (yield* makeRequest()).request });
      expect(testEnv.deletedTunnels).toEqual(["active-tunnel"]);
      const updated = yield* links.getForUser({
        userId: "user_123",
        environmentId: "env-link-test",
      });
      expect(updated?.endpoint.httpBaseUrl).toBe("https://env.example.test/");
    }).pipe(Effect.provide(testEnv.layer));
  });

  it.effect.each([{ managedTunnelsEnabled: true }, { managedTunnelsEnabled: false }])(
    "finishes a failed unlink teardown before a new link: %o",
    ({ managedTunnelsEnabled }) => {
      let tornDown = false;
      const testEnv = layerTest({
        initialTunnels: [{ id: "left-behind-tunnel", name: "left-behind" }],
        shouldFailDelete: (tunnelId) => tunnelId === "left-behind-tunnel" && !tornDown,
      });
      return Effect.gen(function* () {
        const db = yield* RelayDb.RelayDb;
        yield* db.insert(relayManagedEndpointAllocations).values({
          userId: "user_123",
          environmentId: "env-link-test",
          hostname: "managed.example.test",
          tunnelId: "left-behind-tunnel",
          tunnelName: "left-behind",
          dnsRecordId: null,
          readyAt: null,
          origin: null,
          generation: 1,
          tunnelReleasedAt: null,
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        });
        const linker = yield* EnvironmentLinker.EnvironmentLinker;
        const link = Effect.gen(function* () {
          const { request } = yield* makeRequest({ managedTunnelsEnabled });
          return yield* linker.link({ userId: "user_123", request });
        });
        expect((yield* link.pipe(Effect.flip))._tag).toBe("ManagedEndpointDeprovisioningFailed");
        expect(testEnv.deleteAttempts).toEqual(["left-behind-tunnel"]);
        expect(testEnv.deletedTunnels).toEqual([]);
        expect(yield* db.select().from(relayEnvironmentLinks)).toEqual([]);

        tornDown = true;
        const linked = yield* link;
        expect(testEnv.deleteAttempts).toEqual(["left-behind-tunnel", "left-behind-tunnel"]);
        expect(testEnv.deletedTunnels).toEqual(["left-behind-tunnel"]);
        expect(yield* db.select().from(relayEnvironmentLinks)).toHaveLength(1);
        expect(linked.endpointRuntime !== null).toBe(managedTunnelsEnabled);
      }).pipe(Effect.provide(testEnv.layer));
    },
  );

  it.effect("relinks a revoked host while its old connector is still up", () => {
    const testEnv = layerTest({
      initialTunnels: [{ id: "left-behind-tunnel", name: "left-behind" }],
      connectedTunnelId: "left-behind-tunnel",
    });
    return Effect.gen(function* () {
      const db = yield* RelayDb.RelayDb;
      yield* db.insert(relayManagedEndpointAllocations).values({
        userId: "user_123",
        environmentId: "env-link-test",
        hostname: "managed.example.test",
        tunnelId: "left-behind-tunnel",
        tunnelName: "left-behind",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      });
      const linker = yield* EnvironmentLinker.EnvironmentLinker;
      const { request } = yield* makeRequest();
      yield* linker.link({ userId: "user_123", request });
      expect(testEnv.disconnectedTunnels).toEqual(["left-behind-tunnel"]);
      expect(testEnv.deletedTunnels).toEqual(["left-behind-tunnel"]);
      expect(yield* db.select().from(relayEnvironmentLinks)).toHaveLength(1);
    }).pipe(Effect.provide(testEnv.layer));
  });

  it.effect("rejects replayed JWT ids", () =>
    Effect.gen(function* () {
      const { request } = yield* makeRequest();
      const linker = yield* EnvironmentLinker.EnvironmentLinker;
      yield* linker.link({ userId: "user_123", request });
      const result = yield* Effect.result(linker.link({ userId: "user_123", request }));
      expect(Result.isFailure(result)).toBe(true);
      if (Result.isFailure(result)) {
        expect(isEnvironmentLinkProofInvalid(result.failure)).toBe(true);
        if (isEnvironmentLinkProofInvalid(result.failure)) {
          expect(result.failure).toMatchObject({
            userId: "user_123",
            environmentId: "env-link-test",
            reason: "replayed_nonce",
            stage: "consume_proof_nonce",
          });
        }
      }
    }).pipe(Effect.provide(layerTest().layer)),
  );
});
