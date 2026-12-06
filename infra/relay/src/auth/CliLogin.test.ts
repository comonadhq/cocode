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
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import * as AgentActivityPublisher from "../agentActivity/AgentActivityPublisher.ts";
import * as AgentActivityRows from "../agentActivity/AgentActivityRows.ts";
import * as DeliveryAttempts from "../agentActivity/DeliveryAttempts.ts";
import * as RelayConfiguration from "../Config.ts";
import { runRelayMaintenanceCron } from "../cron.ts";
import * as RelayDb from "../db.ts";
import * as HostRequests from "../environments/HostRequests.ts";
import * as ManagedEndpointReaper from "../environments/ManagedEndpointReaper.ts";
import * as McpClientSnapshots from "../mcpClients/McpClientSnapshots.ts";
import * as PgliteRelayDb from "../persistence/pgliteRelayDb.testkit.ts";
import { relayCliLoginCodes } from "../persistence/schema.ts";
import * as CliLogin from "./CliLogin.ts";
import * as DpopProofs from "./DpopProofs.ts";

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

const EMPTY_SWEEP_RESULT: ManagedEndpointReaper.ManagedEndpointSweepResult = {
  mode: "off",
  legacyMode: "off",
  listRequests: 0,
  scanned: 0,
  attempted: 0,
  deleted: 0,
  wouldDelete: 0,
  wouldDeleteLegacy: 0,
  deletedLegacy: 0,
  skippedLegacy: 0,
  legacyOver7Days: 0,
  legacyOver30Days: 0,
  legacyOver90Days: 0,
  skippedOrphan: 0,
  skippedReplaced: 0,
  skippedUnrecorded: 0,
  totalDown: 0,
  totalInactive: 0,
  failed: 0,
  truncated: false,
};

function makeCronSiblings(options?: { readonly failDpop?: boolean }) {
  return Layer.mergeAll(
    Layer.mock(DpopProofs.DpopProofReplay, {
      pruneExpired: options?.failDpop
        ? Effect.die(new Error("simulated sibling sweep failure"))
        : Effect.void,
    }),
    Layer.mock(AgentActivityRows.AgentActivityRows, {
      pruneTerminal: () => Effect.void,
    }),
    Layer.mock(DeliveryAttempts.DeliveryAttempts, {
      pruneExpired: Effect.succeed(0),
    }),
    Layer.mock(McpClientSnapshots.McpClientSnapshots, {
      prune: Effect.succeed(0),
    }),
    Layer.mock(HostRequests.HostRequests, {
      pruneExpired: Effect.succeed(0),
    }),
    Layer.mock(ManagedEndpointReaper.ManagedEndpointReaper, {
      sweep: Effect.succeed(EMPTY_SWEEP_RESULT),
    }),
    Layer.mock(AgentActivityPublisher.AgentActivityPublisher, {
      endIdleLiveActivities: Effect.void,
    }),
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
        const failingDb = {
          ...db,
          delete: () => {
            throw new Error("transient delete failure");
          },
        } as unknown as RelayDb.RelayDb["Service"];
        yield* runRelayMaintenanceCron().pipe(
          Effect.provide(
            Layer.merge(makeCronSiblings(), Layer.succeed(RelayDb.RelayDb, failingDb)),
          ),
        );
        expect((yield* db.select().from(relayCliLoginCodes)).length).toBe(2);

        yield* runRelayMaintenanceCron().pipe(Effect.provide(makeCronSiblings()));
        expect(yield* db.select().from(relayCliLoginCodes)).toEqual([]);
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
