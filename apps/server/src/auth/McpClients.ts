import {
  AuthOrchestrationOperateScope,
  type AuthClientMetadata,
  type AuthCreateMcpPatInput,
  type AuthCreateMcpPatResult,
  type AuthMcpClient,
  type AuthMcpClientAccess,
  MCP_CLIENT_LABEL_MAX_LENGTH,
  MCP_PAT_ACTIVE_LIMIT,
  MCP_PAT_PREFIX,
  mcpClientScopes,
} from "@cocode/contracts/auth";
import { AuthSessionId, NonNegativeInt } from "@cocode/contracts/baseSchemas";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as SqlClient from "effect/sql/SqlClient";

import * as AuthSessions from "../persistence/AuthSessions.ts";
import {
  mapSessionVerificationErrors,
  parseBearerToken,
  type ServerAuthCredentialError,
  type ServerAuthInternalError,
  ServerAuthInvalidCredentialError,
  ServerAuthMissingCredentialError,
  ServerAuthSessionCredentialValidationError,
  ServerAuthSessionRevocationError,
  ServerAuthSessionsListError,
  ServerAuthSessionTokenIssueError,
} from "./EnvironmentAuth.ts";
import * as ServerSecretStore from "./ServerSecretStore.ts";
import * as SessionStore from "./SessionStore.ts";
import * as PayloadSigner from "./PayloadSigner.ts";

const MCP_CLIENT_SESSION_TTL = Duration.days(30);
const PEER_LINK_RENEWAL_STEP = Duration.days(1);
const MCP_OAUTH_GRANT_TTL = Duration.days(90);
const MCP_OAUTH_ACCESS_TOKEN_TTL = Duration.hours(1);
const MCP_REFRESH_GRACE_PERIOD = Duration.seconds(60);
const MCP_CLIENT_LAST_USED_WRITE_INTERVAL = Duration.minutes(5);
const DEFAULT_MCP_CLIENT_LABEL = "MCP client";
const MCP_REFRESH_TOKEN_PREFIX = "cocode_rt_";
const REFRESH_SIGNING_SECRET_NAME = "mcp-refresh-signing-key";

export const mcpGrantTtl = (peerLink: boolean) =>
  peerLink ? MCP_CLIENT_SESSION_TTL : MCP_OAUTH_GRANT_TTL;

const RefreshTokenClaims = Schema.Struct({
  sid: AuthSessionId,
  gen: NonNegativeInt,
  cid: Schema.String,
  exp: Schema.Number,
});
type RefreshTokenClaims = typeof RefreshTokenClaims.Type;
const RefreshTokenPayload = Schema.StringFromBase64Url.pipe(
  Schema.decodeTo(Schema.fromJsonString(RefreshTokenClaims)),
);
const encodeRefreshTokenPayload = Schema.encodeSync(RefreshTokenPayload);
const decodeRefreshTokenPayload = Schema.decodeUnknownOption(RefreshTokenPayload);

export interface McpClientSession {
  readonly sessionId: AuthSessionId;
  readonly label: string;
  readonly access: AuthMcpClientAccess;
  readonly peerLink: boolean;
  readonly linkExpiresAt?: DateTime.Utc;
}

export interface IssuedMcpClientSession {
  readonly sessionId: AuthSessionId;
  readonly token: string;
  readonly issuedAt: DateTime.Utc;
  readonly expiresAt: DateTime.Utc;
}

export interface McpAccessToken {
  readonly sessionId: AuthSessionId;
  readonly access: AuthMcpClientAccess;
  readonly token: string;
  readonly issuedAt: DateTime.Utc;
  readonly expiresAt: DateTime.Utc;
}

interface IssuedMcpGrant extends McpAccessToken {
  readonly refreshToken: Option.Option<Redacted.Redacted<string>>;
}

interface RefreshedMcpGrant extends McpAccessToken {
  readonly refreshToken: Redacted.Redacted<string>;
}

export class McpRefreshTokenInvalidError extends Schema.TaggedError<McpRefreshTokenInvalidError>()(
  "McpRefreshTokenInvalidError",
  { reason: Schema.Literals(["malformed", "another-client", "expired", "revoked", "reused"]) },
) {
  override get message(): string {
    return `The MCP refresh token was refused: ${this.reason}.`;
  }
}

class McpPatLimitReachedError extends Schema.TaggedError<McpPatLimitReachedError>()(
  "McpPatLimitReachedError",
  { limit: Schema.Literal(MCP_PAT_ACTIVE_LIMIT) },
) {
  override get message(): string {
    return `This environment already has ${this.limit} active personal access tokens. Revoke one, then retry.`;
  }
}

export class McpClients extends Context.Service<
  McpClients,
  {
    readonly authenticate: (
      request: HttpServerRequest.HttpServerRequest,
      options?: { readonly keepLinkExpiry?: boolean },
    ) => Effect.Effect<McpClientSession, ServerAuthCredentialError | ServerAuthInternalError>;
    readonly issueGrant: (input: {
      readonly label: string;
      readonly access: AuthMcpClientAccess;
      readonly peerLink: boolean;
      readonly client: AuthClientMetadata;
      readonly redirectHost: string;
      readonly clientId: string;
    }) => Effect.Effect<IssuedMcpGrant, ServerAuthInternalError>;
    readonly refreshGrant: (input: {
      readonly refreshToken: Redacted.Redacted<string>;
      readonly clientId: string;
    }) => Effect.Effect<RefreshedMcpGrant, McpRefreshTokenInvalidError | ServerAuthInternalError>;
    readonly issueCliSession: (input: {
      readonly label: string;
    }) => Effect.Effect<IssuedMcpClientSession, ServerAuthInternalError>;
    readonly createPat: (
      input: AuthCreateMcpPatInput,
    ) => Effect.Effect<AuthCreateMcpPatResult, McpPatLimitReachedError | ServerAuthInternalError>;
    readonly revokePat: (
      sessionId: AuthSessionId,
    ) => Effect.Effect<boolean, ServerAuthInternalError>;
    readonly revokeToken: (token: string) => Effect.Effect<boolean, ServerAuthInternalError>;
    readonly list: Effect.Effect<ReadonlyArray<AuthMcpClient>, ServerAuthInternalError>;
  }
>()("cocode/auth/McpClients") {}

const toAuthMcpClient = (grant: AuthSessions.AuthMcpGrantRecord): AuthMcpClient => ({
  sessionId: grant.sessionId,
  label:
    grant.label?.trim().slice(0, MCP_CLIENT_LABEL_MAX_LENGTH).trim() || DEFAULT_MCP_CLIENT_LABEL,
  credential: grant.credential,
  access: grant.access,
  redirectHost: grant.redirectHost,
  issuedAt: grant.issuedAt,
  expiresAt: grant.expiresAt,
  lastUsedAt: grant.lastConnectedAt,
});

const runtimeModeCeiling = (access: AuthMcpClientAccess) =>
  access === "read-only" ? {} : { runtimeModeCeiling: access };

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const sessions = yield* SessionStore.SessionStore;
  const authSessions = yield* AuthSessions.AuthSessionRepository;
  const refreshSigningKey = yield* ServerSecretStore.ServerSecretStore.pipe(
    Effect.flatMap((secrets) => secrets.getOrCreateRandom(REFRESH_SIGNING_SECRET_NAME, 32)),
    Effect.orDie,
  );
  const lastUseWrites = yield* Ref.make(new Map<AuthSessionId, number>());

  const refreshSigner = yield* PayloadSigner.fromSecret(refreshSigningKey);
  const refreshClientId = (clientId: string) =>
    refreshSigner.sign(`mcp-refresh-client.${clientId}`);
  const signRefreshToken = Effect.fn("McpClients.signRefreshToken")(function* (
    claims: RefreshTokenClaims,
  ) {
    const body = encodeRefreshTokenPayload(claims);
    const signature = yield* refreshSigner.sign(`mcp-refresh-token.${body}`);
    return Redacted.make(`${MCP_REFRESH_TOKEN_PREFIX}${body}.${signature}`);
  });
  const parseRefreshToken = Effect.fn("McpClients.parseRefreshToken")(function* (token: string) {
    if (!token.startsWith(MCP_REFRESH_TOKEN_PREFIX)) return Option.none();
    const [body, signature, extra] = token.slice(MCP_REFRESH_TOKEN_PREFIX.length).split(".");
    if (!body || !signature || extra !== undefined) return Option.none();
    return (yield* refreshSigner.verify(`mcp-refresh-token.${body}`, signature))
      ? decodeRefreshTokenPayload(body)
      : Option.none();
  });

  const issue = (input: {
    readonly label: string;
    readonly access: AuthMcpClientAccess;
    readonly peerLink: boolean;
    readonly client: AuthClientMetadata;
    readonly mcpGrant: AuthSessions.AuthSessionMcpGrant;
    readonly ttl?: Duration.Duration;
    readonly tokenTtl?: Duration.Duration;
  }) => {
    const ttl = input.ttl ?? MCP_CLIENT_SESSION_TTL;
    return sessions
      .issue({
        subject: SessionStore.MCP_CLIENT_SUBJECT,
        method: "bearer-access-token",
        scopes: mcpClientScopes(input.access),
        ttl,
        ...(input.tokenTtl === undefined ? {} : { tokenTtl: input.tokenTtl }),
        ...runtimeModeCeiling(input.access),
        peerLink: input.peerLink,
        client: { ...input.client, label: input.label, deviceType: "bot" },
        mcpGrant: input.mcpGrant,
      })
      .pipe(
        Effect.map((issued) => {
          const expiresAt = DateTime.toUtc(issued.expiresAt);
          return {
            sessionId: issued.sessionId,
            token: issued.token,
            issuedAt: DateTime.subtract(expiresAt, { milliseconds: Duration.toMillis(ttl) }),
            expiresAt,
            tokenExpiresAt: issued.tokenExpiresAt,
          };
        }),
        Effect.mapError((cause) => new ServerAuthSessionTokenIssueError({ cause })),
      );
  };

  const activeGrants = DateTime.now.pipe(
    Effect.flatMap((now) =>
      authSessions.listActiveMcpGrants({ subject: SessionStore.MCP_CLIENT_SUBJECT, now }),
    ),
    Effect.mapError((cause) => new ServerAuthSessionsListError({ cause })),
  );

  const recordUse = Effect.fn("McpClients.recordUse")(function* (sessionId: AuthSessionId) {
    const now = yield* DateTime.now;
    const isRecent = (writtenAt: number) =>
      now.epochMilliseconds - writtenAt < Duration.toMillis(MCP_CLIENT_LAST_USED_WRITE_INTERVAL);
    const due = yield* Ref.modify(lastUseWrites, (written) => {
      const last = written.get(sessionId);
      if (last !== undefined && isRecent(last)) return [false, written] as const;
      const recent = new Map([...written].filter(([, writtenAt]) => isRecent(writtenAt)));
      return [true, recent.set(sessionId, now.epochMilliseconds)] as const;
    });
    if (!due) return;
    yield* authSessions
      .setLastConnectedAt({ sessionId, lastConnectedAt: now })
      .pipe(
        Effect.catch((cause) =>
          Effect.logError("Could not record an MCP client's last use.", { sessionId, cause }),
        ),
      );
  });

  const renewPeerLinkSession = Effect.fn("McpClients.renewPeerLinkSession")(function* (
    sessionId: AuthSessionId,
    expiresAt: DateTime.DateTime,
  ) {
    const now = yield* DateTime.now;
    const renewed = DateTime.add(now, { milliseconds: Duration.toMillis(MCP_CLIENT_SESSION_TTL) });
    if (DateTime.distance(expiresAt, renewed).pipe(Duration.isLessThan(PEER_LINK_RENEWAL_STEP))) {
      return DateTime.toUtc(expiresAt);
    }
    const current = yield* sessions
      .extend(sessionId, renewed, PEER_LINK_RENEWAL_STEP)
      .pipe(mapSessionVerificationErrors);
    if (Option.isNone(current)) {
      return yield* new ServerAuthInvalidCredentialError({
        diagnostic: "The peer link session ended before it could be renewed.",
      });
    }
    return current.value;
  });

  const authenticate: McpClients["Service"]["authenticate"] = Effect.fn("McpClients.authenticate")(
    function* (request, options) {
      const token = parseBearerToken(request);
      if (token === null) return yield* new ServerAuthMissingCredentialError({});
      const session = yield* sessions
        .verify(token.startsWith(MCP_PAT_PREFIX) ? token.slice(MCP_PAT_PREFIX.length) : token)
        .pipe(mapSessionVerificationErrors);
      if (
        session.subject !== SessionStore.MCP_CLIENT_SUBJECT ||
        session.method !== "bearer-access-token"
      ) {
        return yield* new ServerAuthInvalidCredentialError({
          diagnostic: "Only MCP client sessions are accepted here.",
        });
      }
      yield* recordUse(session.sessionId);
      const client = {
        sessionId: session.sessionId,
        label: session.client.label ?? DEFAULT_MCP_CLIENT_LABEL,
        access: session.scopes.includes(AuthOrchestrationOperateScope)
          ? (session.runtimeModeCeiling ?? "approval-required")
          : "read-only",
        peerLink: session.peerLink === true,
      } satisfies McpClientSession;
      if (session.peerLink !== true || session.expiresAt === undefined) return client;
      return {
        ...client,
        linkExpiresAt:
          options?.keepLinkExpiry === true
            ? DateTime.toUtc(session.expiresAt)
            : yield* renewPeerLinkSession(session.sessionId, session.expiresAt),
      } satisfies McpClientSession;
    },
  );

  const issueGrant: McpClients["Service"]["issueGrant"] = Effect.fn("McpClients.issueGrant")(
    function* ({ redirectHost, clientId, ...input }) {
      const refreshable = !input.peerLink;
      const issued = yield* issue({
        ...input,
        ttl: mcpGrantTtl(input.peerLink),
        ...(refreshable ? { tokenTtl: MCP_OAUTH_ACCESS_TOKEN_TTL } : {}),
        mcpGrant: {
          credential: input.peerLink ? "peer-link" : "oauth",
          access: input.access,
          redirectHost,
          refreshable,
        },
      });
      return {
        sessionId: issued.sessionId,
        access: input.access,
        token: issued.token,
        issuedAt: issued.issuedAt,
        expiresAt: issued.tokenExpiresAt,
        refreshToken: refreshable
          ? Option.some(
              yield* signRefreshToken({
                sid: issued.sessionId,
                gen: 0,
                cid: yield* refreshClientId(clientId),
                exp: issued.expiresAt.epochMilliseconds,
              }),
            )
          : Option.none(),
      } satisfies IssuedMcpGrant;
    },
  );

  const refreshGrant: McpClients["Service"]["refreshGrant"] = Effect.fn("McpClients.refreshGrant")(
    function* ({ refreshToken, clientId }) {
      const invalid = (reason: McpRefreshTokenInvalidError["reason"]) =>
        new McpRefreshTokenInvalidError({ reason });
      const parsed = yield* parseRefreshToken(Redacted.value(refreshToken));
      if (Option.isNone(parsed)) return yield* invalid("malformed");
      const claims = parsed.value;
      if (claims.cid !== (yield* refreshClientId(clientId)))
        return yield* invalid("another-client");
      const now = yield* DateTime.now;
      if (claims.exp <= now.epochMilliseconds) return yield* invalid("expired");
      const failIssue = Effect.mapError(
        (cause: unknown) => new ServerAuthSessionTokenIssueError({ cause }),
      );
      const rotated = yield* authSessions
        .rotateMcpRefreshGeneration({
          sessionId: claims.sid,
          generation: claims.gen,
          rotatedAt: now,
        })
        .pipe(failIssue);
      const state = yield* authSessions
        .getMcpRefreshState({ sessionId: claims.sid })
        .pipe(failIssue);
      if (
        Option.isNone(state) ||
        state.value.revokedAt !== null ||
        state.value.expiresAt.epochMilliseconds <= now.epochMilliseconds
      ) {
        return yield* invalid("revoked");
      }
      const { generation, rotatedAt, access } = state.value;
      const withinGrace =
        claims.gen === generation - 1 &&
        rotatedAt !== null &&
        now.epochMilliseconds - rotatedAt.epochMilliseconds <
          Duration.toMillis(MCP_REFRESH_GRACE_PERIOD);
      if (!rotated && !withinGrace) {
        yield* sessions
          .revoke(claims.sid)
          .pipe(Effect.mapError((cause) => new ServerAuthSessionRevocationError({ cause })));
        yield* Effect.logWarning("Refused a stale refresh token.", {
          sessionId: claims.sid,
          presentedGeneration: claims.gen,
          currentGeneration: generation,
        });
        return yield* invalid("reused");
      }
      const reissued = yield* sessions
        .reissueToken({
          sessionId: claims.sid,
          ttl: MCP_OAUTH_ACCESS_TOKEN_TTL,
          ...runtimeModeCeiling(access),
        })
        .pipe(
          Effect.mapError((cause) =>
            SessionStore.isSessionCredentialInvalidError(cause)
              ? invalid("revoked")
              : new ServerAuthSessionTokenIssueError({ cause }),
          ),
        );
      return {
        sessionId: claims.sid,
        access,
        token: reissued.token,
        issuedAt: reissued.issuedAt,
        expiresAt: reissued.expiresAt,
        refreshToken: yield* signRefreshToken({ ...claims, gen: generation }),
      } satisfies RefreshedMcpGrant;
    },
  );

  const issueCliSession: McpClients["Service"]["issueCliSession"] = Effect.fn(
    "McpClients.issueCliSession",
  )((input) =>
    issue({
      label: input.label,
      access: "full-access",
      peerLink: false,
      client: { deviceType: "bot" },
      mcpGrant: {
        credential: "cli",
        access: "full-access",
        redirectHost: null,
        refreshable: false,
      },
    }),
  );

  const isPat = (grant: AuthSessions.AuthMcpGrantRecord) =>
    grant.credential === "personal-access-token";

  const createPat: McpClients["Service"]["createPat"] = Effect.fn("McpClients.createPat")(
    function* (input) {
      const issued = yield* sql
        .withTransaction(
          Effect.gen(function* () {
            const activePats = (yield* activeGrants).filter(isPat).length;
            if (activePats >= MCP_PAT_ACTIVE_LIMIT) {
              return yield* new McpPatLimitReachedError({ limit: MCP_PAT_ACTIVE_LIMIT });
            }
            return yield* issue({
              label: input.label,
              access: input.access,
              peerLink: false,
              client: { deviceType: "bot" },
              ttl: Duration.days(input.ttlDays),
              mcpGrant: {
                credential: "personal-access-token",
                access: input.access,
                redirectHost: null,
                refreshable: false,
              },
            });
          }),
        )
        .pipe(
          Effect.catchTags({
            SqlError: (cause) => Effect.fail(new ServerAuthSessionTokenIssueError({ cause })),
          }),
        );
      yield* Effect.logInfo("Created a personal access token.", {
        sessionId: issued.sessionId,
        label: input.label,
        access: input.access,
        expiresAt: DateTime.formatIso(issued.expiresAt),
      });
      return {
        token: Redacted.make(`${MCP_PAT_PREFIX}${issued.token}`),
        client: {
          sessionId: issued.sessionId,
          label: input.label,
          credential: "personal-access-token",
          access: input.access,
          redirectHost: null,
          issuedAt: issued.issuedAt,
          expiresAt: issued.expiresAt,
          lastUsedAt: null,
        },
      } satisfies AuthCreateMcpPatResult;
    },
  );

  const revokePat: McpClients["Service"]["revokePat"] = Effect.fn("McpClients.revokePat")(
    function* (sessionId) {
      const isActivePat = (yield* activeGrants).some(
        (grant) => grant.sessionId === sessionId && isPat(grant),
      );
      if (!isActivePat) return false;
      return yield* sessions
        .revoke(sessionId)
        .pipe(Effect.mapError((cause) => new ServerAuthSessionRevocationError({ cause })));
    },
  );

  const revokeToken: McpClients["Service"]["revokeToken"] = Effect.fn("McpClients.revokeToken")(
    function* (token) {
      const parsedRefresh = yield* parseRefreshToken(token);
      if (Option.isSome(parsedRefresh)) {
        const state = yield* authSessions
          .getMcpRefreshState({ sessionId: parsedRefresh.value.sid })
          .pipe(Effect.mapError((cause) => new ServerAuthSessionRevocationError({ cause })));
        if (Option.isNone(state) || state.value.revokedAt !== null) return false;
        return yield* sessions
          .revoke(parsedRefresh.value.sid)
          .pipe(Effect.mapError((cause) => new ServerAuthSessionRevocationError({ cause })));
      }
      const session = yield* sessions.verify(token).pipe(
        Effect.asSome,
        Effect.catchIf(SessionStore.isSessionCredentialInvalidError, () => Effect.succeedNone),
        Effect.mapError((cause) => new ServerAuthSessionCredentialValidationError({ cause })),
      );
      if (
        Option.isNone(session) ||
        session.value.subject !== SessionStore.MCP_CLIENT_SUBJECT ||
        session.value.method !== "bearer-access-token"
      ) {
        return false;
      }
      return yield* sessions
        .revoke(session.value.sessionId)
        .pipe(Effect.mapError((cause) => new ServerAuthSessionRevocationError({ cause })));
    },
  );

  const list: McpClients["Service"]["list"] = activeGrants.pipe(
    Effect.map((grants) => grants.map(toAuthMcpClient)),
    Effect.withSpan("McpClients.list"),
  );

  return McpClients.of({
    authenticate,
    issueGrant,
    refreshGrant,
    issueCliSession,
    createPat,
    revokePat,
    revokeToken,
    list,
  });
});

export const layer = Layer.effect(McpClients, make);
