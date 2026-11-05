import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { RelayAuthInvalidError, RelayInternalError } from "@cocode/contracts/relay";
import {
  RelaySharedContextEnvironmentAuth,
  SharedContextEnvironmentPrincipal,
  SharedContextRelinkRequiredError,
} from "@cocode/contracts/sharedContextRelay";

export class EnvironmentBindingPersistenceError extends Schema.TaggedError<EnvironmentBindingPersistenceError>()(
  "EnvironmentBindingPersistenceError",
  {
    stage: Schema.Literals(["hash-token", "lookup-binding"]),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Shared-context environment binding failed during '${this.stage}'`;
  }
}

export type BindingOutcome =
  | { readonly kind: "bound"; readonly principal: SharedContextEnvironmentPrincipal["Service"] }
  | { readonly kind: "relink-required" }
  | { readonly kind: "not-authorized" };

export class EnvironmentBinding extends Context.Service<
  EnvironmentBinding,
  {
    readonly authenticate: (
      token: string,
    ) => Effect.Effect<BindingOutcome, EnvironmentBindingPersistenceError>;
  }
>()("cocode-relay/sharedContext/EnvironmentBinding") {}

const make = Effect.sync(() =>
  EnvironmentBinding.of({
    authenticate: Effect.fn("relay.shared_context.binding.authenticate")(function* (_token) {
      return yield* Effect.die(new Error("EnvironmentBinding.authenticate is not implemented"));
    }),
  }),
);

export const layer = Layer.effect(EnvironmentBinding, make);

const traceId = Effect.currentParentSpan.pipe(
  Effect.map((span) => span.traceId),
  Effect.orElseSucceed(() => "unavailable"),
);

export const layerSharedContextEnvironmentAuth = Layer.effect(
  RelaySharedContextEnvironmentAuth,
  Effect.gen(function* () {
    const binding = yield* EnvironmentBinding;
    return {
      environmentBearer: Effect.fn("relay.auth.shared_context_environment")(function* (
        httpEffect,
        { credential },
      ) {
        const outcome = yield* binding.authenticate(Redacted.value(credential).trimStart()).pipe(
          Effect.catchTags({
            EnvironmentBindingPersistenceError: () =>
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
