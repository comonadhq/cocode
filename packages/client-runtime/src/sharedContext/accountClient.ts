import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as HttpApiClient from "effect/http-api/HttpApiClient";
import type {
  AccountQuery,
  AccountQueryResult,
  ControlReceipt,
  IdempotencyKey,
  UserControlCommand,
} from "@cocode/contracts/sharedContext";
import { SharedContextRelayApi } from "@cocode/contracts/sharedContextRelay";

export const AccountClientFailure = Schema.Literals([
  "sign-in-required",
  "relay-unreachable",
  "recovery-hold",
  "relay-failed",
]);
export type AccountClientFailure = typeof AccountClientFailure.Type;

export class SharedContextAccountClientError extends Schema.TaggedError<SharedContextAccountClientError>()(
  "SharedContextAccountClientError",
  {
    operation: Schema.Literals(["control", "query"]),
    failure: AccountClientFailure,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Shared-context ${this.operation} failed: ${this.failure}.`;
  }
}

/**
 * Account controls called straight on the relay with the signed-in user's token.
 * No environment takes part, so every control works while all environments are offline.
 */
export class SharedContextAccountClient extends Context.Service<
  SharedContextAccountClient,
  {
    readonly control: (input: {
      readonly accessToken: string;
      readonly idempotencyKey: IdempotencyKey;
      readonly command: UserControlCommand;
    }) => Effect.Effect<ControlReceipt, SharedContextAccountClientError>;
    readonly query: (input: {
      readonly accessToken: string;
      readonly query: AccountQuery;
    }) => Effect.Effect<AccountQueryResult, SharedContextAccountClientError>;
  }
>()("@cocode/client-runtime/sharedContext/accountClient/SharedContextAccountClient") {}

const classify = (cause: { readonly _tag: string }): AccountClientFailure => {
  switch (cause._tag) {
    case "RelayAuthInvalidError":
      return "sign-in-required";
    case "SharedContextRecoveryHoldError":
      return "recovery-hold";
    case "RelayInternalError":
      return "relay-failed";
    default:
      return "relay-unreachable";
  }
};

const bearer = (accessToken: string) => ({ authorization: `Bearer ${accessToken}` });

export const layer = (relayUrl: string) =>
  Layer.effect(
    SharedContextAccountClient,
    Effect.gen(function* () {
      const client = yield* HttpApiClient.make(SharedContextRelayApi, { baseUrl: relayUrl });
      return SharedContextAccountClient.of({
        control: Effect.fn("clientRuntime.sharedContext.control")(function* (input) {
          return yield* client.sharedContextAccount
            .control({
              headers: bearer(input.accessToken),
              payload: { idempotencyKey: input.idempotencyKey, command: input.command },
            })
            .pipe(
              Effect.mapError(
                (cause) =>
                  new SharedContextAccountClientError({
                    operation: "control",
                    failure: classify(cause),
                    cause,
                  }),
              ),
            );
        }),
        query: Effect.fn("clientRuntime.sharedContext.query")(function* (input) {
          return yield* client.sharedContextAccount
            .query({ headers: bearer(input.accessToken), payload: { query: input.query } })
            .pipe(
              Effect.mapError(
                (cause) =>
                  new SharedContextAccountClientError({
                    operation: "query",
                    failure: classify(cause),
                    cause,
                  }),
              ),
            );
        }),
      });
    }),
  );
