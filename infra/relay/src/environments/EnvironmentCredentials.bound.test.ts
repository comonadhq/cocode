import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { describe, expect, it } from "@effect/vitest";
import { and, eq } from "drizzle-orm";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as RelayDb from "../db.ts";
import * as PgliteRelayDb from "../persistence/pgliteRelayDb.testkit.ts";
import { relayEnvironmentLinks } from "../persistence/schema.ts";
import * as EnvironmentCredentials from "./EnvironmentCredentials.ts";

const testLayer = EnvironmentCredentials.layer.pipe(
  Layer.provideMerge(PgliteRelayDb.layerMigrated),
  Layer.provide(NodeCrypto.layer),
);

describe("shared-context environment authority", () => {
  it.effect(
    "keeps the credential's exact account and rejects its revoked link [control:sc-binding-exact]",
    () =>
      Effect.gen(function* () {
        const db = yield* RelayDb.RelayDb;
        const credentials = yield* EnvironmentCredentials.EnvironmentCredentials;
        yield* db.insert(relayEnvironmentLinks).values(
          ["account-one", "account-two"].map((userId) => ({
            userId,
            environmentId: "environment-one",
            environmentPublicKey: "public-key-one",
            endpointHttpBaseUrl: "https://environment.example.test",
            endpointWsBaseUrl: "wss://environment.example.test",
            endpointProviderKind: "manual",
            createdAt: "2026-11-05T00:00:00Z",
            updatedAt: "2026-11-05T00:00:00Z",
          })),
        );
        const credential = yield* credentials.create({
          userId: "account-one",
          environmentId: "environment-one",
          environmentPublicKey: "public-key-one",
        });
        const initial = yield* credentials.authenticateBound(credential);
        if (initial.kind !== "bound") {
          throw new Error(`Expected an exact account binding, received ${initial.kind}`);
        }
        expect({
          kind: initial.kind,
          accountId: initial.principal.accountId,
          environmentId: initial.principal.environmentId,
          environmentPublicKey: initial.principal.environmentPublicKey,
        }).toEqual({
          kind: "bound",
          accountId: "account-one",
          environmentId: "environment-one",
          environmentPublicKey: "public-key-one",
        });

        yield* db
          .update(relayEnvironmentLinks)
          .set({ revokedAt: "2026-11-05T01:00:00Z" })
          .where(
            and(
              eq(relayEnvironmentLinks.userId, "account-one"),
              eq(relayEnvironmentLinks.environmentId, "environment-one"),
            ),
          );
        expect(yield* credentials.authenticateBound(credential)).toEqual({
          kind: "not-authorized",
        });
      }).pipe(Effect.provide(testLayer)),
  );
});
