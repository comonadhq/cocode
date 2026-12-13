import type { EnvironmentId as EnvironmentIdType } from "@cocode/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as Stream from "effect/Stream";
import * as EnvironmentRegistry from "../connection/registry.ts";
import type * as EnvironmentSupervisor from "../connection/supervisor.ts";

export const trackEnvironmentRegistration = Effect.fn("trackEnvironmentRegistration")(function* (
  environmentId: EnvironmentIdType,
) {
  const registry = yield* Effect.serviceOption(EnvironmentRegistry.EnvironmentRegistry);
  if (Option.isNone(registry)) return Effect.succeed(true);
  const registered = SubscriptionRef.get(registry.value.entries).pipe(
    Effect.map((entries) => entries.has(environmentId)),
  );
  return (yield* registered) ? registered : Effect.succeed(true);
});

export function runStreamInEnvironment<A, E, R>(
  environmentId: EnvironmentIdType,
  stream: Stream.Stream<A, E, R>,
): Stream.Stream<
  A,
  E | EnvironmentRegistry.EnvironmentNotRegisteredError,
  EnvironmentRegistry.EnvironmentRegistry | Exclude<R, EnvironmentSupervisor.EnvironmentSupervisor>
> {
  return Stream.unwrap(
    EnvironmentRegistry.EnvironmentRegistry.pipe(
      Effect.map((registry) => registry.runStream(environmentId, stream)),
    ),
  );
}

export function followStreamInEnvironment<A, E, R>(
  environmentId: EnvironmentIdType,
  stream: Stream.Stream<A, E, R>,
  onRemoval?: () => A,
): Stream.Stream<
  A,
  E,
  EnvironmentRegistry.EnvironmentRegistry | Exclude<R, EnvironmentSupervisor.EnvironmentSupervisor>
> {
  return Stream.unwrap(
    EnvironmentRegistry.EnvironmentRegistry.pipe(
      Effect.map((registry) => registry.followStream(environmentId, stream, onRemoval)),
    ),
  );
}
