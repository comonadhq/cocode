import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ExternalLauncher from "../process/externalLauncher.ts";
import * as CliTokenManager from "./CliTokenManager.ts";
import { CloudCliTokenManager, type PersistedToken } from "./CliTokenManager.ts";
import { authorizeReleaseFeedRequests, resolveReleaseFeedToken } from "./releaseFeedAuth.ts";

const resolveWith = (connectToken: Option.Option<PersistedToken>) => {
  const layerTokenManager = Layer.effect(
    CloudCliTokenManager,
    Effect.map(CloudCliTokenManager, (base) =>
      CloudCliTokenManager.of({
        ...base,
        getExisting: Effect.succeed(connectToken),
        hasCredential: Effect.succeed(Option.isSome(connectToken)),
      }),
    ),
  ).pipe(
    Layer.provide(CliTokenManager.layer),
    Layer.provide(ServerSecretStore.layer),
    Layer.provide(ExternalLauncher.layer),
    Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "cocode-release-feed-auth-" })),
    Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, FetchHttpClient.layer)),
  );
  return resolveReleaseFeedToken.pipe(
    Effect.provide(
      Layer.mergeAll(
        ConfigProvider.layer(ConfigProvider.fromEnv({ env: { COCODE_ACCESS_TOKEN: "env-tok" } })),
        layerTokenManager,
      ),
    ),
  );
};

it.effect("prefers the refreshable cocode connect sign-in over COCODE_ACCESS_TOKEN", () =>
  Effect.gen(function* () {
    const token = yield* resolveWith(
      Option.some({ accessToken: "connect-tok", refreshToken: "r", expiresAtEpochMs: 0 }),
    );
    assert.deepStrictEqual(token, Option.some("connect-tok"));
  }),
);

it.effect("uses COCODE_ACCESS_TOKEN when this machine has no cocode connect sign-in", () =>
  Effect.gen(function* () {
    assert.deepStrictEqual(yield* resolveWith(Option.none()), Option.some("env-tok"));
  }),
);

it.effect("sends the sign-in token to the release feed only", () =>
  Effect.gen(function* () {
    const seen = new Map<string, string | undefined>();
    const base = HttpClient.make((request) => {
      seen.set(request.url, request.headers.authorization);
      return Effect.succeed(HttpClientResponse.fromWeb(request, new Response("ok")));
    });
    const client = authorizeReleaseFeedRequests(base, Option.some("tok"));
    yield* client.execute(HttpClientRequest.get("https://code.comonad.co.uk/releases/latest"));
    yield* client.execute(HttpClientRequest.get("https://github.com/x/releases/latest"));
    yield* client.execute(HttpClientRequest.get("https://code.comonad.co.uk/releasesX"));
    assert.equal(seen.get("https://code.comonad.co.uk/releases/latest"), "Bearer tok");
    assert.equal(seen.get("https://github.com/x/releases/latest"), undefined);
    assert.equal(seen.get("https://code.comonad.co.uk/releasesX"), undefined);
    assert.strictEqual(authorizeReleaseFeedRequests(base, Option.none()), base);
  }),
);
