import {
  AuthAccessTokenType,
  AuthAccessWriteScope,
  AuthAdministrativeClientScopes,
  AuthStandardClientScopes,
  CLOUD_CONNECT_SUBJECT,
  type AuthAccessTokenResult,
  type AuthBrowserSessionResult,
  type AuthClientMetadata,
  type AuthClientSession,
  type AuthConnectDevice,
  type AuthCreatePairingCredentialInput,
  type AuthEnvironmentScope,
  AuthMcpClientAccess,
  type AuthPairingLink,
  type AuthPairingCredentialResult,
  type AuthSessionState,
  authScopeResponse,
  type ServerAuthDescriptor,
  type ServerAuthSessionMethod,
  type AuthWebSocketTicketResult,
  type AuthWebSocketTicketUse,
  mcpClientScopes,
} from "@cocode/contracts/auth";
import {
  type AuthSessionId,
  DpopFailureReason,
  type DpopFailureReason as DpopFailureReasonType,
} from "@cocode/contracts/baseSchemas";
import {
  EnvironmentAuthCredentialFailureReason,
  type EnvironmentAuthCredentialFailureReason as EnvironmentAuthCredentialFailureReasonType,
} from "@cocode/contracts/environmentHttp";
import { encodeOAuthScope } from "@cocode/shared/oauthScope";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Hash from "effect/Hash";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { isLocalLoopbackHost } from "@cocode/shared/hostClassification";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as HttpServerRequest from "effect/http/HttpServerRequest";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ServerConfig from "../config.ts";
import * as EnvironmentAuthPolicy from "./EnvironmentAuthPolicy.ts";
import * as ManagedLimits from "../policy/managedLimits.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as PairingGrantStore from "./PairingGrantStore.ts";
import * as ServerSecretStore from "./ServerSecretStore.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SessionStore from "./SessionStore.ts";
import { REUSABLE_DEV_SESSION_EXPIRES_AT, resolveReusableDevAuth } from "./ReusableDevAuth.ts";
import { verifyRequestDpopProof } from "./dpop.ts";
import { DESKTOP_RENDERER_ORIGINS } from "../httpCors.ts";
import { MCP_APPROVAL_SUBJECT_PREFIX } from "../persistence/AuthPairingLinks.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { requestUrl } from "../requestUrl.ts";

const DEFAULT_SESSION_SUBJECT = "cli-issued-session";
export const INTERNAL_ADMINISTRATIVE_BOOTSTRAP_SUBJECT = "administrative-bootstrap";
const CONNECT_CREDENTIAL_LABEL = "CoCode Connect";
const CONNECT_CREDENTIAL_TTL = Duration.minutes(2);
const CONNECT_APPROVAL_REQUEST_TTL = Duration.minutes(10);

export interface IssuedPairingLink {
  readonly id: string;
  readonly credential: string;
  readonly scopes: ReadonlyArray<AuthEnvironmentScope>;
  readonly subject: string;
  readonly label?: string;
  readonly createdAt: DateTime.Utc;
  readonly expiresAt: DateTime.Utc;
}

export interface IssuedBearerSession {
  readonly sessionId: AuthSessionId;
  readonly token: string;
  readonly method: "bearer-access-token";
  readonly scopes: ReadonlyArray<AuthEnvironmentScope>;
  readonly subject: string;
  readonly client: AuthClientMetadata;
  readonly expiresAt: DateTime.Utc;
}

// A device pairing with its DPoP key renews the session itself, so the token can be short and
// the device stays signed in while used. One idle for the whole window pairs again.
const RENEWABLE_ACCESS_TOKEN_TTL = Duration.hours(1);
const RENEWABLE_SESSION_WINDOW = Duration.days(30);
const PAIRING_LINK_SUBJECT = "one-time-token";

// CoCode Connect logins last 50 to 60 minutes, so apps that signed in together do not all ask the relay
// for new ones together. Fixed per device, never random per login: a device can hold two logins, and
// the app and `SessionStore.awaitInvalidation` rely on the newest ending last. If an older one
// outlived it, the app would not renew and the host would close the socket.
const connectSessionTtl = (proofKeyThumbprint: string) =>
  Duration.seconds(3_600 - ((Hash.string(proofKeyThumbprint) >>> 0) % 601));

/** What Connections calls a client session: its label, or its browser and system. */
export const clientSessionLabel = (client: AuthClientMetadata | undefined): string =>
  client?.label ??
  ([client?.browser, client?.os].filter((part) => part !== undefined).join(" on ") ||
    "CoCode client");
export interface AuthenticatedSession {
  readonly sessionId: AuthSessionId;
  readonly subject: string;
  readonly method: ServerAuthSessionMethod;
  readonly scopes: ReadonlyArray<AuthEnvironmentScope>;
  readonly proofKeyThumbprint?: string;
  readonly expiresAt?: DateTime.DateTime;
}

const serverAuthInternalErrorContext = {
  cause: Schema.Defect(),
};

export class ServerAuthBootstrapCredentialValidationError extends Schema.TaggedError<ServerAuthBootstrapCredentialValidationError>()(
  "ServerAuthBootstrapCredentialValidationError",
  {
    ...serverAuthInternalErrorContext,
  },
) {
  override get message(): string {
    return "Failed to validate bootstrap credential.";
  }
}

export class ServerAuthSessionCredentialValidationError extends Schema.TaggedError<ServerAuthSessionCredentialValidationError>()(
  "ServerAuthSessionCredentialValidationError",
  {
    ...serverAuthInternalErrorContext,
  },
) {
  override get message(): string {
    return "Failed to validate session credential.";
  }
}

export class ServerAuthAuthenticatedSessionIssueError extends Schema.TaggedError<ServerAuthAuthenticatedSessionIssueError>()(
  "ServerAuthAuthenticatedSessionIssueError",
  {
    ...serverAuthInternalErrorContext,
  },
) {
  override get message(): string {
    return "Failed to issue authenticated session.";
  }
}

export class ServerAuthAuthenticatedAccessTokenIssueError extends Schema.TaggedError<ServerAuthAuthenticatedAccessTokenIssueError>()(
  "ServerAuthAuthenticatedAccessTokenIssueError",
  {
    ...serverAuthInternalErrorContext,
  },
) {
  override get message(): string {
    return "Failed to issue authenticated access token.";
  }
}

export class ServerAuthPairingLinkCreationError extends Schema.TaggedError<ServerAuthPairingLinkCreationError>()(
  "ServerAuthPairingLinkCreationError",
  {
    ...serverAuthInternalErrorContext,
  },
) {
  override get message(): string {
    return "Failed to create pairing link.";
  }
}

export class ServerAuthPairingLinksListError extends Schema.TaggedError<ServerAuthPairingLinksListError>()(
  "ServerAuthPairingLinksListError",
  {
    ...serverAuthInternalErrorContext,
  },
) {
  override get message(): string {
    return "Failed to list pairing links.";
  }
}

export class ServerAuthPairingLinkRevocationError extends Schema.TaggedError<ServerAuthPairingLinkRevocationError>()(
  "ServerAuthPairingLinkRevocationError",
  {
    ...serverAuthInternalErrorContext,
  },
) {
  override get message(): string {
    return "Failed to revoke pairing link.";
  }
}

export class ServerAuthSessionTokenIssueError extends Schema.TaggedError<ServerAuthSessionTokenIssueError>()(
  "ServerAuthSessionTokenIssueError",
  {
    ...serverAuthInternalErrorContext,
  },
) {
  override get message(): string {
    return "Failed to issue session token.";
  }
}

export class ServerAuthReservedSubjectError extends Schema.TaggedError<ServerAuthReservedSubjectError>()(
  "ServerAuthReservedSubjectError",
  {},
) {
  override get message(): string {
    return `The ${SessionStore.MCP_CLIENT_SUBJECT} subject belongs to outside agents. They sign in at /mcp.`;
  }
}

export class ServerAuthSessionsListError extends Schema.TaggedError<ServerAuthSessionsListError>()(
  "ServerAuthSessionsListError",
  {
    ...serverAuthInternalErrorContext,
  },
) {
  override get message(): string {
    return "Failed to list sessions.";
  }
}

export class ServerAuthSessionRevocationError extends Schema.TaggedError<ServerAuthSessionRevocationError>()(
  "ServerAuthSessionRevocationError",
  {
    ...serverAuthInternalErrorContext,
  },
) {
  override get message(): string {
    return "Failed to revoke session.";
  }
}

export class ServerAuthOtherSessionsRevocationError extends Schema.TaggedError<ServerAuthOtherSessionsRevocationError>()(
  "ServerAuthOtherSessionsRevocationError",
  {
    ...serverAuthInternalErrorContext,
  },
) {
  override get message(): string {
    return "Failed to revoke other sessions.";
  }
}

export class ServerAuthWebSocketTokenIssueError extends Schema.TaggedError<ServerAuthWebSocketTokenIssueError>()(
  "ServerAuthWebSocketTokenIssueError",
  {
    ...serverAuthInternalErrorContext,
  },
) {
  override get message(): string {
    return "Failed to issue websocket token.";
  }
}

export class ServerAuthDpopReplayStateRecordError extends Schema.TaggedError<ServerAuthDpopReplayStateRecordError>()(
  "ServerAuthDpopReplayStateRecordError",
  {
    ...serverAuthInternalErrorContext,
  },
) {
  override get message(): string {
    return "Failed to record DPoP proof replay state.";
  }
}

export class ServerAuthDpopReplayKeyCalculationError extends Schema.TaggedError<ServerAuthDpopReplayKeyCalculationError>()(
  "ServerAuthDpopReplayKeyCalculationError",
  {
    ...serverAuthInternalErrorContext,
  },
) {
  override get message(): string {
    return "Failed to calculate DPoP replay key.";
  }
}

export class ServerAuthLinkedCloudAccountVerificationError extends Schema.TaggedError<ServerAuthLinkedCloudAccountVerificationError>()(
  "ServerAuthLinkedCloudAccountVerificationError",
  {
    ...serverAuthInternalErrorContext,
  },
) {
  override get message(): string {
    return "Could not verify the linked cloud account.";
  }
}

export class ServerAuthLinkedCloudAccountReadError extends Schema.TaggedError<ServerAuthLinkedCloudAccountReadError>()(
  "ServerAuthLinkedCloudAccountReadError",
  {
    ...serverAuthInternalErrorContext,
  },
) {
  override get message(): string {
    return "Could not read the linked cloud account.";
  }
}

export class ServerAuthLinkedCloudAccountMissingError extends Schema.TaggedError<ServerAuthLinkedCloudAccountMissingError>()(
  "ServerAuthLinkedCloudAccountMissingError",
  {},
) {
  override get message(): string {
    return "Cloud linked user is not installed for this environment.";
  }
}

export class ServerAuthCloudLinkJwtSigningError extends Schema.TaggedError<ServerAuthCloudLinkJwtSigningError>()(
  "ServerAuthCloudLinkJwtSigningError",
  {
    ...serverAuthInternalErrorContext,
  },
) {
  override get message(): string {
    return "Failed to sign cloud link JWT.";
  }
}

export class ServerAuthCloudMintPublicKeyMissingError extends Schema.TaggedError<ServerAuthCloudMintPublicKeyMissingError>()(
  "ServerAuthCloudMintPublicKeyMissingError",
  {},
) {
  override get message(): string {
    return "Cloud mint public key is not installed for this environment.";
  }
}

export class ServerAuthCloudRelayIssuerMissingError extends Schema.TaggedError<ServerAuthCloudRelayIssuerMissingError>()(
  "ServerAuthCloudRelayIssuerMissingError",
  {},
) {
  override get message(): string {
    return "Cloud relay issuer is not installed for this environment.";
  }
}

export class ServerAuthCloudHealthJwtSigningError extends Schema.TaggedError<ServerAuthCloudHealthJwtSigningError>()(
  "ServerAuthCloudHealthJwtSigningError",
  {
    ...serverAuthInternalErrorContext,
  },
) {
  override get message(): string {
    return "Failed to sign cloud health JWT.";
  }
}

export class ServerAuthCloudMintJwtSigningError extends Schema.TaggedError<ServerAuthCloudMintJwtSigningError>()(
  "ServerAuthCloudMintJwtSigningError",
  {
    ...serverAuthInternalErrorContext,
  },
) {
  override get message(): string {
    return "Failed to sign cloud mint JWT.";
  }
}

export class ServerAuthConnectDevicesError extends Schema.TaggedError<ServerAuthConnectDevicesError>()(
  "ServerAuthConnectDevicesError",
  {
    ...serverAuthInternalErrorContext,
  },
) {
  override get message(): string {
    return "Failed to update CoCode Connect devices.";
  }
}

export const ServerAuthInternalError = Schema.Union([
  ServerAuthBootstrapCredentialValidationError,
  ServerAuthSessionCredentialValidationError,
  ServerAuthAuthenticatedSessionIssueError,
  ServerAuthAuthenticatedAccessTokenIssueError,
  ServerAuthPairingLinkCreationError,
  ServerAuthPairingLinksListError,
  ServerAuthPairingLinkRevocationError,
  ServerAuthSessionTokenIssueError,
  ServerAuthSessionsListError,
  ServerAuthSessionRevocationError,
  ServerAuthOtherSessionsRevocationError,
  ServerAuthWebSocketTokenIssueError,
  ServerAuthDpopReplayStateRecordError,
  ServerAuthDpopReplayKeyCalculationError,
  ServerAuthLinkedCloudAccountVerificationError,
  ServerAuthLinkedCloudAccountReadError,
  ServerAuthLinkedCloudAccountMissingError,
  ServerAuthCloudLinkJwtSigningError,
  ServerAuthCloudMintPublicKeyMissingError,
  ServerAuthCloudRelayIssuerMissingError,
  ServerAuthCloudHealthJwtSigningError,
  ServerAuthCloudMintJwtSigningError,
  ServerAuthConnectDevicesError,
]);
export type ServerAuthInternalError = typeof ServerAuthInternalError.Type;
export const isServerAuthInternalError = Schema.is(ServerAuthInternalError);

export class ServerAuthMissingCredentialError extends Schema.TaggedError<ServerAuthMissingCredentialError>()(
  "ServerAuthMissingCredentialError",
  {},
) {
  override get message(): string {
    return "Server authentication credential is missing.";
  }
}

export class ServerAuthInvalidCredentialError extends Schema.TaggedError<ServerAuthInvalidCredentialError>()(
  "ServerAuthInvalidCredentialError",
  {
    diagnostic: Schema.optional(Schema.String),
    credentialFailureReason: Schema.optionalKey(EnvironmentAuthCredentialFailureReason),
    dpopFailureReason: Schema.optionalKey(DpopFailureReason),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return "Server authentication credential is invalid.";
  }
}

export const ServerAuthCredentialError = Schema.Union([
  ServerAuthMissingCredentialError,
  ServerAuthInvalidCredentialError,
]);
export type ServerAuthCredentialError = typeof ServerAuthCredentialError.Type;
export const isServerAuthCredentialError = Schema.is(ServerAuthCredentialError);
export const serverAuthCredentialReason = (
  error: ServerAuthCredentialError,
): "missing_credential" | "invalid_credential" =>
  error._tag === "ServerAuthMissingCredentialError" ? "missing_credential" : "invalid_credential";

export const serverAuthCredentialFailureReason = (
  error: ServerAuthCredentialError,
): EnvironmentAuthCredentialFailureReasonType | undefined =>
  error._tag === "ServerAuthInvalidCredentialError" ? error.credentialFailureReason : undefined;

export const serverAuthDpopFailureReason = (
  error: ServerAuthCredentialError,
): DpopFailureReasonType | undefined =>
  error._tag === "ServerAuthInvalidCredentialError" ? error.dpopFailureReason : undefined;

export class ServerAuthInvalidScopeError extends Schema.TaggedError<ServerAuthInvalidScopeError>()(
  "ServerAuthInvalidScopeError",
  {},
) {
  override get message(): string {
    return "The requested authentication scope is invalid.";
  }
}

export class ServerAuthScopeNotGrantedError extends Schema.TaggedError<ServerAuthScopeNotGrantedError>()(
  "ServerAuthScopeNotGrantedError",
  {},
) {
  override get message(): string {
    return "The requested authentication scope was not granted.";
  }
}

export const ServerAuthInvalidRequestError = Schema.Union([
  ServerAuthInvalidScopeError,
  ServerAuthScopeNotGrantedError,
]);
export type ServerAuthInvalidRequestError = typeof ServerAuthInvalidRequestError.Type;
export const isServerAuthInvalidRequestError = Schema.is(ServerAuthInvalidRequestError);
export const serverAuthInvalidRequestReason = (
  error: ServerAuthInvalidRequestError,
): "invalid_scope" | "scope_not_granted" =>
  error._tag === "ServerAuthInvalidScopeError" ? "invalid_scope" : "scope_not_granted";

export class ServerAuthConnectApprovalPendingError extends Schema.TaggedError<ServerAuthConnectApprovalPendingError>()(
  "ServerAuthConnectApprovalPendingError",
  {},
) {
  override get message(): string {
    return "This CoCode Connect device is waiting for approval.";
  }
}

export class ServerAuthConnectApprovalDeniedError extends Schema.TaggedError<ServerAuthConnectApprovalDeniedError>()(
  "ServerAuthConnectApprovalDeniedError",
  {},
) {
  override get message(): string {
    return "An approver denied this CoCode Connect device.";
  }
}

export class ServerAuthMcpApprovalCodeError extends Schema.TaggedError<ServerAuthMcpApprovalCodeError>()(
  "ServerAuthMcpApprovalCodeError",
  { reason: Schema.Literals(["unknown_or_used", "not_a_pairing_code", "insufficient_scope"]) },
) {
  override get message(): string {
    return this.reason === "insufficient_scope"
      ? "That pairing code cannot grant this access. It has not been used, so choose an access level it grants, or create a code with the standard scopes."
      : this.reason === "not_a_pairing_code"
        ? "That is not a one-time pairing code."
        : "That pairing code is unknown, expired, or already used.";
  }
}

export class ServerAuthForbiddenOperationError extends Schema.TaggedError<ServerAuthForbiddenOperationError>()(
  "ServerAuthForbiddenOperationError",
  {},
) {
  override get message(): string {
    return "The current authentication session cannot revoke itself.";
  }
}

export class EnvironmentAuth extends Context.Service<
  EnvironmentAuth,
  {
    readonly getDescriptor: () => Effect.Effect<ServerAuthDescriptor>;
    readonly getSessionState: (
      request: HttpServerRequest.HttpServerRequest,
    ) => Effect.Effect<AuthSessionState, ServerAuthInternalError>;
    readonly createBrowserSession: (
      credential: string,
      requestMetadata: AuthClientMetadata,
      previousSessionToken?: string,
    ) => Effect.Effect<
      {
        readonly response: AuthBrowserSessionResult;
        readonly sessionToken: string;
        readonly cookieName?: string;
        readonly expireNormalCookie?: boolean;
      },
      ServerAuthInvalidCredentialError | ServerAuthInternalError
    >;
    readonly exchangeBootstrapCredentialForAccessToken: (
      credential: string,
      requestedScopes: ReadonlyArray<AuthEnvironmentScope> | undefined,
      requestMetadata: AuthClientMetadata,
      input?: {
        readonly proofKeyThumbprint?: string;
        /** Kept in a CoCode Connect session, so it can renew during an outage. Others ignore it. */
        readonly connectApproval?: SessionStore.ConnectApproval;
      },
    ) => Effect.Effect<
      AuthAccessTokenResult,
      | ServerAuthInvalidCredentialError
      | ServerAuthInvalidRequestError
      | ServerAuthConnectApprovalPendingError
      | ServerAuthConnectApprovalDeniedError
      | ServerAuthInternalError
    >;
    readonly renewAccessToken: (
      accessToken: string,
      proofKeyThumbprint: string,
      consumeProof: Effect.Effect<void, ServerAuthInvalidCredentialError | ServerAuthInternalError>,
    ) => Effect.Effect<
      AuthAccessTokenResult,
      ServerAuthInvalidCredentialError | ServerAuthInternalError
    >;
    readonly createPairingLink: (input?: {
      readonly callerSessionId?: AuthSessionId;
      readonly ttl?: Duration.Duration;
      readonly label?: string;
      readonly scopes?: ReadonlyArray<AuthEnvironmentScope>;
      readonly subject?: string;
      readonly proofKeyThumbprint?: string;
      readonly purpose?: "startup";
      readonly mcpApproval?: AuthMcpClientAccess;
      readonly requiresConnectApproval?: boolean;
    }) => Effect.Effect<
      IssuedPairingLink,
      | ServerAuthInvalidCredentialError
      | ServerAuthInternalError
      | ManagedLimits.ManagedPolicyRefusedError
    >;
    /**
     * The one-time credential CoCode Connect hands a device. With approval required, an untrusted
     * device key gets one that waits for approval, and keeps it across retries.
     */
    readonly issueConnectCredential: <E = never>(input: {
      readonly proofKeyThumbprint: string;
      readonly requireApproval: boolean;
      /** Runs where no device can be revoked until the credential exists, which a revoke then ends. */
      readonly onlyIf?: Effect.Effect<unknown, E>;
    }) => Effect.Effect<
      { readonly credential: string; readonly expiresAt: DateTime.Utc },
      E | ServerAuthInternalError | ManagedLimits.ManagedPolicyRefusedError
    >;
    readonly approveConnectDevice: (
      pairingLinkId: string,
    ) => Effect.Effect<boolean, ServerAuthInternalError | ManagedLimits.ManagedPolicyRefusedError>;
    readonly releaseWaitingConnectRequests: () => Effect.Effect<number, ServerAuthInternalError>;
    readonly connectRequestsShowingCode: (
      verificationCode: string,
    ) => Effect.Effect<ReadonlyArray<string>, ServerAuthInternalError>;
    readonly connectDevicesShowingCode: (
      verificationCode: string,
    ) => Effect.Effect<ReadonlyArray<AuthConnectDevice>, ServerAuthInternalError>;
    readonly listConnectDevices: () => Effect.Effect<
      ReadonlyArray<AuthConnectDevice>,
      ServerAuthInternalError
    >;
    readonly revokeConnectDevice: (
      proofKeyThumbprint: string,
    ) => Effect.Effect<boolean, ServerAuthInternalError>;
    readonly issueDirectPairingCredential: (
      session: Pick<AuthenticatedSession, "sessionId" | "proofKeyThumbprint" | "expiresAt">,
    ) => Effect.Effect<
      AuthPairingCredentialResult,
      | ServerAuthInternalError
      | ServerAuthInvalidCredentialError
      | ManagedLimits.ManagedPolicyRefusedError
    >;
    readonly issuePairingCredential: {
      (
        input?: Exclude<AuthCreatePairingCredentialInput, { bindToSessionKey: true }>,
        /** Only a proof from this key redeems the code. */
        proofKeyThumbprint?: string,
      ): Effect.Effect<
        AuthPairingCredentialResult,
        ServerAuthInternalError | ManagedLimits.ManagedPolicyRefusedError
      >;
      (
        input: Exclude<AuthCreatePairingCredentialInput, { bindToSessionKey: true }> | undefined,
        proofKeyThumbprint: string | undefined,
        /** Re-checked inside `connectTrustLock` so a revoked caller cannot leave a live link. */
        callerSessionId: AuthSessionId,
      ): Effect.Effect<
        AuthPairingCredentialResult,
        | ServerAuthInvalidCredentialError
        | ServerAuthInternalError
        | ManagedLimits.ManagedPolicyRefusedError
      >;
    };
    readonly issueStartupPairingCredential: () => Effect.Effect<
      AuthPairingCredentialResult,
      ServerAuthInternalError
    >;
    readonly listPairingLinks: (input?: {
      readonly excludeSubjects?: ReadonlyArray<string>;
    }) => Effect.Effect<ReadonlyArray<AuthPairingLink>, ServerAuthInternalError>;
    readonly revokePairingLink: (id: string) => Effect.Effect<boolean, ServerAuthInternalError>;
    readonly issueSession: (input?: {
      readonly ttl?: Duration.Duration;
      readonly subject?: string;
      readonly scopes?: ReadonlyArray<AuthEnvironmentScope>;
      readonly label?: string;
    }) => Effect.Effect<
      IssuedBearerSession,
      ServerAuthReservedSubjectError | ServerAuthInternalError
    >;
    readonly listSessions: () => Effect.Effect<
      ReadonlyArray<AuthClientSession>,
      ServerAuthInternalError
    >;
    readonly revokeSession: (
      sessionId: AuthSessionId,
    ) => Effect.Effect<boolean, ServerAuthInternalError>;
    readonly listClientSessions: (
      currentSessionId: AuthSessionId,
    ) => Effect.Effect<ReadonlyArray<AuthClientSession>, ServerAuthInternalError>;
    readonly revokeClientSession: (
      currentSessionId: AuthSessionId,
      targetSessionId: AuthSessionId,
    ) => Effect.Effect<boolean, ServerAuthForbiddenOperationError | ServerAuthInternalError>;
    readonly revokeOtherClientSessions: (
      currentSessionId: AuthSessionId,
      keepProofKeyThumbprint?: string,
    ) => Effect.Effect<number, ServerAuthInternalError>;
    readonly authenticateHttpRequest: (
      request: HttpServerRequest.HttpServerRequest,
    ) => Effect.Effect<AuthenticatedSession, ServerAuthCredentialError | ServerAuthInternalError>;
    readonly authenticateWebSocketUpgrade: (
      request: HttpServerRequest.HttpServerRequest,
      use: AuthWebSocketTicketUse,
    ) => Effect.Effect<AuthenticatedSession, ServerAuthCredentialError | ServerAuthInternalError>;
    readonly issueWebSocketTicket: (
      session: Pick<AuthenticatedSession, "sessionId" | "proofKeyThumbprint">,
      input?: { readonly use?: AuthWebSocketTicketUse },
    ) => Effect.Effect<AuthWebSocketTicketResult, ServerAuthInternalError>;
    readonly issueStartupPairingUrl: (
      baseUrl: string,
    ) => Effect.Effect<string, ServerAuthInternalError>;
    /** How many times "revoke all others" has run since this server started. */
    readonly otherSessionRevocationCount: Effect.Effect<number>;
    readonly issueUnlessOthersRevokedSince: <A, E, R>(
      since: number,
      issue: Effect.Effect<A, E, R>,
    ) => Effect.Effect<A, E | ServerAuthInvalidCredentialError, R>;
    /**
     * Spends a code covering all granted scopes and returns the level it approves. A level-bound
     * code must name `access`. Rejects desktop grants and leaves refused codes unspent.
     */
    readonly consumeMcpApprovalCode: (
      code: string,
      access: AuthMcpClientAccess,
      peerLink?: boolean,
    ) => Effect.Effect<
      AuthMcpClientAccess,
      ServerAuthMcpApprovalCodeError | ServerAuthInternalError
    >;
  }
>()("cocode/auth/EnvironmentAuth") {}

type BootstrapExchangeResult = {
  readonly response: AuthBrowserSessionResult;
  readonly sessionToken: string;
  readonly cookieName?: string;
  readonly expireNormalCookie?: boolean;
};

const normalizeVerificationCode = (code: string) => code.toUpperCase().replace(/[^0-9A-Z]/g, "");

const AUTHORIZATION_PREFIX = "Bearer ";
const DPOP_AUTHORIZATION_PREFIX = "DPoP ";
const WebSocketUpgradeQuery = Schema.Struct({
  wsTicket: Schema.optionalKey(Schema.RedactedFromValue(Schema.String)),
  dpop: Schema.optionalKey(Schema.RedactedFromValue(Schema.String)),
});
const decodeWebSocketUpgradeQuery = Schema.decodeEffect(WebSocketUpgradeQuery);

const bySessionPriority = (left: AuthClientSession, right: AuthClientSession) => {
  const leftCanManage = left.scopes.includes(AuthAccessWriteScope);
  const rightCanManage = right.scopes.includes(AuthAccessWriteScope);
  if (leftCanManage !== rightCanManage) {
    return leftCanManage ? -1 : 1;
  }
  if (left.connected !== right.connected) {
    return left.connected ? -1 : 1;
  }
  return right.issuedAt.epochMilliseconds - left.issuedAt.epochMilliseconds;
};

function toBootstrapExchangeError(
  cause: PairingGrantStore.BootstrapCredentialError,
): ServerAuthInvalidCredentialError | ServerAuthInternalError {
  if (PairingGrantStore.isBootstrapCredentialInternalError(cause)) {
    return new ServerAuthBootstrapCredentialValidationError({ cause });
  }

  return new ServerAuthInvalidCredentialError({
    cause,
  });
}

const rejectMcpClientAudience = <S extends { readonly subject: string }>(session: S) =>
  session.subject === SessionStore.MCP_CLIENT_SUBJECT
    ? Effect.fail(
        new ServerAuthInvalidCredentialError({
          diagnostic: "MCP client sessions are only accepted by the MCP endpoint.",
        }),
      ).pipe(Effect.tap(() => Effect.logWarning("Rejected an MCP client session outside /mcp.")))
    : Effect.succeed(session);

const sessionCredentialFailureReason = (
  cause: SessionStore.SessionCredentialInvalidError,
): EnvironmentAuthCredentialFailureReasonType | undefined => {
  if (cause._tag === "SessionTokenRevokedError" || cause._tag === "WebSocketSessionRevokedError") {
    return "session_revoked";
  }
  if (cause._tag === "SessionTokenExpiredError" || cause._tag === "WebSocketSessionExpiredError") {
    return "session_expired";
  }
  return undefined;
};

export const toSessionVerificationError = (cause: SessionStore.SessionCredentialError) => {
  if (!SessionStore.isSessionCredentialInvalidError(cause)) {
    return new ServerAuthSessionCredentialValidationError({ cause });
  }
  const credentialFailureReason = sessionCredentialFailureReason(cause);
  return new ServerAuthInvalidCredentialError({
    ...(credentialFailureReason === undefined ? {} : { credentialFailureReason }),
    cause,
  });
};

export const mapSessionVerificationErrors = <A, R>(
  effect: Effect.Effect<A, SessionStore.SessionCredentialError, R>,
): Effect.Effect<A, ServerAuthInvalidCredentialError | ServerAuthInternalError, R> =>
  effect.pipe(Effect.mapError(toSessionVerificationError));

export function parseBearerToken(request: HttpServerRequest.HttpServerRequest): string | null {
  const header = request.headers["authorization"];
  if (typeof header !== "string" || !/^Bearer /i.test(header)) {
    return null;
  }
  const token = header.slice(AUTHORIZATION_PREFIX.length).trim();
  return token.length > 0 ? token : null;
}

function parseDpopToken(request: HttpServerRequest.HttpServerRequest): string | null {
  const header = request.headers["authorization"];
  if (typeof header !== "string" || !/^DPoP /i.test(header)) {
    return null;
  }
  const token = header.slice(DPOP_AUTHORIZATION_PREFIX.length).trim();
  return token.length > 0 ? token : null;
}

export function selectRequestCredential(
  request: HttpServerRequest.HttpServerRequest,
  cookieName: string,
  legacyCookieName: string | undefined,
) {
  const cookieToken = request.cookies[cookieName];
  if (cookieToken) {
    return { token: cookieToken, source: "cookie" } as const;
  }

  const bearerToken = parseBearerToken(request);
  if (bearerToken !== null) {
    return { token: bearerToken, source: "bearer" } as const;
  }

  const dpopToken = parseDpopToken(request);
  if (dpopToken !== null) {
    return { token: dpopToken, source: "dpop" } as const;
  }

  const legacyToken = legacyCookieName ? request.cookies[legacyCookieName] : undefined;
  if (legacyToken !== undefined) {
    return { token: legacyToken, source: "legacy-cookie" } as const;
  }

  return undefined;
}

type RequestCredentialSource = NonNullable<ReturnType<typeof selectRequestCredential>>["source"];

export const isBrowserCookieCredential = (source: RequestCredentialSource | "dev-cookie") =>
  source === "cookie" || source === "legacy-cookie" || source === "dev-cookie";

function firstHeaderValue(value: string | undefined): string | undefined {
  const first = value?.split(",")[0]?.trim().toLowerCase();
  return first && first.length > 0 ? first : undefined;
}

// Missing Origin allows same-origin reads and non-browser clients; otherwise require
// same-origin Sec-Fetch-Site, this server's host (including X-Forwarded-Host), or a trusted app origin.
function isBrowserOriginAllowed(
  request: HttpServerRequest.HttpServerRequest,
  trustedOrigins: ReadonlySet<string>,
): boolean {
  const origin = request.headers.origin;
  if (origin === undefined) return true;
  if (request.headers["sec-fetch-site"] === "same-origin") return true;
  if (trustedOrigins.has(origin)) return true;
  let originHost: string;
  try {
    originHost = new URL(origin).host.toLowerCase();
  } catch {
    return false;
  }
  if (originHost === "") return false;
  return (
    originHost === firstHeaderValue(request.headers.host) ||
    originHost === firstHeaderValue(request.headers["x-forwarded-host"])
  );
}

/** @public */
export const make = Effect.gen(function* () {
  const policy = yield* EnvironmentAuthPolicy.EnvironmentAuthPolicy;
  const serverSettings = yield* Effect.serviceOption(ServerSettings.ServerSettingsService);
  const bootstrapCredentials = yield* PairingGrantStore.PairingGrantStore;
  const sessions = yield* SessionStore.SessionStore;
  const secretStore = yield* ServerSecretStore.ServerSecretStore;
  const digest = yield* Digest.Digest;
  const descriptor = yield* policy.getDescriptor();
  const config = yield* ServerConfig.ServerConfig;
  const devAuth = resolveReusableDevAuth(config);
  const managedPolicy = yield* ManagedPolicy.ManagedPolicy;

  const authenticateToken = (
    token: string,
  ): Effect.Effect<
    AuthenticatedSession,
    ServerAuthInvalidCredentialError | ServerAuthInternalError
  > =>
    sessions.verify(token).pipe(
      Effect.tapError((cause) =>
        SessionStore.isSessionCredentialInvalidError(cause)
          ? Effect.logWarning("Rejected authenticated session credential.").pipe(
              Effect.annotateLogs({
                reason: cause.message,
              }),
            )
          : Effect.void,
      ),
      mapSessionVerificationErrors,
      Effect.flatMap(rejectMcpClientAudience),
      Effect.map((session) => ({
        sessionId: session.sessionId,
        subject: session.subject,
        method: session.method,
        scopes: session.scopes,
        ...(session.proofKeyThumbprint ? { proofKeyThumbprint: session.proofKeyThumbprint } : {}),
        ...(session.expiresAt ? { expiresAt: session.expiresAt } : {}),
      })),
    );

  const resolveRequestCredential = (request: HttpServerRequest.HttpServerRequest) => {
    const selectedCredential = selectRequestCredential(
      request,
      sessions.cookieName,
      sessions.legacyCookieName,
    );
    const hasAuthorization = request.headers.authorization !== undefined;
    const devCookieToken = devAuth ? request.cookies[devAuth.cookieName] : undefined;
    return (
      selectedCredential ??
      (!hasAuthorization && devCookieToken !== undefined
        ? { token: devCookieToken, source: "dev-cookie" as const }
        : undefined)
    );
  };

  // Cookies span ports; reject cookie-authenticated requests and sockets from other same-site origins.
  const trustedBrowserOrigins = new Set<string>([
    ...(config.devUrl ? [config.devUrl.origin] : []),
    ...DESKTOP_RENDERER_ORIGINS,
    ...config.devAllowedOrigins,
  ]);

  const authenticateRequest = (
    request: HttpServerRequest.HttpServerRequest,
  ): Effect.Effect<AuthenticatedSession, ServerAuthCredentialError | ServerAuthInternalError> => {
    const dpopToken = parseDpopToken(request);
    const credential = resolveRequestCredential(request);
    if (!credential?.token) {
      return Effect.fail(new ServerAuthMissingCredentialError({}));
    }
    if (
      isBrowserCookieCredential(credential.source) &&
      !isBrowserOriginAllowed(request, trustedBrowserOrigins)
    ) {
      return Effect.fail(
        new ServerAuthInvalidCredentialError({
          diagnostic: "Browser sessions are only accepted from the app's own origin.",
        }),
      );
    }
    return authenticateToken(credential.token).pipe(
      Effect.flatMap((session) => {
        if (session.proofKeyThumbprint) {
          if (!dpopToken || dpopToken !== credential.token) {
            return Effect.fail(
              new ServerAuthInvalidCredentialError({
                diagnostic: "DPoP-bound access token requires DPoP authorization.",
                dpopFailureReason: "invalid_proof",
              }),
            );
          }
          return verifyRequestDpopProof({
            request,
            expectedThumbprint: session.proofKeyThumbprint,
            expectedAccessToken: dpopToken,
          }).pipe(
            Effect.provideService(ServerSecretStore.ServerSecretStore, secretStore),
            Effect.provideService(Digest.Digest, digest),
            Effect.as(session),
          );
        }
        if (dpopToken) {
          return Effect.fail(
            new ServerAuthInvalidCredentialError({
              diagnostic: "DPoP authorization requires a proof-bound access token.",
              dpopFailureReason: "invalid_proof",
            }),
          );
        }
        return Effect.succeed(session);
      }),
    );
  };

  const getSessionState: EnvironmentAuth["Service"]["getSessionState"] = (request) =>
    authenticateRequest(request).pipe(
      Effect.map(
        (session) =>
          ({
            authenticated: true,
            auth: descriptor,
            ...authScopeResponse(session.scopes),
            sessionMethod: session.method,
            sessionId: session.sessionId,
            ...(session.expiresAt ? { expiresAt: DateTime.toUtc(session.expiresAt) } : {}),
          }) satisfies AuthSessionState,
      ),
      Effect.catchIf(isServerAuthCredentialError, () =>
        Effect.succeed({
          authenticated: false,
          auth: descriptor,
        } satisfies AuthSessionState),
      ),
      Effect.withSpan("EnvironmentAuth.getSessionState"),
    );

  // CoCode Connect credential issuance, DPoP exchanges and device revocation take turns. Two mints
  // at once would open two requests with one code, and a revoke landing between an exchange
  // spending its credential and trusting the key would be undone by that exchange.
  const connectTrustLock = yield* Semaphore.make(1);

  // Counts "revoke all others" runs. An exchange or sign-in approval that began before a run
  // issues its session here, under the lock the run holds, so it cannot leave a session behind.
  const otherSessionRevocations = yield* Ref.make(0);
  const issueUnlessOthersRevokedSince = <A, E, R>(since: number, issue: Effect.Effect<A, E, R>) =>
    Ref.get(otherSessionRevocations).pipe(
      Effect.flatMap((count): Effect.Effect<A, E | ServerAuthInvalidCredentialError, R> =>
        count === since
          ? issue
          : Effect.fail(
              new ServerAuthInvalidCredentialError({
                diagnostic: "All other sessions were revoked before this one was issued.",
                credentialFailureReason: "session_revoked",
              }),
            ),
      ),
      connectTrustLock.withPermits(1),
    );

  const createBrowserSession: EnvironmentAuth["Service"]["createBrowserSession"] = Effect.fn(
    "EnvironmentAuth.createBrowserSession",
  )(function* (credential, requestMetadata, previousSessionToken) {
    if (devAuth?.matches(credential)) {
      return yield* sessions.verify(credential).pipe(
        mapSessionVerificationErrors,
        Effect.zipWith(
          DateTime.now,
          (session, now) =>
            ({
              response: {
                authenticated: true,
                ...authScopeResponse(session.scopes),
                sessionMethod: session.method,
                expiresAt: DateTime.toUtc(DateTime.add(now, { days: 30 })),
              } satisfies AuthBrowserSessionResult,
              sessionToken: credential,
              cookieName: devAuth.cookieName,
              expireNormalCookie: true,
            }) satisfies BootstrapExchangeResult,
        ),
        Effect.withSpan("EnvironmentAuth.createBrowserSession"),
      );
    }
    const revocationsAtStart = yield* Ref.get(otherSessionRevocations);
    const previousSession =
      previousSessionToken === undefined
        ? undefined
        : yield* sessions.verify(previousSessionToken).pipe(
            Effect.catchIf(SessionStore.isSessionCredentialInvalidError, () => Effect.void),
            Effect.mapError((cause) => new ServerAuthSessionCredentialValidationError({ cause })),
          );
    const grant = yield* bootstrapCredentials
      .consume(credential)
      .pipe(Effect.mapError(toBootstrapExchangeError));
    const session = yield* issueUnlessOthersRevokedSince(
      revocationsAtStart,
      sessions
        .issue({
          method: "browser-session-cookie",
          subject: grant.subject,
          scopes: grant.scopes,
          ...(previousSession?.method === "browser-session-cookie"
            ? { replaceSessionId: previousSession.sessionId }
            : {}),
          client: {
            ...requestMetadata,
            ...(grant.label ? { label: grant.label } : {}),
          },
        })
        .pipe(Effect.mapError((cause) => new ServerAuthAuthenticatedSessionIssueError({ cause }))),
    );
    return {
      response: {
        authenticated: true,
        ...authScopeResponse(session.scopes),
        sessionMethod: session.method,
        expiresAt: DateTime.toUtc(session.expiresAt),
      } satisfies AuthBrowserSessionResult,
      sessionToken: session.token,
    } satisfies BootstrapExchangeResult;
  });

  const recordConnectRequest = (pairingLinkId: string, client: AuthClientMetadata | undefined) =>
    client === undefined
      ? Effect.void
      : bootstrapCredentials
          .recordConnectRequestClient(pairingLinkId, client)
          .pipe(Effect.mapError((cause) => new ServerAuthConnectDevicesError({ cause })));

  type ResolvedBootstrapGrant = Pick<
    PairingGrantStore.BootstrapGrant,
    "scopes" | "subject" | "label"
  > & {
    readonly method: PairingGrantStore.BootstrapGrant["method"] | "reusable-dev-token";
  };
  const resolveBootstrapGrant = (
    credential: string,
    input?: {
      readonly proofKeyThumbprint?: string;
      readonly requestedScopes?: ReadonlyArray<AuthEnvironmentScope>;
      readonly requiredScopes?: ReadonlyArray<AuthEnvironmentScope>;
      readonly allowedSubject?: string;
      readonly peerLinkAccess?: AuthMcpClientAccess;
      readonly requestMetadata?: AuthClientMetadata;
    },
  ): Effect.Effect<
    ResolvedBootstrapGrant,
    | ServerAuthInvalidCredentialError
    | ServerAuthInternalError
    | ServerAuthScopeNotGrantedError
    | ServerAuthConnectApprovalPendingError
    | ServerAuthConnectApprovalDeniedError
  > => {
    if (!devAuth?.matches(credential)) {
      return bootstrapCredentials.consume(credential, input).pipe(
        Effect.catchTags({
          BootstrapCredentialConnectApprovalPendingError: (pending) =>
            recordConnectRequest(pending.pairingLinkId, input?.requestMetadata).pipe(
              Effect.andThen(Effect.fail(new ServerAuthConnectApprovalPendingError({}))),
            ),
          BootstrapCredentialConnectApprovalDeniedError: () =>
            Effect.fail(new ServerAuthConnectApprovalDeniedError({})),
          BootstrapCredentialScopeNotGrantedError: () =>
            Effect.fail(new ServerAuthScopeNotGrantedError({})),
        }),
        Effect.mapError((cause) =>
          cause._tag === "ServerAuthScopeNotGrantedError" ||
          cause._tag === "ServerAuthConnectApprovalPendingError" ||
          cause._tag === "ServerAuthConnectApprovalDeniedError" ||
          cause._tag === "ServerAuthConnectDevicesError"
            ? cause
            : toBootstrapExchangeError(cause),
        ),
        Effect.filterOrFail(
          (grant) =>
            grant.subject !== CLOUD_CONNECT_SUBJECT || ManagedLimits.allowsConnect(managedPolicy),
          () =>
            new ServerAuthInvalidCredentialError({
              diagnostic: "The managed policy does not allow CoCode Connect.",
            }),
        ),
      );
    }
    return sessions.verify(credential).pipe(
      mapSessionVerificationErrors,
      Effect.filterOrFail(
        (session) =>
          input?.requiredScopes === undefined ||
          input.requiredScopes.every((scope) => session.scopes.includes(scope)),
        () => new ServerAuthScopeNotGrantedError({}),
      ),
      Effect.map(
        (session) =>
          ({
            method: "reusable-dev-token",
            scopes: session.scopes,
            subject: "reusable-dev-token-child",
          }) satisfies ResolvedBootstrapGrant,
      ),
    );
  };

  const toAccessTokenResult = (session: SessionStore.IssuedSession) =>
    DateTime.now.pipe(
      Effect.map(
        (now) =>
          ({
            access_token: session.token,
            issued_token_type: AuthAccessTokenType,
            token_type: session.proofKeyThumbprint ? "DPoP" : "Bearer",
            expires_in: Math.max(
              0,
              Math.floor((session.tokenExpiresAt.epochMilliseconds - now.epochMilliseconds) / 1000),
            ),
            scope: encodeOAuthScope(session.scopes),
          }) satisfies AuthAccessTokenResult,
      ),
    );

  const renewAccessToken: EnvironmentAuth["Service"]["renewAccessToken"] = Effect.fn(
    "EnvironmentAuth.renewAccessToken",
  )(function* (accessToken, proofKeyThumbprint, consumeProof) {
    const session = yield* sessions
      .renew(accessToken, {
        proofKeyThumbprint,
        ttl: RENEWABLE_ACCESS_TOKEN_TTL,
        renewalWindow: RENEWABLE_SESSION_WINDOW,
        consumeProof,
      })
      .pipe(
        Effect.mapError((cause) =>
          isServerAuthCredentialError(cause) || isServerAuthInternalError(cause)
            ? cause
            : toSessionVerificationError(cause),
        ),
      );
    return yield* toAccessTokenResult(session);
  });

  const exchangeBootstrapCredentialForAccessToken: EnvironmentAuth["Service"]["exchangeBootstrapCredentialForAccessToken"] =
    (credential, requestedScopes, requestMetadata, input) => {
      const exchangeSince = (revocationsAtStart: number) =>
        resolveBootstrapGrant(credential, {
          ...input,
          requestMetadata,
          ...(requestedScopes !== undefined ? { requestedScopes } : {}),
        }).pipe(
          // Every CoCode Connect key that gets in is remembered, so turning approval on later
          // keeps the devices already in use and lists them for review.
          Effect.tap((grant) =>
            grant.subject === CLOUD_CONNECT_SUBJECT && input?.proofKeyThumbprint
              ? bootstrapCredentials
                  .trustConnectDevice(input.proofKeyThumbprint, requestMetadata)
                  .pipe(Effect.mapError((cause) => new ServerAuthConnectDevicesError({ cause })))
              : Effect.void,
          ),
          Effect.flatMap((grant) =>
            Effect.gen(function* () {
              const grantedScopes =
                requestedScopes === undefined
                  ? grant.scopes
                  : [...new Set(requestedScopes)].filter((scope) => grant.scopes.includes(scope));
              if (grantedScopes.length === 0) {
                return yield* new ServerAuthScopeNotGrantedError({});
              }
              // Only plain pairing links renew. CoCode Connect, CLI, desktop and peer sessions keep
              // their own lifetimes, so unlinking Connect or rotating a credential still cuts off.
              // During an outage, ConnectRenewal issues a new CoCode Connect session instead.
              const renewable =
                input?.proofKeyThumbprint !== undefined &&
                grant.method === "one-time-token" &&
                grant.subject === PAIRING_LINK_SUBJECT;
              const issue = sessions
                .issue({
                  method: input?.proofKeyThumbprint ? "dpop-access-token" : "bearer-access-token",
                  subject: grant.subject,
                  scopes: grantedScopes,
                  ...(input?.proofKeyThumbprint
                    ? {
                        proofKeyThumbprint: input.proofKeyThumbprint,
                        ttl: renewable
                          ? RENEWABLE_ACCESS_TOKEN_TTL
                          : grant.subject === CLOUD_CONNECT_SUBJECT
                            ? connectSessionTtl(input.proofKeyThumbprint)
                            : Duration.hours(1),
                      }
                    : {}),
                  ...(renewable ? { renewalWindow: RENEWABLE_SESSION_WINDOW } : {}),
                  ...(grant.subject === CLOUD_CONNECT_SUBJECT && input?.connectApproval
                    ? { connectApproval: input.connectApproval }
                    : {}),
                  replaceActiveForSubjectAndMethod: grant.method === "desktop-bootstrap",
                  client: {
                    ...requestMetadata,
                    // A pairing link's label may be a name someone chose. CoCode Connect's is fixed.
                    ...(grant.label &&
                    !(grant.subject === CLOUD_CONNECT_SUBJECT && requestMetadata.label)
                      ? { label: grant.label }
                      : {}),
                  },
                })
                .pipe(
                  Effect.mapError(
                    (cause) => new ServerAuthAuthenticatedAccessTokenIssueError({ cause }),
                  ),
                );
              // A proof-key exchange holds the lock from before it spends its credential.
              return yield* input?.proofKeyThumbprint
                ? issue
                : issueUnlessOthersRevokedSince(revocationsAtStart, issue);
            }),
          ),
          Effect.flatMap(toAccessTokenResult),
          (exchange) =>
            input?.proofKeyThumbprint ? connectTrustLock.withPermits(1)(exchange) : exchange,
        );
      return Ref.get(otherSessionRevocations).pipe(
        Effect.flatMap(exchangeSince),
        Effect.withSpan("EnvironmentAuth.exchangeBootstrapCredentialForAccessToken"),
      );
    };

  const toPairingCredential = (issued: IssuedPairingLink): AuthPairingCredentialResult => ({
    id: issued.id,
    credential: issued.credential,
    ...(issued.label ? { label: issued.label } : {}),
    expiresAt: issued.expiresAt,
  });

  const issuePairingLink = Effect.fn("EnvironmentAuth.issuePairingLink")(
    function* (input: Parameters<EnvironmentAuth["Service"]["createPairingLink"]>[0]) {
      const createdAt = yield* DateTime.now;
      const issued = yield* bootstrapCredentials.issueOneTimeToken({
        scopes: input?.scopes ?? AuthStandardClientScopes,
        subject: input?.subject ?? "one-time-token",
        ...(input?.ttl ? { ttl: input.ttl } : {}),
        ...(input?.label ? { label: input.label } : {}),
        ...(input?.proofKeyThumbprint ? { proofKeyThumbprint: input.proofKeyThumbprint } : {}),
        ...(input?.purpose ? { purpose: input.purpose } : {}),
        ...(input?.mcpApproval ? { mcpApproval: input.mcpApproval } : {}),
        ...(input?.requiresConnectApproval === true ? { requiresConnectApproval: true } : {}),
      });
      return {
        id: issued.id,
        credential: issued.credential,
        scopes: input?.scopes ?? AuthStandardClientScopes,
        subject: input?.mcpApproval
          ? `${MCP_APPROVAL_SUBJECT_PREFIX}${input.mcpApproval}`
          : (input?.subject ?? "one-time-token"),
        ...(issued.label ? { label: issued.label } : {}),
        createdAt: DateTime.toUtc(createdAt),
        expiresAt: DateTime.toUtc(issued.expiresAt),
      } satisfies IssuedPairingLink;
    },
    Effect.mapError((cause) => new ServerAuthPairingLinkCreationError({ cause })),
  );

  const refuseRemotePairing = ManagedLimits.refuseRemoteClients(
    managedPolicy,
    "so this server cannot create pairing links",
  );

  const createPairingLinkLocked = Effect.fnUntraced(function* (
    input: Parameters<EnvironmentAuth["Service"]["createPairingLink"]>[0],
  ) {
    // The startup link is for a browser on this machine; every other link lets a device pair.
    if (input?.purpose !== "startup" && !ManagedLimits.allowsRemoteClients(managedPolicy)) {
      return yield* refuseRemotePairing;
    }
    return yield* issuePairingLink(input);
  });

  const createPairingLink: EnvironmentAuth["Service"]["createPairingLink"] = Effect.fn(
    "EnvironmentAuth.createPairingLink",
  )(function* (input) {
    if (input?.callerSessionId !== undefined) {
      yield* sessions.verifyActive(input.callerSessionId).pipe(mapSessionVerificationErrors);
    }
    return yield* createPairingLinkLocked(input);
  }, connectTrustLock.withPermits(1));

  const listPairingLinks: EnvironmentAuth["Service"]["listPairingLinks"] = (input) =>
    bootstrapCredentials.listActive().pipe(
      Effect.map((pairingLinks) => {
        const excludedSubjects = input?.excludeSubjects ?? [
          INTERNAL_ADMINISTRATIVE_BOOTSTRAP_SUBJECT,
        ];
        return pairingLinks
          .filter(
            (pairingLink) =>
              !excludedSubjects.includes(pairingLink.subject) &&
              !pairingLink.subject.startsWith(MCP_APPROVAL_SUBJECT_PREFIX),
          )
          .map((link) => ({ ...link, ...authScopeResponse(link.scopes) }))
          .toSorted(
            (left, right) => right.createdAt.epochMilliseconds - left.createdAt.epochMilliseconds,
          );
      }),
      Effect.mapError((cause) => new ServerAuthPairingLinksListError({ cause })),
      Effect.withSpan("EnvironmentAuth.listPairingLinks"),
    );

  const revokePairingLink: EnvironmentAuth["Service"]["revokePairingLink"] = (id) =>
    bootstrapCredentials.revoke(id).pipe(
      connectTrustLock.withPermits(1),
      Effect.mapError((cause) => new ServerAuthPairingLinkRevocationError({ cause })),
      Effect.withSpan("EnvironmentAuth.revokePairingLink"),
    );

  const readRequireConnectApproval = Option.match(serverSettings, {
    onNone: () => Effect.succeed<boolean | undefined>(undefined),
    onSome: (settings) =>
      settings.getSettings.pipe(
        Effect.map((current) => current.requireConnectDeviceApproval),
        Effect.orElseSucceed(() => undefined),
      ),
  });

  const issueConnectCredentialLocked = Effect.fnUntraced(function* ({
    proofKeyThumbprint,
    requireApproval,
  }: {
    readonly proofKeyThumbprint: string;
    readonly requireApproval: boolean;
  }) {
    const liveRequireApproval = yield* readRequireConnectApproval;
    const effectiveRequireApproval =
      liveRequireApproval === undefined ? requireApproval : liveRequireApproval;
    const mustWait =
      effectiveRequireApproval &&
      !(yield* bootstrapCredentials
        .isConnectDeviceTrusted(proofKeyThumbprint)
        .pipe(Effect.mapError((cause) => new ServerAuthConnectDevicesError({ cause }))));
    if (mustWait) {
      const pending = yield* bootstrapCredentials
        .findPendingConnect(proofKeyThumbprint)
        .pipe(Effect.mapError((cause) => new ServerAuthConnectDevicesError({ cause })));
      if (Option.isSome(pending)) {
        return { credential: pending.value.credential, expiresAt: pending.value.expiresAt };
      }
    }
    const issued = yield* createPairingLinkLocked({
      scopes: AuthStandardClientScopes,
      subject: CLOUD_CONNECT_SUBJECT,
      ttl: mustWait ? CONNECT_APPROVAL_REQUEST_TTL : CONNECT_CREDENTIAL_TTL,
      label: CONNECT_CREDENTIAL_LABEL,
      proofKeyThumbprint,
      ...(mustWait ? { requiresConnectApproval: true } : {}),
    });
    return { credential: issued.credential, expiresAt: issued.expiresAt };
  });

  const issueConnectCredential: EnvironmentAuth["Service"]["issueConnectCredential"] = Effect.fn(
    "EnvironmentAuth.issueConnectCredential",
  )(function* ({ proofKeyThumbprint, requireApproval, onlyIf = Effect.void }) {
    return yield* onlyIf.pipe(
      Effect.andThen(issueConnectCredentialLocked({ proofKeyThumbprint, requireApproval })),
      connectTrustLock.withPermits(1),
    );
  });

  const approveConnectDevice: EnvironmentAuth["Service"]["approveConnectDevice"] = Effect.fn(
    "EnvironmentAuth.approveConnectDevice",
  )(function* (pairingLinkId) {
    if (!ManagedLimits.allowsConnect(managedPolicy)) {
      return yield* ManagedLimits.refuseConnect(managedPolicy);
    }
    return yield* bootstrapCredentials
      .approveConnectRequest(pairingLinkId)
      .pipe(Effect.mapError((cause) => new ServerAuthConnectDevicesError({ cause })));
  }, connectTrustLock.withPermits(1));

  const releaseWaitingConnectRequestsUnlocked = Effect.suspend(() =>
    bootstrapCredentials.releaseWaitingConnectRequests(),
  ).pipe(Effect.mapError((cause) => new ServerAuthConnectDevicesError({ cause })));

  const releaseWaitingConnectRequests: EnvironmentAuth["Service"]["releaseWaitingConnectRequests"] =
    () =>
      releaseWaitingConnectRequestsUnlocked.pipe(
        connectTrustLock.withPermits(1),
        Effect.withSpan("EnvironmentAuth.releaseWaitingConnectRequests"),
      );

  const reconcileWaitingConnectRequests = Effect.fn(
    "EnvironmentAuth.reconcileWaitingConnectRequests",
  )(function* () {
    const requireApproval = yield* readRequireConnectApproval;
    if (requireApproval !== false) return 0;
    return yield* releaseWaitingConnectRequestsUnlocked;
  }, connectTrustLock.withPermits(1));

  const listConnectDevices: EnvironmentAuth["Service"]["listConnectDevices"] = () =>
    bootstrapCredentials.listConnectDevices().pipe(
      Effect.mapError((cause) => new ServerAuthConnectDevicesError({ cause })),
      Effect.withSpan("EnvironmentAuth.listConnectDevices"),
    );

  const connectRequestsShowingCode: EnvironmentAuth["Service"]["connectRequestsShowingCode"] =
    Effect.fn("EnvironmentAuth.connectRequestsShowingCode")(function* (verificationCode) {
      const wanted = normalizeVerificationCode(verificationCode);
      const links = yield* listPairingLinks();
      return links.flatMap((link) =>
        link.connectDeviceRequest !== undefined &&
        normalizeVerificationCode(link.connectDeviceRequest.verificationCode) === wanted
          ? [link.id]
          : [],
      );
    });

  const connectDevicesShowingCode: EnvironmentAuth["Service"]["connectDevicesShowingCode"] =
    Effect.fn("EnvironmentAuth.connectDevicesShowingCode")(function* (verificationCode) {
      const wanted = normalizeVerificationCode(verificationCode);
      return (yield* listConnectDevices()).filter(
        (device) => normalizeVerificationCode(device.verificationCode) === wanted,
      );
    });

  const revokeConnectDevice: EnvironmentAuth["Service"]["revokeConnectDevice"] = Effect.fn(
    "EnvironmentAuth.revokeConnectDevice",
  )(function* (proofKeyThumbprint) {
    return yield* Effect.gen(function* () {
      const removed = yield* bootstrapCredentials
        .revokeConnectDevice(proofKeyThumbprint)
        .pipe(Effect.mapError((cause) => new ServerAuthConnectDevicesError({ cause })));
      const revokedSessions = yield* sessions
        .revokeByProofKey(proofKeyThumbprint, { subject: CLOUD_CONNECT_SUBJECT })
        .pipe(Effect.mapError((cause) => new ServerAuthSessionRevocationError({ cause })));
      return removed || revokedSessions > 0;
    }).pipe(connectTrustLock.withPermits(1));
  });

  const issueSession: EnvironmentAuth["Service"]["issueSession"] = Effect.fn(
    "EnvironmentAuth.issueSession",
  )(function* (input) {
    const subject = input?.subject ?? DEFAULT_SESSION_SUBJECT;
    if (subject === SessionStore.MCP_CLIENT_SUBJECT) {
      return yield* new ServerAuthReservedSubjectError({});
    }
    const issued = yield* sessions
      .issue({
        subject,
        method: "bearer-access-token",
        scopes: input?.scopes ?? AuthStandardClientScopes,
        client: {
          ...(input?.label ? { label: input.label } : {}),
          deviceType: "bot",
        },
        ...(input?.ttl ? { ttl: input.ttl } : {}),
      })
      .pipe(Effect.mapError((cause) => new ServerAuthSessionTokenIssueError({ cause })));
    return {
      sessionId: issued.sessionId,
      token: issued.token,
      method: "bearer-access-token",
      scopes: issued.scopes,
      subject,
      client: issued.client,
      expiresAt: DateTime.toUtc(issued.expiresAt),
    } satisfies IssuedBearerSession;
  });

  const listSessions: EnvironmentAuth["Service"]["listSessions"] = () =>
    sessions.listActive().pipe(
      Effect.map((activeSessions) => activeSessions.toSorted(bySessionPriority)),
      Effect.mapError((cause) => new ServerAuthSessionsListError({ cause })),
      Effect.withSpan("EnvironmentAuth.listSessions"),
    );

  const revokeSingleSession = (sessionId: AuthSessionId) =>
    sessions.revoke(sessionId).pipe(
      connectTrustLock.withPermits(1),
      Effect.mapError((cause) => new ServerAuthSessionRevocationError({ cause })),
      Effect.withSpan("EnvironmentAuth.revokeSession"),
    );

  const sessionAccessOf = (sessionId: AuthSessionId) =>
    sessions.sessionAccessOf(sessionId).pipe(
      Effect.map(Option.getOrUndefined),
      Effect.mapError((cause) => new ServerAuthSessionRevocationError({ cause })),
    );

  const revokeSession: EnvironmentAuth["Service"]["revokeSession"] = Effect.fn(
    "EnvironmentAuth.revokeSession",
  )(function* (sessionId) {
    const target = yield* sessionAccessOf(sessionId);
    if (target?.subject === CLOUD_CONNECT_SUBJECT && target.proofKeyThumbprint !== undefined) {
      return yield* revokeConnectDevice(target.proofKeyThumbprint);
    }
    return yield* revokeSingleSession(sessionId);
  });

  const revokeOtherSessionsExcept = (sessionId: AuthSessionId) =>
    sessions.revokeAllExcept(sessionId).pipe(
      Effect.mapError((cause) => new ServerAuthOtherSessionsRevocationError({ cause })),
      Effect.withSpan("EnvironmentAuth.revokeOtherSessionsExcept"),
    );

  const issueDirectPairingCredential: EnvironmentAuth["Service"]["issueDirectPairingCredential"] =
    Effect.fn("EnvironmentAuth.issueDirectPairingCredential")(function* (session) {
      if (!ManagedLimits.allowsConnect(managedPolicy)) {
        return yield* ManagedLimits.refuseConnect(managedPolicy);
      }
      const access = yield* sessionAccessOf(session.sessionId);
      const key = session.proofKeyThumbprint;
      if (
        key === undefined ||
        access?.subject !== CLOUD_CONNECT_SUBJECT ||
        access.proofKeyThumbprint !== key ||
        (session.expiresAt !== undefined &&
          session.expiresAt.epochMilliseconds <= (yield* DateTime.now).epochMilliseconds) ||
        !(yield* bootstrapCredentials
          .isConnectDeviceTrusted(key)
          .pipe(Effect.mapError((cause) => new ServerAuthConnectDevicesError({ cause }))))
      ) {
        return yield* new ServerAuthInvalidCredentialError({
          diagnostic: "Direct pairing requires a trusted CoCode Connect device.",
        });
      }
      return toPairingCredential(
        yield* createPairingLinkLocked({
          subject: PAIRING_LINK_SUBJECT,
          scopes: AuthStandardClientScopes,
          proofKeyThumbprint: key,
          ttl: CONNECT_CREDENTIAL_TTL,
        }),
      );
    }, connectTrustLock.withPermits(1));

  const issuePairingCredential = Effect.fn("EnvironmentAuth.issuePairingCredential")(function* (
    input?: Exclude<AuthCreatePairingCredentialInput, { bindToSessionKey: true }>,
    proofKeyThumbprint?: string,
    callerSessionId?: AuthSessionId,
  ) {
    if (input?.purpose === "peer-link") {
      return yield* Effect.gen(function* () {
        if (callerSessionId !== undefined) {
          yield* sessions.verifyActive(callerSessionId).pipe(mapSessionVerificationErrors);
        }
        if (!ManagedLimits.allowsRemoteClients(managedPolicy)) return yield* refuseRemotePairing;
        const issued = yield* bootstrapCredentials
          .issueOneTimeToken({
            scopes: mcpClientScopes(input.access),
            subject: "peer-link",
            peerLinkAccess: input.access,
            ...(proofKeyThumbprint ? { proofKeyThumbprint } : {}),
            ...(input.label === undefined ? {} : { label: input.label }),
          })
          .pipe(Effect.mapError((cause) => new ServerAuthPairingLinkCreationError({ cause })));
        return {
          ...issued,
          expiresAt: DateTime.toUtc(issued.expiresAt),
          purpose: input.purpose,
          access: input.access,
        };
      }).pipe(connectTrustLock.withPermits(1));
    }
    if (input?.access !== undefined) {
      const issued = yield* createPairingLink({
        ...(callerSessionId !== undefined ? { callerSessionId } : {}),
        ...(proofKeyThumbprint ? { proofKeyThumbprint } : {}),
        scopes: mcpClientScopes(input.access),
        subject: "one-time-token",
        mcpApproval: input.access,
        ...(input.label ? { label: input.label } : {}),
      });
      return {
        ...toPairingCredential(issued),
        access: input.access,
      };
    }
    return toPairingCredential(
      yield* createPairingLink({
        ...(callerSessionId !== undefined ? { callerSessionId } : {}),
        ...(proofKeyThumbprint ? { proofKeyThumbprint } : {}),
        scopes: input?.scopes ?? AuthStandardClientScopes,
        subject: "one-time-token",
        ...(input?.label ? { label: input.label } : {}),
      }),
    );
  }) as EnvironmentAuth["Service"]["issuePairingCredential"];

  const issueStartupPairingCredential: EnvironmentAuth["Service"]["issueStartupPairingCredential"] =
    () => {
      const fallback = issuePairingLink({
        scopes: AuthAdministrativeClientScopes,
        subject: INTERNAL_ADMINISTRATIVE_BOOTSTRAP_SUBJECT,
        purpose: "startup",
      }).pipe(Effect.map(toPairingCredential));
      if (!devAuth) {
        return fallback.pipe(Effect.withSpan("EnvironmentAuth.issueStartupPairingCredential"));
      }
      return sessions.verify(devAuth.credential).pipe(
        Effect.map(
          (session) =>
            ({
              id: session.sessionId,
              credential: devAuth.credential,
              label: "Reusable dev token",
              expiresAt: DateTime.toUtc(session.expiresAt ?? REUSABLE_DEV_SESSION_EXPIRES_AT),
            }) satisfies AuthPairingCredentialResult,
        ),
        Effect.catch((cause) =>
          SessionStore.isSessionCredentialInvalidError(cause)
            ? fallback
            : Effect.fail(new ServerAuthPairingLinkCreationError({ cause })),
        ),
        Effect.withSpan("EnvironmentAuth.issueStartupPairingCredential"),
      );
    };

  const listClientSessions: EnvironmentAuth["Service"]["listClientSessions"] = (currentSessionId) =>
    listSessions().pipe(
      Effect.map((clientSessions) =>
        clientSessions.map((clientSession): AuthClientSession => ({
          ...clientSession,
          ...authScopeResponse(clientSession.scopes),
          current: clientSession.sessionId === currentSessionId,
        })),
      ),
      Effect.withSpan("EnvironmentAuth.listClientSessions"),
    );

  const revokeClientSession: EnvironmentAuth["Service"]["revokeClientSession"] = Effect.fn(
    "EnvironmentAuth.revokeClientSession",
  )(function* (currentSessionId, targetSessionId) {
    if (currentSessionId === targetSessionId) {
      return yield* new ServerAuthForbiddenOperationError({});
    }
    const target = yield* sessionAccessOf(targetSessionId);
    if (target?.subject === CLOUD_CONNECT_SUBJECT && target.proofKeyThumbprint !== undefined) {
      const caller = yield* sessionAccessOf(currentSessionId);
      if (caller?.proofKeyThumbprint !== target.proofKeyThumbprint) {
        return yield* revokeConnectDevice(target.proofKeyThumbprint);
      }
    }
    return yield* revokeSingleSession(targetSessionId);
  });

  const revokeOtherClientSessions: EnvironmentAuth["Service"]["revokeOtherClientSessions"] =
    Effect.fn("EnvironmentAuth.revokeOtherClientSessions")(
      function* (currentSessionId, keepProofKeyThumbprint) {
        return yield* Effect.gen(function* () {
          yield* bootstrapCredentials
            .revokeAllExcept(keepProofKeyThumbprint ?? null)
            .pipe(
              Effect.mapError((cause) => new ServerAuthOtherSessionsRevocationError({ cause })),
            );
          return yield* revokeOtherSessionsExcept(currentSessionId);
        }).pipe(
          // Counted last, after unspent links and session rows are gone, so whatever reads the
          // new count can no longer use either.
          Effect.ensuring(Ref.update(otherSessionRevocations, (count) => count + 1)),
          connectTrustLock.withPermits(1),
        );
      },
    );

  const issueStartupPairingUrl: EnvironmentAuth["Service"]["issueStartupPairingUrl"] = (baseUrl) =>
    issueStartupPairingCredential().pipe(
      Effect.map((issued) => {
        const url = new URL(baseUrl);
        url.pathname = "/pair";
        url.searchParams.delete("token");
        url.hash = new URLSearchParams([["token", issued.credential]]).toString();
        return url.toString();
      }),
      Effect.withSpan("EnvironmentAuth.issueStartupPairingUrl"),
    );

  // Only the RPC socket's ticket is bound to the client's proof key. The media
  // routes reuse one ticket across <img>, EventSource and several sockets, and
  // each of those would need its own single-use proof.
  const issueWebSocketTicket: EnvironmentAuth["Service"]["issueWebSocketTicket"] = (
    session,
    input,
  ) =>
    sessions
      .issueWebSocketToken(session.sessionId, {
        ...(input?.use ? { audience: input.use } : {}),
        ...(input?.use === "rpc" && session.proofKeyThumbprint
          ? { proofKeyThumbprint: session.proofKeyThumbprint }
          : {}),
      })
      .pipe(
        Effect.mapError((cause) => new ServerAuthWebSocketTokenIssueError({ cause })),
        Effect.map(
          (issued) =>
            ({
              ticket: Redacted.make(issued.token),
              expiresAt: DateTime.toUtc(issued.expiresAt),
            }) satisfies AuthWebSocketTicketResult,
        ),
        Effect.withSpan("EnvironmentAuth.issueWebSocketTicket"),
      );

  const authenticateHttpRequest: EnvironmentAuth["Service"]["authenticateHttpRequest"] = (
    request,
  ) =>
    authenticateRequest(request).pipe(Effect.withSpan("EnvironmentAuth.authenticateHttpRequest"));

  const authenticateWebSocketUpgrade: EnvironmentAuth["Service"]["authenticateWebSocketUpgrade"] =
    Effect.fn("EnvironmentAuth.authenticateWebSocketUpgrade")(function* (request, use) {
      const url = requestUrl(request);
      if (Option.isSome(url)) {
        const query = yield* decodeWebSocketUpgradeQuery(
          Object.fromEntries(url.value.searchParams),
        ).pipe(Effect.orDie);
        const websocketTicket = query.wsTicket && Redacted.value(query.wsTicket);
        if (websocketTicket && websocketTicket.trim().length > 0) {
          const session = yield* sessions
            .verifyWebSocketToken(websocketTicket)
            .pipe(mapSessionVerificationErrors, Effect.flatMap(rejectMcpClientAudience));
          if (session.audience !== undefined && session.audience !== use) {
            return yield* new ServerAuthInvalidCredentialError({
              diagnostic: `WebSocket ticket was issued for the ${session.audience} route.`,
            });
          }
          if (session.proofKeyThumbprint) {
            // WebSocket clients cannot set headers, so the proof travels in the query.
            // The proof hashes the ticket; consuming its jti prevents replay after first use.
            // Only encrypted transport prevents an active interceptor from racing that use.
            const proof = request.headers.dpop ?? (query.dpop && Redacted.value(query.dpop));
            if (!proof) {
              return yield* new ServerAuthInvalidCredentialError({
                diagnostic: "DPoP-bound WebSocket ticket requires a DPoP proof.",
                dpopFailureReason: "invalid_proof",
              });
            }
            yield* verifyRequestDpopProof({
              request,
              proof,
              expectedThumbprint: session.proofKeyThumbprint,
              expectedAccessToken: websocketTicket,
            }).pipe(
              Effect.provideService(ServerSecretStore.ServerSecretStore, secretStore),
              Effect.provideService(Digest.Digest, digest),
            );
          }
          return {
            sessionId: session.sessionId,
            subject: session.subject,
            method: session.method,
            scopes: session.scopes,
            ...(session.proofKeyThumbprint
              ? { proofKeyThumbprint: session.proofKeyThumbprint }
              : {}),
            ...(session.expiresAt ? { expiresAt: session.expiresAt } : {}),
          };
        }
      }

      return yield* authenticateRequest(request);
    });

  const consumeMcpApprovalCode: EnvironmentAuth["Service"]["consumeMcpApprovalCode"] = (
    code,
    access,
    peerLink = false,
  ) =>
    resolveBootstrapGrant(code.trim(), {
      requiredScopes: mcpClientScopes(access),
      ...(peerLink
        ? { peerLinkAccess: access }
        : { allowedSubject: `${MCP_APPROVAL_SUBJECT_PREFIX}${access}` }),
    }).pipe(
      Effect.catchTags({
        ServerAuthInvalidCredentialError: () =>
          Effect.fail(new ServerAuthMcpApprovalCodeError({ reason: "unknown_or_used" })),
        ServerAuthConnectApprovalPendingError: () =>
          Effect.fail(new ServerAuthMcpApprovalCodeError({ reason: "unknown_or_used" })),
        ServerAuthConnectApprovalDeniedError: () =>
          Effect.fail(new ServerAuthMcpApprovalCodeError({ reason: "unknown_or_used" })),
        ServerAuthScopeNotGrantedError: () =>
          Effect.fail(new ServerAuthMcpApprovalCodeError({ reason: "insufficient_scope" })),
      }),
      Effect.flatMap((grant) =>
        grant.method !== "one-time-token" && grant.method !== "reusable-dev-token"
          ? Effect.fail(new ServerAuthMcpApprovalCodeError({ reason: "not_a_pairing_code" }))
          : Effect.succeed(mcpApprovalLevel(grant.subject) ?? access),
      ),
      Effect.withSpan("EnvironmentAuth.consumeMcpApprovalCode"),
    );

  yield* revokePairedClientsThePolicyDisallows(managedPolicy, {
    sessions,
    pairingLinks: bootstrapCredentials,
  });

  if (Option.isSome(serverSettings)) {
    const reconcileRetrySchedule = Schedule.exponential("250 millis").pipe(
      Schedule.modifyDelay(({ duration }) =>
        Effect.succeed(Duration.min(duration, Duration.seconds(5))),
      ),
    );
    const retryReconcileWaiting = reconcileWaitingConnectRequests().pipe(
      Effect.tapError((cause) =>
        Effect.logWarning("Failed to release waiting CoCode Connect requests; retrying", { cause }),
      ),
      Effect.retry({ times: 4, schedule: reconcileRetrySchedule }),
      Effect.catch((cause) =>
        Effect.logWarning("Failed to release waiting CoCode Connect requests", { cause }).pipe(
          Effect.as(0),
        ),
      ),
    );
    // Subscribe before reading startup settings so no true -> false transition is missed.
    const settingsChanges = yield* serverSettings.value.subscribeChanges;
    yield* reconcileWaitingConnectRequests().pipe(
      Effect.catch((cause) =>
        Effect.logWarning(
          "Failed to reconcile waiting CoCode Connect requests on startup; retrying",
          { cause },
        ).pipe(
          Effect.andThen(
            Effect.sleep("250 millis").pipe(
              Effect.andThen(retryReconcileWaiting),
              Effect.forkScoped,
            ),
          ),
          Effect.as(0),
        ),
      ),
    );
    yield* settingsChanges.pipe(
      Stream.runForEach((next) =>
        next.requireConnectDeviceApproval ? Effect.void : retryReconcileWaiting.pipe(Effect.asVoid),
      ),
      Effect.forkScoped({ startImmediately: true }),
    );
  }

  return EnvironmentAuth.of({
    getDescriptor: Effect.fn("EnvironmentAuth.getDescriptor")(function () {
      return Effect.succeed(descriptor);
    }),
    getSessionState,
    createBrowserSession,
    exchangeBootstrapCredentialForAccessToken,
    renewAccessToken,
    createPairingLink,
    issueConnectCredential,
    approveConnectDevice,
    releaseWaitingConnectRequests,
    connectRequestsShowingCode,
    connectDevicesShowingCode,
    listConnectDevices,
    revokeConnectDevice,
    issueDirectPairingCredential,
    issuePairingCredential,
    issueStartupPairingCredential,
    listPairingLinks,
    revokePairingLink,
    issueSession,
    listSessions,
    revokeSession,
    listClientSessions,
    revokeClientSession,
    revokeOtherClientSessions,
    authenticateHttpRequest,
    authenticateWebSocketUpgrade,
    issueWebSocketTicket,
    issueStartupPairingUrl,
    otherSessionRevocationCount: Ref.get(otherSessionRevocations),
    issueUnlessOthersRevokedSince,
    consumeMcpApprovalCode,
  });
});

const isMcpClientAccess = Schema.is(AuthMcpClientAccess);

/** The level an approval code's subject names, or undefined for any other code. */
const mcpApprovalLevel = (subject: string): AuthMcpClientAccess | undefined => {
  const level = subject.startsWith(MCP_APPROVAL_SUBJECT_PREFIX)
    ? subject.slice(MCP_APPROVAL_SUBJECT_PREFIX.length)
    : undefined;
  return isMcpClientAccess(level) ? level : undefined;
};

const LINK_PAIRED_SUBJECTS = { link: "one-time-token", connect: CLOUD_CONNECT_SUBJECT } as const;

/** Revokes paired sessions and unused links the policy no longer allows, on the next start. */
const revokePairedClientsThePolicyDisallows = Effect.fn(
  "EnvironmentAuth.revokePairedClientsThePolicyDisallows",
)(function* (
  policy: ManagedPolicy.ManagedPolicy["Service"],
  stores: {
    readonly sessions: SessionStore.SessionStore["Service"];
    readonly pairingLinks: PairingGrantStore.PairingGrantStore["Service"];
  },
) {
  const remoteAllowed = ManagedLimits.allowsRemoteClients(policy);
  const disallowed = new Set<string>();
  if (!remoteAllowed) disallowed.add(LINK_PAIRED_SUBJECTS.link);
  if (!ManagedLimits.allowsConnect(policy)) disallowed.add(LINK_PAIRED_SUBJECTS.connect);
  if (disallowed.size === 0) return;
  const sessions = (yield* stores.sessions.listActive()).filter(
    (session) =>
      disallowed.has(session.subject) ||
      (!remoteAllowed &&
        session.subject === INTERNAL_ADMINISTRATIVE_BOOTSTRAP_SUBJECT &&
        session.client.ipAddress !== undefined &&
        !isLocalLoopbackHost(session.client.ipAddress)),
  );
  const links = (yield* stores.pairingLinks.listActive()).filter(
    (link) =>
      disallowed.has(link.subject) ||
      (!remoteAllowed && link.subject.startsWith(MCP_APPROVAL_SUBJECT_PREFIX)),
  );
  yield* Effect.forEach(sessions, (session) => stores.sessions.revoke(session.sessionId), {
    discard: true,
  });
  yield* Effect.forEach(links, (link) => stores.pairingLinks.revoke(link.id), { discard: true });
  if (sessions.length > 0 || links.length > 0) {
    yield* Effect.logInfo("Revoked clients the managed policy does not allow.", {
      sessions: sessions.length,
      pairingLinks: links.length,
    });
  }
});

export const layer = Layer.effect(EnvironmentAuth, make).pipe(
  Layer.provideMerge(PairingGrantStore.layer),
  Layer.provideMerge(SessionStore.layer),
  Layer.provideMerge(EnvironmentAuthPolicy.layer),
);

const layerStorage = Layer.mergeAll(ServerSecretStore.layer, SqlitePersistence.layerCliConfig);

export const layerRuntime = layer.pipe(
  Layer.provideMerge(ManagedPolicy.layer),
  Layer.provideMerge(layerStorage),
  Layer.provideMerge(ServerEnvironment.layerIdentity),
);
