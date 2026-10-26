import { assert, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";

import {
  hostedAppUrlConfig,
  makeCloudCliOAuthConfig,
  makeRelayUrlConfig,
  resolveRelayClientTracingConfig,
} from "./publicConfig.ts";

const provideEnv = (env: Readonly<Record<string, string>>) =>
  Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env })));

it.effect("rejects an insecure runtime relay URL override", () =>
  makeRelayUrlConfig("https://embedded.example.test").pipe(
    provideEnv({ COCODE_RELAY_URL: "http://runtime.example.test" }),
    Effect.flip,
  ),
);

it.effect("rejects malformed or insecure hosted app URLs", () =>
  Effect.gen(function* () {
    for (const value of [
      "code.comonad.co.uk",
      "http://code.comonad.co.uk",
      "https://code.comonad.co.uk/nested",
      "https://code.comonad.co.uk?alias=true",
    ]) {
      const result = yield* hostedAppUrlConfig.pipe(
        provideEnv({ COCODE_HOSTED_APP_URL: value }),
        Effect.result,
      );
      assert.isTrue(Result.isFailure(result), value);
    }
  }),
);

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

it("product opt-out disables relay tracing with either built-in or runtime credentials", () => {
  const fallback = {
    tracesUrl: "https://embedded.example.test/v1/traces",
    tracesDataset: "embedded-dataset",
    tracesToken: "embedded-token",
  };
  const env = {
    COCODE_TELEMETRY_ENABLED: "false",
    COCODE_OTEL_SDK_DISABLED: "false",
  };

  assert.equal(resolveRelayClientTracingConfig(env, fallback), null);
  assert.equal(
    resolveRelayClientTracingConfig(
      {
        ...env,
        COCODE_RELAY_CLIENT_OTLP_TRACES_URL: "https://runtime.example.test/v1/traces",
        COCODE_RELAY_CLIENT_OTLP_TRACES_DATASET: "runtime-dataset",
        COCODE_RELAY_CLIENT_OTLP_TRACES_TOKEN: "runtime-token",
      },
      fallback,
    ),
    null,
  );
});
