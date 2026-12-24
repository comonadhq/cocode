import {
  AuthMcpApprovalError,
  AuthMcpAuthorizationRequest,
  AuthMcpClientAccess,
  AuthMcpClientRegistration,
  AuthMcpRegistrationError,
  mcpClientScopes,
} from "@cocode/contracts/auth";
import {
  type EnvironmentCloudLinkStateResult,
  EnvironmentHttpApi,
} from "@cocode/contracts/environmentHttp";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as HttpEffect from "effect/http/HttpEffect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

import * as CloudLink from "../cloud/CloudLink.ts";
import * as McpClients from "./McpClients.ts";
import * as McpOAuth from "./McpOAuth.ts";
import { renderErrorPage } from "./mcpOAuthHtml.ts";

const PAGE_HEADERS = {
  "content-security-policy":
    "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
  "x-frame-options": "DENY",
  "cache-control": "no-store",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
};

// OAuth responses contain credentials and must not be cached.
const noStore = HttpEffect.appendPreResponseHandler((_request, response) =>
  Effect.succeed(
    HttpServerResponse.setHeaders(response, { "cache-control": "no-store", pragma: "no-cache" }),
  ),
);

const requestUrls = Effect.map(HttpServerRequest.HttpServerRequest, McpOAuth.requestUrls);
const decodeAuthorizationRequest = Schema.decodeEffect(AuthMcpAuthorizationRequest);
// Decoded by the handler so malformed metadata gets the RFC 7591 error, not HttpApi's empty 400.
const decodeClientRegistration = Schema.decodeUnknownEffect(
  Schema.fromJsonString(AuthMcpClientRegistration),
);

/**
 * An unverified client or redirect is reported, never redirected; any other problem goes back to
 * the agent through its (verified) redirect URI.
 */
const forwardedAuthorization =
  /* Request instrumentation already owns the span; keep this helper in that context. */
  Effect.fnUntraced(function* (
    oauth: McpOAuth.McpOAuth["Service"],
    request: AuthMcpAuthorizationRequest,
  ) {
    const urls = yield* requestUrls;
    return yield* oauth.validateAuthorization({ urls, request }).pipe(
      Effect.catchTags({
        McpOAuthPageError: (error) =>
          Effect.fail(new AuthMcpApprovalError({ message: error.description })),
        McpOAuthRedirectError: (error) =>
          Effect.succeed({ redirectTo: McpOAuth.redirectForError(error, urls.issuer) }),
      }),
    );
  });

export type McpOAuthCloudLinkState = Pick<
  EnvironmentCloudLinkStateResult,
  "linked" | "linkRevoked" | "tunnelHostname"
>;

const layerWithOriginCheck = <E = never>(
  ownsManagedOrigin: (origin: string) => Effect.Effect<boolean, E>,
) =>
  HttpApiBuilder.group(
    EnvironmentHttpApi,
    "mcpOAuth",
    Effect.fnUntraced(function* (handlers) {
      const oauth = yield* McpOAuth.McpOAuth;
      const mcpClients = yield* McpClients.McpClients;
      const protectedResource = () =>
        requestUrls.pipe(Effect.map(McpOAuth.protectedResourceMetadata));

      return handlers
        .handle("protectedResource", protectedResource)
        .handle("mcpProtectedResource", protectedResource)
        .handle("authorizationServer", () =>
          requestUrls.pipe(Effect.map(McpOAuth.authorizationServerMetadata)),
        )
        .handleRaw("register", ({ request }) =>
          request.text.pipe(
            Effect.orDie,
            Effect.flatMap(decodeClientRegistration),
            Effect.tapError((cause) =>
              Effect.logDebug("Rejected invalid MCP OAuth client registration metadata", { cause }),
            ),
            Effect.mapError(
              () =>
                new AuthMcpRegistrationError({
                  error: "invalid_client_metadata",
                  error_description: "The client registration metadata is invalid.",
                }),
            ),
            Effect.flatMap(oauth.register),
            Effect.map((client) => ({
              client_id: client.clientId,
              client_name: client.name,
              redirect_uris: client.redirectUris,
              grant_types: client.peerLink
                ? (["authorization_code"] as const)
                : (["authorization_code", "refresh_token"] as const),
              response_types: ["code" as const],
              token_endpoint_auth_method: "none" as const,
            })),
            Effect.tap(() => noStore),
          ),
        )
        .handleRaw("authorize", ({ request }) =>
          Effect.gen(function* () {
            const urls = yield* requestUrls;
            const url = new URL(request.url, urls.issuer);
            const authorizationRequest = yield* decodeAuthorizationRequest(
              Object.fromEntries(url.searchParams),
            ).pipe(Effect.orDie);
            const authorization = yield* oauth
              .authorizationPage({
                urls,
                request: authorizationRequest,
                ownsManagedOrigin,
              })
              .pipe(Effect.result);
            const headers = { "cache-control": "no-store", "referrer-policy": "no-referrer" };
            if (Result.isSuccess(authorization)) {
              return HttpServerResponse.redirect(authorization.success, { headers });
            }
            const error = authorization.failure;
            return error._tag === "McpOAuthPageError"
              ? HttpServerResponse.text(renderErrorPage(error.description), {
                  status: 400,
                  contentType: "text/html; charset=utf-8",
                  headers: PAGE_HEADERS,
                })
              : HttpServerResponse.redirect(McpOAuth.redirectForError(error, urls.issuer), {
                  headers,
                });
          }),
        )
        .handle("approval", ({ payload, request }) =>
          Effect.gen(function* () {
            const resolved = yield* forwardedAuthorization(oauth, payload);
            if ("redirectTo" in resolved) return resolved;
            const urls = yield* requestUrls;
            const session = yield* oauth.approvingSession(request, resolved);
            yield* noStore;
            return {
              clientName: resolved.client.name,
              clientId: resolved.client.clientId,
              redirectHost: new URL(resolved.redirectUri).host,
              environmentHost: new URL(urls.issuer).host,
              grantDays: Duration.toDays(McpClients.mcpGrantTtl(resolved.client.peerLink)),
              ...(oauth.runtimeModeCeiling === undefined
                ? {}
                : { runtimeModeCeiling: oauth.runtimeModeCeiling }),
              ...(session === undefined
                ? {}
                : {
                    csrfToken: session.csrfToken,
                    oneClickAccess: AuthMcpClientAccess.literals.filter((access) =>
                      mcpClientScopes(access).every((scope) => session.scopes.includes(scope)),
                    ),
                  }),
            };
          }),
        )
        .handle("decision", ({ payload, request }) =>
          Effect.gen(function* () {
            const resolved = yield* forwardedAuthorization(oauth, payload.authorization);
            if ("redirectTo" in resolved) return resolved;
            yield* noStore;
            const { decision } = payload;
            if (decision._tag === "deny") return { redirectTo: oauth.deny(resolved) };
            return yield* oauth.approve({ request, authorization: resolved, decision }).pipe(
              Effect.map((redirectTo) => ({ redirectTo })),
              Effect.mapError((error) => new AuthMcpApprovalError({ message: error.message })),
            );
          }),
        )
        .handle("token", ({ payload, request }) =>
          Effect.gen(function* () {
            yield* noStore;
            return yield* oauth.exchangeCode({ request, urls: yield* requestUrls, token: payload });
          }),
        )
        .handle("revoke", ({ payload }) =>
          Effect.gen(function* () {
            yield* noStore;
            // RFC 7009 §2.2: an unknown or already revoked token gets the same 200 as a revoked one.
            if (payload.token === undefined) return;
            yield* mcpClients.revokeToken(Redacted.value(payload.token)).pipe(Effect.orDie);
          }),
        );
    }),
  );

export const layerWithLinkState = <E = never>(
  readLinkState: () => Effect.Effect<McpOAuthCloudLinkState, E>,
) =>
  layerWithOriginCheck((origin) =>
    readLinkState().pipe(
      Effect.map(
        (state) =>
          state.linked && !state.linkRevoked && state.tunnelHostname === new URL(origin).hostname,
      ),
    ),
  );

export const layer = Layer.unwrap(
  Effect.map(CloudLink.CloudLink, (cloudLink) =>
    layerWithOriginCheck((origin) => cloudLink.ownsManagedOrigin(origin)),
  ),
);
