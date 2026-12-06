import { McpServerName, mcpServerVariableRecord } from "@cocode/contracts";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";

import { parseBearerToken } from "../auth/EnvironmentAuth.ts";
import { requestUrl } from "../requestUrl.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as McpClientOAuth from "./McpClientOAuth.ts";
import * as McpGateway from "./McpGateway.ts";
import * as McpSessionRegistry from "./McpSessionRegistry.ts";
import * as McpSignInNotices from "./McpSignInNotices.ts";

const MAX_REQUEST_BYTES = 8 * 1024 * 1024;
const SESSION_HEADER = "mcp-session-id";
const isServerName = Schema.is(McpServerName);

const isForwardedRequestHeader = (name: string) =>
  name === "accept" ||
  name === "content-type" ||
  name === "last-event-id" ||
  (name.startsWith("mcp-") && name !== SESSION_HEADER);

const isForwardedResponseHeader = (name: string) =>
  name === "content-type" || name.startsWith("mcp-");

const refuse = (status: number, error: string, message: string) =>
  HttpServerResponse.jsonUnsafe(
    { error, message },
    { status, headers: { "cache-control": "no-store" } },
  );

class RequestTooLarge {
  readonly _tag = "RequestTooLarge";
}

const readBounded = (request: HttpServerRequest.HttpServerRequest) =>
  Effect.suspend(() => {
    const chunks: Array<Uint8Array> = [];
    let size = 0;
    return request.stream.pipe(
      Stream.runForEach((chunk) =>
        Effect.suspend(() => {
          size += chunk.byteLength;
          if (size > MAX_REQUEST_BYTES) return Effect.fail(new RequestTooLarge());
          chunks.push(chunk);
          return Effect.void;
        }),
      ),
      Effect.map(() => {
        const body = new Uint8Array(size);
        let offset = 0;
        for (const chunk of chunks) {
          body.set(chunk, offset);
          offset += chunk.byteLength;
        }
        return body;
      }),
    );
  });

const decodeMethod = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ method: Schema.String })),
);
const isHandshake = (body: Uint8Array) => {
  const message = decodeMethod(new TextDecoder().decode(body));
  return Option.isSome(message) && ["initialize", "server/discover"].includes(message.value.method);
};

const makeHandler = Effect.gen(function* () {
  const registry = yield* McpSessionRegistry.McpSessionRegistry;
  const gateway = yield* McpGateway.McpGateway;
  const oauth = yield* McpClientOAuth.McpClientOAuth;
  const notices = Option.getOrUndefined(
    yield* Effect.serviceOption(McpSignInNotices.McpSignInNotices),
  );
  const client = yield* HttpClient.HttpClient;

  return Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    if (request.headers.origin !== undefined) return HttpServerResponse.empty({ status: 403 });
    const url = requestUrl(request);
    if (Option.isNone(url)) return HttpServerResponse.empty({ status: 400 });
    const name = url.value.pathname.slice(McpGateway.MCP_GATEWAY_PATH_PREFIX.length);
    if (!isServerName(name)) return HttpServerResponse.empty({ status: 404 });
    const method = request.method;
    if (method !== "POST" && method !== "GET" && method !== "DELETE") {
      return HttpServerResponse.empty({ status: 405, headers: { allow: "GET, POST, DELETE" } });
    }

    const bearer = parseBearerToken(request) ?? "";
    const scope = yield* registry.resolve(bearer);
    if (scope === undefined) {
      yield* Effect.logWarning("mcp-gateway.refused", { server: name, reason: "credential" });
      return HttpServerResponse.jsonUnsafe(
        {
          error: "invalid_mcp_credential",
          message: "A valid CoCode MCP credential is required.",
        },
        {
          status: 401,
          headers: {
            "cache-control": "no-store",
            "www-authenticate": 'Bearer error="invalid_token"',
          },
        },
      );
    }
    const route = yield* gateway.upstream(scope, name);
    if (route === undefined) return HttpServerResponse.empty({ status: 404 });
    const { upstream } = route;

    const sessionId = request.headers[SESSION_HEADER];
    if (sessionId !== undefined && !route.ownsSession(sessionId)) {
      return HttpServerResponse.empty({ status: 404 });
    }

    let body: Uint8Array | undefined;
    if (method === "POST") {
      const declared = Number(request.headers["content-length"] ?? "0");
      if (declared > MAX_REQUEST_BYTES) return HttpServerResponse.empty({ status: 413 });
      const read = yield* readBounded(request).pipe(
        Effect.asSome,
        Effect.catchTags({ RequestTooLarge: () => Effect.succeedNone }),
      );
      if (Option.isNone(read)) return HttpServerResponse.empty({ status: 413 });
      body = read.value;
    }

    const forwarded: Record<string, string> = {};
    for (const [header, value] of Object.entries(request.headers)) {
      if (value !== undefined && isForwardedRequestHeader(header)) forwarded[header] = value;
    }
    if (sessionId !== undefined) forwarded[SESSION_HEADER] = sessionId;
    const configured = Object.fromEntries(
      Object.entries(mcpServerVariableRecord(upstream.transport.headers)).filter(
        ([header]) => !["authorization", SESSION_HEADER].includes(header.toLowerCase()),
      ),
    );
    const http = HttpClient.withScope(client);
    const send = (token: string) => {
      let outgoing = HttpClientRequest.make(method)(upstream.transport.url).pipe(
        HttpClientRequest.setHeaders({ ...configured, ...forwarded }),
        HttpClientRequest.bearerToken(token),
      );
      if (body !== undefined) {
        outgoing = HttpClientRequest.bodyUint8Array(
          outgoing,
          body,
          request.headers["content-type"] ?? "application/json",
        );
      }
      return http.execute(outgoing).pipe(
        Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
        Effect.provideService(HttpClient.TracerPropagationEnabled, false),
        Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
      );
    };

    const signInRequired = Effect.gen(function* () {
      const changed = route.setSignInRequired(true);
      if (changed && notices !== undefined && body !== undefined && !isHandshake(body)) {
        yield* notices.announce(scope.thread, name);
      }
      return refuse(401, "mcp_sign_in_required", `Sign in to ${name} in CoCode, then try again.`);
    });
    const authorized = Effect.gen(function* () {
      const current = yield* registry.resolve(bearer);
      return (
        current?.thread.providerSessionId === scope.thread.providerSessionId &&
        (yield* route.active)
      );
    });
    const revokedResponse = HttpServerResponse.empty({ status: 404 });
    const whileRouted = <A, E, R>(work: Effect.Effect<A, E, R>) =>
      Effect.raceFirst(
        work.pipe(Effect.map((value) => ({ value }))),
        route.ended.pipe(Effect.as(undefined)),
      );

    const token = yield* whileRouted(oauth.accessToken(upstream));
    if (token === undefined || !(yield* authorized)) return revokedResponse;
    if (token.value === undefined) return yield* signInRequired;
    const sent = yield* whileRouted(send(token.value));
    if (sent === undefined) return revokedResponse;
    let response = sent.value;
    if (response.status === 401) {
      if (!(yield* authorized)) return revokedResponse;
      const next = yield* whileRouted(oauth.accessToken(upstream, token.value));
      if (next === undefined) return revokedResponse;
      if (next.value === undefined || next.value === token.value) return yield* signInRequired;
      if (!(yield* authorized)) return revokedResponse;
      const retried = yield* whileRouted(send(next.value));
      if (retried === undefined) return revokedResponse;
      response = retried.value;
      if (response.status === 401) return yield* signInRequired;
    }
    if (response.status >= 300 && response.status < 400) {
      yield* Effect.logWarning("mcp-gateway.refused", {
        threadId: scope.thread.threadId,
        server: name,
        reason: "upstream_redirect",
      });
      return refuse(502, "mcp_upstream_redirect", `${name} answered with a redirect.`);
    }
    if (!(yield* authorized)) return revokedResponse;
    const issued = response.headers[SESSION_HEADER];
    if (
      issued !== undefined &&
      response.status < 300 &&
      sessionId === undefined &&
      body !== undefined &&
      isHandshake(body)
    )
      route.claimSession(issued);
    if (response.status < 300) route.setSignInRequired(false);
    if (
      sessionId !== undefined &&
      ((method === "DELETE" && response.status < 300) || response.status === 404)
    ) {
      route.dropSession(sessionId);
    }
    const headers: Record<string, string> = {
      "cache-control": "no-store, no-transform",
    };
    for (const [header, value] of Object.entries(response.headers)) {
      if (value !== undefined && isForwardedResponseHeader(header)) headers[header] = value;
    }
    if (response.status === 204 || response.status === 205)
      return HttpServerResponse.empty({ status: response.status, headers });
    return HttpServerResponse.stream(
      response.stream.pipe(
        Stream.takeWhileEffect(() => authorized),
        Stream.interruptWhen(route.ended),
      ),
      {
        status: response.status,
        headers,
        ...(headers["content-type"] ? { contentType: headers["content-type"] } : {}),
      },
    );
  }).pipe(
    Effect.catch((cause) =>
      Effect.logWarning("mcp-gateway.upstream-failed", {
        cause:
          typeof cause === "object" && cause !== null && "_tag" in cause ? cause._tag : "unknown",
      }).pipe(
        Effect.as(refuse(502, "mcp_upstream_unreachable", "The MCP server couldn't be reached.")),
      ),
    ),
  );
});

const layerPolicyWatch = Layer.effectDiscard(
  Effect.gen(function* () {
    const settings = yield* ServerSettings.ServerSettingsService;
    const gateway = yield* McpGateway.McpGateway;
    yield* (yield* settings.subscribeChanges).pipe(
      Stream.runForEach(() => gateway.settingsChanged),
      Effect.forkScoped,
    );
  }),
);

export const layer = Layer.mergeAll(
  Layer.unwrap(
    makeHandler.pipe(
      Effect.map((handler) =>
        HttpRouter.add("*", `${McpGateway.MCP_GATEWAY_PATH_PREFIX}*`, handler),
      ),
    ),
  ),
  layerPolicyWatch,
).pipe(Layer.provide(FetchHttpClient.layer));
