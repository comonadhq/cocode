import * as NodeCryptoLayer from "@effect/platform-node/NodeCrypto";
import { describe, expect, it } from "@effect/vitest";
import { eq } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as TestClock from "effect/testing/TestClock";

import * as RelayDb from "../db.ts";
import * as PgliteRelayDb from "../persistence/pgliteRelayDb.testkit.ts";
import { relayEnvironmentCredentials, relayEnvironmentLinks } from "../persistence/schema.ts";
import * as EnvironmentCredentials from "./EnvironmentCredentials.ts";

describe("EnvironmentCredentials", () => {
  it.effect("does not retain credential tokens when lookup persistence fails", () => {
    const cause = new Error("database unavailable");
    const token = "t3env_sensitive-credential-token";
    const whereConditions: Array<unknown> = [];
    const fakeDb = {
      select: () => ({
        from: (table: unknown) => {
          expect(table).toBe(relayEnvironmentCredentials);
          return {
            where: (condition: unknown) => ({
              limit: () => {
                whereConditions.push(condition);
                return Effect.fail(cause);
              },
            }),
          };
        },
      }),
    } as unknown as RelayDb.RelayDb["Service"];

    return Effect.gen(function* () {
      const credentials = yield* EnvironmentCredentials.EnvironmentCredentials;
      const error = yield* Effect.flip(credentials.authenticate(token));

      expect(error).toMatchObject({
        _tag: "EnvironmentCredentialAuthenticatePersistenceError",
        stage: "lookup-credential",
      });
      expect(error.cause).toBe(cause);
      expect(error).not.toHaveProperty("token");
      expect(whereConditions).toHaveLength(1);

      const query = new PgDialect().sqlToQuery(whereConditions[0] as never);
      expect(query.sql).toContain("exists");
      expect(query.sql).toContain('"relay_environment_links"."environment_id"');
      expect(query.sql).toContain('"relay_environment_links"."environment_public_key"');
      expect(query.sql).toContain('"relay_environment_links"."revoked_at" is null');
    }).pipe(
      Effect.provide(
        EnvironmentCredentials.layer.pipe(
          Layer.provide(NodeCryptoLayer.layer),
          Layer.provide(Layer.succeed(RelayDb.RelayDb, fakeDb)),
        ),
      ),
    );
  });

  it.effect(
    "creates opaque credentials and revokes only older credentials for the same key",
    () => {
      const insertedValues: Array<{
        readonly credentialId: string;
        readonly environmentId: string;
        readonly environmentPublicKey: string;
        readonly credentialHash: string;
        readonly revokedAt: null;
        readonly createdAt: string;
        readonly updatedAt: string;
      }> = [];
      const staleCredentialRevocations: Array<{
        readonly values: Record<string, unknown>;
        readonly condition: unknown;
      }> = [];

      const fakeDb = {
        insert: (table: unknown) => {
          expect(table).toBe(relayEnvironmentCredentials);
          return {
            values: (values: (typeof insertedValues)[number]) => {
              insertedValues.push(values);
              return Effect.void;
            },
          };
        },
        update: (table: unknown) => {
          expect(table).toBe(relayEnvironmentCredentials);
          return {
            set: (values: Record<string, unknown>) => ({
              where: (condition: unknown) => {
                staleCredentialRevocations.push({ values, condition });
                return Effect.void;
              },
            }),
          };
        },
      } as unknown as RelayDb.RelayDb["Service"];

      return Effect.gen(function* () {
        const credentials = yield* EnvironmentCredentials.EnvironmentCredentials;
        const token = yield* credentials.create({
          environmentId: "env_test",
          environmentPublicKey: "environment-public-key",
        });
        const [, credentialId, secret] = token.split("_");

        expect(token).toMatch(/^t3env_[0-9a-f]{64}_[0-9a-f]{96}$/);
        expect(credentialId).toHaveLength(64);
        expect(secret).toHaveLength(96);
        expect(insertedValues).toHaveLength(1);
        expect(insertedValues[0]).toMatchObject({
          credentialId,
          environmentId: "env_test",
          environmentPublicKey: "environment-public-key",
          revokedAt: null,
        });
        expect(insertedValues[0]?.credentialHash).toMatch(/^[A-Za-z0-9_-]{43}$/);
        expect(insertedValues[0]?.credentialHash).not.toContain(token);
        expect(insertedValues[0]?.createdAt).toBe(insertedValues[0]?.updatedAt);
        expect(staleCredentialRevocations).toHaveLength(1);
        expect(staleCredentialRevocations[0]?.values.revokedAt).toEqual(
          staleCredentialRevocations[0]?.values.updatedAt,
        );

        const query = new PgDialect().sqlToQuery(staleCredentialRevocations[0]?.condition as never);
        expect(query.sql).toContain('"relay_environment_credentials"."environment_id" = $1');
        expect(query.sql).toContain(
          '"relay_environment_credentials"."environment_public_key" = $2',
        );
        expect(query.sql).toContain('"relay_environment_credentials"."credential_id" <> $3');
        expect(query.sql).toContain('"relay_environment_credentials"."revoked_at" is null');
        expect(query.params).toEqual(["env_test", "environment-public-key", credentialId]);
      }).pipe(
        Effect.provide(
          EnvironmentCredentials.layer.pipe(
            Layer.provide(NodeCryptoLayer.layer),
            Layer.provide(Layer.succeed(RelayDb.RelayDb, fakeDb)),
          ),
        ),
      );
    },
  );

  describe("with a database", () => {
    const layer = EnvironmentCredentials.layer.pipe(
      Layer.provide(NodeCryptoLayer.layer),
      Layer.provideMerge(PgliteRelayDb.layerMigrated),
    );

    it.effect("looks up a rejected credential again only after ten minutes", () =>
      Effect.gen(function* () {
        const db = yield* RelayDb.RelayDb;
        const credentials = yield* EnvironmentCredentials.EnvironmentCredentials;
        const now = "2026-12-01T00:00:00.000Z";
        yield* db.insert(relayEnvironmentLinks).values({
          userId: "user-1",
          environmentId: "env-1",
          environmentPublicKey: "key-1",
          endpointHttpBaseUrl: "https://environment.test",
          endpointWsBaseUrl: "wss://environment.test",
          endpointProviderKind: "manual",
          createdAt: now,
          updatedAt: now,
        });
        const token = yield* credentials.create({
          environmentId: "env-1",
          environmentPublicKey: "key-1",
        });
        const setRevokedAt = (revokedAt: string | null) =>
          db
            .update(relayEnvironmentCredentials)
            .set({ revokedAt })
            .where(eq(relayEnvironmentCredentials.environmentId, "env-1"));
        const accepted = credentials.authenticate(token).pipe(Effect.map(Option.isSome));

        expect(yield* accepted).toBe(true);
        yield* setRevokedAt(now);
        expect(yield* accepted).toBe(false);
        yield* setRevokedAt(null);
        expect(yield* accepted).toBe(false);
        yield* TestClock.adjust("10 minutes");
        expect(yield* accepted).toBe(true);
      }).pipe(Effect.provide(layer)),
    );

    it.effect("prunes credentials revoked over 30 days ago", () =>
      Effect.gen(function* () {
        const now = DateTime.makeUnsafe("2026-12-01T00:00:00.000Z");
        yield* TestClock.setTime(now.epochMilliseconds);
        const daysAgo = (days: number) => DateTime.formatIso(DateTime.subtract(now, { days }));
        const db = yield* RelayDb.RelayDb;
        const credentials = yield* EnvironmentCredentials.EnvironmentCredentials;
        const credential = (credentialId: string, revokedAt: string | null) => ({
          credentialId,
          environmentId: "env-1",
          environmentPublicKey: "key-1",
          credentialHash: `hash-${credentialId}`,
          revokedAt,
          createdAt: daysAgo(90),
          updatedAt: revokedAt ?? daysAgo(90),
        });
        yield* db
          .insert(relayEnvironmentCredentials)
          .values([
            credential("old-revoked", daysAgo(31)),
            credential("recently-revoked", daysAgo(29)),
            credential("active", null),
          ]);

        expect(yield* credentials.pruneRevoked).toBe(1);
        expect(
          (yield* db.select().from(relayEnvironmentCredentials))
            .map((row) => row.credentialId)
            .toSorted(),
        ).toEqual(["active", "recently-revoked"]);
      }).pipe(Effect.provide(layer)),
    );
  });
});
