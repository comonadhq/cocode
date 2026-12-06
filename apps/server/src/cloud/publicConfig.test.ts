import { assert, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";

import { makeCloudCliOAuthConfig } from "./publicConfig.ts";

const provideEnv = (env: Readonly<Record<string, string>>) =>
  Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env })));

it.effect("points CLI login at the relay and refresh at Supabase", () =>
  Effect.gen(function* () {
    const config = yield* makeCloudCliOAuthConfig({
      supabaseUrlFallback: "https://rlzaoxidibcvuoizoimh.supabase.co",
      supabasePublishableKeyFallback: "sb_publishable_example",
      relayUrlFallback: "https://relay.example.test",
    }).pipe(provideEnv({}));

    assert.deepEqual(config, {
      tokenEndpoint: "https://relay.example.test/cli/oauth/token",
      deviceAuthorizationEndpoint: "https://relay.example.test/cli/device",
      refreshEndpoint:
        "https://rlzaoxidibcvuoizoimh.supabase.co/auth/v1/token?grant_type=refresh_token",
      publishableKey: "sb_publishable_example",
      clientId: "cocode-cli",
      loopbackPort: 34338,
      redirectUri: "http://127.0.0.1:34338/callback",
      scopes: ["openid", "profile", "email", "offline_access"],
    });
  }),
);
