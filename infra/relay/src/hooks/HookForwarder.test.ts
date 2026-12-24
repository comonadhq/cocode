import * as NodeHttpPlatform from "@effect/platform-node/NodeHttpPlatform";
import * as NodeServices from "@effect/platform-node/NodeServices";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Effect's Crypto has no generateKeyPairSync.
import * as NodeCrypto from "node:crypto";
import * as EffectNodeCrypto from "@effect/platform-node/NodeCrypto";
import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId } from "@cocode/contracts/baseSchemas";
import { RelayApi, RelayHookDeliveryProofPayload } from "@cocode/contracts/relay";
import { RELAY_HOOK_DELIVERY_TYP, verifyRelayJwt } from "@cocode/shared/relayJwt";
import { requirePresent } from "@cocode/shared/testing/requirePresent";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Tracer from "effect/Tracer";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import type * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Etag from "effect/http/Etag";
import * as HttpEffect from "effect/http/HttpEffect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import * as CloudMintSigner from "../auth/CloudMintSigner.ts";
import * as RelayConfiguration from "../Config.ts";
import * as RelayDb from "../db.ts";
import * as EnvironmentLinks from "../environments/EnvironmentLinks.ts";
import * as ManagedEndpointAllocations from "../environments/ManagedEndpointAllocations.ts";
import { RELAY_HTTP_ROUTER_CONFIG, traceRelayHttpRequestWith } from "../http/Api.ts";
import * as RelayHttpApi from "../http/Api.ts";
import * as PgliteRelayDb from "../persistence/pgliteRelayDb.testkit.ts";
import { relayEnvironmentLinks, relayManagedEndpointAllocations } from "../persistence/schema.ts";
import * as HookForwarder from "./HookForwarder.ts";
import * as HeldHooks from "./HeldHooks.ts";
import * as HookInbox from "./HookInbox.ts";
import type { HeldHook } from "./HookInboxStore.ts";

const mintKeys = NodeCrypto.generateKeyPairSync("ed25519", {
  privateKeyEncoding: { format: "pem", type: "pkcs8" },
  publicKeyEncoding: { format: "pem", type: "spki" },
});

const settings: RelayConfiguration.RelayConfiguration["Service"] = {
  relayIssuer: "https://relay.example.test",
  apns: null,
  supabaseIssuer: "https://rlzaoxidibcvuoizoimh.supabase.co/auth/v1",
  supabaseJwksUrl: "https://rlzaoxidibcvuoizoimh.supabase.co/auth/v1/.well-known/jwks.json",
  allowedUserIds: new Set(["11111111-1111-4111-8111-111111111111"]),
  hostedAppUrl: "https://code.comonad.co.uk",
  apnsDeliveryJobSigningSecret: Redacted.make("apns-delivery-secret"),
  cloudMintPrivateKey: Redacted.make(mintKeys.privateKey),
  cloudMintPublicKey: mintKeys.publicKey,
  managedEndpointBaseDomain: "example.test",
  managedEndpointNamespace: "dev",
  managedEndpointConnectorTokenKey: Redacted.make("unused"),
};

const environmentId = "env-hook";
const endpointKey = "0123456789abcdef";
const readyAllocation: ManagedEndpointAllocations.ManagedEndpointAllocation = {
  userId: "user_1",
  environmentId,
  hostname: "env.example.test",
  tunnelId: "tunnel-id",
  tunnelName: `cocoderelay-managedendpoint-dev-${endpointKey}`,
  dnsRecordId: "dns-record-id",
  readyAt: "2026-05-25T00:00:00.000Z",
  tunnelReleasedAt: null,
  connectorToken: null,
  origin: { localHttpHost: "127.0.0.1", localHttpPort: 3773 },
  updatedAt: "2026-05-25T00:00:00.000Z",
  generation: 1,
};

const managedLink = {
  userId: "user_1",
  environmentId: EnvironmentId.make(environmentId),
  label: "Hook env",
  endpoint: {
    httpBaseUrl: "https://env.example.test/",
    wsBaseUrl: "wss://env.example.test/ws",
    providerKind: "cloudflare_tunnel" as const,
  },
  environmentPublicKey: "public-key",
  linkedAt: "2026-05-25T00:00:00.000Z",
  holdWebhooksWhileOffline: false,
};

interface Harness {
  readonly execute?: (
    request: HttpClientRequest.HttpClientRequest,
  ) => Effect.Effect<HttpClientResponse.HttpClientResponse, HttpClientError.HttpClientError>;
  readonly links?: ReadonlyArray<typeof managedLink>;
  readonly allocation?: ManagedEndpointAllocations.ManagedEndpointAllocation | null;
  readonly allow?: (key: string) => boolean;
  readonly allowEndpoint?: (endpointKey: string) => boolean;
  readonly inboxCapacity?: number;
}

function makeInMemoryHookInbox(capacity: number) {
  const byEndpoint = new Map<string, Array<HeldHook & { readonly baseUrl: string }>>();
  const held: Array<HeldHook & { readonly baseUrl: string }> = [];
  const service = HookInbox.HookInbox.of({
    hold: ({ endpointKey, hook, baseUrl }) =>
      Effect.sync(() => {
        if (held.length >= capacity) return false;
        const entry = { ...hook, baseUrl };
        held.push(entry);
        const list = byEndpoint.get(endpointKey) ?? [];
        list.push(entry);
        byEndpoint.set(endpointKey, list);
        return true;
      }),
    wake: ({ endpointKey }) => Effect.sync(() => (byEndpoint.get(endpointKey)?.length ?? 0) > 0),
    clear: ({ endpointKey }) =>
      Effect.sync(() => {
        byEndpoint.delete(endpointKey);
      }),
  });
  return { held, layer: Layer.succeed(HookInbox.HookInbox, service) };
}

function makeHarness(options: Harness = {}) {
  return Effect.gen(function* () {
    const sent: Array<HttpClientRequest.HttpClientRequest> = [];
    const rateLimitKeys: Array<string> = [];
    const inbox = makeInMemoryHookInbox(options.inboxCapacity ?? Infinity);
    const execute =
      options.execute ??
      ((request: HttpClientRequest.HttpClientRequest) =>
        Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            new Response("ok", { status: 200, headers: { "content-type": "text/plain" } }),
          ),
        ));
    const linksToSeed = options.links ?? [managedLink];
    const allocationToSeed =
      options.allocation === undefined ? readyAllocation : options.allocation;
    const seededDb = Layer.effectDiscard(
      Effect.gen(function* () {
        const db = yield* RelayDb.RelayDb;
        if (linksToSeed.length > 0) {
          yield* db.insert(relayEnvironmentLinks).values(
            linksToSeed.map((link) => ({
              userId: link.userId,
              environmentId: link.environmentId,
              environmentLabel: link.label,
              environmentPublicKey: link.environmentPublicKey,
              endpointHttpBaseUrl: link.endpoint.httpBaseUrl,
              endpointWsBaseUrl: link.endpoint.wsBaseUrl,
              endpointProviderKind: link.endpoint.providerKind,
              managedTunnelsEnabled: true,
              holdWebhooksWhileOffline: link.holdWebhooksWhileOffline,
              createdAt: link.linkedAt,
              updatedAt: link.linkedAt,
            })),
          );
        }
        if (allocationToSeed !== null) {
          yield* db.insert(relayManagedEndpointAllocations).values({
            userId: allocationToSeed.userId,
            environmentId: allocationToSeed.environmentId,
            hostname: allocationToSeed.hostname,
            tunnelId: allocationToSeed.tunnelId,
            tunnelName: allocationToSeed.tunnelName,
            dnsRecordId: allocationToSeed.dnsRecordId,
            readyAt: allocationToSeed.readyAt,
            tunnelReleasedAt: allocationToSeed.tunnelReleasedAt,
            origin: allocationToSeed.origin,
            generation: allocationToSeed.generation,
            createdAt: allocationToSeed.updatedAt,
            updatedAt: allocationToSeed.updatedAt,
          });
        }
      }),
    ).pipe(Layer.provideMerge(PgliteRelayDb.layerMigrated));

    const layerForwarder = HookForwarder.layer.pipe(
      Layer.provideMerge(HeldHooks.layer),
      Layer.provide(CloudMintSigner.layer),
      Layer.provide(
        Layer.mergeAll(
          RelayConfiguration.layer(settings),
          EnvironmentLinks.layer,
          ManagedEndpointAllocations.layer,
          Layer.succeed(
            HttpClient.HttpClient,
            HttpClient.make((request) => {
              sent.push(request);
              return execute(request);
            }),
          ),
          inbox.layer,
          EffectNodeCrypto.layer,
          Layer.succeed(HookForwarder.HookRateLimiter, {
            allowHook: (key) =>
              Effect.sync(() => {
                rateLimitKeys.push(key);
                return options.allow ? options.allow(key) : true;
              }),
            allowEndpoint: (key) =>
              Effect.sync(() => (options.allowEndpoint ? options.allowEndpoint(key) : true)),
          }),
        ),
      ),
      Layer.provide(seededDb),
    );
    const handler = yield* HttpRouter.toHttpEffect(
      Layer.mergeAll(
        HttpApiBuilder.layer(HttpApi.make("RelayApi").add(RelayApi.groups.hooks)).pipe(
          Layer.provide(HookForwarder.layerApi.pipe(Layer.provide(layerForwarder))),
          Layer.provide([NodeServices.layer, NodeHttpPlatform.layer, Etag.layerWeak]),
        ),
        RelayHttpApi.layerNotFoundRoute,
        RelayHttpApi.layerCors,
      ),
    ).pipe(Effect.provideService(HttpRouter.RouterConfig, RELAY_HTTP_ROUTER_CONFIG));
    // Use the Workers request path so pre-response handlers apply.
    const send = (request: Request) =>
      Effect.gen(function* () {
        const responseDeferred = yield* Deferred.make<HttpServerResponse.HttpServerResponse>();
        yield* HttpEffect.toHandled(handler, (_request, response) =>
          Deferred.succeed(responseDeferred, response),
        ).pipe(
          Effect.provideService(
            HttpServerRequest.HttpServerRequest,
            HttpServerRequest.fromWeb(request),
          ),
        );
        return yield* Deferred.await(responseDeferred);
      });
    return { sent, rateLimitKeys, held: inbox.held, send, handler };
  });
}

const hookUrl = (path = "hook-1/secret-token", query = "") =>
  `https://relay.test/v1/hooks/${endpointKey}/${path}${query}`;

const readBody = (response: HttpServerResponse.HttpServerResponse) =>
  Effect.promise(() => HttpServerResponse.toWeb(response).arrayBuffer()).pipe(
    Effect.map((buffer) => new Uint8Array(buffer)),
  );
const readJson = (response: HttpServerResponse.HttpServerResponse) =>
  Effect.promise(() => HttpServerResponse.toWeb(response).json());

const requestBytes = (request: HttpClientRequest.HttpClientRequest) =>
  request.body._tag === "Uint8Array" ? request.body.body : new Uint8Array(0);

describe("HookForwarder", () => {
  it.effect("forwards the exact body bytes, query and filtered headers", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const body = new Uint8Array([0, 255, 10, 13, 0x7b, 0x22, 0xc3, 0x28]);
      const response = yield* harness.send(
        new Request(hookUrl("hook-1/tok%2Fen", "?a=1&b=two%20words"), {
          method: "POST",
          headers: {
            "content-type": "application/octet-stream",
            authorization: "Bearer sender-secret",
            "x-hub-signature-256": "sha256=abc",
            cookie: "session=1",
            "cf-connecting-ip": "1.2.3.4",
            "x-forwarded-for": "1.2.3.4",
            "x-real-ip": "1.2.3.4",
            "proxy-authorization": "Basic x",
            connection: "keep-alive",
          },
          body,
        }),
      );
      expect(response.status).toBe(200);
      expect(harness.sent).toHaveLength(1);
      const sent = requirePresent(harness.sent[0]);
      expect(sent.method).toBe("POST");
      expect(sent.url).toBe("https://env.example.test/api/hooks/hook-1/tok%2Fen?a=1&b=two%20words");
      expect(Array.from(requestBytes(sent))).toEqual(Array.from(body));
      expect(sent.headers.authorization).toBe("Bearer sender-secret");
      expect(sent.headers["x-hub-signature-256"]).toBe("sha256=abc");
      expect(sent.headers["content-type"]).toBe("application/octet-stream");
      for (const dropped of [
        "cookie",
        "cf-connecting-ip",
        "x-forwarded-for",
        "x-real-ip",
        "proxy-authorization",
        "connection",
        "host",
      ]) {
        expect(sent.headers[dropped]).toBeUndefined();
      }
      expect(sent.headers["content-length"]).toBe(String(body.length));
      expect(harness.rateLimitKeys).toHaveLength(1);
      expect(harness.rateLimitKeys[0]).toMatch(/^[0-9a-f]{64}$/);
    }).pipe(Effect.scoped),
  );

  it.effect("signs each forward for the environment, replacing any copy a sender sent", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      yield* harness.send(
        new Request(hookUrl("hook-1/tok"), {
          method: "POST",
          headers: { "x-cocode-relay-delivery": "forged", "x-cocode-relay-delivery-id": "forged" },
          body: "{}",
        }),
      );
      const sent = requirePresent(harness.sent[0]);
      const payload = yield* verifyRelayJwt(RelayHookDeliveryProofPayload, {
        publicKey: mintKeys.publicKey,
        token: requirePresent(sent.headers["x-cocode-relay-delivery"]),
        typ: RELAY_HOOK_DELIVERY_TYP,
        issuer: settings.relayIssuer,
        audience: `cocode-env:${environmentId}`,
      }).pipe(Effect.provide(EffectNodeCrypto.layerSignature));
      expect(payload).toMatchObject({
        environmentId,
        hookId: "hook-1",
        deliveryId: sent.headers["x-cocode-relay-delivery-id"],
        receivedAt: sent.headers["x-cocode-relay-received-at"],
      });
      expect(sent.headers["x-cocode-relay-delivery-id"]).not.toBe("forged");
    }).pipe(Effect.scoped),
  );

  it.effect("passes upstream status, body and content-type through", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        execute: (request) =>
          Effect.succeed(
            HttpClientResponse.fromWeb(
              request,
              new Response('{"error":"bad_signature"}', {
                status: 401,
                headers: { "content-type": "application/json", "set-cookie": "x=1" },
              }),
            ),
          ),
      });
      const response = yield* harness.send(new Request(hookUrl(), { method: "GET" }));
      expect(response.status).toBe(401);
      expect(response.headers["content-type"]).toBe("application/json");
      expect(response.headers["set-cookie"]).toBeUndefined();
      expect(response.headers["access-control-allow-origin"]).toBeUndefined();
      expect(response.headers["x-content-type-options"]).toBe("nosniff");
      expect(response.headers["content-security-policy"]).toBe("sandbox; default-src 'none'");
      expect(new TextDecoder().decode(yield* readBody(response))).toBe('{"error":"bad_signature"}');
      expect(harness.sent[0]?.method).toBe("GET");
    }).pipe(Effect.scoped),
  );

  it.effect("rejects bodies over 1 MiB by content-length and while reading", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const declared = yield* harness.send(
        new Request(hookUrl(), {
          method: "POST",
          headers: { "content-length": String(HookForwarder.RELAY_HOOK_MAX_BODY_BYTES + 1) },
          body: "x",
        }),
      );
      expect(declared.status).toBe(413);

      const oversized = new Uint8Array(HookForwarder.RELAY_HOOK_MAX_BODY_BYTES + 1);
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(oversized.subarray(0, 600_000));
          controller.enqueue(oversized.subarray(600_000));
          controller.close();
        },
      });
      const streamed = yield* harness.send(
        new Request(hookUrl(), { method: "POST", body: stream, duplex: "half" } as RequestInit),
      );
      expect(streamed.status).toBe(413);
      expect(yield* readJson(streamed)).toEqual({ error: "payload_too_large" });
      expect(harness.sent).toHaveLength(0);
    }).pipe(Effect.scoped),
  );

  it.effect("forwards only to the link that owns the endpoint key", () =>
    Effect.gen(function* () {
      const intruder = {
        ...managedLink,
        userId: "user_attacker",
        environmentPublicKey: "attacker-key",
        endpoint: { ...managedLink.endpoint, httpBaseUrl: "https://attacker.example.test/" },
      };
      const harness = yield* makeHarness({ links: [intruder, managedLink] });
      const response = yield* harness.send(new Request(hookUrl(), { method: "POST", body: "{}" }));
      expect(response.status).toBe(200);
      expect(harness.sent.map((request) => new URL(request.url).host)).toEqual([
        "env.example.test",
      ]);

      const orphaned = yield* makeHarness({ links: [intruder] });
      const orphanedResponse = yield* orphaned.send(
        new Request(hookUrl(), { method: "POST", body: "{}" }),
      );
      expect(orphanedResponse.status).toBe(404);
      expect(orphaned.sent).toHaveLength(0);
    }).pipe(Effect.scoped),
  );

  it.effect("gives requests with a wrong token their own budget", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      yield* harness.send(
        new Request(hookUrl("hook-1/real-token"), { method: "POST", body: "{}" }),
      );
      yield* harness.send(new Request(hookUrl("hook-1/guessed"), { method: "POST", body: "{}" }));
      expect(new Set(harness.rateLimitKeys).size).toBe(2);
    }).pipe(Effect.scoped),
  );

  it.effect("returns 429 when the hook's budget is spent", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ allow: () => false });
      const response = yield* harness.send(new Request(hookUrl(), { method: "POST" }));
      expect(response.status).toBe(429);
      expect(harness.sent).toHaveLength(0);
    }).pipe(Effect.scoped),
  );

  it.effect("never records the token in the server span", () =>
    Effect.gen(function* () {
      const spans: Array<Tracer.NativeSpan> = [];
      const tracer = Tracer.make({
        span: (options) => {
          const span = new Tracer.NativeSpan(options);
          spans.push(span);
          return span;
        },
      });
      const harness = yield* makeHarness();
      const response = yield* traceRelayHttpRequestWith(
        harness.handler,
        Layer.succeed(Tracer.Tracer, tracer),
      ).pipe(
        Effect.provideService(
          HttpServerRequest.HttpServerRequest,
          HttpServerRequest.fromWeb(
            new Request(hookUrl("hook-1/super-secret-token", "?sig=also-secret"), {
              method: "POST",
              headers: { "x-gitlab-token": "header-secret" },
              body: "{}",
            }),
          ),
        ),
      );
      expect(response.status).toBe(200);
      expect(harness.sent[0]?.url).toContain("super-secret-token");
      yield* Effect.yieldNow;
      const serialized = spans
        .flatMap((span) => [span.name, ...Array.from(span.attributes.values(), String)])
        .join("\n");
      expect(serialized).not.toContain("super-secret-token");
      expect(serialized).not.toContain("also-secret");
      expect(serialized).not.toContain("header-secret");
      const server = spans.find((span) => span.kind === "server");
      expect(server?.attributes.get("url.path")).toBe(`/v1/hooks/${endpointKey}/hook-1/redacted`);

      const recordRequest = Effect.fnUntraced(function* (path: string) {
        spans.length = 0;
        yield* traceRelayHttpRequestWith(
          harness.handler,
          Layer.succeed(Tracer.Tracer, tracer),
        ).pipe(
          Effect.provideService(
            HttpServerRequest.HttpServerRequest,
            HttpServerRequest.fromWeb(
              new Request(`https://relay.test${path}`, { method: "POST", body: "{}" }),
            ),
          ),
        );
        yield* Effect.yieldNow;
        expect(
          spans
            .flatMap((span) => [span.name, ...Array.from(span.attributes.values(), String)])
            .join("\n"),
          path,
        ).not.toContain("super-secret-token");
        return {
          routedToHook: spans.some((span) => span.attributes.has("relay.hook.outcome")),
          urlPath: spans.find((span) => span.kind === "server")?.attributes.get("url.path"),
        };
      });
      for (const path of [
        `/V1/Hooks/${endpointKey}/hook-1/super-secret-token`,
        `//v1/hooks/${endpointKey}/hook-1/super-secret-token`,
        `/v1//hooks/${endpointKey}/hook-1/super-secret-token`,
        `/v1/%68ooks/${endpointKey}/hook-1/super-secret-token`,
        `/v1/hooks//${endpointKey}/hook-1/super-secret-token`,
        `/v1/hooks/${endpointKey}/hook-1/super-secret-token;x=1`,
      ]) {
        const recorded = yield* recordRequest(path);
        expect(recorded.routedToHook, path).toBe(true);
        expect(recorded.urlPath, path).toMatch(/\/hook-1\/redacted$/);
      }
      for (const path of [
        `/v1/hooks/${endpointKey}//super-secret-token`,
        `/v1/hooks/${endpointKey}/hook-1/super-secret-token/extra`,
      ]) {
        const recorded = yield* recordRequest(path);
        expect(recorded.routedToHook, path).toBe(false);
        expect(recorded.urlPath, path).toMatch(new RegExp(`^/v1/hooks/${endpointKey}/redacted`));
      }

      spans.length = 0;
      const failing = yield* makeHarness({
        execute: (request) =>
          Effect.fail(
            new HttpClientError.HttpClientError({
              reason: new HttpClientError.TransportError({ request, cause: new Error("reset") }),
            }),
          ),
      });
      const unavailable = yield* traceRelayHttpRequestWith(
        failing.handler,
        Layer.succeed(Tracer.Tracer, tracer),
      ).pipe(
        Effect.provideService(
          HttpServerRequest.HttpServerRequest,
          HttpServerRequest.fromWeb(
            new Request(hookUrl("hook-1/super-secret-token"), { method: "POST" }),
          ),
        ),
      );
      expect(unavailable.status).toBe(503);
      const failures = spans.flatMap((span) =>
        span.status._tag === "Ended" && Exit.isFailure(span.status.exit)
          ? [`${span.name}: ${Cause.pretty(span.status.exit.cause)}`]
          : [],
      );
      expect(failures.join("\n")).toContain("upstream.sendUpstream: ");
      expect(failures.join("\n")).not.toContain("super-secret-token");
    }).pipe(Effect.scoped),
  );

  describe("holding requests while the environment is offline", () => {
    const offline = (request: HttpClientRequest.HttpClientRequest) =>
      Effect.fail(
        new HttpClientError.HttpClientError({
          reason: new HttpClientError.TransportError({ request, cause: new Error("offline") }),
        }),
      );

    it.effect("holds when cloudflared answers that the local server is down", () =>
      Effect.gen(function* () {
        for (const status of [502, 503, 504, 530]) {
          yield* Effect.gen(function* () {
            const harness = yield* makeHarness({
              links: [{ ...managedLink, holdWebhooksWhileOffline: true }],
              execute: (request) =>
                Effect.succeed(HttpClientResponse.fromWeb(request, new Response("", { status }))),
            });
            const response = yield* harness.send(
              new Request(hookUrl(), { method: "POST", body: "{}" }),
            );
            expect(response.status).toBe(202);
            expect(harness.held).toHaveLength(1);
          }).pipe(Effect.scoped);
        }
      }),
    );

    it.effect("stays a plain proxy when the environment has not opted in", () =>
      Effect.gen(function* () {
        const harness = yield* makeHarness({ execute: offline });
        const response = yield* harness.send(
          new Request(hookUrl(), { method: "POST", body: "{}" }),
        );
        expect(response.status).toBe(503);
        expect(harness.held).toHaveLength(0);
      }).pipe(Effect.scoped),
    );

    it.effect("holds the exact request and answers 202 once opted in", () =>
      Effect.gen(function* () {
        const harness = yield* makeHarness({
          execute: offline,
          links: [{ ...managedLink, holdWebhooksWhileOffline: true }],
        });
        const body = new Uint8Array([0, 255, 10]);
        const response = yield* harness.send(
          new Request(hookUrl("%68ook-1/tok%2Fen", "?a=1"), {
            method: "POST",
            body,
            headers: { "x-cocode-relay-delivery-id": "forged", "x-sig": "s" },
          }),
        );
        expect(response.status).toBe(202);
        const [hook] = harness.held;
        expect(hook?.baseUrl).toBe("https://env.example.test/");
        expect(hook?.rawToken).toBe("tok%2Fen");
        expect(hook?.query).toBe("a=1");
        expect([...(hook?.body ?? [])]).toEqual([0, 255, 10]);
        expect(hook?.headers["x-sig"]).toBe("s");
        expect(hook?.hookKey).toBe("hook-1");
        expect(hook?.headers["x-cocode-relay-delivery-id"]).toBeUndefined();
        expect(hook?.id).not.toBe("forged");
      }).pipe(Effect.scoped),
    );
  });
});
