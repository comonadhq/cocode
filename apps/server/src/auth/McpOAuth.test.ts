import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { requirePresent } from "@cocode/shared/testing/requirePresent";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  AuthMcpApprovalDetails,
  AuthMcpAuthorizationRequest,
  AuthStandardClientScopes,
  type AuthCreatePairingCredentialInput,
  MCP_PEER_LINK_SOFTWARE_ID,
} from "@cocode/contracts/auth";
import { EnvironmentId, ThreadId } from "@cocode/contracts/baseSchemas";
import { EnvironmentHttpApi } from "@cocode/contracts/environmentHttp";
import type { ManagedPolicySummary } from "@cocode/contracts/managedPolicy";
import { expect, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Etag from "effect/http/Etag";
import * as HttpPlatform from "effect/http/HttpPlatform";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ServerHttp from "../http.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as EnvironmentAuth from "./EnvironmentAuth.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as McpClients from "./McpClients.ts";
import * as McpOAuth from "./McpOAuth.ts";
import * as McpOAuthHttp from "./mcpOAuthHttp.ts";
import * as ServerSecretStore from "./ServerSecretStore.ts";
import * as SessionStore from "./SessionStore.ts";
import * as AuthHttp from "./http.ts";
import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";

class AuthTestApi extends HttpApi.make("environment")
  .add(EnvironmentHttpApi.groups.auth)
  .add(EnvironmentHttpApi.groups.mcpOAuth) {}

const layerConfig = ServerConfig.layerTest(process.cwd(), { prefix: "cocode-mcp-oauth-test-" });
const layerAuth = McpClients.layer.pipe(
  Layer.provideMerge(EnvironmentAuth.layer),
  Layer.provide(ManagedPolicy.layerTest()),
  Layer.provide(Sqlite.layerMemory),
  Layer.provideMerge(ServerSecretStore.layer),
  Layer.provideMerge(ServerEnvironment.layerIdentity),
  Layer.provide(layerConfig),
);
interface RouteServices {
  readonly settings: ServerSettings.ServerSettingsService["Service"];
  readonly auth: EnvironmentAuth.EnvironmentAuth["Service"];
  readonly clients: McpClients.McpClients["Service"];
}

const notLinked: McpOAuthHttp.McpOAuthCloudLinkState = {
  linked: false,
};
const decodeAuthorizationRequest = Schema.decodeEffect(AuthMcpAuthorizationRequest);

const makeLayerRoutes = (
  capture: (services: RouteServices) => void,
  linkState: McpOAuthHttp.McpOAuthCloudLinkState,
  policy?: ManagedPolicySummary,
) =>
  Layer.mergeAll(
    Layer.effectDiscard(
      Effect.gen(function* () {
        const auth = yield* EnvironmentAuth.EnvironmentAuth;
        const clients = yield* McpClients.McpClients;
        const settings = yield* ServerSettings.ServerSettingsService;
        capture({ auth, clients, settings });
      }),
    ),
    HttpApiBuilder.layer(AuthTestApi).pipe(
      Layer.provide(AuthHttp.layer),
      Layer.provide(
        McpOAuthHttp.layerWithLinkState(() => Effect.succeed(linkState)).pipe(
          Layer.provide(McpOAuth.layer),
        ),
      ),
      Layer.provide(AuthHttp.layerAuthenticatedAuth),
      Layer.provide(ServerHttp.layerApiBodyLimit),
    ),
  ).pipe(
    Layer.provide(ServerSettings.layerTest({}, policy)),
    Layer.provideMerge(layerAuth),
    Layer.provide(layerConfig),
    Layer.provideMerge(
      HttpPlatform.layer.pipe(
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        Layer.provideMerge(Etag.layerWeak),
      ),
    ),
  );

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const ORIGIN = "https://box.example.ts.net";
const REDIRECT = "http://localhost/callback";
const verifier = "a".repeat(43) + "-verifier-for-tests";
const challenge = "DeB41nTVkPwpbbYecrnqtVq7VXLezustdHAK4SWt13c";

const at = (path: string, init?: RequestInit) =>
  new Request(`http://127.0.0.1${path}`, {
    ...init,
    headers: { host: "box.example.ts.net", "x-forwarded-proto": "https", ...init?.headers },
  });
const form = (body: Record<string, string>) => ({
  method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams(body).toString(),
});

type Handler = (request: Request) => Effect.Effect<Response>;

const withRoutes = <A, E>(
  use: (
    handler: Handler,
    auth: EnvironmentAuth.EnvironmentAuth["Service"],
    clients: McpClients.McpClients["Service"],
    settings: ServerSettings.ServerSettingsService["Service"],
  ) => Effect.Effect<A, E>,
  linkState: McpOAuthHttp.McpOAuthCloudLinkState = notLinked,
  policy?: ManagedPolicySummary,
) =>
  Effect.gen(function* () {
    const clock = yield* Clock.Clock;
    let routeServices = Option.none<RouteServices>();
    const layerRoutes = makeLayerRoutes(
      (services) => {
        routeServices = Option.some(services);
      },
      linkState,
      policy,
    ).pipe(Layer.provideMerge(Layer.succeed(Clock.Clock, clock)));
    return yield* Effect.acquireUseRelease(
      Effect.sync(() => HttpRouter.toWebHandler(layerRoutes, { disableLogger: true })),
      (web) =>
        Effect.gen(function* () {
          const handler: Handler = (request) => Effect.promise(() => web.handler(request));
          yield* handler(at("/.well-known/oauth-authorization-server"));
          return yield* Option.match(routeServices, {
            onNone: () => Effect.die("The routes started without their auth services."),
            onSome: (services) => use(handler, services.auth, services.clients, services.settings),
          });
        }),
      (web) => Effect.promise(() => web.dispose()),
    );
  });

const json = <A>(response: Response) => Effect.promise(() => response.json() as Promise<A>);

const postJson = (path: string, body: unknown, cookie?: string) =>
  at(path, {
    method: "POST",
    headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) },
    body: encodeJson(body),
  });

const decide = (
  handler: Handler,
  authorization: Record<string, string>,
  decision: Record<string, string>,
  cookie?: string,
) =>
  handler(postJson("/oauth/mcp/decision", { authorization, decision }, cookie)).pipe(
    Effect.flatMap((response) =>
      json<{ redirectTo?: string; message?: string }>(response).pipe(
        Effect.map((payload) => ({ status: response.status, ...payload })),
      ),
    ),
  );

const register = (handler: Handler, redirect = REDIRECT) =>
  handler(
    at("/oauth/mcp/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: encodeJson({
        client_name: "Claude Code",
        redirect_uris: [redirect],
        grant_types: ["authorization_code", "refresh_token"],
        token_endpoint_auth_method: "none",
      }),
    }),
  );

const registeredClientId = (handler: Handler) =>
  register(handler).pipe(
    Effect.flatMap((response) => json<{ client_id: string }>(response)),
    Effect.map((body) => body.client_id),
  );

const authorizeParams = (clientId: string, redirect = "http://localhost:51234/callback") => ({
  response_type: "code",
  client_id: clientId,
  redirect_uri: redirect,
  code_challenge: challenge,
  code_challenge_method: "S256",
  state: "state-1",
  resource: `${ORIGIN}/mcp`,
});

it.live("derives discovery metadata from the origin the client reached", () =>
  withRoutes((handler) =>
    Effect.gen(function* () {
      const resource = yield* handler(at("/.well-known/oauth-protected-resource/mcp"));
      expect(yield* json<unknown>(resource)).toMatchObject({
        resource: `${ORIGIN}/mcp`,
        authorization_servers: [ORIGIN],
      });
      const server = yield* json<unknown>(
        yield* handler(at("/.well-known/oauth-authorization-server")),
      );
      expect(server).toMatchObject({
        issuer: ORIGIN,
        authorization_endpoint: `${ORIGIN}/oauth/mcp/authorize`,
        token_endpoint: `${ORIGIN}/oauth/mcp/token`,
        registration_endpoint: `${ORIGIN}/oauth/mcp/register`,
        revocation_endpoint: `${ORIGIN}/oauth/mcp/revoke`,
        code_challenge_methods_supported: ["S256"],
      });
    }),
  ),
);

it.effect("answers 413 to a body over the API limit", () =>
  withRoutes((handler) =>
    Effect.gen(function* () {
      const body = "x".repeat(ServerHttp.API_MAX_BODY_BYTES + 1);
      for (const [path, contentType] of [
        ["/api/auth/browser-session", "application/json"],
        ["/oauth/token", "application/x-www-form-urlencoded"],
        ["/oauth/mcp/register", "application/json"],
      ]) {
        const init = { method: "POST", headers: { "content-type": contentType! } };
        expect((yield* handler(at(path!, { ...init, body }))).status, path).toBe(413);
        // A chunked body declares no length, so the reader itself has to stop.
        const chunked = new Blob([body]).stream();
        const streamed = at(path!, { ...init, body: chunked, duplex: "half" } as RequestInit);
        expect((yield* handler(streamed)).status, `${path} chunked`).toBe(413);
      }
    }),
  ),
);

it.live(
  "[control:sync-fix-53062-resource] registers loopback and https clients and never redirects for an unverified client",
  () =>
    withRoutes((handler) =>
      Effect.gen(function* () {
        for (const refused of [
          "http://bot.example/callback",
          "https://user:pass@bot.example/callback",
          "https://bot.example/callback#",
          "http://localhost/callback#",
          "javascript:alert(1)",
        ]) {
          const response = yield* register(handler, refused);
          expect(response.status).toBe(400);
          expect(yield* json<unknown>(response)).toMatchObject({ error: "invalid_redirect_uri" });
        }

        for (const malformed of [
          { client_name: 42, redirect_uris: [REDIRECT] },
          { redirect_uris: REDIRECT },
        ]) {
          const response = yield* handler(postJson("/oauth/mcp/register", malformed));
          expect(response.status).toBe(400);
          expect(response.headers.get("content-type")).toMatch(/^application\/json/);
          expect(yield* json<{ error: string }>(response)).toMatchObject({
            error: "invalid_client_metadata",
            error_description: "The client registration metadata is invalid.",
          });
        }

        const registered = yield* register(handler);
        expect(registered.status).toBe(201);
        const { client_id: clientId } = (yield* json<unknown>(registered)) as { client_id: string };

        const forged = yield* handler(
          at(
            `/oauth/mcp/authorize?${new URLSearchParams(authorizeParams(`${clientId.split(".")[0]}.forged`))}`,
          ),
        );
        expect(forged.status).toBe(400);
        expect(forged.headers.get("location")).toBeNull();

        const unregistered = yield* handler(
          at(
            `/oauth/mcp/authorize?${new URLSearchParams(
              authorizeParams(clientId, "http://localhost:51234/elsewhere"),
            )}`,
          ),
        );
        expect(unregistered.status).toBe(400);
        expect(unregistered.headers.get("location")).toBeNull();

        for (const resource of [
          `${ORIGIN}/mcp#section`,
          `${ORIGIN}/mcp#`,
          `${ORIGIN}/mcp?`,
          `${ORIGIN}/mcp?a=1`,
          "https://name@box.example.ts.net/mcp",
        ]) {
          const wrongTarget = yield* handler(
            at(
              `/oauth/mcp/authorize?${new URLSearchParams({ ...authorizeParams(clientId), resource })}`,
            ),
          );
          expect(wrongTarget.status).toBe(302);
          const location = new URL(requirePresent(wrongTarget.headers.get("location")), ORIGIN);
          expect(location.searchParams.get("error"), resource).toBe("invalid_target");
        }

        const query = new URLSearchParams(authorizeParams(clientId)).toString();
        const handoff = yield* handler(at(`/oauth/mcp/authorize?${query}`));
        expect(handoff.status).toBe(302);
        expect(handoff.headers.get("location")).toBe(`/connect-agent?${query}`);
        const details = yield* handler(
          postJson("/oauth/mcp/approval", authorizeParams(clientId)),
        ).pipe(Effect.flatMap(json<Record<string, unknown>>));
        expect(details).toEqual({
          clientName: "Claude Code",
          clientId,
          redirectHost: "localhost:51234",
          environmentHost: "box.example.ts.net",
          grantDays: 90,
        });

        const forgedDetails = yield* handler(
          postJson("/oauth/mcp/approval", authorizeParams(`${clientId.split(".")[0]}.forged`)),
        );
        expect(forgedDetails.status).toBe(400);
        expect(yield* json<Record<string, unknown>>(forgedDetails)).not.toHaveProperty(
          "redirectTo",
        );
      }),
    ),
);

it.effect(
  "[control:sync-fix-53062-links] shows a peer link lifetime only while links are enabled",
  () =>
    Effect.gen(function* () {
      yield* withRoutes((handler) =>
        Effect.gen(function* () {
          const clientId = yield* handler(
            at("/oauth/mcp/register", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: encodeJson({
                client_name: "Studio Mac",
                redirect_uris: [REDIRECT],
                software_id: MCP_PEER_LINK_SOFTWARE_ID,
              }),
            }),
          ).pipe(
            Effect.flatMap(json<{ client_id: string }>),
            Effect.map((body) => body.client_id),
          );
          const details = yield* handler(
            postJson("/oauth/mcp/approval", authorizeParams(clientId)),
          ).pipe(Effect.flatMap(json<Record<string, unknown>>));
          expect(details).toEqual({
            clientName: "Studio Mac",
            clientId,
            redirectHost: "localhost:51234",
            environmentHost: "box.example.ts.net",
            grantDays: 30,
          });
        }),
      );
      yield* withRoutes(
        (handler) =>
          Effect.gen(function* () {
            const disabled = yield* handler(
              at("/oauth/mcp/register", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: encodeJson({
                  client_name: "Studio Mac",
                  redirect_uris: [REDIRECT],
                  software_id: MCP_PEER_LINK_SOFTWARE_ID,
                }),
              }),
            );
            expect(disabled.status).toBe(400);
          }),
        notLinked,
        {
          organization: "Example Corp",
          lockedSettings: [],
          limits: { linkedEnvironments: false },
        },
      );
    }),
);

it.live(
  "registers the refresh grant for agents and only the code grant older environments read for peer links",
  () =>
    withRoutes((handler) =>
      Effect.gen(function* () {
        const grantTypes = (softwareId: Option.Option<string>) =>
          handler(
            postJson("/oauth/mcp/register", {
              client_name: "Studio Mac",
              redirect_uris: [REDIRECT],
              ...Option.match(softwareId, {
                onNone: () => ({}),
                onSome: (software_id) => ({ software_id }),
              }),
            }),
          ).pipe(
            Effect.flatMap(json<{ grant_types: unknown }>),
            Effect.map((body) => body.grant_types),
          );
        expect(yield* grantTypes(Option.none())).toEqual(["authorization_code", "refresh_token"]);
        expect(yield* grantTypes(Option.some(MCP_PEER_LINK_SOFTWARE_ID))).toEqual([
          "authorization_code",
        ]);
      }),
    ),
);

it.effect("signs in with a pairing code and issues a token only /mcp accepts", () =>
  withRoutes((handler, auth, clients) =>
    Effect.gen(function* () {
      const clientId = yield* registeredClientId(handler);
      const pairing = yield* auth.issuePairingCredential();
      const params = authorizeParams(clientId);

      const wrongCode = yield* decide(handler, params, {
        _tag: "pairing-code",
        access: "auto",
        code: "nope",
      });
      expect(wrongCode.status).toBe(400);
      expect(wrongCode.message).toContain("unknown, expired, or already used");

      const approved = yield* decide(handler, params, {
        _tag: "pairing-code",
        access: "auto",
        code: pairing.credential,
      });
      expect(approved.status).toBe(200);
      const callback = new URL(approved.redirectTo!);
      expect(callback.origin).toBe("http://localhost:51234");
      expect(callback.searchParams.get("state")).toBe("state-1");
      expect(callback.searchParams.get("iss")).toBe(ORIGIN);
      const code = callback.searchParams.get("code")!;

      const exchange = (codeVerifier: string) =>
        handler(
          at(
            "/oauth/mcp/token",
            form({
              grant_type: "authorization_code",
              code,
              redirect_uri: params.redirect_uri,
              client_id: clientId,
              code_verifier: codeVerifier,
              resource: `${ORIGIN}/mcp`,
            }),
          ),
        );
      const tokenResponse = yield* exchange(verifier);
      expect(tokenResponse.status).toBe(200);
      const token = (yield* json<unknown>(tokenResponse)) as {
        access_token: string;
        scope: string;
      };
      expect(token.scope).toBe("orchestration:read orchestration:operate");

      expect((yield* exchange(verifier)).status).toBe(400);

      for (const scheme of ["Bearer", "bearer", "bEaReR"]) {
        const client = yield* clients.authenticate(
          HttpServerRequest.fromWeb(
            at("/mcp", { headers: { authorization: `${scheme} ${token.access_token}` } }),
          ),
        );
        expect(client).toMatchObject({ label: "Claude Code", access: "auto" });
      }

      const session = yield* handler(
        at("/api/auth/session", { headers: { authorization: `Bearer ${token.access_token}` } }),
      );
      expect(yield* json<unknown>(session)).toMatchObject({ authenticated: false });
      const ticket = yield* handler(
        at("/api/auth/websocket-ticket", {
          method: "POST",
          headers: { authorization: `Bearer ${token.access_token}` },
        }),
      );
      expect(ticket.status).toBe(401);

      // Revocation ends only an MCP client's own session; any other token is answered alike and kept.
      const owner = yield* auth.exchangeBootstrapCredentialForAccessToken(
        (yield* auth.issuePairingCredential()).credential,
        undefined,
        { deviceType: "desktop" },
      );
      const bearer = (token: string) =>
        HttpServerRequest.fromWeb(at("/api", { headers: { authorization: `Bearer ${token}` } }));
      for (const other of ["not-a-token", owner.access_token]) {
        expect((yield* handler(at("/oauth/mcp/revoke", form({ token: other })))).status).toBe(200);
      }
      yield* auth.authenticateHttpRequest(bearer(owner.access_token));
      const revoked = yield* handler(at("/oauth/mcp/revoke", form({ token: token.access_token })));
      expect(revoked.status).toBe(200);
      yield* clients.authenticate(bearer(token.access_token)).pipe(Effect.flip);

      // Revoking a refresh token also ends the underlying MCP grant and its access tokens.
      const secondPairing = yield* auth.issuePairingCredential();
      const secondApproved = yield* decide(handler, params, {
        _tag: "pairing-code",
        access: "auto",
        code: secondPairing.credential,
      });
      const secondCode = new URL(secondApproved.redirectTo!).searchParams.get("code")!;
      const secondToken = (yield* json<unknown>(
        yield* handler(
          at(
            "/oauth/mcp/token",
            form({
              grant_type: "authorization_code",
              code: secondCode,
              redirect_uri: params.redirect_uri,
              client_id: clientId,
              code_verifier: verifier,
              resource: `${ORIGIN}/mcp`,
            }),
          ),
        ),
      )) as { access_token: string; refresh_token: string };
      expect(secondToken.refresh_token).toMatch(/^cocode_rt_/);
      expect(
        (yield* handler(at("/oauth/mcp/revoke", form({ token: secondToken.refresh_token }))))
          .status,
      ).toBe(200);
      yield* clients.authenticate(bearer(secondToken.access_token)).pipe(Effect.flip);
      const refreshedAfterRevoke = yield* handler(
        at(
          "/oauth/mcp/token",
          form({
            grant_type: "refresh_token",
            refresh_token: secondToken.refresh_token,
            client_id: clientId,
          }),
        ),
      );
      expect(refreshedAfterRevoke.status).toBe(400);
    }),
  ),
);

it.effect("accepts six redirect URIs in a signed OAuth registration", () =>
  withRoutes((handler, auth) =>
    Effect.gen(function* () {
      const callback = "https://oauth.example.test/callback";
      const redirectUris = Array.from({ length: 6 }, (_, index) => `${callback}/${index + 1}`);
      const registered = yield* handler(
        postJson("/oauth/mcp/register", {
          client_name: "Gemini Spark",
          redirect_uris: redirectUris,
        }),
      );
      expect(registered.status).toBe(201);
      const { client_id: clientId, redirect_uris: registeredUris } = yield* json<{
        client_id: string;
        redirect_uris: string[];
      }>(registered);
      expect(registeredUris).toEqual(redirectUris);

      const params = authorizeParams(clientId, `${callback}/6`);
      const refused = yield* handler(
        at(
          `/oauth/mcp/authorize?${new URLSearchParams({ ...params, redirect_uri: `${callback}/7` })}`,
        ),
      );
      expect(refused.status).toBe(400);
      expect(refused.headers.get("location")).toBeNull();

      const pairing = yield* auth.issuePairingCredential();
      const approved = yield* decide(handler, params, {
        _tag: "pairing-code",
        access: "read-only",
        code: pairing.credential,
      });
      expect(approved.status).toBe(200);
      const redirect = new URL(requirePresent(approved.redirectTo));
      expect(`${redirect.origin}${redirect.pathname}`).toBe(params.redirect_uri);
      expect(redirect.searchParams.get("state")).toBe(params.state);
      expect(redirect.searchParams.get("code")).toEqual(expect.any(String));
    }),
  ),
);

it.live(
  "[control:int-mcp-callback-registry] bounds additional registered redirect URIs by count and signed size",
  () =>
    withRoutes((handler) =>
      Effect.gen(function* () {
        const responses = yield* Effect.forEach(
          [
            Array.from(
              { length: 11 },
              (_, index) => `https://oauth.example.test/callback/${index}`,
            ),
            Array.from({ length: 6 }, (_, index) => `https://a.test/${index}/${"界".repeat(490)}`),
          ],
          (redirectUris) =>
            handler(postJson("/oauth/mcp/register", { redirect_uris: redirectUris })),
        );
        for (const response of responses) {
          expect(response.status).toBe(400);
          expect(yield* json<unknown>(response)).toMatchObject({ error: "invalid_redirect_uri" });
        }
      }),
    ),
);

it.live("refreshes a grant only for the client and resource it was issued to", () =>
  withRoutes((handler, auth, clients) =>
    Effect.gen(function* () {
      const clientId = yield* registeredClientId(handler);
      const otherClientId = yield* register(handler, "http://localhost/other").pipe(
        Effect.flatMap((response) => json<{ client_id: string }>(response)),
        Effect.map((body) => body.client_id),
      );
      const params = authorizeParams(clientId);
      const pairing = yield* auth.issuePairingCredential();
      const approved = yield* decide(handler, params, {
        _tag: "pairing-code",
        access: "auto",
        code: pairing.credential,
      });
      const code = new URL(approved.redirectTo ?? "").searchParams.get("code") ?? "";
      const issued = yield* handler(
        at(
          "/oauth/mcp/token",
          form({
            grant_type: "authorization_code",
            code,
            redirect_uri: params.redirect_uri,
            client_id: clientId,
            code_verifier: verifier,
          }),
        ),
      ).pipe(Effect.flatMap(json<{ refresh_token: string; expires_in: number }>));
      expect(issued.expires_in).toBe(3600);
      const refresh = (body: Record<string, string>) =>
        handler(
          at(
            "/oauth/mcp/token",
            form({ grant_type: "refresh_token", refresh_token: issued.refresh_token, ...body }),
          ),
        );

      for (const refused of [
        { client_id: otherClientId },
        { client_id: clientId, resource: "https://elsewhere.example/mcp" },
      ]) {
        const response = yield* refresh(refused);
        expect(response.status).toBe(400);
        expect(yield* json<unknown>(response)).toMatchObject({ error: "invalid_grant" });
      }

      const refreshed = yield* refresh({ client_id: clientId, resource: `${ORIGIN}/mcp` });
      expect(refreshed.status).toBe(200);
      const body = yield* json<{ access_token: string; refresh_token: string }>(refreshed);
      expect(body).toEqual({
        access_token: expect.any(String),
        refresh_token: expect.any(String),
        token_type: "Bearer",
        expires_in: 3600,
        scope: "orchestration:read orchestration:operate",
      });
      expect(body.refresh_token).toMatch(/^cocode_rt_/);
      expect(body.refresh_token).not.toBe(issued.refresh_token);
      const client = yield* clients.authenticate(
        HttpServerRequest.fromWeb(
          at("/mcp", { headers: { authorization: `Bearer ${body.access_token}` } }),
        ),
      );
      expect(client).toMatchObject({ label: "Claude Code", access: "auto" });
    }),
  ),
);

const layerSlowSigning = Layer.effect(
  SessionStore.SessionStore,
  Effect.gen(function* () {
    const sessions = yield* SessionStore.SessionStore;
    const slow = <A, E>(sign: Effect.Effect<A, E>) =>
      TestClock.adjust("1 second").pipe(
        Effect.andThen(sign),
        Effect.tap(() => TestClock.adjust("1 second")),
      );
    return SessionStore.SessionStore.of({
      ...sessions,
      issue: (input) => slow(sessions.issue(input)),
      reissueToken: (input) => slow(sessions.reissueToken(input)),
    });
  }),
);

const layerOAuthWithSlowSigning = McpOAuth.layer.pipe(
  Layer.provideMerge(McpClients.layer.pipe(Layer.provide(layerSlowSigning))),
  Layer.provide(ServerSettings.layerTest()),
  Layer.provideMerge(EnvironmentAuth.layer),
  Layer.provide(ManagedPolicy.layerTest()),
  Layer.provide(Sqlite.layerMemory),
  Layer.provide(ServerSecretStore.layer),
  Layer.provide(ServerEnvironment.layerIdentity),
  Layer.provide(layerConfig),
  Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

it.effect("counts expires_in from the instant the access token was signed", () =>
  Effect.gen(function* () {
    const oauth = yield* McpOAuth.McpOAuth;
    const auth = yield* EnvironmentAuth.EnvironmentAuth;
    const request = HttpServerRequest.fromWeb(at("/oauth/mcp/token"));
    const urls = { issuer: ORIGIN, resource: `${ORIGIN}/mcp` };
    const client = yield* oauth.register({ client_name: "Claude Code", redirect_uris: [REDIRECT] });
    const authorization = yield* oauth.validateAuthorization({
      urls,
      request: {
        response_type: "code",
        client_id: client.clientId,
        redirect_uri: REDIRECT,
        code_challenge: challenge,
        code_challenge_method: "S256",
      },
    });
    const pairing = yield* auth.issuePairingCredential();
    const approved = yield* oauth.approve({
      request,
      authorization,
      decision: { _tag: "pairing-code", access: "auto", code: pairing.credential },
    });
    const code = new URL(approved).searchParams.get("code") ?? "";

    const issued = yield* oauth.exchangeCode({
      request,
      urls,
      token: {
        grant_type: "authorization_code",
        code: Redacted.make(code),
        redirect_uri: REDIRECT,
        client_id: client.clientId,
        code_verifier: Redacted.make(verifier),
      },
    });
    const refreshed = yield* oauth.exchangeCode({
      request,
      urls,
      token: {
        grant_type: "refresh_token",
        refresh_token: Option.getOrThrow(Option.fromUndefinedOr(issued.refresh_token)),
        client_id: client.clientId,
      },
    });

    expect([issued.expires_in, refreshed.expires_in]).toEqual([3600, 3600]);
  }).pipe(Effect.provide(layerOAuthWithSlowSigning)),
);

it.live("signs in a hosted agent with an https callback that asked for a client secret", () =>
  withRoutes((handler, auth, clients) =>
    Effect.gen(function* () {
      const callbackUrl = "https://bot.example/oauth/callback";
      const registered = yield* handler(
        at("/oauth/mcp/register", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: encodeJson({
            client_name: "Hosted bot",
            redirect_uris: [callbackUrl],
            token_endpoint_auth_method: "client_secret_post",
          }),
        }),
      );
      expect(registered.status).toBe(201);
      const client = (yield* json<unknown>(registered)) as {
        client_id: string;
        token_endpoint_auth_method: string;
      };
      expect(client.token_endpoint_auth_method).toBe("none");

      const params = authorizeParams(client.client_id, callbackUrl);
      const details = yield* handler(postJson("/oauth/mcp/approval", params)).pipe(
        Effect.flatMap(json<Record<string, unknown>>),
      );
      expect(details).toMatchObject({ clientName: "Hosted bot", redirectHost: "bot.example" });

      const pairing = yield* auth.issuePairingCredential();
      const approved = yield* decide(handler, params, {
        _tag: "pairing-code",
        access: "approval-required",
        code: pairing.credential,
      });
      const callback = new URL(approved.redirectTo!);
      expect(`${callback.origin}${callback.pathname}`).toBe(callbackUrl);

      const tokenResponse = yield* handler(
        at(
          "/oauth/mcp/token",
          form({
            grant_type: "authorization_code",
            code: callback.searchParams.get("code")!,
            redirect_uri: callbackUrl,
            client_id: client.client_id,
            client_secret: "unused",
            code_verifier: verifier,
          }),
        ),
      );
      expect(tokenResponse.status).toBe(200);
      const token = (yield* json<unknown>(tokenResponse)) as { access_token: string };
      const signedIn = yield* clients.authenticate(
        HttpServerRequest.fromWeb(
          at("/mcp", { headers: { authorization: `Bearer ${token.access_token}` } }),
        ),
      );
      expect(signedIn).toMatchObject({ label: "Hosted bot", access: "approval-required" });
      expect(yield* clients.list).toMatchObject([
        {
          label: "Hosted bot",
          credential: "oauth",
          access: "approval-required",
          redirectHost: "bot.example",
        },
      ]);
    }),
  ),
);

it.effect("issues no session for a sign-in approved before all other sessions were revoked", () =>
  withRoutes((handler, auth) =>
    Effect.gen(function* () {
      const clientId = yield* registeredClientId(handler);
      const params = authorizeParams(clientId);
      const approved = yield* decide(handler, params, {
        _tag: "pairing-code",
        access: "approval-required",
        code: (yield* auth.issuePairingCredential()).credential,
      });
      const code = new URL(approved.redirectTo!).searchParams.get("code")!;
      const owner = yield* auth.issueSession();
      yield* auth.revokeOtherClientSessions(owner.sessionId);

      const response = yield* handler(
        at(
          "/oauth/mcp/token",
          form({
            grant_type: "authorization_code",
            code,
            redirect_uri: params.redirect_uri,
            client_id: clientId,
            code_verifier: verifier,
          }),
        ),
      );
      expect(response.status).toBe(400);
      expect(yield* json<unknown>(response)).toEqual({
        error: "invalid_grant",
        error_description: "The authorization code is invalid or expired.",
      });
      expect((yield* auth.listSessions()).map((session) => session.sessionId)).toEqual([
        owner.sessionId,
      ]);
    }),
  ),
);

it.effect("rejects a wrong PKCE verifier and spends the code", () =>
  withRoutes((handler, auth) =>
    Effect.gen(function* () {
      const clientId = yield* registeredClientId(handler);
      const pairing = yield* auth.issuePairingCredential();
      const params = authorizeParams(clientId);
      const approved = yield* decide(handler, params, {
        _tag: "pairing-code",
        access: "approval-required",
        code: pairing.credential,
      });
      const code = new URL(approved.redirectTo!).searchParams.get("code")!;
      const exchange = (codeVerifier: string) =>
        handler(
          at(
            "/oauth/mcp/token",
            form({
              grant_type: "authorization_code",
              code,
              redirect_uri: params.redirect_uri,
              client_id: clientId,
              code_verifier: codeVerifier,
            }),
          ),
        );
      const wrong = yield* exchange("b".repeat(64));
      expect(wrong.status).toBe(400);
      expect(yield* json<unknown>(wrong)).toMatchObject({ error: "invalid_grant" });
      expect((yield* exchange(verifier)).status).toBe(400);
    }),
  ),
);

it.effect(
  "denies and refuses codes bound to another client's key or without the scopes it grants",
  () =>
    withRoutes((handler, auth, clients) =>
      Effect.gen(function* () {
        const clientId = yield* registeredClientId(handler);
        const params = authorizeParams(clientId);

        const denied = yield* decide(handler, params, { _tag: "deny" });
        const deniedUrl = new URL(denied.redirectTo!);
        expect(deniedUrl.searchParams.get("error")).toBe("access_denied");
        expect(deniedUrl.searchParams.get("state")).toBe("state-1");

        const approveWith = (code: string) =>
          decide(handler, params, { _tag: "pairing-code", access: "auto", code });

        const bound = yield* auth.createPairingLink({
          proofKeyThumbprint: "device-key-thumbprint",
        });
        expect((yield* approveWith(bound.credential)).status).toBe(400);
        const stillValid = yield* auth
          .exchangeBootstrapCredentialForAccessToken(
            bound.credential,
            undefined,
            { deviceType: "mobile" },
            { proofKeyThumbprint: "device-key-thumbprint" },
          )
          .pipe(
            Effect.as(true),
            Effect.orElseSucceed(() => false),
          );
        expect(stillValid).toBe(true);

        const readOnly = yield* auth.issuePairingCredential({ scopes: ["orchestration:read"] });
        const readOnlyResponse = yield* approveWith(readOnly.credential);
        expect(readOnlyResponse.status).toBe(400);
        expect(readOnlyResponse.message).toContain("cannot grant this access");
        const operator = yield* auth.issuePairingCredential({
          scopes: ["orchestration:read", "orchestration:operate"],
        });
        const operatorFull = yield* decide(handler, params, {
          _tag: "pairing-code",
          access: "full-access",
          code: operator.credential,
        });
        expect(operatorFull.status).toBe(400);

        const readOnlyApproval = yield* decide(handler, params, {
          _tag: "pairing-code",
          access: "read-only",
          code: readOnly.credential,
        });
        expect(readOnlyApproval.status).toBe(200);
        const readOnlyToken = yield* handler(
          at(
            "/oauth/mcp/token",
            form({
              grant_type: "authorization_code",
              code: new URL(readOnlyApproval.redirectTo!).searchParams.get("code")!,
              redirect_uri: params.redirect_uri,
              client_id: clientId,
              code_verifier: verifier,
              resource: `${ORIGIN}/mcp`,
            }),
          ),
        ).pipe(Effect.flatMap(json<{ access_token: string; scope: string }>));
        expect(readOnlyToken.scope).toBe("orchestration:read");
        const readOnlyClient = yield* clients.authenticate(
          HttpServerRequest.fromWeb(
            at("/mcp", { headers: { authorization: `Bearer ${readOnlyToken.access_token}` } }),
          ),
        );
        expect(readOnlyClient.access).toBe("read-only");
      }),
    ),
);

it.effect("an app approval code approves only an app sign-in, at its own level", () =>
  withRoutes((handler, auth, clients) =>
    Effect.gen(function* () {
      const clientId = yield* registeredClientId(handler);
      const params = authorizeParams(clientId);
      const issued = yield* auth.issuePairingCredential({ access: "approval-required" });
      expect(issued.access).toBe("approval-required");
      const code = issued.credential;
      expect(code).toMatch(/^SUPERVISED-[2-9A-HJ-NP-Z]{12}$/);

      // Signing in a browser, a token exchange and linking all refuse it and leave it unspent.
      const browser = yield* handler(
        at("/api/auth/browser-session", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: encodeJson({ credential: code }),
        }),
      );
      expect(browser.status).toBe(401);
      const exchanged = yield* auth
        .exchangeBootstrapCredentialForAccessToken(code, undefined, { deviceType: "bot" })
        .pipe(Effect.flip);
      expect(exchanged._tag).toBe("ServerAuthInvalidCredentialError");
      const peer = yield* handler(
        at("/oauth/mcp/register", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: encodeJson({
            client_name: "Studio",
            software_id: MCP_PEER_LINK_SOFTWARE_ID,
            redirect_uris: [REDIRECT],
          }),
        }),
      ).pipe(Effect.flatMap(json<{ client_id: string }>));
      const linked = yield* decide(handler, authorizeParams(peer.client_id), {
        _tag: "pairing-code",
        access: "approval-required",
        code,
      });
      expect(linked.status).toBe(400);

      // Supervised and Auto share scopes, so only the code's own level may spend it.
      const otherLevel = yield* decide(handler, params, {
        _tag: "pairing-code",
        access: "auto",
        code,
      });
      expect(otherLevel.status).toBe(400);

      const approved = yield* decide(handler, params, {
        _tag: "pairing-code",
        access: "approval-required",
        code: code.toLowerCase(),
      });
      expect(approved.status).toBe(200);
      const token = yield* handler(
        at(
          "/oauth/mcp/token",
          form({
            grant_type: "authorization_code",
            code: new URL(approved.redirectTo!).searchParams.get("code")!,
            redirect_uri: params.redirect_uri,
            client_id: clientId,
            code_verifier: verifier,
          }),
        ),
      ).pipe(Effect.flatMap(json<{ access_token: string }>));
      const signedIn = yield* clients.authenticate(
        HttpServerRequest.fromWeb(
          at("/mcp", { headers: { authorization: `Bearer ${token.access_token}` } }),
        ),
      );
      expect(signedIn.access).toBe("approval-required");
      expect(
        (yield* decide(handler, params, {
          _tag: "pairing-code",
          access: "approval-required",
          code,
        })).status,
      ).toBe(400);
    }),
  ),
);

it.effect(
  "sends an app sign-in on the linked tunnel to the hosted app, and a link to its own page",
  () =>
    Effect.gen(function* () {
      const handoff = (tunnelHostname: string, peerLink = false) =>
        withRoutes(
          (handler) =>
            Effect.gen(function* () {
              const registered = yield* handler(
                at("/oauth/mcp/register", {
                  method: "POST",
                  headers: { "content-type": "application/json" },
                  body: encodeJson({
                    client_name: "Agent",
                    redirect_uris: [REDIRECT],
                    token_endpoint_auth_method: "none",
                    ...(peerLink ? { software_id: MCP_PEER_LINK_SOFTWARE_ID } : {}),
                  }),
                }),
              ).pipe(Effect.flatMap(json<{ client_id: string }>));
              const query = new URLSearchParams(
                authorizeParams(registered.client_id, "http://localhost:51234/callback"),
              );
              const response = yield* handler(at(`/oauth/mcp/authorize?${query}`));
              return { location: response.headers.get("location")!, query: query.toString() };
            }),
          { ...notLinked, linked: true, tunnelHostname },
        );

      const onTunnel = yield* handoff("box.example.ts.net");
      const hosted = new URL(onTunnel.location);
      expect(`${hosted.origin}${hosted.pathname}`).toBe("https://code.comonad.co.uk/approve-agent");
      expect(hosted.searchParams.get("environment")).toEqual(expect.any(String));
      hosted.searchParams.delete("environment");
      expect(hosted.searchParams.toString()).toBe(onTunnel.query);

      const elsewhere = yield* handoff("other.cocoderelay.com");
      expect(elsewhere.location).toBe(`/connect-agent?${elsewhere.query}`);
      const peerLink = yield* handoff("box.example.ts.net", true);
      expect(peerLink.location).toBe(`/connect-agent?${peerLink.query}`);
    }),
);

it.effect("one-click approves only access the browser session holds the scopes for", () =>
  withRoutes((handler, auth) =>
    Effect.gen(function* () {
      const clientId = yield* registeredClientId(handler);
      const params = authorizeParams(clientId);
      const browserCookie = (scopes: NonNullable<AuthCreatePairingCredentialInput["scopes"]>) =>
        Effect.gen(function* () {
          const pairing = yield* auth.issuePairingCredential({ scopes });
          const response = yield* handler(
            at("/api/auth/browser-session", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: encodeJson({ credential: pairing.credential }),
            }),
          );
          return response.headers.getSetCookie()[0]!.split(";", 1)[0]!;
        });
      const details = (cookie: string) =>
        handler(postJson("/oauth/mcp/approval", params, cookie)).pipe(
          Effect.flatMap(json<{ csrfToken?: string; oneClickAccess?: ReadonlyArray<string> }>),
        );

      const admin = yield* browserCookie([...AuthStandardClientScopes]);
      const adminDetails = yield* details(admin);
      expect(adminDetails.csrfToken).toEqual(expect.any(String));
      expect(adminDetails.oneClickAccess).toEqual([
        "read-only",
        "approval-required",
        "auto-accept-edits",
        "auto",
        "full-access",
      ]);
      const oneClick = yield* decide(
        handler,
        params,
        { _tag: "browser-session", access: "auto", csrfToken: adminDetails.csrfToken! },
        admin,
      );
      expect(new URL(oneClick.redirectTo!).searchParams.get("code")).toEqual(expect.any(String));

      const accessOnly = yield* browserCookie(["access:read", "access:write"]);
      expect((yield* details(accessOnly)).csrfToken).toBeUndefined();
      const forged = yield* decide(
        handler,
        params,
        { _tag: "browser-session", access: "auto", csrfToken: "forged" },
        accessOnly,
      );
      expect(forged.status).toBe(400);
      expect(forged.message).toContain("Enter a pairing code instead");

      const reader = yield* browserCookie(["access:write", "orchestration:read"]);
      const readerDetails = yield* details(reader);
      expect(readerDetails.csrfToken).toEqual(expect.any(String));
      expect(readerDetails.oneClickAccess).toEqual(["read-only"]);
      const tooBroad = yield* decide(
        handler,
        params,
        { _tag: "browser-session", access: "auto", csrfToken: readerDetails.csrfToken! },
        reader,
      );
      expect(tooBroad.status).toBe(400);
      const readOnly = yield* decide(
        handler,
        params,
        { _tag: "browser-session", access: "read-only", csrfToken: readerDetails.csrfToken! },
        reader,
      );
      expect(new URL(readOnly.redirectTo!).searchParams.get("code")).toEqual(expect.any(String));
    }),
  ),
);

it.live(
  "[control:int-mcp-session-scopes] approves through an authenticated session without widening its scopes",
  () =>
    withRoutes((handler, auth) =>
      Effect.gen(function* () {
        const params = authorizeParams(yield* registeredClientId(handler));
        const session = yield* auth.issueSession({
          scopes: ["access:write", "orchestration:read"],
        });
        const send = (path: string, body: unknown, token = session.token) =>
          handler(
            at(path, {
              method: "POST",
              headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
              body: encodeJson(body),
            }),
          );
        const response = yield* send("/oauth/mcp/approval", params);
        const details = yield* Effect.promise(() => response.json()).pipe(
          Effect.flatMap(Schema.decodeUnknownEffect(AuthMcpApprovalDetails)),
        );
        expect(details.oneClickAccess).toEqual(["read-only"]);
        const csrfToken = details.csrfToken;
        if (csrfToken === undefined)
          return yield* Effect.die("The authorized session needs CSRF proof.");
        for (const decision of [
          { _tag: "browser-session", access: "auto", csrfToken },
          { _tag: "browser-session", access: "read-only", csrfToken: "forged" },
        ]) {
          const rejected = yield* send("/oauth/mcp/decision", { authorization: params, decision });
          expect(rejected.status).toBe(400);
        }
        const other = yield* auth.issueSession({ scopes: [...AuthStandardClientScopes] });
        const wrongSession = yield* send(
          "/oauth/mcp/decision",
          {
            authorization: params,
            decision: { _tag: "browser-session", access: "read-only", csrfToken },
          },
          other.token,
        );
        expect(wrongSession.status).toBe(400);
        const approved = yield* send("/oauth/mcp/decision", {
          authorization: params,
          decision: { _tag: "browser-session", access: "read-only", csrfToken },
        });
        expect(approved.status).toBe(200);
        const result = yield* Effect.promise(() => approved.json()).pipe(
          Effect.flatMap(Schema.decodeUnknownEffect(Schema.Struct({ redirectTo: Schema.String }))),
        );
        const redirect = new URL(result.redirectTo);
        expect(redirect.origin + redirect.pathname).toBe("http://localhost:51234/callback");
        expect(redirect.searchParams.get("code")).toEqual(expect.any(String));
        expect(redirect.searchParams.get("state")).toBe("state-1");
      }),
    ),
);

it.effect(
  "[control:int-mcp-hosted-route] the OAuth service sends only linked tunnel app sign-ins to account approval",
  () =>
    Effect.gen(function* () {
      const handoff = (managedOrigin: string | null, peerLink = false) =>
        Effect.gen(function* () {
          const oauth = yield* McpOAuth.McpOAuth;
          const client = yield* oauth.register({
            client_name: "Agent",
            redirect_uris: [REDIRECT],
            ...(peerLink ? { software_id: MCP_PEER_LINK_SOFTWARE_ID } : {}),
          });
          const params = authorizeParams(client.clientId);
          const request = yield* decodeAuthorizationRequest(params);
          const location = yield* oauth.authorizationPage({
            urls: { issuer: ORIGIN, resource: `${ORIGIN}/mcp` },
            request,
            ownsManagedOrigin: (origin) => Effect.succeed(origin === managedOrigin),
          });
          return { location, query: new URLSearchParams(params).toString() };
        }).pipe(
          Effect.provide(
            McpOAuth.layer.pipe(
              Layer.provide(layerAuth),
              Layer.provide(ServerSettings.layerTest()),
              Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
            ),
          ),
        );
      const onTunnel = yield* handoff(ORIGIN);
      const hosted = new URL(onTunnel.location);
      expect(hosted.origin + hosted.pathname).toBe("https://code.comonad.co.uk/approve-agent");
      expect(hosted.searchParams.get("environment")).toEqual(expect.any(String));
      hosted.searchParams.delete("environment");
      expect(hosted.searchParams.toString()).toBe(onTunnel.query);
      for (const [managedOrigin, peerLink] of [
        [null, false],
        ["https://other.example.com", false],
        [ORIGIN, true],
      ] as const) {
        const local = yield* handoff(managedOrigin, peerLink);
        expect(local.location).toBe(`/connect-agent?${local.query}`);
      }
    }),
);

it("matches loopback redirects on everything but the port, and https redirects exactly", () => {
  const matches = McpOAuth.redirectMatches;
  expect(matches("http://localhost/callback", "http://localhost:9/callback")).toBe(true);
  expect(matches("http://127.0.0.1:1/callback", "http://127.0.0.1:2/callback")).toBe(true);
  expect(matches("http://localhost/callback", "http://127.0.0.1/callback")).toBe(false);
  expect(matches("http://localhost/callback", "https://localhost/callback")).toBe(false);
  expect(matches("https://bot.example/cb", "https://bot.example/cb")).toBe(true);
  expect(matches("https://bot.example/cb", "https://bot.example:8443/cb")).toBe(false);
  expect(matches("https://bot.example/cb", "https://bot.example/cb?x=1")).toBe(false);
  expect(matches("https://bot.example/cb", "https://evil.example/cb")).toBe(false);
});

it.effect(
  "gives outside clients issue access, and thread links without CoCode Connect when a policy turns it off",
  () => {
    const layerPolicy = ManagedPolicy.layerTest({
      schemaVersion: 1,
      organization: "Example",
      limits: { connect: false },
    });
    const layerPolicyAuth = McpClients.layer.pipe(
      Layer.provideMerge(EnvironmentAuth.layer),
      Layer.provide(layerPolicy),
      Layer.provide(Sqlite.layerMemory),
      Layer.provideMerge(ServerSecretStore.layer),
      Layer.provideMerge(ServerEnvironment.layerIdentity),
      Layer.provide(layerConfig),
    );
    return Effect.gen(function* () {
      const clients = yield* McpClients.McpClients;
      const authenticator = yield* McpHttpServer.McpClientAuthenticator;
      const client = yield* clients.issueGrant({
        label: "Script",
        access: "full-access",
        peerLink: false,
        client: { deviceType: "bot" },
        redirectHost: "localhost",
        clientId: "client-1",
      });
      const scope = yield* authenticator.authenticate(
        HttpServerRequest.fromWeb(
          new Request("http://127.0.0.1:39123/mcp", {
            headers: { authorization: `Bearer ${client.token}` },
          }),
        ),
      );
      const authenticated = requirePresent(scope);
      expect(authenticated.capabilities.has("issues")).toBe(true);
      const link = McpInvocationContext.threadLinkFor(authenticated, ThreadId.make("thread-1"));
      expect(link.startsWith("https://code.comonad.co.uk/")).toBe(false);
    }).pipe(
      Effect.provide(
        McpOAuth.layerMcpClientAuthenticator.pipe(
          Layer.provideMerge(layerPolicyAuth),
          Layer.provideMerge(layerPolicy),
          Layer.provideMerge(
            Layer.succeed(ServerEnvironment.ServerEnvironment, {
              getEnvironmentId: Effect.succeed(EnvironmentId.make("environment-1")),
              getDescriptor: Effect.die("unused"),
            }),
          ),
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    );
  },
);
