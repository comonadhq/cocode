// oxlint-disable effecttsgo/global-date -- jose currentDate is a Date; the instant is the fixed test timestamp.
import { exportJWK, importJWK, SignJWT, type JWTVerifyGetKey } from "jose";
import { describe, expect, it } from "vite-plus/test";

import { SUPABASE_AUTH_AUDIENCE } from "./config.ts";
import {
  supabaseSessionIdFromAccessToken,
  SupabaseTokenRejected,
  verifySupabaseAccessToken,
} from "./jwt.ts";

const ISSUER = "https://rlzaoxidibcvuoizoimh.supabase.co/auth/v1";
const USER_ID = "11111111-1111-4111-8111-111111111111";
const NOW_SECONDS = 1_700_000_000;
const NOW = new Date(NOW_SECONDS * 1000);

async function keyPair() {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify",
  ]);
  const publicJwk = await exportJWK(pair.publicKey);
  publicJwk.alg = "ES256";
  publicJwk.kid = "test";
  const getKey: JWTVerifyGetKey = async () => importJWK(publicJwk, "ES256");
  return { privateKey: pair.privateKey, getKey };
}

async function sign(
  privateKey: CryptoKey,
  claims: {
    sub?: string;
    aud?: string;
    iss?: string;
    exp?: number;
    iat?: number;
    session_id?: string;
  },
) {
  let builder = new SignJWT(
    claims.session_id === undefined ? {} : { session_id: claims.session_id },
  )
    .setProtectedHeader({ alg: "ES256", kid: "test" })
    .setIssuer(claims.iss ?? ISSUER)
    .setAudience(claims.aud ?? SUPABASE_AUTH_AUDIENCE)
    .setIssuedAt(claims.iat ?? NOW_SECONDS)
    .setExpirationTime(claims.exp ?? NOW_SECONDS + 60);
  if (claims.sub !== undefined) builder = builder.setSubject(claims.sub);
  return builder.sign(privateKey);
}

describe("supabaseSessionIdFromAccessToken", () => {
  it("extracts session_id from a compact JWT and returns null otherwise", async () => {
    const { privateKey } = await keyPair();
    const withSession = await sign(privateKey, { sub: USER_ID, session_id: "sess-123" });
    const withoutSession = await sign(privateKey, { sub: USER_ID });
    const emptySession = await sign(privateKey, { sub: USER_ID, session_id: "" });

    expect(supabaseSessionIdFromAccessToken(withSession)).toBe("sess-123");
    expect(supabaseSessionIdFromAccessToken(withoutSession)).toBeNull();
    expect(supabaseSessionIdFromAccessToken(emptySession)).toBeNull();
    expect(supabaseSessionIdFromAccessToken("not-a-jwt")).toBeNull();
    expect(supabaseSessionIdFromAccessToken("a.b.c.d")).toBeNull();
    expect(supabaseSessionIdFromAccessToken("a.!!!.c")).toBeNull();
  });
});

describe("verifySupabaseAccessToken", () => {
  it("accepts an allowlisted authenticated token", async () => {
    const { privateKey, getKey } = await keyPair();
    const token = await sign(privateKey, { sub: USER_ID.toUpperCase() });
    await expect(
      verifySupabaseAccessToken({
        token,
        issuer: ISSUER,
        allowedUserIds: new Set([USER_ID]),
        getKey,
        now: NOW,
      }),
    ).resolves.toEqual({ sub: USER_ID });
  });

  it("rejects an empty allowlist and unknown subjects", async () => {
    const { privateKey, getKey } = await keyPair();
    const token = await sign(privateKey, { sub: USER_ID });
    await expect(
      verifySupabaseAccessToken({
        token,
        issuer: ISSUER,
        allowedUserIds: new Set(),
        getKey,
        now: NOW,
      }),
    ).rejects.toMatchObject({ reason: "not_allowlisted" });
    await expect(
      verifySupabaseAccessToken({
        token,
        issuer: ISSUER,
        allowedUserIds: new Set(["22222222-2222-4222-8222-222222222222"]),
        getKey,
        now: NOW,
      }),
    ).rejects.toBeInstanceOf(SupabaseTokenRejected);
  });

  it("rejects issuer, audience, expiry, and missing subject", async () => {
    const { privateKey, getKey } = await keyPair();
    const cases: Array<[string, { reason: string }]> = [
      [
        await sign(privateKey, { sub: USER_ID, iss: "https://other.example/auth/v1" }),
        { reason: "issuer" },
      ],
      [await sign(privateKey, { sub: USER_ID, aud: "anon" }), { reason: "audience" }],
      [
        await sign(privateKey, { sub: USER_ID, iat: NOW_SECONDS - 70, exp: NOW_SECONDS - 10 }),
        { reason: "expired" },
      ],
      [await sign(privateKey, {}), { reason: "missing_subject" }],
    ];
    for (const [token, expected] of cases) {
      await expect(
        verifySupabaseAccessToken({
          token,
          issuer: ISSUER,
          allowedUserIds: new Set([USER_ID]),
          getKey,
          now: NOW,
        }),
      ).rejects.toMatchObject(expected);
    }
  });
});
