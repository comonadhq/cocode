import { assert, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as AuthConnectDevices from "./AuthConnectDevices.ts";
import * as AuthPairingLinks from "./AuthPairingLinks.ts";
import * as SqlitePersistence from "./Sqlite.ts";

const layer = it.layer(
  Layer.mergeAll(AuthPairingLinks.layer, AuthConnectDevices.layer).pipe(
    Layer.provideMerge(SqlitePersistence.layerMemory),
  ),
);

const createdAt = DateTime.makeUnsafe("2026-11-20T00:00:00.000Z");
const expiresAt = DateTime.makeUnsafe("2026-11-20T00:10:00.000Z");
const now = DateTime.makeUnsafe("2026-11-20T00:01:00.000Z");

layer("AuthPairingLinks", (it) => {
  it.effect(
    "[control:auth-connect-untrusted-unspendable] holds a waiting Connect credential until its key is trusted, and keeps an approved request from being denied",
    () =>
      Effect.gen(function* () {
        const pairingLinks = yield* AuthPairingLinks.AuthPairingLinkRepository;
        const connectDevices = yield* AuthConnectDevices.AuthConnectDeviceRepository;
        const createRequest = (id: string, credential: string, proofKeyThumbprint: string) =>
          pairingLinks.create({
            id,
            credential,
            method: "one-time-token",
            scopes: ["access:read"],
            subject: "cloud-connect",
            label: "CoCode Connect",
            proofKeyThumbprint,
            requiresConnectApproval: true,
            createdAt,
            expiresAt,
          });
        const consume = (credential: string, proofKeyThumbprint: string) =>
          pairingLinks
            .consumeAvailable({ credential, proofKeyThumbprint, consumedAt: now, now })
            .pipe(Effect.map(Option.map((link) => link.id)), Effect.map(Option.getOrNull));

        yield* createRequest("waiting", "WAITINGCODE2", "waiting-key");
        assert.isNull(yield* consume("WAITINGCODE2", "waiting-key"));
        yield* connectDevices.trust({
          proofKeyThumbprint: "waiting-key",
          client: null,
          approvedAt: now,
        });
        assert.equal(yield* consume("WAITINGCODE2", "waiting-key"), "waiting");

        yield* createRequest("approved", "APPROVEDCDE2", "approved-key");
        yield* connectDevices.trust({
          proofKeyThumbprint: "approved-key",
          client: null,
          approvedAt: now,
        });
        assert.isFalse(yield* pairingLinks.revoke({ id: "approved", revokedAt: now }));
        assert.equal(yield* consume("APPROVEDCDE2", "approved-key"), "approved");
      }),
  );
});
