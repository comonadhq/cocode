import {
  RelayClientAuth,
  RelayClientPrincipal,
  RelayListDevicesResponse,
  type RelayClientDeviceRecord,
  type RelayManagedEndpoint,
} from "@cocode/contracts/relay";
import * as HostRequests from "../environments/HostRequests.ts";
import * as EnvironmentLinker from "../environments/EnvironmentLinker.ts";
import * as RelayTokens from "../auth/RelayTokens.ts";
import * as CloudMintSigner from "../auth/CloudMintSigner.ts";
import * as Devices from "../agentActivity/Devices.ts";
import * as AgentActivityRows from "../agentActivity/AgentActivityRows.ts";
import * as LiveActivities from "../agentActivity/LiveActivities.ts";
import * as MobileRegistrations from "../agentActivity/MobileRegistrations.ts";
import * as DeliveryAttempts from "../agentActivity/DeliveryAttempts.ts";
import * as ApnsClient from "../agentActivity/ApnsClient.ts";
import * as ApnsProviderTokens from "../agentActivity/ApnsProviderTokens.ts";
import * as ApnsDeliveryQueue from "../agentActivity/ApnsDeliveryQueue.ts";
import * as ApnsDeliveries from "../agentActivity/ApnsDeliveries.ts";
import * as FcmClient from "../agentActivity/FcmClient.ts";
import * as FcmAssertionSigner from "../agentActivity/FcmAssertionSigner.ts";
import * as FcmDeliveryQueueSender from "../agentActivity/FcmDeliveryQueueSender.ts";
import * as FcmDeliveries from "../agentActivity/FcmDeliveries.ts";
import * as WebCrypto from "../WebCrypto.ts";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Effect's Crypto has no generateKeyPairSync.
import * as NodeCrypto from "node:crypto";
import * as NodeHttpPlatform from "@effect/platform-node/NodeHttpPlatform";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  exportJWK,
  exportPKCS8,
  exportSPKI,
  generateKeyPair,
  importJWK,
  SignJWT,
  type JWTVerifyGetKey,
} from "jose";
import * as NodeCryptoLayer from "@effect/platform-node/NodeCrypto";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Predicate from "effect/Predicate";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";
import * as Etag from "effect/http/Etag";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpEffect from "effect/http/HttpEffect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import { EnvironmentId } from "@cocode/contracts/baseSchemas";
import * as Sc from "@cocode/contracts/sharedContext";
import {
  RELAY_CLOUD_MINT_KEYS_PATH,
  RelayEnvironmentAuth,
  RelayEnvironmentPrincipal,
  RelayApi,
  RelayEnvironmentLinkUnavailableError,
  RelayEnvironmentLinkRequest,
} from "@cocode/contracts/relay";
import { relayRequestFailureDetail } from "@cocode/client-runtime/relay";
import {
  RELAY_ACTIVITY_PUBLISH_TYP,
  RELAY_MANAGED_TUNNEL_RECOVERY_TYP,
  RELAY_MCP_CLIENTS_PUBLISH_TYP,
  signRelayJwt,
} from "@cocode/shared/relayJwt";

import {
  RELAY_HTTP_ROUTER_CONFIG,
  recoverEnvironmentTunnelRecord,
  registerEnvironmentTunnelRecovery,
  unlinkEnvironmentRecord,
  verifyRelayClientBearerToken,
  verifyEnvironmentTunnelRecoveryProof,
} from "./Api.ts";
import * as RelayHttpApi from "./Api.ts";
import * as DocsPage from "./docsPage.ts";
import * as RelayConfiguration from "../Config.ts";
import * as RelayDb from "../db.ts";
import * as SharedContextLedger from "../sharedContext/SharedContextLedger.ts";
import * as SharedContextHttp from "../sharedContext/http.ts";
import * as EnvironmentBinding from "../sharedContext/EnvironmentBinding.ts";
import * as EnvironmentCredentials from "../environments/EnvironmentCredentials.ts";
import * as HeldHooks from "../hooks/HeldHooks.ts";
import * as HookInbox from "../hooks/HookInbox.ts";
import type { HeldHook } from "../hooks/HookInboxStore.ts";
import * as EnvironmentLinks from "../environments/EnvironmentLinks.ts";
import * as ManagedEndpointAllocations from "../environments/ManagedEndpointAllocations.ts";
import * as ManagedEndpointConnectorTokens from "../environments/ManagedEndpointConnectorTokens.ts";
import * as ManagedEndpointProvider from "../environments/ManagedEndpointProvider.ts";
import * as ManagedTunnelLimits from "../environments/ManagedTunnelLimits.ts";
import * as AgentActivityPublisher from "../agentActivity/AgentActivityPublisher.ts";
import * as EnvironmentPublishSignatures from "../environments/EnvironmentPublishSignatures.ts";
import * as McpClientSnapshots from "../mcpClients/McpClientSnapshots.ts";
import * as DpopProofs from "../auth/DpopProofs.ts";
import * as PgliteRelayDb from "../persistence/pgliteRelayDb.testkit.ts";
import { relayEnvironmentLinks, relayMcpClientSnapshots } from "../persistence/schema.ts";

const ALLOWED_USER_ID = "11111111-1111-4111-8111-111111111111";

const relayCloudMintKeys = NodeCrypto.generateKeyPairSync("ed25519", {
  privateKeyEncoding: { format: "pem", type: "pkcs8" },
  publicKeyEncoding: { format: "pem", type: "spki" },
});

const relaySettings: RelayConfiguration.RelayConfiguration["Service"] = {
  relayIssuer: "https://relay.example.test",
  apns: {
    teamId: "apns-team",
    keyId: "apns-key",
    privateKey: Redacted.make("apns-private-key"),
    bundleId: "com.example.cocode",
    environment: "sandbox",
  },
  supabaseIssuer: "https://rlzaoxidibcvuoizoimh.supabase.co/auth/v1",
  supabaseJwksUrl: "https://rlzaoxidibcvuoizoimh.supabase.co/auth/v1/.well-known/jwks.json",
  allowedUserIds: new Set(["11111111-1111-4111-8111-111111111111"]),
  hostedAppUrl: "https://code.comonad.co.uk",
  apnsDeliveryJobSigningSecret: Redacted.make("apns-delivery-secret"),
  cloudMintPrivateKey: Redacted.make(relayCloudMintKeys.privateKey),
  cloudMintPublicKey: relayCloudMintKeys.publicKey,
  managedEndpointBaseDomain: undefined,
  managedEndpointNamespace: undefined,
  managedEndpointConnectorTokenKey: Redacted.make("unused"),
};

const managedRelaySettings: RelayConfiguration.RelayConfiguration["Service"] = {
  ...relaySettings,
  managedEndpointBaseDomain: "example.test",
  managedEndpointNamespace: "dev",
};

const encodeLinkRequest = Schema.encodeEffect(Schema.fromJsonString(RelayEnvironmentLinkRequest));
const decodeLinkUnavailableError = Schema.decodeUnknownEffect(RelayEnvironmentLinkUnavailableError);
const decodeListDevicesResponse = Schema.decodeUnknownEffect(RelayListDevicesResponse);
const decodeAccountId = Schema.decodeSync(Sc.AccountId);
const decodeDirectAccountControlEnvelope = Schema.decodeSync(Sc.DirectAccountControlEnvelope);

function makeInMemoryHookInbox(options?: { readonly shouldFailClear?: () => boolean }) {
  const held = new Map<string, Array<HeldHook>>();
  const cleared: Array<string> = [];
  const layer = Layer.succeed(
    HookInbox.HookInbox,
    HookInbox.HookInbox.of({
      hold: ({ endpointKey, hook }) =>
        Effect.sync(() => {
          const entries = held.get(endpointKey) ?? [];
          entries.push(hook);
          held.set(endpointKey, entries);
          return true;
        }),
      wake: ({ endpointKey }) => Effect.sync(() => (held.get(endpointKey)?.length ?? 0) > 0),
      clear: ({ endpointKey }) =>
        options?.shouldFailClear?.()
          ? Effect.fail(
              new HookInbox.HookInboxError({
                operation: "clear",
                endpointKey,
                cause: new Error("unavailable"),
              }),
            )
          : Effect.sync(() => {
              held.delete(endpointKey);
              cleared.push(endpointKey);
            }),
    }),
  );
  return { held, cleared, layer };
}

function makeInMemoryManagedEndpointClients(options?: {
  readonly shouldFailDeleteTunnel?: () => boolean;
}) {
  let nextTunnelNumber = 1;
  let nextDnsNumber = 1;
  const tunnels = new Map<
    string,
    {
      readonly id: string;
      readonly name: string;
      ingress: ReadonlyArray<{
        readonly hostname?: string | null;
        readonly path?: string | null;
        readonly service: string;
      }>;
      readonly token: string;
    }
  >();
  const dnsRecords = new Map<string, { readonly id: string; name: string; content: string }>();
  const createdTunnelIds: Array<string> = [];

  const tunnelNotFound = (
    operation: "get" | "put-configuration" | "get-configuration" | "get-token" | "delete",
    tunnelId: string,
  ) =>
    new ManagedEndpointProvider.ManagedEndpointTunnelClientError({
      operation,
      tunnelId,
      cause: { _tag: "TunnelNotFound", status: 404 },
    });

  const layerTunnel = ManagedEndpointProvider.layerTunnelClient(
    ManagedEndpointProvider.ManagedEndpointTunnelClient.of({
      get: (tunnelId) =>
        Effect.suspend(() => {
          const entry = tunnels.get(tunnelId);
          return entry
            ? Effect.succeed({ id: entry.id, name: entry.name, status: "healthy" })
            : Effect.fail(tunnelNotFound("get", tunnelId));
        }),
      list: (request) =>
        Effect.sync(() => ({
          result: [...tunnels.values()]
            .filter(
              (entry) =>
                (request.name === undefined || entry.name === request.name) &&
                (request.includePrefix === undefined ||
                  entry.name.startsWith(request.includePrefix)),
            )
            .map((entry) => ({ id: entry.id, name: entry.name, status: "healthy" })),
        })),
      create: (request) =>
        Effect.sync(() => {
          const id = `tunnel-${nextTunnelNumber++}`;
          const entry = { id, name: request.name, ingress: [], token: `token-${id}` };
          tunnels.set(id, entry);
          createdTunnelIds.push(id);
          return { id, name: entry.name, status: "healthy" };
        }),
      putConfiguration: (tunnelId, config) =>
        Effect.suspend(() => {
          const entry = tunnels.get(tunnelId);
          if (!entry) return Effect.fail(tunnelNotFound("put-configuration", tunnelId));
          entry.ingress = config.ingress;
          return Effect.void;
        }),
      getConfiguration: (tunnelId) =>
        Effect.suspend(() => {
          const entry = tunnels.get(tunnelId);
          return entry
            ? Effect.succeed({ ingress: entry.ingress })
            : Effect.fail(tunnelNotFound("get-configuration", tunnelId));
        }),
      getToken: (tunnelId) =>
        Effect.suspend(() => {
          const entry = tunnels.get(tunnelId);
          return entry
            ? Effect.succeed(entry.token)
            : Effect.fail(tunnelNotFound("get-token", tunnelId));
        }),
      delete: (tunnelId) =>
        Effect.suspend(() => {
          if (options?.shouldFailDeleteTunnel?.()) {
            return Effect.fail(
              new ManagedEndpointProvider.ManagedEndpointTunnelClientError({
                operation: "delete",
                tunnelId,
                cause: new Error("unavailable"),
              }),
            );
          }
          tunnels.delete(tunnelId);
          return Effect.void;
        }),
      disconnect: () => Effect.die("unexpected tunnel disconnect"),
    }),
  );

  const layerDns = ManagedEndpointProvider.layerDnsClient(
    ManagedEndpointProvider.ManagedEndpointDnsClient.of({
      listRecords: (hostname) =>
        Effect.sync(() =>
          [...dnsRecords.values()]
            .filter((record) => record.name === hostname)
            .map((record) => ({ id: record.id })),
        ),
      createRecord: (request) =>
        Effect.sync(() => {
          const id = `dns-${nextDnsNumber++}`;
          dnsRecords.set(id, { id, name: request.name, content: request.content });
          return { id };
        }),
      updateRecord: (dnsRecordId, request) =>
        Effect.sync(() => {
          dnsRecords.set(dnsRecordId, {
            id: dnsRecordId,
            name: request.name,
            content: request.content,
          });
        }),
      deleteRecord: (dnsRecordId) =>
        Effect.sync(() => {
          dnsRecords.delete(dnsRecordId);
        }),
    }),
  );

  return {
    tunnels,
    dnsRecords,
    createdTunnelIds,
    layer: Layer.merge(layerTunnel, layerDns),
  };
}

function makeRelayRuntimeLayer(options?: {
  readonly settings?: RelayConfiguration.RelayConfiguration["Service"];
  readonly hookInbox?: ReturnType<typeof makeInMemoryHookInbox>;
  readonly managedEndpointClients?: ReturnType<typeof makeInMemoryManagedEndpointClients>;
  readonly allowPublish?: (key: string) => boolean;
}) {
  const settings = options?.settings ?? relaySettings;
  const hookInbox = options?.hookInbox ?? makeInMemoryHookInbox();
  const managedEndpointClients =
    options?.managedEndpointClients ?? makeInMemoryManagedEndpointClients();
  const apnsQueue: Array<unknown> = [];
  const fcmQueue: Array<unknown> = [];

  const layerBase = Layer.mergeAll(
    Layer.succeed(RelayConfiguration.RelayConfiguration, settings),
    PgliteRelayDb.layerMigrated,
    NodeServices.layer,
    NodeCryptoLayer.layer,
    FetchHttpClient.layer,
    Layer.succeed(WebCrypto.WebCrypto, { subtle: globalThis.crypto.subtle }),
    hookInbox.layer,
    managedEndpointClients.layer,
    Layer.succeed(AgentActivityPublisher.AgentActivityPublishRateLimiter, {
      allow: (key) => Effect.sync(() => options?.allowPublish?.(key) ?? true),
    }),
    Layer.succeed(ApnsDeliveryQueue.ApnsDeliveryQueueSender, {
      send: (body) =>
        Effect.sync(() => {
          apnsQueue.push(body);
        }),
    }),
    Layer.succeed(FcmDeliveryQueueSender.FcmDeliveryQueueSender, {
      send: (body) =>
        Effect.sync(() => {
          fcmQueue.push(body);
        }),
    }),
  );

  return Layer.empty.pipe(
    Layer.provideMerge(MobileRegistrations.layer),
    Layer.provideMerge(AgentActivityPublisher.layer),
    Layer.provideMerge(
      HostRequests.layer.pipe(
        Layer.provide(
          Layer.mergeAll(HostRequests.layerStore, HostRequests.layerSupabaseAccountAddresses),
        ),
      ),
    ),
    Layer.provideMerge(EnvironmentLinker.layer),
    Layer.provideMerge(
      Layer.mergeAll(
        EnvironmentPublishSignatures.layer,
        McpClientSnapshots.layer,
        HeldHooks.layer,
        SharedContextLedger.layer,
      ),
    ),
    Layer.provideMerge(ManagedEndpointProvider.layer),
    Layer.provideMerge(DpopProofs.layer),
    Layer.provideMerge(ApnsDeliveries.layer),
    Layer.provideMerge(
      FcmDeliveries.layer.pipe(
        Layer.provideMerge(FcmClient.layer.pipe(Layer.provide(FcmAssertionSigner.layer))),
      ),
    ),
    Layer.provideMerge(ApnsClient.layer.pipe(Layer.provideMerge(ApnsProviderTokens.layer))),
    Layer.provideMerge(ApnsDeliveryQueue.layer),
    Layer.provideMerge(Layer.mergeAll(AgentActivityRows.layer, Devices.layer)),
    Layer.provideMerge(EnvironmentCredentials.layer),
    Layer.provideMerge(
      Layer.mergeAll(
        EnvironmentLinks.layer,
        ManagedEndpointAllocations.layer,
        ManagedEndpointConnectorTokens.layer,
        ManagedTunnelLimits.layer,
      ),
    ),
    Layer.provideMerge(LiveActivities.layer),
    Layer.provideMerge(DeliveryAttempts.layer),
    Layer.provideMerge(RelayTokens.layer.pipe(Layer.provideMerge(CloudMintSigner.layer))),
    Layer.provideMerge(layerBase),
  );
}

const layerTestClientAuth = (userId = "user-1", token = "test-token") =>
  Layer.succeed(RelayClientAuth, {
    clientBearer: (effect) =>
      Effect.provideService(effect, RelayClientPrincipal, { userId, token }),
  });

const buildClientApiEffect = HttpRouter.toHttpEffect(
  HttpApiBuilder.layer(HttpApi.make("RelayApi").add(RelayApi.groups.client)).pipe(
    Layer.provide(RelayHttpApi.layerClientApi),
    Layer.provide([NodeHttpPlatform.layer, Etag.layerWeak]),
  ),
);

describe("managed endpoint provisioning errors", () => {
  it.effect("returns the failed stage without exposing provider secrets through HTTP", () => {
    let traceId = "";
    const linkerOverride = Layer.succeed(
      EnvironmentLinker.EnvironmentLinker,
      EnvironmentLinker.EnvironmentLinker.of({
        link: () =>
          Effect.gen(function* () {
            traceId = (yield* Effect.currentSpan.pipe(Effect.orDie)).traceId;
            return yield* new ManagedEndpointProvider.ManagedEndpointProvisioningFailed({
              userId: "user-1",
              environmentId: "environment-1",
              stage: "ensure-tunnel",
              tunnelId: "private-tunnel-id",
              cause: new Error("private-provider-token"),
            });
          }),
      }),
    );

    return Effect.gen(function* () {
      const httpEffect = yield* buildClientApiEffect;
      const payload = yield* encodeLinkRequest({
        proof: "test-proof",
        notificationsEnabled: false,
        liveActivitiesEnabled: false,
        managedTunnelsEnabled: true,
      });
      const response = yield* sendRelayRequest(
        httpEffect,
        new Request("https://relay.example.test/v1/client/environment-links", {
          method: "POST",
          headers: {
            authorization: "Bearer test-token",
            "content-type": "application/json",
          },
          body: payload,
        }),
      );
      const web = HttpServerResponse.toWeb(response);
      expect(web.status).toBe(503);
      const body = yield* Effect.promise(() => web.json());
      expect(body).toEqual({
        _tag: "RelayEnvironmentLinkUnavailableError",
        code: "environment_link_unavailable",
        reason: "managed_endpoint_provisioning_failed",
        provisioningStage: "ensure-tunnel",
        traceId,
      });
      const error = yield* decodeLinkUnavailableError(body);
      expect(relayRequestFailureDetail({ relayError: error })).toBe(
        "Relay cannot provision the managed endpoint (managed_endpoint_provisioning_failed). Failed stage: ensure-tunnel.",
      );
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.merge(linkerOverride, layerTestClientAuth()).pipe(
          Layer.provideMerge(makeRelayRuntimeLayer()),
        ),
      ),
    );
  });
});

describe("device listing compatibility", () => {
  it.effect("keeps v1 iOS-only while v2 returns every platform for the same account", () => {
    const preferences = {
      notificationsEnabled: true,
      liveActivitiesEnabled: true,
      notifyOnApproval: true,
      notifyOnInput: true,
      notifyOnCompletion: true,
      notifyOnFailure: true,
    };
    const iphone: RelayClientDeviceRecord = {
      deviceId: "iphone",
      label: "iPhone",
      platform: "ios",
      iosMajorVersion: 18,
      androidApiLevel: null,
      appVersion: "1.0.0",
      notifications: {
        enabled: true,
        notifyOnApproval: true,
        notifyOnInput: true,
        notifyOnCompletion: true,
        notifyOnFailure: true,
      },
      liveActivities: { enabled: true },
      updatedAt: "2026-09-09T00:00:00.000Z",
    };
    const android: RelayClientDeviceRecord = {
      ...iphone,
      deviceId: "android",
      label: "Android",
      platform: "android",
      iosMajorVersion: null,
      androidApiLevel: 36,
    };

    return Effect.gen(function* () {
      yield* TestClock.setTime(DateTime.makeUnsafe("2026-09-09T00:00:00.000Z").epochMilliseconds);
      const devicesService = yield* Devices.Devices;
      yield* devicesService.register({
        userId: "user-1",
        registration: {
          deviceId: "iphone",
          label: "iPhone",
          platform: "ios",
          iosMajorVersion: 18,
          appVersion: "1.0.0",
          pushToken: "ios-push-token",
          preferences,
        },
      });
      yield* devicesService.register({
        userId: "user-1",
        registration: {
          deviceId: "android",
          label: "Android",
          platform: "android",
          androidApiLevel: 36,
          appVersion: "1.0.0",
          pushToken: "android-push-token",
          preferences,
        },
      });
      yield* devicesService.register({
        userId: "user-2",
        registration: {
          deviceId: "other-iphone",
          label: "Other iPhone",
          platform: "ios",
          iosMajorVersion: 18,
          appVersion: "1.0.0",
          pushToken: "other-push-token",
          preferences,
        },
      });

      const httpEffect = yield* buildClientApiEffect;
      for (const [version, devices] of [
        ["v1", [iphone]],
        ["v2", [iphone, android]],
      ] as const) {
        const response = yield* sendRelayRequest(
          httpEffect,
          new Request(`https://relay.example.test/${version}/client/devices`, {
            headers: { authorization: "Bearer test-token" },
          }),
        );
        const web = HttpServerResponse.toWeb(response);
        expect(web.status).toBe(200);
        expect(web.headers.get("cache-control")).toBe("no-store");
        const body = yield* decodeListDevicesResponse(yield* Effect.promise(() => web.json()));
        expect(
          body.devices.toSorted((left, right) => left.deviceId.localeCompare(right.deviceId)),
        ).toEqual(
          [...devices].toSorted((left, right) => left.deviceId.localeCompare(right.deviceId)),
        );
      }
    }).pipe(
      Effect.scoped,
      Effect.provide(layerTestClientAuth().pipe(Layer.provideMerge(makeRelayRuntimeLayer()))),
    );
  });
});

describe("device removal", () => {
  it.effect("removes only a phone of the signed-in account and answers alike for the rest", () =>
    Effect.gen(function* () {
      const devices = yield* Devices.Devices;
      const register = (userId: string, deviceId: string) =>
        devices.register({
          userId,
          registration: {
            deviceId,
            label: "iPhone",
            platform: "ios",
            pushToken: `${userId}-${deviceId}`,
            preferences: {
              notificationsEnabled: true,
              liveActivitiesEnabled: true,
              notifyOnApproval: true,
              notifyOnInput: true,
              notifyOnCompletion: true,
              notifyOnFailure: true,
            },
          },
        });
      yield* register("user-1", "lost");
      yield* register("user-1", "kept");
      yield* register("user-2", "lost");
      yield* register("user-2", "theirs");
      const registered = Effect.gen(function* () {
        const own = yield* devices.listForUser({ userId: "user-1" });
        const other = yield* devices.listForUser({ userId: "user-2" });
        return [own, other].map((rows) => rows.map(({ deviceId }) => deviceId).toSorted());
      });

      const httpEffect = yield* buildClientApiEffect;
      const remove = Effect.fnUntraced(function* (deviceId: string) {
        const response = HttpServerResponse.toWeb(
          yield* sendRelayRequest(
            httpEffect,
            new Request(`https://relay.example.test/v1/client/devices/${deviceId}`, {
              method: "DELETE",
              headers: { authorization: "Bearer test-token" },
            }),
          ),
        );
        return [response.status, yield* Effect.promise(() => response.text())];
      });

      expect(yield* remove("theirs")).toEqual([200, '{"ok":true}']);
      expect(yield* remove("unknown")).toEqual([200, '{"ok":true}']);
      expect(yield* registered).toEqual([
        ["kept", "lost"],
        ["lost", "theirs"],
      ]);

      expect(yield* remove("lost")).toEqual([200, '{"ok":true}']);
      expect(yield* registered).toEqual([["kept"], ["lost", "theirs"]]);
    }).pipe(
      Effect.scoped,
      Effect.provide(layerTestClientAuth().pipe(Layer.provideMerge(makeRelayRuntimeLayer()))),
    ),
  );
});

describe("Cloudflare rate-limit retry hint", () => {
  const provisioningFailed = (cause?: unknown) =>
    new ManagedEndpointProvider.ManagedEndpointProvisioningFailed({
      userId: "user-1",
      environmentId: "env-1",
      stage: "ensure-tunnel",
      ...(cause === undefined
        ? {}
        : {
            cause: new ManagedEndpointProvider.ManagedEndpointTunnelClientError({
              operation: "list",
              cause,
            }),
          }),
    });

  it.effect("tells a link refused during a Cloudflare pause when to retry", () => {
    let nextFailure = provisioningFailed();
    const linkerOverride = Layer.succeed(
      EnvironmentLinker.EnvironmentLinker,
      EnvironmentLinker.EnvironmentLinker.of({
        link: () => Effect.fail(nextFailure),
      }),
    );

    return Effect.gen(function* () {
      const httpEffect = yield* buildClientApiEffect;
      const postLink = (failure: ManagedEndpointProvider.ManagedEndpointProvisioningFailed) => {
        nextFailure = failure;
        return sendRelayRequest(
          httpEffect,
          new Request("https://relay.example.test/v1/client/environment-links", {
            method: "POST",
            headers: { authorization: "Bearer test-token", "content-type": "application/json" },
            body: JSON.stringify({
              proof: "signed-proof",
              notificationsEnabled: true,
              liveActivitiesEnabled: true,
              managedTunnelsEnabled: true,
            }),
          }),
        ).pipe(Effect.map(HttpServerResponse.toWeb));
      };

      const paused = yield* postLink(
        provisioningFailed(
          new ManagedEndpointProvider.CloudflareApiPaused({ retryAfterMillis: 24_100 }),
        ),
      );
      expect(paused.status).toBe(503);
      expect(paused.headers.get("retry-after")).toBe("25");

      const other = yield* postLink(provisioningFailed());
      expect(other.status).toBe(503);
      expect(other.headers.get("retry-after")).toBeNull();
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.merge(linkerOverride, layerTestClientAuth()).pipe(
          Layer.provideMerge(makeRelayRuntimeLayer()),
        ),
      ),
    );
  });
});

describe("relay client authentication", () => {
  const signAccessToken = Effect.fnUntraced(function* (sub: string) {
    const pair = yield* Effect.promise(() =>
      crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]),
    );
    const publicJwk = yield* Effect.promise(() => exportJWK(pair.publicKey));
    publicJwk.alg = "ES256";
    const getKey: JWTVerifyGetKey = () => importJWK(publicJwk, "ES256");
    const token = yield* Effect.promise(() =>
      new SignJWT({})
        .setProtectedHeader({ alg: "ES256" })
        .setIssuer(relaySettings.supabaseIssuer)
        .setAudience("authenticated")
        .setSubject(sub)
        .setIssuedAt(1_700_000_000)
        .setExpirationTime(2_000_000_000)
        .sign(pair.privateKey),
    );
    return { token, getKey };
  });

  it.effect("accepts an allowlisted Supabase access token", () =>
    Effect.gen(function* () {
      const { token, getKey } = yield* signAccessToken(ALLOWED_USER_ID.toUpperCase());
      expect(yield* verifyRelayClientBearerToken(relaySettings, token, getKey)).toEqual({
        sub: ALLOWED_USER_ID,
        mode: "supabase_access_token",
      });
    }),
  );

  it.effect("rejects a subject outside the allowlist", () =>
    Effect.gen(function* () {
      const { token, getKey } = yield* signAccessToken("22222222-2222-4222-8222-222222222222");
      const result = yield* Effect.exit(verifyRelayClientBearerToken(relaySettings, token, getKey));
      expect(result._tag).toBe("Failure");
    }),
  );
});

describe("relay environment authentication", () => {
  it.effect("preserves credential lookup persistence failures as internal errors", () => {
    const failure = new EnvironmentCredentials.EnvironmentCredentialAuthenticatePersistenceError({
      stage: "lookup-credential",
      cause: "database unavailable",
    });
    const failingCredentialsLayer = Layer.effect(
      EnvironmentCredentials.EnvironmentCredentials,
      Effect.map(EnvironmentCredentials.EnvironmentCredentials, (real) =>
        EnvironmentCredentials.EnvironmentCredentials.of({
          ...real,
          authenticate: () => Effect.fail(failure),
          authenticateBound: () => Effect.fail(failure),
        }),
      ),
    ).pipe(
      Layer.provide(EnvironmentCredentials.layer),
      Layer.provide(PgliteRelayDb.layerMigrated),
      Layer.provide(NodeCryptoLayer.layer),
    );

    return Effect.gen(function* () {
      const auth = yield* RelayEnvironmentAuth;
      const error = yield* Effect.flip(
        auth.environmentBearer(Effect.succeed(HttpServerResponse.empty()), {
          credential: Redacted.make("environment-credential"),
          endpoint: {} as never,
          group: {} as never,
        }),
      );

      expect(Predicate.isTagged(error, "RelayInternalError")).toBe(true);
      if (Predicate.isTagged(error, "RelayInternalError")) {
        expect(error.reason).toBe("persistence_failed");
      }
    }).pipe(
      Effect.provideService(
        HttpServerRequest.HttpServerRequest,
        HttpServerRequest.fromWeb(new Request("https://relay.test/v1/server/link")),
      ),
      Effect.provideService(HttpServerRequest.ParsedSearchParams, {}),
      Effect.provideService(HttpRouter.RouteContext, {
        params: {},
        route: {} as never,
      }),
      Effect.provide(
        RelayHttpApi.layerEnvironmentAuth.pipe(Layer.provide(failingCredentialsLayer)),
      ),
      Effect.scoped,
    );
  });
});

const linkedEnvironmentRecord = {
  environmentId: EnvironmentId.make("environment-1"),
  label: "Environment 1",
  endpoint: {
    httpBaseUrl: "https://environment-1.example.test/",
    wsBaseUrl: "wss://environment-1.example.test/ws",
    providerKind: "cloudflare_tunnel",
  },
  environmentPublicKey: "public-key",
  linkedAt: "2026-07-28T00:00:00.000Z",
} as const;

const SNAPSHOT_TIME = "2026-10-31T12:00:00.000Z";
const DEFAULT_ORIGIN = { localHttpHost: "127.0.0.1", localHttpPort: 3773 } as const;

const insertEnvironmentLink = Effect.fn("test.insertEnvironmentLink")(function* (input: {
  readonly userId: string;
  readonly environmentPublicKey: string;
  readonly environmentId?: EnvironmentId;
  readonly endpoint?: RelayManagedEndpoint;
}) {
  const db = yield* RelayDb.RelayDb;
  const endpoint = input.endpoint ?? linkedEnvironmentRecord.endpoint;
  const environmentId = input.environmentId ?? linkedEnvironmentRecord.environmentId;
  yield* db
    .insert(relayEnvironmentLinks)
    .values({
      userId: input.userId,
      environmentId,
      environmentPublicKey: input.environmentPublicKey,
      endpointHttpBaseUrl: endpoint.httpBaseUrl,
      endpointWsBaseUrl: endpoint.wsBaseUrl,
      endpointProviderKind: endpoint.providerKind,
      managedTunnelsEnabled: endpoint.providerKind === "cloudflare_tunnel",
      createdAt: SNAPSHOT_TIME,
      updatedAt: SNAPSHOT_TIME,
    })
    .onConflictDoUpdate({
      target: [relayEnvironmentLinks.userId, relayEnvironmentLinks.environmentId],
      set: {
        environmentPublicKey: input.environmentPublicKey,
        endpointHttpBaseUrl: endpoint.httpBaseUrl,
        endpointWsBaseUrl: endpoint.wsBaseUrl,
        endpointProviderKind: endpoint.providerKind,
        managedTunnelsEnabled: endpoint.providerKind === "cloudflare_tunnel",
        revokedAt: null,
        updatedAt: SNAPSHOT_TIME,
      },
    });
});

const seedManagedEnvironmentLink = Effect.fn("test.seedManagedEnvironmentLink")(function* (input?: {
  readonly userId?: string;
  readonly environmentId?: EnvironmentId;
  readonly environmentPublicKey?: string;
}) {
  const userId = input?.userId ?? "user-1";
  const environmentId = input?.environmentId ?? linkedEnvironmentRecord.environmentId;
  const environmentPublicKey = input?.environmentPublicKey ?? "public-key";
  const provider = yield* ManagedEndpointProvider.ManagedEndpointProvider;
  const provisioned = yield* provider.provision({
    userId,
    environmentId,
    origin: DEFAULT_ORIGIN,
  });
  yield* insertEnvironmentLink({
    userId,
    environmentId,
    environmentPublicKey,
    endpoint: provisioned.endpoint,
  });
  const allocations = yield* ManagedEndpointAllocations.ManagedEndpointAllocations;
  const allocation = yield* allocations.get({ userId, environmentId });
  if (allocation === null || allocation.tunnelId === null) {
    throw new Error("Expected provisioned managed endpoint allocation.");
  }
  return { provisioned, allocation, tunnelId: allocation.tunnelId };
});

describe("relay managed tunnel recovery", () => {
  it.effect("binds recovery requests to the host, cloud user, and CoCode service origin", () =>
    Effect.gen(function* () {
      const keyPair = NodeCrypto.generateKeyPairSync("ed25519", {
        privateKeyEncoding: { format: "pem", type: "pkcs8" },
        publicKeyEncoding: { format: "pem", type: "spki" },
      });
      const now = yield* DateTime.now;
      const issuedAt = Math.floor(now.epochMilliseconds / 1_000);
      const proof = yield* signRelayJwt({
        privateKey: keyPair.privateKey,
        typ: RELAY_MANAGED_TUNNEL_RECOVERY_TYP,
        payload: {
          iss: "cocode-env:environment-1",
          aud: "https://relay.example.test",
          sub: "environment-1",
          jti: "recovery-proof",
          iat: issuedAt,
          exp: issuedAt + 60,
          action: "recover",
          environmentId: "environment-1",
          cloudUserId: "user-1",
          origin: DEFAULT_ORIGIN,
        },
      });
      const request = {
        action: "recover" as const,
        proof,
        userId: "user-1",
        environmentId: "environment-1",
        environmentPublicKey: keyPair.publicKey,
        origin: DEFAULT_ORIGIN,
      };

      yield* verifyEnvironmentTunnelRecoveryProof(request);

      const wrongOwner = yield* Effect.flip(
        verifyEnvironmentTunnelRecoveryProof({ ...request, userId: "user-2" }),
      );
      expect(wrongOwner).toMatchObject({ _tag: "Unauthorized" });

      const wrongOrigin = yield* Effect.flip(
        verifyEnvironmentTunnelRecoveryProof({
          ...request,
          origin: { localHttpHost: "127.0.0.1", localHttpPort: 5432 },
        }),
      );
      expect(wrongOrigin).toMatchObject({ _tag: "Unauthorized" });

      const wrongAction = yield* Effect.flip(
        verifyEnvironmentTunnelRecoveryProof({
          action: "register",
          proof,
          userId: "user-1",
          environmentId: "environment-1",
          environmentPublicKey: keyPair.publicKey,
          tunnelId: "existing-tunnel",
          origin: DEFAULT_ORIGIN,
        }),
      );
      expect(wrongAction).toMatchObject({ _tag: "Unauthorized" });
    }).pipe(
      Effect.provideService(RelayConfiguration.RelayConfiguration, relaySettings),
      Effect.provide(NodeCryptoLayer.layerSignature),
    ),
  );

  it.effect("rejects a signed registration proof for a different origin", () =>
    Effect.gen(function* () {
      const keyPair = NodeCrypto.generateKeyPairSync("ed25519", {
        privateKeyEncoding: { format: "pem", type: "pkcs8" },
        publicKeyEncoding: { format: "pem", type: "spki" },
      });
      const now = yield* DateTime.now;
      const issuedAt = Math.floor(now.epochMilliseconds / 1_000);
      const proof = yield* signRelayJwt({
        privateKey: keyPair.privateKey,
        typ: RELAY_MANAGED_TUNNEL_RECOVERY_TYP,
        payload: {
          iss: "cocode-env:environment-1",
          aud: "https://relay.example.test",
          sub: "environment-1",
          jti: "registration-origin-proof",
          iat: issuedAt,
          exp: issuedAt + 60,
          action: "register",
          environmentId: "environment-1",
          cloudUserId: "user-1",
          tunnelId: "existing-tunnel",
          origin: DEFAULT_ORIGIN,
        },
      });

      const error = yield* Effect.flip(
        verifyEnvironmentTunnelRecoveryProof({
          action: "register",
          proof,
          userId: "user-1",
          environmentId: "environment-1",
          environmentPublicKey: keyPair.publicKey,
          tunnelId: "existing-tunnel",
          origin: { localHttpHost: "127.0.0.1", localHttpPort: 5432 },
        }),
      );

      expect(error).toMatchObject({ _tag: "Unauthorized" });
    }).pipe(
      Effect.provideService(RelayConfiguration.RelayConfiguration, relaySettings),
      Effect.provide(NodeCryptoLayer.layerSignature),
    ),
  );

  it.effect("registers recovery for an existing tunnel without provisioning it", () => {
    const clients = makeInMemoryManagedEndpointClients();
    return Effect.gen(function* () {
      const { allocation, tunnelId } = yield* seedManagedEnvironmentLink();
      const createdBefore = clients.createdTunnelIds.length;

      expect(
        yield* registerEnvironmentTunnelRecovery({
          userId: "user-1",
          environmentId: "environment-1",
          environmentPublicKey: "public-key",
          tunnelId,
          origin: DEFAULT_ORIGIN,
        }),
      ).toEqual({ status: "ready" });
      expect(clients.createdTunnelIds).toHaveLength(createdBefore);

      const allocations = yield* ManagedEndpointAllocations.ManagedEndpointAllocations;
      const [stored] = yield* allocations.listByTunnelNames([allocation.tunnelName]);
      expect(stored).toMatchObject({
        userId: "user-1",
        environmentId: "environment-1",
        tunnelId,
        origin: DEFAULT_ORIGIN,
        recoveryEnabled: true,
      });
    }).pipe(
      Effect.provide(
        makeRelayRuntimeLayer({
          settings: managedRelaySettings,
          managedEndpointClients: clients,
        }),
      ),
    );
  });

  it.effect("requests recovery without enabling a stale tunnel", () => {
    const clients = makeInMemoryManagedEndpointClients();
    return Effect.gen(function* () {
      const { allocation, tunnelId } = yield* seedManagedEnvironmentLink();
      clients.tunnels.delete(tunnelId);

      expect(
        yield* registerEnvironmentTunnelRecovery({
          userId: "user-1",
          environmentId: "environment-1",
          environmentPublicKey: "public-key",
          tunnelId,
          origin: DEFAULT_ORIGIN,
        }),
      ).toEqual({ status: "recovery_required" });

      const allocations = yield* ManagedEndpointAllocations.ManagedEndpointAllocations;
      const [stored] = yield* allocations.listByTunnelNames([allocation.tunnelName]);
      expect(stored?.recoveryEnabled).toBe(false);
    }).pipe(
      Effect.provide(
        makeRelayRuntimeLayer({
          settings: managedRelaySettings,
          managedEndpointClients: clients,
        }),
      ),
    );
  });

  it.effect("rejects recovery registration for a different environment key", () =>
    Effect.gen(function* () {
      const { allocation, tunnelId } = yield* seedManagedEnvironmentLink();
      const error = yield* Effect.flip(
        registerEnvironmentTunnelRecovery({
          userId: "user-1",
          environmentId: "environment-1",
          environmentPublicKey: "different-public-key",
          tunnelId,
          origin: DEFAULT_ORIGIN,
        }),
      );

      expect(error).toMatchObject({ _tag: "Unauthorized" });
      const allocations = yield* ManagedEndpointAllocations.ManagedEndpointAllocations;
      const [stored] = yield* allocations.listByTunnelNames([allocation.tunnelName]);
      expect(stored?.recoveryEnabled).toBe(false);
    }).pipe(Effect.provide(makeRelayRuntimeLayer({ settings: managedRelaySettings }))),
  );

  it.effect("recovers a linked environment and marks its tunnel as recoverable", () => {
    const clients = makeInMemoryManagedEndpointClients();
    return Effect.gen(function* () {
      const { provisioned, allocation, tunnelId } = yield* seedManagedEnvironmentLink();
      clients.tunnels.delete(tunnelId);

      const recovered = yield* recoverEnvironmentTunnelRecord({
        dnsMissing: false,
        userId: "user-1",
        environmentId: "environment-1",
        environmentPublicKey: "public-key",
        origin: DEFAULT_ORIGIN,
      });
      const replacementTunnelId = recovered.endpointRuntime.tunnelId;
      expect(replacementTunnelId).toBeDefined();
      expect(replacementTunnelId).not.toBe(tunnelId);
      expect(recovered).toEqual({
        endpoint: provisioned.endpoint,
        endpointRuntime: {
          providerKind: "cloudflare_tunnel",
          connectorToken: `token-${replacementTunnelId}`,
          tunnelId: replacementTunnelId,
          tunnelName: allocation.tunnelName,
        },
      });

      const allocations = yield* ManagedEndpointAllocations.ManagedEndpointAllocations;
      const [stored] = yield* allocations.listByTunnelNames([allocation.tunnelName]);
      expect(stored).toMatchObject({
        userId: "user-1",
        environmentId: "environment-1",
        tunnelId: replacementTunnelId,
        origin: DEFAULT_ORIGIN,
        recoveryEnabled: true,
      });

      clients.dnsRecords.clear();
      const repaired = yield* recoverEnvironmentTunnelRecord({
        dnsMissing: true,
        userId: "user-1",
        environmentId: "environment-1",
        environmentPublicKey: "public-key",
        origin: DEFAULT_ORIGIN,
      });
      expect(repaired.endpointRuntime.tunnelId).toBe(replacementTunnelId);
      expect([...clients.dnsRecords.values()]).toMatchObject([
        {
          name: new URL(provisioned.endpoint.httpBaseUrl).hostname,
          content: `${replacementTunnelId}.cfargotunnel.com`,
        },
      ]);
    }).pipe(
      Effect.provide(
        makeRelayRuntimeLayer({
          settings: managedRelaySettings,
          managedEndpointClients: clients,
        }),
      ),
    );
  });

  it.effect("rejects a credential from a different environment owner", () => {
    const clients = makeInMemoryManagedEndpointClients();
    return Effect.gen(function* () {
      const { tunnelId } = yield* seedManagedEnvironmentLink();
      clients.tunnels.delete(tunnelId);
      const createdBefore = clients.createdTunnelIds.length;

      const error = yield* Effect.flip(
        recoverEnvironmentTunnelRecord({
          dnsMissing: false,
          userId: "user-1",
          environmentId: "environment-1",
          environmentPublicKey: "different-public-key",
          origin: DEFAULT_ORIGIN,
        }),
      );
      expect(error).toMatchObject({ _tag: "Unauthorized" });
      expect(clients.createdTunnelIds).toHaveLength(createdBefore);
    }).pipe(
      Effect.provide(
        makeRelayRuntimeLayer({
          settings: managedRelaySettings,
          managedEndpointClients: clients,
        }),
      ),
    );
  });
});

describe("relay environment unlink", () => {
  it.effect(
    "drops the unlinked endpoint's held webhooks, even if clearing or teardown fails",
    () => {
      let clearFails = false;
      let teardownFails = false;
      const hookInbox = makeInMemoryHookInbox({ shouldFailClear: () => clearFails });
      const clients = makeInMemoryManagedEndpointClients({
        shouldFailDeleteTunnel: () => teardownFails,
      });

      return Effect.gen(function* () {
        const provisionAndLink = Effect.fnUntraced(function* () {
          const { allocation } = yield* seedManagedEnvironmentLink();
          const endpointKey = HeldHooks.endpointKeyForTunnelName("dev", allocation.tunnelName);
          if (endpointKey === null) {
            throw new Error(`Expected endpoint key for ${allocation.tunnelName}`);
          }
          return endpointKey;
        });

        const endpointKey = yield* provisionAndLink();
        expect(
          yield* unlinkEnvironmentRecord({
            userId: "user-1",
            environmentId: "environment-1",
            managedEndpointNamespace: "dev",
          }),
        ).toBe(true);
        expect(hookInbox.cleared).toEqual([endpointKey]);

        yield* provisionAndLink();
        clearFails = true;
        expect(
          yield* unlinkEnvironmentRecord({
            userId: "user-1",
            environmentId: "environment-1",
            managedEndpointNamespace: "dev",
          }),
        ).toBe(true);
        expect(hookInbox.cleared).toEqual([endpointKey]);

        yield* provisionAndLink();
        clearFails = false;
        teardownFails = true;
        // A later link under another key shares the inbox, so it is emptied before teardown can fail.
        const failed = yield* unlinkEnvironmentRecord({
          userId: "user-1",
          environmentId: "environment-1",
          managedEndpointNamespace: "dev",
        }).pipe(Effect.flip);
        expect(failed._tag).toBe("ManagedEndpointDeprovisioningFailed");
        expect(hookInbox.cleared).toEqual([endpointKey, endpointKey]);
      }).pipe(
        Effect.provide(
          makeRelayRuntimeLayer({
            settings: managedRelaySettings,
            hookInbox,
            managedEndpointClients: clients,
          }),
        ),
      );
    },
  );

  it.effect("commits database revocation before deprovisioning the managed endpoint", () => {
    const calls: Array<string> = [];
    let preparedTarget: ManagedEndpointProvider.ManagedEndpointDeprovisionTarget | null = null;
    const baseRuntime = makeRelayRuntimeLayer({ settings: managedRelaySettings });
    const instrumentedRuntime = Layer.mergeAll(
      Layer.effect(
        RelayDb.RelayTransactions,
        Effect.map(RelayDb.RelayTransactions, (real) =>
          RelayDb.RelayTransactions.of({
            ...real,
            withTransaction: (effect) => {
              calls.push("transaction");
              return real.withTransaction(effect);
            },
          }),
        ),
      ),
      Layer.effect(
        SharedContextLedger.SharedContextLedger,
        Effect.map(SharedContextLedger.SharedContextLedger, (real) =>
          SharedContextLedger.SharedContextLedger.of({
            ...real,
            revokeEnvironment: (input) =>
              Effect.sync(() => {
                calls.push("shared-context");
              }).pipe(Effect.andThen(real.revokeEnvironment(input))),
          }),
        ),
      ),
      Layer.effect(
        EnvironmentLinks.EnvironmentLinks,
        Effect.map(EnvironmentLinks.EnvironmentLinks, (real) =>
          EnvironmentLinks.EnvironmentLinks.of({
            ...real,
            getForUser: (input) =>
              Effect.sync(() => {
                calls.push("lookup");
              }).pipe(Effect.andThen(real.getForUser(input))),
            revokeForUser: (input) =>
              Effect.sync(() => {
                calls.push("link");
              }).pipe(Effect.andThen(real.revokeForUser(input))),
          }),
        ),
      ),
      Layer.effect(
        EnvironmentCredentials.EnvironmentCredentials,
        Effect.map(EnvironmentCredentials.EnvironmentCredentials, (real) =>
          EnvironmentCredentials.EnvironmentCredentials.of({
            ...real,
            revokeForEnvironmentPublicKey: (input) =>
              Effect.sync(() => {
                calls.push("credential");
              }).pipe(Effect.andThen(real.revokeForEnvironmentPublicKey(input))),
          }),
        ),
      ),
      Layer.effect(
        McpClientSnapshots.McpClientSnapshots,
        Effect.map(McpClientSnapshots.McpClientSnapshots, (real) =>
          McpClientSnapshots.McpClientSnapshots.of({
            ...real,
            removeUnlinked: (input) =>
              Effect.sync(() => {
                calls.push("snapshot");
              }).pipe(Effect.andThen(real.removeUnlinked(input))),
          }),
        ),
      ),
      Layer.effect(
        ManagedEndpointProvider.ManagedEndpointProvider,
        Effect.map(ManagedEndpointProvider.ManagedEndpointProvider, (real) =>
          ManagedEndpointProvider.ManagedEndpointProvider.of({
            ...real,
            prepareDeprovision: (input) =>
              Effect.sync(() => {
                calls.push("prepare");
              }).pipe(
                Effect.andThen(real.prepareDeprovision(input)),
                Effect.tap((target) =>
                  Effect.sync(() => {
                    preparedTarget = target;
                  }),
                ),
              ),
            deprovision: (request) =>
              Effect.sync(() => {
                expect(request.target).toBe(preparedTarget);
                calls.push("deprovision");
              }).pipe(Effect.andThen(real.deprovision(request))),
          }),
        ),
      ),
    ).pipe(Layer.provideMerge(baseRuntime));

    return Effect.gen(function* () {
      yield* seedManagedEnvironmentLink();
      calls.length = 0;

      expect(
        yield* unlinkEnvironmentRecord({
          userId: "user-1",
          environmentId: "environment-1",
        }),
      ).toBe(true);
      expect(preparedTarget).not.toBeNull();
      expect(calls).toEqual([
        "prepare",
        "lookup",
        "transaction",
        "link",
        "shared-context",
        "credential",
        "snapshot",
        "prepare",
        "deprovision",
      ]);
    }).pipe(Effect.provide(instrumentedRuntime));
  });

  it.effect("deletes the MCP client snapshot once no live link holds its environment key", () =>
    Effect.gen(function* () {
      const db = yield* RelayDb.RelayDb;
      yield* insertEnvironmentLink({ userId: "user-1", environmentPublicKey: "public-key" });
      yield* insertEnvironmentLink({ userId: "user-2", environmentPublicKey: "public-key" });
      yield* db.insert(relayMcpClientSnapshots).values({
        environmentId: "environment-1",
        environmentPublicKey: "public-key",
        clients: [],
        generatedAt: SNAPSHOT_TIME,
        expiresAt: null,
        createdAt: SNAPSHOT_TIME,
        updatedAt: SNAPSHOT_TIME,
      });
      const storedSnapshots = () =>
        db
          .select({ environmentId: relayMcpClientSnapshots.environmentId })
          .from(relayMcpClientSnapshots);

      expect(
        yield* unlinkEnvironmentRecord({ userId: "user-1", environmentId: "environment-1" }),
      ).toBe(true);
      expect(yield* storedSnapshots()).toEqual([{ environmentId: "environment-1" }]);
      expect(
        yield* unlinkEnvironmentRecord({ userId: "user-2", environmentId: "environment-1" }),
      ).toBe(true);
      expect(yield* storedSnapshots()).toEqual([]);
    }).pipe(Effect.provide(makeRelayRuntimeLayer())),
  );
});

describe("relay MCP client snapshot routes", () => {
  it.effect("store the snapshot an environment signs and list both to the user who linked it", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(DateTime.makeUnsafe(SNAPSHOT_TIME).epochMilliseconds);
      const keys = yield* Effect.promise(() => generateKeyPair("EdDSA", { extractable: true }));
      const environmentPublicKey = yield* Effect.promise(() => exportSPKI(keys.publicKey));
      yield* insertEnvironmentLink({ userId: "user-1", environmentPublicKey });
      const client = {
        sessionId: "session-claude",
        label: "Claude Code",
        credential: "oauth",
        access: "read-only",
        redirectHost: "localhost",
        issuedAt: "2026-10-01T00:00:00.000Z",
        expiresAt: "2026-12-30T00:00:00.000Z",
        lastUsedAt: null,
      };
      const issuedAt = DateTime.makeUnsafe(SNAPSHOT_TIME).epochMilliseconds / 1_000;
      const proof = yield* signRelayJwt({
        privateKey: yield* Effect.promise(() => exportPKCS8(keys.privateKey)),
        typ: RELAY_MCP_CLIENTS_PUBLISH_TYP,
        payload: {
          iss: "cocode-env:environment-1",
          aud: relaySettings.relayIssuer,
          sub: "environment-1",
          jti: "publish-1",
          iat: issuedAt,
          exp: issuedAt + 300,
          environmentId: "environment-1",
          snapshot: { generatedAt: SNAPSHOT_TIME, clients: [client] },
        },
      });
      const httpEffect = yield* HttpRouter.toHttpEffect(
        HttpApiBuilder.layer(
          HttpApi.make("RelayApi").add(RelayApi.groups.client, RelayApi.groups.server),
        ).pipe(
          Layer.provide(Layer.mergeAll(RelayHttpApi.layerClientApi, RelayHttpApi.layerServerApi)),
          Layer.provide([
            layerTestClientAuth("user-1", "client-token"),
            Layer.succeed(RelayEnvironmentAuth, {
              environmentBearer: (effect) =>
                Effect.provideService(effect, RelayEnvironmentPrincipal, {
                  environmentId: "environment-1",
                  environmentPublicKey,
                }),
            }),
          ]),
          Layer.provide([NodeHttpPlatform.layer, Etag.layerWeak]),
        ),
      );
      const send = (request: Request) =>
        httpEffect.pipe(
          Effect.provideService(
            HttpServerRequest.HttpServerRequest,
            HttpServerRequest.fromWeb(request),
          ),
          Effect.flatMap((response) =>
            Effect.promise(async () => {
              const web = HttpServerResponse.toWeb(response);
              const body: unknown = await web.json();
              return { status: web.status, body };
            }),
          ),
        );
      const publish = (environmentId: string) =>
        send(
          new Request(`https://relay.test/v1/environments/${environmentId}/mcp-clients`, {
            method: "POST",
            headers: {
              authorization: "Bearer environment-credential",
              "content-type": "application/json",
            },
            body: JSON.stringify({ proof }),
          }),
        );

      expect(yield* publish("environment-2")).toEqual({
        status: 401,
        body: {
          _tag: "RelayAuthInvalidError",
          code: "auth_invalid",
          reason: "not_authorized",
          traceId: expect.any(String),
        },
      });
      expect(yield* publish("environment-1")).toEqual({ status: 200, body: { ok: true } });
      expect(yield* publish("environment-1")).toEqual({
        status: 401,
        body: {
          _tag: "RelayMcpClientsPublishProofInvalidError",
          code: "mcp_clients_publish_proof_invalid",
          reason: "replayed_nonce",
          traceId: expect.any(String),
        },
      });
      expect(
        yield* send(
          new Request("https://relay.test/v1/client/mcp-clients", {
            headers: { authorization: "Bearer client-token" },
          }),
        ),
      ).toEqual({
        status: 200,
        body: {
          environments: [
            { environmentId: "environment-1", receivedAt: SNAPSHOT_TIME, clients: [client] },
          ],
        },
      });
      expect(
        yield* send(
          new Request("https://relay.test/v1/environments", {
            headers: { authorization: "Bearer client-token" },
          }),
        ),
      ).toMatchObject({
        status: 200,
        body: { environments: [{ environmentId: "environment-1" }], maxTunnels: 3 },
      });
    }).pipe(Effect.provide(makeRelayRuntimeLayer()), Effect.scoped),
  );
});

describe("relay agent activity publish route", () => {
  it.effect("applies a signed proof once and answers its replay with replayed_nonce", () =>
    Effect.gen(function* () {
      const environmentId = "environment-1";
      const threadId = "thread-1";
      const keys = yield* Effect.promise(() => generateKeyPair("EdDSA", { extractable: true }));
      const environmentPublicKey = yield* Effect.promise(() => exportSPKI(keys.publicKey));
      const issuedAt = Math.floor((yield* DateTime.now).epochMilliseconds / 1_000);
      const proof = yield* signRelayJwt({
        privateKey: yield* Effect.promise(() => exportPKCS8(keys.privateKey)),
        typ: RELAY_ACTIVITY_PUBLISH_TYP,
        payload: {
          iss: `cocode-env:${environmentId}`,
          aud: relaySettings.relayIssuer,
          sub: environmentId,
          jti: "publish-1",
          iat: issuedAt,
          exp: issuedAt + 300,
          environmentId,
          threadId,
          state: null,
        },
      });
      const httpEffect = yield* HttpRouter.toHttpEffect(
        HttpApiBuilder.layer(HttpApi.make("RelayApi").add(RelayApi.groups.server)).pipe(
          Layer.provide(RelayHttpApi.layerServerApi),
          Layer.provide(
            Layer.succeed(RelayEnvironmentAuth, {
              environmentBearer: (effect) =>
                Effect.provideService(effect, RelayEnvironmentPrincipal, {
                  environmentId,
                  environmentPublicKey,
                }),
            }),
          ),
          Layer.provide([NodeHttpPlatform.layer, Etag.layerWeak]),
        ),
      );
      const publish = Effect.gen(function* () {
        const response = yield* sendRelayRequest(
          httpEffect,
          new Request(
            `https://relay.test/v1/environments/${environmentId}/threads/${threadId}/agent-activity`,
            {
              method: "POST",
              headers: {
                authorization: "Bearer environment-credential",
                "content-type": "application/json",
              },
              body: JSON.stringify({ state: null, proof }),
            },
          ),
        );
        const body: unknown = yield* Effect.promise(() =>
          HttpServerResponse.toWeb(response).json(),
        );
        return { status: response.status, body };
      });

      expect(yield* publish).toEqual({ status: 200, body: { ok: true, deliveries: [] } });
      expect(yield* publish).toEqual({
        status: 401,
        body: {
          _tag: "RelayAgentActivityPublishProofInvalidError",
          code: "agent_activity_publish_proof_invalid",
          reason: "replayed_nonce",
          traceId: expect.any(String),
        },
      });
    }).pipe(Effect.scoped, Effect.provide(makeRelayRuntimeLayer())),
  );
});

describe("relay agent activity limits", () => {
  it.effect(
    "answers a host over its publish limit with 429 and still serves another host with the same environment id",
    () => {
      const servedKeys = new Set<string>();
      return Effect.gen(function* () {
        const environmentId = "environment-1";
        const httpEffect = yield* HttpRouter.toHttpEffect(
          HttpApiBuilder.layer(HttpApi.make("RelayApi").add(RelayApi.groups.server)).pipe(
            Layer.provide(RelayHttpApi.layerServerApi),
            Layer.provide(
              Layer.succeed(RelayEnvironmentAuth, {
                environmentBearer: (effect, { credential }) =>
                  Effect.provideService(effect, RelayEnvironmentPrincipal, {
                    environmentId,
                    environmentPublicKey: Redacted.value(credential),
                  }),
              }),
            ),
            Layer.provide([NodeHttpPlatform.layer, Etag.layerWeak]),
          ),
        );
        const publishAs = (publicKey: string) =>
          sendRelayRequest(
            httpEffect,
            new Request(
              `https://relay.test/v1/environments/${environmentId}/threads/thread-1/agent-activity`,
              {
                method: "POST",
                headers: {
                  authorization: `Bearer ${publicKey}`,
                  "content-type": "application/json",
                },
                body: JSON.stringify({ state: null, proof: "not-a-proof" }),
              },
            ),
          );

        expect((yield* publishAs("host-a")).status).toBe(401);
        const limited = yield* publishAs("host-a");
        expect(limited.status).toBe(429);
        expect(limited.headers["retry-after"]).toBe("60");
        expect(yield* Effect.promise(() => HttpServerResponse.toWeb(limited).json())).toEqual({
          _tag: "RelayAgentActivityPublishRateLimitedError",
          code: "agent_activity_publish_rate_limited",
          retryAfterSeconds: 60,
          traceId: expect.any(String),
        });
        expect((yield* publishAs("host-b")).status).toBe(401);
      }).pipe(
        Effect.scoped,
        Effect.provide(
          makeRelayRuntimeLayer({
            allowPublish: (key) => {
              const allowed = !servedKeys.has(key);
              servedKeys.add(key);
              return allowed;
            },
          }),
        ),
      );
    },
  );
});

describe("relay cloud mint keys route", () => {
  it.effect("lists no manifests before a rotation and forbids caching the answer", () =>
    Effect.gen(function* () {
      const httpEffect = yield* HttpRouter.toHttpEffect(
        HttpApiBuilder.layer(HttpApi.make("RelayApi").add(RelayApi.groups.metadata)).pipe(
          Layer.provide(RelayHttpApi.layerMetadataApi),
          Layer.provide([NodeHttpPlatform.layer, Etag.layerWeak]),
        ),
      );
      const response = HttpServerResponse.toWeb(
        yield* sendRelayRequest(
          httpEffect,
          new Request(`https://relay.test${RELAY_CLOUD_MINT_KEYS_PATH}`),
        ),
      );
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.get("pragma")).toBe("no-cache");
      expect(yield* Effect.promise(() => response.json())).toEqual({ manifests: [] });
    }).pipe(Effect.scoped, Effect.provide(makeRelayRuntimeLayer())),
  );
});

describe("relay routing fallback", () => {
  it.effect("publishes activity for escaped delegated thread IDs longer than 100 characters", () =>
    Effect.gen(function* () {
      const environmentId = "environment-1";
      const environmentPublicKey = "environment-public-key";
      const published: Array<
        Parameters<AgentActivityPublisher.AgentActivityPublisher["Service"]["publish"]>[0]
      > = [];
      const verified: Array<
        Parameters<
          EnvironmentPublishSignatures.EnvironmentPublishSignatures["Service"]["verify"]
        >[0]
      > = [];
      const layerPublisher = Layer.effect(
        AgentActivityPublisher.AgentActivityPublisher,
        Effect.map(AgentActivityPublisher.AgentActivityPublisher, (real) =>
          AgentActivityPublisher.AgentActivityPublisher.of({
            ...real,
            publish: (input) =>
              Effect.sync(() => {
                published.push(input);
                return { ok: true as const, deliveries: [] };
              }),
          }),
        ),
      );
      const layerSignatures = Layer.succeed(
        EnvironmentPublishSignatures.EnvironmentPublishSignatures,
        EnvironmentPublishSignatures.EnvironmentPublishSignatures.of({
          verify: (input) =>
            Effect.sync(() => {
              verified.push(input);
              return { jti: `publish-${verified.length}` };
            }),
        }),
      );
      const layerAuth = Layer.succeed(RelayEnvironmentAuth, {
        environmentBearer: (effect) =>
          effect.pipe(
            Effect.provideService(RelayEnvironmentPrincipal, {
              environmentId,
              environmentPublicKey,
            }),
          ),
      });
      const layerRoutes = HttpApiBuilder.layer(
        HttpApi.make("RelayApi").add(RelayApi.groups.server),
      ).pipe(
        Layer.provide(
          RelayHttpApi.layerServerApi.pipe(Layer.provide([layerPublisher, layerSignatures])),
        ),
        Layer.provide(layerAuth),
        Layer.provide([NodeHttpPlatform.layer, Etag.layerWeak]),
      );
      const httpEffect = yield* HttpRouter.toHttpEffect(
        Layer.mergeAll(layerRoutes, RelayHttpApi.layerNotFoundRoute, RelayHttpApi.layerCors),
      ).pipe(Effect.provideService(HttpRouter.RouterConfig, RELAY_HTTP_ROUTER_CONFIG));
      const threadIds = [
        "b7c8c522-d244-43dc-875f-7224fce79912",
        "t".repeat(512),
        "thread:delegated-task:command%3Amcp%3Ab7c8c522-d244-43dc-875f-7224fce79912%3Adelegate-task%3Agreet-subagent-20260813",
      ];
      for (const threadId of threadIds) {
        const request = HttpServerRequest.fromWeb(
          new Request(
            `https://relay.test/v1/environments/${environmentId}/threads/${encodeURIComponent(threadId)}/agent-activity`,
            {
              method: "POST",
              headers: {
                authorization: "Bearer environment-credential",
                "content-type": "application/json",
              },
              body: '{"state":null,"proof":"signed-proof"}',
            },
          ),
        );
        const response = yield* httpEffect.pipe(
          Effect.provideService(HttpServerRequest.HttpServerRequest, request),
        );
        expect(response.status).toBe(200);
      }
      expect(published).toEqual(
        threadIds.map((threadId, index) => ({
          environmentId,
          environmentPublicKey,
          threadId,
          state: null,
          proofJti: `publish-${index + 1}`,
        })),
      );
      expect(verified.map((input) => input.threadId)).toEqual(threadIds);
    }).pipe(Effect.scoped, Effect.provide(makeRelayRuntimeLayer())),
  );
});

describe("relay OpenAPI and docs routes", () => {
  it.effect(
    "[control:relay-openapi-docs-200] serves /openapi.json and /docs with HTTP 200 and enforces environmentBearer on both groups",
    () =>
      Effect.gen(function* () {
        const environmentId = EnvironmentId.make("env-openapi-1");
        const environmentPublicKey = "env-openapi-pub-1";
        const accountId = decodeAccountId("acct-openapi-1");

        yield* insertEnvironmentLink({
          userId: accountId,
          environmentId,
          environmentPublicKey,
        });
        const credentials = yield* EnvironmentCredentials.EnvironmentCredentials;
        const validEnvCred = yield* credentials.create({
          userId: accountId,
          environmentId,
          environmentPublicKey,
        });
        const ledger = yield* SharedContextLedger.SharedContextLedger;
        const actor = yield* SharedContextLedger.controlActorFrom({
          userId: accountId,
          token: "openapi-user-session",
        });
        yield* ledger.control(
          actor,
          decodeDirectAccountControlEnvelope({
            idempotencyKey: "enable-openapi-shared-context",
            command: { _tag: "enable-shared-context", limitBytes: 26214400 },
          }),
        );

        const envApi = HttpApi.make("RelayApi").add(
          RelayApi.groups.server,
          RelayApi.groups.sharedContextEnvironment,
        );
        const routesLayer = Layer.mergeAll(
          HttpApiBuilder.layer(envApi, { openapiPath: "/openapi.json" }).pipe(
            Layer.provide([
              RelayHttpApi.layerServerApi,
              SharedContextHttp.layerSharedContextEnvironmentApi,
            ]),
            Layer.provide([
              RelayHttpApi.layerEnvironmentAuth,
              EnvironmentBinding.layerSharedContextEnvironmentAuth,
            ]),
          ),
          DocsPage.layer,
          RelayHttpApi.layerDocsRedirectRoute,
        ).pipe(Layer.provide([NodeHttpPlatform.layer, Etag.layerWeak]));
        const httpEffect = yield* HttpRouter.toHttpEffect(
          Layer.mergeAll(routesLayer, RelayHttpApi.layerNotFoundRoute, RelayHttpApi.layerCors),
        ).pipe(Effect.provideService(HttpRouter.RouterConfig, RELAY_HTTP_ROUTER_CONFIG));

        const openapiResponse = yield* sendRelayRequest(
          httpEffect,
          new Request("https://relay.test/openapi.json"),
        );
        expect(openapiResponse.status).toBe(200);
        const doc = yield* Effect.promise(
          () =>
            HttpServerResponse.toWeb(openapiResponse).json() as Promise<{
              readonly components?: { readonly securitySchemes?: Record<string, unknown> };
              readonly paths?: Record<
                string,
                Record<string, { readonly security?: ReadonlyArray<unknown> }>
              >;
            }>,
        );
        expect(doc.components?.securitySchemes?.environmentBearer).toEqual({
          type: "http",
          scheme: "bearer",
          description:
            "Relay-issued environment credential installed when the environment is linked.",
        });
        expect(
          doc.paths?.["/v1/environments/{environmentId}/hooks/wake"]?.post?.security,
        ).toContainEqual({ environmentBearer: [] });
        expect(doc.paths?.["/v1/shared-context/environment/binding"]?.get?.security).toContainEqual(
          { environmentBearer: [] },
        );

        const docsResponse = yield* sendRelayRequest(
          httpEffect,
          new Request("https://relay.test/docs"),
        );
        expect(docsResponse.status).toBe(200);

        const wakeMissing = yield* sendRelayRequest(
          httpEffect,
          new Request(`https://relay.test/v1/environments/${environmentId}/hooks/wake`, {
            method: "POST",
          }),
        );
        const wakeValid = yield* sendRelayRequest(
          httpEffect,
          new Request(`https://relay.test/v1/environments/${environmentId}/hooks/wake`, {
            method: "POST",
            headers: { authorization: `Bearer ${validEnvCred}` },
          }),
        );
        const bindingMissing = yield* sendRelayRequest(
          httpEffect,
          new Request("https://relay.test/v1/shared-context/environment/binding"),
        );
        const bindingValid = yield* sendRelayRequest(
          httpEffect,
          new Request("https://relay.test/v1/shared-context/environment/binding", {
            headers: { authorization: `Bearer ${validEnvCred}` },
          }),
        );
        expect({
          wakeMissing: wakeMissing.status,
          wakeValid: wakeValid.status,
          bindingMissing: bindingMissing.status,
          bindingValid: bindingValid.status,
        }).toEqual({
          wakeMissing: 401,
          wakeValid: 200,
          bindingMissing: 401,
          bindingValid: 200,
        });
      }).pipe(Effect.scoped, Effect.provide(makeRelayRuntimeLayer())),
  );
});

// Use the Workers request path so pre-response handlers apply.
const sendRelayRequest = Effect.fnUntraced(function* <E, R>(
  httpEffect: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
  request: Request,
) {
  const sent = yield* Deferred.make<HttpServerResponse.HttpServerResponse>();
  yield* HttpEffect.toHandled(httpEffect, (_request, response) =>
    Deferred.succeed(sent, response),
  ).pipe(
    Effect.provideService(HttpServerRequest.HttpServerRequest, HttpServerRequest.fromWeb(request)),
    Effect.exit,
  );
  return yield* Deferred.await(sent);
});

describe("host request creation rate limiting", () => {
  it.effect("rejects rate-limited client IPs before invoking host request creation", () => {
    let createCalls = 0;
    const seenKeys: Array<string> = [];
    const instrumentedHostRequests = Layer.effect(
      HostRequests.HostRequests,
      Effect.map(HostRequests.HostRequests, (real) =>
        HostRequests.HostRequests.of({
          ...real,
          create: (input) =>
            Effect.sync(() => {
              createCalls += 1;
            }).pipe(Effect.andThen(real.create(input))),
        }),
      ),
    );
    const layerRateLimiter = Layer.succeed(HostRequests.HostRequestRateLimiter, {
      allowCreate: (key) =>
        Effect.sync(() => {
          seenKeys.push(key);
          return false;
        }),
    });

    return Effect.gen(function* () {
      const httpEffect = yield* HttpRouter.toHttpEffect(
        HttpApiBuilder.layer(HttpApi.make("RelayApi").add(RelayApi.groups.hostEnrollment)).pipe(
          Layer.provide(RelayHttpApi.layerHostEnrollmentApi),
          Layer.provide([NodeHttpPlatform.layer, Etag.layerWeak]),
        ),
      );
      const response = yield* sendRelayRequest(
        httpEffect,
        new Request("https://relay.example.test/v1/host-requests", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "cf-connecting-ip": "203.0.113.10",
          },
          body: JSON.stringify({ proof: "unverified-proof" }),
        }),
      );
      const web = HttpServerResponse.toWeb(response);
      expect(web.status).toBe(429);
      expect(web.headers.get("retry-after")).toBe(
        String(HostRequests.HOST_REQUEST_CREATE_RATE_LIMIT.periodSeconds),
      );
      expect(seenKeys).toEqual(["203.0.113.10"]);
      expect(createCalls).toBe(0);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.merge(instrumentedHostRequests, layerRateLimiter).pipe(
          Layer.provideMerge(makeRelayRuntimeLayer()),
        ),
      ),
    );
  });
});
