import type { EnvironmentId } from "@cocode/contracts";
import type { RelayHostRequest } from "@cocode/contracts/relay";
import { hostKeyThumbprint, hostRequestCode } from "@cocode/shared/hostRequest";
import { decodeRelayJwt } from "@cocode/shared/relayJwt";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";

import { findErrorTraceId } from "../errors/errorTrace.ts";
import * as ManagedRelay from "./managedRelay.ts";
import { relayProtectedErrorMessage } from "./errorPresentation.ts";

const DEFAULT_STALE_TIME_MS = 15_000;
const DEFAULT_IDLE_TTL_MS = 5 * 60_000;
const HOST_REQUESTS_POLL_MS = 10_000;
const HOST_LINK_FOLLOW_UP_POLLS = 120_000 / HOST_REQUESTS_POLL_MS;
const CLERK_TOKEN_EXPIRY_SKEW_MS = 5_000;
const CLERK_TOKEN_READ_TIMEOUT_MS = 4_000;
const CLERK_TOKEN_READ_ATTEMPTS = 3;
const isManagedRelayRequestFailedError = Schema.is(ManagedRelay.ManagedRelayRequestFailedError);

export interface ManagedRelaySession {
  readonly accountId: string;
  readonly readClerkToken: () => Effect.Effect<string | null, ManagedRelaySessionError>;
}

export interface ManagedRelaySessionInput {
  readonly accountId: string;
  readonly readClerkToken: () => Promise<string | null>;
}

interface ManagedRelaySessionControl {
  readonly updateReadClerkToken: (
    readClerkToken: ManagedRelaySessionInput["readClerkToken"],
  ) => void;
}

export interface ManagedRelaySnapshotState<A> {
  readonly data: A | null;
  readonly error: string | null;
  readonly errorTraceId: string | null;
  readonly isPending: boolean;
}

export interface ManagedRelayQueryEvent {
  readonly operation: "environments" | "devices" | "host-requests";
  readonly stage: "clerk-token" | "relay-request";
  readonly phase: "start" | "success" | "failure";
  readonly accountId: string;
  readonly environmentId?: string;
  readonly message?: string;
  readonly traceId?: string | null;
}

export class ManagedRelaySessionError extends Schema.TaggedError<ManagedRelaySessionError>()(
  "ManagedRelaySessionError",
  {
    message: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

export const managedRelaySessionAtom = Atom.make<ManagedRelaySession | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("managed-relay:session"),
);

const managedRelaySessionControls = new WeakMap<ManagedRelaySession, ManagedRelaySessionControl>();

export function createManagedRelaySession(input: ManagedRelaySessionInput): ManagedRelaySession {
  let cachedToken: { readonly token: string; readonly expiresAtMillis: number } | null = null;
  let pendingToken: {
    readonly operation: Promise<string | null>;
    readonly startedAtMillis: number;
  } | null = null;
  let readClerkToken = input.readClerkToken;
  let tokenProviderGeneration = 0;

  const readCachedClerkToken = async (nowMillis: number): Promise<string | null> => {
    if (cachedToken && cachedToken.expiresAtMillis > nowMillis + CLERK_TOKEN_EXPIRY_SKEW_MS) {
      return cachedToken.token;
    }
    if (pendingToken && nowMillis - pendingToken.startedAtMillis < CLERK_TOKEN_READ_TIMEOUT_MS) {
      return await pendingToken.operation;
    }

    const operationGeneration = tokenProviderGeneration;
    const operation = readClerkToken().then((token) => {
      if (operationGeneration !== tokenProviderGeneration) {
        return token;
      }
      if (!token) {
        cachedToken = null;
        return null;
      }
      const expiresAtSeconds = Effect.runSync(
        decodeRelayJwt(token).pipe(
          Effect.map((claims) => claims.exp),
          Effect.orElseSucceed(() => undefined),
        ),
      );
      cachedToken =
        typeof expiresAtSeconds === "number"
          ? { token, expiresAtMillis: expiresAtSeconds * 1_000 }
          : null;
      return token;
    });
    const pending = { operation, startedAtMillis: nowMillis };
    pendingToken = pending;
    try {
      return await operation;
    } finally {
      if (pendingToken === pending) {
        pendingToken = null;
      }
    }
  };

  const session: ManagedRelaySession = {
    accountId: input.accountId,
    readClerkToken: Effect.fn("clientRuntime.managedRelaySession.readClerkToken")(function* () {
      for (let attempt = 0; attempt < CLERK_TOKEN_READ_ATTEMPTS; attempt += 1) {
        const nowMillis = yield* Clock.currentTimeMillis;
        const token = yield* Effect.tryPromise({
          try: () => readCachedClerkToken(nowMillis),
          catch: (cause) =>
            new ManagedRelaySessionError({
              message: "Could not obtain the CoCode Connect session token.",
              cause,
            }),
        }).pipe(Effect.timeoutOption(CLERK_TOKEN_READ_TIMEOUT_MS));
        if (Option.isSome(token)) return token.value;
      }
      return yield* new ManagedRelaySessionError({
        message: "Timed out obtaining the CoCode Connect session token.",
      });
    }),
  };
  managedRelaySessionControls.set(session, {
    updateReadClerkToken: (nextReadClerkToken) => {
      readClerkToken = nextReadClerkToken;
      tokenProviderGeneration += 1;
      pendingToken = null;
    },
  });
  return session;
}

export function setManagedRelaySession(
  registry: AtomRegistry.AtomRegistry,
  input: ManagedRelaySessionInput | null,
): void {
  const current = registry.get(managedRelaySessionAtom);
  if (input === null) {
    if (current !== null) {
      registry.set(managedRelaySessionAtom, null);
    }
    return;
  }
  if (current?.accountId === input.accountId) {
    const control = managedRelaySessionControls.get(current);
    if (control) {
      // Clerk can replace its token reader during routine same-account refreshes.
      // Keep the session stable so those refreshes do not invalidate queries or reconnect leases.
      control.updateReadClerkToken(input.readClerkToken);
      return;
    }
  }
  registry.set(managedRelaySessionAtom, createManagedRelaySession(input));
}

export function managedRelayAccountChanges(
  registry: AtomRegistry.AtomRegistry,
): Stream.Stream<string | null> {
  return AtomRegistry.toStream(registry, managedRelaySessionAtom).pipe(
    Stream.map((session) => session?.accountId ?? null),
    Stream.changes,
    Stream.drop(1),
  );
}

function readSessionClerkToken(
  session: ManagedRelaySession,
): Effect.Effect<string, ManagedRelaySessionError> {
  return session.readClerkToken().pipe(
    Effect.filterOrFail(
      (token): token is string => Boolean(token),
      () =>
        new ManagedRelaySessionError({
          message: "The CoCode Connect session token is unavailable.",
        }),
    ),
  );
}

function requireSessionClerkToken(
  registry: AtomRegistry.AtomRegistry,
  accountId: string,
  action: string,
): Effect.Effect<string, ManagedRelaySessionError> {
  const session = registry.get(managedRelaySessionAtom);
  if (!session || session.accountId !== accountId) {
    return Effect.fail(
      new ManagedRelaySessionError({ message: `Sign in to CoCode Connect before ${action}.` }),
    );
  }
  return readSessionClerkToken(session);
}

export const deregisterManagedRelayEnvironment = Effect.fn(
  "clientRuntime.managedRelaySession.deregisterEnvironment",
)(function* (
  registry: AtomRegistry.AtomRegistry,
  input: { readonly accountId: string; readonly environmentId: EnvironmentId },
) {
  const clerkToken = yield* requireSessionClerkToken(
    registry,
    input.accountId,
    "deregistering an environment",
  );
  const relay = yield* ManagedRelay.ManagedRelayClient;
  yield* relay.unlinkEnvironment({ clerkToken, environmentId: input.environmentId });
});

export function requireClerkToken(
  get: Atom.AtomContext,
  accountId: string,
): Effect.Effect<string, ManagedRelaySessionError> {
  const session = get(managedRelaySessionAtom);
  if (!session || session.accountId !== accountId) {
    return Effect.fail(
      new ManagedRelaySessionError({
        message: "Sign in to CoCode Connect before loading relay data.",
      }),
    );
  }
  return readSessionClerkToken(session);
}

export type HostRequestDecision = "approve" | "reject";

/**
 * The code to compare with the one the machine prints, computed here so the relay cannot pick
 * it. `null` when the key does not hash to the thumbprint an approval would send.
 */
export function verifiedHostRequestCode(request: RelayHostRequest): string | null {
  if (hostKeyThumbprint(request.environmentPublicKey) !== request.hostKeyThumbprint) return null;
  return hostRequestCode(request);
}

/** Where the relay saw the request come from, e.g. `Berlin, DE · Hetzner`. */
export function hostRequestObservedLabel(request: RelayHostRequest): string | null {
  const observed = request.observed;
  if (!observed) return null;
  const place = [observed.city, observed.country].filter(Boolean).join(", ");
  return [place, observed.asOrganization].filter(Boolean).join(" · ") || null;
}

function describeManagedRelayFailure(cause: Cause.Cause<unknown>): {
  readonly message: string;
  readonly traceId: string | null;
} {
  const error = Cause.squash(cause);
  return {
    message:
      isManagedRelayRequestFailedError(error) && error.relayError
        ? relayProtectedErrorMessage(error.relayError)
        : error instanceof Error
          ? error.message
          : "Could not load CoCode Connect data.",
    traceId: findErrorTraceId(error),
  };
}

export function readManagedRelaySnapshotState<A>(
  result: AsyncResult.AsyncResult<A, unknown>,
): ManagedRelaySnapshotState<A> {
  const failure = result._tag === "Failure" ? describeManagedRelayFailure(result.cause) : null;
  return {
    data: AsyncResult.getOrElse(result, () => null),
    error: failure?.message ?? null,
    errorTraceId: failure?.traceId ?? null,
    isPending: result.waiting,
  };
}

// Logged where the listing runs so each failed fetch reports once, however many
// components read the atom.
const logListingFailure =
  (label: string) =>
  <A, E, R>(self: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    self.pipe(
      Effect.tapCause((cause) => {
        if (Cause.hasInterruptsOnly(cause)) return Effect.void;
        const { message, traceId } = describeManagedRelayFailure(cause);
        return Effect.logError(`[cocode-cloud] Relay ${label} listing failed`).pipe(
          Effect.annotateLogs({ message, traceId }),
        );
      }),
    );

export function createManagedRelayQueryManager(
  runtime: Atom.AtomRuntime<ManagedRelay.ManagedRelayClient>,
  options?: {
    readonly staleTimeMs?: number;
    readonly idleTtlMs?: number;
    readonly onQueryEvent?: (event: ManagedRelayQueryEvent) => void;
    readonly onHostLinked?: (registry: AtomRegistry.AtomRegistry) => void;
  },
) {
  const staleTime = options?.staleTimeMs ?? DEFAULT_STALE_TIME_MS;
  const idleTtl = options?.idleTtlMs ?? DEFAULT_IDLE_TTL_MS;
  const observe = Effect.fn("managedRelayState.observe")(function* <A, E, R>(
    input: Omit<ManagedRelayQueryEvent, "phase" | "message" | "traceId">,
    effect: Effect.Effect<A, E, R>,
  ): Effect.fn.Return<A, E, R> {
    options?.onQueryEvent?.({ ...input, phase: "start" });
    return yield* effect.pipe(
      Effect.onExit((exit) =>
        Effect.sync(() => {
          if (exit._tag === "Success") {
            options?.onQueryEvent?.({ ...input, phase: "success" });
            return;
          }
          const error = Cause.squash(exit.cause);
          options?.onQueryEvent?.({
            ...input,
            phase: "failure",
            message: error instanceof Error ? error.message : String(error),
            traceId: findErrorTraceId(error),
          });
        }),
      ),
    );
  });

  const environmentsAtom = Atom.family((accountId: string) =>
    runtime
      .atom((get) =>
        Effect.gen(function* () {
          const base = { operation: "environments" as const, accountId };
          const clerkToken = yield* observe(
            { ...base, stage: "clerk-token" },
            requireClerkToken(get, accountId),
          );
          const relay = yield* ManagedRelay.ManagedRelayClient;
          return yield* observe(
            { ...base, stage: "relay-request" },
            relay.listEnvironments({ clerkToken }),
          );
        }).pipe(logListingFailure("environment")),
      )
      .pipe(
        Atom.swr({ staleTime, revalidateOnMount: true }),
        Atom.setIdleTTL(idleTtl),
        Atom.withLabel(`managed-relay:environments:${accountId}`),
      ),
  );

  const devicesAtom = Atom.family((accountId: string) =>
    runtime
      .atom((get) =>
        Effect.gen(function* () {
          const base = { operation: "devices" as const, accountId };
          const clerkToken = yield* observe(
            { ...base, stage: "clerk-token" },
            requireClerkToken(get, accountId),
          );
          const relay = yield* ManagedRelay.ManagedRelayClient;
          return yield* observe(
            { ...base, stage: "relay-request" },
            relay.listDevices({ clerkToken }),
          );
        }).pipe(logListingFailure("device")),
      )
      .pipe(
        Atom.swr({ staleTime, revalidateOnMount: true }),
        Atom.setIdleTTL(idleTtl),
        Atom.withLabel(`managed-relay:devices:${accountId}`),
      ),
  );

  const rejectedRequests = new WeakSet<RelayHostRequest>();
  const hostRequestsAtom = Atom.family((accountId: string) => {
    let lastListed: ReadonlyArray<RelayHostRequest> = [];
    const pollsLeft = new Map<EnvironmentId, number>();

    return runtime
      .atom((get) =>
        Effect.gen(function* () {
          const base = { operation: "host-requests" as const, accountId };
          const userAccessToken = yield* observe(
            { ...base, stage: "clerk-token" },
            requireClerkToken(get, accountId),
          );
          const relay = yield* ManagedRelay.ManagedRelayClient;
          const requests = yield* observe(
            { ...base, stage: "relay-request" },
            relay.listHostRequests({ userAccessToken }),
          );
          const ids = new Set(requests.map((request) => request.requestId));
          // A claim removes the request before provisioning finishes, sometimes between polls.
          // A cancellation on another device looks the same, so bound the extra reads.
          for (const request of lastListed) {
            if (!ids.has(request.requestId) && !rejectedRequests.has(request)) {
              pollsLeft.set(request.environmentId, HOST_LINK_FOLLOW_UP_POLLS + 1);
            }
          }
          lastListed = requests;
          if (pollsLeft.size > 0) {
            const environments = environmentsAtom(accountId);
            const listed = AsyncResult.getOrElse(get.registry.get(environments), () => []);
            for (const [id, remaining] of pollsLeft) {
              if (remaining <= 1 || listed.some((env) => env.environmentId === id)) {
                pollsLeft.delete(id);
              } else {
                pollsLeft.set(id, remaining - 1);
              }
            }
            get.registry.refresh(environments);
            options?.onHostLinked?.(get.registry);
          }
          return requests;
        }).pipe(logListingFailure("host request")),
      )
      .pipe(
        Atom.swr({ staleTime, revalidateOnMount: true }),
        Atom.setIdleTTL(0),
        Atom.withRefresh(HOST_REQUESTS_POLL_MS),
        Atom.withLabel(`managed-relay:host-requests:${accountId}`),
      );
  });

  /** Approves for the exact key the user was shown, or rejects, then reloads the list. */
  const decideHostRequest = Effect.fn("clientRuntime.managedRelaySession.decideHostRequest")(
    function* (
      registry: AtomRegistry.AtomRegistry,
      input: {
        readonly accountId: string;
        readonly request: RelayHostRequest;
        readonly decision: HostRequestDecision;
      },
    ) {
      const userAccessToken = yield* requireSessionClerkToken(
        registry,
        input.accountId,
        "adding or rejecting a machine",
      );
      const relay = yield* ManagedRelay.ManagedRelayClient;
      const { requestId, hostKeyThumbprint } = input.request;
      if (input.decision === "approve") {
        if (verifiedHostRequestCode(input.request) === null) {
          return yield* new ManagedRelaySessionError({
            message: "The machine key does not match this request.",
          });
        }
        yield* relay.approveHostRequest({ userAccessToken, requestId, hostKeyThumbprint });
        return;
      }
      yield* relay.rejectHostRequest({ userAccessToken, requestId });
      rejectedRequests.add(input.request);
    },
    (effect, registry, input) =>
      Effect.ensuring(
        effect,
        Effect.sync(() => registry.refresh(hostRequestsAtom(input.accountId))),
      ),
  );

  return {
    environmentsAtom,
    hostRequestsAtom,
    decideHostRequest,
    refreshHostRequests(registry: AtomRegistry.AtomRegistry, accountId: string): void {
      registry.refresh(hostRequestsAtom(accountId));
    },
    devicesAtom,
    refreshEnvironments(registry: AtomRegistry.AtomRegistry, accountId: string): void {
      registry.refresh(environmentsAtom(accountId));
    },
    refreshDevices(registry: AtomRegistry.AtomRegistry, accountId: string): void {
      registry.refresh(devicesAtom(accountId));
    },
  };
}
