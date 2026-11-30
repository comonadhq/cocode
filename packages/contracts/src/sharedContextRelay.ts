import * as Context from "effect/Context";
import * as Schema from "effect/Schema";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as HttpApiMiddleware from "effect/http-api/HttpApiMiddleware";
import * as HttpApiSecurity from "effect/http-api/HttpApiSecurity";
import * as OpenApi from "effect/http-api/OpenApi";

import { EnvironmentId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import {
  RelayAuthInvalidError,
  RelayBearerRequestHeaders,
  RelayClientAuth,
  RelayInternalError,
} from "./relayAuth.ts";
import {
  AccountId,
  AccountQueryEnvelope,
  AccountQueryResult,
  BindingQuery,
  BindingView,
  ClaimRequest,
  ClaimResult,
  ControlReceipt,
  DirectAccountControlEnvelope,
  HydrateRequest,
  HydrateResult,
  PublicationEnvelope,
  PublicationReceipt,
  PublicationRejection,
  PullRequest,
  PullResult,
  RenewClaimRequest,
  RenewClaimResult,
  SnapshotPage,
  SnapshotRequest,
  StagedChunk,
} from "./sharedContext.ts";

/**
 * An environment credential bound to exactly one active account link.
 * Only `RelaySharedContextEnvironmentAuth` provides it. Request bodies never name the account.
 */
export class SharedContextEnvironmentPrincipal extends Context.Service<
  SharedContextEnvironmentPrincipal,
  {
    readonly accountId: AccountId;
    readonly environmentId: EnvironmentId;
    readonly environmentPublicKey: string;
    readonly credentialId: string;
  }
>()("@cocode/contracts/sharedContextRelay/SharedContextEnvironmentPrincipal") {}

export class SharedContextRelinkRequiredError extends Schema.TaggedError<SharedContextRelinkRequiredError>()(
  "SharedContextRelinkRequiredError",
  {
    code: Schema.Literal("relink_required"),
    traceId: TrimmedNonEmptyString,
  },
  { httpApiStatus: 403 },
) {}

export class SharedContextRecoveryHoldError extends Schema.TaggedError<SharedContextRecoveryHoldError>()(
  "SharedContextRecoveryHoldError",
  {
    code: Schema.Literal("recovery_hold"),
    reason: Schema.Literals(["restore-epoch-unverified", "deletion-state-unverified"]),
    traceId: TrimmedNonEmptyString,
  },
  { httpApiStatus: 503 },
) {}

export class SharedContextNotEnabledError extends Schema.TaggedError<SharedContextNotEnabledError>()(
  "SharedContextNotEnabledError",
  {
    code: Schema.Literal("shared_context_not_enabled"),
    traceId: TrimmedNonEmptyString,
  },
  { httpApiStatus: 409 },
) {}

export class SharedContextBindingRevokedError extends Schema.TaggedError<SharedContextBindingRevokedError>()(
  "SharedContextBindingRevokedError",
  { code: Schema.Literal("binding_revoked"), traceId: TrimmedNonEmptyString },
  { httpApiStatus: 403 },
) {}

export class SharedContextSnapshotChangedError extends Schema.TaggedError<SharedContextSnapshotChangedError>()(
  "SharedContextSnapshotChangedError",
  { code: Schema.Literal("snapshot_changed"), traceId: TrimmedNonEmptyString },
  { httpApiStatus: 409 },
) {}

export class SharedContextUploadRejectedError extends Schema.TaggedError<SharedContextUploadRejectedError>()(
  "SharedContextUploadRejectedError",
  {
    code: Schema.Literal("upload_rejected"),
    reason: Schema.Literals(["capacity", "integrity", "policy"]),
    rejection: Schema.optionalKey(PublicationRejection),
    traceId: TrimmedNonEmptyString,
  },
  { httpApiStatus: 409 },
) {}

export class RelaySharedContextEnvironmentAuth extends HttpApiMiddleware.Service<
  RelaySharedContextEnvironmentAuth,
  { provides: SharedContextEnvironmentPrincipal }
>()("RelaySharedContextEnvironmentAuth", {
  error: [RelayAuthInvalidError, SharedContextRelinkRequiredError, RelayInternalError],
  security: {
    environmentBearer: HttpApiSecurity.http({ scheme: "bearer" }).pipe(
      HttpApiSecurity.annotate(
        OpenApi.Description,
        "Relay-issued environment credential that the link transaction bound to one account.",
      ),
    ),
  },
}) {}

const AccountErrors = [
  RelayAuthInvalidError,
  SharedContextRecoveryHoldError,
  RelayInternalError,
] as const;

const EnvironmentErrors = [
  RelayAuthInvalidError,
  SharedContextRelinkRequiredError,
  SharedContextNotEnabledError,
  SharedContextBindingRevokedError,
  SharedContextSnapshotChangedError,
  SharedContextUploadRejectedError,
  SharedContextRecoveryHoldError,
  RelayInternalError,
] as const;

export const SharedContextAccountGroup = HttpApiGroup.make("sharedContextAccount")
  .add(
    HttpApiEndpoint.post("control", "/v1/shared-context/controls", {
      headers: RelayBearerRequestHeaders,
      payload: DirectAccountControlEnvelope,
      success: ControlReceipt,
      error: AccountErrors,
    }).annotate(
      OpenApi.Summary,
      "Apply one protected shared-context control as the signed-in user",
    ),
    HttpApiEndpoint.post("query", "/v1/shared-context/queries", {
      headers: RelayBearerRequestHeaders,
      payload: AccountQueryEnvelope,
      success: AccountQueryResult,
      error: AccountErrors,
    }).annotate(OpenApi.Summary, "Read shared-context state as the signed-in user"),
  )
  .middleware(RelayClientAuth);

export const SharedContextEnvironmentGroup = HttpApiGroup.make("sharedContextEnvironment")
  .add(
    HttpApiEndpoint.get("binding", "/v1/shared-context/environment/binding", {
      query: BindingQuery,
      success: BindingView,
      error: EnvironmentErrors,
    }),
    HttpApiEndpoint.post("stageChunk", "/v1/shared-context/environment/chunks", {
      payload: StagedChunk,
      success: Schema.Struct({ staged: Schema.Boolean }),
      error: EnvironmentErrors,
    }),
    HttpApiEndpoint.post("publish", "/v1/shared-context/environment/publications", {
      payload: PublicationEnvelope,
      success: PublicationReceipt,
      error: EnvironmentErrors,
    }),
    HttpApiEndpoint.post("pull", "/v1/shared-context/environment/changes", {
      payload: PullRequest,
      success: PullResult,
      error: EnvironmentErrors,
    }),
    HttpApiEndpoint.post("snapshot", "/v1/shared-context/environment/snapshot", {
      payload: SnapshotRequest,
      success: SnapshotPage,
      error: EnvironmentErrors,
    }),
    HttpApiEndpoint.post("hydrate", "/v1/shared-context/environment/hydrate", {
      payload: HydrateRequest,
      success: HydrateResult,
      error: EnvironmentErrors,
    }),
    HttpApiEndpoint.post("claim", "/v1/shared-context/environment/claims", {
      payload: ClaimRequest,
      success: ClaimResult,
      error: EnvironmentErrors,
    }),
    HttpApiEndpoint.post("renewClaim", "/v1/shared-context/environment/claims/renew", {
      payload: RenewClaimRequest,
      success: RenewClaimResult,
      error: EnvironmentErrors,
    }),
  )
  .middleware(RelaySharedContextEnvironmentAuth);

export const SharedContextRelayApi = HttpApi.make("SharedContextRelayApi").add(
  SharedContextAccountGroup,
  SharedContextEnvironmentGroup,
);
export type SharedContextRelayApi = typeof SharedContextRelayApi;
