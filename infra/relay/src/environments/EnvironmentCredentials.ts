import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { and, eq, exists, inArray, isNull, lt, ne, notExists } from "drizzle-orm";
import { QueryBuilder } from "drizzle-orm/pg-core";
import { EnvironmentId } from "@cocode/contracts/baseSchemas";
import { AccountId } from "@cocode/contracts/sharedContext";

import * as RelayDb from "../db.ts";
import { PLAN_SEPARATELY } from "../persistence/planSeparately.ts";
import { relayEnvironmentCredentials, relayEnvironmentLinks } from "../persistence/schema.ts";

export class EnvironmentCredentialCreatePersistenceError extends Schema.TaggedError<EnvironmentCredentialCreatePersistenceError>()(
  "EnvironmentCredentialCreatePersistenceError",
  {
    stage: Schema.Literals([
      "generate-credential",
      "hash-token",
      "insert-credential",
      "revoke-previous-credentials",
    ]),
    environmentId: Schema.String,
    credentialId: Schema.optionalKey(Schema.String),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Environment credential creation failed during '${this.stage}' for environment '${this.environmentId}'${this.credentialId === undefined ? "" : `, credential '${this.credentialId}'`}`;
  }
}

export class EnvironmentCredentialAuthenticatePersistenceError extends Schema.TaggedError<EnvironmentCredentialAuthenticatePersistenceError>()(
  "EnvironmentCredentialAuthenticatePersistenceError",
  {
    stage: Schema.Literals(["hash-token", "lookup-credential"]),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Environment credential authentication failed during '${this.stage}'`;
  }
}

export class EnvironmentCredentialRevokePersistenceError extends Schema.TaggedError<EnvironmentCredentialRevokePersistenceError>()(
  "EnvironmentCredentialRevokePersistenceError",
  {
    environmentId: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to revoke credentials for environment '${this.environmentId}'`;
  }
}

export class EnvironmentCredentialPrunePersistenceError extends Schema.TaggedError<EnvironmentCredentialPrunePersistenceError>()(
  "EnvironmentCredentialPrunePersistenceError",
  {
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return "Failed to prune revoked environment credentials";
  }
}

const REVOKED_ENVIRONMENT_CREDENTIAL_RETENTION_DAYS = 30;
const ENVIRONMENT_CREDENTIAL_PRUNE_BATCH_SIZE = 1_000;

const REJECTED_CREDENTIAL_TTL_MS = 10 * 60_000;
const REJECTED_CREDENTIAL_LIMIT = 10_000;

function makeRejectedCredentials() {
  const expiresAtByHash = new Map<string, number>();
  return {
    has: (credentialHash: string, nowMs: number): boolean => {
      const expiresAt = expiresAtByHash.get(credentialHash);
      if (expiresAt === undefined) return false;
      if (expiresAt > nowMs) return true;
      expiresAtByHash.delete(credentialHash);
      return false;
    },
    add: (credentialHash: string, nowMs: number): void => {
      expiresAtByHash.delete(credentialHash);
      if (expiresAtByHash.size >= REJECTED_CREDENTIAL_LIMIT) {
        const oldest = expiresAtByHash.keys().next();
        if (!oldest.done) expiresAtByHash.delete(oldest.value);
      }
      expiresAtByHash.set(credentialHash, nowMs + REJECTED_CREDENTIAL_TTL_MS);
    },
  };
}

export interface EnvironmentCredentialPrincipal {
  readonly credentialId: string;
  readonly environmentId: string;
  readonly environmentPublicKey: string;
}

const BoundCredentialPrincipal = Schema.Struct({
  accountId: AccountId,
  credentialId: Schema.String,
  environmentId: EnvironmentId,
  environmentPublicKey: Schema.String,
});
const decodeBoundCredentialPrincipal = Schema.decodeEffect(BoundCredentialPrincipal);
export type BoundCredentialOutcome =
  | { readonly kind: "bound"; readonly principal: typeof BoundCredentialPrincipal.Type }
  | { readonly kind: "relink-required" }
  | { readonly kind: "not-authorized" };

export class EnvironmentCredentials extends Context.Service<
  EnvironmentCredentials,
  {
    readonly create: (input: {
      readonly userId?: string;
      readonly environmentId: string;
      readonly environmentPublicKey: string;
    }) => Effect.Effect<string, EnvironmentCredentialCreatePersistenceError>;
    readonly authenticate: (
      token: string,
    ) => Effect.Effect<
      Option.Option<EnvironmentCredentialPrincipal>,
      EnvironmentCredentialAuthenticatePersistenceError
    >;
    readonly authenticateBound: (
      token: string,
    ) => Effect.Effect<BoundCredentialOutcome, EnvironmentCredentialAuthenticatePersistenceError>;
    readonly revokeForEnvironmentPublicKey: (input: {
      readonly environmentId: string;
      readonly environmentPublicKey: string;
    }) => Effect.Effect<boolean, EnvironmentCredentialRevokePersistenceError>;
    readonly pruneRevoked: Effect.Effect<number, EnvironmentCredentialPrunePersistenceError>;
  }
>()("cocode-relay/environments/EnvironmentCredentials") {}

const make = Effect.gen(function* () {
  const db = yield* RelayDb.RelayDb;
  const random = yield* SecureRandom.SecureRandom;
  const digest = yield* Digest.Digest;
  const rejectedCredentials = makeRejectedCredentials();
  const hashToken = (token: string) =>
    digest
      .digest(Digest.sha256, new TextEncoder().encode(token))
      .pipe(Effect.map(Base64Url.encode));
  const randomTokenPart = (segments: number) =>
    Effect.map(Effect.all(Array.from({ length: segments }, () => random.uuidV4())), (values) =>
      values.join("").replaceAll("-", ""),
    );
  const makeCredential = Effect.fnUntraced(function* () {
    const credentialId = yield* randomTokenPart(2);
    const secret = yield* randomTokenPart(3);
    return {
      credentialId,
      token: `t3env_${credentialId}_${secret}`,
    };
  });

  return EnvironmentCredentials.of({
    create: Effect.fn("relay.environment_credentials.create")(function* (input) {
      yield* Effect.annotateCurrentSpan({ "relay.environment_id": input.environmentId });
      const credential = yield* makeCredential().pipe(
        Effect.mapError(
          (cause) =>
            new EnvironmentCredentialCreatePersistenceError({
              stage: "generate-credential",
              environmentId: input.environmentId,
              cause,
            }),
        ),
      );
      const credentialHash = yield* hashToken(credential.token).pipe(
        Effect.mapError(
          (cause) =>
            new EnvironmentCredentialCreatePersistenceError({
              stage: "hash-token",
              environmentId: input.environmentId,
              credentialId: credential.credentialId,
              cause,
            }),
        ),
      );
      const now = DateTime.formatIso(yield* DateTime.now);
      yield* db
        .insert(relayEnvironmentCredentials)
        .values({
          credentialId: credential.credentialId,
          userId: input.userId ?? null,
          environmentId: input.environmentId,
          environmentPublicKey: input.environmentPublicKey,
          credentialHash,
          revokedAt: null,
          createdAt: now,
          updatedAt: now,
        })
        .pipe(
          Effect.mapError(
            (cause) =>
              new EnvironmentCredentialCreatePersistenceError({
                stage: "insert-credential",
                environmentId: input.environmentId,
                credentialId: credential.credentialId,
                cause,
              }),
          ),
        );
      yield* db
        .update(relayEnvironmentCredentials)
        .set({
          revokedAt: now,
          updatedAt: now,
        })
        .where(
          and(
            eq(relayEnvironmentCredentials.environmentId, input.environmentId),
            eq(relayEnvironmentCredentials.environmentPublicKey, input.environmentPublicKey),
            ne(relayEnvironmentCredentials.credentialId, credential.credentialId),
            isNull(relayEnvironmentCredentials.revokedAt),
          ),
        )
        .pipe(
          Effect.mapError(
            (cause) =>
              new EnvironmentCredentialCreatePersistenceError({
                stage: "revoke-previous-credentials",
                environmentId: input.environmentId,
                credentialId: credential.credentialId,
                cause,
              }),
          ),
        );
      return credential.token;
    }),

    authenticate: Effect.fn("relay.environment_credentials.authenticate")(function* (token) {
      const credentialHash = yield* hashToken(token).pipe(
        Effect.mapError(
          (cause) =>
            new EnvironmentCredentialAuthenticatePersistenceError({
              stage: "hash-token",
              cause,
            }),
        ),
      );
      const nowMs = yield* Clock.currentTimeMillis;
      if (rejectedCredentials.has(credentialHash, nowMs)) {
        yield* Effect.annotateCurrentSpan({ "relay.auth.rejected_credential_cached": true });
        return Option.none();
      }
      const rows = yield* db
        .select({
          credentialId: relayEnvironmentCredentials.credentialId,
          environmentId: relayEnvironmentCredentials.environmentId,
          environmentPublicKey: relayEnvironmentCredentials.environmentPublicKey,
        })
        .from(relayEnvironmentCredentials)
        .where(
          and(
            eq(relayEnvironmentCredentials.credentialHash, credentialHash),
            isNull(relayEnvironmentCredentials.revokedAt),
            exists(
              new QueryBuilder()
                .select({ userId: relayEnvironmentLinks.userId })
                .from(relayEnvironmentLinks)
                .where(
                  and(
                    eq(
                      relayEnvironmentLinks.environmentId,
                      relayEnvironmentCredentials.environmentId,
                    ),
                    eq(
                      relayEnvironmentLinks.environmentPublicKey,
                      relayEnvironmentCredentials.environmentPublicKey,
                    ),
                    isNull(relayEnvironmentLinks.revokedAt),
                  ),
                )
                .offset(PLAN_SEPARATELY),
            ),
          ),
        )
        .limit(1)
        .pipe(
          Effect.mapError(
            (cause) =>
              new EnvironmentCredentialAuthenticatePersistenceError({
                stage: "lookup-credential",
                cause,
              }),
          ),
        );
      const row = rows[0];
      if (!row) {
        rejectedCredentials.add(credentialHash, nowMs);
        return Option.none();
      }
      yield* Effect.annotateCurrentSpan({ "relay.environment_id": row.environmentId });
      return Option.some({
        credentialId: row.credentialId,
        environmentId: row.environmentId,
        environmentPublicKey: row.environmentPublicKey,
      });
    }),

    authenticateBound: Effect.fn("relay.environment_credentials.authenticate_bound")(
      function* (token) {
        const credentialHash = yield* hashToken(token).pipe(
          Effect.mapError(
            (cause) =>
              new EnvironmentCredentialAuthenticatePersistenceError({ stage: "hash-token", cause }),
          ),
        );
        const rows = yield* db
          .select({
            credentialId: relayEnvironmentCredentials.credentialId,
            userId: relayEnvironmentCredentials.userId,
            environmentId: relayEnvironmentCredentials.environmentId,
            environmentPublicKey: relayEnvironmentCredentials.environmentPublicKey,
          })
          .from(relayEnvironmentCredentials)
          .where(
            and(
              eq(relayEnvironmentCredentials.credentialHash, credentialHash),
              isNull(relayEnvironmentCredentials.revokedAt),
            ),
          )
          .limit(1)
          .pipe(
            Effect.mapError(
              (cause) =>
                new EnvironmentCredentialAuthenticatePersistenceError({
                  stage: "lookup-credential",
                  cause,
                }),
            ),
          );
        const credential = rows[0];
        if (credential === undefined) return { kind: "not-authorized" };
        if (credential.userId === null) return { kind: "relink-required" };
        const links = yield* db
          .select({ userId: relayEnvironmentLinks.userId })
          .from(relayEnvironmentLinks)
          .where(
            and(
              eq(relayEnvironmentLinks.userId, credential.userId),
              eq(relayEnvironmentLinks.environmentId, credential.environmentId),
              eq(relayEnvironmentLinks.environmentPublicKey, credential.environmentPublicKey),
              isNull(relayEnvironmentLinks.revokedAt),
            ),
          )
          .limit(1)
          .pipe(
            Effect.mapError(
              (cause) =>
                new EnvironmentCredentialAuthenticatePersistenceError({
                  stage: "lookup-credential",
                  cause,
                }),
            ),
          );
        if (links.length === 0) return { kind: "not-authorized" };
        const principal = yield* decodeBoundCredentialPrincipal({
          accountId: credential.userId,
          credentialId: credential.credentialId,
          environmentId: credential.environmentId,
          environmentPublicKey: credential.environmentPublicKey,
        }).pipe(
          Effect.mapError(
            (cause) =>
              new EnvironmentCredentialAuthenticatePersistenceError({
                stage: "lookup-credential",
                cause,
              }),
          ),
        );
        return { kind: "bound", principal };
      },
    ),

    revokeForEnvironmentPublicKey: Effect.fn(
      "relay.environment_credentials.revoke_for_environment_public_key",
    )(function* (input) {
      yield* Effect.annotateCurrentSpan({ "relay.environment_id": input.environmentId });
      const revokedAt = DateTime.formatIso(yield* DateTime.now);
      const rows = yield* db
        .update(relayEnvironmentCredentials)
        .set({
          revokedAt,
          updatedAt: revokedAt,
        })
        .where(
          and(
            eq(relayEnvironmentCredentials.environmentId, input.environmentId),
            eq(relayEnvironmentCredentials.environmentPublicKey, input.environmentPublicKey),
            isNull(relayEnvironmentCredentials.revokedAt),
            notExists(
              new QueryBuilder()
                .select({ userId: relayEnvironmentLinks.userId })
                .from(relayEnvironmentLinks)
                .where(
                  and(
                    eq(relayEnvironmentLinks.environmentId, input.environmentId),
                    eq(relayEnvironmentLinks.environmentPublicKey, input.environmentPublicKey),
                    isNull(relayEnvironmentLinks.revokedAt),
                  ),
                ),
            ),
          ),
        )
        .returning({
          credentialId: relayEnvironmentCredentials.credentialId,
        })
        .pipe(
          Effect.mapError(
            (cause) =>
              new EnvironmentCredentialRevokePersistenceError({
                environmentId: input.environmentId,
                cause,
              }),
          ),
        );
      return rows.length > 0;
    }),

    pruneRevoked: Effect.gen(function* () {
      const before = DateTime.formatIso(
        DateTime.subtract(yield* DateTime.now, {
          days: REVOKED_ENVIRONMENT_CREDENTIAL_RETENTION_DAYS,
        }),
      );
      yield* Effect.annotateCurrentSpan({ "relay.environment_credentials_prune.before": before });
      const deleted = yield* db
        .delete(relayEnvironmentCredentials)
        .where(
          inArray(
            relayEnvironmentCredentials.credentialId,
            new QueryBuilder()
              .select({ credentialId: relayEnvironmentCredentials.credentialId })
              .from(relayEnvironmentCredentials)
              .where(lt(relayEnvironmentCredentials.revokedAt, before))
              .limit(ENVIRONMENT_CREDENTIAL_PRUNE_BATCH_SIZE),
          ),
        )
        .returning({ credentialId: relayEnvironmentCredentials.credentialId });
      yield* Effect.annotateCurrentSpan({
        "relay.environment_credentials_prune.deleted": deleted.length,
      });
      return deleted.length;
    }).pipe(
      Effect.mapError((cause) => new EnvironmentCredentialPrunePersistenceError({ cause })),
      Effect.withSpan("relay.environment_credentials.prune_revoked"),
    ),
  });
});

export const layer = Layer.effect(EnvironmentCredentials, make);
