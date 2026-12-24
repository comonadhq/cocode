import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { type AuthSessionId, EnvironmentId } from "@cocode/contracts/baseSchemas";
import {
  RelayMcpClientsPublishProofPayload,
  RelayMcpClientsPublishRequest,
} from "@cocode/contracts/relay";
import { RELAY_MCP_CLIENTS_PUBLISH_TYP, verifyRelayJwt } from "@cocode/shared/relayJwt";
import { expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as TestClock from "effect/testing/TestClock";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as McpClients from "../auth/McpClients.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import {
  RELAY_ENVIRONMENT_CREDENTIAL_SECRET,
  RELAY_ISSUER_SECRET,
  RELAY_URL_SECRET,
} from "../cloud/config.ts";
import * as EnvironmentKeys from "../cloud/environmentKeys.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as McpClientMirror from "./McpClientMirror.ts";

const ENVIRONMENT_ID = EnvironmentId.make("mirror-environment");
const RELAY_URL = "https://relay.example.test";
const REDIRECT_HOST = "localhost:51234";

interface Publication {
  readonly url: string;
  readonly authorization: string | null;
  readonly proof: string;
}

const decodePublishRequest = Schema.decodeUnknownSync(
  Schema.fromJsonString(RelayMcpClientsPublishRequest),
);

const relayFetch = (publications: Queue.Queue<Publication>): typeof globalThis.fetch =>
  Object.assign(
    (
      input: Parameters<typeof globalThis.fetch>[0],
      init?: Parameters<typeof globalThis.fetch>[1],
    ) => {
      const body = init?.body;
      if (typeof body !== "string" && !(body instanceof Uint8Array)) {
        return Promise.reject(new Error("Expected a serialized MCP client publish request"));
      }
      const { proof } = decodePublishRequest(
        typeof body === "string" ? body : new TextDecoder().decode(body),
      );
      Queue.offerUnsafe(publications, {
        url: String(input),
        authorization: new Headers(init?.headers).get("authorization"),
        proof,
      });
      return Promise.resolve(Response.json({ ok: true }));
    },
    { preconnect: () => {} },
  );

const observeRelayUrlReads = (reads: Queue.Queue<void>) =>
  Layer.effect(
    ServerSecretStore.ServerSecretStore,
    ServerSecretStore.make.pipe(
      Effect.map((store) =>
        ServerSecretStore.ServerSecretStore.of({
          ...store,
          get: (name) =>
            store
              .get(name)
              .pipe(
                Effect.tap(() =>
                  name === RELAY_URL_SECRET ? Queue.offer(reads, undefined) : Effect.void,
                ),
              ),
        }),
      ),
    ),
  );

const layerMirror = <E, R>(secrets: Layer.Layer<ServerSecretStore.ServerSecretStore, E, R>) =>
  McpClientMirror.layer.pipe(
    Layer.provide(FetchHttpClient.layer),
    Layer.provideMerge(McpClients.layer),
    Layer.provideMerge(EnvironmentAuth.layer),
    Layer.provide(ManagedPolicy.layerTest()),
    Layer.provideMerge(EnvironmentKeys.layer),
    Layer.provide(SqlitePersistence.layerMemory),
    Layer.provideMerge(secrets),
    Layer.provide(ServerEnvironment.layerIdentity),
    Layer.provide(
      Layer.succeed(
        ServerEnvironment.ServerEnvironment,
        ServerEnvironment.ServerEnvironment.of({
          getEnvironmentId: Effect.succeed(ENVIRONMENT_ID),
          getDescriptor: Effect.succeed({
            environmentId: ENVIRONMENT_ID,
            label: "Mirror Test",
            platform: { os: "linux", arch: "x64" },
            serverVersion: "0.0.0",
            capabilities: { repositoryIdentity: false },
          }),
        }),
      ),
    ),
    Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "cocode-mcp-mirror-test-" })),
  );

const withRelay = <A, E, R, LE, LR>(
  secrets: Layer.Layer<ServerSecretStore.ServerSecretStore, LE, LR>,
  body: (publications: Queue.Queue<Publication>) => Effect.Effect<A, E, R>,
) =>
  Queue.unbounded<Publication>().pipe(
    Effect.flatMap((publications) =>
      Effect.scoped(body(publications)).pipe(
        Effect.provide(layerMirror(secrets)),
        Effect.provideService(FetchHttpClient.Fetch, relayFetch(publications)),
      ),
    ),
  );

const link = Effect.gen(function* () {
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const bytes = (value: string) => new TextEncoder().encode(value);
  yield* secrets.set(RELAY_URL_SECRET, bytes(RELAY_URL));
  yield* secrets.set(RELAY_ISSUER_SECRET, bytes(`${RELAY_URL}/`));
  yield* secrets.set(RELAY_ENVIRONMENT_CREDENTIAL_SECRET, bytes("environment-credential"));
});

const grant = (label: string) =>
  McpClients.McpClients.pipe(
    Effect.flatMap((clients) =>
      clients.issueGrant({
        label,
        access: "approval-required",
        peerLink: false,
        client: { deviceType: "bot" },
        redirectHost: REDIRECT_HOST,
        clientId: "claude-code-client",
      }),
    ),
  );

const listedGrant = (sessionId: AuthSessionId, label: string, issuedAt: DateTime.Utc) => ({
  sessionId,
  label,
  credential: "oauth",
  access: "approval-required",
  redirectHost: REDIRECT_HOST,
  issuedAt,
  expiresAt: DateTime.add(issuedAt, { days: 90 }),
  lastUsedAt: null,
});

const takeSnapshot = Effect.fn("test.takeSnapshot")(function* (
  publications: Queue.Queue<Publication>,
) {
  const publication = yield* Queue.take(publications);
  expect({ url: publication.url, authorization: publication.authorization }).toEqual({
    url: `${RELAY_URL}/v1/environments/${ENVIRONMENT_ID}/mcp-clients`,
    authorization: "Bearer environment-credential",
  });
  const { publicKey } = yield* EnvironmentKeys.getOrCreateEnvironmentKeyPairFromSecretStore(
    yield* ServerSecretStore.ServerSecretStore,
  );
  const proof = yield* verifyRelayJwt(Schema.toCodecJson(RelayMcpClientsPublishProofPayload), {
    publicKey,
    token: publication.proof,
    typ: RELAY_MCP_CLIENTS_PUBLISH_TYP,
    issuer: `cocode-env:${ENVIRONMENT_ID}`,
    audience: RELAY_URL,
  });
  expect({ sub: proof.sub, environmentId: proof.environmentId }).toEqual({
    sub: ENVIRONMENT_ID,
    environmentId: ENVIRONMENT_ID,
  });
  return proof.snapshot;
});

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("McpClientMirror.layer", (it) => {
  it.effect("publishes at start and again each hour when nothing changed", () =>
    withRelay(ServerSecretStore.layer, (publications) =>
      Effect.gen(function* () {
        yield* link;
        const start = yield* DateTime.now;
        const issued = yield* grant("Claude Code");
        yield* (yield* McpClientMirror.McpClientMirror).start();
        const clients = [listedGrant(issued.sessionId, "Claude Code", start)];

        expect(yield* takeSnapshot(publications)).toEqual({ generatedAt: start, clients });

        yield* TestClock.adjust(McpClientMirror.MCP_CLIENT_MIRROR_RESYNC_INTERVAL);
        expect(yield* takeSnapshot(publications)).toEqual({
          generatedAt: DateTime.addDuration(
            start,
            McpClientMirror.MCP_CLIENT_MIRROR_RESYNC_INTERVAL,
          ),
          clients,
        });
      }),
    ),
  );

  it.effect("drops a revoked client from the next snapshot", () =>
    withRelay(ServerSecretStore.layer, (publications) =>
      Effect.gen(function* () {
        yield* link;
        const start = yield* DateTime.now;
        const later = DateTime.add(start, { seconds: 1 });
        const kept = yield* grant("Claude Code");
        yield* TestClock.adjust("1 second");
        const revoked = yield* grant("Codex");
        yield* (yield* McpClientMirror.McpClientMirror).start();
        const keptClient = listedGrant(kept.sessionId, "Claude Code", start);

        expect(yield* takeSnapshot(publications)).toEqual({
          generatedAt: later,
          clients: [listedGrant(revoked.sessionId, "Codex", later), keptClient],
        });

        yield* (yield* SessionStore.SessionStore).revoke(revoked.sessionId);
        yield* TestClock.adjust(McpClientMirror.MCP_CLIENT_MIRROR_DEBOUNCE);
        expect(yield* takeSnapshot(publications)).toEqual({
          generatedAt: DateTime.addDuration(later, McpClientMirror.MCP_CLIENT_MIRROR_DEBOUNCE),
          clients: [keptClient],
        });
      }),
    ),
  );

  it.effect("publishes nothing while unlinked, then publishes on the link catch-up", () =>
    Effect.gen(function* () {
      const relayUrlReads = yield* Queue.unbounded<void>();
      yield* withRelay(observeRelayUrlReads(relayUrlReads), (publications) =>
        Effect.gen(function* () {
          const start = yield* DateTime.now;
          const mirror = yield* McpClientMirror.McpClientMirror;
          yield* mirror.start();
          yield* Queue.take(relayUrlReads);
          const issued = yield* grant("Claude Code");
          yield* TestClock.adjust(McpClientMirror.MCP_CLIENT_MIRROR_DEBOUNCE);
          yield* Queue.take(relayUrlReads);

          expect(yield* Queue.size(publications)).toBe(0);

          yield* link;
          yield* mirror.requestCatchUp();
          expect(yield* takeSnapshot(publications)).toEqual({
            generatedAt: DateTime.addDuration(start, McpClientMirror.MCP_CLIENT_MIRROR_DEBOUNCE),
            clients: [listedGrant(issued.sessionId, "Claude Code", start)],
          });
        }),
      );
    }),
  );
});
