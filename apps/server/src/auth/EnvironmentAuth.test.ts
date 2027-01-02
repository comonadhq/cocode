// oxlint-disable-next-line effecttsgo/node-builtin-import -- Effect's Crypto has no generateKeyPairSync or sign.
import * as NodeCrypto from "node:crypto";

import * as NodePlatformCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  AuthAdministrativeClientScopes,
  CLOUD_CONNECT_SUBJECT,
  connectDeviceVerificationCode,
} from "@cocode/contracts/auth";
import { SOCKET_COMPRESSION_QUERY_PARAM } from "@cocode/contracts/environment";
import {
  computeDpopAccessTokenHash,
  computeDpopJwkThumbprint,
  type DpopPublicJwk,
} from "@cocode/shared/dpop";
import { assert, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as EnvironmentAuth from "./EnvironmentAuth.ts";
import * as EnvironmentAuthPolicy from "./EnvironmentAuthPolicy.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as PairingGrantStore from "./PairingGrantStore.ts";

import * as ServerSecretStore from "./ServerSecretStore.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SessionStore from "./SessionStore.ts";

const TEST_SERVER_PORT = 13_773;

const layerServerConfig = (overrides?: Partial<ServerConfig.ServerConfig["Service"]>) =>
  Layer.effect(
    ServerConfig.ServerConfig,
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      return {
        ...config,
        ...overrides,
        port: TEST_SERVER_PORT,
      } satisfies ServerConfig.ServerConfig["Service"];
    }),
  ).pipe(
    Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "cocode-auth-server-test-" })),
  );

const layerEnvironmentAuth = (overrides?: Partial<ServerConfig.ServerConfig["Service"]>) =>
  EnvironmentAuth.layer.pipe(
    Layer.provide(ManagedPolicy.layerTest()),
    Layer.provideMerge(SqlitePersistence.layerMemory),
    Layer.provide(ServerSecretStore.layer),
    Layer.provide(ServerEnvironment.layerIdentity),
    Layer.provide(layerServerConfig(overrides)),
  );

const makeCookieRequest = (
  cookieName: string,
  sessionToken: string,
): Parameters<EnvironmentAuth.EnvironmentAuth["Service"]["authenticateHttpRequest"]>[0] =>
  ({
    cookies: {
      [cookieName]: sessionToken,
    },
    headers: {},
  }) as unknown as Parameters<
    EnvironmentAuth.EnvironmentAuth["Service"]["authenticateHttpRequest"]
  >[0];

const makeBearerRequest = (
  token: string,
): Parameters<EnvironmentAuth.EnvironmentAuth["Service"]["authenticateHttpRequest"]>[0] =>
  ({
    cookies: {},
    headers: {
      authorization: `Bearer ${token}`,
    },
  }) as unknown as Parameters<
    EnvironmentAuth.EnvironmentAuth["Service"]["authenticateHttpRequest"]
  >[0];

const requestMetadata = {
  deviceType: "desktop" as const,
  os: "macOS",
  browser: "Chrome",
  ipAddress: "192.168.1.23",
};

const makeDpopKey = () => {
  const { privateKey, publicKey } = NodeCrypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
  const publicJwk = publicKey.export({ format: "jwk" }) as DpopPublicJwk;
  let proofCount = 0;
  return {
    thumbprint: computeDpopJwkThumbprint(publicJwk),
    sign: (input: {
      readonly method: string;
      readonly url: string;
      readonly token: string;
      readonly iat: number;
    }) => {
      const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
      const header = encode({ typ: "dpop+jwt", alg: "ES256", jwk: publicJwk });
      const payload = encode({
        htm: input.method,
        htu: input.url,
        jti: `proof-${++proofCount}`,
        iat: input.iat,
        ath: computeDpopAccessTokenHash(input.token),
      });
      const signature = NodeCrypto.sign("sha256", Buffer.from(`${header}.${payload}`), {
        key: privateKey,
        dsaEncoding: "ieee-p1363",
      }).toString("base64url");
      return `${header}.${payload}.${signature}`;
    },
  };
};

it.layer(Layer.mergeAll(NodeServices.layer, NodePlatformCrypto.layer))(
  "EnvironmentAuth.layer",
  (it) => {
    it.effect("exchanges the reusable dev token for a local scoped OAuth session", () =>
      Effect.gen(function* () {
        const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
        const sessions = yield* SessionStore.SessionStore;
        const token = "reusable-dev-auth-token-that-is-long-enough";
        const exchanged = yield* serverAuth.exchangeBootstrapCredentialForAccessToken(
          token,
          ["orchestration:read"],
          requestMetadata,
        );

        expect(exchanged.access_token).not.toBe(token);
        expect(exchanged.scope).toBe("orchestration:read");
        const dpop = yield* serverAuth.exchangeBootstrapCredentialForAccessToken(
          token,
          ["orchestration:read"],
          requestMetadata,
          { proofKeyThumbprint: "test-proof-key" },
        );
        expect(dpop.access_token).not.toBe(token);
        expect(dpop.access_token).not.toBe(exchanged.access_token);
        expect(dpop.token_type).toBe("DPoP");
        expect(dpop.scope).toBe("orchestration:read");

        const secondBearer = yield* serverAuth.exchangeBootstrapCredentialForAccessToken(
          token,
          ["orchestration:read"],
          requestMetadata,
        );
        const firstSession = yield* serverAuth.authenticateHttpRequest(
          makeBearerRequest(exchanged.access_token),
        );
        const secondSession = yield* serverAuth.authenticateHttpRequest(
          makeBearerRequest(secondBearer.access_token),
        );
        expect(firstSession.subject).toBe("reusable-dev-token-child");
        expect(secondSession.subject).toBe("reusable-dev-token-child");
        expect((yield* sessions.verify(token)).subject).toBe("reusable-dev-token");
        const before = yield* serverAuth.listClientSessions(firstSession.sessionId);
        const denied = yield* serverAuth
          .exchangeBootstrapCredentialForAccessToken(token, ["review:write"], requestMetadata)
          .pipe(Effect.flip);
        expect(denied._tag).toBe("ServerAuthScopeNotGrantedError");
        const empty = yield* serverAuth
          .exchangeBootstrapCredentialForAccessToken(token, [], requestMetadata)
          .pipe(Effect.flip);
        expect(empty._tag).toBe("ServerAuthScopeNotGrantedError");
        expect(yield* serverAuth.listClientSessions(firstSession.sessionId)).toEqual(before);
      }).pipe(
        Effect.provide(
          layerEnvironmentAuth({
            mode: "web",
            devUrl: new URL("http://127.0.0.1:5173"),
            devAuthToken: Redacted.make("reusable-dev-auth-token-that-is-long-enough"),
          }),
        ),
      ),
    );

    it.effect("prefers a bearer token over a stale legacy cookie", () =>
      Effect.gen(function* () {
        const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
        const sessions = yield* SessionStore.SessionStore;
        const bearer = yield* serverAuth.issueSession();
        const verified = yield* serverAuth.authenticateHttpRequest({
          cookies: { [sessions.legacyCookieName ?? "cocode_session"]: "stale" },
          headers: { authorization: `Bearer ${bearer.token}` },
        } as never);

        expect(verified.sessionId).toBe(bearer.sessionId);
      }).pipe(Effect.provide(layerEnvironmentAuth({ mode: "web", host: "192.168.1.50" }))),
    );

    it.effect(
      "[control:sync-fix-49759-11] renews a pairing-link DPoP session in place while its device keeps using it",
      () =>
        Effect.gen(function* () {
          const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
          const sessions = yield* SessionStore.SessionStore;
          const admin = yield* serverAuth.issueSession({ label: "Owner" });
          const key = makeDpopKey();
          const other = makeDpopKey();
          const pair = (proofKeyThumbprint?: string) =>
            serverAuth
              .issuePairingCredential({ scopes: ["orchestration:read"] })
              .pipe(
                Effect.flatMap((pairing) =>
                  serverAuth.exchangeBootstrapCredentialForAccessToken(
                    pairing.credential,
                    undefined,
                    requestMetadata,
                    proofKeyThumbprint ? { proofKeyThumbprint } : undefined,
                  ),
                ),
              );
          const sessionExpiry = (sessionId: string) =>
            serverAuth
              .listClientSessions(admin.sessionId)
              .pipe(
                Effect.map(
                  (sessions) =>
                    sessions.find((session) => session.sessionId === sessionId)?.expiresAt
                      .epochMilliseconds,
                ),
              );

          const paired = yield* pair(key.thumbprint);
          expect(paired.expires_in).toBe(60 * 60);
          const { sessionId } = yield* sessions.verify(paired.access_token);
          const pairedAt = (yield* DateTime.now).epochMilliseconds;
          // Listed for the whole renewal window, so an idle device can still be revoked.
          expect(yield* sessionExpiry(sessionId)).toBe(pairedAt + 30 * 24 * 60 * 60 * 1000);

          yield* TestClock.adjust("20 days");
          const replay = new EnvironmentAuth.ServerAuthInvalidCredentialError({
            dpopFailureReason: "replay",
          });
          const rejected = yield* serverAuth
            .renewAccessToken(paired.access_token, key.thumbprint, Effect.fail(replay))
            .pipe(Effect.flip);
          expect(rejected).toBe(replay);
          expect(yield* sessionExpiry(sessionId)).toBe(pairedAt + 30 * 24 * 60 * 60 * 1000);

          const renewed = yield* serverAuth.renewAccessToken(
            paired.access_token,
            key.thumbprint,
            Effect.void,
          );
          expect(renewed.scope).toBe("orchestration:read");
          const verified = yield* sessions.verify(renewed.access_token);
          expect(verified.sessionId).toBe(sessionId);
          expect(yield* sessionExpiry(sessionId)).toBe(pairedAt + 50 * 24 * 60 * 60 * 1000);

          const refused = (token: string, thumbprint: string) =>
            serverAuth
              .renewAccessToken(
                token,
                thumbprint,
                Effect.die("Invalid credentials cannot consume a proof."),
              )
              .pipe(Effect.flip);
          const wrongKey = yield* refused(renewed.access_token, other.thumbprint);
          expect(wrongKey._tag).toBe("ServerAuthInvalidCredentialError");
          expect(wrongKey).not.toHaveProperty("credentialFailureReason");
          // Bearer and CoCode Connect sessions keep their fixed lifetimes, so unlinking still cuts off.
          const bearer = yield* pair();
          const nonRenewableBearer = yield* refused(bearer.access_token, key.thumbprint);
          expect(nonRenewableBearer._tag).toBe("ServerAuthInvalidCredentialError");
          expect(nonRenewableBearer).not.toHaveProperty("credentialFailureReason");
          const connect = yield* serverAuth.createPairingLink({
            subject: "cloud-connect",
            label: "CoCode Connect",
            proofKeyThumbprint: key.thumbprint,
          });
          const connected = yield* serverAuth.exchangeBootstrapCredentialForAccessToken(
            connect.credential,
            undefined,
            requestMetadata,
            { proofKeyThumbprint: key.thumbprint },
          );
          const nonRenewableConnect = yield* refused(connected.access_token, key.thumbprint);
          expect(nonRenewableConnect._tag).toBe("ServerAuthInvalidCredentialError");
          expect(nonRenewableConnect).not.toHaveProperty("credentialFailureReason");

          // Inside the renewed window, so only the revocation can refuse it.
          expect(yield* serverAuth.revokeClientSession(admin.sessionId, sessionId)).toBe(true);
          expect(yield* refused(renewed.access_token, key.thumbprint)).toMatchObject({
            _tag: "ServerAuthInvalidCredentialError",
            credentialFailureReason: "session_revoked",
          });

          // Idle past the window, the device pairs again.
          const idle = yield* pair(key.thumbprint);
          yield* TestClock.adjust("31 days");
          expect(yield* refused(idle.access_token, key.thumbprint)).toMatchObject({
            _tag: "ServerAuthInvalidCredentialError",
            credentialFailureReason: "session_expired",
          });
          expect(
            yield* serverAuth
              .authenticateHttpRequest(makeBearerRequest(bearer.access_token))
              .pipe(Effect.flip),
          ).toMatchObject({
            _tag: "ServerAuthInvalidCredentialError",
            credentialFailureReason: "session_expired",
          });
        }).pipe(Effect.provide(layerEnvironmentAuth({ mode: "web", host: "192.168.1.50" }))),
    );

    it.effect(
      "[control:auth-connect-approval-flow] holds an untrusted CoCode Connect device until it is approved, and revocation cuts it off",
      () =>
        Effect.gen(function* () {
          const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
          const sessions = yield* SessionStore.SessionStore;
          const deviceKey = "Kq3vZ8sYbTn0eW1pLr5uXc7dHf9gJm2aQs4tVw6yBzE";
          const admin = yield* serverAuth.issueSession({ label: "Owner" });
          const exchange = (credential: string) =>
            serverAuth.exchangeBootstrapCredentialForAccessToken(
              credential,
              undefined,
              requestMetadata,
              { proofKeyThumbprint: deviceKey },
            );
          const mint = serverAuth.issueConnectCredential({
            proofKeyThumbprint: deviceKey,
            requireApproval: true,
          });
          const waitingRequests = serverAuth
            .listPairingLinks()
            .pipe(
              Effect.map((links) =>
                links.filter((link) => link.connectDeviceRequest !== undefined),
              ),
            );

          const [requested, concurrent] = yield* Effect.all([mint, mint], {
            concurrency: "unbounded",
          });
          expect(concurrent.credential).toBe(requested.credential);
          expect((yield* exchange(requested.credential).pipe(Effect.flip))._tag).toBe(
            "ServerAuthConnectApprovalPendingError",
          );
          const [request] = yield* waitingRequests;
          assert.isDefined(request);
          expect(request.connectDeviceRequest).toEqual({
            verificationCode: connectDeviceVerificationCode(deviceKey),
            client: requestMetadata,
          });
          expect((yield* mint).credential).toBe(requested.credential);

          expect(yield* serverAuth.approveConnectDevice(request.id)).toBe(true);
          expect(yield* waitingRequests).toEqual([]);
          expect(yield* serverAuth.revokePairingLink(request.id)).toBe(false);
          const relay = yield* sessions.verify(
            (yield* exchange(requested.credential)).access_token,
          );
          const pair = serverAuth.issueDirectPairingCredential(relay);
          const direct = yield* pair;
          const refused = yield* serverAuth
            .exchangeBootstrapCredentialForAccessToken(
              direct.credential,
              undefined,
              requestMetadata,
              { proofKeyThumbprint: "other-device" },
            )
            .pipe(Effect.flip);
          expect(refused._tag).toBe("ServerAuthInvalidCredentialError");
          expect(
            (yield* serverAuth
              .exchangeBootstrapCredentialForAccessToken(
                direct.credential,
                undefined,
                requestMetadata,
              )
              .pipe(Effect.flip))._tag,
          ).toBe("ServerAuthInvalidCredentialError");
          const paired = yield* exchange(direct.credential);
          const directSession = yield* sessions.verify(paired.access_token);
          expect(directSession.subject).toBe("one-time-token");
          expect((yield* exchange(direct.credential).pipe(Effect.flip))._tag).toBe(
            "ServerAuthInvalidCredentialError",
          );
          expect(
            (yield* serverAuth.issueDirectPairingCredential(directSession).pipe(Effect.flip))._tag,
          ).toBe("ServerAuthInvalidCredentialError");
          const cancelled = yield* pair;
          expect(yield* serverAuth.revokePairingLink(cancelled.id)).toBe(true);
          expect((yield* exchange(cancelled.credential).pipe(Effect.flip))._tag).toBe(
            "ServerAuthInvalidCredentialError",
          );
          const expiring = yield* pair;
          yield* TestClock.adjust("2 minutes");
          expect((yield* exchange(expiring.credential).pipe(Effect.flip))._tag).toBe(
            "ServerAuthInvalidCredentialError",
          );
          expect(
            (yield* serverAuth.listConnectDevices()).map((device) => device.proofKeyThumbprint),
          ).toEqual([deviceKey]);
          yield* exchange((yield* mint).credential);

          const unspent = yield* mint;
          const deviceSessions = serverAuth
            .listClientSessions(admin.sessionId)
            .pipe(
              Effect.map((clients) =>
                clients.filter((client) => client.subject === CLOUD_CONNECT_SUBJECT),
              ),
            );
          const [connectedSession, revokedSession] = yield* deviceSessions;
          assert.isDefined(connectedSession);
          assert.isDefined(revokedSession);
          expect(connectedSession.client.label).toBe("CoCode Connect");
          const socketClosed = yield* sessions
            .awaitInvalidation(connectedSession.sessionId, deviceKey)
            .pipe(Effect.forkChild({ startImmediately: true }));
          expect(
            yield* serverAuth.revokeClientSession(admin.sessionId, revokedSession.sessionId),
          ).toBe(true);
          yield* Fiber.join(socketClosed);
          expect(yield* deviceSessions).toEqual([]);
          expect(yield* serverAuth.listConnectDevices()).toEqual([]);
          expect((yield* exchange(unspent.credential).pipe(Effect.flip))._tag).toBe(
            "ServerAuthInvalidCredentialError",
          );
          expect(yield* serverAuth.listConnectDevices()).toEqual([]);

          expect((yield* pair.pipe(Effect.flip))._tag).toBe("ServerAuthInvalidCredentialError");
          const afterRevoke = yield* mint;
          expect((yield* exchange(afterRevoke.credential).pipe(Effect.flip))._tag).toBe(
            "ServerAuthConnectApprovalPendingError",
          );
          const [denied] = yield* waitingRequests;
          assert.isDefined(denied);
          expect(yield* serverAuth.revokePairingLink(denied.id)).toBe(true);
          expect((yield* mint).credential).toBe(afterRevoke.credential);
          expect((yield* exchange(afterRevoke.credential).pipe(Effect.flip))._tag).toBe(
            "ServerAuthConnectApprovalDeniedError",
          );
          expect(yield* waitingRequests).toEqual([]);
          expect((yield* pair.pipe(Effect.flip))._tag).toBe("ServerAuthInvalidCredentialError");

          yield* TestClock.adjust("2 hours");
          const renewed = yield* serverAuth.renewAccessToken(
            paired.access_token,
            deviceKey,
            Effect.void,
          );
          expect((yield* sessions.verify(renewed.access_token)).sessionId).toBe(
            directSession.sessionId,
          );
          expect(
            yield* serverAuth.revokeClientSession(admin.sessionId, directSession.sessionId),
          ).toBe(true);
          const revoked = yield* serverAuth
            .renewAccessToken(renewed.access_token, deviceKey, Effect.void)
            .pipe(Effect.flip);
          expect(revoked._tag).toBe("ServerAuthInvalidCredentialError");
        }).pipe(Effect.provide(layerEnvironmentAuth())),
    );

    it.effect("lists each CoCode Connect client under the name it sent", () =>
      Effect.gen(function* () {
        const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
        const admin = yield* serverAuth.issueSession({ label: "Owner" });
        const names = ["CoCode Desktop", "CoCode Web"];
        for (const label of names) {
          const { thumbprint: proofKeyThumbprint } = makeDpopKey();
          const { credential } = yield* serverAuth.issueConnectCredential({
            proofKeyThumbprint,
            requireApproval: false,
          });
          yield* serverAuth.exchangeBootstrapCredentialForAccessToken(
            credential,
            undefined,
            { ...requestMetadata, label },
            { proofKeyThumbprint },
          );
        }

        const listed = (yield* serverAuth.listClientSessions(admin.sessionId))
          .filter((session) => session.subject === CLOUD_CONNECT_SUBJECT)
          .map((session) => session.client.label);
        expect(listed.toSorted()).toEqual(names);
      }).pipe(Effect.provide(layerEnvironmentAuth())),
    );

    it.effect(
      "spreads CoCode Connect lifetimes over devices, and keeps a device's newest login last",
      () =>
        Effect.gen(function* () {
          const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
          const lifetime = ({ thumbprint: proofKeyThumbprint }: ReturnType<typeof makeDpopKey>) =>
            serverAuth.issueConnectCredential({ proofKeyThumbprint, requireApproval: false }).pipe(
              Effect.flatMap(({ credential }) =>
                serverAuth.exchangeBootstrapCredentialForAccessToken(
                  credential,
                  undefined,
                  requestMetadata,
                  { proofKeyThumbprint },
                ),
              ),
              Effect.map((login) => login.expires_in),
            );
          const devices = Array.from({ length: 20 }, makeDpopKey);
          const first = yield* Effect.forEach(devices, lifetime);
          expect(Math.min(...first)).toBeGreaterThanOrEqual(50 * 60);
          expect(Math.max(...first)).toBeLessThanOrEqual(60 * 60);
          expect(new Set(first).size).toBeGreaterThan(10);
          // A shorter second login would close the device's socket while its app counts on the first.
          expect(yield* Effect.forEach(devices, lifetime)).toEqual(first);
        }).pipe(Effect.provide(layerEnvironmentAuth())),
    );

    it.effect.each(["device", "request"])(
      "[control:sync-fix-53062-approval] runs a %s revoke only after the pending approval has finished",
      (kind) =>
        Effect.gen(function* () {
          const store = yield* PairingGrantStore.PairingGrantStore;
          const approving = yield* Deferred.make<void>();
          const release = yield* Deferred.make<void>();
          const events: Array<string> = [];
          const serverAuth = yield* EnvironmentAuth.make.pipe(
            Effect.provideService(PairingGrantStore.PairingGrantStore, {
              ...store,
              approveConnectRequest: (pairingLinkId) =>
                Deferred.succeed(approving, undefined).pipe(
                  Effect.andThen(Deferred.await(release)),
                  Effect.andThen(store.approveConnectRequest(pairingLinkId)),
                  Effect.tap(() => Effect.sync(() => events.push("approve"))),
                ),
              revoke: (id) =>
                Effect.sync(() => events.push("request")).pipe(Effect.andThen(store.revoke(id))),
              revokeConnectDevice: (proofKeyThumbprint) =>
                Effect.sync(() => events.push("revoke")).pipe(
                  Effect.andThen(store.revokeConnectDevice(proofKeyThumbprint)),
                ),
            }),
            Effect.provide(
              Layer.mergeAll(
                ServerSecretStore.layer,
                ServerEnvironment.layerIdentity,
                ManagedPolicy.layerTest(),
              ).pipe(Layer.provideMerge(layerServerConfig())),
            ),
          );
          const deviceKey = "Kq3vZ8sYbTn0eW1pLr5uXc7dHf9gJm2aQs4tVw6yBzE";
          const requested = yield* serverAuth.issueConnectCredential({
            proofKeyThumbprint: deviceKey,
            requireApproval: true,
          });
          yield* serverAuth
            .exchangeBootstrapCredentialForAccessToken(
              requested.credential,
              undefined,
              requestMetadata,
              { proofKeyThumbprint: deviceKey },
            )
            .pipe(Effect.flip);
          const [request] = (yield* serverAuth.listPairingLinks()).filter(
            (link) => link.connectDeviceRequest !== undefined,
          );
          assert.isDefined(request);

          const approval = yield* Effect.forkChild(serverAuth.approveConnectDevice(request.id), {
            startImmediately: true,
          });
          yield* Deferred.await(approving);
          const revocation = yield* Effect.forkChild(
            kind === "device"
              ? serverAuth.revokeConnectDevice(deviceKey)
              : serverAuth.revokePairingLink(request.id),
            {
              startImmediately: true,
            },
          );
          expect(events).toEqual([]);
          yield* Deferred.succeed(release, undefined);
          expect(yield* Fiber.join(approval)).toBe(true);
          yield* Fiber.join(revocation);

          expect(events).toEqual(["approve", kind === "device" ? "revoke" : "request"]);
          expect(yield* serverAuth.listConnectDevices()).toHaveLength(kind === "device" ? 0 : 1);
        }).pipe(Effect.provide(layerEnvironmentAuth())),
    );

    it.effect("preserves pairing grants after rejecting scopes they do not grant", () =>
      Effect.gen(function* () {
        const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
        const pairingCredential = yield* serverAuth.issuePairingCredential({
          scopes: ["orchestration:read", "orchestration:operate"],
        });

        const error = yield* serverAuth
          .exchangeBootstrapCredentialForAccessToken(
            pairingCredential.credential,
            ["access:write"],
            requestMetadata,
          )
          .pipe(Effect.flip);

        expect(error._tag).toBe("ServerAuthScopeNotGrantedError");
        expect((yield* serverAuth.listPairingLinks()).map((link) => link.id)).toContain(
          pairingCredential.id,
        );
        expect(yield* serverAuth.listSessions()).toEqual([]);

        const token = yield* serverAuth.exchangeBootstrapCredentialForAccessToken(
          pairingCredential.credential,
          ["orchestration:read"],
          requestMetadata,
        );
        const session = yield* serverAuth.authenticateHttpRequest(
          makeBearerRequest(token.access_token),
        );

        expect(token.scope).toBe("orchestration:read");
        expect(session.scopes).toEqual(["orchestration:read"]);
        expect((yield* serverAuth.listPairingLinks()).map((link) => link.id)).not.toContain(
          pairingCredential.id,
        );
        const reused = yield* serverAuth
          .exchangeBootstrapCredentialForAccessToken(
            pairingCredential.credential,
            ["orchestration:read"],
            requestMetadata,
          )
          .pipe(Effect.flip);
        expect(reused._tag).toBe("ServerAuthInvalidCredentialError");
      }).pipe(Effect.provide(layerEnvironmentAuth())),
    );

    it.effect.each([
      { label: "omits scope", requestedScopes: undefined },
      {
        label: "requests unsupported permissions alongside a granted one",
        requestedScopes: ["orchestration:read", "access:write"] as const,
      },
    ])("inherits a constrained pairing grant when token exchange $label", ({ requestedScopes }) =>
      Effect.gen(function* () {
        const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
        const pairingCredential = yield* serverAuth.issuePairingCredential({
          scopes: ["orchestration:read"],
        });

        const token = yield* serverAuth.exchangeBootstrapCredentialForAccessToken(
          pairingCredential.credential,
          requestedScopes,
          requestMetadata,
        );

        expect(token.scope).toBe("orchestration:read");
      }).pipe(Effect.provide(layerEnvironmentAuth())),
    );

    it.effect(
      "[control:int-peer-code-purpose] spends an automatic link code only for peer linking at the selected access",
      () =>
        Effect.gen(function* () {
          const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
          const pairing = yield* serverAuth.issuePairingCredential({
            purpose: "peer-link",
            access: "auto",
          });
          const { credential } = pairing;
          expect((yield* serverAuth.listPairingLinks()).some(({ id }) => id === pairing.id)).toBe(
            false,
          );

          const ordinaryExchange = yield* Effect.result(
            serverAuth.exchangeBootstrapCredentialForAccessToken(
              credential,
              undefined,
              requestMetadata,
            ),
          );
          expect(ordinaryExchange._tag === "Failure" && ordinaryExchange.failure._tag).toBe(
            "ServerAuthInvalidCredentialError",
          );
          for (const input of [
            { access: "auto", peerLink: false },
            { access: "approval-required", peerLink: true },
          ] satisfies ReadonlyArray<{ access: "auto" | "approval-required"; peerLink: boolean }>) {
            expect(
              yield* Effect.flip(
                serverAuth.consumeMcpApprovalCode(credential, input.access, input.peerLink),
              ),
            ).toMatchObject({ _tag: "ServerAuthMcpApprovalCodeError", reason: "unknown_or_used" });
          }
          const consume = Effect.result(
            serverAuth.consumeMcpApprovalCode(credential.toLowerCase(), "auto", true),
          );
          const results = yield* Effect.all([consume, consume], { concurrency: "unbounded" });
          expect(results.filter((result) => result._tag === "Success")).toHaveLength(1);
          expect(results.filter((result) => result._tag === "Failure")).toMatchObject([
            { failure: { _tag: "ServerAuthMcpApprovalCodeError", reason: "unknown_or_used" } },
          ]);
        }).pipe(Effect.provide(layerEnvironmentAuth())),
    );

    it.effect(
      "preserves a rejected MCP pairing code for exactly one concurrent lower-access retry",
      () =>
        Effect.gen(function* () {
          const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
          const pairing = yield* serverAuth.issuePairingCredential({
            scopes: ["orchestration:read"],
          });

          const rejected = yield* Effect.flip(
            serverAuth.consumeMcpApprovalCode(pairing.credential, "full-access"),
          );
          expect(rejected).toMatchObject({
            _tag: "ServerAuthMcpApprovalCodeError",
            reason: "insufficient_scope",
          });

          const retry = Effect.result(
            serverAuth.consumeMcpApprovalCode(pairing.credential, "read-only"),
          );
          const results = yield* Effect.all([retry, retry], { concurrency: "unbounded" });

          expect(results.filter((result) => result._tag === "Success")).toHaveLength(1);
          expect(results.filter((result) => result._tag === "Failure")).toMatchObject([
            { failure: { _tag: "ServerAuthMcpApprovalCodeError", reason: "unknown_or_used" } },
          ]);
        }).pipe(Effect.provide(layerEnvironmentAuth())),
    );

    it.effect("narrows seeded desktop grants to the requested scopes", () =>
      Effect.gen(function* () {
        const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
        const token = yield* serverAuth.exchangeBootstrapCredentialForAccessToken(
          "desktop-bootstrap-token",
          ["orchestration:read"],
          requestMetadata,
        );
        const session = yield* serverAuth.authenticateHttpRequest(
          makeBearerRequest(token.access_token),
        );

        expect(token.scope).toBe("orchestration:read");
        expect(session.scopes).toEqual(["orchestration:read"]);
      }).pipe(
        Effect.provide(layerEnvironmentAuth({ desktopBootstrapToken: "desktop-bootstrap-token" })),
      ),
    );

    it.effect("rotates desktop bearer sessions without accumulating authorized clients", () =>
      Effect.gen(function* () {
        const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
        const sessions = yield* SessionStore.SessionStore;
        const browser = yield* serverAuth.createBrowserSession(
          "desktop-bootstrap-token",
          requestMetadata,
        );
        const browserSession = yield* serverAuth.authenticateHttpRequest(
          makeCookieRequest(sessions.cookieName, browser.sessionToken),
        );
        const staleSessions = yield* Effect.forEach([1, 2, 3], () =>
          sessions.issue({ subject: "desktop-bootstrap", method: "bearer-access-token" }),
        );
        const pairing = yield* serverAuth.issuePairingCredential();
        const paired = yield* serverAuth.exchangeBootstrapCredentialForAccessToken(
          pairing.credential,
          undefined,
          { ...requestMetadata, label: "CoCode Desktop" },
        );
        const first = yield* serverAuth.exchangeBootstrapCredentialForAccessToken(
          "desktop-bootstrap-token",
          undefined,
          requestMetadata,
        );
        const firstSession = yield* serverAuth.authenticateHttpRequest(
          makeBearerRequest(first.access_token),
        );
        const second = yield* serverAuth.exchangeBootstrapCredentialForAccessToken(
          "desktop-bootstrap-token",
          undefined,
          requestMetadata,
        );

        const active = yield* serverAuth.listSessions();
        const firstError = yield* serverAuth
          .authenticateHttpRequest(makeBearerRequest(first.access_token))
          .pipe(Effect.flip);
        const secondSession = yield* serverAuth.authenticateHttpRequest(
          makeBearerRequest(second.access_token),
        );

        expect(active).toHaveLength(3);
        expect(active.map((entry) => entry.sessionId)).toContain(browserSession.sessionId);
        expect(active.map((entry) => entry.sessionId)).toContain(secondSession.sessionId);
        expect(active.map((entry) => entry.sessionId)).not.toContain(firstSession.sessionId);
        expect(firstError._tag).toBe("ServerAuthInvalidCredentialError");
        for (const stale of staleSessions) {
          const error = yield* sessions.verify(stale.token).pipe(Effect.flip);
          expect(error._tag).toBe("SessionTokenRevokedError");
        }
        const pairedSession = yield* serverAuth.authenticateHttpRequest(
          makeBearerRequest(paired.access_token),
        );
        expect(pairedSession.subject).toBe("one-time-token");
        expect(active.map((entry) => entry.sessionId)).toContain(pairedSession.sessionId);
      }).pipe(
        Effect.provide(
          layerEnvironmentAuth({
            desktopBootstrapToken: "desktop-bootstrap-token",
          }),
        ),
      ),
    );

    it.effect("issues startup pairing URLs that bootstrap administrative sessions", () =>
      Effect.gen(function* () {
        const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
        const sessions = yield* SessionStore.SessionStore;

        const pairingUrl = yield* serverAuth.issueStartupPairingUrl("http://127.0.0.1:3773");
        const token = new URLSearchParams(new URL(pairingUrl).hash.slice(1)).get("token");
        const listedPairingLinks = yield* serverAuth.listPairingLinks();
        expect(token).toBeTruthy();
        expect(
          listedPairingLinks.some(
            (pairingLink) => pairingLink.subject === "administrative-bootstrap",
          ),
        ).toBe(false);

        const exchanged = yield* serverAuth.createBrowserSession(token ?? "", requestMetadata);
        const verified = yield* serverAuth.authenticateHttpRequest(
          makeCookieRequest(sessions.cookieName, exchanged.sessionToken),
        );

        expect(verified.scopes).toEqual(AuthAdministrativeClientScopes);
        expect(verified.subject).toBe("administrative-bootstrap");
      }).pipe(Effect.provide(layerEnvironmentAuth())),
    );

    it.effect(
      "lists pairing links and revokes other sessions while keeping the administrative session",
      () =>
        Effect.gen(function* () {
          const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
          const sessions = yield* SessionStore.SessionStore;

          const administrativeExchange = yield* serverAuth.createBrowserSession(
            "desktop-bootstrap-token",
            requestMetadata,
          );
          const administrativeSession = yield* serverAuth.authenticateHttpRequest(
            makeCookieRequest(sessions.cookieName, administrativeExchange.sessionToken),
          );
          const pairingCredential = yield* serverAuth.issuePairingCredential({
            label: "Julius iPhone",
          });
          const listedPairingLinks = yield* serverAuth.listPairingLinks();
          const clientExchange = yield* serverAuth.createBrowserSession(
            pairingCredential.credential,
            {
              ...requestMetadata,
              deviceType: "mobile",
              os: "iOS",
              browser: "Safari",
              ipAddress: "192.168.1.88",
            },
          );
          const clientSession = yield* serverAuth.authenticateHttpRequest(
            makeCookieRequest(sessions.cookieName, clientExchange.sessionToken),
          );
          const clientsBeforeRevoke = yield* serverAuth.listClientSessions(
            administrativeSession.sessionId,
          );
          const unspentCode = yield* serverAuth.issuePairingCredential({ label: "unspent" });
          const unspentApproval = yield* serverAuth.issuePairingCredential({
            purpose: "peer-link",
            access: "read-only",
          });
          const trustedDevice = yield* serverAuth.issueConnectCredential({
            proofKeyThumbprint: "trusted-device-key",
            requireApproval: false,
          });
          yield* serverAuth.exchangeBootstrapCredentialForAccessToken(
            trustedDevice.credential,
            undefined,
            requestMetadata,
            { proofKeyThumbprint: "trusted-device-key" },
          );
          const revokedCount = yield* serverAuth.revokeOtherClientSessions(
            administrativeSession.sessionId,
          );
          expect(yield* serverAuth.listConnectDevices()).toEqual([]);
          const clientsAfterRevoke = yield* serverAuth.listClientSessions(
            administrativeSession.sessionId,
          );
          expect(
            (yield* serverAuth
              .createBrowserSession(unspentCode.credential, requestMetadata)
              .pipe(Effect.exit))._tag,
          ).toBe("Failure");
          expect(
            (yield* serverAuth
              .consumeMcpApprovalCode(unspentApproval.credential, "read-only", true)
              .pipe(Effect.exit))._tag,
          ).toBe("Failure");

          expect(listedPairingLinks.map((entry) => entry.id)).toContain(pairingCredential.id);
          expect(listedPairingLinks.find((entry) => entry.id === pairingCredential.id)?.label).toBe(
            "Julius iPhone",
          );
          expect(clientsBeforeRevoke).toHaveLength(2);
          expect(
            clientsBeforeRevoke.find((entry) => entry.sessionId === administrativeSession.sessionId)
              ?.current,
          ).toBe(true);
          expect(
            clientsBeforeRevoke.find((entry) => entry.sessionId === clientSession.sessionId)
              ?.current,
          ).toBe(false);
          expect(
            clientsBeforeRevoke.find((entry) => entry.sessionId === clientSession.sessionId)?.client
              .label,
          ).toBe("Julius iPhone");
          expect(
            clientsBeforeRevoke.find((entry) => entry.sessionId === clientSession.sessionId)?.client
              .deviceType,
          ).toBe("mobile");
          expect(revokedCount).toBe(2);
          expect(clientsAfterRevoke).toHaveLength(1);
          expect(clientsAfterRevoke[0]?.sessionId).toBe(administrativeSession.sessionId);
        }).pipe(
          Effect.provide(
            layerEnvironmentAuth({
              desktopBootstrapToken: "desktop-bootstrap-token",
            }),
          ),
        ),
    );

    it.effect("issues no session to an exchange that revoking all others overtook", () =>
      Effect.gen(function* () {
        const pairingLinks = yield* PairingGrantStore.PairingGrantStore;
        let afterSpend: Effect.Effect<void> = Effect.void;
        const serverAuth = yield* EnvironmentAuth.make.pipe(
          Effect.provideService(PairingGrantStore.PairingGrantStore, {
            ...pairingLinks,
            consume: (credential, input) =>
              pairingLinks.consume(credential, input).pipe(Effect.tap(() => afterSpend)),
          }),
          Effect.provide(
            Layer.merge(
              ManagedPolicy.layerTest(),
              ServerSecretStore.layer.pipe(Layer.provideMerge(layerServerConfig())),
            ),
          ),
        );
        const owner = yield* serverAuth.issueSession();
        const succeeded = { onFailure: () => false, onSuccess: () => true };
        const exchanges = [
          (credential: string) =>
            serverAuth
              .createBrowserSession(credential, requestMetadata)
              .pipe(Effect.match(succeeded)),
          (credential: string) =>
            serverAuth
              .exchangeBootstrapCredentialForAccessToken(credential, undefined, requestMetadata)
              .pipe(Effect.match(succeeded)),
        ];
        for (const exchange of exchanges) {
          const pairing = yield* serverAuth.issuePairingCredential();
          afterSpend = serverAuth.revokeOtherClientSessions(owner.sessionId).pipe(Effect.orDie);
          const exchanged = yield* exchange(pairing.credential);
          afterSpend = Effect.void;

          expect(exchanged).toBe(false);
          expect((yield* serverAuth.listSessions()).map((session) => session.sessionId)).toEqual([
            owner.sessionId,
          ]);
        }
      }).pipe(Effect.provide(layerEnvironmentAuth())),
    );

    it.effect("accepts cookie sessions on socket upgrades only from the app's own origins", () =>
      Effect.gen(function* () {
        const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
        const sessions = yield* SessionStore.SessionStore;
        const pairing = yield* serverAuth.issuePairingCredential();
        const exchanged = yield* serverAuth.createBrowserSession(
          pairing.credential,
          requestMetadata,
        );
        const upgrade = (headers: Record<string, string>) =>
          serverAuth.authenticateWebSocketUpgrade(
            {
              url: "/ws",
              cookies: { [sessions.cookieName]: exchanged.sessionToken },
              headers: { host: "192.168.1.50:3773", ...headers },
            } as never,
            "rpc",
          );

        yield* upgrade({ origin: "http://192.168.1.50:3773" });
        yield* upgrade({
          origin: "https://box.tail1234.ts.net",
          "x-forwarded-host": "box.tail1234.ts.net",
        });
        yield* upgrade({ origin: "cocode://app" });
        yield* upgrade({ origin: "http://localhost:5733" });
        yield* upgrade({});

        const otherPort = yield* Effect.flip(upgrade({ origin: "http://192.168.1.50:8080" }));
        expect(otherPort._tag).toBe("ServerAuthInvalidCredentialError");
        const opaque = yield* Effect.flip(upgrade({ origin: "null" }));
        expect(opaque._tag).toBe("ServerAuthInvalidCredentialError");
      }).pipe(
        Effect.provide(
          layerEnvironmentAuth({
            mode: "web",
            host: "192.168.1.50",
            devUrl: new URL("http://localhost:5733"),
          }),
        ),
      ),
    );

    it.effect("accepts cookie sessions on HTTP requests only from the app's own origins", () =>
      Effect.gen(function* () {
        const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
        const sessions = yield* SessionStore.SessionStore;
        const pairing = yield* serverAuth.issuePairingCredential();
        const exchanged = yield* serverAuth.createBrowserSession(
          pairing.credential,
          requestMetadata,
        );
        const post = (headers: Record<string, string>) =>
          serverAuth.authenticateHttpRequest({
            cookies: { [sessions.cookieName]: exchanged.sessionToken },
            headers: { host: "localhost:13773", ...headers },
          } as never);

        yield* post({ origin: "http://192.168.1.50:5733", "sec-fetch-site": "same-origin" });
        const session = yield* post({ origin: "http://localhost:13773" });
        // A client learns which session is its own, to tell its answers from another client's.
        const own = yield* serverAuth.getSessionState({
          cookies: { [sessions.cookieName]: exchanged.sessionToken },
          headers: { host: "localhost:13773", origin: "http://localhost:13773" },
        } as never);
        expect(own.sessionId).toBe(session.sessionId);

        const otherPort = yield* Effect.flip(
          post({ origin: "http://localhost:3000", "sec-fetch-site": "same-site" }),
        );
        expect(otherPort._tag).toBe("ServerAuthInvalidCredentialError");
        const state = yield* serverAuth.getSessionState({
          cookies: { [sessions.cookieName]: exchanged.sessionToken },
          headers: { host: "localhost:13773", origin: "http://localhost:3000" },
        } as never);
        expect(state.authenticated).toBe(false);
      }).pipe(Effect.provide(layerEnvironmentAuth({ mode: "web" }))),
    );

    it.effect.each(["Bearer", "bearer", "bEaReR"])(
      "accepts %s for HTTP and socket upgrades regardless of page origin",
      (scheme) =>
        Effect.gen(function* () {
          const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
          const bearer = yield* serverAuth.issueSession();
          const request = {
            url: "/ws",
            cookies: {},
            headers: {
              host: "192.168.1.50:3773",
              origin: "http://192.168.1.50:8080",
              authorization: `${scheme} ${bearer.token}`,
            },
          } as never;
          const verified = yield* serverAuth.authenticateWebSocketUpgrade(request, "rpc");
          expect(verified.sessionId).toBe(bearer.sessionId);
          expect((yield* serverAuth.authenticateHttpRequest(request)).sessionId).toBe(
            bearer.sessionId,
          );
        }).pipe(Effect.provide(layerEnvironmentAuth({ mode: "web", host: "192.168.1.50" }))),
    );

    it.effect("binds a DPoP session's RPC socket ticket to its proof key", () =>
      Effect.gen(function* () {
        const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
        const sessions = yield* SessionStore.SessionStore;
        const key = makeDpopKey();
        const other = makeDpopKey();
        const exchanged = yield* serverAuth.exchangeBootstrapCredentialForAccessToken(
          "desktop-bootstrap-token",
          ["orchestration:read"],
          requestMetadata,
          { proofKeyThumbprint: key.thumbprint },
        );
        const session = yield* sessions.verify(exchanged.access_token);
        const host = "192.168.1.50:3773";
        const socketUrl = `http://${host}/ws`;
        const iat = Math.floor((yield* DateTime.now).epochMilliseconds / 1_000);
        const upgrade = (ticket: string, use: "rpc" | "media", proof?: string) =>
          serverAuth.authenticateWebSocketUpgrade(
            {
              method: "GET",
              url: `/ws?orchestrationProtocol=2&${SOCKET_COMPRESSION_QUERY_PARAM}=off&wsTicket=${ticket}${proof ? `&dpop=${proof}` : ""}`,
              cookies: {},
              headers: { host },
            } as never,
            use,
          );

        const rpc = yield* serverAuth.issueWebSocketTicket(session, { use: "rpc" });
        const bare = yield* Effect.flip(upgrade(Redacted.value(rpc.ticket), "rpc"));
        expect(bare._tag).toBe("ServerAuthInvalidCredentialError");
        const signed = yield* upgrade(
          Redacted.value(rpc.ticket),
          "rpc",
          key.sign({ method: "GET", url: socketUrl, token: Redacted.value(rpc.ticket), iat }),
        );
        expect(signed.sessionId).toBe(session.sessionId);

        const wrongKey = yield* Effect.flip(
          upgrade(
            Redacted.value(rpc.ticket),
            "rpc",
            other.sign({ method: "GET", url: socketUrl, token: Redacted.value(rpc.ticket), iat }),
          ),
        );
        expect(wrongKey._tag).toBe("ServerAuthInvalidCredentialError");
        const onMedia = yield* Effect.flip(
          upgrade(
            Redacted.value(rpc.ticket),
            "media",
            key.sign({ method: "GET", url: socketUrl, token: Redacted.value(rpc.ticket), iat }),
          ),
        );
        expect(onMedia._tag).toBe("ServerAuthInvalidCredentialError");

        const media = yield* serverAuth.issueWebSocketTicket(session, { use: "media" });
        expect((yield* upgrade(Redacted.value(media.ticket), "media")).sessionId).toBe(
          session.sessionId,
        );
        const mediaOnRpc = yield* Effect.flip(upgrade(Redacted.value(media.ticket), "rpc"));
        expect(mediaOnRpc._tag).toBe("ServerAuthInvalidCredentialError");

        // Clients that predate ticket binding still connect with the unbound ticket they mint.
        const legacy = yield* serverAuth.issueWebSocketTicket(session);
        expect((yield* upgrade(Redacted.value(legacy.ticket), "rpc")).sessionId).toBe(
          session.sessionId,
        );
      }).pipe(
        Effect.provide(layerEnvironmentAuth({ desktopBootstrapToken: "desktop-bootstrap-token" })),
      ),
    );

    it.effect.each(["DPoP", "dpop", "dPoP"])(
      "accepts %s for a proof-bound HTTP request",
      (scheme) =>
        Effect.gen(function* () {
          const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
          const key = makeDpopKey();
          const { access_token: token } =
            yield* serverAuth.exchangeBootstrapCredentialForAccessToken(
              "desktop-bootstrap-token",
              ["orchestration:read"],
              requestMetadata,
              { proofKeyThumbprint: key.thumbprint },
            );
          const iat = Math.floor((yield* DateTime.now).epochMilliseconds / 1_000);
          const request = {
            method: "GET",
            url: "/api/auth/session",
            cookies: {},
            headers: {
              host: "192.168.1.50:3773",
              authorization: `${scheme} ${token}`,
              dpop: key.sign({
                method: "GET",
                url: "http://192.168.1.50:3773/api/auth/session",
                token,
                iat,
              }),
            },
          } as never;
          expect((yield* serverAuth.authenticateHttpRequest(request)).sessionId).toBeTypeOf(
            "string",
          );
        }).pipe(
          Effect.provide(
            layerEnvironmentAuth({ desktopBootstrapToken: "desktop-bootstrap-token" }),
          ),
        ),
    );

    it.effect("authenticates an RPC upgrade by its DPoP headers, bound to the key", () =>
      Effect.gen(function* () {
        const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
        const key = makeDpopKey();
        const other = makeDpopKey();
        const { access_token: token } = yield* serverAuth.exchangeBootstrapCredentialForAccessToken(
          "desktop-bootstrap-token",
          ["orchestration:read"],
          requestMetadata,
          { proofKeyThumbprint: key.thumbprint },
        );
        const iat = Math.floor((yield* DateTime.now).epochMilliseconds / 1_000);
        const proof = { method: "GET", url: "http://192.168.1.50:3773/ws", token, iat };
        const upgrade = (headers: Record<string, string>) =>
          serverAuth.authenticateWebSocketUpgrade(
            {
              method: "GET",
              url: "/ws?orchestrationProtocol=2",
              cookies: {},
              headers: { host: "192.168.1.50:3773", ...headers },
            } as never,
            "rpc",
          );

        const accepted = yield* upgrade({ authorization: `DPoP ${token}`, dpop: key.sign(proof) });
        expect(accepted.proofKeyThumbprint).toBe(key.thumbprint);

        const wrongKey = yield* Effect.flip(
          upgrade({ authorization: `DPoP ${token}`, dpop: other.sign(proof) }),
        );
        expect(
          wrongKey._tag === "ServerAuthInvalidCredentialError" && wrongKey.dpopFailureReason,
        ).toBe("key_mismatch");
        const noProof = yield* Effect.flip(upgrade({ authorization: `Bearer ${token}` }));
        expect(
          noProof._tag === "ServerAuthInvalidCredentialError" && noProof.dpopFailureReason,
        ).toBe("invalid_proof");
      }).pipe(
        Effect.provide(layerEnvironmentAuth({ desktopBootstrapToken: "desktop-bootstrap-token" })),
      ),
    );

    it.effect("rejects a replayed proof on a bound RPC socket ticket", () =>
      Effect.gen(function* () {
        const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
        const sessions = yield* SessionStore.SessionStore;
        const key = makeDpopKey();
        const exchanged = yield* serverAuth.exchangeBootstrapCredentialForAccessToken(
          "desktop-bootstrap-token",
          ["orchestration:read"],
          requestMetadata,
          { proofKeyThumbprint: key.thumbprint },
        );
        const session = yield* sessions.verify(exchanged.access_token);
        const rpc = yield* serverAuth.issueWebSocketTicket(session, { use: "rpc" });
        const request = {
          method: "GET",
          url: `/ws?wsTicket=${Redacted.value(rpc.ticket)}&dpop=${key.sign({
            method: "GET",
            url: "http://192.168.1.50:3773/ws",
            token: Redacted.value(rpc.ticket),
            iat: Math.floor((yield* DateTime.now).epochMilliseconds / 1_000),
          })}`,
          cookies: {},
          headers: { host: "192.168.1.50:3773" },
        } as never;

        yield* serverAuth.authenticateWebSocketUpgrade(request, "rpc");
        const replayed = yield* Effect.flip(
          serverAuth.authenticateWebSocketUpgrade(request, "rpc"),
        );
        expect(replayed._tag).toBe("ServerAuthInvalidCredentialError");
        if (replayed._tag === "ServerAuthInvalidCredentialError") {
          expect(replayed.dpopFailureReason).toBe("replay");
        }
      }).pipe(
        Effect.provide(layerEnvironmentAuth({ desktopBootstrapToken: "desktop-bootstrap-token" })),
      ),
    );

    it.effect(
      "[control:s2-auth-mint-release-race] orders mint, approve, and release under connectTrustLock so off leaves no stale waiting grant and delayed off never releases new waiting grants",
      () =>
        Effect.gen(function* () {
          const settingsChanges =
            yield* PubSub.unbounded<
              Effect.Success<ServerSettings.ServerSettingsService["Service"]["getSettings"]>
            >();
          const baseSettings = yield* ServerSettings.ServerSettingsService.pipe(
            Effect.provide(
              ServerSettings.ServerSettingsService.layerTest({
                requireConnectDeviceApproval: true,
              }),
            ),
          );
          const settingsLayer = Layer.succeed(ServerSettings.ServerSettingsService, {
            ...baseSettings,
            streamChanges: Stream.fromPubSub(settingsChanges),
            subscribeChanges: PubSub.subscribe(settingsChanges).pipe(
              Effect.map(Stream.fromSubscription),
            ),
          });
          const store = yield* PairingGrantStore.PairingGrantStore;
          const releaseEntered = yield* Deferred.make<void>();
          const allowReleaseFinish = yield* Deferred.make<void>();
          let holdNextRelease = false;
          const gatedStore: PairingGrantStore.PairingGrantStore["Service"] = {
            ...store,
            releaseWaitingConnectRequests: () =>
              holdNextRelease
                ? ((holdNextRelease = false),
                  Deferred.succeed(releaseEntered, undefined).pipe(
                    Effect.andThen(Deferred.await(allowReleaseFinish)),
                    Effect.andThen(store.releaseWaitingConnectRequests()),
                  ))
                : store.releaseWaitingConnectRequests(),
          };
          const serverAuth = yield* EnvironmentAuth.make.pipe(
            Effect.provideService(PairingGrantStore.PairingGrantStore, gatedStore),
            Effect.provide(
              Layer.mergeAll(
                settingsLayer,
                ServerSecretStore.layer,
                ServerEnvironment.layerIdentity,
                ManagedPolicy.layerTest(),
              ).pipe(Layer.provideMerge(layerServerConfig())),
            ),
          );

          const waitingKey = "WaitingDeviceKey111111111111111111111111111";
          const racingMintKey = "RacingMintKey222222222222222222222222222222";
          const approveBeforeKey = "ApproveBeforeKey333333333333333333333333333";
          const newAfterOnKey = "NewAfterOnKey444444444444444444444444444444";

          const waiting = yield* serverAuth.issueConnectCredential({
            proofKeyThumbprint: waitingKey,
            requireApproval: true,
          });
          const approveBefore = yield* serverAuth.issueConnectCredential({
            proofKeyThumbprint: approveBeforeKey,
            requireApproval: true,
          });
          const initialLinks = yield* serverAuth.listPairingLinks();
          const waitingLink = initialLinks.find(
            (link) =>
              link.connectDeviceRequest?.verificationCode ===
              connectDeviceVerificationCode(waitingKey),
          );
          const approveBeforeLink = initialLinks.find(
            (link) =>
              link.connectDeviceRequest?.verificationCode ===
              connectDeviceVerificationCode(approveBeforeKey),
          );
          assert.isDefined(waitingLink);
          assert.isDefined(approveBeforeLink);

          // Approve before release succeeds and leaves the approved grant spendable.
          expect(yield* serverAuth.approveConnectDevice(approveBeforeLink.id)).toBe(true);

          // Hold release on connectTrustLock, commit off, queue a stale-setting mint and a late approve.
          holdNextRelease = true;
          const offSettings = yield* baseSettings.updateSettings({
            requireConnectDeviceApproval: false,
          });
          const releaseFiber = yield* Effect.forkChild(serverAuth.releaseWaitingConnectRequests(), {
            startImmediately: true,
          });
          yield* Deferred.await(releaseEntered);

          // Mint read requireApproval=true before the setting flipped, then waits on connectTrustLock.
          const staleMintFiber = yield* Effect.forkChild(
            serverAuth.issueConnectCredential({
              proofKeyThumbprint: racingMintKey,
              requireApproval: true,
            }),
            { startImmediately: true },
          );
          const lateApproveFiber = yield* Effect.forkChild(
            serverAuth.approveConnectDevice(waitingLink.id),
            { startImmediately: true },
          );

          yield* Deferred.succeed(allowReleaseFinish, undefined);
          expect(yield* Fiber.join(releaseFiber)).toBe(1);
          expect(yield* Fiber.join(lateApproveFiber)).toBe(false);
          const racingMint = yield* Fiber.join(staleMintFiber);

          // No stale waiting grant remains; racingMint received a free credential immediately.
          const remainingWaiting = (yield* serverAuth.listPairingLinks()).filter(
            (link) => link.connectDeviceRequest !== undefined,
          );
          expect(remainingWaiting).toEqual([]);
          yield* serverAuth.exchangeBootstrapCredentialForAccessToken(
            racingMint.credential,
            undefined,
            requestMetadata,
            { proofKeyThumbprint: racingMintKey },
          );

          // Released grant returns invalid (not denied) and the device can mint a free credential.
          const releasedExchangeError = yield* serverAuth
            .exchangeBootstrapCredentialForAccessToken(
              waiting.credential,
              undefined,
              requestMetadata,
              { proofKeyThumbprint: waitingKey },
            )
            .pipe(Effect.flip);
          expect(releasedExchangeError._tag).toBe("ServerAuthInvalidCredentialError");
          const freeRetry = yield* serverAuth.issueConnectCredential({
            proofKeyThumbprint: waitingKey,
            requireApproval: false,
          });
          yield* serverAuth.exchangeBootstrapCredentialForAccessToken(
            freeRetry.credential,
            undefined,
            requestMetadata,
            { proofKeyThumbprint: waitingKey },
          );

          // Approved-before-release grant stayed spendable.
          yield* serverAuth.exchangeBootstrapCredentialForAccessToken(
            approveBefore.credential,
            undefined,
            requestMetadata,
            { proofKeyThumbprint: approveBeforeKey },
          );

          // Flip approval back ON, mint a new waiting grant, then deliver a delayed duplicate off event.
          yield* baseSettings.updateSettings({ requireConnectDeviceApproval: true });
          yield* serverAuth.issueConnectCredential({
            proofKeyThumbprint: newAfterOnKey,
            requireApproval: true,
          });
          yield* PubSub.publish(settingsChanges, offSettings);
          // Serialize behind the subscriber by taking connectTrustLock via list/mint check after yielding.
          yield* Effect.yieldNow;
          yield* Effect.yieldNow;
          const afterDelayedOff = (yield* serverAuth.listPairingLinks()).filter(
            (link) =>
              link.connectDeviceRequest?.verificationCode ===
              connectDeviceVerificationCode(newAfterOnKey),
          );
          expect(afterDelayedOff).toHaveLength(1);
        }).pipe(Effect.provide(layerEnvironmentAuth())),
    );

    it.effect(
      "[control:s2-auth-settings-release] reconciles waiting requests on startup off, RPC save, duplicate emission, and transient write failure while preserving denials and approved grants",
      () =>
        Effect.gen(function* () {
          const store = yield* PairingGrantStore.PairingGrantStore;
          const config = yield* ServerConfig.ServerConfig;
          const settings = yield* ServerSettings.ServerSettingsService;
          yield* settings.updateSettings({ requireConnectDeviceApproval: true });

          // Seed waiting, explicitly denied, and approved-unspent grants.
          const waitingKey = "SeededWaiting111111111111111111111111111111";
          const deniedKey = "SeededDenied2222222222222222222222222222222";
          const approvedKey = "SeededApproved33333333333333333333333333333";

          const makeAuth = (overrideStore?: PairingGrantStore.PairingGrantStore["Service"]) =>
            EnvironmentAuth.make.pipe(
              Effect.provideService(PairingGrantStore.PairingGrantStore, overrideStore ?? store),
              Effect.provideService(ServerSettings.ServerSettingsService, settings),
              Effect.provideService(ServerConfig.ServerConfig, config),
              Effect.provide(
                Layer.mergeAll(
                  ServerSecretStore.layer,
                  ServerEnvironment.layerIdentity,
                  ManagedPolicy.layerTest(),
                ),
              ),
            );

          // 1) Startup ON keeps pending request waiting.
          const { waitingGrant, deniedGrant, approvedGrant, waitingLink } = yield* Effect.scoped(
            Effect.gen(function* () {
              const authOn = yield* makeAuth();
              const waitingGrant = yield* authOn.issueConnectCredential({
                proofKeyThumbprint: waitingKey,
                requireApproval: true,
              });
              const deniedGrant = yield* authOn.issueConnectCredential({
                proofKeyThumbprint: deniedKey,
                requireApproval: true,
              });
              const approvedGrant = yield* authOn.issueConnectCredential({
                proofKeyThumbprint: approvedKey,
                requireApproval: true,
              });
              const links = yield* authOn.listPairingLinks();
              const waitingLink = links.find(
                (link) =>
                  link.connectDeviceRequest?.verificationCode ===
                  connectDeviceVerificationCode(waitingKey),
              );
              const deniedLink = links.find(
                (link) =>
                  link.connectDeviceRequest?.verificationCode ===
                  connectDeviceVerificationCode(deniedKey),
              );
              const approvedLink = links.find(
                (link) =>
                  link.connectDeviceRequest?.verificationCode ===
                  connectDeviceVerificationCode(approvedKey),
              );
              assert.isDefined(waitingLink);
              assert.isDefined(deniedLink);
              assert.isDefined(approvedLink);
              expect(yield* authOn.revokePairingLink(deniedLink.id)).toBe(true);
              expect(yield* authOn.approveConnectDevice(approvedLink.id)).toBe(true);
              return { waitingGrant, deniedGrant, approvedGrant, waitingLink };
            }),
          );

          // Restart with approval still ON: waiting row still waits.
          yield* Effect.scoped(
            Effect.gen(function* () {
              const restartedOn = yield* makeAuth();
              expect(
                (yield* restartedOn.listPairingLinks()).filter(
                  (link) => link.connectDeviceRequest !== undefined,
                ),
              ).toHaveLength(1);
            }),
          );

          // 2) RPC save to OFF with one transient release failure + duplicate emission:
          // retry recovers on the only transition and emits pairingLinkRemoved exactly once.
          const removedIds: Array<string> = [];
          const removedFirst = yield* Deferred.make<void>();
          yield* store.streamChanges.pipe(
            Stream.runForEach((change) =>
              change.type === "pairingLinkRemoved"
                ? Effect.sync(() => {
                    removedIds.push(change.id);
                  }).pipe(Effect.andThen(Deferred.succeed(removedFirst, undefined)))
                : Effect.void,
            ),
            Effect.forkScoped({ startImmediately: true }),
          );

          let remainingFailures = 1;
          const failOnceHit = yield* Deferred.make<void>();
          const flakyStore: PairingGrantStore.PairingGrantStore["Service"] = {
            ...store,
            releaseWaitingConnectRequests: () =>
              Effect.suspend(() => {
                if (remainingFailures > 0) {
                  remainingFailures -= 1;
                  return Deferred.succeed(failOnceHit, undefined).pipe(
                    Effect.andThen(
                      Effect.fail(
                        new PairingGrantStore.ConnectDevicesError({
                          operation: "revoke",
                          cause: new Error("SQLITE_BUSY"),
                        }),
                      ),
                    ),
                  );
                }
                return store.releaseWaitingConnectRequests();
              }),
          };
          const liveAuth = yield* makeAuth(flakyStore);

          yield* settings.updateSettings({ requireConnectDeviceApproval: false });
          yield* Deferred.await(failOnceHit);
          // Let Effect.retry register its TestClock sleep before advancing the clock.
          yield* TestClock.adjust("500 millis");
          yield* Deferred.await(removedFirst);
          // Duplicate off save must not emit removal again.
          yield* settings.updateSettings({ requireConnectDeviceApproval: false });
          yield* Effect.yieldNow;
          yield* Effect.yieldNow;

          expect(removedIds.filter((id) => id === waitingLink.id)).toEqual([waitingLink.id]);
          expect(
            (yield* liveAuth.listPairingLinks()).filter(
              (link) => link.connectDeviceRequest !== undefined,
            ),
          ).toEqual([]);
          // Denied row stayed denied (connect_denied = 1); waiting row released with connect_denied = 0.
          expect(
            (yield* liveAuth
              .exchangeBootstrapCredentialForAccessToken(
                deniedGrant.credential,
                undefined,
                requestMetadata,
                { proofKeyThumbprint: deniedKey },
              )
              .pipe(Effect.flip))._tag,
          ).toBe("ServerAuthConnectApprovalDeniedError");
          expect(
            (yield* liveAuth
              .exchangeBootstrapCredentialForAccessToken(
                waitingGrant.credential,
                undefined,
                requestMetadata,
                { proofKeyThumbprint: waitingKey },
              )
              .pipe(Effect.flip))._tag,
          ).toBe("ServerAuthInvalidCredentialError");
          // Approved unspent grant stayed spendable.
          yield* liveAuth.exchangeBootstrapCredentialForAccessToken(
            approvedGrant.credential,
            undefined,
            requestMetadata,
            { proofKeyThumbprint: approvedKey },
          );

          // 3) Startup OFF reconciles a pre-existing waiting row without needing a transition event.
          const startupWaitingKey = "StartupWaiting44444444444444444444444444444";
          yield* store.issueOneTimeToken({
            subject: CLOUD_CONNECT_SUBJECT,
            proofKeyThumbprint: startupWaitingKey,
            requiresConnectApproval: true,
          });
          expect(
            (yield* store.listActive()).filter((link) => link.connectDeviceRequest !== undefined),
          ).toHaveLength(1);
          yield* makeAuth();
          expect(
            (yield* store.listActive()).filter((link) => link.connectDeviceRequest !== undefined),
          ).toEqual([]);
        }).pipe(
          Effect.provide(
            Layer.mergeAll(
              PairingGrantStore.layer,
              SessionStore.layer,
              EnvironmentAuthPolicy.layer,
              ServerSettings.layer,
            ).pipe(
              Layer.provideMerge(ServerSecretStore.layer),
              Layer.provideMerge(ServerEnvironment.layerIdentity),
              Layer.provideMerge(ManagedPolicy.layerTest()),
              Layer.provideMerge(SqlitePersistence.layerMemory),
              Layer.provideMerge(layerServerConfig()),
            ),
          ),
        ),
    );

    it.effect(
      "[control:s2-auth-subject-cascade] restricts Connect revoke cascades to cloud-connect sessions and spares pairing-link sessions and grants on the same proof key",
      () =>
        Effect.gen(function* () {
          const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
          const sessions = yield* SessionStore.SessionStore;
          const sharedKey = "SharedDpopKey666666666666666666666666666666";
          const admin = yield* serverAuth.issueSession({ label: "Admin" });

          const exchange = (credential: string) =>
            serverAuth.exchangeBootstrapCredentialForAccessToken(
              credential,
              undefined,
              requestMetadata,
              { proofKeyThumbprint: sharedKey },
            );

          // Seed BOTH cloud-connect and one-time-token credentials/sessions on the SAME proof key.
          const connect1 = yield* exchange(
            (yield* serverAuth.issueConnectCredential({
              proofKeyThumbprint: sharedKey,
              requireApproval: false,
            })).credential,
          );
          const connect2 = yield* exchange(
            (yield* serverAuth.issueConnectCredential({
              proofKeyThumbprint: sharedKey,
              requireApproval: false,
            })).credential,
          );
          const connect3 = yield* exchange(
            (yield* serverAuth.issueConnectCredential({
              proofKeyThumbprint: sharedKey,
              requireApproval: false,
            })).credential,
          );
          const unspentConnect = yield* serverAuth.issueConnectCredential({
            proofKeyThumbprint: sharedKey,
            requireApproval: false,
          });

          const pairing1 = yield* serverAuth.createPairingLink({
            subject: "one-time-token",
            proofKeyThumbprint: sharedKey,
          });
          const pairing2 = yield* serverAuth.createPairingLink({
            subject: "one-time-token",
            proofKeyThumbprint: sharedKey,
          });
          const unspentPairing = yield* serverAuth.createPairingLink({
            subject: "one-time-token",
            proofKeyThumbprint: sharedKey,
          });
          const pairingSession1 = yield* sessions.verify(
            (yield* exchange(pairing1.credential)).access_token,
          );
          const pairingSession2 = yield* sessions.verify(
            (yield* exchange(pairing2.credential)).access_token,
          );
          const connectSession1 = yield* sessions.verify(connect1.access_token);
          const connectSession2 = yield* sessions.verify(connect2.access_token);
          const connectSession3 = yield* sessions.verify(connect3.access_token);

          const connectSocket = yield* sessions
            .awaitInvalidation(connectSession1.sessionId, sharedKey)
            .pipe(Effect.forkChild({ startImmediately: true }));
          const pairingSocket = yield* sessions
            .awaitInvalidation(pairingSession2.sessionId, sharedKey)
            .pipe(Effect.forkChild({ startImmediately: true }));

          // 1) Revoking a one-time-token session (online revokeClientSession) removes ONLY that session.
          expect(
            yield* serverAuth.revokeClientSession(admin.sessionId, pairingSession1.sessionId),
          ).toBe(true);
          expect((yield* serverAuth.listConnectDevices()).map((d) => d.proofKeyThumbprint)).toEqual(
            [sharedKey],
          );
          expect((yield* serverAuth.listSessions()).map((s) => s.sessionId)).toContain(
            connectSession1.sessionId,
          );
          expect((yield* serverAuth.listSessions()).map((s) => s.sessionId)).toContain(
            pairingSession2.sessionId,
          );
          expect((yield* serverAuth.listSessions()).map((s) => s.sessionId)).not.toContain(
            pairingSession1.sessionId,
          );

          // 2) ADR 0020 D3 same-caller-key: caller on connectSession1 revoking sibling connectSession3
          // removes only connectSession3 and keeps trust and connectSession1 alive.
          expect(
            yield* serverAuth.revokeClientSession(
              connectSession1.sessionId,
              connectSession3.sessionId,
            ),
          ).toBe(true);
          expect((yield* serverAuth.listConnectDevices()).map((d) => d.proofKeyThumbprint)).toEqual(
            [sharedKey],
          );
          expect((yield* serverAuth.listSessions()).map((s) => s.sessionId)).toContain(
            connectSession1.sessionId,
          );
          expect((yield* serverAuth.listSessions()).map((s) => s.sessionId)).not.toContain(
            connectSession3.sessionId,
          );

          // 3) Revoking a cloud-connect session (offline revokeSession) cascades Connect trust,
          // sibling cloud-connect sessions, Connect socket, and unspent Connect grant ONLY —
          // sparing pairingSession2, its live socket, and unspentPairing!
          expect(yield* serverAuth.revokeSession(connectSession2.sessionId)).toBe(true);
          yield* Fiber.join(connectSocket);
          expect(yield* serverAuth.listConnectDevices()).toEqual([]);
          const activeIds = (yield* serverAuth.listSessions()).map((s) => s.sessionId);
          expect(activeIds).not.toContain(connectSession1.sessionId);
          expect(activeIds).not.toContain(connectSession2.sessionId);
          expect(activeIds).toContain(pairingSession2.sessionId);
          expect((yield* exchange(unspentConnect.credential).pipe(Effect.flip))._tag).toBe(
            "ServerAuthInvalidCredentialError",
          );
          // Pairing socket and unspent pairing grant both survive!
          yield* Effect.yieldNow;
          expect(pairingSocket.pollUnsafe()).toBeUndefined();
          yield* exchange(unspentPairing.credential);
          yield* Fiber.interrupt(pairingSocket);
        }).pipe(Effect.provide(layerEnvironmentAuth())),
    );

    it.effect(
      "[control:s2-auth-revoke-consistency] serializes spend and revoke in both orders and lets retry finish after a session-write failure or interruption",
      () =>
        Effect.gen(function* () {
          const store = yield* PairingGrantStore.PairingGrantStore;
          const sessions = yield* SessionStore.SessionStore;
          const keyOrderA = "OrderRevokeFirst777777777777777777777777777";
          const keyOrderB = "OrderSpendFirst8888888888888888888888888888";
          const keyRetry = "RetryAfterFail99999999999999999999999999999";
          const keyInterrupt = "RetryAfterInt000000000000000000000000000000";

          const revokeEntered = yield* Deferred.make<void>();
          const releaseRevoke = yield* Deferred.make<void>();
          const spendEntered = yield* Deferred.make<void>();
          const releaseSpend = yield* Deferred.make<void>();
          const interruptGateEntered = yield* Deferred.make<void>();
          const neverReleaseInterrupt = yield* Deferred.make<void>();
          let failNextSessionRevoke = false;
          let hangNextSessionRevoke = false;

          const serverAuth = yield* EnvironmentAuth.make.pipe(
            Effect.provideService(PairingGrantStore.PairingGrantStore, {
              ...store,
              revokeConnectDevice: (key) =>
                key === keyOrderA
                  ? Deferred.succeed(revokeEntered, undefined).pipe(
                      Effect.andThen(Deferred.await(releaseRevoke)),
                      Effect.andThen(store.revokeConnectDevice(key)),
                    )
                  : store.revokeConnectDevice(key),
              consume: (credential, input) =>
                input?.proofKeyThumbprint === keyOrderB
                  ? Deferred.succeed(spendEntered, undefined).pipe(
                      Effect.andThen(Deferred.await(releaseSpend)),
                      Effect.andThen(store.consume(credential, input)),
                    )
                  : store.consume(credential, input),
            }),
            Effect.provideService(SessionStore.SessionStore, {
              ...sessions,
              revokeByProofKey: (key, options) => {
                if (failNextSessionRevoke && key === keyRetry) {
                  failNextSessionRevoke = false;
                  return Effect.fail(
                    new SessionStore.ProofKeySessionsError({
                      operation: "revoke",
                      cause: new Error("transient session write failure"),
                    }),
                  );
                }
                if (hangNextSessionRevoke && key === keyInterrupt) {
                  hangNextSessionRevoke = false;
                  return Deferred.succeed(interruptGateEntered, undefined).pipe(
                    Effect.andThen(Deferred.await(neverReleaseInterrupt)),
                    Effect.andThen(sessions.revokeByProofKey(key, options)),
                  );
                }
                return sessions.revokeByProofKey(key, options);
              },
            }),
            Effect.provide(
              Layer.mergeAll(
                ServerSecretStore.layer,
                ServerEnvironment.layerIdentity,
                ManagedPolicy.layerTest(),
              ).pipe(Layer.provideMerge(layerServerConfig())),
            ),
          );

          const exchange = (credential: string, key: string) =>
            serverAuth.exchangeBootstrapCredentialForAccessToken(
              credential,
              undefined,
              requestMetadata,
              { proofKeyThumbprint: key },
            );

          // Order 1: Revoke enters connectTrustLock first, spend waits -> spend fails, 0 trust, 0 sessions.
          const grantA = yield* serverAuth.issueConnectCredential({
            proofKeyThumbprint: keyOrderA,
            requireApproval: false,
          });
          const revokeAFiber = yield* Effect.forkChild(serverAuth.revokeConnectDevice(keyOrderA), {
            startImmediately: true,
          });
          yield* Deferred.await(revokeEntered);
          const spendAFiber = yield* Effect.forkChild(
            exchange(grantA.credential, keyOrderA).pipe(Effect.flip),
            { startImmediately: true },
          );
          yield* Deferred.succeed(releaseRevoke, undefined);
          yield* Fiber.join(revokeAFiber);
          expect((yield* Fiber.join(spendAFiber))._tag).toBe("ServerAuthInvalidCredentialError");
          expect(yield* serverAuth.listConnectDevices()).toEqual([]);

          // Order 2: Spend enters connectTrustLock first, revoke waits -> revoke cleans up trust & new session.
          const grantB = yield* serverAuth.issueConnectCredential({
            proofKeyThumbprint: keyOrderB,
            requireApproval: false,
          });
          const spendBFiber = yield* Effect.forkChild(exchange(grantB.credential, keyOrderB), {
            startImmediately: true,
          });
          yield* Deferred.await(spendEntered);
          const revokeBFiber = yield* Effect.forkChild(serverAuth.revokeConnectDevice(keyOrderB), {
            startImmediately: true,
          });
          yield* Deferred.succeed(releaseSpend, undefined);
          const issuedB = yield* Fiber.join(spendBFiber);
          expect(yield* Fiber.join(revokeBFiber)).toBe(true);
          expect(yield* serverAuth.listConnectDevices()).toEqual([]);
          expect((yield* sessions.verify(issuedB.access_token).pipe(Effect.flip))._tag).toBe(
            "SessionTokenRevokedError",
          );

          // Order 3: Session write fails after trust/grant removal -> committed changes published; retry finishes.
          const changeQueue = yield* Queue.unbounded<string>();
          yield* store.streamChanges.pipe(
            Stream.runForEach((change) => Queue.offer(changeQueue, `grant:${change.type}`)),
            Effect.forkScoped({ startImmediately: true }),
          );
          yield* sessions.streamChanges.pipe(
            Stream.runForEach((change) => Queue.offer(changeQueue, `session:${change.type}`)),
            Effect.forkScoped({ startImmediately: true }),
          );
          const retrySessionToken = yield* exchange(
            (yield* serverAuth.issueConnectCredential({
              proofKeyThumbprint: keyRetry,
              requireApproval: false,
            })).credential,
            keyRetry,
          );
          const retrySession = yield* sessions.verify(retrySessionToken.access_token);
          const retrySocket = yield* sessions
            .awaitInvalidation(retrySession.sessionId, keyRetry)
            .pipe(Effect.forkChild({ startImmediately: true }));
          yield* Queue.takeAll(changeQueue);

          failNextSessionRevoke = true;
          const failedRevoke = yield* serverAuth.revokeConnectDevice(keyRetry).pipe(Effect.flip);
          expect(failedRevoke._tag).toBe("ServerAuthSessionRevocationError");
          // Trust removal was committed and published even though session revoke failed.
          expect(yield* serverAuth.listConnectDevices()).toEqual([]);
          expect(
            (yield* serverAuth.issueDirectPairingCredential(retrySession).pipe(Effect.flip))._tag,
          ).toBe("ServerAuthInvalidCredentialError");
          const afterFailureEvents = yield* Queue.takeAll(changeQueue);
          expect(afterFailureEvents).toContain("grant:connectDevicesChanged");

          // Retry completes session revocation, closes live socket, and publishes clientRemoved.
          expect(yield* serverAuth.revokeConnectDevice(keyRetry)).toBe(true);
          yield* Fiber.join(retrySocket);
          const afterRetryEvents = yield* Queue.takeAll(changeQueue);
          expect(afterRetryEvents).toContain("session:clientRemoved");

          // Order 4: Interrupted revoke leaves retryable state that completes cleanly.
          const intSessionToken = yield* exchange(
            (yield* serverAuth.issueConnectCredential({
              proofKeyThumbprint: keyInterrupt,
              requireApproval: false,
            })).credential,
            keyInterrupt,
          );
          const intSession = yield* sessions.verify(intSessionToken.access_token);
          const intSocket = yield* sessions
            .awaitInvalidation(intSession.sessionId, keyInterrupt)
            .pipe(Effect.forkChild({ startImmediately: true }));

          hangNextSessionRevoke = true;
          const intFiber = yield* Effect.forkChild(serverAuth.revokeConnectDevice(keyInterrupt), {
            startImmediately: true,
          });
          yield* Deferred.await(interruptGateEntered);
          yield* Fiber.interrupt(intFiber);
          expect(yield* serverAuth.listConnectDevices()).toEqual([]);

          expect(yield* serverAuth.revokeConnectDevice(keyInterrupt)).toBe(true);
          yield* Fiber.join(intSocket);
          expect((yield* serverAuth.listSessions()).map((s) => s.sessionId)).not.toContain(
            intSession.sessionId,
          );
        }).pipe(Effect.provide(layerEnvironmentAuth())),
    );
  },
);

it.live(
  "[control:s2-auth-settings-file-edit] releases waiting Connect requests when settings.json is edited on disk to requireConnectDeviceApproval false",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const config = yield* ServerConfig.ServerConfig;
      const settings = yield* ServerSettings.ServerSettingsService;
      const store = yield* PairingGrantStore.PairingGrantStore;
      const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
      yield* settings.start;
      yield* settings.updateSettings({ requireConnectDeviceApproval: true });

      const fileEditKey = "FileEditWaiting5555555555555555555555555555";
      yield* serverAuth.issueConnectCredential({
        proofKeyThumbprint: fileEditKey,
        requireApproval: true,
      });
      const [waitingLink] = (yield* serverAuth.listPairingLinks()).filter(
        (link) =>
          link.connectDeviceRequest?.verificationCode ===
          connectDeviceVerificationCode(fileEditKey),
      );
      assert.isDefined(waitingLink);

      const released = yield* Deferred.make<void>();
      yield* store.streamChanges.pipe(
        Stream.runForEach((change) =>
          change.type === "pairingLinkRemoved" && change.id === waitingLink.id
            ? Deferred.succeed(released, undefined)
            : Effect.void,
        ),
        Effect.forkScoped({ startImmediately: true }),
      );

      const raw = yield* fs.readFileString(config.settingsPath);
      const edited = { ...JSON.parse(raw), requireConnectDeviceApproval: false };
      yield* fs.writeFileString(config.settingsPath, JSON.stringify(edited, null, 2));
      yield* Deferred.await(released);
      expect(
        (yield* serverAuth.listPairingLinks()).filter(
          (link) => link.connectDeviceRequest !== undefined,
        ),
      ).toEqual([]);
    }).pipe(
      Effect.provide(
        EnvironmentAuth.layer.pipe(
          Layer.provideMerge(ServerSettings.layer),
          Layer.provideMerge(ServerSecretStore.layer),
          Layer.provideMerge(ServerEnvironment.layerIdentity),
          Layer.provideMerge(ManagedPolicy.layerTest()),
          Layer.provideMerge(SqlitePersistence.layerMemory),
          Layer.provideMerge(layerServerConfig()),
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodePlatformCrypto.layer)),
        ),
      ),
    ),
);
