import * as Drizzle from "@alchemy.run/drizzle/Postgres";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { RelayListMcpClientsResponse } from "@cocode/contracts/relay";
import { RELAY_MCP_CLIENTS_PUBLISH_TYP, signRelayJwt } from "@cocode/shared/relayJwt";
import { describe, expect, it } from "@effect/vitest";
import { asc } from "drizzle-orm";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";
import { exportPKCS8, exportSPKI, generateKeyPair } from "jose";

import * as DpopProofs from "../auth/DpopProofs.ts";
import * as RelayConfiguration from "../Config.ts";
import * as RelayDb from "../db.ts";
import * as PgliteRelayDb from "../persistence/pgliteRelayDb.testkit.ts";
import { relayEnvironmentLinks, relayMcpClientSnapshots } from "../persistence/schema.ts";
import * as McpClientSnapshots from "./McpClientSnapshots.ts";

const RELAY_ISSUER = "https://relay.example.test";
const ENVIRONMENT_ID = "environment-1";
const NOW = "2026-10-31T12:00:00.000Z";
const nowEpochSeconds = DateTime.makeUnsafe(NOW).epochMilliseconds / 1_000;

const claudeCode = {
  sessionId: "session-claude",
  label: "Claude Code",
  credential: "oauth",
  access: "approval-required",
  redirectHost: "localhost",
  issuedAt: "2026-10-01T00:00:00.000Z",
  expiresAt: "2026-12-30T00:00:00.000Z",
  lastUsedAt: "2026-10-31T11:00:00.000Z",
};

const expiredToken = {
  sessionId: "session-ci",
  label: "CI",
  credential: "personal-access-token",
  access: "read-only",
  redirectHost: null,
  issuedAt: "2026-09-01T00:00:00.000Z",
  expiresAt: "2026-10-01T00:00:00.000Z",
  lastUsedAt: null,
};

const snapshotsLayer = McpClientSnapshots.layer.pipe(
  Layer.provide(DpopProofs.layer),
  Layer.provide(
    RelayConfiguration.layer({
      relayIssuer: RELAY_ISSUER,
      apns: null,
      supabaseIssuer: "https://supabase.example.test/auth/v1",
      supabaseJwksUrl: "https://supabase.example.test/auth/v1/.well-known/jwks.json",
      allowedUserIds: new Set(),
      hostedAppUrl: "https://code.example.test",
      apnsDeliveryJobSigningSecret: Redacted.make("unused"),
      cloudMintPrivateKey: Redacted.make("unused"),
      cloudMintPublicKey: "unused",
      managedEndpointBaseDomain: undefined,
      managedEndpointNamespace: undefined,
      managedEndpointConnectorTokenKey: Redacted.make("unused"),
    }),
  ),
);

const layer = snapshotsLayer.pipe(
  Layer.provideMerge(PgliteRelayDb.layerMigrated),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const makeKeys = Effect.promise(async () => {
  const pair = await generateKeyPair("EdDSA", { extractable: true });
  return {
    privateKey: await exportPKCS8(pair.privateKey),
    publicKey: await exportSPKI(pair.publicKey),
  };
});

const signSnapshot = (input: {
  readonly privateKey: string;
  readonly jti: string;
  readonly generatedAt: string;
  readonly clients: ReadonlyArray<object>;
  readonly environmentId?: string;
  readonly issuedAt?: number;
}) => {
  const issuedAt = input.issuedAt ?? nowEpochSeconds;
  return signRelayJwt({
    privateKey: input.privateKey,
    typ: RELAY_MCP_CLIENTS_PUBLISH_TYP,
    payload: {
      iss: `cocode-env:${ENVIRONMENT_ID}`,
      aud: RELAY_ISSUER,
      sub: ENVIRONMENT_ID,
      jti: input.jti,
      iat: issuedAt,
      exp: issuedAt + 300,
      environmentId: input.environmentId ?? ENVIRONMENT_ID,
      snapshot: { generatedAt: input.generatedAt, clients: input.clients },
    },
  });
};

const publish = Effect.fn("test.publish")(function* (
  environmentPublicKey: string,
  proof: Parameters<typeof signSnapshot>[0],
) {
  const snapshots = yield* McpClientSnapshots.McpClientSnapshots;
  yield* snapshots.publish({
    environmentId: ENVIRONMENT_ID,
    environmentPublicKey,
    proof: yield* signSnapshot(proof),
  });
});

const link = Effect.fn("test.link")(function* (input: {
  readonly userId: string;
  readonly environmentId?: string;
  readonly environmentPublicKey: string;
  readonly revokedAt?: string;
}) {
  const db = yield* RelayDb.RelayDb;
  yield* db.insert(relayEnvironmentLinks).values({
    userId: input.userId,
    environmentId: input.environmentId ?? ENVIRONMENT_ID,
    environmentPublicKey: input.environmentPublicKey,
    endpointHttpBaseUrl: "https://environment.example.test",
    endpointWsBaseUrl: "wss://environment.example.test",
    endpointProviderKind: "cloudflare_tunnel",
    revokedAt: input.revokedAt ?? null,
    createdAt: NOW,
    updatedAt: NOW,
  });
});

const encodeList = Schema.encodeEffect(Schema.toCodecJson(RelayListMcpClientsResponse));
const listFor = Effect.fn("test.listFor")(function* (userId: string) {
  const snapshots = yield* McpClientSnapshots.McpClientSnapshots;
  const environments = yield* snapshots.listForUser({ userId });
  return yield* encodeList({ environments });
});

const atNow = TestClock.setTime(DateTime.makeUnsafe(NOW).epochMilliseconds);

type Snapshots = McpClientSnapshots.McpClientSnapshots["Service"];

describe("McpClientSnapshots", () => {
  it.effect("lists a snapshot only to users whose live link holds the publishing key", () =>
    Effect.gen(function* () {
      yield* atNow;
      const keys = yield* makeKeys;
      yield* link({ userId: "user-linked", environmentPublicKey: keys.publicKey });
      yield* link({
        userId: "user-unlinked",
        environmentPublicKey: keys.publicKey,
        revokedAt: NOW,
      });
      yield* link({ userId: "user-rekeyed", environmentPublicKey: "another-key" });
      yield* publish(keys.publicKey, {
        privateKey: keys.privateKey,
        jti: "publish-1",
        generatedAt: NOW,
        clients: [claudeCode],
      });

      expect(yield* listFor("user-linked")).toEqual({
        environments: [{ environmentId: ENVIRONMENT_ID, receivedAt: NOW, clients: [claudeCode] }],
      });
      expect(yield* listFor("user-unlinked")).toEqual({ environments: [] });
      expect(yield* listFor("user-rekeyed")).toEqual({ environments: [] });
    }).pipe(Effect.provide(layer)),
  );

  it.effect("drops clients past their expiry from the list", () =>
    Effect.gen(function* () {
      yield* atNow;
      const keys = yield* makeKeys;
      yield* link({ userId: "user-linked", environmentPublicKey: keys.publicKey });
      yield* publish(keys.publicKey, {
        privateKey: keys.privateKey,
        jti: "publish-1",
        generatedAt: NOW,
        clients: [claudeCode, expiredToken],
      });

      expect(yield* listFor("user-linked")).toEqual({
        environments: [{ environmentId: ENVIRONMENT_ID, receivedAt: NOW, clients: [claudeCode] }],
      });
    }).pipe(Effect.provide(layer)),
  );

  it.effect(
    "stores the decoded snapshot, so a key outside the contract never reaches the row",
    () =>
      Effect.gen(function* () {
        yield* atNow;
        const keys = yield* makeKeys;
        yield* publish(keys.publicKey, {
          privateKey: keys.privateKey,
          jti: "publish-1",
          generatedAt: "2026-10-31T11:59:00.000Z",
          clients: [{ ...claudeCode, token: "cocode_pat_secret" }],
        });

        const db = yield* RelayDb.RelayDb;
        expect(yield* db.select().from(relayMcpClientSnapshots)).toEqual([
          {
            environmentId: ENVIRONMENT_ID,
            environmentPublicKey: keys.publicKey,
            clients: [claudeCode],
            generatedAt: "2026-10-31T11:59:00.000Z",
            expiresAt: claudeCode.expiresAt,
            createdAt: NOW,
            updatedAt: NOW,
          },
        ]);
      }).pipe(Effect.provide(layer)),
  );

  it.effect("keeps a publish only when its snapshot is newer than the stored one", () =>
    Effect.gen(function* () {
      yield* atNow;
      const keys = yield* makeKeys;
      yield* link({ userId: "user-linked", environmentPublicKey: keys.publicKey });
      yield* publish(keys.publicKey, {
        privateKey: keys.privateKey,
        jti: "publish-new",
        generatedAt: "2026-10-31T11:59:00.000Z",
        clients: [claudeCode],
      });
      yield* TestClock.adjust("1 minute");
      yield* publish(keys.publicKey, {
        privateKey: keys.privateKey,
        jti: "publish-late",
        generatedAt: "2026-10-31T11:58:00.000Z",
        clients: [],
        issuedAt: nowEpochSeconds + 60,
      });
      expect(yield* listFor("user-linked")).toEqual({
        environments: [{ environmentId: ENVIRONMENT_ID, receivedAt: NOW, clients: [claudeCode] }],
      });

      yield* publish(keys.publicKey, {
        privateKey: keys.privateKey,
        jti: "publish-newer",
        generatedAt: "2026-10-31T12:01:00.000Z",
        clients: [],
        issuedAt: nowEpochSeconds + 60,
      });
      expect(yield* listFor("user-linked")).toEqual({
        environments: [
          { environmentId: ENVIRONMENT_ID, receivedAt: "2026-10-31T12:01:00.000Z", clients: [] },
        ],
      });
    }).pipe(Effect.provide(layer)),
  );

  it.effect("refuses a forged, foreign, malformed, expired or replayed proof", () =>
    Effect.gen(function* () {
      yield* atNow;
      const keys = yield* makeKeys;
      const forger = yield* makeKeys;
      const snapshots = yield* McpClientSnapshots.McpClientSnapshots;
      const refusal = (proof: Parameters<typeof signSnapshot>[0]) =>
        signSnapshot(proof).pipe(
          Effect.flatMap((signed) =>
            snapshots.publish({
              environmentId: ENVIRONMENT_ID,
              environmentPublicKey: keys.publicKey,
              proof: signed,
            }),
          ),
          Effect.flip,
          Effect.map((error) =>
            error._tag === "McpClientSnapshotProofInvalid" ? error.reason : error._tag,
          ),
        );
      const valid = {
        privateKey: keys.privateKey,
        generatedAt: NOW,
        clients: [claudeCode],
      };

      expect(yield* refusal({ ...valid, jti: "forged", privateKey: forger.privateKey })).toBe(
        "invalid_signature_or_payload",
      );
      expect(yield* refusal({ ...valid, jti: "foreign", environmentId: "environment-2" })).toBe(
        "invalid_signature_or_payload",
      );
      expect(
        yield* refusal({ ...valid, jti: "malformed", clients: [{ ...claudeCode, label: "" }] }),
      ).toBe("invalid_signature_or_payload");
      expect(yield* refusal({ ...valid, jti: "expired", issuedAt: nowEpochSeconds - 3_600 })).toBe(
        "expired",
      );
      yield* publish(keys.publicKey, { ...valid, jti: "replayed" });
      expect(yield* refusal({ ...valid, jti: "replayed" })).toBe("replayed_nonce");
    }).pipe(Effect.provide(layer)),
  );

  it.effect("prunes snapshots whose clients all expired or whose key no live link holds", () =>
    Effect.gen(function* () {
      yield* atNow;
      const db = yield* RelayDb.RelayDb;
      const row = (
        environmentId: string,
        clients: ReadonlyArray<object>,
        expiresAt: string | null,
      ) => ({
        environmentId,
        environmentPublicKey: "key",
        clients,
        generatedAt: NOW,
        expiresAt,
        createdAt: NOW,
        updatedAt: NOW,
      });
      for (const environmentId of ["live", "all-expired", "no-clients"]) {
        yield* link({ userId: "user-linked", environmentId, environmentPublicKey: "key" });
      }
      yield* link({
        userId: "user-linked",
        environmentId: "unlinked",
        environmentPublicKey: "key",
        revokedAt: NOW,
      });
      yield* db
        .insert(relayMcpClientSnapshots)
        .values([
          row("live", [claudeCode, expiredToken], claudeCode.expiresAt),
          row("all-expired", [expiredToken], expiredToken.expiresAt),
          row("no-clients", [], null),
          row("unlinked", [claudeCode], claudeCode.expiresAt),
          row("never-linked", [claudeCode], claudeCode.expiresAt),
        ]);

      const snapshots = yield* McpClientSnapshots.McpClientSnapshots;
      expect(yield* snapshots.prune).toBe(3);
      expect(
        yield* db
          .select({ environmentId: relayMcpClientSnapshots.environmentId })
          .from(relayMcpClientSnapshots)
          .orderBy(asc(relayMcpClientSnapshots.environmentId)),
      ).toEqual([{ environmentId: "live" }, { environmentId: "no-clients" }]);
    }).pipe(Effect.provide(layer)),
  );

  it.live.each([
    { operation: "prune", run: (snapshots: Snapshots) => snapshots.prune },
    {
      operation: "removeUnlinked",
      run: (snapshots: Snapshots) =>
        snapshots.removeUnlinked({ environmentId: ENVIRONMENT_ID, environmentPublicKey: "key" }),
    },
  ])(
    "[control:relay-nested-query-renders] $operation sends its live link subquery through the Worker's proxied database",
    ({ run }) =>
      Effect.gen(function* () {
        const db = yield* Drizzle.Postgres(
          Effect.succeed(Redacted.make("postgres://relay:relay@127.0.0.1:1/relay")),
          { client: { prepare: false } },
        );
        const error = yield* McpClientSnapshots.McpClientSnapshots.pipe(
          Effect.flatMap(run),
          Effect.provide(
            snapshotsLayer.pipe(
              Layer.provide(Layer.succeed(RelayDb.RelayDb, db)),
              Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
            ),
          ),
          Effect.flip,
        );
        expect(error.cause).toMatchObject({
          query: expect.stringContaining(
            'not exists (select 1 from "relay_environment_links" where (("relay_environment_links"."environment_id" = "relay_mcp_client_snapshots"."environment_id") and ("relay_environment_links"."environment_public_key" = "relay_mcp_client_snapshots"."environment_public_key") and (("relay_environment_links"."revoked_at" is null))))',
          ),
        });
      }),
  );
});
