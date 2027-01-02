import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  AuthAccessTokenType,
  AuthCreateMcpPatResult,
  AuthEnvironmentBootstrapTokenType,
  AuthPairingCredentialResult,
  AuthTokenExchangeGrantType,
  CLOUD_CONNECT_SUBJECT,
} from "@cocode/contracts/auth";
import { EnvironmentHttpApi } from "@cocode/contracts/environmentHttp";
import type { ManagedPolicyDocument } from "@cocode/contracts/managedPolicy";
import { assert, expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";
import * as Etag from "effect/http/Etag";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpPlatform from "effect/http/HttpPlatform";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as HttpApi from "effect/http-api/HttpApi";
import * as Logger from "effect/Logger";
import * as Tracer from "effect/Tracer";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpRouter from "effect/http/HttpRouter";

import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as EnvironmentAuth from "./EnvironmentAuth.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as McpClients from "./McpClients.ts";
import * as PairingGrantStore from "./PairingGrantStore.ts";
import * as ServerSecretStore from "./ServerSecretStore.ts";
import { makeDpopKey } from "./dpop.testkit.ts";
import * as AuthHttp from "./http.ts";

const DEV_TOKEN = "reusable-dev-auth-token-that-is-long-enough";
class AuthTestApi extends HttpApi.make("environment").add(EnvironmentHttpApi.groups.auth) {}

const layerConfig = Layer.effect(
  ServerConfig.ServerConfig,
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    return {
      ...config,
      mode: "web",
      devUrl: new URL("http://127.0.0.1:5173"),
      devAuthToken: Redacted.make(DEV_TOKEN),
    } satisfies ServerConfig.ServerConfig["Service"];
  }),
).pipe(Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "cocode-auth-http-test-" })));

const layerEnvironmentAuth = McpClients.layer.pipe(
  Layer.provideMerge(EnvironmentAuth.layer),
  Layer.provide(ManagedPolicy.layerTest()),
  Layer.provide(SqlitePersistence.layerMemory),
  Layer.provide(ServerSecretStore.layer),
  Layer.provide(ServerEnvironment.layerIdentity),
  Layer.provide(layerConfig),
);
const layerRoutes = HttpApiBuilder.layer(AuthTestApi).pipe(
  Layer.provide(AuthHttp.layer),
  Layer.provide(AuthHttp.layerAuthenticatedAuth),
  Layer.provideMerge(layerEnvironmentAuth),
  Layer.provide(layerConfig),
  Layer.provideMerge(
    HttpPlatform.layer.pipe(
      Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      Layer.provideMerge(Etag.layerWeak),
    ),
  ),
  Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const postJson = (path: string, body: unknown, headers?: Readonly<Record<string, string>>) =>
  new Request(`http://127.0.0.1${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: encodeJson(body),
  });

const makeRequestContext = Effect.gen(function* () {
  const crypto = yield* SecureRandom.SecureRandom;
  const secretsContext = yield* Layer.build(
    ServerSecretStore.layer.pipe(Layer.provide(layerConfig)),
  ).pipe(Effect.orDie);
  return Context.make(SecureRandom.SecureRandom, crypto).pipe(
    Context.add(
      ServerSecretStore.ServerSecretStore,
      Context.get(secretsContext, ServerSecretStore.ServerSecretStore),
    ),
  );
});

it.effect("sets the selected browser session cookies through the HTTP route", () =>
  Effect.gen(function* () {
    const random = yield* SecureRandom.SecureRandom;
    const secretStore = yield* ServerSecretStore.ServerSecretStore;
    const requestContext = Context.make(SecureRandom.SecureRandom, random).pipe(
      Context.add(ServerSecretStore.ServerSecretStore, secretStore),
    );
    return yield* Effect.acquireUseRelease(
      Effect.sync(
        () =>
          [
            HttpRouter.toWebHandler(layerRoutes, { disableLogger: true }),
            HttpRouter.toWebHandler(layerRoutes, { disableLogger: true }),
          ] as const,
      ),
      ([environmentA, environmentB]) =>
        Effect.promise(async () => {
          const devResponse = await environmentA.handler(
            postJson("/api/auth/browser-session", { credential: DEV_TOKEN }),
            requestContext,
          );
          expect(devResponse.status).toBe(200);
          const retiredScopeResponse = await environmentA.handler(
            new Request("http://127.0.0.1/oauth/token", {
              method: "POST",
              body: new URLSearchParams({
                grant_type: AuthTokenExchangeGrantType,
                subject_token: DEV_TOKEN,
                subject_token_type: AuthEnvironmentBootstrapTokenType,
                requested_token_type: AuthAccessTokenType,
                scope: "review:write",
              }),
            }),
            requestContext,
          );
          expect(retiredScopeResponse.status).toBe(400);
          expect(await retiredScopeResponse.json()).toMatchObject({ reason: "invalid_scope" });

          const devCookies = devResponse.headers.getSetCookie();
          const devCookie = devCookies.find((cookie) => cookie.startsWith("cocode_dev_session_"));
          expect(devCookie).toContain("HttpOnly");
          expect(devCookie).toContain(`=${DEV_TOKEN};`);
          expect(devCookies).toContainEqual(
            expect.stringMatching(/^cocode_session_[^=]*=;.*Max-Age=0/),
          );
          expect(devCookies.filter((cookie) => /;\s*Secure/i.test(cookie))).toEqual([]);
          const httpsResponse = await environmentA.handler(
            postJson(
              "/api/auth/browser-session",
              { credential: DEV_TOKEN },
              { "x-forwarded-proto": "https" },
            ),
            requestContext,
          );
          const httpsCookies = httpsResponse.headers.getSetCookie();
          expect(httpsCookies).toHaveLength(2);
          for (const cookie of httpsCookies) expect(cookie).toMatch(/;\s*Secure/i);
          const devCookieHeader = devCookie?.split(";", 1)[0] ?? "";
          const environmentBSession = await environmentB.handler(
            new Request("http://127.0.0.1/api/auth/session", {
              headers: { cookie: devCookieHeader },
            }),
            requestContext,
          );
          expect(environmentBSession.status).toBe(200);
          expect(await environmentBSession.json()).toMatchObject({ authenticated: true });

          const pairingResponse = await environmentA.handler(
            postJson(
              "/api/auth/pairing-token",
              { scopes: ["orchestration:read"] },
              { cookie: devCookieHeader },
            ),
            requestContext,
          );
          expect(pairingResponse.status).toBe(200);
          const unbound = await environmentA.handler(
            postJson(
              "/api/auth/pairing-token",
              { bindToSessionKey: true },
              { cookie: devCookieHeader },
            ),
            requestContext,
          );
          expect(unbound.status).toBe(400);
          expect(await unbound.json()).toMatchObject({ reason: "session_key_required" });
          const pairing = (await pairingResponse.json()) as { credential: string };
          const restrictedResponse = await environmentA.handler(
            postJson("/api/auth/browser-session", { credential: pairing.credential }),
            requestContext,
          );
          expect(restrictedResponse.status).toBe(200);
          const restrictedCookies = restrictedResponse.headers.getSetCookie();
          expect(restrictedCookies).toHaveLength(1);
          expect(restrictedCookies[0]).toMatch(/^cocode_session_/);
          expect(restrictedCookies[0]).not.toContain("cocode_dev_session_");
        }),
      ([environmentA, environmentB]) =>
        Effect.promise(() => Promise.all([environmentA.dispose(), environmentB.dispose()])),
    );
  }).pipe(
    Effect.provide(
      ServerSecretStore.layer.pipe(
        Layer.provide(layerConfig),
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
  ),
);

const ScopeRequiredBody = Schema.Struct({
  code: Schema.Literal("insufficient_scope"),
  requiredScope: Schema.String,
});
const bodyOf = (response: Response) => Effect.promise((): Promise<unknown> => response.json());
const decodeCreatedToken = Schema.decodeUnknownEffect(Schema.toCodecJson(AuthCreateMcpPatResult));
const decodePairing = Schema.decodeUnknownEffect(Schema.toCodecJson(AuthPairingCredentialResult));
const decodeScopeRequired = Schema.decodeUnknownEffect(ScopeRequiredBody);

it.effect(
  "creates a token only for a caller holding access:write and every scope of its level",
  () =>
    Effect.gen(function* () {
      const context = yield* makeRequestContext;
      return yield* Effect.acquireUseRelease(
        Effect.sync(() => HttpRouter.toWebHandler(layerRoutes, { disableLogger: true })),
        (web) =>
          Effect.gen(function* () {
            const handle = (request: Request) =>
              Effect.promise(() => web.handler(request, context));
            const signIn = (credential: string) =>
              handle(postJson("/api/auth/browser-session", { credential })).pipe(
                Effect.map(
                  (response) => response.headers.getSetCookie()[0]?.split(";", 1)[0] ?? "",
                ),
              );
            const ownerCookie = yield* signIn(DEV_TOKEN);
            const cookieWith = (scopes: ReadonlyArray<string>) =>
              handle(postJson("/api/auth/pairing-token", { scopes }, { cookie: ownerCookie })).pipe(
                Effect.flatMap(bodyOf),
                Effect.flatMap(decodePairing),
                Effect.flatMap((pairing) => signIn(pairing.credential)),
              );
            const createToken = (cookie: string, payload: Record<string, unknown>) =>
              handle(postJson("/api/auth/mcp-tokens", payload, { cookie }));
            const requiredScope = (response: Response) =>
              bodyOf(response).pipe(
                Effect.flatMap(decodeScopeRequired),
                Effect.map((error) => [response.status, error.requiredScope]),
              );

            const created = yield* createToken(ownerCookie, {
              label: "CI",
              access: "auto",
              ttlDays: 7,
            });
            expect(created.status).toBe(200);
            expect(created.headers.get("cache-control")).toBe("no-store");
            const { token, client } = yield* bodyOf(created).pipe(
              Effect.flatMap(decodeCreatedToken),
            );
            expect(Redacted.value(token)).toMatch(/^cocode_pat_[\w-]+\.[\w-]+$/);
            expect(client).toEqual({
              sessionId: client.sessionId,
              label: "CI",
              credential: "personal-access-token",
              access: "auto",
              redirectHost: null,
              issuedAt: client.issuedAt,
              expiresAt: DateTime.add(client.issuedAt, { days: 7 }),
              lastUsedAt: null,
            });

            const manager = yield* cookieWith(["access:write", "orchestration:read"]);
            expect(
              yield* requiredScope(yield* createToken(manager, { label: "CI", access: "auto" })),
            ).toEqual([403, "orchestration:operate"]);
            expect((yield* createToken(manager, { label: "CI" })).status).toBe(200);

            const reader = yield* cookieWith(["orchestration:read"]);
            expect(yield* requiredScope(yield* createToken(reader, { label: "CI" }))).toEqual([
              403,
              "access:write",
            ]);
          }),
        (web) => Effect.promise(() => web.dispose()),
      );
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

const withSharedEnvironmentAuth = <A, E>(
  use: (input: {
    readonly environmentAuth: EnvironmentAuth.EnvironmentAuth["Service"];
    readonly handle: (request: Request) => Effect.Effect<Response>;
  }) => Effect.Effect<A, E>,
) =>
  Effect.gen(function* () {
    const requestContext = yield* makeRequestContext;
    const memoMap = yield* Layer.makeMemoMap;
    const environmentAuth = yield* Layer.buildWithMemoMap(
      layerEnvironmentAuth,
      memoMap,
      yield* Effect.scope,
    ).pipe(Effect.map(Context.get(EnvironmentAuth.EnvironmentAuth)));
    return yield* Effect.acquireUseRelease(
      Effect.sync(() => HttpRouter.toWebHandler(layerRoutes, { disableLogger: true, memoMap })),
      (web) =>
        use({
          environmentAuth,
          handle: (request) => Effect.promise(() => web.handler(request, requestContext)),
        }),
      (web) => Effect.promise(() => web.dispose()),
    );
  }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));

it.live(
  "[control:auth-connect-pending-exchange] answers a waiting CoCode Connect device with 403 connect_approval_pending, and a denied one with 403 connect_approval_denied",
  () =>
    withSharedEnvironmentAuth(({ environmentAuth, handle }) =>
      Effect.gen(function* () {
        const key = makeDpopKey();
        const url = "http://127.0.0.1/oauth/token";
        const iat = Math.floor((yield* DateTime.now).epochMilliseconds / 1_000);
        const pending = yield* environmentAuth.issueConnectCredential({
          proofKeyThumbprint: key.thumbprint,
          requireApproval: true,
        });
        const exchange = (credential: string) =>
          handle(
            new Request(url, {
              method: "POST",
              headers: {
                host: "127.0.0.1",
                dpop: key.sign({ method: "POST", url, token: "", iat }),
              },
              body: new URLSearchParams({
                grant_type: AuthTokenExchangeGrantType,
                subject_token: credential,
                subject_token_type: AuthEnvironmentBootstrapTokenType,
                requested_token_type: AuthAccessTokenType,
              }),
            }),
          );
        const waiting = yield* exchange(pending.credential);
        expect(waiting.status).toBe(403);
        expect(yield* bodyOf(waiting)).toMatchObject({ code: "connect_approval_pending" });

        const [request] = (yield* environmentAuth.listPairingLinks()).filter(
          (link) => link.connectDeviceRequest !== undefined,
        );
        assert.isDefined(request);
        expect(yield* environmentAuth.revokePairingLink(request.id)).toBe(true);
        const remint = yield* environmentAuth.issueConnectCredential({
          proofKeyThumbprint: key.thumbprint,
          requireApproval: true,
        });
        const denied = yield* exchange(remint.credential);
        expect(denied.status).toBe(403);
        expect(yield* bodyOf(denied)).toMatchObject({ code: "connect_approval_denied" });
      }),
    ),
);

it.live(
  "[control:auth-connect-approve-scope] approves a waiting CoCode Connect device only for a caller with access:write",
  () =>
    withSharedEnvironmentAuth(({ environmentAuth, handle }) =>
      Effect.gen(function* () {
        yield* environmentAuth.issueConnectCredential({
          proofKeyThumbprint: "waiting-device-key",
          requireApproval: true,
        });
        const [request] = (yield* environmentAuth.listPairingLinks()).filter(
          (link) => link.connectDeviceRequest !== undefined,
        );
        assert.isDefined(request);
        const signIn = (credential: string) =>
          handle(postJson("/api/auth/browser-session", { credential })).pipe(
            Effect.map((response) => response.headers.getSetCookie()[0]?.split(";", 1)[0] ?? ""),
          );
        const ownerCookie = yield* signIn(DEV_TOKEN);
        const readerCookie = yield* handle(
          postJson(
            "/api/auth/pairing-token",
            { scopes: ["orchestration:read"] },
            { cookie: ownerCookie },
          ),
        ).pipe(
          Effect.flatMap(bodyOf),
          Effect.flatMap(decodePairing),
          Effect.flatMap((pairing) => signIn(pairing.credential)),
        );
        const approve = (cookie: string) =>
          handle(
            postJson(
              "/api/auth/connect-devices/approve",
              { pairingLinkId: request.id },
              { cookie },
            ),
          );

        const refused = yield* approve(readerCookie);
        expect([
          refused.status,
          (yield* bodyOf(refused).pipe(Effect.flatMap(decodeScopeRequired))).requiredScope,
        ]).toEqual([403, "access:write"]);
        expect(yield* environmentAuth.listConnectDevices()).toEqual([]);

        const approved = yield* approve(ownerCookie);
        expect(yield* bodyOf(approved)).toEqual({ approved: true });
        expect(
          (yield* environmentAuth.listConnectDevices()).map((device) => device.proofKeyThumbprint),
        ).toEqual(["waiting-device-key"]);
      }),
    ),
);

it.live(
  "[control:int-dpop-exchange] [control:sync-fix-53062-empty] checks token-endpoint DPoP proofs without writing replay state",
  () =>
    Effect.gen(function* () {
      const random = yield* SecureRandom.SecureRandom;
      const baseSecretStore = yield* ServerSecretStore.ServerSecretStore;
      const written: Array<string> = [];
      const recordingSecretStore = ServerSecretStore.ServerSecretStore.of({
        ...baseSecretStore,
        create: (name, value) =>
          Effect.sync(() => void written.push(name)).pipe(
            Effect.andThen(baseSecretStore.create(name, value)),
          ),
      });
      const requestContext = Context.make(SecureRandom.SecureRandom, random).pipe(
        Context.add(ServerSecretStore.ServerSecretStore, recordingSecretStore),
      );
      const url = "http://127.0.0.1/oauth/token";
      const key = makeDpopKey();
      const iat = Math.floor((yield* DateTime.now).epochMilliseconds / 1_000);
      const tokenRequest = (subjectToken: string, proof: string) =>
        new Request(url, {
          method: "POST",
          headers: { host: "127.0.0.1", dpop: proof },
          body: new URLSearchParams({
            grant_type: AuthTokenExchangeGrantType,
            subject_token: subjectToken,
            subject_token_type: AuthEnvironmentBootstrapTokenType,
            requested_token_type: AuthAccessTokenType,
          }),
        });
      return yield* Effect.acquireUseRelease(
        Effect.sync(() => HttpRouter.toWebHandler(layerRoutes, { disableLogger: true })),
        (environment) =>
          Effect.promise(async () => {
            const unknownToken = await environment.handler(
              tokenRequest(
                "not-a-pairing-token",
                key.sign({ method: "POST", url, token: "", iat }),
              ),
              requestContext,
            );
            expect(unknownToken.status).toBe(401);
            expect(await unknownToken.json()).not.toHaveProperty("dpopFailureReason");

            const accepted = await environment.handler(
              tokenRequest(DEV_TOKEN, key.sign({ method: "POST", url, token: "", iat })),
              requestContext,
            );
            expect(accepted.status).toBe(200);
            const acceptedBody = (await accepted.json()) as {
              readonly access_token: string;
              readonly token_type: string;
            };
            expect(acceptedBody).toMatchObject({ token_type: "DPoP" });

            const hostRenewalRefused = await environment.handler(
              new Request(url, {
                method: "POST",
                headers: {
                  host: "127.0.0.1",
                  dpop: key.sign({ method: "POST", url, token: "", iat }),
                },
                body: new URLSearchParams({
                  grant_type: AuthTokenExchangeGrantType,
                  subject_token: acceptedBody.access_token,
                  subject_token_type: AuthAccessTokenType,
                  requested_token_type: AuthAccessTokenType,
                  account_token: "supabase-account-bearer",
                }),
              }),
              requestContext,
            );
            expect(hostRenewalRefused.status).toBe(401);

            const badProof = await environment.handler(
              tokenRequest(DEV_TOKEN, "not-a-proof"),
              requestContext,
            );
            expect(badProof.status).toBe(401);
            expect(badProof.headers.get("www-authenticate")).toBe("DPoP");
            const empty = await environment.handler(tokenRequest(DEV_TOKEN, ""), requestContext);
            expect(empty.status).toBe(401);
            expect(empty.headers.get("www-authenticate")).toBe("DPoP");
            expect(written).toEqual([]);
          }),
        (environment) => Effect.promise(() => environment.dispose()),
      );
    }).pipe(
      Effect.provide(
        ServerSecretStore.layer.pipe(
          Layer.provide(layerConfig),
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    ),
);

it.live(
  "[control:s2-auth-policy-approve-403] refuses Connect device approval with 403 when managed connect is false while keeping deny and revoke open",
  () =>
    Effect.gen(function* () {
      const connectOffPolicy: ManagedPolicyDocument = {
        schemaVersion: 1,
        organization: "Example Corp",
        limits: { connect: false },
      };
      const requestContext = yield* makeRequestContext;
      const memoMap = yield* Layer.makeMemoMap;
      const layerAuthPolicyOff = McpClients.layer.pipe(
        Layer.provideMerge(EnvironmentAuth.layer),
        Layer.provide(ManagedPolicy.layerTest(connectOffPolicy)),
        Layer.provide(SqlitePersistence.layerMemory),
        Layer.provide(ServerSecretStore.layer),
        Layer.provide(ServerEnvironment.layerIdentity),
        Layer.provide(layerConfig),
      );
      const layerRoutesPolicyOff = HttpApiBuilder.layer(AuthTestApi).pipe(
        Layer.provide(AuthHttp.layer),
        Layer.provide(AuthHttp.layerAuthenticatedAuth),
        Layer.provideMerge(layerAuthPolicyOff),
        Layer.provide(layerConfig),
        Layer.provideMerge(
          HttpPlatform.layer.pipe(
            Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
            Layer.provideMerge(Etag.layerWeak),
          ),
        ),
        Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      );
      const built = yield* Layer.buildWithMemoMap(layerAuthPolicyOff, memoMap, yield* Effect.scope);
      const environmentAuth = Context.get(built, EnvironmentAuth.EnvironmentAuth);
      const grants = Context.get(built, PairingGrantStore.PairingGrantStore);

      // Seed a waiting Connect request and a trusted Connect device in the store directly.
      const waiting = yield* grants.issueOneTimeToken({
        subject: CLOUD_CONNECT_SUBJECT,
        proofKeyThumbprint: "policy-waiting-device",
        requiresConnectApproval: true,
      });
      yield* grants.trustConnectDevice("policy-trusted-device", { deviceType: "mobile" });

      return yield* Effect.acquireUseRelease(
        Effect.sync(() =>
          HttpRouter.toWebHandler(layerRoutesPolicyOff, { disableLogger: true, memoMap }),
        ),
        (web) =>
          Effect.gen(function* () {
            const handle = (request: Request) =>
              Effect.promise(() => web.handler(request, requestContext));
            const ownerCookie = yield* handle(
              postJson("/api/auth/browser-session", { credential: DEV_TOKEN }),
            ).pipe(
              Effect.map((response) => response.headers.getSetCookie()[0]?.split(";", 1)[0] ?? ""),
            );

            // Approve returns 403 managed refusal and changes no trust row or waiting request.
            const refused = yield* handle(
              postJson(
                "/api/auth/connect-devices/approve",
                { pairingLinkId: waiting.id },
                { cookie: ownerCookie },
              ),
            );
            expect(refused.status).toBe(403);
            expect(yield* bodyOf(refused)).toMatchObject({
              message: "Example Corp's policy does not allow CoCode Connect.",
            });
            expect(
              (yield* environmentAuth.listConnectDevices()).map((d) => d.proofKeyThumbprint),
            ).toEqual(["policy-trusted-device"]);
            expect((yield* environmentAuth.listPairingLinks()).map((l) => l.id)).toContain(
              waiting.id,
            );

            // Deny (revokePairingLink) stays usable under connect: false.
            const denied = yield* handle(
              postJson(
                "/api/auth/pairing-links/revoke",
                { id: waiting.id },
                { cookie: ownerCookie },
              ),
            );
            expect(denied.status).toBe(200);
            expect(yield* bodyOf(denied)).toEqual({ revoked: true });

            // Revoke (revokeConnectDevice) stays usable under connect: false.
            const revoked = yield* handle(
              postJson(
                "/api/auth/connect-devices/revoke",
                { proofKeyThumbprint: "policy-trusted-device" },
                { cookie: ownerCookie },
              ),
            );
            expect(revoked.status).toBe(200);
            expect(yield* bodyOf(revoked)).toEqual({ revoked: true });
            expect(yield* environmentAuth.listConnectDevices()).toEqual([]);
          }),
        (web) => Effect.promise(() => web.dispose()),
      );
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.live(
  "[control:s2-auth-self-revoke-and-current] rejects DPoP self-device revoke with current_device_revoke_not_allowed while allowing revoking another device and bearer revokes",
  () =>
    withSharedEnvironmentAuth(({ environmentAuth, handle }) =>
      Effect.gen(function* () {
        const keyA = makeDpopKey();
        const keyB = makeDpopKey();
        const tokenUrl = "http://127.0.0.1/oauth/token";
        const revokeUrl = "http://127.0.0.1/api/auth/connect-devices/revoke";
        const iat = Math.floor((yield* DateTime.now).epochMilliseconds / 1_000);

        const connectWith = (key: ReturnType<typeof makeDpopKey>) =>
          Effect.gen(function* () {
            const minted = yield* environmentAuth.issueConnectCredential({
              proofKeyThumbprint: key.thumbprint,
              requireApproval: false,
            });
            const response = yield* handle(
              new Request(tokenUrl, {
                method: "POST",
                headers: {
                  host: "127.0.0.1",
                  dpop: key.sign({ method: "POST", url: tokenUrl, token: "", iat }),
                },
                body: new URLSearchParams({
                  grant_type: AuthTokenExchangeGrantType,
                  subject_token: minted.credential,
                  subject_token_type: AuthEnvironmentBootstrapTokenType,
                  requested_token_type: AuthAccessTokenType,
                }),
              }),
            );
            expect(response.status).toBe(200);
            const body = (yield* bodyOf(response)) as { readonly access_token: string };
            return body.access_token;
          });

        const tokenA = yield* connectWith(keyA);
        const direct = yield* handle(
          postJson(
            "/api/auth/pairing-token",
            { bindToSessionKey: true },
            {
              host: "127.0.0.1",
              authorization: `DPoP ${tokenA}`,
              dpop: keyA.sign({
                method: "POST",
                url: "http://127.0.0.1/api/auth/pairing-token",
                token: tokenA,
                iat,
              }),
            },
          ),
        );
        expect(direct.status).toBe(200);
        const grant = yield* decodePairing(yield* bodyOf(direct));
        const wrongKey = yield* environmentAuth
          .exchangeBootstrapCredentialForAccessToken(
            grant.credential,
            undefined,
            { deviceType: "mobile" },
            { proofKeyThumbprint: keyB.thumbprint },
          )
          .pipe(Effect.flip);
        expect(wrongKey._tag).toBe("ServerAuthInvalidCredentialError");
        yield* connectWith(keyB);

        const dpopRevoke = (
          callerKey: ReturnType<typeof makeDpopKey>,
          accessToken: string,
          targetThumbprint: string,
        ) =>
          handle(
            postJson(
              "/api/auth/connect-devices/revoke",
              { proofKeyThumbprint: targetThumbprint },
              {
                host: "127.0.0.1",
                authorization: `DPoP ${accessToken}`,
                dpop: callerKey.sign({
                  method: "POST",
                  url: revokeUrl,
                  token: accessToken,
                  iat,
                }),
              },
            ),
          );
        // DPoP caller targeting its own device key is rejected with current_device_revoke_not_allowed.
        const selfRevoke = yield* dpopRevoke(keyA, tokenA, keyA.thumbprint);
        expect(selfRevoke.status).toBe(403);
        expect(yield* bodyOf(selfRevoke)).toMatchObject({
          code: "operation_forbidden",
          reason: "current_device_revoke_not_allowed",
        });
        expect(
          (yield* environmentAuth.listConnectDevices()).map((d) => d.proofKeyThumbprint),
        ).toContain(keyA.thumbprint);

        // DPoP caller targeting a DIFFERENT device key succeeds.
        const otherRevoke = yield* dpopRevoke(keyA, tokenA, keyB.thumbprint);
        expect(otherRevoke.status).toBe(200);
        expect(yield* bodyOf(otherRevoke)).toEqual({ revoked: true });
        expect(
          (yield* environmentAuth.listConnectDevices()).map((d) => d.proofKeyThumbprint),
        ).toEqual([keyA.thumbprint]);

        // Normal bearer session (no proof key thumbprint) can revoke keyA.
        const bearerSession = yield* environmentAuth.issueSession({ label: "CLI" });
        const bearerRevoke = yield* handle(
          postJson(
            "/api/auth/connect-devices/revoke",
            { proofKeyThumbprint: keyA.thumbprint },
            { authorization: `Bearer ${bearerSession.token}` },
          ),
        );
        expect(bearerRevoke.status).toBe(200);
        expect(yield* bodyOf(bearerRevoke)).toEqual({ revoked: true });
        expect(yield* environmentAuth.listConnectDevices()).toEqual([]);
      }),
    ),
);

it.effect("[control:sync-fix-52157] records the session endpoint on the request span", () =>
  Effect.gen(function* () {
    const spans: Tracer.Span[] = [];
    const tracer = Tracer.make({
      span(options) {
        const span = new Tracer.NativeSpan(options);
        spans.push(span);
        return span;
      },
    });
    const route = yield* HttpRouter.toHttpEffect(layerRoutes);
    const response = yield* route.pipe(
      Effect.provideService(
        HttpServerRequest.HttpServerRequest,
        HttpServerRequest.fromWeb(new Request("http://127.0.0.1/api/auth/session")),
      ),
      Effect.provide(yield* makeRequestContext),
      Effect.withTracer(tracer),
    );
    expect(response.status).toBe(200);
    expect(
      spans
        .find((span) => span.name === "environment.auth.session")
        ?.attributes.get("environment.endpoint"),
    ).toBe("session");
  }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect(
  "[control:sync-fix-52178] logs request failures and leaves client disconnects quiet",
  () =>
    Effect.gen(function* () {
      const messages: unknown[] = [];
      const check = (exit: Effect.Effect<never, string>) =>
        AuthHttp.annotateEnvironmentRequest("session").pipe(
          Effect.andThen(exit),
          Effect.scoped,
          Effect.exit,
          Effect.provideService(
            HttpServerRequest.HttpServerRequest,
            HttpServerRequest.fromWeb(new Request("http://127.0.0.1/api/auth/session")),
          ),
          Effect.provide(Logger.layer([Logger.make(({ message }) => messages.push(message))])),
        );
      yield* check(Effect.interrupt);
      expect(messages).toEqual([]);
      yield* check(Effect.fail("failed"));
      expect(messages).toEqual([
        ["environment api request failed", expect.objectContaining({ endpoint: "session" })],
      ]);
    }),
);

it.effect(
  "[control:sync-fix-49759-15] reports expired and revoked sessions on 401 without revealing unverified tokens",
  () =>
    Effect.gen(function* () {
      const services = yield* Layer.build(
        HttpRouter.serve(layerRoutes, { disableListenLog: true, disableLogger: true }).pipe(
          Layer.provideMerge(layerEnvironmentAuth),
          Layer.provide(ServerSecretStore.layer.pipe(Layer.provide(layerConfig))),
          Layer.provideMerge(NodeHttpServer.layerTest),
        ),
      );
      const serverAuth = Context.get(services, EnvironmentAuth.EnvironmentAuth);
      const client = Context.get(services, HttpClient.HttpClient);

      const expired = yield* serverAuth.issueSession();
      const revoked = yield* serverAuth.issueSession();
      yield* serverAuth.revokeSession(revoked.sessionId);

      const ticket = (authorization: string) =>
        client
          .execute(
            HttpClientRequest.post("/api/auth/websocket-ticket/rpc").pipe(
              HttpClientRequest.setHeader("authorization", authorization),
            ),
          )
          .pipe(
            Effect.flatMap((response) =>
              response.json.pipe(Effect.map((body) => ({ status: response.status, body }))),
            ),
          );

      const revokedReply = yield* ticket(`Bearer ${revoked.token}`);
      expect(revokedReply.status).toBe(401);
      expect(revokedReply.body).toMatchObject({
        code: "auth_invalid",
        reason: "invalid_credential",
        credentialFailureReason: "session_revoked",
      });

      yield* TestClock.adjust("31 days");
      const expiredReply = yield* ticket(`Bearer ${expired.token}`);
      expect(expiredReply.status).toBe(401);
      expect(expiredReply.body).toMatchObject({
        code: "auth_invalid",
        reason: "invalid_credential",
        credentialFailureReason: "session_expired",
      });

      const forgedReply = yield* ticket("Bearer forged.token");
      expect(forgedReply.status).toBe(401);
      expect(forgedReply.body).toMatchObject({
        code: "auth_invalid",
        reason: "invalid_credential",
      });
      expect(forgedReply.body).not.toHaveProperty("credentialFailureReason");
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);
