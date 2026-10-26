import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

import { authorizeReleaseFeedRequests } from "./releaseFeedAuth.ts";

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
