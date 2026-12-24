import { AuthMcpClient } from "@cocode/contracts/auth";
import {
  RelayMcpClientEnvironmentSnapshot,
  RelayMcpClientsPublishProofInvalidReason,
  RelayMcpClientsPublishProofPayload,
} from "@cocode/contracts/relay";
import {
  normalizeRelayIssuer,
  RELAY_MCP_CLIENTS_PUBLISH_TYP,
  RelayJwtError,
  verifyRelayJwt,
} from "@cocode/shared/relayJwt";
import { stableStringify } from "@cocode/shared/relaySigning";
import { and, asc, eq, isNull, lt, lte, notExists, or, sql } from "drizzle-orm";
import { QueryBuilder } from "drizzle-orm/pg-core";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as Signature from "effect/crypto/Signature";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as DpopProofs from "../auth/DpopProofs.ts";
import * as RelayConfiguration from "../Config.ts";
import * as RelayDb from "../db.ts";
import { relayEnvironmentLinks, relayMcpClientSnapshots } from "../persistence/schema.ts";

export class McpClientSnapshotProofInvalid extends Schema.TaggedError<McpClientSnapshotProofInvalid>()(
  "McpClientSnapshotProofInvalid",
  {
    environmentId: Schema.String,
    reason: RelayMcpClientsPublishProofInvalidReason,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Environment '${this.environmentId}' MCP client snapshot proof is invalid: ${this.reason}`;
  }
}

export class McpClientSnapshotPersistenceError extends Schema.TaggedError<McpClientSnapshotPersistenceError>()(
  "McpClientSnapshotPersistenceError",
  {
    operation: Schema.Literals(["publish", "list_for_user", "remove_unlinked", "prune"]),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to ${this.operation} MCP client snapshots.`;
  }
}

export class McpClientSnapshots extends Context.Service<
  McpClientSnapshots,
  {
    readonly publish: (input: {
      readonly environmentId: string;
      readonly environmentPublicKey: string;
      readonly proof: string;
    }) => Effect.Effect<void, McpClientSnapshotProofInvalid | McpClientSnapshotPersistenceError>;
    readonly listForUser: (input: {
      readonly userId: string;
    }) => Effect.Effect<
      ReadonlyArray<RelayMcpClientEnvironmentSnapshot>,
      McpClientSnapshotPersistenceError
    >;
    readonly removeUnlinked: (input: {
      readonly environmentId: string;
      readonly environmentPublicKey: string;
    }) => Effect.Effect<void, McpClientSnapshotPersistenceError>;
    readonly prune: Effect.Effect<number, McpClientSnapshotPersistenceError>;
  }
>()("cocode-relay/mcpClients/McpClientSnapshots") {}

const SignedSnapshotPayload = Schema.toCodecJson(RelayMcpClientsPublishProofPayload);
const encodeClients = Schema.encodeEffect(Schema.toCodecJson(Schema.Array(AuthMcpClient)));
const decodeStoredSnapshot = Schema.decodeUnknownOption(
  Schema.toCodecJson(RelayMcpClientEnvironmentSnapshot),
);

const latestExpiry = (clients: ReadonlyArray<AuthMcpClient>) =>
  clients.reduce<DateTime.Utc | null>(
    (latest, client) =>
      latest === null || DateTime.isGreaterThan(client.expiresAt, latest)
        ? client.expiresAt
        : latest,
    null,
  );

const make = Effect.gen(function* () {
  const db = yield* RelayDb.RelayDb;
  const proofReplay = yield* DpopProofs.DpopProofReplay;
  const config = yield* RelayConfiguration.RelayConfiguration;
  const digests = yield* Digest.Digest;
  const signature = yield* Signature.Signature;

  const liveLinkHoldsSnapshotKey = new QueryBuilder()
    .select({ held: sql`1` })
    .from(relayEnvironmentLinks)
    .where(
      and(
        eq(relayEnvironmentLinks.environmentId, relayMcpClientSnapshots.environmentId),
        eq(
          relayEnvironmentLinks.environmentPublicKey,
          relayMcpClientSnapshots.environmentPublicKey,
        ),
        isNull(relayEnvironmentLinks.revokedAt),
      ),
    );

  const replayThumbprint = (input: {
    readonly environmentId: string;
    readonly environmentPublicKey: string;
  }) =>
    digests
      .digest(
        Digest.sha256,
        new TextEncoder().encode(
          stableStringify({
            environmentId: input.environmentId,
            environmentPublicKey: input.environmentPublicKey,
          }),
        ),
      )
      .pipe(Effect.map((digest) => `env-mcp-clients:${Base64Url.encode(digest)}`));

  const prune: McpClientSnapshots["Service"]["prune"] = Effect.gen(function* () {
    const now = DateTime.formatIso(yield* DateTime.now);
    const pruned = yield* db
      .delete(relayMcpClientSnapshots)
      .where(or(lte(relayMcpClientSnapshots.expiresAt, now), notExists(liveLinkHoldsSnapshotKey)))
      .returning({ environmentId: relayMcpClientSnapshots.environmentId })
      .pipe(
        Effect.mapError(
          (cause) => new McpClientSnapshotPersistenceError({ operation: "prune", cause }),
        ),
      );
    return pruned.length;
  }).pipe(Effect.withSpan("relay.mcp_client_snapshots.prune"));

  return McpClientSnapshots.of({
    publish: Effect.fn("relay.mcp_client_snapshots.publish")(function* (input) {
      yield* Effect.annotateCurrentSpan({ "relay.environment_id": input.environmentId });
      const invalid = (reason: RelayMcpClientsPublishProofInvalidReason, cause?: unknown) =>
        new McpClientSnapshotProofInvalid({
          environmentId: input.environmentId,
          reason,
          ...(cause === undefined ? {} : { cause }),
        });
      const persistenceFailed = (cause: unknown) =>
        new McpClientSnapshotPersistenceError({ operation: "publish", cause });
      const now = yield* DateTime.now;
      const proof = yield* verifyRelayJwt(SignedSnapshotPayload, {
        publicKey: input.environmentPublicKey,
        token: input.proof,
        typ: RELAY_MCP_CLIENTS_PUBLISH_TYP,
        issuer: `cocode-env:${input.environmentId}`,
        audience: normalizeRelayIssuer(config.relayIssuer),
      }).pipe(
        Effect.mapError((cause) =>
          invalid(
            RelayJwtError.diagnosticCode(cause) === "ClaimValidationFailed.exp.expired"
              ? "expired"
              : "invalid_signature_or_payload",
            cause,
          ),
        ),
        Effect.provideService(Signature.Signature, signature),
      );
      const replayExpiresAt = DateTime.make(proof.exp * 1_000);
      if (
        proof.environmentId !== input.environmentId ||
        proof.sub !== input.environmentId ||
        Option.isNone(replayExpiresAt)
      ) {
        return yield* invalid("invalid_signature_or_payload");
      }
      const consumed = yield* replayThumbprint(input).pipe(
        Effect.flatMap((thumbprint) =>
          proofReplay.consume({
            thumbprint,
            jti: proof.jti,
            iat: proof.iat,
            expiresAt: replayExpiresAt.value,
          }),
        ),
        Effect.mapError(persistenceFailed),
      );
      if (!consumed) {
        return yield* invalid("replayed_nonce");
      }

      const clients = yield* encodeClients(proof.snapshot.clients).pipe(
        Effect.mapError(persistenceFailed),
      );
      const generatedAt = DateTime.formatIso(proof.snapshot.generatedAt);
      const latest = latestExpiry(proof.snapshot.clients);
      const expiresAt = latest === null ? null : DateTime.formatIso(latest);
      const receivedAt = DateTime.formatIso(now);
      yield* db
        .insert(relayMcpClientSnapshots)
        .values({
          environmentId: input.environmentId,
          environmentPublicKey: input.environmentPublicKey,
          clients,
          generatedAt,
          expiresAt,
          createdAt: receivedAt,
          updatedAt: receivedAt,
        })
        .onConflictDoUpdate({
          target: [
            relayMcpClientSnapshots.environmentId,
            relayMcpClientSnapshots.environmentPublicKey,
          ],
          set: { clients, generatedAt, expiresAt, updatedAt: receivedAt },
          setWhere: lt(relayMcpClientSnapshots.generatedAt, generatedAt),
        })
        .pipe(Effect.mapError(persistenceFailed));
    }),

    listForUser: Effect.fn("relay.mcp_client_snapshots.list_for_user")(function* (input) {
      const now = yield* DateTime.now;
      const rows = yield* db
        .select({
          environmentId: relayMcpClientSnapshots.environmentId,
          receivedAt: relayMcpClientSnapshots.updatedAt,
          clients: relayMcpClientSnapshots.clients,
        })
        .from(relayMcpClientSnapshots)
        .innerJoin(
          relayEnvironmentLinks,
          and(
            eq(relayEnvironmentLinks.environmentId, relayMcpClientSnapshots.environmentId),
            eq(
              relayEnvironmentLinks.environmentPublicKey,
              relayMcpClientSnapshots.environmentPublicKey,
            ),
          ),
        )
        .where(
          and(
            eq(relayEnvironmentLinks.userId, input.userId),
            isNull(relayEnvironmentLinks.revokedAt),
          ),
        )
        .orderBy(asc(relayMcpClientSnapshots.environmentId))
        .pipe(
          Effect.mapError(
            (cause) => new McpClientSnapshotPersistenceError({ operation: "list_for_user", cause }),
          ),
        );
      return rows.flatMap((row) =>
        Option.toArray(decodeStoredSnapshot(row)).map((snapshot) => ({
          ...snapshot,
          clients: snapshot.clients.filter((client) =>
            DateTime.isGreaterThan(client.expiresAt, now),
          ),
        })),
      );
    }),

    removeUnlinked: Effect.fn("relay.mcp_client_snapshots.remove_unlinked")(function* (input) {
      yield* Effect.annotateCurrentSpan({ "relay.environment_id": input.environmentId });
      yield* db
        .delete(relayMcpClientSnapshots)
        .where(
          and(
            eq(relayMcpClientSnapshots.environmentId, input.environmentId),
            eq(relayMcpClientSnapshots.environmentPublicKey, input.environmentPublicKey),
            notExists(liveLinkHoldsSnapshotKey),
          ),
        )
        .pipe(
          Effect.mapError(
            (cause) =>
              new McpClientSnapshotPersistenceError({ operation: "remove_unlinked", cause }),
          ),
        );
    }),

    prune,
  });
});

export const layer = Layer.effect(McpClientSnapshots, make);
