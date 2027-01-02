import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import { PgDialect } from "drizzle-orm/pg-core";

import * as RelayDb from "../db.ts";
import * as PgliteRelayDb from "../persistence/pgliteRelayDb.testkit.ts";
import {
  relayEnvironmentLinks,
  relayManagedEndpointAllocations,
  relayManagedTunnelLimits,
  relayScAccountHeads,
  relayScProjectLinks,
} from "../persistence/schema.ts";
import * as EnvironmentLinks from "./EnvironmentLinks.ts";

describe("EnvironmentLinks", () => {
  it.effect("revokes only the active link owned by the requesting user", () => {
    const updateValues: Array<Record<string, unknown>> = [];
    const whereConditions: Array<unknown> = [];
    const fakeDb = {
      update: (table: unknown) => {
        expect(table).toBe(relayEnvironmentLinks);
        return {
          set: (values: Record<string, unknown>) => {
            updateValues.push(values);
            return {
              where: (condition: unknown) => {
                whereConditions.push(condition);
                return {
                  returning: () => {
                    return Effect.succeed([{ environmentId: "env-1" }]);
                  },
                };
              },
            };
          },
        };
      },
    } as unknown as RelayDb.RelayDb["Service"];

    return Effect.gen(function* () {
      const links = yield* EnvironmentLinks.EnvironmentLinks;
      const revoked = yield* links.revokeForUser({
        userId: "user-1",
        environmentId: "env-1",
        linkedAt: "2026-05-25T00:00:00.000Z",
      });

      expect(revoked).toBe(true);
      expect(updateValues).toHaveLength(1);
      expect(updateValues[0]?.revokedAt).toEqual(updateValues[0]?.updatedAt);
      expect(typeof updateValues[0]?.revokedAt).toBe("string");
      expect(whereConditions).toHaveLength(1);

      const dialect = new PgDialect();
      const query = dialect.sqlToQuery(whereConditions[0] as never);
      expect(query.sql).toContain('"relay_environment_links"."user_id" = $1');
      expect(query.sql).toContain('"relay_environment_links"."environment_id" = $2');
      expect(query.sql).toContain('"relay_environment_links"."created_at" = $3');
      expect(query.sql).toContain('"relay_environment_links"."revoked_at" is null');
      expect(query.params).toEqual(["user-1", "env-1", "2026-05-25T00:00:00.000Z"]);
    }).pipe(
      Effect.provide(
        EnvironmentLinks.layer.pipe(Layer.provide(Layer.succeed(RelayDb.RelayDb, fakeDb))),
      ),
    );
  });

  it.effect(
    "[control:tunnel-limit-of-account] lists the active environments of an account with its own tunnel limit",
    () =>
      Effect.gen(function* () {
        const at = "2026-12-01T00:00:00.000Z";
        const link = (userId: string, environmentId: string, revokedAt: string | null = null) => ({
          userId,
          environmentId,
          environmentPublicKey: "key-1",
          endpointHttpBaseUrl: "https://environment.test",
          endpointWsBaseUrl: "wss://environment.test",
          endpointProviderKind: "cloudflare_tunnel",
          revokedAt,
          createdAt: at,
          updatedAt: at,
        });
        const db = yield* RelayDb.RelayDb;
        yield* db
          .insert(relayEnvironmentLinks)
          .values([
            link("raised", "studio"),
            link("raised", "laptop"),
            link("raised", "sold", at),
            link("default", "desktop"),
          ]);
        yield* db.insert(relayManagedTunnelLimits).values([
          { userId: "raised", maxTunnels: 10, createdAt: at, updatedAt: at },
          { userId: "raised-and-empty", maxTunnels: 5, createdAt: at, updatedAt: at },
        ]);
        const links = yield* EnvironmentLinks.EnvironmentLinks;
        const listed = Effect.fnUntraced(function* (userId: string) {
          const { environments, maxTunnels } = yield* links.listForUser({ userId });
          return { maxTunnels, ids: environments.map((row) => row.environmentId).toSorted() };
        });

        expect(yield* listed("raised")).toEqual({ maxTunnels: 10, ids: ["laptop", "studio"] });
        expect(yield* listed("default")).toEqual({ maxTunnels: 3, ids: ["desktop"] });
        expect(yield* listed("raised-and-empty")).toEqual({ maxTunnels: 5, ids: [] });
      }).pipe(
        Effect.provide(
          EnvironmentLinks.layer.pipe(Layer.provideMerge(PgliteRelayDb.layerMigrated)),
        ),
      ),
  );

  it.effect("prunes old revoked links that no tunnel teardown or shared context refers to", () =>
    Effect.gen(function* () {
      const now = DateTime.makeUnsafe("2026-12-01T00:00:00.000Z");
      yield* TestClock.setTime(now.epochMilliseconds);
      const daysAgo = (days: number) => DateTime.formatIso(DateTime.subtract(now, { days }));
      const db = yield* RelayDb.RelayDb;
      const link = (environmentId: string, revokedAt: string | null) => ({
        userId: "user-1",
        environmentId,
        environmentPublicKey: "key-1",
        endpointHttpBaseUrl: "https://environment.test",
        endpointWsBaseUrl: "wss://environment.test",
        endpointProviderKind: "cloudflare_tunnel",
        revokedAt,
        createdAt: daysAgo(90),
        updatedAt: revokedAt ?? daysAgo(90),
      });
      yield* db
        .insert(relayEnvironmentLinks)
        .values([
          link("old-revoked", daysAgo(31)),
          link("owed-teardown", daysAgo(31)),
          link("shared-context", daysAgo(31)),
          link("recently-revoked", daysAgo(29)),
          link("active", null),
        ]);
      yield* db.insert(relayManagedEndpointAllocations).values({
        userId: "user-1",
        environmentId: "owed-teardown",
        hostname: "owed.example.test",
        tunnelName: "owed-tunnel",
        createdAt: daysAgo(90),
        updatedAt: daysAgo(40),
      });
      yield* db.insert(relayScAccountHeads).values({
        accountId: "user-1",
        enabledAt: daysAgo(90),
        updatedAt: daysAgo(90),
      });
      yield* db.insert(relayScProjectLinks).values({
        accountId: "user-1",
        environmentId: "shared-context",
        localProjectId: "project-1",
        sharedProjectId: "shared-project-1",
        generation: 1,
        state: "unlinked",
        captureEnabled: false,
        changedAt: 0,
      });
      const links = yield* EnvironmentLinks.EnvironmentLinks;

      expect(yield* links.pruneRevoked).toBe(1);
      expect(
        (yield* db.select().from(relayEnvironmentLinks)).map((row) => row.environmentId).toSorted(),
      ).toEqual(["active", "owed-teardown", "recently-revoked", "shared-context"]);
    }).pipe(
      Effect.provide(EnvironmentLinks.layer.pipe(Layer.provideMerge(PgliteRelayDb.layerMigrated))),
    ),
  );
});
