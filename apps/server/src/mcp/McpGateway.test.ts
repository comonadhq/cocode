import {
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type ResolvedMcpServer,
} from "@cocode/contracts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Digest from "effect/crypto/Digest";
import * as Base64Url from "effect/encoding/Base64Url";
import {
  FetchHttpClient,
  HttpClient,
  HttpRouter,
  HttpServer,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";
import * as NetAddress from "effect/net/NetAddress";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import {
  CLOUD_LINKED_USER_ID,
  CLOUD_LINK_REVOKED,
  RELAY_ENVIRONMENT_CREDENTIAL_SECRET,
} from "../cloud/config.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as McpClientOAuth from "./McpClientOAuth.ts";
import * as McpGateway from "./McpGateway.ts";
import * as McpGatewayHttp from "./McpGatewayHttp.ts";
import * as McpSessionRegistry from "./McpSessionRegistry.ts";
import { liveThreadShell } from "./McpToolAccess.testkit.ts";
import { agentTools } from "./resolveAgentTools.ts";

const toolResult = (session: string) =>
  `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: 2, result: { session } })}\n\n`;

const fixture = Effect.gen(function* () {
  const hits: string[] = [];
  let exchanges = 0;
  let approval: { readonly redirect: string; readonly challenge: string } | undefined;
  const digest = yield* Digest.Digest;
  const server = yield* Layer.build(NodeHttpServer.layerTest);
  const address = Context.get(server, HttpServer.HttpServer).address;
  if (!NetAddress.isInetAddress(address)) throw new Error("Fixture has no TCP port");
  const origin = `http://127.0.0.1:${address.port}`;
  const resource = `${origin}/mcp`;
  const handler = Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const { pathname, searchParams } = new URL(request.url, origin);
    if (pathname === "/.well-known/oauth-protected-resource/mcp") {
      return HttpServerResponse.jsonUnsafe({ resource, authorization_servers: [origin] });
    }
    if (pathname === "/.well-known/oauth-authorization-server") {
      return HttpServerResponse.jsonUnsafe({
        issuer: origin,
        authorization_endpoint: `${origin}/authorize`,
        token_endpoint: `${origin}/token`,
        registration_endpoint: `${origin}/register`,
      });
    }
    if (pathname === "/register") {
      return HttpServerResponse.jsonUnsafe({ client_id: "fixture-client" }, { status: 201 });
    }
    if (pathname === "/authorize") {
      const redirect = searchParams.get("redirect_uri");
      const challenge = searchParams.get("code_challenge");
      const state = searchParams.get("state");
      if (
        !redirect ||
        !challenge ||
        !state ||
        searchParams.get("client_id") !== "fixture-client" ||
        searchParams.get("code_challenge_method") !== "S256" ||
        searchParams.get("resource") !== resource
      ) {
        return HttpServerResponse.empty({ status: 400 });
      }
      approval = { redirect, challenge };
      const callback = new URL(redirect);
      callback.searchParams.set("code", "fixture-code");
      callback.searchParams.set("state", state);
      return HttpServerResponse.redirect(callback.href, { status: 302 });
    }
    if (pathname === "/token") {
      const form = new URLSearchParams(yield* request.text);
      const verifier = form.get("code_verifier");
      if (
        approval === undefined ||
        verifier === null ||
        form.get("grant_type") !== "authorization_code" ||
        form.get("code") !== "fixture-code" ||
        form.get("redirect_uri") !== approval.redirect ||
        Base64Url.encode(
          yield* digest.digest(Digest.sha256, new TextEncoder().encode(verifier)),
        ) !== approval.challenge
      ) {
        return HttpServerResponse.jsonUnsafe({ error: "invalid_grant" }, { status: 400 });
      }
      approval = undefined;
      exchanges += 1;
      return HttpServerResponse.jsonUnsafe({
        access_token: "shared-fixture-token",
        token_type: "Bearer",
      });
    }
    if (pathname !== "/mcp") return HttpServerResponse.empty({ status: 404 });
    const authorization = request.headers.authorization;
    if (request.method !== "POST" || authorization === undefined)
      return HttpServerResponse.empty({ status: 401 });
    hits.push(authorization);
    if (authorization !== "Bearer shared-fixture-token")
      return HttpServerResponse.empty({ status: 401 });
    const session = request.headers["mcp-session-id"];
    if (session !== undefined) {
      return HttpServerResponse.text(toolResult(session), { contentType: "text/event-stream" });
    }
    return HttpServerResponse.jsonUnsafe(
      {
        jsonrpc: "2.0",
        id: 1,
        result: {
          protocolVersion: "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: "fixture", version: "1" },
        },
      },
      { headers: { "mcp-session-id": `upstream-${hits.length}` } },
    );
  });
  yield* Layer.build(
    HttpRouter.serve(HttpRouter.add("*", "/*", handler), { disableLogger: true }).pipe(
      Layer.provide(Layer.succeedContext(server)),
    ),
  );
  return {
    origin,
    hits,
    exchanges: () => exchanges,
    browser: Context.get(server, HttpClient.HttpClient),
  };
}).pipe(Effect.provide(NodeCrypto.layer));

const node = Layer.merge(NodeServices.layer, NodeCrypto.layer);
const environmentId = EnvironmentId.make("gateway-fixture-environment");
const testHttpServer = Layer.mock(HttpServer.HttpServer)({
  address: NetAddress.inetAddressFromIpStringUnsafe("127.0.0.1", 43123),
});
const testEnvironment = Layer.mock(ServerEnvironment.ServerEnvironment)({
  getEnvironmentId: Effect.succeed(environmentId),
});

it.live(
  "[control:sync-mcp-gateway] shares the account grant across provider sessions and rejects disabled, revoked and stale routes",
  () =>
    Effect.gen(function* () {
      const upstream = yield* fixture;
      let now = 1_000;
      const server: ResolvedMcpServer = {
        name: "fixture",
        transport: { type: "http", url: `${upstream.origin}/mcp`, headers: [] },
      };
      const dependencies = yield* Layer.build(
        Layer.mergeAll(
          Layer.effect(
            McpSessionRegistry.McpSessionRegistry,
            McpSessionRegistry.__testing.make({ now: () => now, livenessWindowMs: 100 }),
          ).pipe(Layer.provide(Layer.merge(testHttpServer, testEnvironment))),
          McpGateway.layer.pipe(Layer.provideMerge(McpClientOAuth.layer)),
        ).pipe(
          Layer.provideMerge(
            Layer.mergeAll(
              ServerSettings.layerTest({
                mcpGatewayEnabled: true,
                mcpServers: { fixture: { transport: server.transport } },
              }),
              Layer.mock(ProjectionStore.ProjectionStoreV2)({
                getThreadShell: (id) => Effect.succeed(liveThreadShell(id)),
              }),
              ManagedPolicy.layerTest(),
            ),
          ),
          Layer.provideMerge(ServerSecretStore.layer),
          Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "cocode-mcp-gateway-" })),
          Layer.provide(node),
        ),
      );
      const settings = Context.get(dependencies, ServerSettings.ServerSettingsService);
      const secrets = Context.get(dependencies, ServerSecretStore.ServerSecretStore);
      const registry = Context.get(dependencies, McpSessionRegistry.McpSessionRegistry);
      const gateway = Context.get(dependencies, McpGateway.McpGateway);
      const oauth = Context.get(dependencies, McpClientOAuth.McpClientOAuth);
      const bytes = new TextEncoder();
      yield* secrets.set(CLOUD_LINKED_USER_ID, bytes.encode("fixture-account-a"));
      yield* secrets.set(RELAY_ENVIRONMENT_CREDENTIAL_SECRET, bytes.encode("fixture-link-a"));
      const a = (yield* registry.issue({
        threadId: ThreadId.make("thread-a"),
        providerInstanceId: ProviderInstanceId.make("codex"),
      })).config;
      const b = (yield* registry.issue({
        threadId: ThreadId.make("thread-b"),
        providerInstanceId: ProviderInstanceId.make("claude"),
      })).config;
      const tools = agentTools([server], []);
      const route = (credential: typeof a) =>
        gateway.route({ enabled: true, credential, tools, configuredTools: tools });
      expect((yield* route(a)).servers).toEqual([server]);
      const target = yield* gateway.signInTarget(a, server.name);
      if (target === undefined) throw new Error("Expected an account-bound sign-in target");
      const { authorizationUrl } = yield* oauth.start(target, a.providerSessionId);
      const approvalUrl = new URL(authorizationUrl);
      expect(approvalUrl.origin).toBe(upstream.origin);
      const approval = yield* upstream.browser
        .get(`${approvalUrl.pathname}${approvalUrl.search}`)
        .pipe(Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }));
      expect(approval.status).toBe(302);
      const callback = approval.headers.location;
      if (callback === undefined) throw new Error("The OAuth fixture did not return a callback");
      const otherSession = yield* oauth
        .complete(target, b.providerSessionId, callback, Effect.succeed(true))
        .pipe(Effect.result);
      expect(otherSession._tag).toBe("Failure");
      expect(upstream.exchanges()).toBe(0);
      yield* oauth.complete(target, a.providerSessionId, callback, Effect.succeed(true));
      const routed = yield* Effect.all([route(a), route(b)]);
      expect(routed.map(({ servers }) => servers)).toEqual(
        [a, b].map((credential) => [
          {
            name: "fixture",
            transport: {
              type: "http",
              url: `${credential.endpoint}/up/fixture`,
              headers: [
                { name: "Authorization", value: credential.authorizationHeader, sensitive: true },
              ],
            },
          },
        ]),
      );

      const relay = yield* Effect.acquireRelease(
        Effect.sync(() =>
          HttpRouter.toWebHandler(
            McpGatewayHttp.layer.pipe(Layer.provide(Layer.succeedContext(dependencies))),
            { disableLogger: true },
          ),
        ),
        ({ dispose }) => Effect.promise(dispose),
      );
      const call = (authorization: string, session?: string) =>
        Effect.promise(() =>
          relay.handler(
            new Request(`${a.endpoint}/up/fixture`, {
              method: "POST",
              headers: {
                authorization,
                "content-type": "application/json",
                accept: "application/json, text/event-stream",
                ...(session === undefined ? {} : { "mcp-session-id": session }),
              },
              body: JSON.stringify({
                jsonrpc: "2.0",
                id: session === undefined ? 1 : 2,
                method: session === undefined ? "initialize" : "tools/call",
                params: {},
              }),
            }),
          ),
        );
      const initA = yield* call(a.authorizationHeader);
      const initB = yield* call(b.authorizationHeader);
      expect([initA.status, initB.status]).toEqual([200, 200]);
      yield* Effect.promise(() => Promise.all([initA.text(), initB.text()]));
      expect([initA.headers.get("mcp-session-id"), initB.headers.get("mcp-session-id")]).toEqual([
        "upstream-1",
        "upstream-2",
      ]);
      const stream = yield* call(b.authorizationHeader, "upstream-2");
      expect(stream.headers.get("content-type")).toContain("text/event-stream");
      expect(yield* Effect.promise(() => stream.text())).toBe(
        'event: message\ndata: {"jsonrpc":"2.0","id":2,"result":{"session":"upstream-2"}}\n\n',
      );
      expect((yield* call(b.authorizationHeader, "upstream-1")).status).toBe(404);
      expect((yield* call("Bearer outside-agent-fixture")).status).toBe(401);
      const projectId = ProjectId.make("project:mcp-test");
      yield* settings.updateProjectMcpServer(projectId, server.name, { enabled: false });
      expect((yield* call(a.authorizationHeader)).status).toBe(404);
      yield* settings.updateProjectMcpServer(projectId, server.name, null);
      yield* settings.updateSettings({ mcpGatewayEnabled: false });
      expect((yield* call(a.authorizationHeader)).status).toBe(404);
      yield* settings.updateSettings({ mcpGatewayEnabled: true });

      const replacement = (yield* registry.issue({
        threadId: a.threadId,
        providerInstanceId: a.providerInstanceId,
      })).config;
      yield* route(replacement);
      expect((yield* call(a.authorizationHeader)).status).toBe(404);
      yield* registry.revokeProviderSession(replacement.providerSessionId);
      expect((yield* call(replacement.authorizationHeader)).status).toBe(401);
      expect(yield* oauth.holdsToken(target)).toBe(true);
      expect(yield* oauth.holdsToken({ ...target, accountId: "fixture-account-b" })).toBe(false);
      yield* oauth.signOut(target).pipe(Effect.andThen(gateway.serverChanged(target)));
      const signedOut = yield* call(b.authorizationHeader);
      expect(signedOut.status).toBe(401);
      expect(yield* Effect.promise(() => signedOut.json())).toMatchObject({
        error: "mcp_sign_in_required",
      });
      yield* secrets.set(CLOUD_LINK_REVOKED, bytes.encode("true"));
      expect((yield* call(b.authorizationHeader)).status).toBe(404);
      yield* secrets.remove(CLOUD_LINK_REVOKED);
      yield* secrets.set(CLOUD_LINKED_USER_ID, bytes.encode("fixture-account-b"));
      yield* secrets.set(RELAY_ENVIRONMENT_CREDENTIAL_SECRET, bytes.encode("fixture-link-b"));
      expect((yield* route(b)).servers).toEqual([server]);
      expect((yield* call(b.authorizationHeader)).status).toBe(404);
      now += 101;
      expect((yield* call(b.authorizationHeader)).status).toBe(401);
      expect(upstream.exchanges()).toBe(1);
      expect(upstream.hits).toEqual(Array.from({ length: 3 }, () => "Bearer shared-fixture-token"));
    }),
);
