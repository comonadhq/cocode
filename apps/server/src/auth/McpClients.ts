import {
  AuthOrchestrationOperateScope,
  type AuthClientMetadata,
  type AuthCreateMcpPatInput,
  type AuthCreateMcpPatResult,
  type AuthMcpClient,
  type AuthMcpClientAccess,
  type AuthSessionId,
  MCP_CLIENT_LABEL_MAX_LENGTH,
  MCP_PAT_ACTIVE_LIMIT,
  MCP_PAT_PREFIX,
  mcpClientScopes,
} from "@cocode/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as SqlClient from "effect/sql/SqlClient";

import * as AuthSessions from "../persistence/AuthSessions.ts";
import {
  MCP_CLIENT_SUBJECT,
  mapSessionVerificationErrors,
  parseBearerToken,
  type ServerAuthCredentialError,
  type ServerAuthInternalError,
  ServerAuthInvalidCredentialError,
  ServerAuthMissingCredentialError,
  ServerAuthSessionRevocationError,
  ServerAuthSessionsListError,
  ServerAuthSessionTokenIssueError,
} from "./EnvironmentAuth.ts";
import * as SessionStore from "./SessionStore.ts";

const MCP_CLIENT_SESSION_TTL = Duration.days(30);
const MCP_CLIENT_LAST_USED_WRITE_INTERVAL = Duration.minutes(5);
const DEFAULT_MCP_CLIENT_LABEL = "MCP client";

export interface McpClientSession {
  readonly sessionId: AuthSessionId;
  readonly label: string;
  readonly access: AuthMcpClientAccess;
  readonly peerLink: boolean;
}

export interface IssuedMcpClientSession {
  readonly sessionId: AuthSessionId;
  readonly token: string;
  readonly issuedAt: DateTime.Utc;
  readonly expiresAt: DateTime.Utc;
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
    ) => Effect.Effect<McpClientSession, ServerAuthCredentialError | ServerAuthInternalError>;
    readonly issueGrant: (input: {
      readonly label: string;
      readonly access: AuthMcpClientAccess;
      readonly peerLink: boolean;
      readonly client: AuthClientMetadata;
      readonly redirectHost: string;
    }) => Effect.Effect<IssuedMcpClientSession, ServerAuthInternalError>;
    readonly issueCliSession: (input: {
      readonly label: string;
    }) => Effect.Effect<IssuedMcpClientSession, ServerAuthInternalError>;
    readonly createPat: (
      input: AuthCreateMcpPatInput,
    ) => Effect.Effect<AuthCreateMcpPatResult, McpPatLimitReachedError | ServerAuthInternalError>;
    readonly revokePat: (
      sessionId: AuthSessionId,
    ) => Effect.Effect<boolean, ServerAuthInternalError>;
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

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const sessions = yield* SessionStore.SessionStore;
  const authSessions = yield* AuthSessions.AuthSessionRepository;
  const lastUseWrites = yield* Ref.make(new Map<AuthSessionId, number>());

  const issue = (input: {
    readonly label: string;
    readonly access: AuthMcpClientAccess;
    readonly peerLink: boolean;
    readonly client: AuthClientMetadata;
    readonly mcpGrant: AuthSessions.AuthSessionMcpGrant;
    readonly ttl?: Duration.Duration;
  }) => {
    const ttl = input.ttl ?? MCP_CLIENT_SESSION_TTL;
    return sessions
      .issue({
        subject: MCP_CLIENT_SUBJECT,
        method: "bearer-access-token",
        scopes: mcpClientScopes(input.access),
        ttl,
        ...(input.access === "read-only" ? {} : { runtimeModeCeiling: input.access }),
        peerLink: input.peerLink,
        client: { ...input.client, label: input.label, deviceType: "bot" },
        mcpGrant: input.mcpGrant,
      })
      .pipe(
        Effect.map((issued): IssuedMcpClientSession => {
          const expiresAt = DateTime.toUtc(issued.expiresAt);
          return {
            sessionId: issued.sessionId,
            token: issued.token,
            issuedAt: DateTime.subtract(expiresAt, { milliseconds: Duration.toMillis(ttl) }),
            expiresAt,
          };
        }),
        Effect.mapError((cause) => new ServerAuthSessionTokenIssueError({ cause })),
      );
  };

  const activeGrants = DateTime.now.pipe(
    Effect.flatMap((now) => authSessions.listActiveMcpGrants({ subject: MCP_CLIENT_SUBJECT, now })),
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

  const authenticate: McpClients["Service"]["authenticate"] = Effect.fn("McpClients.authenticate")(
    function* (request) {
      const token = parseBearerToken(request);
      if (token === null) return yield* new ServerAuthMissingCredentialError({});
      const session = yield* sessions
        .verify(token.startsWith(MCP_PAT_PREFIX) ? token.slice(MCP_PAT_PREFIX.length) : token)
        .pipe(mapSessionVerificationErrors);
      if (session.subject !== MCP_CLIENT_SUBJECT || session.method !== "bearer-access-token") {
        return yield* new ServerAuthInvalidCredentialError({
          diagnostic: "Only MCP client sessions are accepted here.",
        });
      }
      yield* recordUse(session.sessionId);
      return {
        sessionId: session.sessionId,
        label: session.client.label ?? DEFAULT_MCP_CLIENT_LABEL,
        access: session.scopes.includes(AuthOrchestrationOperateScope)
          ? (session.runtimeModeCeiling ?? "approval-required")
          : "read-only",
        peerLink: session.peerLink === true,
      } satisfies McpClientSession;
    },
  );

  const issueGrant: McpClients["Service"]["issueGrant"] = Effect.fn("McpClients.issueGrant")(
    ({ redirectHost, ...input }) =>
      issue({
        ...input,
        mcpGrant: {
          credential: input.peerLink ? "peer-link" : "oauth",
          access: input.access,
          redirectHost,
        },
      }),
  );

  const issueCliSession: McpClients["Service"]["issueCliSession"] = Effect.fn(
    "McpClients.issueCliSession",
  )((input) =>
    issue({
      label: input.label,
      access: "full-access",
      peerLink: false,
      client: { deviceType: "bot" },
      mcpGrant: { credential: "cli", access: "full-access", redirectHost: null },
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
      const pat = (yield* activeGrants).find(
        (grant) => grant.sessionId === sessionId && isPat(grant),
      );
      if (pat === undefined) return false;
      const revoked = yield* sessions
        .revoke(sessionId)
        .pipe(Effect.mapError((cause) => new ServerAuthSessionRevocationError({ cause })));
      if (revoked) {
        yield* Effect.logInfo("Revoked a personal access token.", { sessionId, label: pat.label });
      }
      return revoked;
    },
  );

  const list: McpClients["Service"]["list"] = activeGrants.pipe(
    Effect.map((grants) => grants.map(toAuthMcpClient)),
    Effect.withSpan("McpClients.list"),
  );

  return McpClients.of({ authenticate, issueGrant, issueCliSession, createPat, revokePat, list });
});

export const layer = Layer.effect(McpClients, make);
