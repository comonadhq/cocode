import {
  AuthAdministrativeClientScopes,
  AuthStandardClientScopes,
  CLOUD_CONNECT_SUBJECT,
  type AuthClientMetadata,
  type AuthConnectDevice,
  type AuthEnvironmentScope,
  type AuthMcpClientAccess,
  type AuthPairingLink,
  connectDeviceVerificationCode,
  mcpApprovalCode,
  PAIRING_TOKEN_ALPHABET,
  parseMcpApprovalCode,
  type ServerAuthBootstrapMethod,
} from "@cocode/contracts";
import {
  DESKTOP_BOOTSTRAP_TOKEN_WINDOW_MS,
  isValidDesktopBootstrapToken,
} from "@cocode/shared/desktopBootstrapToken";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Mac from "effect/crypto/Mac";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as AuthConnectDevices from "../persistence/AuthConnectDevices.ts";
import * as AuthPairingLinks from "../persistence/AuthPairingLinks.ts";

export interface BootstrapGrant {
  readonly method: ServerAuthBootstrapMethod;
  readonly scopes: ReadonlyArray<AuthEnvironmentScope>;
  readonly subject: string;
  readonly label?: string;
  readonly proofKeyThumbprint?: string;
  readonly expiresAt: DateTime.DateTime;
}

export class UnknownBootstrapCredentialError extends Schema.TaggedError<UnknownBootstrapCredentialError>()(
  "UnknownBootstrapCredentialError",
  {},
) {
  override get message(): string {
    return "Unknown bootstrap credential.";
  }
}

export class ExpiredBootstrapCredentialError extends Schema.TaggedError<ExpiredBootstrapCredentialError>()(
  "ExpiredBootstrapCredentialError",
  {},
) {
  override get message(): string {
    return "Bootstrap credential expired.";
  }
}

export class BootstrapCredentialProofKeyMismatchError extends Schema.TaggedError<BootstrapCredentialProofKeyMismatchError>()(
  "BootstrapCredentialProofKeyMismatchError",
  {},
) {
  override get message(): string {
    return "Bootstrap credential proof key mismatch.";
  }
}

export class UnavailableBootstrapCredentialError extends Schema.TaggedError<UnavailableBootstrapCredentialError>()(
  "UnavailableBootstrapCredentialError",
  {},
) {
  override get message(): string {
    return "Bootstrap credential is no longer available.";
  }
}

export class BootstrapCredentialScopeNotGrantedError extends Schema.TaggedError<BootstrapCredentialScopeNotGrantedError>()(
  "BootstrapCredentialScopeNotGrantedError",
  {},
) {
  override get message(): string {
    return "The requested authentication scope was not granted.";
  }
}

export class BootstrapCredentialConnectApprovalPendingError extends Schema.TaggedError<BootstrapCredentialConnectApprovalPendingError>()(
  "BootstrapCredentialConnectApprovalPendingError",
  {
    pairingLinkId: Schema.String,
  },
) {
  override get message(): string {
    return "This CoCode Connect device is waiting for approval.";
  }
}

export class BootstrapCredentialConnectApprovalDeniedError extends Schema.TaggedError<BootstrapCredentialConnectApprovalDeniedError>()(
  "BootstrapCredentialConnectApprovalDeniedError",
  {},
) {
  override get message(): string {
    return "An approver denied this CoCode Connect device.";
  }
}

export const BootstrapCredentialInvalidError = Schema.Union([
  UnknownBootstrapCredentialError,
  ExpiredBootstrapCredentialError,
  BootstrapCredentialProofKeyMismatchError,
  UnavailableBootstrapCredentialError,
  BootstrapCredentialConnectApprovalPendingError,
  BootstrapCredentialConnectApprovalDeniedError,
]);
export type BootstrapCredentialInvalidError = typeof BootstrapCredentialInvalidError.Type;

export class ActivePairingLinksLoadError extends Schema.TaggedError<ActivePairingLinksLoadError>()(
  "ActivePairingLinksLoadError",
  {
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return "Failed to load active pairing links.";
  }
}

export class PairingLinkRevokeError extends Schema.TaggedError<PairingLinkRevokeError>()(
  "PairingLinkRevokeError",
  {
    pairingLinkId: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to revoke pairing link '${this.pairingLinkId}'.`;
  }
}

export class UnspentPairingLinksRevokeError extends Schema.TaggedError<UnspentPairingLinksRevokeError>()(
  "UnspentPairingLinksRevokeError",
  {
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return "Failed to revoke unspent pairing links.";
  }
}

export class PairingCredentialIssueError extends Schema.TaggedError<PairingCredentialIssueError>()(
  "PairingCredentialIssueError",
  {
    pairingLinkId: Schema.String,
    subject: Schema.String,
    label: Schema.optional(Schema.String),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to issue pairing credential '${this.pairingLinkId}' for '${this.subject}'.`;
  }
}

export class PairingCredentialRandomGenerationError extends Schema.TaggedError<PairingCredentialRandomGenerationError>()(
  "PairingCredentialRandomGenerationError",
  {
    operation: Schema.Literals(["generate-id", "generate-token"]),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to generate pairing credential data during '${this.operation}'.`;
  }
}

export class BootstrapCredentialConsumeError extends Schema.TaggedError<BootstrapCredentialConsumeError>()(
  "BootstrapCredentialConsumeError",
  {
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return "Failed to consume bootstrap credential.";
  }
}

export class BootstrapCredentialConsumeAvailableError extends Schema.TaggedError<BootstrapCredentialConsumeAvailableError>()(
  "BootstrapCredentialConsumeAvailableError",
  {
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return "Failed to atomically consume an available bootstrap credential.";
  }
}

export class BootstrapCredentialLookupError extends Schema.TaggedError<BootstrapCredentialLookupError>()(
  "BootstrapCredentialLookupError",
  {
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return "Failed to look up bootstrap credential state.";
  }
}

export class ConnectDevicesError extends Schema.TaggedError<ConnectDevicesError>()(
  "ConnectDevicesError",
  {
    operation: Schema.Literals(["list", "trust", "revoke", "record-request"]),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to ${this.operation} CoCode Connect devices.`;
  }
}

export const BootstrapCredentialInternalError = Schema.Union([
  ActivePairingLinksLoadError,
  PairingLinkRevokeError,
  UnspentPairingLinksRevokeError,
  PairingCredentialIssueError,
  PairingCredentialRandomGenerationError,
  BootstrapCredentialConsumeError,
  BootstrapCredentialConsumeAvailableError,
  BootstrapCredentialLookupError,
  ConnectDevicesError,
]);
export type BootstrapCredentialInternalError = typeof BootstrapCredentialInternalError.Type;
export const isBootstrapCredentialInternalError = Schema.is(BootstrapCredentialInternalError);

export const BootstrapCredentialError = Schema.Union([
  BootstrapCredentialInvalidError,
  BootstrapCredentialInternalError,
  BootstrapCredentialScopeNotGrantedError,
]);
export type BootstrapCredentialError = typeof BootstrapCredentialError.Type;

export interface IssuedBootstrapCredential {
  readonly id: string;
  readonly credential: string;
  readonly label?: string;
  readonly proofKeyThumbprint?: string;
  readonly expiresAt: DateTime.Utc;
}

export type BootstrapCredentialChange =
  | {
      readonly type: "pairingLinkUpserted";
      readonly pairingLink: AuthPairingLink;
    }
  | {
      readonly type: "pairingLinkRemoved";
      readonly id: string;
    }
  | {
      readonly type: "connectDevicesChanged";
    };

export class PairingGrantStore extends Context.Service<
  PairingGrantStore,
  {
    readonly issueOneTimeToken: (input?: {
      readonly ttl?: Duration.Duration;
      readonly scopes?: ReadonlyArray<AuthEnvironmentScope>;
      readonly subject?: string;
      readonly label?: string;
      readonly proofKeyThumbprint?: string;
      readonly purpose?: "startup";
      /** Issues a hidden `<LEVEL>-` code that only an agent sign-in at this level can spend. */
      readonly mcpApproval?: AuthMcpClientAccess;
      readonly peerLinkAccess?: AuthMcpClientAccess;
      readonly requiresConnectApproval?: boolean;
    }) => Effect.Effect<IssuedBootstrapCredential, BootstrapCredentialInternalError>;
    readonly findPendingConnect: (
      proofKeyThumbprint: string,
    ) => Effect.Effect<Option.Option<IssuedBootstrapCredential>, BootstrapCredentialInternalError>;
    readonly recordConnectRequestClient: (
      pairingLinkId: string,
      client: AuthClientMetadata,
    ) => Effect.Effect<void, BootstrapCredentialInternalError>;
    readonly approveConnectRequest: (
      pairingLinkId: string,
    ) => Effect.Effect<boolean, BootstrapCredentialInternalError>;
    readonly releaseWaitingConnectRequests: () => Effect.Effect<
      number,
      BootstrapCredentialInternalError
    >;
    readonly isConnectDeviceTrusted: (
      proofKeyThumbprint: string,
    ) => Effect.Effect<boolean, BootstrapCredentialInternalError>;
    readonly trustConnectDevice: (
      proofKeyThumbprint: string,
      client: AuthClientMetadata,
    ) => Effect.Effect<void, BootstrapCredentialInternalError>;
    readonly listConnectDevices: () => Effect.Effect<
      ReadonlyArray<AuthConnectDevice>,
      BootstrapCredentialInternalError
    >;
    readonly revokeConnectDevice: (
      proofKeyThumbprint: string,
    ) => Effect.Effect<boolean, BootstrapCredentialInternalError>;
    readonly listActive: () => Effect.Effect<
      ReadonlyArray<AuthPairingLink>,
      BootstrapCredentialInternalError
    >;
    readonly streamChanges: Stream.Stream<BootstrapCredentialChange>;
    readonly revoke: (id: string) => Effect.Effect<boolean, BootstrapCredentialInternalError>;
    readonly revokeAllExcept: (
      keepProofKeyThumbprint: string | null,
    ) => Effect.Effect<void, BootstrapCredentialInternalError>;
    readonly consume: (
      credential: string,
      input?: {
        readonly proofKeyThumbprint?: string;
        readonly requestedScopes?: ReadonlyArray<AuthEnvironmentScope>;
        /** All scopes must be granted; requestedScopes only requires an overlap for OAuth. */
        readonly requiredScopes?: ReadonlyArray<AuthEnvironmentScope>;
        readonly allowedSubject?: string;
        readonly peerLinkAccess?: AuthMcpClientAccess;
      },
    ) => Effect.Effect<BootstrapGrant, BootstrapCredentialError>;
  }
>()("cocode/auth/PairingGrantStore") {}

interface StoredBootstrapGrant extends BootstrapGrant {
  readonly remainingUses: number | "unbounded";
  readonly peerLinkAccess?: AuthMcpClientAccess;
}

type ConsumeResult =
  | {
      readonly _tag: "error";
      readonly reason: "not-found" | "expired" | "scope-not-granted" | "purpose-mismatch";
      readonly error: BootstrapCredentialError;
    }
  | {
      readonly _tag: "success";
      readonly grant: BootstrapGrant;
    };

const toPairingLink = (row: AuthPairingLinks.AuthPairingLinkRecord): AuthPairingLink => ({
  id: row.id,
  scopes: row.scopes,
  subject: row.subject,
  ...(row.label ? { label: row.label } : {}),
  createdAt: row.createdAt,
  expiresAt: row.expiresAt,
  ...(row.requiresConnectApproval === 1 && row.proofKeyThumbprint
    ? {
        connectDeviceRequest: {
          verificationCode: connectDeviceVerificationCode(row.proofKeyThumbprint),
          ...(row.requestedClient ? { client: row.requestedClient } : {}),
        },
      }
    : {}),
});

const DEFAULT_ONE_TIME_TOKEN_TTL_MINUTES = Duration.minutes(5);
const DESKTOP_BOOTSTRAP_TTL_HOURS = Duration.hours(24);
const DEV_STARTUP_TTL_HOURS = Duration.hours(24);
const PAIRING_TOKEN_LENGTH = 12;
const PAIRING_TOKEN_REJECTION_LIMIT =
  Math.floor(256 / PAIRING_TOKEN_ALPHABET.length) * PAIRING_TOKEN_ALPHABET.length;

const PAIRING_TOKEN_PATTERN = new RegExp(
  `^[${PAIRING_TOKEN_ALPHABET}]{${PAIRING_TOKEN_LENGTH}}$`,
  "i",
);

const make = Effect.gen(function* () {
  const random = yield* SecureRandom.SecureRandom;
  const config = yield* ServerConfig.ServerConfig;
  const pairingLinks = yield* AuthPairingLinks.AuthPairingLinkRepository;
  const connectDevices = yield* AuthConnectDevices.AuthConnectDeviceRepository;
  const seededGrantsRef = yield* Ref.make(new Map<string, StoredBootstrapGrant>());
  const changesPubSub = yield* PubSub.unbounded<BootstrapCredentialChange>();
  const generatePairingToken = Effect.gen(function* () {
    let credential = "";
    while (credential.length < PAIRING_TOKEN_LENGTH) {
      const bytes = yield* random
        .randomBytes(PAIRING_TOKEN_LENGTH)
        .pipe(
          Effect.mapError(
            (cause) =>
              new PairingCredentialRandomGenerationError({ operation: "generate-token", cause }),
          ),
        );
      for (const byte of bytes) {
        if (byte >= PAIRING_TOKEN_REJECTION_LIMIT) {
          continue;
        }
        credential += PAIRING_TOKEN_ALPHABET[byte % PAIRING_TOKEN_ALPHABET.length]!;
        if (credential.length === PAIRING_TOKEN_LENGTH) {
          return credential;
        }
      }
    }
    return credential;
  });

  const seedGrant = (credential: string, grant: StoredBootstrapGrant) =>
    Ref.update(seededGrantsRef, (current) => {
      const next = new Map(current);
      next.set(credential, grant);
      return next;
    });

  const emitUpsert = (pairingLink: AuthPairingLink) =>
    PubSub.publish(changesPubSub, {
      type: "pairingLinkUpserted",
      pairingLink,
    }).pipe(Effect.asVoid);

  const emitRemoved = (id: string) =>
    PubSub.publish(changesPubSub, {
      type: "pairingLinkRemoved",
      id,
    }).pipe(Effect.asVoid);

  // Accept tokens derived from the rotating desktop secret; older desktops send only a token.
  const desktopBootstrapSecret = config.desktopBootstrapSecret;
  const mac = yield* Mac.Mac;
  const consumeRotatingDesktopToken = (credential: string, nowMs: number) =>
    desktopBootstrapSecret === undefined
      ? Effect.succeed(false)
      : isValidDesktopBootstrapToken(desktopBootstrapSecret, credential, nowMs).pipe(
          Effect.provideService(Mac.Mac, mac),
        );

  if (config.desktopBootstrapToken && desktopBootstrapSecret === undefined) {
    const now = yield* DateTime.now;
    yield* seedGrant(config.desktopBootstrapToken, {
      method: "desktop-bootstrap",
      scopes: AuthAdministrativeClientScopes,
      subject: "desktop-bootstrap",
      expiresAt: DateTime.add(now, {
        milliseconds: Duration.toMillis(DESKTOP_BOOTSTRAP_TTL_HOURS),
      }),
      // Reloads and expired bearer sessions must be able to re-exchange the desktop seed.
      remainingUses: "unbounded",
    });
  }

  const listActive: PairingGrantStore["Service"]["listActive"] = Effect.fn(
    "PairingGrantStore.listActive",
  )(
    function* () {
      const now = yield* DateTime.now;
      const rows = yield* pairingLinks.listActive({ now });
      return rows
        .filter((row) => !(row.requiresConnectApproval === 1 && row.connectApproved === 1))
        .map(toPairingLink);
    },
    Effect.mapError((cause) => new ActivePairingLinksLoadError({ cause })),
  );

  const revoke: PairingGrantStore["Service"]["revoke"] = Effect.fn("PairingGrantStore.revoke")(
    function* (id) {
      const revokedAt = yield* DateTime.now;
      const revoked = yield* pairingLinks
        .revoke({
          id,
          revokedAt,
        })
        .pipe(Effect.mapError((cause) => new PairingLinkRevokeError({ pairingLinkId: id, cause })));
      if (revoked) {
        yield* emitRemoved(id);
      }
      return revoked;
    },
  );

  const emitConnectDevicesChanged = PubSub.publish(changesPubSub, {
    type: "connectDevicesChanged",
  }).pipe(Effect.asVoid);

  const revokeAllExcept: PairingGrantStore["Service"]["revokeAllExcept"] = Effect.fn(
    "PairingGrantStore.revokeAllExcept",
  )(function* (keepProofKeyThumbprint) {
    const revokedAt = yield* DateTime.now;
    const ids = yield* pairingLinks
      .revokeUnspentExcept({ keepProofKeyThumbprint, revokedAt })
      .pipe(Effect.mapError((cause) => new UnspentPairingLinksRevokeError({ cause })));
    yield* Effect.forEach(ids, emitRemoved, { discard: true });
    yield* Ref.update(
      seededGrantsRef,
      (current) =>
        new Map(Array.from(current).filter(([, grant]) => grant.peerLinkAccess === undefined)),
    );
    const removedDevices = yield* connectDevices
      .removeAllExcept(keepProofKeyThumbprint)
      .pipe(Effect.mapError((cause) => new ConnectDevicesError({ operation: "revoke", cause })));
    if (removedDevices > 0) yield* emitConnectDevicesChanged;
  });

  const issueOneTimeToken: PairingGrantStore["Service"]["issueOneTimeToken"] = Effect.fn(
    "PairingGrantStore.issueOneTimeToken",
  )(function* (input) {
    const id = yield* random
      .uuidV4()
      .pipe(
        Effect.mapError(
          (cause) =>
            new PairingCredentialRandomGenerationError({ operation: "generate-id", cause }),
        ),
      );
    const token = yield* generatePairingToken;
    const mcpApproval = input?.mcpApproval;
    const credential = mcpApproval ? mcpApprovalCode(mcpApproval, token) : token;
    const isDevStartupToken = config.devUrl !== undefined && input?.purpose === "startup";
    const ttl =
      input?.ttl ??
      (isDevStartupToken ? DEV_STARTUP_TTL_HOURS : DEFAULT_ONE_TIME_TOKEN_TTL_MINUTES);
    const now = yield* DateTime.now;
    const expiresAt = DateTime.add(now, { milliseconds: Duration.toMillis(ttl) });
    const issued: IssuedBootstrapCredential = {
      id,
      credential,
      ...(input?.label ? { label: input.label } : {}),
      ...(input?.proofKeyThumbprint ? { proofKeyThumbprint: input.proofKeyThumbprint } : {}),
      expiresAt,
    };
    const subject = mcpApproval
      ? `${AuthPairingLinks.MCP_APPROVAL_SUBJECT_PREFIX}${mcpApproval}`
      : (input?.subject ?? "one-time-token");
    if (input?.peerLinkAccess !== undefined) {
      const peerLinkAccess = input.peerLinkAccess;
      yield* Ref.update(seededGrantsRef, (current) => {
        const next = new Map(
          Array.from(current).filter(
            ([, grant]) =>
              grant.peerLinkAccess === undefined || DateTime.isLessThan(now, grant.expiresAt),
          ),
        );
        next.set(credential, {
          method: "one-time-token",
          scopes: input.scopes ?? AuthStandardClientScopes,
          subject,
          expiresAt,
          remainingUses: 1,
          peerLinkAccess,
        });
        return next;
      });
      return issued;
    }
    yield* pairingLinks
      .create({
        id,
        credential,
        method: "one-time-token",
        scopes: input?.scopes ?? AuthStandardClientScopes,
        subject,
        label: input?.label ?? null,
        proofKeyThumbprint: input?.proofKeyThumbprint ?? null,
        ...(input?.requiresConnectApproval === true ? { requiresConnectApproval: true } : {}),
        createdAt: now,
        expiresAt: expiresAt,
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new PairingCredentialIssueError({
              pairingLinkId: id,
              subject,
              ...(input?.label ? { label: input.label } : {}),
              cause,
            }),
        ),
      );
    if (!subject.startsWith(AuthPairingLinks.MCP_APPROVAL_SUBJECT_PREFIX)) {
      yield* emitUpsert({
        id,
        scopes: input?.scopes ?? AuthStandardClientScopes,
        subject,
        ...(input?.label ? { label: input.label } : {}),
        createdAt: now,
        expiresAt,
        ...(input?.requiresConnectApproval === true && input.proofKeyThumbprint
          ? {
              connectDeviceRequest: {
                verificationCode: connectDeviceVerificationCode(input.proofKeyThumbprint),
              },
            }
          : {}),
      });
    }
    return issued;
  });

  const consume: PairingGrantStore["Service"]["consume"] = Effect.fn("PairingGrantStore.consume")(
    function* (credential, input) {
      const now = yield* DateTime.now;
      if (yield* consumeRotatingDesktopToken(credential, now.epochMilliseconds)) {
        return {
          method: "desktop-bootstrap",
          scopes: AuthAdministrativeClientScopes,
          subject: "desktop-bootstrap",
          expiresAt: DateTime.add(now, {
            milliseconds: DESKTOP_BOOTSTRAP_TOKEN_WINDOW_MS,
          }),
        } satisfies BootstrapGrant;
      }
      const seededResult: ConsumeResult = yield* Ref.modify(
        seededGrantsRef,
        (current): readonly [ConsumeResult, Map<string, StoredBootstrapGrant>] => {
          const key =
            current.has(credential) || !PAIRING_TOKEN_PATTERN.test(credential)
              ? credential
              : credential.toUpperCase();
          const grant = current.get(key);
          if (!grant) {
            return [
              {
                _tag: "error",
                reason: "not-found",
                error: new UnknownBootstrapCredentialError({}),
              },
              current,
            ];
          }

          const next = new Map(current);
          if (DateTime.isGreaterThanOrEqualTo(now, grant.expiresAt)) {
            next.delete(key);
            return [
              {
                _tag: "error",
                reason: "expired",
                error: new ExpiredBootstrapCredentialError({}),
              },
              next,
            ];
          }

          if (
            grant.peerLinkAccess !== undefined &&
            grant.peerLinkAccess !== input?.peerLinkAccess
          ) {
            return [
              {
                _tag: "error",
                reason: "purpose-mismatch",
                error: new UnknownBootstrapCredentialError({}),
              },
              current,
            ];
          }

          if (grant.proofKeyThumbprint && grant.proofKeyThumbprint !== input?.proofKeyThumbprint) {
            return [
              {
                _tag: "error",
                reason: "not-found",
                error: new BootstrapCredentialProofKeyMismatchError({}),
              },
              next,
            ];
          }

          if (
            (input?.requestedScopes !== undefined &&
              !input.requestedScopes.some((scope) => grant.scopes.includes(scope))) ||
            (input?.requiredScopes !== undefined &&
              !input.requiredScopes.every((scope) => grant.scopes.includes(scope)))
          ) {
            return [
              {
                _tag: "error",
                reason: "scope-not-granted",
                error: new BootstrapCredentialScopeNotGrantedError({}),
              },
              current,
            ];
          }

          const remainingUses = grant.remainingUses;
          if (typeof remainingUses === "number") {
            if (remainingUses <= 1) {
              next.delete(key);
            } else {
              next.set(key, {
                ...grant,
                remainingUses: remainingUses - 1,
              });
            }
          }

          return [
            {
              _tag: "success",
              grant: {
                method: grant.method,
                scopes: grant.scopes,
                subject: grant.subject,
                ...(grant.label ? { label: grant.label } : {}),
                ...(grant.proofKeyThumbprint
                  ? { proofKeyThumbprint: grant.proofKeyThumbprint }
                  : {}),
                expiresAt: grant.expiresAt,
              } satisfies BootstrapGrant,
            },
            next,
          ];
        },
      );

      if (seededResult._tag === "success") {
        return seededResult.grant;
      }
      if (seededResult.reason !== "not-found") {
        return yield* seededResult.error;
      }

      const compactCredential = credential.replace(/[\s-]/g, "");
      const pairingCredential = PAIRING_TOKEN_PATTERN.test(compactCredential)
        ? compactCredential.toUpperCase()
        : (parseMcpApprovalCode(credential)?.code ?? credential);

      // Check scopes in the UPDATE so rejected requests cannot spend one-time links.
      const consumed = yield* pairingLinks
        .consumeAvailable({
          credential: pairingCredential,
          proofKeyThumbprint: input?.proofKeyThumbprint ?? null,
          ...(input?.requestedScopes !== undefined
            ? { requestedScopes: input.requestedScopes }
            : {}),
          ...(input?.requiredScopes !== undefined ? { requiredScopes: input.requiredScopes } : {}),
          ...(input?.allowedSubject ? { allowedSubject: input.allowedSubject } : {}),
          consumedAt: now,
          now,
        })
        .pipe(Effect.mapError((cause) => new BootstrapCredentialConsumeAvailableError({ cause })));

      if (Option.isSome(consumed)) {
        if (!consumed.value.subject.startsWith(AuthPairingLinks.MCP_APPROVAL_SUBJECT_PREFIX)) {
          yield* emitRemoved(consumed.value.id);
        }
        return {
          method: consumed.value.method,
          scopes: consumed.value.scopes,
          subject: consumed.value.subject,
          ...(consumed.value.label ? { label: consumed.value.label } : {}),
          ...(consumed.value.proofKeyThumbprint
            ? { proofKeyThumbprint: consumed.value.proofKeyThumbprint }
            : {}),
          expiresAt: consumed.value.expiresAt,
        } satisfies BootstrapGrant;
      }

      const matching = yield* pairingLinks
        .getByCredential({ credential: pairingCredential })
        .pipe(Effect.mapError((cause) => new BootstrapCredentialLookupError({ cause })));
      if (Option.isNone(matching)) {
        return yield* new UnknownBootstrapCredentialError({});
      }

      if (matching.value.revokedAt !== null) {
        return yield* matching.value.connectDenied === 1 &&
        matching.value.proofKeyThumbprint === input?.proofKeyThumbprint
          ? new BootstrapCredentialConnectApprovalDeniedError({})
          : new UnavailableBootstrapCredentialError({});
      }

      if (matching.value.consumedAt !== null) {
        return yield* new UnknownBootstrapCredentialError({});
      }

      if (DateTime.isGreaterThanOrEqualTo(now, matching.value.expiresAt)) {
        return yield* new ExpiredBootstrapCredentialError({});
      }

      if (
        matching.value.proofKeyThumbprint !== null &&
        matching.value.proofKeyThumbprint !== input?.proofKeyThumbprint
      ) {
        return yield* new BootstrapCredentialProofKeyMismatchError({});
      }

      if (
        (input?.requestedScopes !== undefined &&
          !input.requestedScopes.some((scope) => matching.value.scopes.includes(scope))) ||
        (input?.requiredScopes !== undefined &&
          !input.requiredScopes.every((scope) => matching.value.scopes.includes(scope)))
      ) {
        return yield* new BootstrapCredentialScopeNotGrantedError({});
      }

      if (matching.value.requiresConnectApproval === 1 && matching.value.connectApproved === 0) {
        return yield* new BootstrapCredentialConnectApprovalPendingError({
          pairingLinkId: matching.value.id,
        });
      }

      return yield* new UnavailableBootstrapCredentialError({});
    },
  );

  const findPendingConnect: PairingGrantStore["Service"]["findPendingConnect"] = Effect.fn(
    "PairingGrantStore.findPendingConnect",
  )(
    function* (proofKeyThumbprint) {
      const now = yield* DateTime.now;
      const row = yield* pairingLinks.findPendingConnect({ proofKeyThumbprint, now });
      return Option.map(row, (link): IssuedBootstrapCredential => ({
        id: link.id,
        credential: link.credential,
        ...(link.label ? { label: link.label } : {}),
        proofKeyThumbprint,
        expiresAt: link.expiresAt,
      }));
    },
    Effect.mapError((cause) => new BootstrapCredentialLookupError({ cause })),
  );

  const recordConnectRequestClient: PairingGrantStore["Service"]["recordConnectRequestClient"] =
    Effect.fn("PairingGrantStore.recordConnectRequestClient")(function* (pairingLinkId, client) {
      const recorded = yield* pairingLinks
        .recordConnectRequestClient({ id: pairingLinkId, client })
        .pipe(
          Effect.mapError(
            (cause) => new ConnectDevicesError({ operation: "record-request", cause }),
          ),
        );
      if (!recorded) return;
      const now = yield* DateTime.now;
      const row = yield* pairingLinks
        .getActiveById({ id: pairingLinkId, now })
        .pipe(Effect.mapError((cause) => new BootstrapCredentialLookupError({ cause })));
      if (Option.isSome(row)) yield* emitUpsert(toPairingLink(row.value));
    });

  const trustConnectDevice: PairingGrantStore["Service"]["trustConnectDevice"] = Effect.fn(
    "PairingGrantStore.trustConnectDevice",
  )(function* (proofKeyThumbprint, client) {
    const approvedAt = yield* DateTime.now;
    yield* connectDevices
      .trust({ proofKeyThumbprint, client, approvedAt })
      .pipe(Effect.mapError((cause) => new ConnectDevicesError({ operation: "trust", cause })));
    yield* emitConnectDevicesChanged;
  });

  const approveConnectRequest: PairingGrantStore["Service"]["approveConnectRequest"] = Effect.fn(
    "PairingGrantStore.approveConnectRequest",
  )(function* (pairingLinkId) {
    const now = yield* DateTime.now;
    const row = yield* pairingLinks
      .getActiveById({ id: pairingLinkId, now })
      .pipe(Effect.mapError((cause) => new BootstrapCredentialLookupError({ cause })));
    if (
      Option.isNone(row) ||
      row.value.requiresConnectApproval !== 1 ||
      row.value.proofKeyThumbprint === null
    ) {
      return false;
    }
    yield* connectDevices
      .trust({
        proofKeyThumbprint: row.value.proofKeyThumbprint,
        client: row.value.requestedClient,
        approvedAt: now,
      })
      .pipe(Effect.mapError((cause) => new ConnectDevicesError({ operation: "trust", cause })));
    yield* emitRemoved(pairingLinkId);
    yield* emitConnectDevicesChanged;
    return true;
  });

  const isConnectDeviceTrusted: PairingGrantStore["Service"]["isConnectDeviceTrusted"] = (
    proofKeyThumbprint,
  ) =>
    connectDevices
      .isTrusted(proofKeyThumbprint)
      .pipe(Effect.mapError((cause) => new BootstrapCredentialLookupError({ cause })));

  const listConnectDevices: PairingGrantStore["Service"]["listConnectDevices"] = () =>
    connectDevices.list().pipe(
      Effect.map((rows) =>
        rows.map((row): AuthConnectDevice => ({
          proofKeyThumbprint: row.proofKeyThumbprint,
          verificationCode: connectDeviceVerificationCode(row.proofKeyThumbprint),
          ...(row.client ? { client: row.client } : {}),
          approvedAt: row.approvedAt,
        })),
      ),
      Effect.mapError((cause) => new ConnectDevicesError({ operation: "list", cause })),
    );

  const releaseWaitingConnectRequests: PairingGrantStore["Service"]["releaseWaitingConnectRequests"] =
    Effect.fn("PairingGrantStore.releaseWaitingConnectRequests")(function* () {
      const revokedAt = yield* DateTime.now;
      const releasedIds = yield* pairingLinks
        .releaseWaitingConnectRequests({ revokedAt })
        .pipe(Effect.mapError((cause) => new ConnectDevicesError({ operation: "revoke", cause })));
      yield* Effect.forEach(releasedIds, emitRemoved, { discard: true });
      return releasedIds.length;
    });

  const revokeConnectDevice: PairingGrantStore["Service"]["revokeConnectDevice"] = Effect.fn(
    "PairingGrantStore.revokeConnectDevice",
  )(function* (proofKeyThumbprint) {
    const revokedAt = yield* DateTime.now;
    const unspentIds = yield* pairingLinks
      .revokeUnspentByProofKey({
        proofKeyThumbprint,
        subject: CLOUD_CONNECT_SUBJECT,
        revokedAt,
      })
      .pipe(Effect.mapError((cause) => new ConnectDevicesError({ operation: "revoke", cause })));
    yield* Effect.forEach(unspentIds, emitRemoved, { discard: true });
    const removed = yield* connectDevices
      .remove(proofKeyThumbprint)
      .pipe(Effect.mapError((cause) => new ConnectDevicesError({ operation: "revoke", cause })));
    if (removed) yield* emitConnectDevicesChanged;
    return removed;
  });

  return PairingGrantStore.of({
    issueOneTimeToken,
    findPendingConnect,
    recordConnectRequestClient,
    approveConnectRequest,
    releaseWaitingConnectRequests,
    isConnectDeviceTrusted,
    trustConnectDevice,
    listConnectDevices,
    revokeConnectDevice,
    listActive,
    get streamChanges() {
      return Stream.fromPubSub(changesPubSub);
    },
    revoke,
    revokeAllExcept,
    consume,
  });
});

export const layer = Layer.effect(PairingGrantStore, make).pipe(
  Layer.provideMerge(AuthPairingLinks.layer),
  Layer.provideMerge(AuthConnectDevices.layer),
);
