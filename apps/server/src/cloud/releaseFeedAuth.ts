import { BRAND_RELEASES_URL } from "@cocode/shared/brand";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import { CloudCliTokenManager } from "./CliTokenManager.ts";

const RELEASE_ACCESS_TOKEN_ENV = "COCODE_ACCESS_TOKEN";

/** This machine's refreshable CoCode sign-in (`cocode connect`), else COCODE_ACCESS_TOKEN. */
export const resolveReleaseFeedToken = Effect.gen(function* () {
  const manager = yield* Effect.serviceOption(CloudCliTokenManager);
  const fromConnect = Option.isSome(manager)
    ? yield* manager.value.getExisting.pipe(
        Effect.map(Option.map((token) => token.accessToken)),
        Effect.orElseSucceed(() => Option.none<string>()),
      )
    : Option.none<string>();
  if (Option.isSome(fromConnect)) return fromConnect;
  const fromEnv = Option.getOrUndefined(
    yield* Config.String(RELEASE_ACCESS_TOKEN_ENV).pipe(Config.option),
  )?.trim();
  return fromEnv ? Option.some(fromEnv) : Option.none<string>();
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
