import { EnvironmentId } from "@cocode/contracts";
import { RelayCloudMintCredentialRequest } from "@cocode/contracts/relay";
import { RELAY_MINT_REQUEST_TYP, signRelayJwt } from "@cocode/shared/relayJwt";
import { assert, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { HttpClient, HttpClientResponse, HttpServer } from "effect/http";
import * as NetAddress from "effect/net/NetAddress";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";

import * as EnvironmentKeys from "./environmentKeys.ts";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as AgentAwarenessRelay from "../relay/AgentAwarenessRelay.ts";
import * as McpClientMirror from "../relay/McpClientMirror.ts";
import * as CliTokenManager from "./CliTokenManager.ts";
import * as CloudLink from "./CloudLink.ts";
import * as ConnectReachability from "./ConnectReachability.ts";
import * as ManagedEndpointRuntime from "./ManagedEndpointRuntime.ts";
import {
  CLOUD_ENDPOINT_RUNTIME_CONFIG,
  CLOUD_HOST_REQUEST_SECRET,
  CLOUD_LINKED_USER_ID,
  CLOUD_MINT_PUBLIC_KEY,
  CLOUD_LINK_REVOKED,
  HOLD_WEBHOOKS_WHILE_OFFLINE_SECRET,
  PUBLISH_AGENT_ACTIVITY_SECRET,
  RELAY_ENVIRONMENT_CREDENTIAL_SECRET,
  RELAY_URL_SECRET,
} from "./config.ts";

const encode = (value: string) => new TextEncoder().encode(value);
const decodeMintRequest = Schema.decodeUnknownSync(RelayCloudMintCredentialRequest);

const withService = <A, E>(
  options: {
    readonly failHoldWrite?: boolean;
    readonly failActivityWrite?: boolean;
    readonly failWriteOf?: string;
    readonly relayFails?: boolean;
    readonly failActivityRead?: boolean;
    readonly failHoldRead?: boolean;
    readonly connectorHostname?: string;
    readonly requireConnectDeviceApproval?: boolean;
    readonly holdFirstRelayCall?: {
      readonly started: () => void;
      readonly released: Promise<void>;
    };
    readonly onHttpRequest?: (url: string, stored: Map<string, Uint8Array>) => Response;
  },
  body: (input: {
    readonly preferences: { readonly update: CloudLink.CloudLink["Service"]["updatePreferences"] };
    readonly stored: Map<string, Uint8Array>;
    readonly relayCalls: Array<boolean>;
    readonly link: CloudLink.CloudLink["Service"];
    readonly connectCredentialRequests: Array<
      Parameters<EnvironmentAuth.EnvironmentAuth["Service"]["issueConnectCredential"]>[0]
    >;
  }) => Effect.Effect<A, E, never>,
) =>
  Effect.gen(function* () {
    const stored = new Map<string, Uint8Array>([
      [RELAY_URL_SECRET, encode("https://relay.test")],
      [RELAY_ENVIRONMENT_CREDENTIAL_SECRET, encode("credential")],
      [HOLD_WEBHOOKS_WHILE_OFFLINE_SECRET, encode("false")],
      [PUBLISH_AGENT_ACTIVITY_SECRET, encode("false")],
    ]);
    const relayCalls: Array<boolean> = [];
    const connectCredentialRequests: Array<
      Parameters<EnvironmentAuth.EnvironmentAuth["Service"]["issueConnectCredential"]>[0]
    > = [];
    const fetch: typeof globalThis.fetch = Object.assign(
      (_input: Parameters<typeof globalThis.fetch>[0], init?: RequestInit) => {
        const payload = JSON.parse(String(init?.body)) as { holdWebhooksWhileOffline: boolean };
        relayCalls.push(payload.holdWebhooksWhileOffline);
        if (relayCalls.length === 1 && options.holdFirstRelayCall) {
          options.holdFirstRelayCall.started();
          return options.holdFirstRelayCall.released.then(() => Response.json(payload));
        }
        return options.relayFails
          ? Promise.resolve(new Response("unavailable", { status: 503 }))
          : Promise.resolve(Response.json(payload));
      },
      { preconnect: () => {} },
    );
    const { onHttpRequest } = options;
    const layerDependencies = Layer.mergeAll(
      Layer.mock(ServerSecretStore.ServerSecretStore)({
        get: (name) =>
          (options.failActivityRead && name === PUBLISH_AGENT_ACTIVITY_SECRET) ||
          (options.failHoldRead && name === HOLD_WEBHOOKS_WHILE_OFFLINE_SECRET)
            ? Effect.fail(
                new ServerSecretStore.SecretStoreReadError({
                  resource: name,
                  cause: new Error("busy"),
                }),
              )
            : Effect.sync(() => Option.fromNullishOr(stored.get(name))),
        set: (name, value) =>
          (options.failHoldWrite && name === HOLD_WEBHOOKS_WHILE_OFFLINE_SECRET) ||
          (options.failActivityWrite && name === PUBLISH_AGENT_ACTIVITY_SECRET) ||
          name === options.failWriteOf
            ? Effect.fail(
                new ServerSecretStore.SecretStorePersistError({
                  resource: name,
                  cause: new Error("read-only"),
                }),
              )
            : Effect.sync(() => void stored.set(name, value)),
        create: (name, value) => Effect.sync(() => void stored.set(name, value)),
        remove: (name) => Effect.sync(() => void stored.delete(name)),
      }),
      ServerSettings.ServerSettingsService.layerTest({
        requireConnectDeviceApproval: options.requireConnectDeviceApproval ?? false,
      }),
      ManagedPolicy.layerTest(),
      Layer.mock(ServerEnvironment.ServerEnvironment)({
        getEnvironmentId: Effect.succeed(EnvironmentId.make("environment-1")),
        getDescriptor: Effect.succeed({
          environmentId: EnvironmentId.make("environment-1"),
          label: "test-host",
          platform: { os: "linux", arch: "x64" },
          serverVersion: "0.0.0",
          capabilities: { repositoryIdentity: false },
        }),
      }),
      Layer.mock(AgentAwarenessRelay.AgentAwarenessRelay)({ requestCatchUp: () => Effect.void }),
      Layer.mock(McpClientMirror.McpClientMirror)({ requestCatchUp: () => Effect.void }),
      Layer.mock(ManagedEndpointRuntime.CloudManagedEndpointRuntime)({
        withLinkStateLock: (effect) => effect,
        applyConfig: () => Effect.succeed({ status: "disabled" }),
        inspectConnector: Effect.succeed(
          options.connectorHostname === undefined
            ? null
            : {
                pid: 1,
                readyConnections: 1,
                hostname: options.connectorHostname,
                protocol: "http2",
                origin: null,
              },
        ),
      }),
      Layer.mock(ConnectReachability.ConnectReachability)({
        latest: () => Effect.succeedNone,
      }),
      Layer.mock(EnvironmentAuth.EnvironmentAuth)({
        issueConnectCredential: (input) =>
          Effect.sync(() => {
            connectCredentialRequests.push(input);
            return { credential: "connect-credential", expiresAt: DateTime.makeUnsafe(600_000) };
          }),
      }),
      Layer.mock(CliTokenManager.CloudCliTokenManager)({}),
      Layer.mock(HttpServer.HttpServer)({
        address: NetAddress.inetAddressFromIpStringUnsafe("127.0.0.1", 3773),
      }),
      Layer.mock(ServerConfig.ServerConfig)({} as ServerConfig.ServerConfig["Service"]),
      onHttpRequest
        ? Layer.succeed(
            HttpClient.HttpClient,
            HttpClient.make((request) =>
              Effect.succeed(
                HttpClientResponse.fromWeb(request, onHttpRequest(request.url, stored)),
              ),
            ),
          )
        : FetchHttpClient.layer,
      NodeServices.layer,
      NodeCrypto.layer,
    );
    return yield* Effect.gen(function* () {
      const link = yield* CloudLink.CloudLink;
      return yield* body({
        preferences: { update: link.updatePreferences },
        stored,
        relayCalls,
        link,
        connectCredentialRequests,
      });
    }).pipe(
      Effect.provide(
        CloudLink.layer.pipe(
          Layer.provide(
            Layer.mock(EnvironmentKeys.EnvironmentSigningKey)({
              publicKey: "",
              sign: () => Effect.succeed("signed-mint-response"),
            }),
          ),
          Layer.provide(layerDependencies),
        ),
      ),
      Effect.provideService(FetchHttpClient.Fetch, fetch),
    );
  });

it.effect(
  "[control:int-mcp-owned-origin] account approval uses only the current linked tunnel origin",
  () =>
    withService({ connectorHostname: "box.relay.example.com" }, ({ link, stored }) =>
      Effect.gen(function* () {
        const origin = "https://box.relay.example.com";
        assert.isFalse(yield* link.ownsManagedOrigin(origin));
        stored.set(CLOUD_LINKED_USER_ID, encode("owner"));
        stored.set(CLOUD_ENDPOINT_RUNTIME_CONFIG, encode("configured"));
        assert.isTrue(yield* link.ownsManagedOrigin(origin));
        assert.isFalse(yield* link.ownsManagedOrigin("https://other.relay.example.com"));
        assert.isFalse(yield* link.ownsManagedOrigin("http://box.relay.example.com"));
        assert.isFalse(yield* link.ownsManagedOrigin("https://box.relay.example.com:8443"));
        stored.set(CLOUD_LINK_REVOKED, encode("true"));
        assert.isFalse(yield* link.ownsManagedOrigin(origin));
      }),
    ),
);

const unusedSecretStore: ServerSecretStore.ServerSecretStore["Service"] = {
  get: () => Effect.succeedNone,
  set: () => Effect.void,
  create: () => Effect.void,
  getOrCreateRandom: () => Effect.die("unused"),
  remove: () => Effect.void,
};

it.effect(
  "[control:auth-connect-mint] mints a CoCode Connect credential under the host's approval setting",
  () =>
    Effect.forEach([false, true], (requireConnectDeviceApproval) =>
      withService({ requireConnectDeviceApproval }, ({ link, stored, connectCredentialRequests }) =>
        Effect.gen(function* () {
          const cloudMintKeys =
            yield* EnvironmentKeys.getOrCreateEnvironmentKeyPairFromSecretStore(unusedSecretStore);
          stored.set(CLOUD_MINT_PUBLIC_KEY, encode(cloudMintKeys.publicKey));
          stored.set(CLOUD_LINKED_USER_ID, encode("cloud-user-1"));
          const proof = yield* signRelayJwt({
            privateKey: cloudMintKeys.privateKey,
            typ: RELAY_MINT_REQUEST_TYP,
            payload: {
              iss: "https://relay.test",
              aud: "cocode-env:environment-1",
              sub: "cloud-user-1",
              jti: "mint-jti-1",
              iat: 0,
              exp: 60,
              environmentId: "environment-1",
              clientProofKeyThumbprint: "client-jkt",
              cnf: { jkt: "client-jkt" },
              nonce: "mint-nonce-1",
              scope: ["environment:connect"],
            },
          });
          const minted = yield* link.mintCredential({ proof });
          assert.equal(minted.credential, "connect-credential");
          assert.deepEqual(connectCredentialRequests, [
            { proofKeyThumbprint: "client-jkt", requireApproval: requireConnectDeviceApproval },
          ]);
        }).pipe(Effect.provide(NodeCrypto.layer)),
      ),
    ),
);

it.effect(
  "[control:sync-cloud-client] sends both preferences through the configured relay client",
  () => {
    const requests: string[] = [];
    return withService(
      {
        onHttpRequest: (url) => {
          requests.push(url);
          return url.endsWith("/link-preferences")
            ? Response.json({ holdWebhooksWhileOffline: true })
            : Response.json({ ok: true });
        },
      },
      ({ preferences, stored, relayCalls, link }) =>
        Effect.gen(function* () {
          yield* preferences.update({ publishAgentActivity: true, holdWebhooksWhileOffline: true });
          assert.deepEqual(requests, [
            "https://relay.test/v1/environments/environment-1/link-preferences",
          ]);
          assert.deepEqual(stored.get(HOLD_WEBHOOKS_WHILE_OFFLINE_SECRET), encode("true"));
          stored.set(CLOUD_LINKED_USER_ID, encode("owner"));
          assert.deepEqual(yield* link.updateLiveActivityPreference(true), { ok: true });
          assert.deepEqual(requests, [
            "https://relay.test/v1/environments/environment-1/link-preferences",
            "https://relay.test/v1/environments/environment-1/live-activity-preference",
          ]);
          assert.deepEqual(relayCalls, []);
        }),
    );
  },
);

it.effect("tells the relay before saving the hold setting locally", () =>
  withService({}, ({ preferences, stored, relayCalls }) =>
    Effect.gen(function* () {
      yield* preferences.update({ publishAgentActivity: true, holdWebhooksWhileOffline: true });
      assert.deepEqual(relayCalls, [true]);
      assert.equal(
        new TextDecoder().decode(stored.get(HOLD_WEBHOOKS_WHILE_OFFLINE_SECRET)),
        "true",
      );
    }),
  ),
);

it.effect("keeps both settings unchanged when the relay refuses the hold change", () =>
  withService({ relayFails: true }, ({ preferences, stored }) =>
    Effect.gen(function* () {
      yield* preferences
        .update({ publishAgentActivity: true, holdWebhooksWhileOffline: true })
        .pipe(Effect.flip);
      assert.equal(new TextDecoder().decode(stored.get(PUBLISH_AGENT_ACTIVITY_SECRET)), "false");
      assert.equal(
        new TextDecoder().decode(stored.get(HOLD_WEBHOOKS_WHILE_OFFLINE_SECRET)),
        "false",
      );
    }),
  ),
);

it.effect(
  "[control:policy-connect-off] unlinks on startup and refuses to link or mint when the policy turns Connect off",
  () =>
    Effect.gen(function* () {
      const stored = new Map<string, Uint8Array>([
        [CLOUD_LINKED_USER_ID, encode("user-1")],
        [RELAY_URL_SECRET, encode("https://relay.test")],
        [RELAY_ENVIRONMENT_CREDENTIAL_SECRET, encode("credential")],
      ]);
      const appliedConfigs: Array<unknown> = [];
      const layerDependencies = Layer.mergeAll(
        Layer.mock(ServerSecretStore.ServerSecretStore)({
          get: (name) => Effect.sync(() => Option.fromNullishOr(stored.get(name))),
          set: (name, value) => Effect.sync(() => void stored.set(name, value)),
          create: (name, value) => Effect.sync(() => void stored.set(name, value)),
          remove: (name) => Effect.sync(() => void stored.delete(name)),
        }),
        ServerSettings.ServerSettingsService.layerTest(),
        Layer.mock(ServerEnvironment.ServerEnvironment)({}),
        Layer.mock(AgentAwarenessRelay.AgentAwarenessRelay)({}),
        Layer.mock(McpClientMirror.McpClientMirror)({}),
        Layer.mock(ManagedEndpointRuntime.CloudManagedEndpointRuntime)({
          withLinkStateLock: (effect) => effect,
          applyConfig: (config) =>
            Effect.sync(() => {
              appliedConfigs.push(config);
              return { status: "disabled" as const };
            }),
        }),
        ManagedPolicy.layerTest({
          schemaVersion: 1,
          organization: "Example Corp",
          limits: { connect: false },
        }),
        Layer.mock(ConnectReachability.ConnectReachability)({ latest: () => Effect.succeedNone }),
        Layer.mock(EnvironmentAuth.EnvironmentAuth)({}),
        Layer.mock(CliTokenManager.CloudCliTokenManager)({}),
        Layer.mock(HttpServer.HttpServer)({
          address: NetAddress.inetAddressFromIpStringUnsafe("127.0.0.1", 3773),
        }),
        ServerConfig.layerTest(process.cwd(), { prefix: "cocode-cloud-link-policy-" }).pipe(
          Layer.provide(NodeServices.layer),
        ),
        Layer.succeed(
          HttpClient.HttpClient,
          HttpClient.make(() => Effect.die("unused")),
        ),
        Layer.mock(EnvironmentKeys.EnvironmentSigningKey)({ publicKey: "" }),
        NodeServices.layer,
        NodeCrypto.layer,
      );
      yield* Effect.gen(function* () {
        const link = yield* CloudLink.CloudLink;
        assert.deepEqual([...stored.keys()], []);
        assert.deepEqual(appliedConfigs, [null]);

        const linkError = yield* link
          .applyRelayConfig({
            relayUrl: "https://relay.test",
            cloudUserId: "user-1",
            environmentCredential: "credential",
            cloudMintPublicKey: "",
            endpointRuntime: null,
          })
          .pipe(Effect.flip);
        const mintError = yield* link
          .mintCredential(decodeMintRequest({ proof: "proof" }))
          .pipe(Effect.flip);
        assert.equal(linkError.message, "Example Corp's policy does not allow CoCode Connect.");
        assert.equal(mintError._tag, "ManagedPolicyRefusedError");
        assert.equal((yield* link.linkState()).linked, false);
      }).pipe(Effect.provide(CloudLink.layer.pipe(Layer.provide(layerDependencies))));
    }),
);

it.effect(
  "[control:s2-runtime-recovery-teardown] unlink wins over held tunnel recovery and managed-by-policy denial is never retried",
  () =>
    Effect.gen(function* () {
      const initialConfig = {
        providerKind: "cloudflare_tunnel",
        connectorToken: "old-token",
        tunnelId: "tun-old",
        tunnelName: "env-old",
      } as const;
      const recoveredConfig = {
        providerKind: "cloudflare_tunnel",
        connectorToken: "new-token",
        tunnelId: "tun-new",
        tunnelName: "env-new",
      } as const;
      const stored = new Map<string, Uint8Array>([
        [CLOUD_LINKED_USER_ID, encode("user-1")],
        [RELAY_URL_SECRET, encode("https://relay.test")],
        [RELAY_ENVIRONMENT_CREDENTIAL_SECRET, encode("credential")],
        [CLOUD_ENDPOINT_RUNTIME_CONFIG, encode(JSON.stringify(initialConfig))],
      ]);
      const recoveryAtRelay = yield* Deferred.make<void>();
      const releaseRecovery = yield* Deferred.make<void>();
      const appliedConfigs: Array<unknown> = [];
      let failApplyWithPolicy = false;

      const httpClient = HttpClient.make((request) => {
        if (request.url.endsWith("/tunnel")) {
          return Deferred.succeed(recoveryAtRelay, undefined).pipe(
            Effect.andThen(Deferred.await(releaseRecovery)),
            Effect.as(
              HttpClientResponse.fromWeb(
                request,
                Response.json({
                  endpoint: {
                    httpBaseUrl: "https://env-new.connect.test",
                    wsBaseUrl: "wss://env-new.connect.test",
                    providerKind: "cloudflare_tunnel",
                  },
                  endpointRuntime: recoveredConfig,
                }),
              ),
            ),
          );
        }
        return Effect.succeed(
          HttpClientResponse.fromWeb(request, Response.json({ status: "ready" })),
        );
      });

      const layerDependencies = Layer.mergeAll(
        Layer.mock(ServerSecretStore.ServerSecretStore)({
          get: (name) => Effect.sync(() => Option.fromNullishOr(stored.get(name))),
          set: (name, value) => Effect.sync(() => void stored.set(name, value)),
          create: (name, value) => Effect.sync(() => void stored.set(name, value)),
          remove: (name) => Effect.sync(() => void stored.delete(name)),
        }),
        ServerSettings.ServerSettingsService.layerTest(),
        ManagedPolicy.layerTest(),
        Layer.mock(ServerEnvironment.ServerEnvironment)({
          getEnvironmentId: Effect.succeed(EnvironmentId.make("environment-1")),
        }),
        Layer.mock(AgentAwarenessRelay.AgentAwarenessRelay)({}),
        Layer.mock(McpClientMirror.McpClientMirror)({}),
        Layer.mock(ManagedEndpointRuntime.CloudManagedEndpointRuntime)({
          withLinkStateLock: (effect) => effect,
          applyConfig: (config) =>
            Effect.sync(() => {
              appliedConfigs.push(config);
              if (config === null) return { status: "disabled" as const };
              if (failApplyWithPolicy) {
                return {
                  status: "failed" as const,
                  providerKind: config.providerKind,
                  failure: "managed-by-policy" as const,
                  reason: "Example Corp's policy does not allow CoCode Connect.",
                };
              }
              return {
                status: "running" as const,
                providerKind: "cloudflare_tunnel" as const,
                pid: 99,
              };
            }),
        }),
        Layer.mock(ConnectReachability.ConnectReachability)({ latest: () => Effect.succeedNone }),
        Layer.mock(EnvironmentAuth.EnvironmentAuth)({}),
        Layer.mock(CliTokenManager.CloudCliTokenManager)({}),
        Layer.mock(HttpServer.HttpServer)({
          address: NetAddress.inetAddressFromIpStringUnsafe("127.0.0.1", 3773),
        }),
        ServerConfig.layerTest(process.cwd(), { prefix: "cocode-cloud-link-recovery-" }).pipe(
          Layer.provide(NodeServices.layer),
        ),
        Layer.succeed(HttpClient.HttpClient, httpClient),
        Layer.mock(EnvironmentKeys.EnvironmentSigningKey)({
          publicKey: "",
          sign: () => Effect.succeed("signed-proof"),
        }),
        NodeServices.layer,
        NodeCrypto.layer,
      );

      yield* Effect.gen(function* () {
        const link = yield* CloudLink.CloudLink;

        // 1) Managed policy denial is not retried even when retryRuntimeFailures is true.
        failApplyWithPolicy = true;
        const deniedError = yield* link
          .registerManagedTunnelRecovery("http://127.0.0.1:3773", { retryRuntimeFailures: true })
          .pipe(Effect.flip);
        assert.equal(deniedError._tag, "CloudLinkEndpointUnavailableError");
        assert.lengthOf(appliedConfigs, 1);

        // 2) Unlink (applyConfig(null)) during an in-flight recovery wins over the stale recovery.
        failApplyWithPolicy = false;
        appliedConfigs.length = 0;
        const recoverFiber = yield* link
          .recoverManagedTunnel("http://127.0.0.1:3773", initialConfig)
          .pipe(Effect.forkChild);
        yield* Deferred.await(recoveryAtRelay);
        yield* link.unlink();
        yield* Deferred.succeed(releaseRecovery, undefined);

        assert.isFalse(yield* Fiber.join(recoverFiber));
        assert.deepEqual(appliedConfigs, [null]);
        assert.isFalse((yield* link.linkState()).linked);
      }).pipe(Effect.provide(CloudLink.layer.pipe(Layer.provide(layerDependencies))));
    }),
);

const hostEnrollmentCloudMintPublicKey = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAGb9ECWmEzf6FQbrBZ9w7lshQhqowtrbLDFw4rXAxZuE=
-----END PUBLIC KEY-----`;

it.effect("clears and cancels pending host enrollment on unlink and skips stale host links", () => {
  const seenUrls: Array<string> = [];
  return withService(
    {
      onHttpRequest: (url, stored) => {
        seenUrls.push(url);
        if (url.endsWith("/link")) {
          stored.delete(CLOUD_HOST_REQUEST_SECRET);
          return Response.json({
            ok: true,
            environmentId: "environment-1",
            cloudUserId: "cloud-user-2",
            endpoint: {
              httpBaseUrl: "http://127.0.0.1:3773",
              wsBaseUrl: "ws://127.0.0.1:3773",
              providerKind: "manual",
            },
            endpointRuntime: null,
            relayIssuer: "https://relay.test",
            environmentCredential: "t3env_new_credential",
            cloudMintPublicKey: hostEnrollmentCloudMintPublicKey,
          });
        }
        return Response.json({
          requestId: "hr_AAAAAAAAAAAAAAAAAAAAAA",
          status: "cancelled",
          expiresAt: "2026-12-12T00:00:00.000Z",
          challenge: null,
        });
      },
    },
    ({ link, stored }) =>
      Effect.gen(function* () {
        const makeRecord = (requestId: string) =>
          encode(
            JSON.stringify({
              requestId,
              relayUrl: "https://relay.test",
              hostKeyThumbprint: "thumbprint",
              maskedAddress: "t***@example.com",
              status: "approved",
              expiresAt: "2026-12-12T00:00:00.000Z",
              lastError: null,
            }),
          );
        stored.set(CLOUD_HOST_REQUEST_SECRET, makeRecord("hr_AAAAAAAAAAAAAAAAAAAAAA"));
        yield* link.unlink();
        assert.isFalse(stored.has(CLOUD_HOST_REQUEST_SECRET));
        assert.deepEqual(seenUrls, [
          "https://relay.test/v1/host-requests/hr_AAAAAAAAAAAAAAAAAAAAAA/cancel",
        ]);

        assert.isFalse(
          yield* link.linkFromHostRequest("http://127.0.0.1:3773", {
            relayUrl: "https://relay.test",
            requestId: "hr_AAAAAAAAAAAAAAAAAAAAAA",
            challenge: "stale-challenge",
          }),
        );
        assert.deepEqual(seenUrls, [
          "https://relay.test/v1/host-requests/hr_AAAAAAAAAAAAAAAAAAAAAA/cancel",
        ]);

        stored.set(CLOUD_HOST_REQUEST_SECRET, makeRecord("hr_BBBBBBBBBBBBBBBBBBBBBB"));
        assert.isFalse(
          yield* link.linkFromHostRequest("http://127.0.0.1:3773", {
            relayUrl: "https://relay.test",
            requestId: "hr_BBBBBBBBBBBBBBBBBBBBBB",
            challenge: "in-flight-challenge",
          }),
        );
        assert.deepEqual(seenUrls, [
          "https://relay.test/v1/host-requests/hr_AAAAAAAAAAAAAAAAAAAAAA/cancel",
          "https://relay.test/v1/host-requests/hr_BBBBBBBBBBBBBBBBBBBBBB/link",
        ]);
        assert.isFalse(stored.has(CLOUD_LINKED_USER_ID));
        assert.isFalse(stored.has(RELAY_ENVIRONMENT_CREDENTIAL_SECRET));
      }),
  );
});

it.effect("keeps a new link retryable when the tunnel config cannot be saved", () =>
  withService({ failWriteOf: CLOUD_ENDPOINT_RUNTIME_CONFIG }, ({ link, stored }) =>
    Effect.gen(function* () {
      stored.clear();
      const error = yield* link
        .applyRelayConfig({
          relayUrl: "https://relay.test",
          cloudUserId: "cloud-user-2",
          environmentCredential: "t3env_new_credential",
          cloudMintPublicKey: hostEnrollmentCloudMintPublicKey,
          endpointRuntime: { providerKind: "cloudflare_tunnel", connectorToken: "test-token" },
        })
        .pipe(Effect.flip);
      assert.strictEqual(error._tag, "CloudLinkInternalError");
      assert.isTrue(stored.has(RELAY_ENVIRONMENT_CREDENTIAL_SECRET));
      assert.isFalse(stored.has(CLOUD_LINKED_USER_ID));
    }),
  ),
);
