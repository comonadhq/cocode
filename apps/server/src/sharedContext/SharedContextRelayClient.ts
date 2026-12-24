import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as Hex from "effect/encoding/Hex";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpApiClient from "effect/http-api/HttpApiClient";
import {
  SharedContextRelayApi,
  SharedContextBindingRevokedError,
  SharedContextRelinkRequiredError,
  SharedContextRecoveryHoldError,
  SharedContextNotEnabledError,
  SharedContextSnapshotChangedError,
  SharedContextUploadRejectedError,
} from "@cocode/contracts/sharedContextRelay";
import { RelayAuthInvalidError, RelayInternalError } from "@cocode/contracts/relay";
import { EnvironmentId, TrimmedNonEmptyString } from "@cocode/contracts/baseSchemas";
import { ContentDigest, PublicationRejection } from "@cocode/contracts/sharedContext";
import type {
  BindingView,
  ClaimRequest,
  ClaimResult,
  HydrateRequest,
  HydrateResult,
  PublicationEnvelope,
  PublicationReceipt,
  PullRequest,
  PullResult,
  RenewClaimRequest,
  RenewClaimResult,
  SnapshotPage,
  SnapshotRequest,
  StagedChunk,
  SyncCursor,
} from "@cocode/contracts/sharedContext";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import {
  CLOUD_LINK_REVOKED,
  RELAY_URL_SECRET,
  RELAY_ENVIRONMENT_CREDENTIAL_SECRET,
} from "../cloud/config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";

export const SHARED_CONTEXT_RELAY_REQUEST_TIMEOUT_MS = 5_000;

export const RelayCallFailure = Schema.Literals([
  "relay-unreachable",
  "authority-revoked",
  "relink-required",
  "not-enabled",
  "recovery-hold",
  "protocol-error",
  "snapshot-changed",
  "policy",
  "capacity",
  "integrity",
  "connection-changed",
]);
export type RelayCallFailure = typeof RelayCallFailure.Type;
export const RelayConnectionStamp = ContentDigest.pipe(
  Schema.brand("SharedContextRelayConnectionStamp"),
);
export type RelayConnectionStamp = typeof RelayConnectionStamp.Type;

export class SharedContextRelayCallError extends Schema.TaggedError<SharedContextRelayCallError>()(
  "SharedContextRelayCallError",
  {
    operation: Schema.String,
    failure: RelayCallFailure,
    rejection: Schema.optional(PublicationRejection),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Shared-context relay call '${this.operation}' failed: ${this.failure}.`;
  }
}

export class SharedContextRelayClient extends Context.Service<
  SharedContextRelayClient,
  {
    readonly connection: Effect.Effect<RelayConnectionStamp | null, SharedContextRelayCallError>;
    readonly binding: (
      cursor: SyncCursor | null,
    ) => Effect.Effect<BindingView, SharedContextRelayCallError>;
    readonly stageChunk: (
      chunk: StagedChunk,
      expected?: RelayConnectionStamp,
    ) => Effect.Effect<boolean, SharedContextRelayCallError>;
    readonly publish: (
      envelope: PublicationEnvelope,
      expected?: RelayConnectionStamp,
    ) => Effect.Effect<PublicationReceipt, SharedContextRelayCallError>;
    readonly pull: (
      request: PullRequest,
      expected?: RelayConnectionStamp,
    ) => Effect.Effect<PullResult, SharedContextRelayCallError>;
    readonly snapshot: (
      request: SnapshotRequest,
      expected?: RelayConnectionStamp,
    ) => Effect.Effect<SnapshotPage, SharedContextRelayCallError>;
    readonly hydrate: (
      request: HydrateRequest,
      expected?: RelayConnectionStamp,
    ) => Effect.Effect<HydrateResult, SharedContextRelayCallError>;
    readonly claim: (
      request: ClaimRequest,
      expected?: RelayConnectionStamp,
    ) => Effect.Effect<ClaimResult, SharedContextRelayCallError>;
    readonly renewClaim: (
      request: RenewClaimRequest,
      expected?: RelayConnectionStamp,
    ) => Effect.Effect<RenewClaimResult, SharedContextRelayCallError>;
  }
>()("cocode/sharedContext/SharedContextRelayClient") {}

type EnvironmentApi = HttpApiClient.ForApi<
  typeof SharedContextRelayApi
>["sharedContextEnvironment"];
type RpcError = Effect.Error<ReturnType<EnvironmentApi["binding"]>>;
const isRelayError = Schema.is(
  Schema.Union([
    SharedContextRelayCallError,
    SharedContextBindingRevokedError,
    SharedContextRelinkRequiredError,
    SharedContextRecoveryHoldError,
    SharedContextNotEnabledError,
    SharedContextSnapshotChangedError,
    SharedContextUploadRejectedError,
    RelayAuthInvalidError,
    RelayInternalError,
  ]),
);
const classifyFailure = (cause: unknown): RelayCallFailure => {
  if (isRelayError(cause)) {
    switch (cause._tag) {
      case "SharedContextRelayCallError":
        return cause.failure;
      case "SharedContextBindingRevokedError":
      case "RelayAuthInvalidError":
        return "authority-revoked";
      case "SharedContextRelinkRequiredError":
        return "relink-required";
      case "SharedContextRecoveryHoldError":
        return "recovery-hold";
      case "SharedContextNotEnabledError":
        return "not-enabled";
      case "SharedContextSnapshotChangedError":
        return "snapshot-changed";
      case "SharedContextUploadRejectedError":
        return cause.reason;
      case "RelayInternalError":
        return "relay-unreachable";
      default: {
        const unhandled: never = cause;
        return unhandled;
      }
    }
  }
  return HttpClientError.isHttpClientError(cause) &&
    (cause.reason._tag === "TransportError" || (cause.response?.status ?? 0) >= 500)
    ? "relay-unreachable"
    : "protocol-error";
};
const classifyRejection = (cause: unknown): PublicationRejection | undefined => {
  if (!isRelayError(cause)) return undefined;
  if (cause._tag === "SharedContextUploadRejectedError") return cause.rejection;
  if (cause._tag === "SharedContextRelayCallError") return cause.rejection;
  return undefined;
};
const Connection = Schema.Struct({
  url: TrimmedNonEmptyString.check(
    Schema.makeFilter((value) => {
      try {
        const url = new URL(value);
        return (
          (url.protocol === "https:" || url.protocol === "http:") &&
          url.username === "" &&
          url.password === "" &&
          url.hash === "" &&
          url.search === ""
        );
      } catch {
        return false;
      }
    }),
  ),
  credential: TrimmedNonEmptyString.check(Schema.isPattern(/^[^\r\n]+$/)),
  environmentId: EnvironmentId,
});
const decodeConnection = Schema.decodeUnknownEffect(Connection);
const encodeConnection = Schema.encodeEffect(Schema.fromJsonString(Connection));
const decodeStamp = Schema.decodeEffect(RelayConnectionStamp);

const make = Effect.gen(function* () {
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const environment = yield* ServerEnvironment.ServerEnvironmentIdentity;
  const digests = yield* Digest.Digest;
  const readConnection = Effect.fn("SharedContextRelayClient.readConnection")(function* (
    operation: string,
  ) {
    const [url, credential, revoked] = yield* Effect.all([
      secrets.get(RELAY_URL_SECRET),
      secrets.get(RELAY_ENVIRONMENT_CREDENTIAL_SECRET),
      secrets.get(CLOUD_LINK_REVOKED),
    ]).pipe(
      Effect.mapError(
        (cause) => new SharedContextRelayCallError({ operation, failure: "protocol-error", cause }),
      ),
    );
    if (Option.isSome(revoked) && new TextDecoder().decode(revoked.value) === "true")
      return yield* new SharedContextRelayCallError({ operation, failure: "authority-revoked" });
    if (
      Option.isNone(url) ||
      Option.isNone(credential) ||
      url.value.length === 0 ||
      credential.value.length === 0
    )
      return null;
    const raw = yield* Effect.try({
      try: () => ({
        url: new TextDecoder("utf-8", { fatal: true }).decode(url.value),
        credential: new TextDecoder("utf-8", { fatal: true }).decode(credential.value),
      }),
      catch: (cause) =>
        new SharedContextRelayCallError({ operation, failure: "protocol-error", cause }),
    });
    const parsed = yield* decodeConnection({
      ...raw,
      environmentId: yield* environment.getEnvironmentId,
    }).pipe(
      Effect.mapError(
        (cause) => new SharedContextRelayCallError({ operation, failure: "protocol-error", cause }),
      ),
    );
    const encoded = yield* encodeConnection(parsed).pipe(
      Effect.mapError(
        (cause) => new SharedContextRelayCallError({ operation, failure: "protocol-error", cause }),
      ),
    );
    const digest = yield* digests
      .digest(Digest.sha256, new TextEncoder().encode(encoded))
      .pipe(
        Effect.mapError(
          (cause) =>
            new SharedContextRelayCallError({ operation, failure: "protocol-error", cause }),
        ),
      );
    const stamp = yield* decodeStamp(Hex.encode(digest)).pipe(
      Effect.mapError(
        (cause) => new SharedContextRelayCallError({ operation, failure: "protocol-error", cause }),
      ),
    );
    return { ...parsed, stamp };
  });
  const invoke = Effect.fn("SharedContextRelayClient.invoke")(function* <A>(
    operation: string,
    expected: RelayConnectionStamp | undefined,
    call: (client: EnvironmentApi) => Effect.Effect<A, RpcError>,
  ): Effect.fn.Return<A, SharedContextRelayCallError> {
    const connection = yield* readConnection(operation);
    if (connection === null)
      return yield* new SharedContextRelayCallError({ operation, failure: "relink-required" });
    if (expected !== undefined && connection.stamp !== expected)
      return yield* new SharedContextRelayCallError({ operation, failure: "connection-changed" });
    const client = yield* HttpApiClient.make(SharedContextRelayApi, {
      baseUrl: connection.url,
      transformClient: HttpClient.mapRequest(
        HttpClientRequest.setHeader("authorization", `Bearer ${connection.credential}`),
      ),
    }).pipe(Effect.provide(FetchHttpClient.layer));
    const outcome = yield* call(client.sharedContextEnvironment).pipe(
      Effect.match({
        onSuccess: (value) => ({ kind: "success" as const, value }),
        onFailure: (cause) => ({
          kind: "failure" as const,
          failure: classifyFailure(cause),
          rejection: classifyRejection(cause),
          cause,
        }),
      }),
      Effect.timeoutOrElse({
        duration: SHARED_CONTEXT_RELAY_REQUEST_TIMEOUT_MS,
        orElse: () =>
          Effect.succeed({
            kind: "failure" as const,
            failure: "relay-unreachable" as const,
            rejection: undefined,
            cause: new Error("The shared-context relay request exceeded its deadline."),
          }),
      }),
    );
    const current = yield* readConnection(operation);
    if (current === null || current.stamp !== connection.stamp)
      return yield* new SharedContextRelayCallError({ operation, failure: "connection-changed" });
    if (outcome.kind === "failure")
      return yield* new SharedContextRelayCallError({
        operation,
        failure: outcome.failure,
        ...(outcome.rejection === undefined ? {} : { rejection: outcome.rejection }),
        cause: outcome.cause,
      });
    return outcome.value;
  });
  return SharedContextRelayClient.of({
    connection: readConnection("connection").pipe(
      Effect.map((connection) => connection?.stamp ?? null),
    ),
    binding: Effect.fn("SharedContextRelayClient.binding")((cursor) =>
      invoke("binding", undefined, (api) =>
        api.binding({ query: cursor === null ? {} : { cursor } }),
      ).pipe(
        Effect.flatMap((binding) =>
          environment.getEnvironmentId.pipe(
            Effect.flatMap((id) =>
              binding.environmentId === id
                ? Effect.succeed(binding)
                : Effect.fail(
                    new SharedContextRelayCallError({
                      operation: "binding",
                      failure: "protocol-error",
                    }),
                  ),
            ),
          ),
        ),
      ),
    ),
    stageChunk: Effect.fn("SharedContextRelayClient.stageChunk")(function* (chunk, expected) {
      return (yield* invoke("stageChunk", expected, (api) => api.stageChunk({ payload: chunk })))
        .staged;
    }),
    publish: Effect.fn("SharedContextRelayClient.publish")((payload, expected) =>
      invoke("publish", expected, (api) => api.publish({ payload })),
    ),
    pull: Effect.fn("SharedContextRelayClient.pull")((payload, expected) =>
      invoke("pull", expected, (api) => api.pull({ payload })),
    ),
    snapshot: Effect.fn("SharedContextRelayClient.snapshot")((payload, expected) =>
      invoke("snapshot", expected, (api) =>
        payload.after === null ? api.snapshot({ payload }) : api.snapshot({ payload }),
      ),
    ),
    hydrate: Effect.fn("SharedContextRelayClient.hydrate")((payload, expected) =>
      invoke("hydrate", expected, (api) => api.hydrate({ payload })),
    ),
    claim: Effect.fn("SharedContextRelayClient.claim")((payload, expected) =>
      invoke("claim", expected, (api) => api.claim({ payload })),
    ),
    renewClaim: Effect.fn("SharedContextRelayClient.renewClaim")((payload, expected) =>
      invoke("renewClaim", expected, (api) => api.renewClaim({ payload })),
    ),
  });
});

export const layer = Layer.effect(SharedContextRelayClient, make);
