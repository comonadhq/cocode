import { assert, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

import { CloudCliTokenManager, type PersistedToken } from "./CliTokenManager.ts";
import { authorizeReleaseFeedRequests, resolveReleaseFeedToken } from "./releaseFeedAuth.ts";

const resolveWith = (connectToken: Option.Option<PersistedToken>) =>
  resolveReleaseFeedToken.pipe(
    Effect.provide(
      Layer.mergeAll(
        ConfigProvider.layer(ConfigProvider.fromEnv({ env: { COCODE_ACCESS_TOKEN: "env-tok" } })),
        Layer.succeed(
          CloudCliTokenManager,
          CloudCliTokenManager.of({
            get: Effect.die("unused"),
            getExisting: Effect.succeed(connectToken),
            hasCredential: Effect.succeed(Option.isSome(connectToken)),
            store: () => Effect.die("unused"),
            clear: Effect.die("unused"),
          }),
        ),
      ),
    ),
  );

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
