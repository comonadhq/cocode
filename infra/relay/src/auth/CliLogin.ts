import { and, eq, sql } from "drizzle-orm";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Headers from "effect/http/Headers";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as UrlParams from "effect/http/UrlParams";
import {
  approveDeviceCode,
  COCODE_CLI_OAUTH_CLIENT_ID,
  denyDeviceCode,
  DEVICE_CODE_TTL_MS,
  DEVICE_POLL_INTERVAL_SECONDS,
  deviceVerificationUrls,
  formatUserCode,
  issueDeviceCode,
  issueLoopbackCode,
  normalizeUserCode,
  pollDeviceCode,
  redeemLoopbackCode,
  sha256Hex,
  type LoginCodeRecord,
} from "@cocode/shared/auth";

import * as RelayConfiguration from "../Config.ts";
import * as RelayDb from "../db.ts";
import { relayCliLoginCodes } from "../persistence/schema.ts";
import { verifyRelayClientBearerToken } from "../http/Api.ts";

type LoginRow = typeof relayCliLoginCodes.$inferSelect;

const SAFE_EPOCH_MS_PATTERN = /^[0-9]{1,16}$/u;
const MAX_SAFE_EPOCH_MS = String(Number.MAX_SAFE_INTEGER);

function epoch(value: string | null): number | null {
  if (value === null || !SAFE_EPOCH_MS_PATTERN.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

function toRecord(row: LoginRow): LoginCodeRecord {
  return {
    codeHash: row.codeHash,
    kind: row.kind === "loopback" ? "loopback" : "device",
    userCode: row.userCode,
    codeChallenge: row.codeChallenge,
    status:
      row.status === "approved" || row.status === "denied" || row.status === "consumed"
        ? row.status
        : "pending",
    userId: row.userId,
    accessToken: row.accessToken,
    refreshToken: row.refreshToken,
    expiresIn: row.expiresIn,
    expiresAtEpochMs: epoch(row.expiresAtEpochMs) ?? 0,
    pollIntervalSeconds: row.pollIntervalSeconds,
    nextPollAtEpochMs: epoch(row.nextPollAtEpochMs),
  };
}

function toRow(record: LoginCodeRecord): LoginRow {
  return {
    codeHash: record.codeHash,
    kind: record.kind,
    userCode: record.userCode,
    codeChallenge: record.codeChallenge,
    status: record.status,
    userId: record.userId,
    accessToken: record.accessToken,
    refreshToken: record.refreshToken,
    expiresIn: record.expiresIn,
    expiresAtEpochMs: String(record.expiresAtEpochMs),
    pollIntervalSeconds: record.pollIntervalSeconds,
    nextPollAtEpochMs: record.nextPollAtEpochMs === null ? null : String(record.nextPollAtEpochMs),
  };
}

const oauthError = (error: string, status = 400) =>
  HttpServerResponse.jsonUnsafe({ error }, { status });

const tokenResponse = (accessToken: string, refreshToken: string, expiresIn: number) =>
  HttpServerResponse.jsonUnsafe({
    access_token: accessToken,
    refresh_token: refreshToken,
    expires_in: expiresIn,
    token_type: "bearer",
  });

function bearerToken(request: HttpServerRequest.HttpServerRequest): string | null {
  const header = Option.getOrUndefined(Headers.get(request.headers, "authorization"));
  if (header === undefined) return null;
  const match = /^Bearer\s+(\S+)$/iu.exec(header);
  return match?.[1] ?? null;
}

function formValue(params: UrlParams.UrlParams, key: string): string | null {
  return Option.getOrUndefined(UrlParams.getFirst(params, key)) ?? null;
}

function readForm(request: HttpServerRequest.HttpServerRequest) {
  return request.urlParamsBody.pipe(Effect.orElseSucceed(() => null));
}

const saveRecord = Effect.fn("CliLogin.saveRecord")(function* (record: LoginCodeRecord) {
  const db = yield* RelayDb.RelayDb;
  const row = toRow(record);
  yield* db
    .insert(relayCliLoginCodes)
    .values(row)
    .onConflictDoUpdate({
      target: relayCliLoginCodes.codeHash,
      set: {
        kind: row.kind,
        userCode: row.userCode,
        codeChallenge: row.codeChallenge,
        status: row.status,
        userId: row.userId,
        accessToken: row.accessToken,
        refreshToken: row.refreshToken,
        expiresIn: row.expiresIn,
        expiresAtEpochMs: row.expiresAtEpochMs,
        pollIntervalSeconds: row.pollIntervalSeconds,
        nextPollAtEpochMs: row.nextPollAtEpochMs,
      },
    });
});

const transitionFrom = Effect.fn("CliLogin.transitionFrom")(function* (
  expectedStatus: LoginCodeRecord["status"],
  next: LoginCodeRecord,
  options?: { readonly requireUnexpired?: boolean },
) {
  const db = yield* RelayDb.RelayDb;
  const row = toRow(next);
  if (options?.requireUnexpired === true) {
    const cutoff = String(Math.floor(yield* Clock.currentTimeMillis));
    // Lock the row first in a materialized CTE so lock-wait time counts toward expiry via clock_timestamp().
    const updated = yield* db.execute(sql`
      WITH locked AS MATERIALIZED (
        SELECT code_hash, expires_at_epoch_ms
        FROM ${relayCliLoginCodes}
        WHERE code_hash = ${row.codeHash}
          AND status = ${expectedStatus}
        FOR UPDATE
      )
      UPDATE ${relayCliLoginCodes} AS target
      SET
        kind = ${row.kind},
        user_code = ${row.userCode},
        code_challenge = ${row.codeChallenge},
        status = ${row.status},
        user_id = ${row.userId},
        access_token = ${row.accessToken},
        refresh_token = ${row.refreshToken},
        expires_in = ${row.expiresIn},
        expires_at_epoch_ms = ${row.expiresAtEpochMs},
        poll_interval_seconds = ${row.pollIntervalSeconds},
        next_poll_at_epoch_ms = ${row.nextPollAtEpochMs}
      FROM locked
      WHERE target.code_hash = locked.code_hash
        AND target.status = ${expectedStatus}
        AND CASE
          WHEN locked.expires_at_epoch_ms ~ '^[0-9]{1,16}$' THEN
            (locked.expires_at_epoch_ms)::bigint <= (${MAX_SAFE_EPOCH_MS})::bigint
            AND (locked.expires_at_epoch_ms)::bigint > (
              (${cutoff})::bigint + GREATEST(
                0::bigint,
                floor(extract(epoch FROM (clock_timestamp() - statement_timestamp())) * 1000)::bigint
              )
            )
          ELSE false
        END
      RETURNING target.code_hash
    `);
    return updated.rows.length > 0;
  }
  const updated = yield* db
    .update(relayCliLoginCodes)
    .set({
      kind: row.kind,
      userCode: row.userCode,
      codeChallenge: row.codeChallenge,
      status: row.status,
      userId: row.userId,
      accessToken: row.accessToken,
      refreshToken: row.refreshToken,
      expiresIn: row.expiresIn,
      expiresAtEpochMs: row.expiresAtEpochMs,
      pollIntervalSeconds: row.pollIntervalSeconds,
      nextPollAtEpochMs: row.nextPollAtEpochMs,
    })
    .where(
      and(
        eq(relayCliLoginCodes.codeHash, row.codeHash),
        eq(relayCliLoginCodes.status, expectedStatus),
      ),
    )
    .returning({ codeHash: relayCliLoginCodes.codeHash });
  return updated.length > 0;
});

/** Delete consumed, expired, or malformed CLI login codes while keeping unexpired denied rows. */
export const pruneExpiredCliLoginCodes = Effect.fn("CliLogin.pruneExpiredCliLoginCodes")(
  function* () {
    const db = yield* RelayDb.RelayDb;
    const nowEpochMs = yield* Clock.currentTimeMillis;
    const cutoff = String(Math.floor(nowEpochMs));
    const deleted = yield* db
      .delete(relayCliLoginCodes)
      .where(
        sql`${relayCliLoginCodes.status} = 'consumed' OR CASE WHEN ${relayCliLoginCodes.expiresAtEpochMs} ~ '^[0-9]{1,16}$' THEN (${relayCliLoginCodes.expiresAtEpochMs})::bigint > (${MAX_SAFE_EPOCH_MS})::bigint OR (${relayCliLoginCodes.expiresAtEpochMs})::bigint <= (${cutoff})::bigint ELSE true END`,
      )
      .returning({ codeHash: relayCliLoginCodes.codeHash });
    return deleted.length;
  },
);

const loadByHash = Effect.fn("CliLogin.loadByHash")(function* (codeHash: string) {
  const db = yield* RelayDb.RelayDb;
  const rows = yield* db
    .select()
    .from(relayCliLoginCodes)
    .where(eq(relayCliLoginCodes.codeHash, codeHash))
    .limit(1);
  const row = rows[0];
  return row ? toRecord(row) : null;
});

const loadByUserCode = Effect.fn("CliLogin.loadByUserCode")(function* (userCode: string) {
  const db = yield* RelayDb.RelayDb;
  const compact = normalizeUserCode(userCode);
  const formatted = compact.length >= 8 ? formatUserCode(compact) : userCode.trim().toUpperCase();
  const rows = yield* db
    .select()
    .from(relayCliLoginCodes)
    .where(eq(relayCliLoginCodes.userCode, formatted));
  const pending = rows
    .map(toRecord)
    .filter((record) => record.kind === "device" && record.status !== "consumed")
    .sort((left, right) => right.expiresAtEpochMs - left.expiresAtEpochMs);
  return pending[0] ?? null;
});

function clientIdAccepted(value: string | null): boolean {
  return value === null || value.length === 0 || value === COCODE_CLI_OAUTH_CLIENT_ID;
}

function sessionFromBody(body: {
  readonly access_token?: unknown;
  readonly refresh_token?: unknown;
  readonly expires_in?: unknown;
  readonly userId: string;
}) {
  if (typeof body.access_token !== "string" || typeof body.refresh_token !== "string") return null;
  const expiresIn =
    typeof body.expires_in === "number" && body.expires_in > 0 && body.expires_in <= 86_400
      ? Math.floor(body.expires_in)
      : 3600;
  return {
    userId: body.userId,
    accessToken: body.access_token,
    refreshToken: body.refresh_token,
    expiresIn,
  };
}

const issueDevice = Effect.fn("relay.cli_login.issue_device")(function* () {
  const config = yield* RelayConfiguration.RelayConfiguration;
  const request = yield* HttpServerRequest.HttpServerRequest;
  const params = yield* readForm(request);
  if (params === null || !clientIdAccepted(formValue(params, "client_id"))) {
    return oauthError("invalid_request");
  }
  const now = yield* Clock.currentTimeMillis;
  const issued = yield* Effect.promise(() => issueDeviceCode(now));
  yield* saveRecord(issued.record).pipe(Effect.mapError(() => "persist" as const));
  const urls = deviceVerificationUrls(config.hostedAppUrl, issued.userCode);
  return HttpServerResponse.jsonUnsafe({
    device_code: issued.deviceCode,
    user_code: issued.userCode,
    verification_uri: urls.verificationUri,
    verification_uri_complete: urls.verificationUriComplete,
    expires_in: Math.floor(DEVICE_CODE_TTL_MS / 1000),
    interval: DEVICE_POLL_INTERVAL_SECONDS,
  });
});

const exchange = Effect.fn("relay.cli_login.exchange")(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const params = yield* readForm(request);
  if (params === null || !clientIdAccepted(formValue(params, "client_id"))) {
    return oauthError("invalid_request");
  }
  const grant = formValue(params, "grant_type");
  if (grant === "urn:ietf:params:oauth:grant-type:device_code") {
    const deviceCode = formValue(params, "device_code");
    if (!deviceCode) return oauthError("invalid_request");
    const codeHash = yield* Effect.promise(() => sha256Hex(deviceCode));
    for (let attempt = 0; attempt < 2; attempt++) {
      const now = yield* Clock.currentTimeMillis;
      const record = yield* loadByHash(codeHash);
      if (!record) return oauthError("expired_token");
      const polled = pollDeviceCode(record, now);
      if (
        !(yield* transitionFrom(record.status, polled.record, {
          requireUnexpired: polled.error === null,
        }))
      ) {
        continue;
      }
      if (polled.error !== null) return oauthError(polled.error);
      if ((yield* Clock.currentTimeMillis) >= record.expiresAtEpochMs) {
        return oauthError("expired_token");
      }
      return tokenResponse(polled.accessToken, polled.refreshToken, polled.expiresIn);
    }
    return oauthError("slow_down");
  }
  if (grant === "authorization_code") {
    const code = formValue(params, "code");
    const verifier = formValue(params, "code_verifier");
    if (!code || !verifier) return oauthError("invalid_request");
    const codeHash = yield* Effect.promise(() => sha256Hex(code));
    for (let attempt = 0; attempt < 2; attempt++) {
      const now = yield* Clock.currentTimeMillis;
      const record = yield* loadByHash(codeHash);
      if (!record) return oauthError("invalid_grant");
      const redeemed = yield* Effect.promise(() => redeemLoopbackCode(record, verifier, now));
      if (!redeemed.ok) {
        if (redeemed.record.status === "consumed" && record.status !== "consumed") {
          yield* transitionFrom(record.status, redeemed.record);
        }
        return oauthError("invalid_grant");
      }
      if (!(yield* transitionFrom(record.status, redeemed.record, { requireUnexpired: true }))) {
        continue;
      }
      if ((yield* Clock.currentTimeMillis) >= record.expiresAtEpochMs) {
        return oauthError("invalid_grant");
      }
      return tokenResponse(redeemed.accessToken, redeemed.refreshToken, redeemed.expiresIn);
    }
    return oauthError("invalid_grant");
  }
  return oauthError("unsupported_grant_type");
});

const authorizeLoopback = Effect.fn("relay.cli_login.authorize")(function* () {
  const config = yield* RelayConfiguration.RelayConfiguration;
  const request = yield* HttpServerRequest.HttpServerRequest;
  const token = bearerToken(request);
  if (!token) return oauthError("invalid_request", 401);
  const verified = yield* verifyRelayClientBearerToken(config, token).pipe(
    Effect.mapError(() => "unauthorized" as const),
  );
  const body: unknown = yield* request.json.pipe(Effect.orElseSucceed(() => null));
  if (typeof body !== "object" || body === null) return oauthError("invalid_request");
  const payload = body as {
    readonly code_challenge?: unknown;
    readonly access_token?: unknown;
    readonly refresh_token?: unknown;
    readonly expires_in?: unknown;
  };
  if (payload.access_token !== token || typeof payload.code_challenge !== "string") {
    return oauthError("invalid_request");
  }
  const session = sessionFromBody({ ...payload, userId: verified.sub });
  if (!session) return oauthError("invalid_request");
  const now = yield* Clock.currentTimeMillis;
  const issued = yield* Effect.promise(() =>
    issueLoopbackCode({
      nowEpochMs: now,
      codeChallenge: payload.code_challenge as string,
      session,
    }),
  );
  yield* saveRecord(issued.record);
  return HttpServerResponse.jsonUnsafe({ code: issued.code });
});

const approveDevice = Effect.fn("relay.cli_login.approve")(function* () {
  const config = yield* RelayConfiguration.RelayConfiguration;
  const request = yield* HttpServerRequest.HttpServerRequest;
  const token = bearerToken(request);
  if (!token) return oauthError("invalid_request", 401);
  const verified = yield* verifyRelayClientBearerToken(config, token).pipe(
    Effect.mapError(() => "unauthorized" as const),
  );
  const body: unknown = yield* request.json.pipe(Effect.orElseSucceed(() => null));
  if (typeof body !== "object" || body === null) return oauthError("invalid_request");
  const payload = body as {
    readonly user_code?: unknown;
    readonly access_token?: unknown;
    readonly refresh_token?: unknown;
    readonly expires_in?: unknown;
    readonly deny?: unknown;
  };
  if (typeof payload.user_code !== "string" || payload.access_token !== token) {
    return oauthError("invalid_request");
  }
  if (payload.deny === true) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const now = yield* Clock.currentTimeMillis;
      const record = yield* loadByUserCode(payload.user_code);
      if (!record) return oauthError("expired_token");
      if (now >= record.expiresAtEpochMs) return oauthError("expired_token");
      if (record.status === "denied") return HttpServerResponse.jsonUnsafe({ ok: true });
      if (record.status !== "pending") return oauthError("invalid_request");
      const denied = denyDeviceCode(record, now);
      if (denied === "expired") return oauthError("expired_token");
      if (yield* transitionFrom(record.status, denied, { requireUnexpired: true })) {
        if ((yield* Clock.currentTimeMillis) >= record.expiresAtEpochMs) {
          return oauthError("expired_token");
        }
        return HttpServerResponse.jsonUnsafe({ ok: true });
      }
    }
    return oauthError("slow_down");
  }
  const session = sessionFromBody({ ...payload, userId: verified.sub });
  if (!session) return oauthError("invalid_request");
  for (let attempt = 0; attempt < 2; attempt++) {
    const now = yield* Clock.currentTimeMillis;
    const record = yield* loadByUserCode(payload.user_code);
    if (!record) return oauthError("expired_token");
    const approved = approveDeviceCode(record, session, now);
    if (approved === "expired") return oauthError("expired_token");
    if (approved === "not_pending") {
      return record.status === "approved"
        ? HttpServerResponse.jsonUnsafe({ ok: true })
        : oauthError("invalid_request");
    }
    if (yield* transitionFrom(record.status, approved, { requireUnexpired: true })) {
      if ((yield* Clock.currentTimeMillis) >= record.expiresAtEpochMs) {
        yield* transitionFrom("approved", {
          ...approved,
          status: "consumed",
          userId: null,
          accessToken: null,
          refreshToken: null,
          expiresIn: null,
        });
        return oauthError("expired_token");
      }
      return HttpServerResponse.jsonUnsafe({ ok: true });
    }
  }
  return oauthError("slow_down");
});

const handled = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.catch((error) =>
      error === "unauthorized"
        ? Effect.succeed(oauthError("invalid_token", 401))
        : Effect.succeed(oauthError("server_error", 500)),
    ),
  );

const routes = Layer.mergeAll(
  HttpRouter.add("POST", "/cli/device", handled(issueDevice())),
  HttpRouter.add("POST", "/cli/oauth/token", handled(exchange())),
  HttpRouter.add("POST", "/cli/oauth/authorize", handled(authorizeLoopback())),
  HttpRouter.add("POST", "/cli/device/approve", handled(approveDevice())),
);

/** Route handlers read services from the request, so `Layer.provide` cannot supply them. */
export const layer = <E, R>(
  services: Layer.Layer<RelayConfiguration.RelayConfiguration | RelayDb.RelayDb, E, R>,
) => routes.pipe(HttpRouter.provideRequest(services));
