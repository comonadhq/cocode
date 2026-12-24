// oxlint-disable-next-line effecttsgo/node-builtin-import -- Effect's Crypto has no generateKeyPairSync or sign.
import * as NodeCrypto from "node:crypto";
import * as EffectNodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId } from "@cocode/contracts/baseSchemas";
import {
  RelayEnvironmentLinkProofPayload,
  type RelayHostRequestReported,
} from "@cocode/contracts/relay";
import { requirePresent } from "@cocode/shared/testing/requirePresent";
import { hostKeyThumbprint, hostRequestAddressDigest } from "@cocode/shared/hostRequest";
import {
  decodeRelayJwt,
  RELAY_HOST_REQUEST_TYP,
  RELAY_LINK_PROOF_TYP,
} from "@cocode/shared/relayJwt";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";

import * as CloudMintSigner from "../auth/CloudMintSigner.ts";
import * as DpopProofs from "../auth/DpopProofs.ts";
import * as RelayTokens from "../auth/RelayTokens.ts";
import * as RelayConfiguration from "../Config.ts";
import * as EnvironmentLinker from "./EnvironmentLinker.ts";
import * as HostRequests from "./HostRequests.ts";
import * as PgliteRelayDb from "../persistence/pgliteRelayDb.testkit.ts";
import * as RelayDb from "../db.ts";
import { relayHostRequests } from "../persistence/schema.ts";

const keyPair = () =>
  NodeCrypto.generateKeyPairSync("ed25519", {
    privateKeyEncoding: { format: "pem", type: "pkcs8" },
    publicKeyEncoding: { format: "pem", type: "spki" },
  });
type Keys = ReturnType<typeof keyPair>;
const relayKeys = keyPair();
const hostKeys = keyPair();
const attackerKeys = keyPair();
const RELAY = "https://relay.example.test";
const ENV = EnvironmentId.make("env-host-1");
const OWNER = "11111111-1111-4111-8111-111111111111";
const STRANGER = "22222222-2222-4222-8222-222222222222";
const BANNED = "33333333-3333-4333-8333-333333333333";
const DISALLOWED = "44444444-4444-4444-8444-444444444444";
const START = Date.parse("2026-12-01T12:00:00.000Z");
const THUMBPRINT = requirePresent(hostKeyThumbprint(hostKeys.publicKey));

const config = RelayConfiguration.RelayConfiguration.of({
  relayIssuer: RELAY,
  apns: {
    environment: "sandbox",
    teamId: "team-id",
    keyId: "key-id",
    privateKey: Redacted.make("private-key"),
    bundleId: "com.cocode.cocode.dev",
  },
  apnsDeliveryJobSigningSecret: Redacted.make("job-secret"),
  supabaseIssuer: "https://auth.example.test/auth/v1",
  supabaseJwksUrl: "https://auth.example.test/auth/v1/.well-known/jwks.json",
  allowedUserIds: new Set([OWNER, STRANGER, BANNED]),
  hostedAppUrl: "https://code.example.test",
  cloudMintPrivateKey: Redacted.make(relayKeys.privateKey),
  cloudMintPublicKey: relayKeys.publicKey,
  managedEndpointBaseDomain: undefined,
  managedEndpointNamespace: undefined,
  managedEndpointConnectorTokenKey: Redacted.make("unused"),
});

function sign(payload: object, typ: string, privateKey: string): string {
  const header = Buffer.from(JSON.stringify({ alg: "EdDSA", typ })).toString("base64url");
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const input = `${header}.${body}`;
  return `${input}.${NodeCrypto.sign(null, Buffer.from(input), privateKey).toString("base64url")}`;
}

const signed = (keys: Keys, typ: string, extra: object) =>
  Effect.gen(function* () {
    const now = yield* DateTime.now;
    const random = yield* SecureRandom.SecureRandom;
    const jti = yield* random.uuidV4();
    const iat = Math.floor(now.epochMilliseconds / 1_000);
    const base = {
      iss: `cocode-env:${ENV}`,
      aud: RELAY,
      sub: ENV,
      jti,
      iat,
      exp: iat + 300,
      environmentId: ENV,
      environmentPublicKey: keys.publicKey,
    };
    return sign({ ...base, ...extra }, typ, keys.privateKey);
  });

interface ProofOptions {
  readonly keys?: Keys;
  readonly address?: string;
  readonly reported?: RelayHostRequestReported;
}

const createProof = (options: ProofOptions = {}) =>
  signed(options.keys ?? hostKeys, RELAY_HOST_REQUEST_TYP, {
    action: "create",
    address: options.address ?? "Theo@Example.com",
    managedTunnelsEnabled: true,
    reported: options.reported ?? {
      hostName: "build-box",
      platform: "linux",
      arch: "x64",
      version: "1.0.0",
    },
  });

const actionProof = (requestId: string, action: "poll" | "cancel", keys = hostKeys) =>
  signed(keys, RELAY_HOST_REQUEST_TYP, { action, requestId });

const linkProof = (challenge: string, keys = hostKeys) =>
  signed(keys, RELAY_LINK_PROOF_TYP, {
    challenge,
    descriptor: {
      environmentId: ENV,
      label: "build-box",
      platform: { os: "linux", arch: "x64" },
      serverVersion: "1.0.0",
      capabilities: { repositoryIdentity: true },
    },
    endpoint: {
      httpBaseUrl: "http://127.0.0.1:3773",
      wsBaseUrl: "ws://127.0.0.1:3773",
      providerKind: "cloudflare_tunnel",
    },
    origin: { localHttpHost: "127.0.0.1", localHttpPort: 3773 },
    scopes: ["agent_activity_notifications", "managed_tunnels"],
  });

const databaseLayer = PgliteRelayDb.layerMigratedWith({
  migration: "20261205225452_host_requests",
  statements: [
    "CREATE ROLE cocode_relay",
    "CREATE ROLE unrelated",
    "ALTER TABLE relay_host_requests OWNER TO cocode_relay",
    "CREATE SCHEMA auth",
    `CREATE TABLE auth.users (
      id uuid PRIMARY KEY,
      email text,
      email_confirmed_at timestamptz,
      deleted_at timestamptz,
      banned_until timestamptz
    )`,
    "ALTER TABLE auth.users ENABLE ROW LEVEL SECURITY",
    `INSERT INTO auth.users (id, email, email_confirmed_at, banned_until) VALUES
      ('${OWNER}', E'\\t THEO@example.com\\n', now(), now()),
      ('${STRANGER}', 'Theo@Example.com', null, null),
      ('${BANNED}', 'Theo@Example.com', now(), 'infinity'),
      ('${DISALLOWED}', 'Theo@Example.com', now(), null)`,
  ],
}).pipe(
  Layer.tap((context) =>
    Effect.gen(function* () {
      const db = Context.get(context, RelayDb.RelayDb);
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const file = yield* path.fromFileUrl(
        new URL("../../scripts/provision-host-request-directory.sql", import.meta.url),
      );
      const script = yield* fs.readFileString(file);
      for (const statement of script.split(";")) {
        if (statement.trim()) yield* db.$client.unsafe(statement);
      }
    }),
  ),
  Layer.provide(NodeServices.layer),
);

function makeHarness() {
  const linkCalls: Array<string> = [];
  let failLink = false;
  const tokensLayer = RelayTokens.layer.pipe(Layer.provide(CloudMintSigner.layer));

  const linkerLayer = Layer.effect(
    EnvironmentLinker.EnvironmentLinker,
    Effect.gen(function* () {
      const tokens = yield* RelayTokens.RelayTokens;
      return EnvironmentLinker.EnvironmentLinker.of({
        link: (input) =>
          Effect.gen(function* () {
            const payload = yield* decodeRelayJwt(input.request.proof).pipe(
              Effect.flatMap(Schema.decodeUnknownEffect(RelayEnvironmentLinkProofPayload)),
              Effect.orDie,
            );
            const challenge = yield* tokens.verifyLinkChallenge({
              token: payload.challenge,
              userId: input.userId,
              request: input.request,
            });
            expect(challenge).not.toBeNull();
            linkCalls.push(input.userId);
            if (failLink) {
              return yield* new EnvironmentLinker.EnvironmentLinkProofInvalid({
                userId: input.userId,
                environmentId: ENV,
                reason: "replayed_nonce",
                stage: "consume_proof_nonce",
              });
            }
            return {
              environmentId: ENV,
              endpoint: {
                httpBaseUrl: "https://managed.example.test/",
                wsBaseUrl: "wss://managed.example.test/",
                providerKind: "cloudflare_tunnel" as const,
              },
              endpointRuntime: null,
              environmentCredential: "t3env_secret",
            };
          }),
      });
    }),
  );

  const layer = HostRequests.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        linkerLayer,
        HostRequests.layerStore,
        HostRequests.layerSupabaseAccountAddresses,
        DpopProofs.layer,
      ),
    ),
    Layer.provideMerge(tokensLayer),
    Layer.provideMerge(RelayConfiguration.layer(config)),
    Layer.provideMerge(EffectNodeCrypto.layerSignature),
    Layer.provideMerge(EffectNodeCrypto.layerDigest),
    Layer.provideMerge(SecureRandom.layerWebCrypto),
    Layer.provideMerge(databaseLayer),
  );

  return {
    linkCalls,
    setFailLink: (value: boolean) => {
      failLink = value;
    },
    layer,
  };
}

const service = HostRequests.HostRequests;

const approveAndPoll = (requestId: string) =>
  Effect.gen(function* () {
    const requests = yield* service;
    yield* requests.approve({ userId: OWNER, requestId, hostKeyThumbprint: THUMBPRINT });
    return yield* requests.poll({
      requestId,
      proof: yield* actionProof(requestId, "poll"),
      observed: null,
    });
  });

const pollRequest = Effect.fn("HostRequests.test.poll")(function* (
  requestId: string,
  keys: Keys = hostKeys,
) {
  const requests = yield* service;
  return yield* requests.poll({
    requestId,
    proof: yield* actionProof(requestId, "poll", keys),
    observed: null,
  });
});

const submit = Effect.fn("HostRequests.test.submit")(function* (
  options: ProofOptions & { readonly clientIp?: string } = {},
) {
  const requests = yield* service;
  return yield* requests.create({
    clientIp: options.clientIp ?? "203.0.113.10",
    proof: yield* createProof(options),
    observed: null,
  });
});

describe("HostRequests", () => {
  it.effect(
    "[control:post-140-host-request-single-claim] links once after a delayed approval",
    () => {
      const harness = makeHarness();
      return Effect.gen(function* () {
        yield* TestClock.setTime(START);
        const requests = yield* service;
        const created = yield* submit();
        expect(created).toMatchObject({ status: "pending", challenge: null });

        yield* TestClock.adjust("6 days");
        const listed = yield* requests.list(OWNER);
        expect(listed.map((r) => r.requestId)).toEqual([created.requestId]);
        expect(requirePresent(listed[0]).hostKeyThumbprint).toBe(THUMBPRINT);

        const polled = yield* approveAndPoll(created.requestId);
        yield* TestClock.adjust("2 days");
        const fresh = yield* requests.poll({
          requestId: created.requestId,
          proof: yield* actionProof(created.requestId, "poll"),
          observed: null,
        });
        expect(polled.challenge).not.toBeNull();
        const linked = yield* requests.link({
          requestId: created.requestId,
          proof: yield* linkProof(requirePresent(fresh.challenge)),
        });
        expect(linked.cloudUserId).toBe(OWNER);
        expect(harness.linkCalls).toEqual([OWNER]);

        const after = yield* requests.poll({
          requestId: created.requestId,
          proof: yield* actionProof(created.requestId, "poll"),
          observed: null,
        });
        expect(after).toMatchObject({ status: "linked", challenge: null });
        const relink = yield* Effect.flip(
          requests.link({
            requestId: created.requestId,
            proof: yield* linkProof(requirePresent(fresh.challenge)),
          }),
        );
        expect(relink).toMatchObject({ _tag: "HostRequestConflict", status: "linked" });
        expect(harness.linkCalls).toEqual([OWNER]);
        expect(yield* requests.list(OWNER)).toEqual([]);
      }).pipe(Effect.provide(harness.layer));
    },
  );

  it.effect("spends the approval even when the link fails, so a new request is needed", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      yield* TestClock.setTime(START);
      const requests = yield* service;
      const created = yield* submit();
      const polled = yield* approveAndPoll(created.requestId);
      harness.setFailLink(true);
      const failed = yield* Effect.flip(
        requests.link({
          requestId: created.requestId,
          proof: yield* linkProof(requirePresent(polled.challenge)),
        }),
      );
      expect(failed._tag).toBe("EnvironmentLinkProofInvalid");
      expect((yield* pollRequest(created.requestId)).status).toBe("linked");

      harness.setFailLink(false);
      const retry = yield* Effect.flip(
        requests.link({
          requestId: created.requestId,
          proof: yield* linkProof(requirePresent(polled.challenge)),
        }),
      );
      expect(retry).toMatchObject({ _tag: "HostRequestConflict", status: "linked" });

      const again = yield* submit();
      expect(again).toMatchObject({ status: "pending" });
      expect(again.requestId).not.toBe(created.requestId);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect(
    "[control:relay-verified-host] matches verified requests without access to auth.users",
    () => {
      const harness = makeHarness();
      return Effect.gen(function* () {
        yield* TestClock.setTime(START);
        const requests = yield* service;
        const created = yield* submit();
        const db = yield* RelayDb.RelayDb;
        yield* db.$client`SET ROLE cocode_relay`;
        expect((yield* requests.list(OWNER)).map((row) => row.requestId)).toEqual([
          created.requestId,
        ]);
        const digests = yield* db.$client`
          SELECT * FROM cocode_private.verified_host_digests(${OWNER}::uuid)
        `;
        expect(digests).toEqual([{ digest: hostRequestAddressDigest("Theo@Example.com") }]);
        const privileges = yield* db.$client`
          SELECT current_user, relrowsecurity, rolbypassrls, rolsuper,
            EXISTS (SELECT FROM pg_policies WHERE schemaname = 'auth' AND tablename = 'users') AS policies,
            has_schema_privilege('auth', 'USAGE') AS auth_access,
            has_any_column_privilege(c.oid, 'SELECT') AS direct_read,
            has_table_privilege(c.oid, 'INSERT, UPDATE, DELETE') AS writes,
            has_schema_privilege('cocode_private', 'CREATE') AS can_create,
            has_schema_privilege('unrelated', 'cocode_private', 'USAGE') AS public_usage,
            has_function_privilege('unrelated', 'cocode_private.verified_host_digests(uuid)', 'EXECUTE') AS public_execute
          FROM pg_class c JOIN pg_roles r ON r.rolname = current_user
          WHERE c.relnamespace = 'auth'::regnamespace AND c.relname = 'users'
        `;
        expect(privileges).toEqual([
          {
            current_user: "cocode_relay",
            relrowsecurity: true,
            rolbypassrls: false,
            rolsuper: false,
            policies: false,
            auth_access: false,
            direct_read: false,
            writes: false,
            can_create: false,
            public_usage: false,
            public_execute: false,
          },
        ]);
        expect(yield* requests.list(BANNED)).toEqual([]);
        expect(yield* requests.list(DISALLOWED)).toEqual([]);
        expect(yield* requests.list(STRANGER)).toEqual([]);
        for (const attempt of [
          requests.approve({
            userId: STRANGER,
            requestId: created.requestId,
            hostKeyThumbprint: THUMBPRINT,
          }),
          requests.reject({ userId: STRANGER, requestId: created.requestId }),
        ]) {
          expect((yield* Effect.flip(attempt))._tag).toBe("HostRequestNotFound");
        }
        const approved = yield* requests.approve({
          userId: OWNER,
          requestId: created.requestId,
          hostKeyThumbprint: THUMBPRINT,
        });
        expect(approved.status).toBe("approved");
      }).pipe(Effect.provide(harness.layer));
    },
  );

  it.effect(
    "[control:relay-directory-owner] reports a directory failure if row security hides the account from the function owner",
    () =>
      Effect.gen(function* () {
        const db = yield* RelayDb.RelayDb;
        yield* db.$client`GRANT USAGE ON SCHEMA auth TO unrelated`;
        yield* db.$client`GRANT SELECT ON auth.users TO unrelated`;
        yield* db.$client`ALTER FUNCTION cocode_private.verified_host_digests(uuid) OWNER TO unrelated`;
        yield* db.$client`SET ROLE cocode_relay`;
        const requests = yield* service;
        const failure = yield* Effect.flip(requests.list(OWNER));
        expect(failure._tag).toBe("HostRequestDirectoryError");
      }).pipe(Effect.provide(makeHarness().layer)),
  );

  it.effect(
    "keeps a saved approval from linking after the account loses its verified address",
    () => {
      const harness = makeHarness();
      return Effect.gen(function* () {
        yield* TestClock.setTime(START);
        const requests = yield* service;
        const created = yield* submit();
        const polled = yield* approveAndPoll(created.requestId);
        const db = yield* RelayDb.RelayDb;
        yield* db.$client`UPDATE auth.users SET deleted_at = now() WHERE id = ${OWNER}::uuid`;
        const proof = yield* linkProof(requirePresent(polled.challenge));
        const denied = yield* Effect.flip(requests.link({ requestId: created.requestId, proof }));
        expect(denied._tag).toBe("HostRequestNotFound");
        expect(harness.linkCalls).toEqual([]);
      }).pipe(Effect.provide(harness.layer));
    },
  );

  it.effect("refuses key substitution and replay without burning the approval", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      yield* TestClock.setTime(START);
      const requests = yield* service;
      const created = yield* submit();

      const wrongKey = yield* Effect.flip(
        requests.approve({
          userId: OWNER,
          requestId: created.requestId,
          hostKeyThumbprint: requirePresent(hostKeyThumbprint(attackerKeys.publicKey)),
        }),
      );
      expect(wrongKey).toMatchObject({ _tag: "HostRequestInvalid", reason: "key_mismatch" });

      const forged = yield* Effect.flip(
        requests.poll({
          requestId: created.requestId,
          proof: yield* actionProof(created.requestId, "poll", attackerKeys),
          observed: null,
        }),
      );
      expect(forged).toMatchObject({ _tag: "HostRequestInvalid", reason: "invalid_proof" });
      const proof = yield* actionProof(created.requestId, "poll");
      yield* requests.poll({ requestId: created.requestId, proof, observed: null });
      const replayed = yield* Effect.flip(
        requests.poll({ requestId: created.requestId, proof, observed: null }),
      );
      expect(replayed).toMatchObject({ _tag: "HostRequestInvalid", reason: "invalid_proof" });

      const polled = yield* approveAndPoll(created.requestId);
      const swapped = yield* Effect.flip(
        requests.link({
          requestId: created.requestId,
          proof: yield* linkProof(requirePresent(polled.challenge), attackerKeys),
        }),
      );
      expect(swapped).toMatchObject({ _tag: "HostRequestInvalid", reason: "key_mismatch" });
      const badChallenge = yield* Effect.flip(
        requests.link({ requestId: created.requestId, proof: yield* linkProof("not-a-challenge") }),
      );
      expect(badChallenge).toMatchObject({ _tag: "HostRequestInvalid", reason: "invalid_proof" });
      expect((yield* pollRequest(created.requestId)).status).toBe("approved");
      expect(harness.linkCalls).toEqual([]);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("ends with cancel, reject or expiry, and none can be revived", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      yield* TestClock.setTime(START);
      const requests = yield* service;
      const cancelled = yield* submit();
      const view = yield* requests.cancel({
        requestId: cancelled.requestId,
        proof: yield* actionProof(cancelled.requestId, "cancel"),
      });
      expect(view.status).toBe("cancelled");
      const late = yield* Effect.flip(
        requests.approve({
          userId: OWNER,
          requestId: cancelled.requestId,
          hostKeyThumbprint: THUMBPRINT,
        }),
      );
      expect(late).toMatchObject({ _tag: "HostRequestConflict", status: "cancelled" });

      const rejected = yield* submit();
      const approve = Effect.result(
        requests.approve({
          userId: OWNER,
          requestId: rejected.requestId,
          hostKeyThumbprint: THUMBPRINT,
        }),
      );
      const results = yield* Effect.all([approve, approve], { concurrency: "unbounded" });
      expect(results.filter((result) => result._tag === "Success")).toHaveLength(1);
      yield* requests.reject({ userId: OWNER, requestId: rejected.requestId });
      const polled = yield* requests.poll({
        requestId: rejected.requestId,
        proof: yield* actionProof(rejected.requestId, "poll"),
        observed: null,
      });
      expect(polled).toMatchObject({ status: "rejected", challenge: null });

      const expiring = yield* submit();
      yield* TestClock.adjust("8 days");
      expect(yield* requests.list(OWNER)).toEqual([]);
      const tooLate = yield* Effect.flip(
        requests.approve({
          userId: OWNER,
          requestId: expiring.requestId,
          hostKeyThumbprint: THUMBPRINT,
        }),
      );
      expect(tooLate).toMatchObject({ _tag: "HostRequestConflict", status: "expired" });
      expect(harness.linkCalls).toEqual([]);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("reuses identical retries and replaces a changed request", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(START);
      const first = yield* submit();
      const retry = yield* submit();
      expect(retry.requestId).toBe(first.requestId);

      const changed = yield* submit({ address: "other@example.com" });
      expect(changed.requestId).not.toBe(first.requestId);
      expect((yield* pollRequest(first.requestId)).status).toBe("cancelled");
      expect((yield* pollRequest(changed.requestId)).status).toBe("pending");
    }).pipe(Effect.provide(makeHarness().layer)),
  );

  it.effect(
    "[control:r9-relay-join-budget] allows five requests a day per recipient and network, and a cancel or reject refunds none",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(START);
        const requests = yield* service;
        const cancel = (requestId: string) =>
          Effect.flatMap(actionProof(requestId, "cancel"), (proof) =>
            requests.cancel({ requestId, proof }),
          );
        for (let index = 0; index < 5; index += 1) {
          const { requestId } = yield* submit();
          const ended =
            index % 2 === 0
              ? yield* requests.reject({ userId: OWNER, requestId })
              : yield* cancel(requestId);
          expect(ended.status).toBe(index % 2 === 0 ? "rejected" : "cancelled");
        }
        expect((yield* Effect.flip(submit()))._tag).toBe("HostRequestRateLimited");
        expect((yield* Effect.flip(submit({ clientIp: "::ffff:203.0.113.10" })))._tag).toBe(
          "HostRequestRateLimited",
        );

        expect((yield* submit({ address: "other@example.com" })).status).toBe("pending");
        const elsewhere = yield* submit({ clientIp: "198.51.100.7" });
        expect(elsewhere.status).toBe("pending");
        yield* cancel(elsewhere.requestId);

        const db = yield* RelayDb.RelayDb;
        const rows = yield* db.select().from(relayHostRequests);
        expect(rows).toHaveLength(7);
        expect(new Set(rows.map((row) => row.networkDigest)).size).toBe(3);
        expect(JSON.stringify(rows)).not.toContain("203.0.113.10");

        yield* TestClock.adjust("86399 seconds");
        expect((yield* Effect.flip(submit()))._tag).toBe("HostRequestRateLimited");
        yield* TestClock.adjust("1 second");
        expect((yield* submit()).status).toBe("pending");
      }).pipe(Effect.provide(makeHarness().layer)),
  );

  it.effect("counts every address in one IPv6 /64 as the same network", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(START);
      for (let index = 1; index <= 5; index += 1) {
        yield* submit({ keys: keyPair(), clientIp: `2001:db8::${index}` });
      }
      const sameNetwork = yield* Effect.flip(submit({ clientIp: "2001:db8::ffff:0:0:1" }));
      expect(sameNetwork._tag).toBe("HostRequestRateLimited");
      expect((yield* submit({ clientIp: "2001:db8:0:1::1" })).status).toBe("pending");
    }).pipe(Effect.provide(makeHarness().layer)),
  );

  it.effect("displaces the oldest request of the largest network once ten are pending", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(START);
      const send = Effect.fnUntraced(function* (clientIp: string) {
        yield* TestClock.adjust("1 second");
        const keys = keyPair();
        const { requestId } = yield* submit({ keys, clientIp });
        return { requestId, keys };
      });
      const statuses = Effect.forEach((sent: { requestId: string; keys: Keys }) =>
        Effect.map(pollRequest(sent.requestId, sent.keys), (view) => view.status),
      );

      const single = yield* send("192.0.2.1");
      const large = yield* Effect.forEach(Array.from({ length: 5 }), () => send("192.0.2.2"));
      const small = yield* Effect.forEach(Array.from({ length: 4 }), () => send("192.0.2.3"));
      const pending = (count: number) => Array.from({ length: count }, () => "pending");
      expect(yield* statuses([single, ...large, ...small])).toEqual(pending(10));

      const tied = yield* send("192.0.2.3");
      expect(yield* statuses([single, ...large, ...small, tied])).toEqual([
        ...pending(6),
        "expired",
        ...pending(4),
      ]);

      const newcomer = yield* send("192.0.2.4");
      expect(yield* statuses([single, ...large, ...small, tied, newcomer])).toEqual([
        "pending",
        "expired",
        ...pending(4),
        "expired",
        ...pending(5),
      ]);
    }).pipe(Effect.provide(makeHarness().layer)),
  );

  it.effect("strips unusable characters from what a machine reports about itself", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(START);
      const requests = yield* service;
      const db = yield* RelayDb.RelayDb;
      const unusable: RelayHostRequestReported = {
        hostName: "\u673a / box:\u202e_1.example",
        platform: "\u202edar\nwin",
        arch: "arm\u061c64",
        version: "0.1.34\u2066 (verified)",
      };
      const usable: RelayHostRequestReported = {
        hostName: "\u673abox_1.example",
        platform: "darwin",
        arch: "arm64",
        version: "0.1.34verified",
      };
      const report = Effect.fnUntraced(function* (reported: RelayHostRequestReported) {
        yield* submit({ keys: keyPair(), reported });
        yield* TestClock.adjust("1 second");
      });
      yield* report(unusable);
      yield* report({
        hostName: "/ :\u202e",
        platform: "\u2067",
        arch: "\u0007",
        version: "\u05d0",
      });
      yield* report({
        hostName: "h".repeat(64),
        platform: "win32",
        arch: "x86_64",
        version: "0.1.34-nightly.20261224.1+build.5",
      });
      const listed = yield* requests.list(OWNER);
      expect(listed.map((request) => request.reported)).toEqual([
        {
          hostName: "h".repeat(63),
          platform: "win32",
          arch: "x86_64",
          version: "0.1.34-nightly.20261224.1+build.5",
        },
        { hostName: "unknown", platform: "unknown", arch: "unknown", version: "unknown" },
        usable,
      ]);

      yield* db.update(relayHostRequests).set({ reportedJson: unusable });
      const storedBefore = yield* requests.list(OWNER);
      expect(storedBefore.map((request) => request.reported)).toEqual([usable, usable, usable]);
    }).pipe(Effect.provide(makeHarness().layer)),
  );
});
