import { EnvironmentId } from "@cocode/contracts/baseSchemas";
import type { ManagedPolicyDocument } from "@cocode/contracts/managedPolicy";
import { RelayCloudMintCredentialRequest } from "@cocode/contracts/relay";
import { RELAY_MINT_REQUEST_TYP, signRelayJwt } from "@cocode/shared/relayJwt";
import { assert, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpServer from "effect/http/HttpServer";
import * as NetAddress from "effect/net/NetAddress";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";

import * as EnvironmentKeys from "./environmentKeys.ts";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ExternalLauncher from "../process/externalLauncher.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as CliTokenManager from "./CliTokenManager.ts";
import * as CloudLink from "./CloudLink.ts";
import * as ConnectReachability from "./ConnectReachability.ts";
import * as ManagedEndpointRuntime from "./ManagedEndpointRuntime.ts";
import {
  AGENT_ACTIVITY_PENDING_REMOVALS_SECRET,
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

const unusedSecretStore: ServerSecretStore.ServerSecretStore["Service"] = {
  get: () => Effect.succeedNone,
  set: () => Effect.void,
  create: () => Effect.void,
  getOrCreateRandom: () => Effect.die("unused"),
  remove: () => Effect.void,
};

const makeCloudMintKeys = () =>
  EnvironmentKeys.getOrCreateEnvironmentKeyPairFromSecretStore(unusedSecretStore).pipe(
    Effect.provide(NodeCrypto.layer),
  );

const layerTestServerEnvironment = Layer.succeed(
  ServerEnvironment.ServerEnvironment,
  ServerEnvironment.ServerEnvironment.of({
    getEnvironmentId: Effect.succeed(EnvironmentId.make("environment-1")),
    getDescriptor: Effect.succeed({
      environmentId: EnvironmentId.make("environment-1"),
      label: "test-host",
      platform: { os: "linux", arch: "x64" },
      serverVersion: "0.0.0",
      capabilities: { repositoryIdentity: false },
    }),
  }),
);

const layerTestHttpServer = Layer.succeed(
  HttpServer.HttpServer,
  HttpServer.HttpServer.of({
    address: NetAddress.inetAddressFromIpStringUnsafe("127.0.0.1", 3773),
    serve: () => Effect.void,
  }),
);

const makeEndpointRuntimeLayer = (
  applyConfig: ManagedEndpointRuntime.CloudManagedEndpointRuntime["Service"]["applyConfig"] = () =>
    Effect.succeed({ status: "disabled" }),
  connectorHostname?: string,
) =>
  Layer.succeed(
    ManagedEndpointRuntime.CloudManagedEndpointRuntime,
    ManagedEndpointRuntime.CloudManagedEndpointRuntime.of({
      applyConfig,
      inspectConnector: Effect.succeed(
        connectorHostname === undefined
          ? null
          : {
              pid: 1,
              readyConnections: 1,
              hostname: connectorHostname,
              protocol: "http2",
              origin: null,
              connectedOrConfiguredAt: Effect.succeed(0),
              tunnelChanged: Effect.succeed(false),
            },
      ),
      readinessChanged: Stream.never,
      recoveryRequests: Stream.never,
      requestRecovery: () => Effect.void,
      restartConnector: () => Effect.succeed(false),
      tunnelConnected: Stream.never,
      tunnelWanted: Stream.empty,
      withLinkStateLock: (effect) => effect,
    }),
  );

const makeBaseLayer = (
  prefix: string,
  options?: {
    readonly managedPolicy?: ReturnType<typeof ManagedPolicy.layerTest>;
    readonly requireConnectDeviceApproval?: boolean;
  },
) => {
  const layerConfig = ServerConfig.layerTest(process.cwd(), { prefix }).pipe(
    Layer.provide(NodeServices.layer),
  );
  return Layer.mergeAll(
    NodeServices.layer,
    NodeCrypto.layer,
    layerConfig,
    ServerSettings.ServerSettingsService.layerTest(
      options?.requireConnectDeviceApproval === undefined
        ? undefined
        : { requireConnectDeviceApproval: options.requireConnectDeviceApproval },
    ),
    options?.managedPolicy ?? ManagedPolicy.layerTest(),
    SqlitePersistence.layerMemory.pipe(Layer.provide(NodeServices.layer)),
    ServerEnvironment.layerIdentity.pipe(
      Layer.provide(layerConfig),
      Layer.provide(NodeServices.layer),
      Layer.provide(NodeCrypto.layer),
    ),
  );
};

const readSecretText = (secrets: ServerSecretStore.ServerSecretStore["Service"], name: string) =>
  secrets
    .get(name)
    .pipe(
      Effect.map((value) => (Option.isSome(value) ? new TextDecoder().decode(value.value) : null)),
    );

const linkedSecrets = (cloudMintPublicKey: string) =>
  [
    [RELAY_URL_SECRET, "https://relay.test"],
    [RELAY_ENVIRONMENT_CREDENTIAL_SECRET, "credential"],
    [HOLD_WEBHOOKS_WHILE_OFFLINE_SECRET, "false"],
    [PUBLISH_AGENT_ACTIVITY_SECRET, "false"],
    [CLOUD_MINT_PUBLIC_KEY, cloudMintPublicKey],
    [CLOUD_LINKED_USER_ID, "cloud-user-1"],
  ] as const;

const withService = <A, E>(
  options: {
    readonly policy?: ManagedPolicyDocument;
    /** The stored secrets before the service starts. Defaults to a linked environment. */
    readonly seed?: ReadonlyArray<readonly [name: string, value: string]>;
    readonly failWriteOf?: string;
    readonly relayFails?: boolean;
    readonly connectorHostname?: string;
    readonly requireConnectDeviceApproval?: boolean;
    readonly onHttpRequest?: (
      url: string,
      secrets: ServerSecretStore.ServerSecretStore["Service"],
    ) => Effect.Effect<Response, ServerSecretStore.SecretStoreError>;
  },
  body: (input: {
    readonly link: CloudLink.CloudLink["Service"];
    readonly secrets: ServerSecretStore.ServerSecretStore["Service"];
    readonly listSecretNames: () => Effect.Effect<ReadonlyArray<string>>;
    readonly relayCalls: Array<boolean>;
    readonly cloudMintKeys: Effect.Success<ReturnType<typeof makeCloudMintKeys>>;
    readonly awarenessLinkForgets: Array<true>;
    readonly appliedConfigs: Array<unknown>;
    readonly connectCredentialRequests: Array<
      Parameters<EnvironmentAuth.EnvironmentAuth["Service"]["issueConnectCredential"]>[0]
    >;
  }) => Effect.Effect<A, E, never>,
) =>
  Effect.gen(function* () {
    const cloudMintKeys = yield* makeCloudMintKeys();
    const relayCalls: Array<boolean> = [];
    const awarenessLinkForgets: Array<true> = [];
    const appliedConfigs: Array<unknown> = [];
    const connectCredentialRequests: Array<
      Parameters<EnvironmentAuth.EnvironmentAuth["Service"]["issueConnectCredential"]>[0]
    > = [];
    const layerBase = makeBaseLayer("cocode-cloud-link-", {
      ...(options.policy === undefined
        ? {}
        : { managedPolicy: ManagedPolicy.layerTest(options.policy) }),
      ...(options.requireConnectDeviceApproval === undefined
        ? {}
        : { requireConnectDeviceApproval: options.requireConnectDeviceApproval }),
    });
    const layerRealSecrets = ServerSecretStore.layer.pipe(
      Layer.tap((context) => {
        const store = Context.get(context, ServerSecretStore.ServerSecretStore);
        return Effect.forEach(
          options.seed ?? linkedSecrets(cloudMintKeys.publicKey),
          ([name, value]) => store.set(name, encode(value)),
        );
      }),
      Layer.provide(layerBase),
    );
    const layerSecrets =
      options.failWriteOf === undefined
        ? layerRealSecrets
        : Layer.effect(
            ServerSecretStore.ServerSecretStore,
            Effect.gen(function* () {
              const real = yield* ServerSecretStore.ServerSecretStore;
              return ServerSecretStore.ServerSecretStore.of({
                ...real,
                set: (name, value) =>
                  name === options.failWriteOf
                    ? Effect.fail(
                        new ServerSecretStore.SecretStorePersistError({
                          resource: name,
                          cause: new Error("read-only"),
                        }),
                      )
                    : real.set(name, value),
              });
            }),
          ).pipe(Layer.provide(layerRealSecrets));
    const layerAuth = Layer.effect(
      EnvironmentAuth.EnvironmentAuth,
      Effect.gen(function* () {
        const real = yield* EnvironmentAuth.EnvironmentAuth;
        return EnvironmentAuth.EnvironmentAuth.of({
          ...real,
          issueConnectCredential: (input) =>
            Effect.sync(() => {
              connectCredentialRequests.push(input);
            }).pipe(Effect.andThen(real.issueConnectCredential(input))),
        });
      }),
    ).pipe(
      Layer.provide(
        EnvironmentAuth.layer.pipe(Layer.provide(layerSecrets), Layer.provide(layerBase)),
      ),
    );
    const layerHttpClient = options.onHttpRequest
      ? Layer.effect(
          HttpClient.HttpClient,
          Effect.gen(function* () {
            const secrets = yield* ServerSecretStore.ServerSecretStore;
            return HttpClient.make((request) =>
              options.onHttpRequest!(request.url, secrets).pipe(
                Effect.map((response) => HttpClientResponse.fromWeb(request, response)),
                Effect.orDie,
              ),
            );
          }),
        ).pipe(Layer.provide(layerSecrets))
      : Layer.succeed(
          HttpClient.HttpClient,
          HttpClient.make((request) =>
            Effect.sync(() => {
              const bodyText =
                request.body._tag === "Uint8Array"
                  ? new TextDecoder().decode(request.body.body)
                  : "";
              const payload = JSON.parse(bodyText) as { holdWebhooksWhileOffline: boolean };
              relayCalls.push(payload.holdWebhooksWhileOffline);
              return HttpClientResponse.fromWeb(
                request,
                options.relayFails
                  ? new Response("unavailable", { status: 503 })
                  : Response.json(payload),
              );
            }),
          ),
        );
    const layerEndpointRuntime = makeEndpointRuntimeLayer(
      (config) =>
        Effect.sync(() => {
          appliedConfigs.push(config);
          return { status: "disabled" as const };
        }),
      options.connectorHostname,
    );
    const layerDependencies = Layer.mergeAll(
      layerBase,
      layerSecrets,
      layerTestServerEnvironment,
      layerEndpointRuntime,
      ConnectReachability.layer.pipe(
        Layer.provide(
          Layer.mergeAll(layerEndpointRuntime, layerSecrets, layerHttpClient, layerBase),
        ),
      ),
      layerAuth,
      CliTokenManager.layer.pipe(
        Layer.provide(ExternalLauncher.layer),
        Layer.provide(Layer.mergeAll(layerSecrets, layerHttpClient, layerBase)),
      ),
      layerTestHttpServer,
      layerHttpClient,
    );
    return yield* Effect.gen(function* () {
      const link = yield* CloudLink.CloudLink;
      const secrets = yield* ServerSecretStore.ServerSecretStore;
      const fs = yield* FileSystem.FileSystem;
      const config = yield* ServerConfig.ServerConfig;
      const listSecretNames = () =>
        fs.readDirectory(config.secretsDir).pipe(
          Effect.map((entries) => entries.map((entry) => entry.replace(/\.bin$/, ""))),
          Effect.orElseSucceed(() => []),
        );
      return yield* body({
        link,
        secrets,
        listSecretNames,
        relayCalls,
        cloudMintKeys,
        awarenessLinkForgets,
        appliedConfigs,
        connectCredentialRequests,
      });
    }).pipe(
      Effect.provide(
        CloudLink.layerWithAwarenessCatchUp(
          undefined,
          undefined,
          Effect.sync(() => {
            awarenessLinkForgets.push(true);
          }),
        ).pipe(Layer.provideMerge(EnvironmentKeys.layer), Layer.provideMerge(layerDependencies)),
      ),
    );
  });

it.effect(
  "[control:int-mcp-owned-origin] account approval uses only the current linked tunnel origin",
  () =>
    withService({ connectorHostname: "box.relay.example.com" }, ({ link, secrets }) =>
      Effect.gen(function* () {
        yield* secrets.remove(CLOUD_LINKED_USER_ID);
        const origin = "https://box.relay.example.com";
        assert.isFalse(yield* link.ownsManagedOrigin(origin));
        yield* secrets.set(CLOUD_LINKED_USER_ID, encode("owner"));
        yield* secrets.set(CLOUD_ENDPOINT_RUNTIME_CONFIG, encode("configured"));
        assert.isTrue(yield* link.ownsManagedOrigin(origin));
        assert.isFalse(yield* link.ownsManagedOrigin("https://other.relay.example.com"));
        assert.isFalse(yield* link.ownsManagedOrigin("http://box.relay.example.com"));
        assert.isFalse(yield* link.ownsManagedOrigin("https://box.relay.example.com:8443"));
        yield* secrets.set(CLOUD_LINK_REVOKED, encode("true"));
        assert.isFalse(yield* link.ownsManagedOrigin(origin));
      }),
    ),
);

it.effect(
  "[control:auth-connect-mint] mints a CoCode Connect credential under the host's approval setting",
  () =>
    Effect.forEach([false, true], (requireConnectDeviceApproval) =>
      withService(
        { requireConnectDeviceApproval },
        ({ link, cloudMintKeys, connectCredentialRequests }) =>
          Effect.gen(function* () {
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
            }).pipe(Effect.provide(NodeCrypto.layerSignature));
            const minted = yield* link.mintCredential({ proof });
            assert.isAbove(minted.credential.length, 0);
            assert.deepEqual(connectCredentialRequests, [
              { proofKeyThumbprint: "client-jkt", requireApproval: requireConnectDeviceApproval },
            ]);
          }),
      ),
    ),
);

it.effect(
  "[control:sync-cloud-client] sends both preferences through the configured relay client",
  () => {
    const requests: string[] = [];
    return withService(
      {
        onHttpRequest: (url) =>
          Effect.sync(() => {
            requests.push(url);
            return url.endsWith("/link-preferences")
              ? Response.json({ holdWebhooksWhileOffline: true })
              : Response.json({ ok: true });
          }),
      },
      ({ link, secrets, relayCalls }) =>
        Effect.gen(function* () {
          yield* link.updatePreferences({
            publishAgentActivity: true,
            holdWebhooksWhileOffline: true,
          });
          assert.deepEqual(requests, [
            "https://relay.test/v1/environments/environment-1/link-preferences",
          ]);
          assert.equal(yield* readSecretText(secrets, HOLD_WEBHOOKS_WHILE_OFFLINE_SECRET), "true");
          yield* secrets.set(CLOUD_LINKED_USER_ID, encode("owner"));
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
  withService({}, ({ link, secrets, relayCalls }) =>
    Effect.gen(function* () {
      yield* link.updatePreferences({ publishAgentActivity: true, holdWebhooksWhileOffline: true });
      assert.deepEqual(relayCalls, [true]);
      assert.equal(yield* readSecretText(secrets, HOLD_WEBHOOKS_WHILE_OFFLINE_SECRET), "true");
    }),
  ),
);

it.effect("keeps both settings unchanged when the relay refuses the hold change", () =>
  withService({ relayFails: true }, ({ link, secrets }) =>
    Effect.gen(function* () {
      yield* link
        .updatePreferences({ publishAgentActivity: true, holdWebhooksWhileOffline: true })
        .pipe(Effect.flip);
      assert.equal(yield* readSecretText(secrets, PUBLISH_AGENT_ACTIVITY_SECRET), "false");
      assert.equal(yield* readSecretText(secrets, HOLD_WEBHOOKS_WHILE_OFFLINE_SECRET), "false");
    }),
  ),
);

it.effect("mints a CoCode Connect credential and hashes long replay markers", () =>
  withService({}, ({ link, connectCredentialRequests, listSecretNames, cloudMintKeys }) =>
    Effect.gen(function* () {
      const before = new Set(yield* listSecretNames());
      const proof = yield* signRelayJwt({
        privateKey: cloudMintKeys.privateKey,
        typ: RELAY_MINT_REQUEST_TYP,
        payload: {
          iss: "https://relay.test",
          aud: "cocode-env:environment-1",
          sub: "cloud-user-1",
          jti: "../mint-jti-1".padEnd(300, "x"),
          iat: 0,
          exp: 60,
          environmentId: "environment-1",
          clientProofKeyThumbprint: "client-jkt",
          cnf: { jkt: "client-jkt" },
          nonce: "mint-nonce-1",
          scope: ["environment:connect"],
        },
      }).pipe(Effect.provide(NodeCrypto.layerSignature));
      yield* link.mintCredential({ proof });
      assert.deepEqual(connectCredentialRequests, [
        { proofKeyThumbprint: "client-jkt", requireApproval: false },
      ]);
      const markers = (yield* listSecretNames()).filter((name) => !before.has(name)).toSorted();
      assert.lengthOf(markers, 2);
      assert.match(markers[0]!, /^cloud-mint-jti-[0-9a-f]{64}$/);
      assert.match(markers[1]!, /^cloud-mint-nonce-[0-9a-f]{64}$/);
    }),
  ),
);

it.effect(
  "[control:policy-connect-off] unlinks on startup and refuses to link or mint when the policy turns Connect off",
  () =>
    withService(
      {
        policy: { schemaVersion: 1, organization: "Example Corp", limits: { connect: false } },
        seed: [
          [CLOUD_LINKED_USER_ID, "user-1"],
          [RELAY_URL_SECRET, "https://relay.test"],
          [RELAY_ENVIRONMENT_CREDENTIAL_SECRET, "credential"],
        ],
        onHttpRequest: () => Effect.die("unused"),
      },
      ({ link, secrets, appliedConfigs, cloudMintKeys }) =>
        Effect.gen(function* () {
          assert.isTrue(Option.isNone(yield* secrets.get(CLOUD_LINKED_USER_ID)));
          assert.isTrue(Option.isNone(yield* secrets.get(RELAY_URL_SECRET)));
          assert.isTrue(Option.isNone(yield* secrets.get(RELAY_ENVIRONMENT_CREDENTIAL_SECRET)));
          assert.deepEqual(appliedConfigs, [null]);

          const applyError = yield* link
            .applyRelayConfig({
              relayUrl: "https://relay.test",
              cloudUserId: "user-1",
              environmentCredential: "credential",
              cloudMintPublicKey: cloudMintKeys.publicKey,
              endpointRuntime: null,
            })
            .pipe(Effect.flip);
          const mintError = yield* link
            .mintCredential(decodeMintRequest({ proof: "unused-proof" }))
            .pipe(Effect.flip);
          assert.equal(applyError.message, "Example Corp's policy does not allow CoCode Connect.");
          assert.equal(mintError._tag, "ManagedPolicyRefusedError");
          assert.equal((yield* link.linkState()).linked, false);
        }),
    ),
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

      const layerBase = makeBaseLayer("cocode-cloud-link-recovery-");
      const layerSecrets = ServerSecretStore.layer.pipe(
        Layer.tap((context) => {
          const store = Context.get(context, ServerSecretStore.ServerSecretStore);
          return Effect.all([
            store.set(CLOUD_LINKED_USER_ID, encode("user-1")),
            store.set(RELAY_URL_SECRET, encode("https://relay.test")),
            store.set(RELAY_ENVIRONMENT_CREDENTIAL_SECRET, encode("credential")),
            store.set(CLOUD_ENDPOINT_RUNTIME_CONFIG, encode(JSON.stringify(initialConfig))),
          ]);
        }),
        Layer.provide(layerBase),
      );
      const layerEndpointRuntime = makeEndpointRuntimeLayer((config) =>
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
      );
      const layerHttpClient = Layer.succeed(HttpClient.HttpClient, httpClient);
      const layerDependencies = Layer.mergeAll(
        layerBase,
        layerSecrets,
        layerTestServerEnvironment,
        layerEndpointRuntime,
        ConnectReachability.layer.pipe(
          Layer.provide(
            Layer.mergeAll(layerEndpointRuntime, layerSecrets, layerHttpClient, layerBase),
          ),
        ),
        EnvironmentAuth.layer.pipe(Layer.provide(layerSecrets), Layer.provide(layerBase)),
        CliTokenManager.layer.pipe(
          Layer.provide(ExternalLauncher.layer),
          Layer.provide(Layer.mergeAll(layerSecrets, layerHttpClient, layerBase)),
        ),
        layerTestHttpServer,
        layerHttpClient,
      );

      yield* Effect.gen(function* () {
        const link = yield* CloudLink.CloudLink;

        failApplyWithPolicy = true;
        const deniedError = yield* link
          .registerManagedTunnelRecovery("http://127.0.0.1:3773", { retryRuntimeFailures: true })
          .pipe(Effect.flip);
        assert.equal(deniedError._tag, "CloudLinkEndpointUnavailableError");
        assert.lengthOf(appliedConfigs, 1);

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
      }).pipe(
        Effect.provide(
          CloudLink.layerWithAwarenessCatchUp().pipe(
            Layer.provideMerge(EnvironmentKeys.layer),
            Layer.provideMerge(layerDependencies),
          ),
        ),
      );
    }),
);

const hostEnrollmentCloudMintPublicKey = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAGb9ECWmEzf6FQbrBZ9w7lshQhqowtrbLDFw4rXAxZuE=
-----END PUBLIC KEY-----`;

it.effect("clears and cancels pending host enrollment on unlink and skips stale host links", () => {
  const seenUrls: Array<string> = [];
  return withService(
    {
      onHttpRequest: (url, secrets) =>
        Effect.gen(function* () {
          seenUrls.push(url);
          if (url.endsWith("/link")) {
            yield* secrets.remove(CLOUD_HOST_REQUEST_SECRET);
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
        }),
    },
    ({ link, secrets, awarenessLinkForgets }) =>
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
        yield* secrets.set(CLOUD_HOST_REQUEST_SECRET, makeRecord("hr_AAAAAAAAAAAAAAAAAAAAAA"));
        yield* secrets.set(AGENT_ACTIVITY_PENDING_REMOVALS_SECRET, encode('["thread-stale"]'));
        yield* link.unlink();
        assert.isTrue(Option.isNone(yield* secrets.get(CLOUD_HOST_REQUEST_SECRET)));
        assert.isTrue(Option.isNone(yield* secrets.get(AGENT_ACTIVITY_PENDING_REMOVALS_SECRET)));
        assert.equal(awarenessLinkForgets.length, 1);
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

        yield* secrets.set(CLOUD_HOST_REQUEST_SECRET, makeRecord("hr_BBBBBBBBBBBBBBBBBBBBBB"));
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
        assert.isTrue(Option.isNone(yield* secrets.get(CLOUD_LINKED_USER_ID)));
        assert.isTrue(Option.isNone(yield* secrets.get(RELAY_ENVIRONMENT_CREDENTIAL_SECRET)));
      }),
  );
});

it.effect("keeps a new link retryable when the tunnel config cannot be saved", () =>
  withService(
    { seed: [], failWriteOf: CLOUD_ENDPOINT_RUNTIME_CONFIG },
    ({ link, secrets, cloudMintKeys }) =>
      Effect.gen(function* () {
        const error = yield* link
          .applyRelayConfig({
            relayUrl: "https://relay.test",
            cloudUserId: "cloud-user-2",
            environmentCredential: "t3env_new_credential",
            cloudMintPublicKey: cloudMintKeys.publicKey,
            endpointRuntime: { providerKind: "cloudflare_tunnel", connectorToken: "test-token" },
          })
          .pipe(Effect.flip);
        assert.strictEqual(error._tag, "CloudLinkInternalError");
        assert.isTrue(Option.isSome(yield* secrets.get(RELAY_ENVIRONMENT_CREDENTIAL_SECRET)));
        assert.isTrue(Option.isNone(yield* secrets.get(CLOUD_LINKED_USER_ID)));
      }),
  ),
);
