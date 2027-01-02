import { expect, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as TestClock from "effect/testing/TestClock";

import * as AccountSignIn from "./AccountSignIn.ts";

const NOW = 1_800_000_000;
const SUPABASE_URL = "https://supabase.example.test";
const SUPABASE_ISSUER = `${SUPABASE_URL}/auth/v1`;
const SUPABASE_JWKS = `${SUPABASE_ISSUER}/.well-known/jwks.json`;

const makeKey = (kid: string) =>
  Effect.promise(async () => {
    const algorithm = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
    const pair = await crypto.subtle.generateKey(
      { ...algorithm, modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) },
      true,
      ["sign", "verify"],
    );
    const { n, e } = await crypto.subtle.exportKey("jwk", pair.publicKey);
    const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
    return {
      jwk: { kty: "RSA", use: "sig", alg: "RS256", kid, n, e },
      sign: (header: object = {}, claims: object = {}) =>
        Effect.promise(async () => {
          const input = `${encode({ alg: "RS256", kid, typ: "JWT", ...header })}.${encode({
            iss: SUPABASE_ISSUER,
            aud: "authenticated",
            sub: "User_1",
            session_id: "sess_1",
            exp: NOW + 60,
            ...claims,
          })}`;
          const signature = await crypto.subtle.sign(
            algorithm.name,
            pair.privateKey,
            Buffer.from(input),
          );
          return `${input}.${Buffer.from(signature).toString("base64url")}`;
        }),
    };
  });

it.effect("takes only a live sign-in token of this Supabase account service", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(NOW * 1_000);
    const key = yield* makeKey("ins_1");
    const next = yield* makeKey("ins_2");
    const impostor = yield* makeKey("ins_1");
    const requests: Array<string> = [];
    let keys = [key.jwk];
    const layer = AccountSignIn.layer.pipe(
      Layer.provide(
        Layer.succeed(
          HttpClient.HttpClient,
          HttpClient.make((request) => {
            requests.push(request.url);
            return Effect.succeed(HttpClientResponse.fromWeb(request, Response.json({ keys })));
          }),
        ),
      ),
      Layer.provideMerge(
        ConfigProvider.layer(
          ConfigProvider.fromUnknown({
            COCODE_SUPABASE_URL: SUPABASE_URL,
          }),
        ),
      ),
    );
    yield* Effect.gen(function* () {
      const { verify } = yield* AccountSignIn.AccountSignIn;
      const refusedTokens = [
        yield* key.sign({}, { aud: "other" }),
        yield* key.sign({}, { aud: undefined }),
        yield* key.sign({}, { iss: "https://supabase.other.test/auth/v1" }),
        yield* key.sign({}, { exp: NOW - 6 }),
        yield* key.sign({}, { exp: undefined }),
        yield* key.sign({}, { session_id: undefined }),
        yield* impostor.sign(),
        "not-a-token",
      ];
      expect(yield* verify(yield* key.sign())).toEqual(
        Option.some({ accountId: "user_1", signInId: "sess_1" }),
      );
      for (const token of refusedTokens) expect(yield* verify(token)).toEqual(Option.none());
      // However many tokens name a key Supabase doesn't have, it is asked once.
      for (let index = 0; index < 3; index += 1) {
        expect(yield* verify(yield* next.sign())).toEqual(Option.none());
      }
      expect(requests).toEqual([SUPABASE_JWKS]);

      // A new signing key is picked up, and a retired one stops counting.
      keys = [next.jwk];
      yield* TestClock.adjust("30 seconds");
      expect(yield* verify(yield* next.sign())).toEqual(
        Option.some({ accountId: "user_1", signInId: "sess_1" }),
      );
      expect(yield* verify(yield* key.sign())).toEqual(Option.none());
    }).pipe(Effect.provide(layer));
  }),
);
