import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { describe, expect, it } from "@effect/vitest";
import { ControlEnvelope } from "@cocode/contracts/sharedContext";
import { sha256 } from "@noble/hashes/sha2.js";
import { and, asc, eq } from "drizzle-orm";
import * as Effect from "effect/Effect";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as RelayDb from "../db.ts";
import * as PgliteRelayDb from "../persistence/pgliteRelayDb.testkit.ts";
import { relayEnvironmentCredentials, relayEnvironmentLinks } from "../persistence/schema.ts";
import * as DistillQualifications from "../sharedContext/DistillQualifications.ts";
import * as SharedContextLedger from "../sharedContext/SharedContextLedger.ts";
import * as EnvironmentCredentials from "./EnvironmentCredentials.ts";

const testLayer = EnvironmentCredentials.layer.pipe(
  Layer.provideMerge(PgliteRelayDb.layerMigrated),
  Layer.provide(NodeCrypto.layer),
);

const enableSharedContext = Schema.decodeSync(ControlEnvelope)({
  idempotencyKey: "enable-context-one",
  command: { _tag: "enable-shared-context", limitBytes: 26214400 },
});
const legacyToken = "t3env_legacy_secret";
const keyReplacedToken = "t3env_key_replaced_secret";
const unlinkRaceToken = "t3env_unlink_race_secret";
const tokenHash = (token: string) => Base64Url.encode(sha256(new TextEncoder().encode(token)));
const dbWithLegacyCredentials = PgliteRelayDb.layerMigratedWith({
  migration: "20261105185842_shared_context",
  statements: [
    `INSERT INTO relay_environment_links
      (user_id, environment_id, environment_public_key, endpoint_http_base_url,
       endpoint_ws_base_url, endpoint_provider_kind, revoked_at, created_at, updated_at)
    VALUES
      ('account-one', 'env-legacy', 'key-legacy', 'https://e.test', 'wss://e.test', 'manual', NULL, '2026-10-26T00:00:00Z', '2026-10-26T00:00:00Z'),
      ('account-two', 'env-legacy', 'key-legacy', 'https://e.test', 'wss://e.test', 'manual', '2026-10-25T12:00:00Z', '2026-10-20T00:00:00Z', '2026-10-25T12:00:00Z'),
      ('account-one', 'env-key-replaced', 'key-replaced-old', 'https://e.test', 'wss://e.test', 'manual', NULL, '2026-10-01T00:00:00Z', '2026-10-01T00:00:00Z'),
      ('account-three', 'env-key-replaced', 'key-replaced-new', 'https://e.test', 'wss://e.test', 'manual', NULL, '2026-10-02T00:00:00Z', '2026-10-04T00:00:00Z'),
      ('account-one', 'env-shared', 'key-shared', 'https://e.test', 'wss://e.test', 'manual', NULL, '2026-10-26T00:00:00Z', '2026-10-26T00:00:00Z'),
      ('account-two', 'env-shared', 'key-shared', 'https://e.test', 'wss://e.test', 'manual', NULL, '2026-10-26T00:00:00Z', '2026-10-26T00:00:00Z'),
      ('account-one', 'env-rotated', 'key-new', 'https://e.test', 'wss://e.test', 'manual', NULL, '2026-10-26T00:00:00Z', '2026-10-26T00:00:00Z'),
      ('account-one', 'env-unlinked', 'key-unlinked', 'https://e.test', 'wss://e.test', 'manual', '2026-10-27T00:00:00Z', '2026-10-26T00:00:00Z', '2026-10-27T00:00:00Z'),
      ('account-one', 'env-unlinked-new-id', 'key-unlinked', 'https://e.test', 'wss://e.test', 'manual', NULL, '2026-10-28T00:00:00Z', '2026-10-28T00:00:00Z'),
      ('account-one', 'env-owned', 'key-owned', 'https://e.test', 'wss://e.test', 'manual', NULL, '2026-10-26T00:00:00Z', '2026-10-26T00:00:00Z'),
      ('account-one', 'env-minter-unlinked', 'key-minter-unlinked', 'https://e.test', 'wss://e.test', 'manual', NULL, '2026-10-01T00:00:00Z', '2026-10-01T00:00:00Z'),
      ('account-two', 'env-minter-unlinked', 'key-minter-unlinked', 'https://e.test', 'wss://e.test', 'manual', '2026-10-03T00:00:00Z', '2026-10-02T00:00:00Z', '2026-10-03T00:00:00Z'),
      ('account-one', 'env-unlink-race', 'key-unlink-race', 'https://e.test', 'wss://e.test', 'manual', NULL, '2026-10-09T00:00:00.000Z', '2026-10-09T00:00:00.000Z'),
      ('account-two', 'env-unlink-race', 'key-unlink-race', 'https://e.test', 'wss://e.test', 'manual', '2026-10-10T00:00:00.002Z', '2026-10-10T00:00:00.000Z', '2026-10-10T00:00:00.002Z')`,
    `INSERT INTO relay_environment_credentials
      (credential_id, user_id, environment_id, environment_public_key, credential_hash,
       revoked_at, created_at, updated_at)
    VALUES
      ('key-replaced', NULL, 'env-key-replaced', 'key-replaced-old', '${tokenHash(keyReplacedToken)}', NULL, '2026-10-02T00:00:00Z', '2026-10-02T00:00:00Z'),
      ('legacy', NULL, 'env-legacy', 'key-legacy', '${tokenHash(legacyToken)}', NULL, '2026-10-26T00:00:00Z', '2026-10-26T00:00:00Z'),
      ('legacy-old', NULL, 'env-legacy', 'key-legacy', 'hash-legacy-old', '2026-10-26T00:00:00Z', '2026-10-25T18:00:00Z', '2026-10-26T00:00:00Z'),
      ('shared', NULL, 'env-shared', 'key-shared', 'hash-shared', NULL, '2026-10-26T00:00:00Z', '2026-10-26T00:00:00Z'),
      ('rotated', NULL, 'env-rotated', 'key-old', 'hash-rotated', NULL, '2026-10-26T00:00:00Z', '2026-10-26T00:00:00Z'),
      ('unlinked', NULL, 'env-unlinked', 'key-unlinked', 'hash-unlinked', NULL, '2026-10-26T00:00:00Z', '2026-10-26T00:00:00Z'),
      ('owned', 'account-two', 'env-owned', 'key-owned', 'hash-owned', NULL, '2026-11-06T13:00:00Z', '2026-11-06T13:00:00Z'),
      ('minter-unlinked', NULL, 'env-minter-unlinked', 'key-minter-unlinked', 'hash-minter-unlinked', NULL, '2026-10-02T00:00:00Z', '2026-10-02T00:00:00Z'),
      ('unlink-race', NULL, 'env-unlink-race', 'key-unlink-race', '${tokenHash(unlinkRaceToken)}', NULL, '2026-10-10T00:00:00.005Z', '2026-10-10T00:00:00.005Z')`,
  ],
});
const backfillLayer = Layer.mergeAll(EnvironmentCredentials.layer, SharedContextLedger.layer).pipe(
  Layer.provideMerge(dbWithLegacyCredentials),
  Layer.provide(NodeCrypto.layer),
  Layer.provide(DistillQualifications.layer),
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

  it.effect(
    "binds a credential linked before shared context to the account of its only live link [control:sc-legacy-credential-backfill]",
    () =>
      Effect.gen(function* () {
        const db = yield* RelayDb.RelayDb;
        const credentials = yield* EnvironmentCredentials.EnvironmentCredentials;
        const ledger = yield* SharedContextLedger.SharedContextLedger;
        const actor = yield* SharedContextLedger.controlActorFrom({
          userId: "account-one",
          token: "fixture-user-session",
        });
        yield* ledger.control(actor, enableSharedContext);
        const state = yield* ledger.query(actor, { _tag: "overview" });
        if (state._tag !== "overview") throw new Error(`Expected an overview, got ${state._tag}`);

        expect({
          environments: state.overview.environments.map(({ environmentId, state }) => ({
            environmentId,
            state,
          })),
          legacy: yield* credentials.authenticateBound(legacyToken),
          keyReplaced: yield* credentials.authenticateBound(keyReplacedToken),
          unlinkRace: yield* credentials.authenticateBound(unlinkRaceToken),
          owners: yield* db
            .select({
              credentialId: relayEnvironmentCredentials.credentialId,
              userId: relayEnvironmentCredentials.userId,
            })
            .from(relayEnvironmentCredentials)
            .orderBy(asc(relayEnvironmentCredentials.credentialId)),
        }).toEqual({
          environments: [
            { environmentId: "env-key-replaced", state: "relink-required" },
            { environmentId: "env-legacy", state: "bound" },
            { environmentId: "env-minter-unlinked", state: "relink-required" },
            { environmentId: "env-owned", state: "relink-required" },
            { environmentId: "env-rotated", state: "relink-required" },
            { environmentId: "env-shared", state: "relink-required" },
            { environmentId: "env-unlink-race", state: "relink-required" },
            { environmentId: "env-unlinked", state: "revoked" },
            { environmentId: "env-unlinked-new-id", state: "relink-required" },
          ],
          legacy: {
            kind: "bound",
            principal: {
              accountId: "account-one",
              credentialId: "legacy",
              environmentId: "env-legacy",
              environmentPublicKey: "key-legacy",
            },
          },
          keyReplaced: { kind: "relink-required" },
          unlinkRace: { kind: "relink-required" },
          owners: [
            { credentialId: "key-replaced", userId: null },
            { credentialId: "legacy", userId: "account-one" },
            { credentialId: "legacy-old", userId: null },
            { credentialId: "minter-unlinked", userId: null },
            { credentialId: "owned", userId: "account-two" },
            { credentialId: "rotated", userId: null },
            { credentialId: "shared", userId: null },
            { credentialId: "unlink-race", userId: null },
            { credentialId: "unlinked", userId: null },
          ],
        });
      }).pipe(Effect.provide(backfillLayer)),
  );
});
