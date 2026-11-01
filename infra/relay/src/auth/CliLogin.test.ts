import { COCODE_CLI_OAUTH_CLIENT_ID } from "@cocode/shared/auth";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";

import * as RelayConfiguration from "../Config.ts";
import * as PgliteRelayDb from "../persistence/pgliteRelayDb.testkit.ts";
import * as CliLogin from "./CliLogin.ts";

const services = Layer.merge(
  RelayConfiguration.layer({
    relayIssuer: "https://relay.example.test",
    apns: null,
    supabaseIssuer: "https://supabase.example.test/auth/v1",
    supabaseJwksUrl: "https://supabase.example.test/auth/v1/.well-known/jwks.json",
    allowedUserIds: new Set(),
    hostedAppUrl: "https://code.example.test",
    apnsDeliveryJobSigningSecret: Redacted.make("unused"),
    cloudMintPrivateKey: Redacted.make("unused"),
    cloudMintPublicKey: "unused",
    managedEndpointBaseDomain: undefined,
    managedEndpointNamespace: undefined,
  }),
  PgliteRelayDb.layerMigrated,
);

const decodeGrant = Schema.decodeUnknownEffect(
  Schema.Struct({
    device_code: Schema.String,
    user_code: Schema.String,
    verification_uri: Schema.String,
    verification_uri_complete: Schema.String,
    expires_in: Schema.Number,
  }),
);

const post = (route: string, form: Record<string, string>) =>
  new Request(`https://relay.example.test${route}`, {
    method: "POST",
    body: new URLSearchParams(form),
  });

describe("CLI device sign-in routes", () => {
  it.effect("start a device sign-in and report it pending on the first poll", () =>
    Effect.gen(function* () {
      const app = yield* Effect.acquireRelease(
        Effect.sync(() =>
          HttpRouter.toWebHandler(
            CliLogin.layer(services).pipe(Layer.provide(HttpServer.layerServices)),
            { disableLogger: true },
          ),
        ),
        (app) => Effect.promise(() => app.dispose()),
      );

      const started = yield* Effect.promise(() =>
        app.handler(post("/cli/device", { client_id: COCODE_CLI_OAUTH_CLIENT_ID })),
      );
      expect(started.status).toBe(200);
      const grant = yield* decodeGrant(yield* Effect.promise(() => started.json()));
      expect(grant.verification_uri).toBe("https://code.example.test/device");
      expect(grant.verification_uri_complete).toBe(
        `https://code.example.test/device?code=${grant.user_code}`,
      );

      const polled = yield* Effect.promise(() =>
        app.handler(
          post("/cli/oauth/token", {
            client_id: COCODE_CLI_OAUTH_CLIENT_ID,
            grant_type: "urn:ietf:params:oauth:grant-type:device_code",
            device_code: grant.device_code,
          }),
        ),
      );
      expect(polled.status).toBe(400);
      expect(yield* Effect.promise(() => polled.json())).toEqual({
        error: "authorization_pending",
      });
    }),
  );
});
