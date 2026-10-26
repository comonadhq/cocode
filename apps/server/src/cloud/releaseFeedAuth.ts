import { BRAND_RELEASES_URL } from "@cocode/shared/brand";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { HttpClient, HttpClientRequest } from "effect/http";

import { CloudCliTokenManager } from "./CliTokenManager.ts";

export const RELEASE_ACCESS_TOKEN_ENV = "COCODE_ACCESS_TOKEN";

/** COCODE_ACCESS_TOKEN, else this machine's CoCode sign-in (`cocode connect`). */
export const resolveReleaseFeedToken = Effect.gen(function* () {
  const fromEnv = Option.getOrUndefined(
    yield* Config.String(RELEASE_ACCESS_TOKEN_ENV).pipe(Config.option),
  )?.trim();
  if (fromEnv) return Option.some(fromEnv);
  const manager = yield* Effect.serviceOption(CloudCliTokenManager);
  if (Option.isNone(manager)) return Option.none<string>();
  return yield* manager.value.getExisting.pipe(
    Effect.map(Option.map((token) => token.accessToken)),
    Effect.orElseSucceed(() => Option.none<string>()),
  );
}).pipe(Effect.orElseSucceed(() => Option.none<string>()));

export function authorizeReleaseFeedRequests(
  client: HttpClient.HttpClient,
  token: Option.Option<string>,
): HttpClient.HttpClient {
  if (Option.isNone(token)) return client;
  return HttpClient.mapRequest(client, (request) =>
    request.url.startsWith(`${BRAND_RELEASES_URL}/`)
      ? HttpClientRequest.bearerToken(request, token.value)
      : request,
  );
}

/** Release downloads are for signed-in users only; only the release feed ever sees the token. */
export const withReleaseFeedAuth = Effect.fn("cloud.release_feed.with_auth")(function* (
  client: HttpClient.HttpClient,
) {
  return authorizeReleaseFeedRequests(client, yield* resolveReleaseFeedToken);
});
