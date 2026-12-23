import * as NodeCryptoLayer from "@effect/platform-node/NodeCrypto";
import {
  approveDeviceCode,
  COCODE_CLI_OAUTH_CLIENT_ID,
  denyDeviceCode,
  DEVICE_CODE_TTL_MS,
  issueDeviceCode,
  issueLoopbackCode,
  type ApprovedSession,
  type LoginCodeRecord,
} from "@cocode/shared/auth";
import { describe, expect, it } from "@effect/vitest";
import { eq } from "drizzle-orm";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import * as AgentActivityPublisher from "../agentActivity/AgentActivityPublisher.ts";
import * as AgentActivityRows from "../agentActivity/AgentActivityRows.ts";
import * as ApnsClient from "../agentActivity/ApnsClient.ts";
import * as ApnsDeliveries from "../agentActivity/ApnsDeliveries.ts";
import * as ApnsDeliveryQueue from "../agentActivity/ApnsDeliveryQueue.ts";
import * as ApnsProviderTokens from "../agentActivity/ApnsProviderTokens.ts";
import * as DeliveryAttempts from "../agentActivity/DeliveryAttempts.ts";
import * as Devices from "../agentActivity/Devices.ts";
import * as FcmAssertionSigner from "../agentActivity/FcmAssertionSigner.ts";
import * as FcmClient from "../agentActivity/FcmClient.ts";
import * as FcmDeliveries from "../agentActivity/FcmDeliveries.ts";
import * as FcmDeliveryQueueSender from "../agentActivity/FcmDeliveryQueueSender.ts";
import * as LiveActivities from "../agentActivity/LiveActivities.ts";
import * as RelayConfiguration from "../Config.ts";
import { runRelayMaintenanceCron } from "../cron.ts";
import * as RelayDb from "../db.ts";
import * as EnvironmentCredentials from "../environments/EnvironmentCredentials.ts";
import * as EnvironmentLinker from "../environments/EnvironmentLinker.ts";
import * as EnvironmentLinks from "../environments/EnvironmentLinks.ts";
import * as HostRequests from "../environments/HostRequests.ts";
import * as ManagedEndpointAllocations from "../environments/ManagedEndpointAllocations.ts";
import * as ManagedEndpointConnectorTokens from "../environments/ManagedEndpointConnectorTokens.ts";
import * as ManagedEndpointProvider from "../environments/ManagedEndpointProvider.ts";
import * as ManagedEndpointReaper from "../environments/ManagedEndpointReaper.ts";
import * as ManagedTunnelLimits from "../environments/ManagedTunnelLimits.ts";
import * as McpClientSnapshots from "../mcpClients/McpClientSnapshots.ts";
import * as PgliteRelayDb from "../persistence/pgliteRelayDb.testkit.ts";
import { relayCliLoginCodes, relayEnvironmentCredentials } from "../persistence/schema.ts";
import * as WebCrypto from "../WebCrypto.ts";
import * as CliLogin from "./CliLogin.ts";
import * as CloudMintSigner from "./CloudMintSigner.ts";
import * as DpopProofs from "./DpopProofs.ts";
import * as RelayTokens from "./RelayTokens.ts";

const configLayer = RelayConfiguration.layer({
  relayIssuer: "https://relay.example.test",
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
});

const services = Layer.merge(configLayer, PgliteRelayDb.layerMigrated);

const SAMPLE_SESSION: ApprovedSession = {
  userId: "11111111-1111-4111-8111-111111111111",
  accessToken: "secret-access-token-value",
  refreshToken: "secret-refresh-token-value",
  expiresIn: 3600,
};

async function pkceChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  let binary = "";
  for (const byte of new Uint8Array(digest)) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

function sendCliRequest<E, R>(
  httpEffect: Effect.Effect<
    HttpServerResponse.HttpServerResponse,
    E,
    HttpServerRequest.HttpServerRequest | R
  >,
  route: string,
  form: Record<string, string>,
) {
  return httpEffect.pipe(
    Effect.provideService(
      HttpServerRequest.HttpServerRequest,
      HttpServerRequest.fromWeb(post(route, form)),
    ),
    Effect.flatMap((response) =>
      Effect.promise(async () => ({
        status: response.status,
        json: await HttpServerResponse.toWeb(response).json(),
      })),
    ),
  );
}

function insertRecord(record: LoginCodeRecord, expiresAtOverride?: string) {
  return Effect.gen(function* () {
    const db = yield* RelayDb.RelayDb;
    yield* db.insert(relayCliLoginCodes).values({
      codeHash: record.codeHash,
      kind: record.kind,
      userCode: record.userCode,
      codeChallenge: record.codeChallenge,
      status: record.status,
      userId: record.userId,
      accessToken: record.accessToken,
      refreshToken: record.refreshToken,
      expiresIn: record.expiresIn,
      expiresAtEpochMs: expiresAtOverride ?? String(record.expiresAtEpochMs),
      pollIntervalSeconds: record.pollIntervalSeconds,
      nextPollAtEpochMs:
        record.nextPollAtEpochMs === null ? null : String(record.nextPollAtEpochMs),
    });
  });
}

function makeInMemoryCloudflareClients() {
  const tunnels = new Map<string, { readonly id: string; readonly name: string }>();
  const configurations = new Map<
    string,
    { readonly ingress: ReadonlyArray<{ readonly hostname?: string; readonly service: string }> }
  >();
  const dnsRecords = new Map<string, { readonly id: string; readonly name: string }>();
  let nextId = 1;
  return Layer.mergeAll(
    ManagedEndpointProvider.layerTunnelClient({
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
          const created = { id: `tunnel-${nextId++}`, name: request.name };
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
        Effect.sync(() => {
          tunnels.delete(tunnelId);
          configurations.delete(tunnelId);
        }),
      disconnect: () => Effect.die("unexpected tunnel disconnect"),
    }),
    ManagedEndpointProvider.layerDnsClient({
      listRecords: (hostname) =>
        Effect.sync(() => [...dnsRecords.values()].filter((record) => record.name === hostname)),
      createRecord: (request) =>
        Effect.sync(() => {
          const record = { id: `dns-${nextId++}`, name: request.name };
          dnsRecords.set(record.id, record);
          return { id: record.id };
        }),
      updateRecord: (dnsRecordId, request) =>
        Effect.sync(() => {
          dnsRecords.set(dnsRecordId, { id: dnsRecordId, name: request.name });
        }),
      deleteRecord: (dnsRecordId) =>
        Effect.sync(() => {
          dnsRecords.delete(dnsRecordId);
        }),
    }),
  );
}

function makeCronSiblings(options?: { readonly failDpop?: boolean }) {
  const apnsQueue: Array<unknown> = [];
  const fcmQueue: Array<unknown> = [];
  const dpopLayer = options?.failDpop
    ? Layer.effect(
        DpopProofs.DpopProofReplay,
        Effect.map(DpopProofs.DpopProofReplay, (dpop) => ({
          ...dpop,
          pruneExpired: Effect.die(new Error("simulated sibling sweep failure")),
        })),
      ).pipe(Layer.provide(DpopProofs.layer))
    : DpopProofs.layer;

  const baseLayers = Layer.mergeAll(
    configLayer,
    NodeCryptoLayer.layer,
    FetchHttpClient.layer,
    Layer.succeed(WebCrypto.WebCrypto, { subtle: globalThis.crypto.subtle }),
    makeInMemoryCloudflareClients(),
    Layer.succeed(ApnsDeliveryQueue.ApnsDeliveryQueueSender, {
      send: (job) =>
        Effect.sync(() => {
          apnsQueue.push(job);
        }),
    }),
    Layer.succeed(FcmDeliveryQueueSender.FcmDeliveryQueueSender, {
      send: (job) =>
        Effect.sync(() => {
          fcmQueue.push(job);
        }),
    }),
    Layer.succeed(HostRequests.HostRequestRateLimiter, {
      allowCreate: () => Effect.succeed(true),
    }),
  );

  const storageLayers = Layer.mergeAll(
    dpopLayer,
    AgentActivityRows.layer,
    DeliveryAttempts.layer,
    Devices.layer,
    EnvironmentLinks.layer,
    EnvironmentCredentials.layer,
    LiveActivities.layer,
    ManagedEndpointAllocations.layer,
    ManagedEndpointConnectorTokens.layer,
    ManagedTunnelLimits.layer,
    RelayTokens.layer.pipe(Layer.provide(CloudMintSigner.layer)),
  ).pipe(Layer.provideMerge(baseLayers));

  const managedProviderLayer = ManagedEndpointProvider.layer.pipe(
    Layer.provideMerge(storageLayers),
  );
  const environmentLinkerLayer = EnvironmentLinker.layer.pipe(
    Layer.provideMerge(managedProviderLayer),
  );
  const apnsDeliveriesLayer = ApnsDeliveries.layer.pipe(
    Layer.provide(ApnsClient.layer.pipe(Layer.provide(ApnsProviderTokens.layer))),
    Layer.provide(ApnsDeliveryQueue.layer),
    Layer.provideMerge(storageLayers),
  );
  const fcmDeliveriesLayer = FcmDeliveries.layer.pipe(
    Layer.provide(FcmClient.layer.pipe(Layer.provide(FcmAssertionSigner.layer))),
    Layer.provideMerge(storageLayers),
  );

  return Layer.mergeAll(
    storageLayers,
    McpClientSnapshots.layer.pipe(Layer.provide(storageLayers)),
    HostRequests.layer.pipe(
      Layer.provide(
        Layer.mergeAll(HostRequests.layerStore, HostRequests.layerSupabaseAccountAddresses),
      ),
      Layer.provide(environmentLinkerLayer),
    ),
    ManagedEndpointReaper.layer.pipe(Layer.provide(managedProviderLayer)),
    AgentActivityPublisher.layer.pipe(
      Layer.provide(Layer.merge(apnsDeliveriesLayer, fcmDeliveriesLayer)),
    ),
  );
}

const decodeGrant = Schema.decodeUnknownEffect(
  Schema.Struct({
    device_code: Schema.String,
    user_code: Schema.String,
    verification_uri: Schema.String,
    verification_uri_complete: Schema.String,
    expires_in: Schema.Number,
  }),
);

const post = (route: string, form: Record<string, string>) =>
  new Request(`https://relay.example.test${route}`, {
    method: "POST",
    body: new URLSearchParams(form),
  });

describe("CLI device sign-in routes", () => {
  it.effect("start a device sign-in and report it pending on the first poll", () =>
    Effect.gen(function* () {
      const app = yield* Effect.acquireRelease(
        Effect.sync(() =>
          HttpRouter.toWebHandler(
            CliLogin.layer(services).pipe(Layer.provide(HttpServer.layerServices)),
            { disableLogger: true },
          ),
        ),
        (app) => Effect.promise(() => app.dispose()),
      );

      const started = yield* Effect.promise(() =>
        app.handler(post("/cli/device", { client_id: COCODE_CLI_OAUTH_CLIENT_ID })),
      );
      expect(started.status).toBe(200);
      const grant = yield* decodeGrant(yield* Effect.promise(() => started.json()));
      expect(grant.verification_uri).toBe("https://code.example.test/device");
      expect(grant.verification_uri_complete).toBe(
        `https://code.example.test/device?code=${grant.user_code}`,
      );

      const polled = yield* Effect.promise(() =>
        app.handler(
          post("/cli/oauth/token", {
            client_id: COCODE_CLI_OAUTH_CLIENT_ID,
            grant_type: "urn:ietf:params:oauth:grant-type:device_code",
            device_code: grant.device_code,
          }),
        ),
      );
      expect(polled.status).toBe(400);
      expect(yield* Effect.promise(() => polled.json())).toEqual({
        error: "authorization_pending",
      });
    }),
  );

  it.effect(
    "[control:cli-login-cron-expiry] prunes expired, consumed, malformed, and overflow codes during cron even when a sibling sweep fails while keeping live denied codes",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(1_700_000_000_000);
        const startMs = yield* Clock.currentTimeMillis;

        // Approved device code that will expire unpolled.
        const expiringDevice = yield* Effect.promise(() => issueDeviceCode(startMs));
        const approvedExpiring = approveDeviceCode(expiringDevice.record, SAMPLE_SESSION, startMs);
        expect(typeof approvedExpiring).not.toBe("string");
        if (typeof approvedExpiring === "string") return;

        // Exact-cutoff code expiring right at startMs + DEVICE_CODE_TTL_MS.
        const cutoffDevice = yield* Effect.promise(() => issueDeviceCode(startMs));
        const approvedCutoff = approveDeviceCode(cutoffDevice.record, SAMPLE_SESSION, startMs);
        if (typeof approvedCutoff === "string") return;

        // Consumed row whose expiry is still in the future.
        const consumedDevice = yield* Effect.promise(() => issueDeviceCode(startMs + 60_000));
        const consumedRow: LoginCodeRecord = {
          ...consumedDevice.record,
          status: "consumed",
          accessToken: null,
          refreshToken: null,
        };

        // Malformed text, JS-unsafe integer (> MAX_SAFE_INTEGER), and 32-digit bigint-overflow rows.
        const malformedDevice = yield* Effect.promise(() => issueDeviceCode(startMs));
        const approvedMalformed = approveDeviceCode(
          malformedDevice.record,
          SAMPLE_SESSION,
          startMs,
        );
        if (typeof approvedMalformed === "string") return;

        const unsafeSafeIntDevice = yield* Effect.promise(() => issueDeviceCode(startMs));
        const approvedUnsafeSafeInt = approveDeviceCode(
          unsafeSafeIntDevice.record,
          SAMPLE_SESSION,
          startMs,
        );
        if (typeof approvedUnsafeSafeInt === "string") return;

        const overflowDevice = yield* Effect.promise(() => issueDeviceCode(startMs));
        const approvedOverflow = approveDeviceCode(overflowDevice.record, SAMPLE_SESSION, startMs);
        if (typeof approvedOverflow === "string") return;

        // Live unexpired denied row and live unexpired approved row that must stay.
        const liveDeniedIssue = yield* Effect.promise(() => issueDeviceCode(startMs + 60_000));
        const liveDenied = denyDeviceCode(liveDeniedIssue.record, startMs + 60_000);
        if (liveDenied === "expired") return;

        const liveApprovedIssue = yield* Effect.promise(() => issueDeviceCode(startMs + 60_000));
        const liveApproved = approveDeviceCode(
          liveApprovedIssue.record,
          { ...SAMPLE_SESSION, accessToken: "live-access", refreshToken: "live-refresh" },
          startMs + 60_000,
        );
        if (typeof liveApproved === "string") return;

        yield* insertRecord(approvedExpiring, String(startMs + DEVICE_CODE_TTL_MS - 1));
        yield* insertRecord(approvedCutoff, String(startMs + DEVICE_CODE_TTL_MS));
        yield* insertRecord(consumedRow);
        yield* insertRecord(approvedMalformed, "not-an-epoch");
        yield* insertRecord(approvedUnsafeSafeInt, String(Number.MAX_SAFE_INTEGER + 1));
        yield* insertRecord(approvedOverflow, "9".repeat(32));
        yield* insertRecord(liveDenied);
        yield* insertRecord(liveApproved);

        // Advance past expiry without polling, then run the real cron with a failing sibling sweep.
        yield* TestClock.setTime(startMs + DEVICE_CODE_TTL_MS);
        yield* runRelayMaintenanceCron().pipe(Effect.provide(makeCronSiblings({ failDpop: true })));

        const db = yield* RelayDb.RelayDb;
        const remaining = yield* db.select().from(relayCliLoginCodes);
        expect(remaining.map((row) => row.codeHash).sort()).toEqual(
          [liveDenied.codeHash, liveApproved.codeHash].sort(),
        );
        expect(
          remaining.some(
            (row) =>
              row.accessToken === SAMPLE_SESSION.accessToken ||
              row.refreshToken === SAMPLE_SESSION.refreshToken,
          ),
        ).toBe(false);

        // Verify the surviving unexpired denied code still reports access_denied through HTTP.
        const httpEffect = yield* HttpRouter.toHttpEffect(
          CliLogin.layer(Layer.merge(configLayer, Layer.succeed(RelayDb.RelayDb, db))).pipe(
            Layer.provide(HttpServer.layerServices),
          ),
        );
        const deniedPoll = yield* sendCliRequest(httpEffect, "/cli/oauth/token", {
          client_id: COCODE_CLI_OAUTH_CLIENT_ID,
          grant_type: "urn:ietf:params:oauth:grant-type:device_code",
          device_code: liveDeniedIssue.deviceCode,
        });
        expect(deniedPoll.status).toBe(400);
        expect(deniedPoll.json).toEqual({ error: "access_denied" });

        // Inject a transient DB failure on one cron tick, then verify the next tick clears the row.
        yield* TestClock.setTime(startMs + 60_000 + DEVICE_CODE_TTL_MS);
        yield* db.$client`CREATE FUNCTION reject_cli_login_delete() RETURNS trigger LANGUAGE plpgsql AS
        'BEGIN RAISE EXCEPTION ''transient delete failure''; END'`;
        yield* db.$client`CREATE TRIGGER reject_cli_login_delete BEFORE DELETE ON relay_cli_login_codes
        FOR EACH STATEMENT EXECUTE FUNCTION reject_cli_login_delete()`;
        yield* runRelayMaintenanceCron().pipe(Effect.provide(makeCronSiblings()));
        expect((yield* db.select().from(relayCliLoginCodes)).length).toBe(2);

        yield* db.$client`DROP TRIGGER reject_cli_login_delete ON relay_cli_login_codes`;
        yield* runRelayMaintenanceCron().pipe(Effect.provide(makeCronSiblings()));
        expect(yield* db.select().from(relayCliLoginCodes)).toEqual([]);
      }).pipe(Effect.scoped, Effect.provide(PgliteRelayDb.layerMigrated)),
  );

  it.effect("prunes other expired state when one cron prune fails", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(1_700_000_000_000);
      const db = yield* RelayDb.RelayDb;
      yield* db.insert(relayEnvironmentCredentials).values({
        credentialId: "old-revoked",
        environmentId: "env-1",
        environmentPublicKey: "key-1",
        credentialHash: "hash",
        revokedAt: "2023-01-01T00:00:00.000Z",
        createdAt: "2023-01-01T00:00:00.000Z",
        updatedAt: "2023-01-01T00:00:00.000Z",
      });
      yield* db.$client`CREATE FUNCTION reject_dpop_delete() RETURNS trigger LANGUAGE plpgsql AS
        'BEGIN RAISE EXCEPTION ''delete failure''; END'`;
      yield* db.$client`CREATE TRIGGER reject_dpop_delete BEFORE DELETE ON relay_dpop_proofs
        FOR EACH STATEMENT EXECUTE FUNCTION reject_dpop_delete()`;

      yield* runRelayMaintenanceCron().pipe(Effect.provide(makeCronSiblings()));
      expect(yield* db.select().from(relayEnvironmentCredentials)).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(PgliteRelayDb.layerMigrated)),
  );

  it.effect(
    "[control:cli-login-loopback-expiry] clears loopback tokens immediately on expired exchange while preserving live codes after a wrong verifier",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(1_700_000_000_000);
        const now = yield* Clock.currentTimeMillis;
        const db = yield* RelayDb.RelayDb;
        const verifier = "valid-pkce-verifier-string";
        const challenge = yield* Effect.promise(() => pkceChallenge(verifier));

        const live = yield* Effect.promise(() =>
          issueLoopbackCode({ nowEpochMs: now, codeChallenge: challenge, session: SAMPLE_SESSION }),
        );
        const expiring = yield* Effect.promise(() =>
          issueLoopbackCode({
            nowEpochMs: now,
            codeChallenge: challenge,
            session: {
              ...SAMPLE_SESSION,
              accessToken: "expiring-loopback-access",
              refreshToken: "expiring-loopback-refresh",
            },
          }),
        );
        yield* insertRecord(live.record);
        yield* insertRecord(expiring.record);

        const httpEffect = yield* HttpRouter.toHttpEffect(
          CliLogin.layer(Layer.merge(configLayer, Layer.succeed(RelayDb.RelayDb, db))).pipe(
            Layer.provide(HttpServer.layerServices),
          ),
        );

        // Wrong verifier on a live code returns invalid_grant and leaves tokens available.
        const wrongRes = yield* sendCliRequest(httpEffect, "/cli/oauth/token", {
          client_id: COCODE_CLI_OAUTH_CLIENT_ID,
          grant_type: "authorization_code",
          code: live.code,
          code_verifier: "wrong-verifier",
        });
        expect(wrongRes.status).toBe(400);
        const okRes = yield* sendCliRequest(httpEffect, "/cli/oauth/token", {
          client_id: COCODE_CLI_OAUTH_CLIENT_ID,
          grant_type: "authorization_code",
          code: live.code,
          code_verifier: verifier,
        });
        expect(okRes.status).toBe(200);

        // Advance past expiry and exchange the second code before cron runs.
        yield* TestClock.setTime(now + DEVICE_CODE_TTL_MS);
        const expiredRes = yield* sendCliRequest(httpEffect, "/cli/oauth/token", {
          client_id: COCODE_CLI_OAUTH_CLIENT_ID,
          grant_type: "authorization_code",
          code: expiring.code,
          code_verifier: verifier,
        });
        expect(expiredRes.status).toBe(400);
        expect(expiredRes.json).toEqual({ error: "invalid_grant" });

        const rows = yield* db
          .select()
          .from(relayCliLoginCodes)
          .where(eq(relayCliLoginCodes.codeHash, expiring.record.codeHash));
        expect(rows[0]?.status).toBe("consumed");
        expect(rows[0]?.accessToken).toBeNull();
        expect(rows[0]?.refreshToken).toBeNull();
      }).pipe(Effect.scoped, Effect.provide(PgliteRelayDb.layerMigrated)),
  );

  it.effect(
    "[control:cli-login-cas-race] grants at most one concurrent loopback redemption and never resurrects a cron-deleted row",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(1_700_000_000_000);
        const now = yield* Clock.currentTimeMillis;
        const db = yield* RelayDb.RelayDb;
        const verifier = "race-pkce-verifier-string";
        const challenge = yield* Effect.promise(() => pkceChallenge(verifier));
        const issued = yield* Effect.promise(() =>
          issueLoopbackCode({ nowEpochMs: now, codeChallenge: challenge, session: SAMPLE_SESSION }),
        );
        yield* insertRecord(issued.record);

        const httpEffect = yield* HttpRouter.toHttpEffect(
          CliLogin.layer(Layer.merge(configLayer, Layer.succeed(RelayDb.RelayDb, db))).pipe(
            Layer.provide(HttpServer.layerServices),
          ),
        );

        const [first, second] = yield* Effect.all(
          [
            sendCliRequest(httpEffect, "/cli/oauth/token", {
              client_id: COCODE_CLI_OAUTH_CLIENT_ID,
              grant_type: "authorization_code",
              code: issued.code,
              code_verifier: verifier,
            }),
            sendCliRequest(httpEffect, "/cli/oauth/token", {
              client_id: COCODE_CLI_OAUTH_CLIENT_ID,
              grant_type: "authorization_code",
              code: issued.code,
              code_verifier: verifier,
            }),
          ],
          { concurrency: "unbounded" },
        );
        expect([first.status, second.status].sort((a, b) => a - b)).toEqual([200, 400]);

        // Cron removes the consumed row; a later exchange sees no row and never resurrects it.
        const pruned = yield* CliLogin.pruneExpiredCliLoginCodes();
        expect(pruned).toBe(1);
        const afterPrune = yield* sendCliRequest(httpEffect, "/cli/oauth/token", {
          client_id: COCODE_CLI_OAUTH_CLIENT_ID,
          grant_type: "authorization_code",
          code: issued.code,
          code_verifier: verifier,
        });
        expect(afterPrune.status).toBe(400);
        expect(yield* db.select().from(relayCliLoginCodes)).toEqual([]);
      }).pipe(Effect.scoped, Effect.provide(PgliteRelayDb.layerMigrated)),
  );
});
