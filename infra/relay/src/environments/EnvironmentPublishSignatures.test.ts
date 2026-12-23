// oxlint-disable-next-line effecttsgo/node-builtin-import -- Effect's Crypto has no generateKeyPairSync or sign.
import * as NodeCrypto from "node:crypto";
import * as NodeCryptoLayer from "@effect/platform-node/NodeCrypto";
import type {
  RelayAgentActivityPublishProofPayload,
  RelayAgentActivityPublishRequest,
  RelayAgentActivityState,
} from "@cocode/contracts/relay";
import { RELAY_ACTIVITY_PUBLISH_TYP } from "@cocode/shared/relayJwt";
import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import * as RelayConfiguration from "../Config.ts";
import * as EnvironmentPublishSignatures from "./EnvironmentPublishSignatures.ts";

const keyPair = NodeCrypto.generateKeyPairSync("ed25519", {
  privateKeyEncoding: { format: "pem", type: "pkcs8" },
  publicKeyEncoding: { format: "pem", type: "spki" },
});
const config = RelayConfiguration.RelayConfiguration.of({
  relayIssuer: "https://relay.example.test",
  apns: {
    environment: "sandbox",
    teamId: "team-id",
    keyId: "key-id",
    privateKey: Redacted.make("private-key"),
    bundleId: "uk.co.comonad.cocode.dev",
  },
  apnsDeliveryJobSigningSecret: Redacted.make("job-secret"),
  supabaseIssuer: "https://rlzaoxidibcvuoizoimh.supabase.co/auth/v1",
  supabaseJwksUrl: "https://rlzaoxidibcvuoizoimh.supabase.co/auth/v1/.well-known/jwks.json",
  allowedUserIds: new Set(["11111111-1111-4111-8111-111111111111"]),
  hostedAppUrl: "https://code.comonad.co.uk",
  cloudMintPrivateKey: Redacted.make(keyPair.privateKey),
  cloudMintPublicKey: keyPair.publicKey,
  managedEndpointBaseDomain: undefined,
  managedEndpointNamespace: undefined,
  managedEndpointConnectorTokenKey: Redacted.make("unused"),
});
const state: RelayAgentActivityState = {
  environmentId: "env" as RelayAgentActivityState["environmentId"],
  threadId: "thread" as RelayAgentActivityState["threadId"],
  projectTitle: "Project",
  threadTitle: "Thread",
  modelTitle: "gpt-5.4",
  phase: "running",
  headline: "Running",
  updatedAt: "2026-05-25T00:00:00.000Z",
  deepLink: "/threads/env/thread",
};
const isEnvironmentPublishSignatureInvalid = Schema.is(
  EnvironmentPublishSignatures.EnvironmentPublishSignatureInvalid,
);

function signTestJwt(payload: object, privateKey: string): string {
  const header = Buffer.from(
    JSON.stringify({ alg: "EdDSA", typ: RELAY_ACTIVITY_PUBLISH_TYP }),
  ).toString("base64url");
  const encodedPayload = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const signingInput = `${header}.${encodedPayload}`;
  return `${signingInput}.${NodeCrypto.sign(null, Buffer.from(signingInput), privateKey).toString("base64url")}`;
}

const requestWithJti = Effect.fn("EnvironmentPublishSignatures.test.request")(function* (
  jti: string,
) {
  const now = yield* DateTime.now;
  const payload = {
    iss: "cocode-env:env",
    aud: "https://relay.example.test",
    sub: "env",
    jti,
    iat: Math.floor(now.epochMilliseconds / 1_000),
    exp: Math.floor(DateTime.add(now, { minutes: 5 }).epochMilliseconds / 1_000),
    environmentId: state.environmentId,
    threadId: state.threadId,
    state,
  } satisfies RelayAgentActivityPublishProofPayload;
  return {
    state,
    proof: signTestJwt(payload, keyPair.privateKey),
  } satisfies RelayAgentActivityPublishRequest;
});

const testLayer = EnvironmentPublishSignatures.layer.pipe(
  Layer.provide(RelayConfiguration.layer(config)),
  Layer.provideMerge(NodeCryptoLayer.layer),
);

describe("EnvironmentPublishSignatures", () => {
  it.effect("returns the proof id and leaves reuse to the activity row", () =>
    Effect.gen(function* () {
      const input = {
        environmentId: state.environmentId,
        environmentPublicKey: keyPair.publicKey,
        threadId: state.threadId,
        request: yield* requestWithJti("publish-jti"),
      };
      const signatures = yield* EnvironmentPublishSignatures.EnvironmentPublishSignatures;
      expect(yield* signatures.verify(input)).toEqual({ jti: "publish-jti" });
      expect(yield* signatures.verify(input)).toEqual({ jti: "publish-jti" });
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("accepts a proof id of 255 characters and rejects a longer one", () =>
    Effect.gen(function* () {
      const signatures = yield* EnvironmentPublishSignatures.EnvironmentPublishSignatures;
      const verifyJti = (jti: string) =>
        requestWithJti(jti).pipe(
          Effect.flatMap((request) =>
            signatures.verify({
              environmentId: state.environmentId,
              environmentPublicKey: keyPair.publicKey,
              threadId: state.threadId,
              request,
            }),
          ),
        );
      expect(yield* verifyJti("j".repeat(255))).toEqual({ jti: "j".repeat(255) });
      expect(yield* Effect.flip(verifyJti("j".repeat(256)))).toMatchObject({
        _tag: "EnvironmentPublishSignatureInvalid",
        environmentId: state.environmentId,
        threadId: state.threadId,
        reason: "invalid_signature_or_payload",
        stage: "validate_claims",
      });
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("rejects top-level state tampering", () =>
    Effect.gen(function* () {
      const request = yield* requestWithJti("publish-jti");
      const signatures = yield* EnvironmentPublishSignatures.EnvironmentPublishSignatures;
      const result = yield* Effect.result(
        signatures.verify({
          environmentId: state.environmentId,
          environmentPublicKey: keyPair.publicKey,
          threadId: state.threadId,
          request: { ...request, state: { ...state, headline: "Tampered" } },
        }),
      );
      expect(Result.isFailure(result)).toBe(true);
      if (Result.isFailure(result)) {
        expect(isEnvironmentPublishSignatureInvalid(result.failure)).toBe(true);
        if (isEnvironmentPublishSignatureInvalid(result.failure)) {
          expect(result.failure).toMatchObject({
            environmentId: state.environmentId,
            threadId: state.threadId,
            reason: "invalid_signature_or_payload",
            stage: "validate_claims",
          });
        }
      }
    }).pipe(Effect.provide(testLayer)),
  );
});
