import {
  AuthOrchestrationOperateScope,
  type AuthClientMetadata,
  type AuthMcpClient,
  type AuthMcpClientAccess,
  type AuthSessionId,
  MCP_CLIENT_LABEL_MAX_LENGTH,
  mcpClientScopes,
} from "@cocode/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";

import * as AuthSessions from "../persistence/AuthSessions.ts";
import {
  MCP_CLIENT_SUBJECT,
  mapSessionVerificationErrors,
  parseBearerToken,
  type ServerAuthCredentialError,
  type ServerAuthInternalError,
  ServerAuthInvalidCredentialError,
  ServerAuthMissingCredentialError,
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
  readonly expiresAt: DateTime.Utc;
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
  const sessions = yield* SessionStore.SessionStore;
  const authSessions = yield* AuthSessions.AuthSessionRepository;
  const lastUseWrites = yield* Ref.make(new Map<AuthSessionId, number>());

  const issue = (input: {
    readonly label: string;
    readonly access: AuthMcpClientAccess;
    readonly peerLink: boolean;
    readonly client: AuthClientMetadata;
    readonly mcpGrant: AuthSessions.AuthSessionMcpGrant;
  }) =>
    sessions
      .issue({
        subject: MCP_CLIENT_SUBJECT,
        method: "bearer-access-token",
        scopes: mcpClientScopes(input.access),
        ttl: MCP_CLIENT_SESSION_TTL,
        ...(input.access === "read-only" ? {} : { runtimeModeCeiling: input.access }),
        peerLink: input.peerLink,
        client: { ...input.client, label: input.label, deviceType: "bot" },
        mcpGrant: input.mcpGrant,
      })
      .pipe(
        Effect.map((issued): IssuedMcpClientSession => ({
          sessionId: issued.sessionId,
          token: issued.token,
          expiresAt: DateTime.toUtc(issued.expiresAt),
        })),
        Effect.mapError((cause) => new ServerAuthSessionTokenIssueError({ cause })),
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
      const session = yield* sessions.verify(token).pipe(mapSessionVerificationErrors);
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

  const list: McpClients["Service"]["list"] = DateTime.now.pipe(
    Effect.flatMap((now) => authSessions.listActiveMcpGrants({ subject: MCP_CLIENT_SUBJECT, now })),
    Effect.map((grants) => grants.map(toAuthMcpClient)),
    Effect.mapError((cause) => new ServerAuthSessionsListError({ cause })),
    Effect.withSpan("McpClients.list"),
  );

  return McpClients.of({ authenticate, issueGrant, issueCliSession, list });
});

export const layer = Layer.effect(McpClients, make);
