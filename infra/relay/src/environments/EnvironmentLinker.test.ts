// @effect-diagnostics-next-line nodeBuiltinImport:off -- Effect's Crypto has no generateKeyPairSync or sign.
import * as NodeCrypto from "node:crypto";
import * as NodeCryptoLayer from "@effect/platform-node/NodeCrypto";
import type {
  RelayEnvironmentLinkProofPayload,
  RelayEnvironmentLinkRequest,
} from "@cocode/contracts/relay";
import { RELAY_LINK_PROOF_TYP } from "@cocode/shared/relayJwt";
import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import * as CloudMintSigner from "../auth/CloudMintSigner.ts";
import * as DpopProofs from "../auth/DpopProofs.ts";
import * as RelayTokens from "../auth/RelayTokens.ts";
import * as EnvironmentCredentials from "./EnvironmentCredentials.ts";
import * as EnvironmentLinks from "./EnvironmentLinks.ts";
import * as RelayConfiguration from "../Config.ts";
import * as EnvironmentLinker from "./EnvironmentLinker.ts";
import * as ManagedEndpointProvider from "./ManagedEndpointProvider.ts";
import * as RelayDb from "../db.ts";
import * as PgliteRelayDb from "../persistence/pgliteRelayDb.testkit.ts";
import { relayEnvironmentCredentials, relayEnvironmentLinks } from "../persistence/schema.ts";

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
  managedEndpointBaseDomain: undefined,
  managedEndpointNamespace: undefined,
});
const isEnvironmentLinkProofInvalid = Schema.is(EnvironmentLinker.EnvironmentLinkProofInvalid);

function signTestJwt(payload: object, typ: string, privateKey: string): string {
  const header = Buffer.from(JSON.stringify({ alg: "EdDSA", typ })).toString("base64url");
  const encodedPayload = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const signingInput = `${header}.${encodedPayload}`;
  return `${signingInput}.${NodeCrypto.sign(null, Buffer.from(signingInput), privateKey).toString("base64url")}`;
}

const makeRequest = Effect.gen(function* () {
  const now = yield* DateTime.now;
  const expiresAt = DateTime.add(now, { minutes: 5 });
  const relayTokens = yield* RelayTokens.RelayTokens;
  const challenge = yield* relayTokens.issueLinkChallenge({
    userId: "user_123",
    request: {
      notificationsEnabled: true,
      liveActivitiesEnabled: true,
      managedTunnelsEnabled: true,
    },
    jti: "challenge-jti",
    issuedAtEpochSeconds: Math.floor(now.epochMilliseconds / 1_000),
    expiresAtEpochSeconds: Math.floor(expiresAt.epochMilliseconds / 1_000),
  });
  const payload = {
    iss: "cocode-env:env-link-test",
    aud: "https://relay.example.test",
    sub: "env-link-test",
    jti: "link-proof-jti",
    iat: Math.floor(now.epochMilliseconds / 1_000),
    exp: Math.floor(expiresAt.epochMilliseconds / 1_000),
    challenge,
    environmentId: "env-link-test" as RelayEnvironmentLinkProofPayload["environmentId"],
    descriptor: {
      environmentId: "env-link-test" as RelayEnvironmentLinkProofPayload["environmentId"],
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
      managedTunnelsEnabled: false,
    } satisfies RelayEnvironmentLinkRequest,
    payload,
  };
});

function layerTest(input?: {
  readonly persistence?: "database";
  readonly upsert?: EnvironmentLinks.EnvironmentLinks["Service"]["upsert"];
  readonly getForUser?: EnvironmentLinks.EnvironmentLinks["Service"]["getForUser"];
  readonly prepareDeprovision?: ManagedEndpointProvider.ManagedEndpointProvider["Service"]["prepareDeprovision"];
  readonly consume?: DpopProofs.DpopProofReplay["Service"]["consume"];
  readonly deprovision?: ManagedEndpointProvider.ManagedEndpointProvider["Service"]["deprovision"];
}) {
  return EnvironmentLinker.layer.pipe(
    Layer.provideMerge(RelayTokens.layer.pipe(Layer.provide(CloudMintSigner.layer))),
    Layer.provideMerge(
      Layer.mergeAll(
        RelayConfiguration.layer(config),
        Layer.succeed(DpopProofs.DpopProofReplay, {
          verifyAndConsume: () => Effect.die("unexpected DPoP proof verification"),
          consume: input?.consume ?? (() => Effect.succeed(true)),
          pruneExpired: Effect.void,
        }),
        input?.persistence === "database"
          ? EnvironmentLinks.layer
          : Layer.succeed(EnvironmentLinks.EnvironmentLinks, {
              upsert: input?.upsert ?? (() => Effect.void),
              listDeliveryUsersForEnvironment: () => Effect.succeed([]),
              listForUser: () => Effect.succeed([]),
              getForUser: input?.getForUser ?? (() => Effect.succeed(null)),
              findActiveManagedForEnvironment: () => Effect.succeed([]),
              updateLiveActivityPreference: () =>
                Effect.die("unexpected Live Activity preference update"),
              setHoldWebhooksWhileOffline: () => Effect.void,
              revokeForUser: () => Effect.succeed(false),
            }),
        input?.persistence === "database"
          ? EnvironmentCredentials.layer
          : Layer.succeed(EnvironmentCredentials.EnvironmentCredentials, {
              create: () => Effect.succeed("t3env_credential_secret"),
              authenticate: () => Effect.succeedNone,
              authenticateBound: () => Effect.succeed({ kind: "not-authorized" }),
              revokeForEnvironmentPublicKey: () => Effect.succeed(false),
            }),
        Layer.succeed(ManagedEndpointProvider.ManagedEndpointProvider, {
          reconcileOrigin: () => Effect.succeed("ready"),
          prepareDeprovision: input?.prepareDeprovision ?? (() => Effect.succeed(null)),
          deprovision: input?.deprovision ?? (() => Effect.succeed(true)),
          release: () => Effect.succeed(true),
          provision: () =>
            Effect.succeed({
              endpoint: {
                httpBaseUrl: "https://managed.example.test/",
                wsBaseUrl: "wss://managed.example.test/ws",
                providerKind: "cloudflare_tunnel",
              },
              runtime: { providerKind: "cloudflare_tunnel", connectorToken: "connector-token" },
            }),
        }),
      ),
    ),
    Layer.provideMerge(PgliteRelayDb.layerMigrated),
    Layer.provide(NodeCryptoLayer.layer),
  );
}

describe("EnvironmentLinker", () => {
  it.effect(
    "rolls back the account link when its credential cannot commit [control:sc-binding-atomic]",
    () =>
      Effect.gen(function* () {
        const db = yield* RelayDb.RelayDb;
        const { request } = yield* makeRequest;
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
        const linked = yield* linker.link({ userId: "user_123", request });
        const credentials = yield* EnvironmentCredentials.EnvironmentCredentials;
        const binding = yield* credentials.authenticateBound(linked.environmentCredential);
        expect(binding.kind).toBe("bound");
        if (binding.kind !== "bound") throw new Error("Expected a committed account credential.");
        expect(binding.principal.accountId).toBe("user_123");
        expect(yield* db.select().from(relayEnvironmentLinks)).toHaveLength(1);
        expect(yield* db.select().from(relayEnvironmentCredentials)).toHaveLength(1);
      }).pipe(Effect.provide(layerTest({ persistence: "database" }))),
  );

  it.effect("uses verified JWT claims when linking an environment", () => {
    let persistedEnvironmentId: string | null = null;
    return Effect.gen(function* () {
      const { request, payload } = yield* makeRequest;
      const linker = yield* EnvironmentLinker.EnvironmentLinker;
      const result = yield* linker.link({ userId: "user_123", request });
      expect(result.environmentId).toBe(payload.environmentId);
      expect(result.environmentCredential).toBe("t3env_credential_secret");
      expect(persistedEnvironmentId).toBe(payload.environmentId);
    }).pipe(
      Effect.provide(
        layerTest({
          upsert: (input) =>
            Effect.sync(() => {
              persistedEnvironmentId = input.proof.environmentId;
            }),
        }),
      ),
    );
  });

  it.effect("links a publish-only environment with a non-secure nominal endpoint", () => {
    let persistedEndpoint: string | null = null;
    let deprovisionedEnvironmentId: string | null = null;
    return Effect.gen(function* () {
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
      const payload = {
        iss: "cocode-env:env-link-test",
        aud: "https://relay.example.test",
        sub: "env-link-test",
        jti: "publish-only-proof-jti",
        iat: Math.floor(now.epochMilliseconds / 1_000),
        exp: Math.floor(expiresAt.epochMilliseconds / 1_000),
        challenge,
        environmentId: "env-link-test" as RelayEnvironmentLinkProofPayload["environmentId"],
        descriptor: {
          environmentId: "env-link-test" as RelayEnvironmentLinkProofPayload["environmentId"],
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
      const result = yield* linker.link({ userId: "user_123", request });
      expect(result.environmentCredential).toBe("t3env_credential_secret");
      expect(result.endpointRuntime).toBeNull();
      expect(persistedEndpoint).toBe("http://127.0.0.1:3773/");
      expect(deprovisionedEnvironmentId).toBe("env-link-test");
    }).pipe(
      Effect.provide(
        layerTest({
          upsert: (input) =>
            Effect.sync(() => {
              persistedEndpoint = input.endpoint.httpBaseUrl;
            }),
          deprovision: (input) =>
            Effect.sync(() => {
              deprovisionedEnvironmentId = input.environmentId;
              return true;
            }),
        }),
      ),
    );
  });

  it.effect("rejects a tampered compact proof before persistence", () => {
    let persisted = false;
    return Effect.gen(function* () {
      const { request } = yield* makeRequest;
      const segments = request.proof.split(".");
      const signature = segments[2]!;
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
      expect(persisted).toBe(false);
    }).pipe(
      Effect.provide(
        layerTest({
          upsert: () =>
            Effect.sync(() => {
              persisted = true;
            }),
        }),
      ),
    );
  });

  it.effect("refuses to move an active link to a different environment key", () => {
    const touched: Array<string> = [];
    const activeLink = (environmentPublicKey: string) => ({
      environmentId: "env-link-test" as RelayEnvironmentLinkProofPayload["environmentId"],
      label: "Link Test Environment",
      endpoint: {
        httpBaseUrl: "https://managed.example.test/",
        wsBaseUrl: "wss://managed.example.test/ws",
        providerKind: "cloudflare_tunnel" as const,
      },
      environmentPublicKey,
      linkedAt: "2026-01-01T00:00:00.000Z",
    });
    let linkedKey = "another-environment-key";
    return Effect.gen(function* () {
      const linker = yield* EnvironmentLinker.EnvironmentLinker;
      const refused = yield* linker
        .link({ userId: "user_123", request: (yield* makeRequest).request })
        .pipe(Effect.flip);
      expect(refused).toMatchObject({
        _tag: "EnvironmentLinkProofInvalid",
        reason: "environment_key_mismatch",
      });
      expect(touched).toEqual([]);

      linkedKey = environmentKeyPair.publicKey.trim();
      yield* linker.link({ userId: "user_123", request: (yield* makeRequest).request });
      expect(touched).toEqual(["deprovision", "upsert"]);
    }).pipe(
      Effect.provide(
        layerTest({
          getForUser: () => Effect.succeed(activeLink(linkedKey)),
          upsert: () => Effect.sync(() => void touched.push("upsert")),
          deprovision: () => Effect.sync(() => touched.push("deprovision") > 0),
        }),
      ),
    );
  });

  it.effect.each([{ managedTunnelsEnabled: true }, { managedTunnelsEnabled: false }])(
    "finishes a failed unlink teardown before a new link: %o",
    ({ managedTunnelsEnabled }) => {
      const touched: Array<string> = [];
      let tornDown = false;
      return Effect.gen(function* () {
        const linker = yield* EnvironmentLinker.EnvironmentLinker;
        const link = Effect.gen(function* () {
          const { request } = yield* makeRequest;
          return yield* linker.link({
            userId: "user_123",
            request: { ...request, managedTunnelsEnabled },
          });
        });
        expect((yield* link.pipe(Effect.flip))._tag).toBe("ManagedEndpointDeprovisioningFailed");
        expect(touched).toEqual(["deprovision"]);

        tornDown = true;
        yield* link;
        expect(touched).toEqual(["deprovision", "deprovision", "upsert"]);
      }).pipe(
        Effect.provide(
          layerTest({
            prepareDeprovision: () =>
              Effect.succeed({
                userId: "user_123",
                environmentId: "env-link-test",
                hostname: "managed.example.test",
                tunnelId: "left-behind-tunnel",
                tunnelName: "left-behind",
                dnsRecordId: null,
                readyAt: null,
                origin: null,
                updatedAt: "2026-01-01T00:00:00.000Z",
                generation: 1,
                tunnelReleasedAt: null,
              }),
            deprovision: () => Effect.sync(() => touched.push("deprovision") > 0 && tornDown),
            upsert: () => Effect.sync(() => void touched.push("upsert")),
          }),
        ),
      );
    },
  );

  it.effect("rejects replayed JWT ids", () =>
    Effect.gen(function* () {
      const { request } = yield* makeRequest;
      const linker = yield* EnvironmentLinker.EnvironmentLinker;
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
    }).pipe(Effect.provide(layerTest({ consume: () => Effect.succeed(false) }))),
  );
});
