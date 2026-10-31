import {
  AuthOrchestrationOperateScope,
  type AuthClientMetadata,
  type AuthMcpClientAccess,
  type AuthSessionId,
  mcpClientScopes,
} from "@cocode/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";

import {
  MCP_CLIENT_SUBJECT,
  mapSessionVerificationErrors,
  parseBearerToken,
  type ServerAuthCredentialError,
  type ServerAuthInternalError,
  ServerAuthInvalidCredentialError,
  ServerAuthMissingCredentialError,
  ServerAuthSessionTokenIssueError,
} from "./EnvironmentAuth.ts";
import * as SessionStore from "./SessionStore.ts";

const MCP_CLIENT_SESSION_TTL = Duration.days(30);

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
    }) => Effect.Effect<IssuedMcpClientSession, ServerAuthInternalError>;
    readonly issueCliSession: (input: {
      readonly label: string;
    }) => Effect.Effect<IssuedMcpClientSession, ServerAuthInternalError>;
  }
>()("cocode/auth/McpClients") {}

const make = Effect.gen(function* () {
  const sessions = yield* SessionStore.SessionStore;

  const issue: McpClients["Service"]["issueGrant"] = (input) =>
    sessions
      .issue({
        subject: MCP_CLIENT_SUBJECT,
        method: "bearer-access-token",
        scopes: mcpClientScopes(input.access),
        ttl: MCP_CLIENT_SESSION_TTL,
        ...(input.access === "read-only" ? {} : { runtimeModeCeiling: input.access }),
        peerLink: input.peerLink,
        client: { ...input.client, label: input.label, deviceType: "bot" },
      })
      .pipe(
        Effect.map((issued): IssuedMcpClientSession => ({
          sessionId: issued.sessionId,
          token: issued.token,
          expiresAt: DateTime.toUtc(issued.expiresAt),
        })),
        Effect.mapError((cause) => new ServerAuthSessionTokenIssueError({ cause })),
      );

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
      return {
        sessionId: session.sessionId,
        label: session.client.label ?? "MCP client",
        access: session.scopes.includes(AuthOrchestrationOperateScope)
          ? (session.runtimeModeCeiling ?? "approval-required")
          : "read-only",
        peerLink: session.peerLink === true,
      } satisfies McpClientSession;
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
    }),
  );

  return McpClients.of({
    authenticate,
    issueGrant: Effect.fn("McpClients.issueGrant")(issue),
    issueCliSession,
  });
});

export const layer = Layer.effect(McpClients, make);
