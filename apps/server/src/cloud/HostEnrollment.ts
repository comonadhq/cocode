import {
  RelayHostRequestHostView,
  RelayHostRequestStatus,
  RelayProtectedError,
  type RelayHostRequestReported,
} from "@cocode/contracts/relay";
import { hostKeyThumbprint, maskHostRequestAddress } from "@cocode/shared/hostRequest";
import { normalizeRelayIssuer, RELAY_HOST_REQUEST_TYP } from "@cocode/shared/relayJwt";
import * as HostProcess from "@cocode/shared/HostProcess";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import { CLOUD_HOST_REQUEST_SECRET, CLOUD_LINK_REVOKED, CLOUD_LINKED_USER_ID } from "./config.ts";
import { EnvironmentSigningKey } from "./environmentKeys.ts";
import { acquireServiceSelectionLock } from "./serviceSelectionLock.ts";

const RETRY_HINT = "Run `cocode connect --for <email>` to ask again.";

const LocalHostRequestStatus = Schema.Union([RelayHostRequestStatus, Schema.Literal("failed")]);
type LocalHostRequestStatus = typeof LocalHostRequestStatus.Type;

export const LocalHostRequest = Schema.Struct({
  requestId: Schema.String,
  relayUrl: Schema.String,
  hostKeyThumbprint: Schema.String,
  maskedAddress: Schema.String,
  status: LocalHostRequestStatus,
  expiresAt: Schema.String,
  lastError: Schema.NullOr(Schema.String),
});
export type LocalHostRequest = typeof LocalHostRequest.Type;
const decodeLocal = Schema.decodeUnknownEffect(Schema.fromJsonString(LocalHostRequest));
const encodeLocal = Schema.encodeEffect(Schema.fromJsonString(LocalHostRequest));

class HostEnrollmentRefusedError extends Schema.TaggedError<HostEnrollmentRefusedError>()(
  "HostEnrollmentRefusedError",
  {
    code: Schema.String,
    reason: Schema.NullOr(Schema.String),
    status: Schema.NullOr(RelayHostRequestStatus),
    message: Schema.String,
  },
) {}

class HostEnrollmentUnavailableError extends Schema.TaggedError<HostEnrollmentUnavailableError>()(
  "HostEnrollmentUnavailableError",
  { message: Schema.String, cause: Schema.optional(Schema.Defect()) },
) {}

export const isActiveHostRequestStatus = (status: LocalHostRequestStatus): boolean =>
  status === "pending" || status === "approved";

const terminalStatusForRefusal = (
  error: HostEnrollmentRefusedError,
): RelayHostRequestStatus | null => {
  if (error.status !== null) return isActiveHostRequestStatus(error.status) ? null : error.status;
  return error.code === "host_request_not_found" || error.reason === "key_mismatch"
    ? "expired"
    : null;
};

export const isLinkedLocally = Effect.gen(function* () {
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const [linkedUser, revoked] = yield* Effect.all([
    secrets.get(CLOUD_LINKED_USER_ID),
    secrets.get(CLOUD_LINK_REVOKED),
  ]);
  return Option.isSome(linkedUser) && Option.isNone(revoked);
});

export const withHostRequestLock = Effect.fnUntraced(function* <A, E, R>(
  effect: Effect.Effect<A, E, R>,
) {
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  if (secrets.directory === undefined) return yield* effect;
  const lockPath = `${secrets.directory}/${CLOUD_HOST_REQUEST_SECRET}`;
  return yield* Effect.acquireUseRelease(
    Effect.tryPromise({
      try: () => acquireServiceSelectionLock(lockPath),
      catch: (cause) =>
        new ServerSecretStore.SecretStorePersistError({
          resource: `secret ${CLOUD_HOST_REQUEST_SECRET}`,
          cause,
        }),
    }),
    () => effect,
    (release) => Effect.sync(release).pipe(Effect.ignore),
  );
});

export const readLocalHostRequest = Effect.gen(function* () {
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const bytes = yield* secrets.get(CLOUD_HOST_REQUEST_SECRET);
  if (Option.isNone(bytes)) return null;
  return yield* decodeLocal(new TextDecoder().decode(bytes.value)).pipe(
    Effect.orElseSucceed(() => null),
  );
});

const writeLocalHostRequest = Effect.fnUntraced(function* (record: LocalHostRequest) {
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const encoded = yield* encodeLocal(record).pipe(Effect.orDie);
  yield* secrets.set(CLOUD_HOST_REQUEST_SECRET, new TextEncoder().encode(encoded));
});

const readActive = (requestId: string) =>
  readLocalHostRequest.pipe(
    Effect.map((current) =>
      current !== null &&
      current.requestId === requestId &&
      isActiveHostRequestStatus(current.status)
        ? current
        : null,
    ),
  );

export const isCurrentHostRequest = (requestId: string) =>
  readActive(requestId).pipe(Effect.map((current) => current !== null));

export const removeLocalHostRequestUnlocked = Effect.fn(
  "cloud.host_enrollment.remove_local_unlocked",
)(function* () {
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const previous = yield* readLocalHostRequest;
  yield* secrets.remove(CLOUD_HOST_REQUEST_SECRET);
  return previous;
});

export const updateHostRequestIfCurrent = Effect.fn("cloud.host_enrollment.update")(function* (
  requestId: string,
  update: Partial<Pick<LocalHostRequest, "status" | "expiresAt" | "lastError">>,
) {
  return yield* withHostRequestLock(
    Effect.gen(function* () {
      const current = yield* readActive(requestId);
      if (current === null) return null;
      const next = { ...current, ...update };
      if (
        next.status !== current.status ||
        next.expiresAt !== current.expiresAt ||
        next.lastError !== current.lastError
      ) {
        yield* writeLocalHostRequest(next);
      }
      return next;
    }),
  );
});

export const activateHostRequest = Effect.fn("cloud.host_enrollment.activate")(function* <A, E, R>(
  requestId: string,
  install: Effect.Effect<A, E, R>,
) {
  return yield* withHostRequestLock(
    Effect.gen(function* () {
      const current = yield* readActive(requestId);
      if (current === null) return false;
      yield* install;
      yield* writeLocalHostRequest({ ...current, status: "linked", lastError: null });
      return true;
    }),
  );
});

const signHostProof = Effect.fn("cloud.host_enrollment.sign_proof")(function* (
  relayUrl: string,
  claims: Readonly<Record<string, unknown>>,
) {
  const signingKey = yield* EnvironmentSigningKey;
  const environmentId = yield* (yield* ServerEnvironment.ServerEnvironmentIdentity)
    .getEnvironmentId;
  const random = yield* SecureRandom.SecureRandom;
  const now = Math.floor((yield* DateTime.now).epochMilliseconds / 1_000);
  return yield* signingKey
    .sign({
      typ: RELAY_HOST_REQUEST_TYP,
      payload: {
        iss: `cocode-env:${environmentId}`,
        aud: normalizeRelayIssuer(relayUrl),
        sub: environmentId,
        jti: yield* random.uuidV4(),
        iat: now,
        exp: now + 5 * 60,
        environmentId,
        environmentPublicKey: signingKey.publicKey.trim(),
        ...claims,
      },
    })
    .pipe(Effect.orDie);
});

const unreachable = (cause: unknown) =>
  new HostEnrollmentUnavailableError({
    message: "Could not reach CoCode Connect. Check this machine's network connection.",
    cause,
  });

const postHostProof = Effect.fn("cloud.host_enrollment.post")(
  function* (url: string, proof: string) {
    const http = yield* HttpClient.HttpClient;
    const response = yield* HttpClientRequest.post(url).pipe(
      HttpClientRequest.bodyJson({ proof }),
      Effect.flatMap(http.execute),
      Effect.mapError(unreachable),
    );
    if (response.status >= 200 && response.status < 300) {
      return yield* HttpClientResponse.schemaBodyJson(RelayHostRequestHostView)(response).pipe(
        Effect.mapError(
          (cause) =>
            new HostEnrollmentUnavailableError({
              message: "CoCode Connect returned an unexpected response.",
              cause,
            }),
        ),
      );
    }
    const decoded = yield* HttpClientResponse.schemaBodyJson(RelayProtectedError)(response).pipe(
      Effect.option,
    );
    if (response.status >= 500 || response.status === 408 || Option.isNone(decoded)) {
      return yield* new HostEnrollmentUnavailableError({
        message: `CoCode Connect is unavailable (HTTP ${response.status}). Retry later.`,
      });
    }
    const error = decoded.value;
    return yield* new HostEnrollmentRefusedError({
      code: error.code,
      reason: "reason" in error && typeof error.reason === "string" ? error.reason : null,
      status: error._tag === "RelayHostRequestConflictError" ? error.status : null,
      message: error.message,
    });
  },
  Effect.timeout("15 seconds"),
  Effect.catchTags({ TimeoutError: (cause) => Effect.fail(unreachable(cause)) }),
);

const postAction = (record: LocalHostRequest, action: "poll" | "cancel") =>
  signHostProof(record.relayUrl, { action, requestId: record.requestId }).pipe(
    Effect.flatMap((proof) =>
      postHostProof(
        `${record.relayUrl}/v1/host-requests/${encodeURIComponent(record.requestId)}/${action}`,
        proof,
      ),
    ),
  );

export const cancelHostRequest = (record: LocalHostRequest) => postAction(record, "cancel");

export const hostReported = Effect.fn("cloud.host_enrollment.reported")(function* (
  version: string,
) {
  return {
    hostName: (yield* HostProcess.Hostname).trim().slice(0, 128) || "unknown",
    platform: yield* HostProcess.Platform,
    arch: yield* HostProcess.Architecture,
    version: version.slice(0, 64),
  } satisfies RelayHostRequestReported;
});

export const createHostRequest = Effect.fn("cloud.host_enrollment.create")(function* (input: {
  readonly relayUrl: string;
  readonly address: string;
  readonly reported: RelayHostRequestReported;
}) {
  const thumbprint = hostKeyThumbprint((yield* EnvironmentSigningKey).publicKey);
  if (thumbprint === null) return yield* Effect.die("environment signing key is not SPKI PEM");
  const { record, previous } = yield* withHostRequestLock(
    Effect.gen(function* () {
      const previous = yield* readLocalHostRequest;
      const proof = yield* signHostProof(input.relayUrl, {
        action: "create",
        address: input.address,
        managedTunnelsEnabled: true,
        reported: input.reported,
      });
      const view = yield* postHostProof(`${input.relayUrl}/v1/host-requests`, proof);
      const record: LocalHostRequest = {
        requestId: view.requestId,
        relayUrl: input.relayUrl,
        hostKeyThumbprint: thumbprint,
        maskedAddress: maskHostRequestAddress(input.address),
        status: view.status,
        expiresAt: view.expiresAt,
        lastError: null,
      };
      yield* writeLocalHostRequest(record);
      return { record, previous };
    }),
  );
  if (
    previous !== null &&
    previous.requestId !== record.requestId &&
    isActiveHostRequestStatus(previous.status)
  ) {
    yield* cancelHostRequest(previous).pipe(Effect.ignore);
  }
  return record;
});

export const stepHostEnrollment = Effect.fn("cloud.host_enrollment.step")(function* <E, R>(
  link: (record: LocalHostRequest, challenge: string) => Effect.Effect<unknown, E, R>,
) {
  const record = yield* readLocalHostRequest;
  if (record === null || !isActiveHostRequestStatus(record.status)) return null;
  const update = (patch: Parameters<typeof updateHostRequestIfCurrent>[1]) =>
    updateHostRequestIfCurrent(record.requestId, patch);

  const view = yield* postAction(record, "poll").pipe(
    Effect.catchTags({
      HostEnrollmentRefusedError: (error) => {
        const terminal = terminalStatusForRefusal(error);
        return update(
          terminal === null
            ? { lastError: error.message }
            : { status: terminal, lastError: `${error.message}. ${RETRY_HINT}` },
        ).pipe(Effect.as(terminal === null ? record.requestId : null));
      },
    }),
  );
  if (view === null || typeof view === "string") return view;

  if (view.status === "linked") {
    yield* update(
      (yield* isLinkedLocally)
        ? { status: "linked", lastError: null }
        : {
            status: "failed",
            lastError: `${record.lastError ?? "The approval was used, but this machine did not finish linking."} ${RETRY_HINT}`,
          },
    );
    return null;
  }
  if (yield* isLinkedLocally) {
    yield* cancelHostRequest(record).pipe(Effect.ignore);
    yield* update({ status: "cancelled", lastError: "This machine is already linked." });
    return null;
  }
  yield* update({ status: view.status, expiresAt: view.expiresAt, lastError: null });
  if (view.challenge === null)
    return isActiveHostRequestStatus(view.status) ? record.requestId : null;
  const linked = yield* Effect.exit(link(record, view.challenge));
  if (linked._tag === "Failure") {
    const error = Cause.squash(linked.cause);
    yield* update({ lastError: error instanceof Error ? error.message : "Linking failed." });
    yield* Effect.logWarning("CoCode Connect host enrollment could not link yet", {
      requestId: record.requestId,
      cause: linked.cause,
    });
    return record.requestId;
  }
  return null;
});

const FAST_POLL = Duration.seconds(10);
const SLOW_POLL = Duration.minutes(1);
const FAST_POLL_WINDOW = Duration.minutes(30);

export const runHostEnrollment = Effect.fn("cloud.host_enrollment.run")(function* <E, R>(
  link: (record: LocalHostRequest, challenge: string) => Effect.Effect<unknown, E, R>,
) {
  let activeRequestId: string | null = null;
  let activeSince: number | null = null;
  while (true) {
    // `undefined`: the poll failed, so keep polling the same request.
    const requestId = yield* stepHostEnrollment(link).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterrupts(cause)
          ? Effect.interrupt
          : Effect.logWarning("CoCode Connect host enrollment poll failed", { cause }).pipe(
              Effect.as(undefined),
            ),
      ),
    );
    const now = yield* Clock.currentTimeMillis;
    if (requestId === null) {
      activeRequestId = null;
      activeSince = null;
    } else if (requestId !== undefined && requestId !== activeRequestId) {
      // A replacement request gets its own fast window.
      activeRequestId = requestId;
      activeSince = now;
    } else {
      activeSince ??= now;
    }
    const fast = activeSince !== null && now - activeSince < Duration.toMillis(FAST_POLL_WINDOW);
    yield* Effect.sleep(fast ? FAST_POLL : SLOW_POLL);
  }
});
