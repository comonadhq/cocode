import { msg } from "gt-i18n";
import { translatableDetail } from "../errors/translatable.ts";
import type { EnvironmentId } from "@cocode/contracts/baseSchemas";
import type {
  RelayClientEnvironmentRecord,
  RelayEnvironmentStatusResponse,
} from "@cocode/contracts/relay";
import { RelayEnvironmentConnectScope, RelayEnvironmentStatusScope } from "@cocode/contracts/relay";
import { decodeRelayJwt } from "@cocode/shared/relayJwt";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as ManagedRelay from "./managedRelay.ts";
import * as ClientCapabilities from "../platform/capabilities.ts";
import * as Connectivity from "../connection/connectivity.ts";
import { mapManagedRelayError } from "../connection/errors.ts";
import { ConnectionBlockedError, type ConnectionAttemptError } from "../connection/model.ts";
import * as ConnectionWakeups from "../connection/wakeups.ts";

export type RelayEnvironmentAvailability = "checking" | "online" | "offline" | "error";

export interface RelayDiscoveredEnvironment {
  readonly environment: RelayClientEnvironmentRecord;
  readonly availability: RelayEnvironmentAvailability;
  readonly status: Option.Option<RelayEnvironmentStatusResponse>;
  readonly error: Option.Option<ConnectionAttemptError>;
}

export interface RelayEnvironmentDiscoveryState {
  readonly environments: ReadonlyMap<string, RelayDiscoveredEnvironment>;
  // Only a loaded account list distinguishes a missing registration from an unknown one.
  readonly listed: boolean;
  readonly refreshing: boolean;
  readonly offline: boolean;
  readonly error: Option.Option<ConnectionAttemptError>;
  // Captured when the refresh starts, before reading credentials or listing.
  readonly relayGeneration?: number;
}

export class RelayEnvironmentDiscovery extends Context.Service<
  RelayEnvironmentDiscovery,
  {
    readonly state: SubscriptionRef.SubscriptionRef<RelayEnvironmentDiscoveryState>;
    /** Lists the account again and checks every machine. */
    readonly refresh: Effect.Effect<void>;
    /** The same when nobody asked for it, which leaves out the machines that are connected. */
    readonly relist: Effect.Effect<void>;
    /** Asks about the tunnel of one listed machine, also while it is connected another way. */
    readonly check: (environmentId: EnvironmentId) => Effect.Effect<void>;
  }
>()("@cocode/client-runtime/relay/discovery/RelayEnvironmentDiscovery") {}

export const EMPTY_RELAY_ENVIRONMENT_DISCOVERY_STATE: RelayEnvironmentDiscoveryState = {
  environments: new Map(),
  listed: false,
  refreshing: false,
  offline: false,
  error: Option.none(),
};

export type RelayEnvironmentRegistration = "registered" | "unregistered" | "unknown";

export function relayEnvironmentRegistration(
  state: RelayEnvironmentDiscoveryState,
  environmentId: string,
): RelayEnvironmentRegistration {
  if (state.environments.has(environmentId)) return "registered";
  return state.listed ? "unregistered" : "unknown";
}

/** CoCode Connect's last word on a machine's tunnel. Null while nobody has asked. */
export const relayTunnelStatus = (
  state: RelayEnvironmentDiscoveryState,
  environmentId: string,
): RelayEnvironmentStatusResponse["status"] | null =>
  Option.getOrNull(state.environments.get(environmentId)?.status ?? Option.none())?.status ?? null;

const sameEndpoint = (
  left: RelayClientEnvironmentRecord["endpoint"],
  right: RelayClientEnvironmentRecord["endpoint"],
) =>
  left.httpBaseUrl === right.httpBaseUrl &&
  left.wsBaseUrl === right.wsBaseUrl &&
  left.providerKind === right.providerKind;

/** CoCode Connect keeps the name from the last link; the host's signed answer has its current one. */
const withSignedLabel = (
  environment: RelayClientEnvironmentRecord,
  status: RelayEnvironmentStatusResponse | undefined,
): RelayClientEnvironmentRecord =>
  status?.descriptor === undefined
    ? environment
    : { ...environment, label: status.descriptor.label };

function validateStatus(
  environment: RelayClientEnvironmentRecord,
  status: RelayEnvironmentStatusResponse,
): Effect.Effect<RelayEnvironmentStatusResponse, ConnectionAttemptError> {
  if (status.environmentId !== environment.environmentId) {
    return Effect.fail(
      new ConnectionBlockedError({
        reason: "configuration",
        ...translatableDetail(msg("Relay returned status for a different environment.")),
      }),
    );
  }
  if (!sameEndpoint(status.endpoint, environment.endpoint)) {
    return Effect.fail(
      new ConnectionBlockedError({
        reason: "configuration",
        ...translatableDetail(msg("Relay returned status for a different environment endpoint.")),
      }),
    );
  }
  if (
    status.descriptor !== undefined &&
    status.descriptor.environmentId !== environment.environmentId
  ) {
    return Effect.fail(
      new ConnectionBlockedError({
        reason: "configuration",
        ...translatableDetail(msg("Relay returned a descriptor for a different environment.")),
      }),
    );
  }
  return Effect.succeed(status);
}

const relayAccountId = Effect.fn("clientRuntime.discovery.relayAccountId")(function* (
  clerkToken: string,
) {
  const claims = yield* decodeRelayJwt(clerkToken).pipe(Effect.option);
  const sub = Option.isSome(claims) ? claims.value.sub : undefined;
  return typeof sub === "string" && sub.length > 0 ? Option.some(sub) : Option.none<string>();
});

const FOCUS_CHECK_COOLDOWN_MS = 30_000;

export interface RelayEnvironmentDiscoveryOptions {
  readonly readRelayGeneration?: Effect.Effect<number>;
  /**
   * Whether this device is connected to a machine, once an attempt under way has ended. Only
   * `refresh` asks CoCode Connect more about those: they are online.
   */
  readonly isConnected?: (environmentId: EnvironmentId) => Effect.Effect<boolean>;
}

/** @public */
export const make = Effect.fn("RelayEnvironmentDiscovery.make")(function* (
  options?: RelayEnvironmentDiscoveryOptions,
) {
  const relay = yield* ManagedRelay.ManagedRelayClient;
  const session = yield* ClientCapabilities.CloudSession;
  const connectivity = yield* Connectivity.Connectivity;
  const wakeups = yield* ConnectionWakeups.ConnectionWakeups;
  const state = yield* SubscriptionRef.make(EMPTY_RELAY_ENVIRONMENT_DISCOVERY_STATE);
  const refreshLock = yield* Semaphore.make(1);
  const registrationCheckRequested = yield* Ref.make(false);
  const focusCheckRequested = yield* Ref.make(false);
  const focusCooldownEndsAtMs = yield* Ref.make(0);
  const focusCheckScheduled = yield* Ref.make(false);
  const hasRefreshed = yield* Ref.make(false);
  const accountGeneration = yield* Ref.make(0);
  const listedOwner = yield* Ref.make<ClientCapabilities.CloudSessionIdentity | undefined>(
    undefined,
  );
  /** The account the last refresh began with. */
  const refreshedIdentity = yield* Ref.make(Option.none<ClientCapabilities.CloudSessionIdentity>());
  const offlineReportFingerprints = yield* Ref.make<ReadonlyMap<string, string>>(new Map());

  const clearOfflineReport = Effect.fn("RelayEnvironmentDiscovery.clearOfflineReport")(function* (
    environmentId: string,
  ) {
    yield* Ref.update(offlineReportFingerprints, (current) => {
      if (!current.has(environmentId)) {
        return current;
      }
      const next = new Map(current);
      next.delete(environmentId);
      return next;
    });
  });

  const updateEnvironment = Effect.fn("RelayEnvironmentDiscovery.updateEnvironment")(function* (
    isCurrent: Effect.Effect<boolean>,
    environmentId: string,
    update: (current: RelayDiscoveredEnvironment) => RelayDiscoveredEnvironment,
  ) {
    if (!(yield* isCurrent)) return;
    yield* SubscriptionRef.update(state, (current) => {
      const entry = current.environments.get(environmentId);
      if (entry === undefined) {
        return current;
      }
      const environments = new Map(current.environments);
      environments.set(environmentId, update(entry));
      return { ...current, environments };
    });
  });

  const refreshStatus = Effect.fn("RelayEnvironmentDiscovery.refreshStatus")(function* (
    isCurrent: Effect.Effect<boolean>,
    clerkToken: string,
    environment: RelayClientEnvironmentRecord,
  ) {
    const result = yield* relay
      .getEnvironmentStatus({
        clerkToken,
        scopes: [RelayEnvironmentStatusScope, RelayEnvironmentConnectScope],
        environmentId: environment.environmentId,
      })
      .pipe(
        Effect.mapError(mapManagedRelayError),
        Effect.flatMap((status) => validateStatus(environment, status)),
        Effect.result,
      );

    if (!(yield* isCurrent)) return;
    if (result._tag === "Success") {
      if (result.success.status === "offline") {
        const fingerprint = `${result.success.endpoint.httpBaseUrl}\n${result.success.error ?? ""}`;
        const shouldReport = yield* Ref.modify(offlineReportFingerprints, (current) => {
          if (current.get(environment.environmentId) === fingerprint) {
            return [false, current];
          }
          return [true, new Map(current).set(environment.environmentId, fingerprint)];
        });
        if (shouldReport) {
          yield* Effect.logWarning("Relay environment health check reported offline", {
            environmentId: result.success.environmentId,
            endpoint: result.success.endpoint.httpBaseUrl,
            message: result.success.error,
            traceId: result.success.traceId,
          });
        }
      } else {
        yield* clearOfflineReport(environment.environmentId);
      }
      yield* updateEnvironment(isCurrent, environment.environmentId, (current) => ({
        ...current,
        environment: withSignedLabel(environment, result.success),
        availability: result.success.status,
        status: Option.some(result.success),
        error: Option.none(),
      }));
      return;
    }

    yield* clearOfflineReport(environment.environmentId);
    yield* updateEnvironment(isCurrent, environment.environmentId, (current) => {
      const moved = !sameEndpoint(current.environment.endpoint, environment.endpoint);
      return {
        ...current,
        ...(moved ? { environment, status: Option.none() } : {}),
        availability: "error",
        error: Option.some(result.failure),
      };
    });
  });

  const beginList = Ref.set(focusCheckRequested, false).pipe(
    Effect.andThen(Ref.set(registrationCheckRequested, false)),
    Effect.andThen(Ref.set(focusCooldownEndsAtMs, 0)),
  );

  // A failed status lookup leaves the cooldown off, so the next focus retries it at once.
  const startFocusCooldown = Effect.fn("RelayEnvironmentDiscovery.startFocusCooldown")(function* (
    generation: number,
  ) {
    if ((yield* Ref.get(accountGeneration)) !== generation) {
      return;
    }
    for (const entry of (yield* SubscriptionRef.get(state)).environments.values()) {
      if (entry.availability === "error") {
        return;
      }
    }
    yield* Ref.set(
      focusCooldownEndsAtMs,
      (yield* Clock.currentTimeMillis) + FOCUS_CHECK_COOLDOWN_MS,
    );
  });

  const checkStatuses = (
    isCurrent: Effect.Effect<boolean>,
    clerkToken: string,
    environments: ReadonlyArray<RelayClientEnvironmentRecord>,
    isConnected: RelayEnvironmentDiscoveryOptions["isConnected"],
  ) =>
    Effect.forEach(
      environments,
      Effect.fnUntraced(function* (environment) {
        const { environmentId } = environment;
        if (isConnected === undefined || !(yield* isConnected(environmentId))) {
          return yield* refreshStatus(isCurrent, clerkToken, environment);
        }
        yield* updateEnvironment(isCurrent, environmentId, (current) => {
          // An answer about the old address says nothing about a new one.
          const status = sameEndpoint(current.environment.endpoint, environment.endpoint)
            ? current.status
            : Option.none();
          return {
            environment: withSignedLabel(environment, Option.getOrUndefined(status)),
            status,
            availability: "online",
            error: Option.none(),
          };
        });
      }),
      { concurrency: "unbounded", discard: true },
    );

  const list = Effect.fn("RelayEnvironmentDiscovery.list")(function* (
    mode: "refresh" | "foreground",
    isConnected: RelayEnvironmentDiscoveryOptions["isConnected"],
  ) {
    if (mode === "foreground" && !(yield* Ref.get(hasRefreshed))) return;
    yield* Ref.set(hasRefreshed, true);
    yield* Ref.set(refreshedIdentity, yield* session.identity);
    if ((yield* connectivity.status) === "offline") {
      yield* SubscriptionRef.update(state, (current) => ({
        ...current,
        refreshing: false,
        offline: true,
      }));
      return;
    }

    const generation = yield* Ref.get(accountGeneration);
    const owner = Option.getOrUndefined(yield* session.identity);
    const registryGeneration = options?.readRelayGeneration;
    const relayGeneration = registryGeneration ? yield* registryGeneration : undefined;
    const isCurrent = Effect.gen(function* () {
      return (
        (yield* Ref.get(accountGeneration)) === generation &&
        Option.getOrUndefined(yield* session.identity) === owner &&
        (!registryGeneration || (yield* registryGeneration) === relayGeneration)
      );
    });
    const previous = yield* SubscriptionRef.get(state);
    const keepRows =
      mode === "foreground" &&
      previous.listed &&
      Option.isNone(previous.error) &&
      owner !== undefined &&
      owner === (yield* Ref.get(listedOwner)) &&
      previous.relayGeneration === relayGeneration;
    if (!keepRows) {
      yield* SubscriptionRef.set(state, {
        ...EMPTY_RELAY_ENVIRONMENT_DISCOVERY_STATE,
        refreshing: owner !== undefined,
        ...(relayGeneration === undefined ? {} : { relayGeneration }),
      });
    }
    if (owner === undefined) return;

    const result = yield* Effect.gen(function* () {
      const token = yield* Effect.result(session.clerkToken);
      if (token._tag === "Failure") {
        const failure = token.failure;
        if (failure._tag === "ConnectionBlockedError" && failure.reason === "authentication")
          return;
        return yield* failure;
      }
      if (!(yield* isCurrent)) return;
      const clerkToken = token.success;
      const accountId = yield* relayAccountId(clerkToken);
      // This list decides which machines the client keeps, so it has to be the signed-in account's.
      if (Option.isNone(accountId) || accountId.value !== owner.accountId) {
        return yield* new ConnectionBlockedError({
          reason: "authentication",
          ...translatableDetail(msg("The CoCode Connect session is unavailable.")),
        });
      }
      yield* beginList;
      const { environments } = yield* relay
        .listEnvironments({ clerkToken })
        .pipe(Effect.mapError(mapManagedRelayError));
      return { clerkToken, environments };
    }).pipe(Effect.result);
    if (!(yield* isCurrent)) {
      if (!keepRows) yield* SubscriptionRef.set(state, EMPTY_RELAY_ENVIRONMENT_DISCOVERY_STATE);
      return;
    }
    if (result._tag === "Failure") {
      if (keepRows) {
        yield* Effect.logDebug("Relay foreground registration check failed", {
          error: result.failure,
        });
      } else {
        yield* SubscriptionRef.update(state, (current) => ({
          ...current,
          refreshing: false,
          error: Option.some(result.failure),
        }));
      }
      return;
    }

    if (result.success === undefined) {
      yield* SubscriptionRef.set(state, EMPTY_RELAY_ENVIRONMENT_DISCOVERY_STATE);
      return;
    }
    const { clerkToken, environments } = result.success;
    const sameSet =
      keepRows &&
      environments.length === previous.environments.size &&
      environments.every(({ environmentId }) => previous.environments.has(environmentId));
    if (!sameSet) {
      const next = new Map<string, RelayDiscoveredEnvironment>();
      for (const environment of environments) {
        next.set(environment.environmentId, {
          environment,
          availability: "checking",
          status: Option.none(),
          error: Option.none(),
        });
      }
      yield* Ref.set(listedOwner, owner);
      yield* SubscriptionRef.update(state, (current) => ({
        ...current,
        environments: next,
        listed: true,
        refreshing: true,
      }));
    }

    yield* checkStatuses(isCurrent, clerkToken, environments, isConnected);
    if (!(yield* isCurrent)) {
      if (!sameSet) yield* SubscriptionRef.set(state, EMPTY_RELAY_ENVIRONMENT_DISCOVERY_STATE);
      return;
    }
    yield* startFocusCooldown(generation);
    if (!sameSet) {
      yield* SubscriptionRef.update(state, (current) => ({ ...current, refreshing: false }));
    }
  });

  const refresh = refreshLock.withPermits(1)(list("refresh", undefined));
  const relist = refreshLock.withPermits(1)(list("refresh", options?.isConnected));
  const checkRegistrations = list("foreground", options?.isConnected);

  const check = Effect.fn("RelayEnvironmentDiscovery.check")(
    function* (environmentId: EnvironmentId) {
      if ((yield* connectivity.status) === "offline") return;
      // A list that is running ends first, and then has the machine.
      const entry = (yield* SubscriptionRef.get(state)).environments.get(environmentId);
      if (entry === undefined) return;
      const generation = yield* Ref.get(accountGeneration);
      const owner = Option.getOrUndefined(yield* session.identity);
      if (owner === undefined) return;
      const isCurrent = Effect.gen(function* () {
        return (
          (yield* Ref.get(accountGeneration)) === generation &&
          Option.getOrUndefined(yield* session.identity) === owner
        );
      });
      yield* refreshStatus(isCurrent, yield* session.clerkToken, entry.environment);
    },
    Effect.catch((error) => Effect.logDebug("Relay tunnel check failed", { error })),
    (self) => refreshLock.withPermits(1)(self),
  );

  const focusCooldownRemainingMs = Effect.gen(function* () {
    const remaining = (yield* Ref.get(focusCooldownEndsAtMs)) - (yield* Clock.currentTimeMillis);
    // Capped so a wall clock set backwards cannot hold focus checks off for longer.
    return Math.max(0, Math.min(remaining, FOCUS_CHECK_COOLDOWN_MS));
  });
  // A wakeup during a running check is answered by one more check once that one finishes. Window
  // focus fires on every switch back to the window, so inside the cooldown its checks wait for
  // the cooldown to end and run as one. Each pass takes its request before it checks, so a check
  // that cannot list ends the loop instead of spinning.
  const runRegistrationChecks: Effect.Effect<void, never, Scope.Scope> = Effect.gen(function* () {
    while (true) {
      if (yield* Ref.getAndSet(registrationCheckRequested, false)) {
        yield* checkRegistrations;
        continue;
      }
      if (!(yield* Ref.get(focusCheckRequested))) {
        return;
      }
      const remaining = yield* focusCooldownRemainingMs;
      if (remaining > 0) {
        if (!(yield* Ref.getAndSet(focusCheckScheduled, true))) {
          yield* Effect.sleep(remaining).pipe(
            Effect.andThen(Ref.set(focusCheckScheduled, false)),
            Effect.andThen(Effect.suspend(() => requestRegistrationChecks)),
            Effect.forkScoped,
          );
        }
        return;
      }
      yield* Ref.set(focusCheckRequested, false);
      yield* checkRegistrations;
    }
  });
  const requestRegistrationChecks = refreshLock.withPermits(1)(runRegistrationChecks);

  yield* connectivity.changes.pipe(
    Stream.changes,
    Stream.runForEach((networkStatus) =>
      networkStatus === "offline"
        ? SubscriptionRef.update(state, (current) => ({
            ...current,
            refreshing: false,
            offline: true,
          }))
        : Effect.gen(function* () {
            // An online status can also be the first one, which is no reconnect. A list still
            // running has yet to say whether it found the device offline, so wait for it.
            const current = yield* refreshLock.withPermits(1)(SubscriptionRef.get(state));
            const failed =
              current.offline ||
              Option.isSome(current.error) ||
              Array.from(current.environments.values()).some(
                (entry) => entry.availability === "error",
              );
            if (!failed || !(yield* Ref.get(hasRefreshed))) return;
            if (current.offline) {
              yield* SubscriptionRef.update(state, (value) =>
                value.offline ? { ...value, offline: false } : value,
              );
            }
            yield* Ref.set(registrationCheckRequested, true);
            yield* requestRegistrationChecks.pipe(Effect.forkScoped);
          }),
    ),
    Effect.forkScoped,
  );
  yield* wakeups.changes.pipe(
    Stream.runForEach((reason) =>
      reason === "credentials-changed" || reason === "credentials-loaded"
        ? Effect.gen(function* () {
            // A launch can restore the account before the first list asks for it. That list
            // already has this account, so another would check every machine a second time.
            const identity = yield* session.identity;
            if (
              reason === "credentials-loaded" &&
              Option.isSome(identity) &&
              Option.getOrUndefined(yield* Ref.get(refreshedIdentity)) === identity.value &&
              Option.isNone((yield* SubscriptionRef.get(state)).error)
            ) {
              return;
            }
            yield* Ref.update(accountGeneration, (current) => current + 1);
            yield* Ref.set(listedOwner, undefined);
            yield* Ref.set(offlineReportFingerprints, new Map());
            yield* SubscriptionRef.set(state, EMPTY_RELAY_ENVIRONMENT_DISCOVERY_STATE);
            yield* relist.pipe(Effect.forkScoped);
          })
        : ConnectionWakeups.shouldRelistAccountAfterWakeup(reason)
          ? Ref.set(
              reason === "application-focused" ? focusCheckRequested : registrationCheckRequested,
              true,
            ).pipe(Effect.andThen(requestRegistrationChecks), Effect.forkScoped)
          : Effect.void,
    ),
    Effect.forkScoped,
  );

  return RelayEnvironmentDiscovery.of({ state, refresh, relist, check });
});
