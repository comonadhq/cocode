import type { EnvironmentId, McpHttpTransport } from "@cocode/contracts";
import { mcpOAuthClientKey } from "@cocode/shared/agentTools";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Base64Url from "effect/encoding/Base64Url";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as KeyedLock from "@cocode/shared/KeyedLock";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import { parseCredentialDestination } from "./mcpUpstreamDestination.ts";

export class McpClientOAuthError extends Schema.TaggedError<McpClientOAuthError>()(
  "McpClientOAuthError",
  {
    server: Schema.String,
    detail: Schema.String,
    untrusted: Schema.optional(Schema.Boolean),
    rejected: Schema.optional(Schema.Boolean),
  },
) {}

const StoredToken = Schema.fromJsonString(
  Schema.Struct({
    accessToken: Schema.String,
    refreshToken: Schema.optional(Schema.String),
    expiresAt: Schema.optional(Schema.Number),
    tokenEndpoint: Schema.String,
    clientId: Schema.String,
    issuedClientSecret: Schema.optional(Schema.String),
    configuredClient: Schema.optional(Schema.Boolean),
    issuer: Schema.String,
    basicAuth: Schema.optional(Schema.Boolean),
    resource: Schema.String,
    url: Schema.String,
  }),
);
type StoredToken = typeof StoredToken.Type;
const decodeStored = Schema.decodeUnknownOption(StoredToken);
const encodeStored = Schema.encodeEffect(StoredToken);
const JsonObject = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown));
const decodeJsonObject = Schema.decodeUnknownOption(JsonObject);
const encodeRegistration = Schema.encodeEffect(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);

export interface McpOAuthServer {
  readonly environmentId: EnvironmentId;
  readonly accountId: string;
  readonly name: string;
  readonly transport: McpHttpTransport;
}

export const grantIdentity = (server: McpOAuthServer) =>
  JSON.stringify([
    server.environmentId,
    server.accountId,
    server.name,
    mcpOAuthClientKey(server.transport),
  ]);

interface Discovery {
  readonly issuer: string;
  readonly authorizationEndpoint: string;
  readonly tokenEndpoint: string;
  readonly registrationEndpoint: string | undefined;
  readonly scopes: ReadonlyArray<string>;
  readonly basicAuthOnly: boolean;
}

interface PendingSignIn {
  readonly owner: string;
  readonly startedAt: number;
  readonly configuredClient: boolean;
  readonly state: string;
  readonly verifier: string;
  readonly redirectUri: string;
  readonly clientId: string;
  readonly issuedClientSecret: string | undefined;
  readonly discovery: Discovery;
  readonly url: string;
}

const REFRESH_MARGIN_MS = 5 * 60_000;
export const MCP_OAUTH_ATTEMPT_TTL_MS = 10 * 60_000;
const OAUTH_ERROR_CODES: ReadonlySet<string> = new Set([
  "invalid_request",
  "invalid_client",
  "invalid_grant",
  "unauthorized_client",
  "unsupported_grant_type",
  "invalid_scope",
  "access_denied",
  "server_error",
  "temporarily_unavailable",
]);
const DISCOVERY_TTL_MS = 10 * 60_000;
const MAX_RESPONSE_BYTES = 256 * 1024;
const TERMINAL_OAUTH_ERRORS: ReadonlySet<string> = new Set(["invalid_grant"]);
const REQUEST_TIMEOUT = "15 seconds";

const stringOf = (value: unknown) => (typeof value === "string" ? value : undefined);

const readCapped = <E>(body: Stream.Stream<Uint8Array, E>) =>
  Effect.suspend(() => {
    const chunks: Array<Uint8Array> = [];
    let size = 0;
    let over = false;
    return body.pipe(
      Stream.takeWhile((chunk) => {
        size += chunk.byteLength;
        over = size > MAX_RESPONSE_BYTES;
        if (!over) chunks.push(chunk);
        return !over;
      }),
      Stream.runDrain,
      Effect.map(() => {
        if (over) return undefined;
        const bytes = new Uint8Array(size);
        let offset = 0;
        for (const chunk of chunks) {
          bytes.set(chunk, offset);
          offset += chunk.byteLength;
        }
        return new TextDecoder().decode(bytes);
      }),
    );
  });

function parsePasted(text: string): URL | undefined {
  for (const candidate of [text.trim(), `http://${text.trim()}`]) {
    if (URL.canParse(candidate)) return new URL(candidate);
  }
  return undefined;
}

const sameIdentifier = (left: string, right: string) =>
  left.replace(/\/$/, "") === right.replace(/\/$/, "");

const configuredSecret = (server: McpOAuthServer) =>
  server.transport.oauth?.clientSecret?.value || undefined;

const configuredIssuerAllowed = (server: McpOAuthServer, issuer: string) => {
  const pinned = server.transport.oauth?.issuer;
  if (pinned !== undefined) return sameIdentifier(pinned, issuer);
  if (configuredSecret(server) === undefined) return true;
  return new URL(issuer).origin === new URL(server.transport.url).origin;
};

const tokenEndpointTrusted = (server: McpOAuthServer, issuer: string, endpoint: string) => {
  const tokenUrl = parseCredentialDestination(endpoint);
  const issuerUrl = parseCredentialDestination(issuer);
  if (tokenUrl === undefined || issuerUrl === undefined) return false;
  const pinned = server.transport.oauth?.tokenEndpoint;
  if (pinned !== undefined) return parseCredentialDestination(pinned)?.href === tokenUrl.href;
  if (configuredSecret(server) === undefined) return true;
  return tokenUrl.origin === issuerUrl.origin;
};

const grantMatches = (
  server: McpOAuthServer,
  grant: {
    readonly configuredClient?: boolean | undefined;
    readonly clientId: string;
    readonly issuer: string;
    readonly tokenEndpoint: string;
  },
) => {
  const configured = server.transport.oauth;
  if (!tokenEndpointTrusted(server, grant.issuer, grant.tokenEndpoint)) return false;
  if (grant.configuredClient !== true) return configured === undefined;
  return configured?.clientId === grant.clientId && configuredIssuerAllowed(server, grant.issuer);
};

function discoveryFrom(
  issuer: string,
  protectedResource: Readonly<Record<string, unknown>> | undefined,
  authServer: Readonly<Record<string, unknown>> | undefined,
): Discovery | null {
  const named = stringOf(authServer?.issuer);
  if (named === undefined || !sameIdentifier(named, issuer)) return null;
  const endpoint = (value: unknown) => {
    const text = stringOf(value);
    return text === undefined ? undefined : parseCredentialDestination(text)?.toString();
  };
  const authorizationEndpoint = endpoint(authServer?.authorization_endpoint);
  const tokenEndpoint = endpoint(authServer?.token_endpoint);
  if (authorizationEndpoint === undefined || tokenEndpoint === undefined) return null;
  const scopes = protectedResource?.scopes_supported;
  const methods = authServer?.token_endpoint_auth_methods_supported;
  return {
    issuer,
    authorizationEndpoint,
    tokenEndpoint,
    registrationEndpoint: endpoint(authServer?.registration_endpoint),
    scopes: Array.isArray(scopes)
      ? scopes.filter((scope): scope is string => typeof scope === "string")
      : [],
    basicAuthOnly:
      methods === undefined ||
      (Array.isArray(methods) &&
        methods.includes("client_secret_basic") &&
        !methods.includes("client_secret_post")),
  };
}

export class McpClientOAuth extends Context.Service<
  McpClientOAuth,
  {
    readonly start: (
      server: McpOAuthServer,
      owner: string,
    ) => Effect.Effect<{ readonly authorizationUrl: string }, McpClientOAuthError>;
    readonly complete: (
      server: McpOAuthServer,
      owner: string,
      callbackUrl: string,
      authorized: Effect.Effect<boolean>,
    ) => Effect.Effect<void, McpClientOAuthError>;
    readonly accessToken: (
      server: McpOAuthServer,
      refused?: string,
    ) => Effect.Effect<string | undefined>;
    readonly holdsToken: (server: McpOAuthServer) => Effect.Effect<boolean>;
    readonly signOut: (server: McpOAuthServer) => Effect.Effect<void, McpClientOAuthError>;
  }
>()("cocode/mcp/McpClientOAuth") {}

const make = Effect.gen(function* () {
  const store = yield* ServerSecretStore.ServerSecretStore;
  const http = yield* HttpClient.HttpClient;
  const digest = yield* Digest.Digest;
  const random = yield* SecureRandom.SecureRandom;
  const pending = new Map<string, PendingSignIn>();
  const discovered = new Map<string, { readonly at: number; readonly value: Discovery | null }>();
  const refreshLock = yield* KeyedLock.make<string>();
  const unsaved = new Map<string, StoredToken>();
  const signOuts = new Map<string, number>();

  const keyOf = (server: McpOAuthServer) =>
    digest
      .digestHex(Digest.sha256, new TextEncoder().encode(grantIdentity(server)))
      .pipe(Effect.map((hex) => `mcp-client-oauth-${hex}`));
  const fail = (server: McpOAuthServer, detail: string) =>
    new McpClientOAuthError({ server: server.name, detail });
  const refuseTrust = (server: McpOAuthServer) =>
    new McpClientOAuthError({
      server: server.name,
      detail: `${server.name} sends its sign-in to a server it doesn't trust. Set its OAuth issuer and token endpoint to trust them.`,
      untrusted: true,
    });
  const randomText = (bytes: number) =>
    random.randomBytes(bytes).pipe(Effect.map(Base64Url.encode));

  const send = (request: HttpClientRequest.HttpClientRequest) =>
    http.execute(HttpClientRequest.acceptJson(request)).pipe(
      Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
      Effect.provideService(HttpClient.TracerPropagationEnabled, false),
      Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
      Effect.flatMap((response) =>
        readCapped(response.stream).pipe(
          Effect.map((text) => ({
            status: response.status,
            body: text === undefined ? undefined : Option.getOrUndefined(decodeJsonObject(text)),
          })),
        ),
      ),
      Effect.timeout(REQUEST_TIMEOUT),
    );

  const challengedMetadata = (resource: URL) =>
    http.execute(HttpClientRequest.get(resource.toString())).pipe(
      Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
      Effect.provideService(HttpClient.TracerPropagationEnabled, false),
      Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
      Effect.timeout(REQUEST_TIMEOUT),
      Effect.map((response) => {
        const challenge = response.headers["www-authenticate"] ?? "";
        const named = /resource_metadata="([^"]+)"/i.exec(challenge)?.[1];
        const url = named === undefined ? undefined : parseCredentialDestination(named);
        return response.status === 401 && url?.origin === resource.origin ? url : undefined;
      }),
      Effect.orElseSucceed(() => undefined),
      Effect.flatMap((url) => (url === undefined ? Effect.undefined : metadata(url.toString()))),
    );

  const metadata = (url: string) =>
    send(HttpClientRequest.get(url)).pipe(
      Effect.map((response) => (response.status === 200 ? response.body : undefined)),
      Effect.orElseSucceed(() => undefined),
    );

  const discover = Effect.fn("McpClientOAuth.discover")(function* (url: string) {
    const now = yield* Clock.currentTimeMillis;
    const cached = discovered.get(url);
    if (cached !== undefined && now - cached.at < DISCOVERY_TTL_MS) return cached.value;
    const resource = parseCredentialDestination(url);
    if (resource === undefined) return null;
    const resourcePath = resource.pathname === "/" ? "" : resource.pathname;
    const protectedResource =
      (yield* metadata(`${resource.origin}/.well-known/oauth-protected-resource${resourcePath}`)) ??
      (yield* metadata(`${resource.origin}/.well-known/oauth-protected-resource`)) ??
      (yield* challengedMetadata(resource));
    const named = stringOf(protectedResource?.resource);
    if (named !== undefined && !sameIdentifier(named, url)) {
      discovered.set(url, { at: now, value: null });
      return null;
    }
    const servers = protectedResource?.authorization_servers;
    const issuerText =
      Array.isArray(servers) && typeof servers[0] === "string" ? servers[0] : resource.origin;
    const issuer = parseCredentialDestination(issuerText);
    if (issuer === undefined) return null;
    const issuerPath = issuer.pathname === "/" ? "" : issuer.pathname;
    const authServer =
      (yield* metadata(`${issuer.origin}/.well-known/oauth-authorization-server${issuerPath}`)) ??
      (yield* metadata(`${issuer.origin}/.well-known/openid-configuration${issuerPath}`)) ??
      (issuerPath === ""
        ? undefined
        : yield* metadata(`${issuer.origin}${issuerPath}/.well-known/openid-configuration`));
    const value = discoveryFrom(issuer.toString(), protectedResource, authServer);
    discovered.set(url, { at: now, value });
    return value;
  });

  const readStored = Effect.fn("McpClientOAuth.readStored")(function* (server: McpOAuthServer) {
    const key = yield* keyOf(server);
    const held = unsaved.get(key);
    const stored =
      held !== undefined
        ? Option.some(held)
        : Option.flatMap(
            yield* store.get(key).pipe(Effect.orElseSucceed(() => Option.none<Uint8Array>())),
            (value) => decodeStored(new TextDecoder().decode(value)),
          );
    return stored.pipe(
      Option.filter((token) => token.url === server.transport.url && grantMatches(server, token)),
    );
  });
  const writeStored = Effect.fn("McpClientOAuth.writeStored")(function* (
    server: McpOAuthServer,
    token: StoredToken,
  ) {
    const text = yield* encodeStored(token);
    yield* store.set(yield* keyOf(server), new TextEncoder().encode(text));
  });
  const forget = (server: McpOAuthServer) =>
    keyOf(server).pipe(
      Effect.tap((key) => Effect.sync(() => unsaved.delete(key))),
      Effect.flatMap(store.remove),
      Effect.ignore,
    );

  const clientSecretOf = (server: McpOAuthServer, token: StoredToken) =>
    token.issuedClientSecret ??
    (token.configuredClient === true ? configuredSecret(server) : undefined);

  const tokenRequest = Effect.fn("McpClientOAuth.tokenRequest")(function* (
    server: McpOAuthServer,
    endpoint: string,
    form: Record<string, string>,
    client: { readonly id: string; readonly secret: string | undefined },
    basicAuthOnly: boolean,
  ) {
    const fields: Record<string, string> = { ...form, client_id: client.id };
    let request = HttpClientRequest.post(endpoint);
    if (client.secret !== undefined) {
      if (basicAuthOnly) {
        request = HttpClientRequest.basicAuth(
          request,
          encodeURIComponent(client.id),
          encodeURIComponent(client.secret),
        );
      } else {
        fields.client_secret = client.secret;
      }
    }
    const response = yield* send(HttpClientRequest.bodyUrlParams(request, fields)).pipe(
      Effect.mapError(() => fail(server, `Couldn't reach ${server.name}'s sign-in server.`)),
    );
    const accessToken = stringOf(response.body?.access_token);
    if (response.status === 200 && accessToken !== undefined) {
      const expiresIn = response.body?.expires_in;
      const refreshToken = stringOf(response.body?.refresh_token);
      const now = yield* Clock.currentTimeMillis;
      return {
        accessToken,
        ...(refreshToken === undefined ? {} : { refreshToken }),
        ...(typeof expiresIn === "number" ? { expiresAt: now + expiresIn * 1000 } : {}),
      };
    }
    const sent = stringOf(response.body?.error);
    const code = sent !== undefined && OAUTH_ERROR_CODES.has(sent) ? sent : "";
    return yield* new McpClientOAuthError({
      server: server.name,
      ...((response.status === 400 || response.status === 401) && TERMINAL_OAUTH_ERRORS.has(code)
        ? { rejected: true }
        : {}),
      detail:
        code === "invalid_client"
          ? `${server.name} didn't accept the client. Check its client ID and secret.`
          : `${server.name} didn't accept the sign-in${code ? ` (${code})` : ""}. Start again.`,
    });
  });

  const register = Effect.fn("McpClientOAuth.register")(function* (
    server: McpOAuthServer,
    endpoint: string,
    redirectUri: string,
  ) {
    const body = yield* encodeRegistration({
      client_name: "CoCode",
      redirect_uris: [redirectUri],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    }).pipe(Effect.orDie);
    const response = yield* send(
      HttpClientRequest.post(endpoint).pipe(HttpClientRequest.bodyText(body, "application/json")),
    ).pipe(Effect.mapError(() => fail(server, `Couldn't reach ${server.name}'s sign-in server.`)));
    const clientId = stringOf(response.body?.client_id);
    if (clientId === undefined) {
      return yield* fail(server, `${server.name} didn't register CoCode as a client.`);
    }
    return { clientId, issuedClientSecret: stringOf(response.body?.client_secret) };
  });

  const start = Effect.fn("McpClientOAuth.start")(function* (
    server: McpOAuthServer,
    owner: string,
  ) {
    const key = yield* keyOf(server);
    const signOutsAtStart = signOuts.get(key) ?? 0;
    const url = server.transport.url;
    const discovery = yield* discover(url);
    if (discovery === null) {
      return yield* fail(server, `${server.name} doesn't offer an OAuth sign-in.`);
    }
    if (!tokenEndpointTrusted(server, discovery.issuer, discovery.tokenEndpoint)) {
      return yield* refuseTrust(server);
    }
    const port = yield* random.intBetween(20_000, 60_000);
    const redirectUri = `http://127.0.0.1:${port}/callback`;
    const registered = server.transport.oauth?.clientId;
    let client: { readonly clientId: string; readonly issuedClientSecret: string | undefined };
    if (registered !== undefined) {
      if (!configuredIssuerAllowed(server, discovery.issuer)) return yield* refuseTrust(server);
      client = { clientId: registered, issuedClientSecret: undefined };
    } else if (discovery.registrationEndpoint !== undefined) {
      client = yield* register(server, discovery.registrationEndpoint, redirectUri);
    } else {
      return yield* fail(
        server,
        `${server.name} needs a client you register with it. Add its client ID (and secret) to the server.`,
      );
    }
    const verifier = yield* randomText(32);
    const state = yield* randomText(16);
    const challenge = Base64Url.encode(
      yield* digest.digest(Digest.sha256, new TextEncoder().encode(verifier)),
    );
    const authorization = new URL(discovery.authorizationEndpoint);
    const params = authorization.searchParams;
    params.set("response_type", "code");
    params.set("client_id", client.clientId);
    params.set("redirect_uri", redirectUri);
    params.set("state", state);
    params.set("code_challenge", challenge);
    params.set("code_challenge_method", "S256");
    params.set("resource", url);
    if (discovery.scopes.length > 0) params.set("scope", discovery.scopes.join(" "));
    if (authorization.hostname.endsWith("google.com")) {
      params.set("access_type", "offline");
      params.set("prompt", "consent");
    }
    const startedAt = yield* Clock.currentTimeMillis;
    if ((signOuts.get(key) ?? 0) !== signOutsAtStart) {
      return yield* fail(server, `Start the sign-in to ${server.name} again.`);
    }
    pending.set(key, {
      owner,
      startedAt,
      configuredClient: registered !== undefined,
      state,
      verifier,
      redirectUri,
      clientId: client.clientId,
      issuedClientSecret: client.issuedClientSecret,
      discovery,
      url,
    });
    return { authorizationUrl: authorization.toString() };
  });

  const complete = Effect.fn("McpClientOAuth.complete")(function* (
    server: McpOAuthServer,
    owner: string,
    callbackUrl: string,
    authorized: Effect.Effect<boolean>,
  ) {
    const key = yield* keyOf(server);
    const attempt = pending.get(key);
    if (attempt?.owner !== owner || !(yield* authorized)) {
      return yield* fail(server, `Start the sign-in to ${server.name} again.`);
    }
    const now = yield* Clock.currentTimeMillis;
    if (
      now - attempt.startedAt > MCP_OAUTH_ATTEMPT_TTL_MS ||
      attempt.url !== server.transport.url ||
      !grantMatches(server, {
        configuredClient: attempt.configuredClient,
        clientId: attempt.clientId,
        issuer: attempt.discovery.issuer,
        tokenEndpoint: attempt.discovery.tokenEndpoint,
      })
    ) {
      if (pending.get(key) === attempt) pending.delete(key);
      return yield* fail(server, `Start the sign-in to ${server.name} again.`);
    }
    const callback = parsePasted(callbackUrl);
    if (callback === undefined) {
      return yield* fail(
        server,
        "That isn't an address. Paste the whole address from your browser.",
      );
    }
    if (
      `${callback.origin}${callback.pathname}` !== attempt.redirectUri ||
      callback.searchParams.get("state") !== attempt.state
    ) {
      return yield* fail(
        server,
        "That address isn't from this sign-in. Paste the address your browser went to after you approved.",
      );
    }
    const code = callback.searchParams.get("code");
    if (code === null) {
      return yield* fail(
        server,
        callback.searchParams.get("error") === "access_denied"
          ? `The sign-in to ${server.name} was declined.`
          : `${server.name} didn't finish the sign-in. Start again.`,
      );
    }
    const granted = yield* tokenRequest(
      server,
      attempt.discovery.tokenEndpoint,
      {
        grant_type: "authorization_code",
        code,
        redirect_uri: attempt.redirectUri,
        code_verifier: attempt.verifier,
        resource: attempt.url,
      },
      {
        id: attempt.clientId,
        secret:
          attempt.issuedClientSecret ??
          (attempt.configuredClient ? configuredSecret(server) : undefined),
      },
      attempt.discovery.basicAuthOnly,
    );
    const grant: StoredToken = {
      ...granted,
      tokenEndpoint: attempt.discovery.tokenEndpoint,
      clientId: attempt.clientId,
      issuer: attempt.discovery.issuer,
      ...(attempt.configuredClient ? { configuredClient: true } : {}),
      ...(attempt.discovery.basicAuthOnly ? { basicAuth: true } : {}),
      ...(attempt.issuedClientSecret === undefined
        ? {}
        : { issuedClientSecret: attempt.issuedClientSecret }),
      resource: attempt.url,
      url: attempt.url,
    };
    yield* refreshLock.withLock(
      key,
      Effect.gen(function* () {
        if (pending.get(key) !== attempt || !(yield* authorized)) {
          return yield* fail(server, `Start the sign-in to ${server.name} again.`);
        }
        yield* writeStored(server, grant).pipe(
          Effect.mapError(() => fail(server, `Couldn't save the sign-in to ${server.name}.`)),
        );
        unsaved.delete(key);
        if (pending.get(key) === attempt) pending.delete(key);
      }),
    );
  });

  const freshToken = (server: McpOAuthServer, refused?: string) =>
    keyOf(server).pipe(
      Effect.flatMap((key) =>
        refreshLock.withLock(
          key,
          Effect.gen(function* () {
            const stored = yield* readStored(server);
            if (Option.isNone(stored)) return undefined;
            const token = stored.value;
            if (unsaved.has(key)) {
              yield* writeStored(server, token).pipe(
                Effect.tap(() => Effect.sync(() => unsaved.delete(key))),
                Effect.ignore,
              );
            }
            const now = yield* Clock.currentTimeMillis;
            const rejected = refused !== undefined && refused === token.accessToken;
            if (
              !rejected &&
              (token.expiresAt === undefined || token.expiresAt - now > REFRESH_MARGIN_MS)
            ) {
              return token;
            }
            if (token.refreshToken === undefined) {
              if (!rejected && token.expiresAt !== undefined && token.expiresAt > now) return token;
              yield* forget(server);
              return undefined;
            }
            const refreshed = yield* tokenRequest(
              server,
              token.tokenEndpoint,
              {
                grant_type: "refresh_token",
                refresh_token: token.refreshToken,
                resource: token.resource,
              },
              { id: token.clientId, secret: clientSecretOf(server, token) },
              token.basicAuth === true,
            ).pipe(Effect.result);
            if (refreshed._tag === "Failure") {
              const after = yield* Clock.currentTimeMillis;
              const usable =
                !rejected && token.expiresAt !== undefined && token.expiresAt > after
                  ? token
                  : undefined;
              if (refreshed.failure.rejected === true && usable === undefined) {
                yield* forget(server);
              }
              return usable;
            }
            const { expiresAt: _previous, ...kept } = token;
            const next: StoredToken = {
              ...kept,
              ...refreshed.success,
              refreshToken: refreshed.success.refreshToken ?? token.refreshToken,
            };
            yield* writeStored(server, next).pipe(
              Effect.tap(() => Effect.sync(() => unsaved.delete(key))),
              Effect.catch(() =>
                Effect.sync(() => unsaved.set(key, next)).pipe(
                  Effect.andThen(
                    Effect.logWarning("mcp-client-oauth.save-failed", { server: server.name }),
                  ),
                ),
              ),
            );
            return next;
          }),
        ),
      ),
    );

  const accessToken = Effect.fn("McpClientOAuth.accessToken")(function* (
    server: McpOAuthServer,
    refused?: string,
  ) {
    return (yield* freshToken(server, refused))?.accessToken;
  });

  const holdsToken = Effect.fn("McpClientOAuth.holdsToken")(function* (server: McpOAuthServer) {
    const stored = yield* readStored(server);
    if (Option.isNone(stored)) return false;
    const { expiresAt, refreshToken } = stored.value;
    return (
      refreshToken !== undefined ||
      expiresAt === undefined ||
      expiresAt > (yield* Clock.currentTimeMillis)
    );
  });

  const signOut = Effect.fn("McpClientOAuth.signOut")(function* (server: McpOAuthServer) {
    const key = yield* keyOf(server);
    yield* refreshLock.withLock(
      key,
      Effect.gen(function* () {
        signOuts.set(key, (signOuts.get(key) ?? 0) + 1);
        pending.delete(key);
        yield* store
          .remove(key)
          .pipe(Effect.mapError(() => fail(server, `Couldn't sign out of ${server.name}.`)));
        unsaved.delete(key);
      }),
    );
  });

  return McpClientOAuth.of({ start, complete, accessToken, holdsToken, signOut });
});

export const layer = Layer.effect(McpClientOAuth, make).pipe(Layer.provide(FetchHttpClient.layer));
