import * as Effect from "effect/Effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import {
  RelayApi,
  RelayAuthInvalidError,
  RelayClientPrincipal,
  RelayInternalError,
} from "@cocode/contracts/relay";
import {
  SharedContextEnvironmentPrincipal,
  SharedContextBindingRevokedError,
  SharedContextSnapshotChangedError,
  SharedContextUploadRejectedError,
  SharedContextNotEnabledError,
  SharedContextRecoveryHoldError,
} from "@cocode/contracts/sharedContextRelay";

import * as SharedContextLedger from "./SharedContextLedger.ts";

const traceId = Effect.currentParentSpan.pipe(
  Effect.map((span) => span.traceId),
  Effect.orElseSucceed(() => "unavailable"),
);

const toAccountHttpError = (
  error: SharedContextLedger.AccountLedgerError,
): Effect.Effect<never, SharedContextRecoveryHoldError | RelayInternalError> =>
  Effect.flatMap(
    traceId,
    (id): Effect.Effect<never, SharedContextRecoveryHoldError | RelayInternalError> => {
      switch (error._tag) {
        case "SharedContextRecoveryHold":
          return Effect.fail(
            new SharedContextRecoveryHoldError({
              code: "recovery_hold",
              reason: error.reason,
              traceId: id,
            }),
          );
        case "SharedContextLedgerPersistenceError":
          return Effect.fail(
            new RelayInternalError({
              code: "internal_error",
              reason: "persistence_failed",
              traceId: id,
            }),
          );
        default: {
          const unhandled: never = error;
          return unhandled;
        }
      }
    },
  );

const toEnvironmentHttpError = (
  error: SharedContextLedger.LedgerError,
): Effect.Effect<
  never,
  | SharedContextNotEnabledError
  | SharedContextBindingRevokedError
  | SharedContextSnapshotChangedError
  | SharedContextUploadRejectedError
  | SharedContextRecoveryHoldError
  | RelayInternalError
> => {
  switch (error._tag) {
    case "SharedContextNotEnabled":
      return Effect.flatMap(traceId, (id) =>
        Effect.fail(
          new SharedContextNotEnabledError({ code: "shared_context_not_enabled", traceId: id }),
        ),
      );
    case "SharedContextBindingRevoked":
      return Effect.flatMap(traceId, (id) =>
        Effect.fail(new SharedContextBindingRevokedError({ code: "binding_revoked", traceId: id })),
      );
    case "SharedContextSnapshotChanged":
      return Effect.flatMap(traceId, (id) =>
        Effect.fail(
          new SharedContextSnapshotChangedError({ code: "snapshot_changed", traceId: id }),
        ),
      );
    case "SharedContextUploadRejected":
      return Effect.flatMap(traceId, (id) =>
        Effect.fail(
          new SharedContextUploadRejectedError({
            code: "upload_rejected",
            reason: error.reason,
            ...(error.rejection === undefined ? {} : { rejection: error.rejection }),
            traceId: id,
          }),
        ),
      );
    case "SharedContextRecoveryHold":
    case "SharedContextLedgerPersistenceError":
      return toAccountHttpError(error);
    default: {
      const unhandled: never = error;
      return unhandled;
    }
  }
};

const requireControlActor = Effect.gen(function* () {
  const principal = yield* RelayClientPrincipal;
  return yield* SharedContextLedger.controlActorFrom(principal).pipe(
    Effect.catchTags({
      SchemaError: () =>
        Effect.flatMap(traceId, (id) =>
          Effect.fail(
            new RelayAuthInvalidError({
              code: "auth_invalid",
              reason: "invalid_bearer",
              traceId: id,
            }),
          ),
        ),
    }),
  );
});

export const layerSharedContextAccountApi = HttpApiBuilder.group(
  RelayApi,
  "sharedContextAccount",
  Effect.fnUntraced(function* (handlers) {
    const ledger = yield* SharedContextLedger.SharedContextLedger;
    return handlers
      .handle(
        "control",
        Effect.fn("relay.api.shared_context.control")(function* ({ payload }) {
          const actor = yield* requireControlActor;
          return yield* ledger.control(actor, payload).pipe(Effect.catch(toAccountHttpError));
        }),
      )
      .handle(
        "query",
        Effect.fn("relay.api.shared_context.query")(function* ({ payload }) {
          const actor = yield* requireControlActor;
          return yield* ledger.query(actor, payload.query).pipe(Effect.catch(toAccountHttpError));
        }),
      );
  }),
);

export const layerSharedContextEnvironmentApi = HttpApiBuilder.group(
  RelayApi,
  "sharedContextEnvironment",
  Effect.fnUntraced(function* (handlers) {
    const ledger = yield* SharedContextLedger.SharedContextLedger;
    const env = SharedContextEnvironmentPrincipal;
    return handlers
      .handle("binding", ({ query }) =>
        Effect.flatMap(env, (principal) => ledger.binding(principal, query.cursor ?? null)).pipe(
          Effect.catch(toEnvironmentHttpError),
        ),
      )
      .handle("stageChunk", ({ payload }) =>
        Effect.flatMap(env, (principal) => ledger.stageChunk(principal, payload)).pipe(
          Effect.map((staged) => ({ staged })),
          Effect.catch(toEnvironmentHttpError),
        ),
      )
      .handle("publish", ({ payload }) =>
        Effect.flatMap(env, (principal) => ledger.publish(principal, payload)).pipe(
          Effect.catch(toEnvironmentHttpError),
        ),
      )
      .handle("pull", ({ payload }) =>
        Effect.flatMap(env, (principal) => ledger.pull(principal, payload)).pipe(
          Effect.catch(toEnvironmentHttpError),
        ),
      )
      .handle("snapshot", ({ payload }) =>
        Effect.flatMap(env, (principal) => ledger.snapshot(principal, payload)).pipe(
          Effect.catch(toEnvironmentHttpError),
        ),
      )
      .handle("hydrate", ({ payload }) =>
        Effect.flatMap(env, (principal) => ledger.hydrate(principal, payload)).pipe(
          Effect.catch(toEnvironmentHttpError),
        ),
      )
      .handle("claim", ({ payload }) =>
        Effect.flatMap(env, (principal) => ledger.claim(principal, payload)).pipe(
          Effect.catch(toEnvironmentHttpError),
        ),
      )
      .handle("renewClaim", ({ payload }) =>
        Effect.flatMap(env, (principal) => ledger.renewClaim(principal, payload)).pipe(
          Effect.catch(toEnvironmentHttpError),
        ),
      );
  }),
);
