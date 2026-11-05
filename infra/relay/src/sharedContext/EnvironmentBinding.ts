import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import { RelayAuthInvalidError, RelayInternalError } from "@cocode/contracts/relay";
import {
  RelaySharedContextEnvironmentAuth,
  SharedContextEnvironmentPrincipal,
  SharedContextRelinkRequiredError,
} from "@cocode/contracts/sharedContextRelay";
import * as EnvironmentCredentials from "../environments/EnvironmentCredentials.ts";

const traceId = Effect.currentParentSpan.pipe(
  Effect.map((span) => span.traceId),
  Effect.orElseSucceed(() => "unavailable"),
);

export const layerSharedContextEnvironmentAuth = Layer.effect(
  RelaySharedContextEnvironmentAuth,
  Effect.gen(function* () {
    const credentials = yield* EnvironmentCredentials.EnvironmentCredentials;
    return {
      environmentBearer: Effect.fn("relay.auth.shared_context_environment")(function* (
        httpEffect,
        { credential },
      ) {
        const outcome = yield* credentials
          .authenticateBound(Redacted.value(credential).trimStart())
          .pipe(
            Effect.catchTags({
              EnvironmentCredentialAuthenticatePersistenceError: () =>
                traceId.pipe(
                  Effect.flatMap((id) =>
                    Effect.fail(
                      new RelayInternalError({
                        code: "internal_error",
                        reason: "persistence_failed",
                        traceId: id,
                      }),
                    ),
                  ),
                ),
            }),
          );
        switch (outcome.kind) {
          case "bound":
            return yield* httpEffect.pipe(
              Effect.provideService(SharedContextEnvironmentPrincipal, outcome.principal),
            );
          case "relink-required":
            return yield* new SharedContextRelinkRequiredError({
              code: "relink_required",
              traceId: yield* traceId,
            });
          case "not-authorized":
            return yield* new RelayAuthInvalidError({
              code: "auth_invalid",
              reason: "not_authorized",
              traceId: yield* traceId,
            });
          default: {
            const unhandled: never = outcome;
            return unhandled;
          }
        }
      }),
    };
  }),
);
