// While CoCode Connect is out, a device that renews its login shows a token from CoCode's account
// service (Supabase Auth) to prove it is still signed in.
import {
  SUPABASE_AUTH_AUDIENCE,
  supabaseIssuerFromUrl,
  supabaseJwksUrlFromUrl,
} from "@cocode/shared/auth";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Signature from "effect/crypto/Signature";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Jwks from "effect/jose/Jwks";
import * as Jwt from "effect/jose/Jwt";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import { supabaseUrlConfig } from "./publicConfig.ts";

const KEY_SET_TTL_MS = 60 * 60_000;
// A token can name any key, so an unknown one can't make this ask Supabase Auth over and over.
const UNKNOWN_KEY_REFETCH_MS = 30_000;
const KEY_SET_TIMEOUT = "4 seconds";
const CLOCK_TOLERANCE_MS = 5_000;

const SignInClaims = Schema.Struct({
  sub: Schema.NonEmptyString,
  session_id: Schema.NonEmptyString,
});

export interface LiveSignIn {
  readonly accountId: string;
  /** Names one sign-in on one device. */
  readonly signInId: string;
}

export class AccountSignIn extends Context.Service<
  AccountSignIn,
  {
    /** The sign-in this token proves is live. None if it doesn't, or can't be checked. */
    readonly verify: (token: string) => Effect.Effect<Option.Option<LiveSignIn>>;
  }
>()("cocode/cloud/AccountSignIn") {}

const make = Effect.gen(function* () {
  const httpClient = yield* HttpClient.HttpClient;
  const signature = yield* Signature.Signature;
  const fetchLock = yield* Semaphore.make(1);
  let known: { readonly keySet: Jwks.KeySet; readonly fetchedAt: number } | undefined;

  const loadKeySet = Effect.fnUntraced(function* (jwksUrl: string, kid: string | undefined) {
    const now = yield* Clock.currentTimeMillis;
    if (known !== undefined) {
      const hasKey = known.keySet.keys.some((key) => key.kid === kid);
      if (now - known.fetchedAt < (hasKey ? KEY_SET_TTL_MS : UNKNOWN_KEY_REFETCH_MS)) {
        return known.keySet;
      }
    }
    const keySet = yield* httpClient
      .get(jwksUrl)
      .pipe(
        Effect.flatMap(HttpClientResponse.filterStatusOk),
        Effect.flatMap(HttpClientResponse.schemaBodyJson(Jwks.KeySet)),
        Effect.timeout(KEY_SET_TIMEOUT),
      );
    known = { keySet, fetchedAt: now };
    return keySet;
  });

  return AccountSignIn.of({
    verify: Effect.fn("AccountSignIn.verify")(
      function* (token) {
        const supabaseUrl = yield* supabaseUrlConfig;
        const issuer = supabaseIssuerFromUrl(supabaseUrl);
        const jwksUrl = supabaseJwksUrlFromUrl(supabaseUrl);
        const { protectedHeader } = yield* Jwt.decodeUnverified(token);
        const keySet = yield* fetchLock.withPermits(1)(loadKeySet(jwksUrl, protectedHeader.kid));
        const { claims } = yield* Jwt.verifyWithKeySet(SignInClaims, token, {
          issuer,
          audience: SUPABASE_AUTH_AUDIENCE,
          algorithms: ["ES256", "RS256"],
          requiredClaims: ["sub", "exp"],
          clockTolerance: CLOCK_TOLERANCE_MS,
        }).pipe(
          Effect.provideServiceEffect(Jwks.Jwks, Jwks.makeLocal(keySet)),
          Effect.provideService(Signature.Signature, signature),
        );
        return Option.some<LiveSignIn>({
          accountId: claims.sub.toLowerCase(),
          signInId: claims.session_id,
        });
      },
      Effect.catchCause((cause) =>
        Effect.logWarning("Could not confirm a CoCode account sign-in", { cause }).pipe(
          Effect.as(Option.none<LiveSignIn>()),
        ),
      ),
    ),
  });
});

export const layer = Layer.effect(AccountSignIn, make).pipe(
  Layer.provide(Signature.layerWebCrypto.pipe(Layer.provide(SecureRandom.layerWebCrypto))),
);
