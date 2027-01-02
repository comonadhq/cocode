import {
  RelayAccessTokenType,
  RelayApi,
  type RelayClientEnvironmentRecord,
  type RelayClientDeviceRecord,
  RelayConnectEnvironmentEndpoint,
  type RelayDeviceRegistrationRequest,
  type RelayDpopAccessTokenResponse,
  RelayDpopAccessTokenScope,
  RelayDpopTokenExchangeGrantType,
  type RelayEnvironmentConnectRequest,
  type RelayEnvironmentConnectResponse,
  type RelayEnvironmentLinkChallengeRequest,
  type RelayEnvironmentLinkChallengeResponse,
  type RelayEnvironmentLinkRequest,
  type RelayEnvironmentLinkResponse,
  type RelayEnvironmentStatusResponse,
  RelayExchangeDpopAccessTokenEndpoint,
  RelayGetEnvironmentStatusEndpoint,
  RelayJwtSubjectTokenType,
  type RelayAgentActivitySnapshotQuery,
  type RelayAgentActivitySnapshotResponse,
  type RelayListEnvironmentsResponse,
  type RelayLiveActivityRegistrationRequest,
  RelayMobileDeviceNotRegisteredError,
  RelayMobileRegistrationScope,
  type RelayOkResponse,
  type RelayHostRequest,
  type RelayHostRequestId,
  type RelayPublicClientId,
  RelayRegisterDeviceEndpoint,
  RelayAgentActivitySnapshotEndpoint,
  RelayRegisterLiveActivityEndpoint,
  RelayProtectedError,
  type RelayProtectedError as RelayProtectedErrorType,
  RelayUnregisterDeviceEndpoint,
} from "@cocode/contracts/relay";
import { encodeOAuthScope, oauthScopeSetEquals } from "@cocode/shared/oauthScope";
import { decodeRelayJwt } from "@cocode/shared/relayJwt";
import { normalizeSecureRelayUrl } from "@cocode/shared/relayUrl";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import type * as HttpMethod from "effect/http/HttpMethod";
import * as HttpApiClient from "effect/http-api/HttpApiClient";
import { NETWORK_BLOCKING_HINT, RELAY_TIMEOUT_HINT } from "../errors/network.ts";
import {
  SuppressionsQuery,
  SuppressionsResult,
  type AccountQuery,
  type AccountQueryResult,
  type ContentDigest,
  type ControlReceipt,
  type DirectAccountControlCommand,
  type IdempotencyKey,
} from "@cocode/contracts/sharedContext";
import { SharedContextRecoveryHoldError } from "@cocode/contracts/sharedContextRelay";
import { relayRequestFailureDetail } from "./errorPresentation.ts";

export interface ManagedRelayDpopProofInput {
  readonly method: HttpMethod.HttpMethod;
  readonly url: string;
  readonly accessToken?: string;
}

export class ManagedRelayDpopKeyLoadError extends Schema.TaggedError<ManagedRelayDpopKeyLoadError>()(
  "ManagedRelayDpopKeyLoadError",
  {
    keyStore: Schema.Literals(["expo-secure-store", "indexed-db"]),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return "Could not load relay DPoP proof key.";
  }
}

export class ManagedRelayDpopProofCreationError extends Schema.TaggedError<ManagedRelayDpopProofCreationError>()(
  "ManagedRelayDpopProofCreationError",
  {
    method: Schema.String,
    url: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Could not create the relay DPoP proof for ${this.method} ${this.url}.`;
  }
}

export const ManagedRelayDpopSignerError = Schema.Union([
  ManagedRelayDpopKeyLoadError,
  ManagedRelayDpopProofCreationError,
]);
export type ManagedRelayDpopSignerError = typeof ManagedRelayDpopSignerError.Type;

export const ManagedRelayRequestAction = Schema.Literals([
  "exchange relay DPoP access token",
  "list relay-managed environments",
  "list relay MCP client snapshots",
  "list relay client devices",
  "remove the phone",
  "load machine requests",
  "add the machine",
  "reject the machine",
  "create relay environment link challenge",
  "link relay environment",
  "unlink relay environment",
  "get relay environment status",
  "connect relay environment",
  "register relay mobile device",
  "unregister relay mobile device",
  "register relay live activity",
  "read relay agent activity snapshot",
]);
export type ManagedRelayRequestAction = typeof ManagedRelayRequestAction.Type;

export const ManagedRelayRequestActivity = Schema.Literals([
  "Relay DPoP access token exchange",
  "Relay environment listing",
  "Relay MCP client listing",
  "Relay client device listing",
  "Removing the phone",
  "Loading machine requests",
  "Adding the machine",
  "Rejecting the machine",
  "Relay environment link challenge",
  "Relay environment linking",
  "Relay environment unlinking",
  "Relay environment status request",
  "Relay environment connection",
  "Relay mobile device registration",
  "Relay mobile device unregistration",
  "Relay Live Activity registration",
  "Relay agent activity snapshot",
  "Shared context control",
  "Shared context query",
]);
export type ManagedRelayRequestActivity = typeof ManagedRelayRequestActivity.Type;

export class ManagedRelayRequestTimeoutError extends Schema.TaggedError<ManagedRelayRequestTimeoutError>()(
  "ManagedRelayRequestTimeoutError",
  {
    activity: ManagedRelayRequestActivity,
    timeoutMs: Schema.Number,
    traceId: Schema.NullOr(Schema.String),
  },
) {
  override get message(): string {
    return `${this.activity} timed out. ${RELAY_TIMEOUT_HINT}`;
  }
}

export class ManagedRelayUrlInvalidError extends Schema.TaggedError<ManagedRelayUrlInvalidError>()(
  "ManagedRelayUrlInvalidError",
  {
    relayUrl: Schema.String,
  },
) {
  override get message(): string {
    return "Relay URL must be a secure absolute HTTPS origin.";
  }
}

export class ManagedRelayRequestFailedError extends Schema.TaggedError<ManagedRelayRequestFailedError>()(
  "ManagedRelayRequestFailedError",
  {
    action: ManagedRelayRequestAction,
    transportFailed: Schema.optionalKey(Schema.Boolean),
    cause: Schema.Defect(),
    relayError: Schema.optional(RelayProtectedError),
    status: Schema.optional(Schema.Number),
    traceId: Schema.optional(Schema.String),
  },
) {
  override get message(): string {
    if (this.transportFailed) return `Could not ${this.action}. ${NETWORK_BLOCKING_HINT}`;
    const detail = relayRequestFailureDetail(this);
    return detail ? `Could not ${this.action}: ${detail}` : `Could not ${this.action}.`;
  }
}

export const SharedContextAccountFailure = Schema.Literals([
  "sign-in-required",
  "relay-unreachable",
  "recovery-hold",
  "relay-failed",
  "unavailable",
]);
export type SharedContextAccountFailure = typeof SharedContextAccountFailure.Type;

export class ManagedRelaySharedContextError extends Schema.TaggedError<ManagedRelaySharedContextError>()(
  "ManagedRelaySharedContextError",
  {
    operation: Schema.Literals(["control", "query"]),
    failure: SharedContextAccountFailure,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    switch (this.failure) {
      case "sign-in-required":
        return "Sign in again to use shared context.";
      case "relay-unreachable":
        return "Shared context could not connect. Try again.";
      case "recovery-hold":
        return "Shared context is paused while account data is checked.";
      case "relay-failed":
        return "Shared context could not complete this request. Try again.";
      case "unavailable":
        return "Shared context is not available yet. Update CoCode and try again.";
      default: {
        const unhandled: never = this.failure;
        return unhandled;
      }
    }
  }
}

const isManagedRelaySharedContextError = Schema.is(ManagedRelaySharedContextError);

export class ManagedRelayAccessTokenScopesUnexpectedError extends Schema.TaggedError<ManagedRelayAccessTokenScopesUnexpectedError>()(
  "ManagedRelayAccessTokenScopesUnexpectedError",
  {
    requestedScopes: Schema.Array(RelayDpopAccessTokenScope),
    grantedScope: Schema.String,
  },
) {
  override get message(): string {
    return "Relay granted unexpected DPoP access token scopes.";
  }
}

export class ManagedRelayTokenProofCreationError extends Schema.TaggedError<ManagedRelayTokenProofCreationError>()(
  "ManagedRelayTokenProofCreationError",
  {
    method: Schema.String,
    url: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return "Could not create relay token DPoP proof.";
  }
}

export class ManagedRelayRequestProofCreationError extends Schema.TaggedError<ManagedRelayRequestProofCreationError>()(
  "ManagedRelayRequestProofCreationError",
  {
    method: Schema.String,
    url: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return "Could not create relay request DPoP proof.";
  }
}

export const ManagedRelayClientError = Schema.Union([
  ManagedRelayUrlInvalidError,
  ManagedRelayRequestFailedError,
  ManagedRelayRequestTimeoutError,
  ManagedRelayAccessTokenScopesUnexpectedError,
  ManagedRelayDpopKeyLoadError,
  ManagedRelayTokenProofCreationError,
  ManagedRelayRequestProofCreationError,
]);
export type ManagedRelayClientError = typeof ManagedRelayClientError.Type;

export const SharedContextAccountClientError = Schema.Union([
  ManagedRelaySharedContextError,
  ManagedRelayUrlInvalidError,
  ManagedRelayRequestTimeoutError,
]);
export type SharedContextAccountClientError = typeof SharedContextAccountClientError.Type;

type RelayHttpRequestError =
  | RelayProtectedErrorType
  | RelayMobileDeviceNotRegisteredError
  | HttpClientError.HttpClientError
  | Schema.SchemaError;

export class ManagedRelayDpopSigner extends Context.Service<
  ManagedRelayDpopSigner,
  {
    readonly thumbprint: Effect.Effect<string, ManagedRelayDpopKeyLoadError>;
    readonly createProof: (
      input: ManagedRelayDpopProofInput,
    ) => Effect.Effect<string, ManagedRelayDpopProofCreationError>;
  }
>()("@cocode/client-runtime/relay/managedRelay/ManagedRelayDpopSigner") {}

const MANAGED_RELAY_REQUEST_TIMEOUT_MS = 10_000;

export interface ManagedRelayAccessTokenCacheEntry {
  readonly accountId: string;
  readonly clientId: RelayPublicClientId;
  readonly relayUrl: string;
  readonly thumbprint: string;
  readonly scopes: ReadonlyArray<RelayDpopAccessTokenScope>;
  readonly accessToken: string;
  readonly expiresAtMillis: number;
}

export interface ManagedRelayAccessTokenStore {
  readonly load: Effect.Effect<ReadonlyArray<ManagedRelayAccessTokenCacheEntry>>;
  readonly save: (entries: ReadonlyArray<ManagedRelayAccessTokenCacheEntry>) => Effect.Effect<void>;
  readonly clear: Effect.Effect<void>;
}

export interface ManagedRelayAuthorization {
  readonly accessToken: string;
  readonly proof: string;
  readonly thumbprint: string;
}

export interface ManagedRelayClientLayerOptions {
  readonly relayUrl: string;
  readonly clientId: RelayPublicClientId;
  readonly accessTokenStore?: ManagedRelayAccessTokenStore;
}

export class ManagedRelayClient extends Context.Service<
  ManagedRelayClient,
  {
    readonly relayUrl: string;
    readonly sharedContextControl: (input: {
      readonly userAccessToken: string;
      readonly idempotencyKey: IdempotencyKey;
      readonly command: DirectAccountControlCommand;
      readonly reviewedPreviewDigest?: ContentDigest;
    }) => Effect.Effect<ControlReceipt, SharedContextAccountClientError>;
    readonly sharedContextQuery: (input: {
      readonly userAccessToken: string;
      readonly query: AccountQuery;
    }) => Effect.Effect<AccountQueryResult, SharedContextAccountClientError>;
    readonly querySuppressions?: (input: {
      readonly userAccessToken: string;
      readonly query: SuppressionsQuery;
    }) => Effect.Effect<SuppressionsQueryResponse, SharedContextAccountClientError>;
    readonly listEnvironments: (input: {
      readonly clerkToken: string;
    }) => Effect.Effect<RelayListEnvironmentsResponse, ManagedRelayClientError>;
    readonly listDevices: (input: {
      readonly clerkToken: string;
    }) => Effect.Effect<ReadonlyArray<RelayClientDeviceRecord>, ManagedRelayClientError>;
    readonly removeDevice: (input: {
      readonly clerkToken: string;
      readonly deviceId: string;
    }) => Effect.Effect<RelayOkResponse, ManagedRelayClientError>;
    readonly listHostRequests: (input: {
      readonly userAccessToken: string;
    }) => Effect.Effect<ReadonlyArray<RelayHostRequest>, ManagedRelayClientError>;
    readonly approveHostRequest: (input: {
      readonly userAccessToken: string;
      readonly requestId: RelayHostRequestId;
      readonly hostKeyThumbprint: string;
    }) => Effect.Effect<RelayHostRequest, ManagedRelayClientError>;
    readonly rejectHostRequest: (input: {
      readonly userAccessToken: string;
      readonly requestId: RelayHostRequestId;
    }) => Effect.Effect<RelayHostRequest, ManagedRelayClientError>;
    readonly createEnvironmentLinkChallenge: (input: {
      readonly clerkToken: string;
      readonly payload: RelayEnvironmentLinkChallengeRequest;
    }) => Effect.Effect<RelayEnvironmentLinkChallengeResponse, ManagedRelayClientError>;
    readonly linkEnvironment: (input: {
      readonly clerkToken: string;
      readonly payload: RelayEnvironmentLinkRequest;
    }) => Effect.Effect<RelayEnvironmentLinkResponse, ManagedRelayClientError>;
    /** With `linkedAt`, `ok` is false when that link is gone. One made since then stays. */
    readonly unlinkEnvironment: (input: {
      readonly clerkToken: string;
      readonly environmentId: RelayClientEnvironmentRecord["environmentId"];
      readonly linkedAt?: string;
    }) => Effect.Effect<RelayOkResponse, ManagedRelayClientError>;
    readonly getEnvironmentStatus: (input: {
      readonly clerkToken: string;
      readonly scopes: ReadonlyArray<RelayDpopAccessTokenScope>;
      readonly environmentId: RelayClientEnvironmentRecord["environmentId"];
    }) => Effect.Effect<RelayEnvironmentStatusResponse, ManagedRelayClientError>;
    readonly connectEnvironment: (input: {
      readonly clerkToken: string;
      readonly scopes: ReadonlyArray<RelayDpopAccessTokenScope>;
      readonly environmentId: RelayClientEnvironmentRecord["environmentId"];
      readonly deviceId?: string;
    }) => Effect.Effect<RelayEnvironmentConnectResponse, ManagedRelayClientError>;
    readonly registerDevice: (input: {
      readonly clerkToken: string;
      readonly payload: RelayDeviceRegistrationRequest;
    }) => Effect.Effect<RelayOkResponse, ManagedRelayClientError>;
    readonly unregisterDevice: (input: {
      readonly clerkToken: string;
      readonly deviceId: string;
    }) => Effect.Effect<RelayOkResponse, ManagedRelayClientError>;
    readonly registerLiveActivity: (input: {
      readonly clerkToken: string;
      readonly payload: RelayLiveActivityRegistrationRequest;
    }) => Effect.Effect<RelayOkResponse, ManagedRelayClientError>;
    readonly getAgentActivitySnapshot: (
      input: RelayAgentActivitySnapshotQuery & {
        readonly clerkToken: string;
      },
    ) => Effect.Effect<RelayAgentActivitySnapshotResponse, ManagedRelayClientError>;
    readonly resetTokenCache: Effect.Effect<void>;
  }
>()("@cocode/client-runtime/relay/managedRelay/ManagedRelayClient") {}

const SuppressionsQueryEnvelope = Schema.Struct({
  query: SuppressionsQuery,
});

const SuppressionsQueryResponseSchema = Schema.Union([
  SuppressionsResult,
  Schema.TaggedStruct("not-found", {}),
  Schema.TaggedStruct("not-enabled", {}),
]);
export type SuppressionsQueryResponse = typeof SuppressionsQueryResponseSchema.Type;

const SharedContextErrorBody = Schema.Union([RelayProtectedError, SharedContextRecoveryHoldError]);
const decodeSuppressionsResult = HttpClientResponse.schemaBodyJson(SuppressionsQueryResponseSchema);
const decodeSharedContextErrorBody = HttpClientResponse.schemaBodyJson(SharedContextErrorBody);

const isRelayProtectedError = Schema.is(RelayProtectedError);
const isRequestFailure = Schema.is(ManagedRelayRequestFailedError);
const isMissingDevice = Schema.is(RelayMobileDeviceNotRegisteredError);

export function isDeviceNotRegisteredError(error: unknown): boolean {
  return isRequestFailure(error) && isMissingDevice(error.cause);
}

const sharedContextError =
  (operation: "control" | "query", directOnlyControl = false) =>
  (
    cause: RelayHttpRequestError | SharedContextRecoveryHoldError,
  ): ManagedRelaySharedContextError => {
    const status = HttpClientError.isHttpClientError(cause) ? cause.response?.status : undefined;
    const failure =
      cause._tag === "RelayAuthInvalidError"
        ? "sign-in-required"
        : cause._tag === "SharedContextRecoveryHoldError"
          ? "recovery-hold"
          : HttpClientError.isHttpClientError(cause)
            ? status === 404 || status === 501 || (directOnlyControl && status === 400)
              ? "unavailable"
              : cause.reason._tag === "TransportError"
                ? "relay-unreachable"
                : "relay-failed"
            : "relay-failed";
    return new ManagedRelaySharedContextError({ operation, failure, cause });
  };

const TRACEPARENT_TRACE_ID = /^[\da-f]{2}-([\da-f]{32})-[\da-f]{16}-[\da-f]{2}$/i;

function untypedResponseFields(cause: RelayHttpRequestError) {
  const response = HttpClientError.isHttpClientError(cause) ? cause.response : undefined;
  if (!response) return {};
  const traceId = TRACEPARENT_TRACE_ID.exec(response.headers.traceparent ?? "")?.[1];
  return { status: response.status, ...(traceId ? { traceId } : {}) };
}

function relayRequestError(action: ManagedRelayRequestAction) {
  return (cause: RelayHttpRequestError): ManagedRelayClientError =>
    new ManagedRelayRequestFailedError({
      action,
      transportFailed:
        HttpClientError.isHttpClientError(cause) && cause.reason._tag === "TransportError",
      cause,
      ...(isRelayProtectedError(cause)
        ? { relayError: cause, traceId: cause.traceId }
        : untypedResponseFields(cause)),
    });
}

function proofCreationErrorFields(error: ManagedRelayDpopProofCreationError) {
  return {
    method: error.method,
    url: error.url,
    cause: error,
  };
}

const RELAY_FAULT_ERRORS: ReadonlySet<string> = new Set<RelayProtectedErrorType["_tag"]>([
  "RelayInternalError",
  "RelayEnvironmentLinkUnavailableError",
]);

/**
 * The relay gave no decision: it did not answer, could not be reached, or failed (5xx). A host it
 * can't reach is the host's failure.
 * False for every refusal, and for any answer this client does not recognize.
 */
export function isRelayOutage(error: ManagedRelayClientError): boolean {
  if (error._tag === "ManagedRelayRequestTimeoutError") return true;
  if (error._tag !== "ManagedRelayRequestFailedError") return false;
  if (error.relayError !== undefined) return RELAY_FAULT_ERRORS.has(error.relayError._tag);
  return error.status === undefined ? error.transportFailed === true : error.status >= 500;
}

/** The relay says this sign-in or link no longer counts, perhaps in a way only newer clients know. */
export function isRelayRefusal(error: ManagedRelayClientError): boolean {
  if (error._tag !== "ManagedRelayRequestFailedError") return false;
  const { relayError, status } = error;
  if (relayError === undefined) return status === 401 || status === 403;
  return (
    relayError._tag === "RelayAuthInvalidError" ||
    (relayError._tag === "RelayEnvironmentConnectNotAuthorizedError" &&
      relayError.reason === "environment_link_not_found")
  );
}

function isRejectedDpopAccessToken(error: ManagedRelayClientError): boolean {
  return (
    error._tag === "ManagedRelayRequestFailedError" &&
    error.relayError?._tag === "RelayAuthInvalidError" &&
    error.relayError.reason === "invalid_bearer"
  );
}

function timeoutRelayRequest(activity: ManagedRelayRequestActivity) {
  return <A, E, R>(
    effect: Effect.Effect<A, E, R>,
  ): Effect.Effect<A, E | ManagedRelayRequestTimeoutError, R> =>
    effect.pipe(
      Effect.timeoutOption(Duration.millis(MANAGED_RELAY_REQUEST_TIMEOUT_MS)),
      Effect.flatMap(
        Option.match({
          onNone: () =>
            Effect.currentParentSpan.pipe(
              Effect.map((span) => span.traceId),
              Effect.orElseSucceed(() => null),
              Effect.flatMap((traceId) =>
                Effect.fail(
                  new ManagedRelayRequestTimeoutError({
                    activity,
                    timeoutMs: MANAGED_RELAY_REQUEST_TIMEOUT_MS,
                    traceId,
                  }),
                ),
              ),
            ),
          onSome: Effect.succeed,
        }),
      ),
    );
}

function tokenMatches(
  token: ManagedRelayAccessTokenCacheEntry,
  input: {
    readonly accountId: string;
    readonly clientId: RelayPublicClientId;
    readonly relayUrl: string;
    readonly thumbprint: string;
    readonly scopes: ReadonlyArray<RelayDpopAccessTokenScope>;
    readonly nowMillis: number;
  },
): boolean {
  return (
    token.accountId === input.accountId &&
    token.clientId === input.clientId &&
    token.relayUrl === input.relayUrl &&
    token.thumbprint === input.thumbprint &&
    token.expiresAtMillis > input.nowMillis + 5_000 &&
    input.scopes.every((scope) => token.scopes.includes(scope))
  );
}

const relayAccountId = Effect.fn("clientRuntime.managedRelay.relayAccountId")(function* (
  clerkToken: string,
) {
  const claims = yield* decodeRelayJwt(clerkToken).pipe(Effect.option);
  const sub = Option.isSome(claims) ? claims.value.sub : undefined;
  return typeof sub === "string" && sub.length > 0 ? Option.some(sub) : Option.none<string>();
});

function bearerHeaders(clerkToken: string) {
  return { authorization: `Bearer ${clerkToken}` };
}

function dpopHeaders(authorization: ManagedRelayAuthorization) {
  return {
    authorization: `DPoP ${authorization.accessToken}`,
    dpop: authorization.proof,
  };
}

function disabledManagedRelayClient(relayUrl: string): ManagedRelayClient["Service"] {
  const unavailable = (spanName: string) =>
    Effect.fn(spanName)(function* () {
      return yield* new ManagedRelayUrlInvalidError({ relayUrl });
    });
  return ManagedRelayClient.of({
    relayUrl,
    sharedContextControl: unavailable("clientRuntime.managedRelay.sharedContextControl"),
    sharedContextQuery: unavailable("clientRuntime.managedRelay.sharedContextQuery"),
    querySuppressions: unavailable("clientRuntime.managedRelay.querySuppressions"),
    listEnvironments: unavailable("clientRuntime.managedRelay.listEnvironments"),
    listDevices: unavailable("clientRuntime.managedRelay.listDevices"),
    removeDevice: unavailable("clientRuntime.managedRelay.removeDevice"),
    listHostRequests: unavailable("clientRuntime.managedRelay.listHostRequests"),
    approveHostRequest: unavailable("clientRuntime.managedRelay.approveHostRequest"),
    rejectHostRequest: unavailable("clientRuntime.managedRelay.rejectHostRequest"),
    createEnvironmentLinkChallenge: unavailable(
      "clientRuntime.managedRelay.createEnvironmentLinkChallenge",
    ),
    linkEnvironment: unavailable("clientRuntime.managedRelay.linkEnvironment"),
    unlinkEnvironment: unavailable("clientRuntime.managedRelay.unlinkEnvironment"),
    getEnvironmentStatus: unavailable("clientRuntime.managedRelay.getEnvironmentStatus"),
    connectEnvironment: unavailable("clientRuntime.managedRelay.connectEnvironment"),
    registerDevice: unavailable("clientRuntime.managedRelay.registerDevice"),
    unregisterDevice: unavailable("clientRuntime.managedRelay.unregisterDevice"),
    registerLiveActivity: unavailable("clientRuntime.managedRelay.registerLiveActivity"),
    getAgentActivitySnapshot: unavailable("clientRuntime.managedRelay.getAgentActivitySnapshot"),
    resetTokenCache: Effect.void.pipe(
      Effect.withSpan("clientRuntime.managedRelay.resetTokenCache"),
    ),
  });
}

/** @public */
export const make = Effect.fn("ManagedRelayClient.make")(function* (
  options: ManagedRelayClientLayerOptions,
) {
  const relayUrl = normalizeSecureRelayUrl(options.relayUrl);
  if (relayUrl === null) {
    return disabledManagedRelayClient(options.relayUrl);
  }
  const signer = yield* ManagedRelayDpopSigner;
  const httpClient = yield* HttpClient.HttpClient;
  const client = yield* HttpApiClient.make(RelayApi, { baseUrl: relayUrl });
  const serviceScope = yield* Effect.scope;
  const initialTokens = options.accessTokenStore ? yield* options.accessTokenStore.load : [];
  let cache: {
    /** Counts resets, each of which ends the exchanges and requests before it. */
    readonly generation: number;
    readonly tokens: ReadonlyArray<ManagedRelayAccessTokenCacheEntry>;
  } = {
    generation: 0,
    tokens: initialTokens.filter((token) => token.clientId === options.clientId),
  };
  const pendingExchanges = new Set<{
    readonly generation: number;
    readonly accountId: string;
    readonly thumbprint: string;
    readonly scopes: ReadonlyArray<RelayDpopAccessTokenScope>;
    readonly token: Deferred.Deferred<ManagedRelayAccessTokenCacheEntry, ManagedRelayClientError>;
  }>();
  // A save takes the newest tokens once it has the lock, so none writes back what a reset cleared.
  const storeLock = yield* Semaphore.make(1);
  let storedTokens = cache.tokens;
  const saveTokens = storeLock.withPermits(1)(
    Effect.suspend(() => {
      const { tokens } = cache;
      if (options.accessTokenStore === undefined || tokens === storedTokens) return Effect.void;
      storedTokens = tokens;
      return options.accessTokenStore.save(tokens);
    }),
  );
  const urlBuilder = HttpApiClient.urlBuilder(RelayApi, { baseUrl: relayUrl });

  type DpopProofTarget = Pick<ManagedRelayDpopProofInput, "method" | "url">;
  const dpopProofTargets = {
    exchangeAccessToken: (): DpopProofTarget => ({
      method: RelayExchangeDpopAccessTokenEndpoint.method,
      url: urlBuilder.token.exchangeDpopAccessToken(),
    }),
    getEnvironmentStatus: (
      environmentId: RelayClientEnvironmentRecord["environmentId"],
    ): DpopProofTarget => ({
      method: RelayGetEnvironmentStatusEndpoint.method,
      url: urlBuilder.dpopClient.getEnvironmentStatus({ params: { environmentId } }),
    }),
    connectEnvironment: (
      environmentId: RelayClientEnvironmentRecord["environmentId"],
    ): DpopProofTarget => ({
      method: RelayConnectEnvironmentEndpoint.method,
      url: urlBuilder.dpopClient.connectEnvironment({ params: { environmentId } }),
    }),
    registerDevice: (): DpopProofTarget => ({
      method: RelayRegisterDeviceEndpoint.method,
      url: urlBuilder.mobile.registerDevice(),
    }),
    unregisterDevice: (deviceId: string): DpopProofTarget => ({
      method: RelayUnregisterDeviceEndpoint.method,
      url: urlBuilder.mobile.unregisterDevice({ params: { deviceId } }),
    }),
    getAgentActivitySnapshot: (): DpopProofTarget => ({
      method: RelayAgentActivitySnapshotEndpoint.method,
      url: urlBuilder.mobile.getAgentActivitySnapshot({ query: {} }),
    }),
    registerLiveActivity: (): DpopProofTarget => ({
      method: RelayRegisterLiveActivityEndpoint.method,
      url: urlBuilder.mobile.registerLiveActivity(),
    }),
  };

  const exchangeAccessToken = Effect.fn("clientRuntime.managedRelay.exchangeAccessToken")(
    function* (input: {
      readonly clerkToken: string;
      readonly scopes: ReadonlyArray<RelayDpopAccessTokenScope>;
    }) {
      yield* Effect.annotateCurrentSpan({
        "relay.client_id": options.clientId,
        "relay.scopes": input.scopes.join(" "),
      });
      const proof = yield* signer
        .createProof(dpopProofTargets.exchangeAccessToken())
        .pipe(
          Effect.mapError(
            (error) => new ManagedRelayTokenProofCreationError(proofCreationErrorFields(error)),
          ),
        );
      const response = yield* client.token
        .exchangeDpopAccessToken({
          headers: { dpop: proof },
          payload: {
            grant_type: RelayDpopTokenExchangeGrantType,
            subject_token: input.clerkToken,
            subject_token_type: RelayJwtSubjectTokenType,
            requested_token_type: RelayAccessTokenType,
            resource: relayUrl,
            scope: encodeOAuthScope(input.scopes),
            client_id: options.clientId,
          },
        })
        .pipe(
          Effect.mapError(relayRequestError("exchange relay DPoP access token")),
          timeoutRelayRequest("Relay DPoP access token exchange"),
        );
      if (!oauthScopeSetEquals(response.scope, input.scopes)) {
        return yield* new ManagedRelayAccessTokenScopesUnexpectedError({
          requestedScopes: input.scopes,
          grantedScope: response.scope,
        });
      }
      return response;
    },
  );

  /**
   * The exchange under way that covers these scopes, or a new one. Others run beside it. It
   * outlives its callers, because one that gives up must not fail the rest.
   */
  const joinExchange = (
    input: {
      readonly startGeneration: number;
      readonly clerkToken: string;
      readonly scopes: ReadonlyArray<RelayDpopAccessTokenScope>;
      readonly thumbprint: string;
    },
    accountId: string,
    toCacheEntry: (response: RelayDpopAccessTokenResponse) => ManagedRelayAccessTokenCacheEntry,
  ) =>
    Effect.suspend(() => {
      const generation = input.startGeneration;
      for (const pending of pendingExchanges) {
        if (
          pending.generation === generation &&
          pending.accountId === accountId &&
          pending.thumbprint === input.thumbprint &&
          input.scopes.every((scope) => pending.scopes.includes(scope))
        ) {
          return Effect.succeed({ token: pending.token, joined: true });
        }
      }
      const pending = {
        generation,
        accountId,
        thumbprint: input.thumbprint,
        scopes: input.scopes,
        token: Deferred.makeUnsafe<ManagedRelayAccessTokenCacheEntry, ManagedRelayClientError>(),
      };
      pendingExchanges.add(pending);
      return exchangeAccessToken(input).pipe(
        Effect.map(toCacheEntry),
        Effect.tap((token) =>
          Effect.gen(function* () {
            const now = yield* Clock.currentTimeMillis;
            if (cache.generation !== generation) return;
            const active = cache.tokens.filter((entry) => entry.expiresAtMillis > now + 5_000);
            cache = { generation, tokens: [...active, token] };
          }),
        ),
        Effect.onExit((exit) => {
          pendingExchanges.delete(pending);
          return Deferred.done(pending.token, exit);
        }),
        Effect.andThen(saveTokens),
        Effect.interruptible,
        Effect.forkIn(serviceScope, { startImmediately: true }),
        Effect.as({ token: pending.token, joined: false }),
      );
    }).pipe(Effect.uninterruptible);

  const obtainAccessToken = Effect.fn("clientRuntime.managedRelay.obtainAccessToken")(
    function* (input: {
      readonly startGeneration: number;
      readonly clerkToken: string;
      readonly scopes: ReadonlyArray<RelayDpopAccessTokenScope>;
      readonly thumbprint: string;
    }) {
      yield* Effect.annotateCurrentSpan({
        "relay.client_id": options.clientId,
        "relay.scopes": input.scopes.join(" "),
      });
      const nowMillis = yield* Clock.currentTimeMillis;
      const accountId = yield* relayAccountId(input.clerkToken);
      const toCacheEntry = (
        response: RelayDpopAccessTokenResponse,
      ): ManagedRelayAccessTokenCacheEntry => ({
        accountId: Option.getOrElse(accountId, () => ""),
        clientId: options.clientId,
        relayUrl,
        thumbprint: input.thumbprint,
        scopes: input.scopes,
        accessToken: response.access_token,
        expiresAtMillis: nowMillis + response.expires_in * 1_000,
      });
      if (Option.isNone(accountId)) {
        yield* Effect.annotateCurrentSpan({
          "relay.token_cache.result": "bypass",
          "relay.token_cache.bypass_reason": "invalid_subject_token",
        });
        return toCacheEntry(yield* exchangeAccessToken(input));
      }
      const match = {
        accountId: accountId.value,
        clientId: options.clientId,
        relayUrl,
        thumbprint: input.thumbprint,
        scopes: input.scopes,
        nowMillis,
      };
      if (cache.generation !== input.startGeneration) {
        yield* Effect.annotateCurrentSpan({
          "relay.token_cache.result": "bypass",
          "relay.token_cache.bypass_reason": "reset_during_obtain",
        });
        return toCacheEntry(yield* exchangeAccessToken(input));
      }
      const cached = cache.tokens.find((token) => tokenMatches(token, match));
      yield* Effect.annotateCurrentSpan({
        "relay.token_cache.result": cached ? "hit" : "miss",
      });
      if (cached) return cached;
      const join = joinExchange(input, accountId.value, toCacheEntry);
      const { token, joined } = yield* join;
      if (!joined) return yield* Deferred.await(token);
      // It may have hung since before this caller came, so its failure is not this caller's.
      return yield* Deferred.await(token).pipe(
        Effect.catch(() => join.pipe(Effect.flatMap((retry) => Deferred.await(retry.token)))),
      );
    },
  );

  const authorize = Effect.fn("clientRuntime.managedRelay.authorize")(function* (input: {
    readonly startGeneration: number;
    readonly clerkToken: string;
    readonly scopes: ReadonlyArray<RelayDpopAccessTokenScope>;
    readonly target: DpopProofTarget;
  }) {
    yield* Effect.annotateCurrentSpan({
      "relay.client_id": options.clientId,
      "relay.scopes": input.scopes.join(" "),
      "http.request.method": input.target.method,
      "url.full": input.target.url,
    });
    const thumbprint = yield* signer.thumbprint;
    const token = yield* obtainAccessToken({
      startGeneration: input.startGeneration,
      clerkToken: input.clerkToken,
      scopes: input.scopes,
      thumbprint,
    });
    const proof = yield* signer
      .createProof({
        ...input.target,
        accessToken: token.accessToken,
      })
      .pipe(
        Effect.mapError(
          (error) => new ManagedRelayRequestProofCreationError(proofCreationErrorFields(error)),
        ),
      );
    return { accessToken: token.accessToken, proof, thumbprint };
  });

  const invalidateAccessToken = Effect.fn("clientRuntime.managedRelay.invalidateAccessToken")(
    function* (accessToken: string, startGeneration: number) {
      if (cache.generation !== startGeneration) return false;
      const tokens = cache.tokens.filter((token) => token.accessToken !== accessToken);
      if (tokens.length === cache.tokens.length) return false;
      cache = { ...cache, tokens };
      yield* saveTokens;
      return true;
    },
  );

  const runDpopRequest = <A>(
    input: {
      readonly clerkToken: string;
      readonly scopes: ReadonlyArray<RelayDpopAccessTokenScope>;
      readonly target: DpopProofTarget;
    },
    request: (
      authorization: ManagedRelayAuthorization,
    ) => Effect.Effect<A, ManagedRelayClientError>,
  ): Effect.Effect<A, ManagedRelayClientError> => {
    const attempt = (
      startGeneration: number,
      refreshRejectedToken: boolean,
    ): Effect.Effect<A, ManagedRelayClientError> =>
      authorize({ ...input, startGeneration }).pipe(
        Effect.flatMap((authorization) =>
          request(authorization).pipe(
            Effect.catchIf(isRejectedDpopAccessToken, (error) =>
              invalidateAccessToken(authorization.accessToken, startGeneration).pipe(
                Effect.tap((invalidated) =>
                  Effect.annotateCurrentSpan({
                    "relay.token_cache.invalidated": invalidated,
                    "relay.token_cache.invalidation_reason": "invalid_bearer",
                    "relay.token_cache.retry_after_invalidation": refreshRejectedToken,
                  }),
                ),
                Effect.tap((invalidated) =>
                  invalidated && refreshRejectedToken
                    ? Effect.logWarning(
                        "Relay rejected a cached DPoP access token; refreshing it once.",
                      )
                    : Effect.void,
                ),
                Effect.andThen(
                  refreshRejectedToken ? attempt(startGeneration, false) : Effect.fail(error),
                ),
              ),
            ),
          ),
        ),
      );
    return Effect.suspend(() => attempt(cache.generation, true));
  };

  const mobileRegistrationRequest = <A>(
    input: {
      readonly clerkToken: string;
      readonly target: DpopProofTarget;
    },
    request: (
      authorization: ManagedRelayAuthorization,
    ) => Effect.Effect<A, ManagedRelayClientError>,
  ) =>
    runDpopRequest(
      {
        ...input,
        scopes: [RelayMobileRegistrationScope],
      },
      request,
    );

  return ManagedRelayClient.of({
    relayUrl,
    sharedContextControl: Effect.fn("clientRuntime.managedRelay.sharedContextControl")(
      function* (input) {
        const directOnly =
          input.command._tag === "set-thread-capture" ||
          input.command._tag === "rename-shared-project" ||
          input.command._tag === "batch-control";
        return yield* client.sharedContextAccount
          .control({
            headers: bearerHeaders(input.userAccessToken),
            payload: {
              idempotencyKey: input.idempotencyKey,
              command: input.command,
              ...(input.reviewedPreviewDigest === undefined
                ? {}
                : { reviewedPreviewDigest: input.reviewedPreviewDigest }),
            },
          })
          .pipe(
            Effect.mapError(sharedContextError("control", directOnly)),
            timeoutRelayRequest("Shared context control"),
          );
      },
    ),
    sharedContextQuery: Effect.fn("clientRuntime.managedRelay.sharedContextQuery")(
      function* (input) {
        const capabilityGated = input.query._tag === "forget-batch-preview";
        return yield* client.sharedContextAccount
          .query({ headers: bearerHeaders(input.userAccessToken), payload: { query: input.query } })
          .pipe(
            Effect.mapError(sharedContextError("query", capabilityGated)),
            timeoutRelayRequest("Shared context query"),
          );
      },
    ),
    querySuppressions: Effect.fn("clientRuntime.managedRelay.querySuppressions")(function* (input) {
      const request = yield* HttpClientRequest.post(urlBuilder.sharedContextAccount.query(), {
        headers: bearerHeaders(input.userAccessToken),
      }).pipe(
        HttpClientRequest.schemaBodyJson(SuppressionsQueryEnvelope)({ query: input.query }),
        Effect.mapError(
          (cause) =>
            new ManagedRelaySharedContextError({
              operation: "query",
              failure: "relay-failed",
              cause,
            }),
        ),
      );
      return yield* Effect.gen(function* () {
        const response = yield* httpClient.execute(request);
        if (response.status >= 200 && response.status < 300) {
          return yield* decodeSuppressionsResult(response);
        }
        const decodedError = yield* decodeSharedContextErrorBody(response).pipe(Effect.option);
        if (Option.isSome(decodedError)) {
          return yield* decodedError.value;
        }
        if (response.status === 400 || response.status === 404 || response.status === 501) {
          return yield* HttpClientResponse.filterStatusOk(response).pipe(
            Effect.mapError(
              (cause) =>
                new ManagedRelaySharedContextError({
                  operation: "query",
                  failure: "unavailable",
                  cause,
                }),
            ),
            Effect.flatMap(decodeSuppressionsResult),
          );
        }
        return yield* HttpClientResponse.filterStatusOk(response).pipe(
          Effect.flatMap(decodeSuppressionsResult),
        );
      }).pipe(
        Effect.mapError((cause) =>
          isManagedRelaySharedContextError(cause) ? cause : sharedContextError("query")(cause),
        ),
        timeoutRelayRequest("Shared context query"),
      );
    }),
    listEnvironments: Effect.fnUntraced(function* (input) {
      return yield* client.client
        .listEnvironments({ headers: bearerHeaders(input.clerkToken) })
        .pipe(
          Effect.mapError(relayRequestError("list relay-managed environments")),
          timeoutRelayRequest("Relay environment listing"),
        );
    }, Effect.withSpan("clientRuntime.managedRelay.listEnvironments")),
    listDevices: Effect.fnUntraced(function* (input) {
      return yield* client.client
        .listDevicesV2({
          headers: bearerHeaders(input.clerkToken),
        })
        .pipe(
          Effect.map((response) => response.devices),
          Effect.mapError(relayRequestError("list relay client devices")),
          timeoutRelayRequest("Relay client device listing"),
        );
    }, Effect.withSpan("clientRuntime.managedRelay.listDevices")),
    removeDevice: Effect.fnUntraced(function* (input) {
      return yield* client.client
        .removeDevice({
          headers: bearerHeaders(input.clerkToken),
          params: { deviceId: input.deviceId },
        })
        .pipe(
          Effect.mapError(relayRequestError("remove the phone")),
          timeoutRelayRequest("Removing the phone"),
        );
    }, Effect.withSpan("clientRuntime.managedRelay.removeDevice")),
    listHostRequests: Effect.fnUntraced(function* (input) {
      return yield* client.hostRequestClient
        .listHostRequests({ headers: bearerHeaders(input.userAccessToken) })
        .pipe(
          Effect.map((response) => response.requests),
          Effect.mapError(relayRequestError("load machine requests")),
          Effect.catchIf(
            (error) =>
              error._tag === "ManagedRelayRequestFailedError" &&
              error.status === 404 &&
              error.relayError === undefined,
            () => Effect.succeed([]),
          ),
          timeoutRelayRequest("Loading machine requests"),
        );
    }, Effect.withSpan("clientRuntime.managedRelay.listHostRequests")),
    approveHostRequest: Effect.fnUntraced(function* (input) {
      return yield* client.hostRequestClient
        .approveHostRequest({
          headers: bearerHeaders(input.userAccessToken),
          params: { requestId: input.requestId },
          payload: { hostKeyThumbprint: input.hostKeyThumbprint },
        })
        .pipe(
          Effect.mapError(relayRequestError("add the machine")),
          timeoutRelayRequest("Adding the machine"),
        );
    }, Effect.withSpan("clientRuntime.managedRelay.approveHostRequest")),
    rejectHostRequest: Effect.fnUntraced(function* (input) {
      return yield* client.hostRequestClient
        .rejectHostRequest({
          headers: bearerHeaders(input.userAccessToken),
          params: { requestId: input.requestId },
        })
        .pipe(
          Effect.mapError(relayRequestError("reject the machine")),
          timeoutRelayRequest("Rejecting the machine"),
        );
    }, Effect.withSpan("clientRuntime.managedRelay.rejectHostRequest")),
    createEnvironmentLinkChallenge: Effect.fnUntraced(function* (input) {
      return yield* client.client
        .createEnvironmentLinkChallenge({
          headers: bearerHeaders(input.clerkToken),
          payload: input.payload,
        })
        .pipe(
          Effect.mapError(relayRequestError("create relay environment link challenge")),
          timeoutRelayRequest("Relay environment link challenge"),
        );
    }, Effect.withSpan("clientRuntime.managedRelay.createEnvironmentLinkChallenge")),
    linkEnvironment: Effect.fnUntraced(function* (input) {
      return yield* client.client
        .linkEnvironment({
          headers: bearerHeaders(input.clerkToken),
          payload: input.payload,
        })
        .pipe(
          Effect.mapError(relayRequestError("link relay environment")),
          timeoutRelayRequest("Relay environment linking"),
        );
    }, Effect.withSpan("clientRuntime.managedRelay.linkEnvironment")),
    unlinkEnvironment: Effect.fnUntraced(function* (input) {
      return yield* client.client
        .unlinkEnvironment({
          headers: bearerHeaders(input.clerkToken),
          params: { environmentId: input.environmentId },
          query: input.linkedAt === undefined ? {} : { linkedAt: input.linkedAt },
        })
        .pipe(
          Effect.mapError(relayRequestError("unlink relay environment")),
          timeoutRelayRequest("Relay environment unlinking"),
        );
    }, Effect.withSpan("clientRuntime.managedRelay.unlinkEnvironment")),
    getEnvironmentStatus: Effect.fnUntraced(function* (input) {
      yield* Effect.annotateCurrentSpan({
        "environment.id": input.environmentId,
      });
      return yield* runDpopRequest(
        {
          clerkToken: input.clerkToken,
          scopes: input.scopes,
          target: dpopProofTargets.getEnvironmentStatus(input.environmentId),
        },
        (authorization) =>
          client.dpopClient
            .getEnvironmentStatus({
              headers: dpopHeaders(authorization),
              params: { environmentId: input.environmentId },
            })
            .pipe(
              Effect.mapError(relayRequestError("get relay environment status")),
              timeoutRelayRequest("Relay environment status request"),
            ),
      );
    }, Effect.withSpan("clientRuntime.managedRelay.getEnvironmentStatus")),
    connectEnvironment: Effect.fnUntraced(function* (input) {
      yield* Effect.annotateCurrentSpan({
        "environment.id": input.environmentId,
      });
      return yield* runDpopRequest(
        {
          clerkToken: input.clerkToken,
          scopes: input.scopes,
          target: dpopProofTargets.connectEnvironment(input.environmentId),
        },
        (authorization) => {
          const payload: RelayEnvironmentConnectRequest = {
            ...(input.deviceId ? { deviceId: input.deviceId } : {}),
            clientKeyThumbprint: authorization.thumbprint,
          };
          return client.dpopClient
            .connectEnvironment({
              headers: dpopHeaders(authorization),
              params: { environmentId: input.environmentId },
              payload,
            })
            .pipe(
              Effect.mapError(relayRequestError("connect relay environment")),
              timeoutRelayRequest("Relay environment connection"),
            );
        },
      );
    }, Effect.withSpan("clientRuntime.managedRelay.connectEnvironment")),
    registerDevice: Effect.fnUntraced(function* (input) {
      return yield* mobileRegistrationRequest(
        {
          clerkToken: input.clerkToken,
          target: dpopProofTargets.registerDevice(),
        },
        (authorization) =>
          client.mobile
            .registerDevice({
              headers: dpopHeaders(authorization),
              payload: input.payload,
            })
            .pipe(
              Effect.mapError(relayRequestError("register relay mobile device")),
              timeoutRelayRequest("Relay mobile device registration"),
            ),
      );
    }, Effect.withSpan("clientRuntime.managedRelay.registerDevice")),
    unregisterDevice: Effect.fnUntraced(function* (input) {
      return yield* mobileRegistrationRequest(
        {
          clerkToken: input.clerkToken,
          target: dpopProofTargets.unregisterDevice(input.deviceId),
        },
        (authorization) =>
          client.mobile
            .unregisterDevice({
              headers: dpopHeaders(authorization),
              params: { deviceId: input.deviceId },
            })
            .pipe(
              Effect.mapError(relayRequestError("unregister relay mobile device")),
              timeoutRelayRequest("Relay mobile device unregistration"),
            ),
      );
    }, Effect.withSpan("clientRuntime.managedRelay.unregisterDevice")),
    getAgentActivitySnapshot: Effect.fnUntraced(function* (input) {
      return yield* mobileRegistrationRequest(
        {
          clerkToken: input.clerkToken,
          target: dpopProofTargets.getAgentActivitySnapshot(),
        },
        (authorization) =>
          client.mobile
            .getAgentActivitySnapshot({
              query: input.liveActivityEnvironmentId
                ? { liveActivityEnvironmentId: input.liveActivityEnvironmentId }
                : {},
              headers: dpopHeaders(authorization),
            })
            .pipe(
              Effect.mapError(relayRequestError("read relay agent activity snapshot")),
              timeoutRelayRequest("Relay agent activity snapshot"),
            ),
      );
    }, Effect.withSpan("clientRuntime.managedRelay.getAgentActivitySnapshot")),
    registerLiveActivity: Effect.fnUntraced(function* (input) {
      return yield* mobileRegistrationRequest(
        {
          clerkToken: input.clerkToken,
          target: dpopProofTargets.registerLiveActivity(),
        },
        (authorization) =>
          client.mobile
            .registerLiveActivity({
              headers: dpopHeaders(authorization),
              payload: input.payload,
            })
            .pipe(
              Effect.mapError(relayRequestError("register relay live activity")),
              timeoutRelayRequest("Relay Live Activity registration"),
            ),
      );
    }, Effect.withSpan("clientRuntime.managedRelay.registerLiveActivity")),
    resetTokenCache: Effect.suspend(() => {
      const tokens: typeof cache.tokens = [];
      cache = { generation: cache.generation + 1, tokens };
      const clear = Effect.suspend(() => {
        storedTokens = tokens;
        return options.accessTokenStore?.clear ?? Effect.void;
      });
      // A token from after the reset can have been saved before the lock was free.
      return storeLock.withPermits(1)(clear).pipe(Effect.andThen(saveTokens));
    }).pipe(Effect.withSpan("clientRuntime.managedRelay.resetTokenCache")),
  });
});

export const layer = (options: ManagedRelayClientLayerOptions) =>
  Layer.effect(ManagedRelayClient, make(options));
