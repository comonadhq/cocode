import { createRemoteJWKSet, errors as joseErrors, jwtVerify, type JWTVerifyGetKey } from "jose";

import { SUPABASE_AUTH_AUDIENCE } from "./config.ts";

export type SupabaseJwtFailure =
  | "malformed"
  | "expired"
  | "issuer"
  | "audience"
  | "signature"
  | "missing_subject"
  | "not_allowlisted";

export class SupabaseTokenRejected extends Error {
  readonly reason: SupabaseJwtFailure;

  constructor(reason: SupabaseJwtFailure, options?: { cause?: unknown }) {
    super(`Supabase access token rejected (${reason}).`, options);
    this.name = "SupabaseTokenRejected";
    this.reason = reason;
  }
}

export interface VerifiedSupabaseAccessToken {
  readonly sub: string;
}

const jwksByUrl = new Map<string, JWTVerifyGetKey>();

export function supabaseRemoteJwkSet(jwksUrl: string): JWTVerifyGetKey {
  const cached = jwksByUrl.get(jwksUrl);
  if (cached) return cached;
  const created = createRemoteJWKSet(new URL(jwksUrl));
  jwksByUrl.set(jwksUrl, created);
  return created;
}

function failureReason(cause: unknown): SupabaseJwtFailure {
  if (cause instanceof joseErrors.JWTExpired) return "expired";
  if (cause instanceof joseErrors.JWSSignatureVerificationFailed) return "signature";
  if (cause instanceof joseErrors.JWTClaimValidationFailed) {
    if (cause.claim === "iss") return "issuer";
    if (cause.claim === "aud") return "audience";
    return "malformed";
  }
  return "malformed";
}

/**
 * Verifies a Supabase access token against the project JWKS.
 * An empty allowlist rejects every subject.
 */
export async function verifySupabaseAccessToken(input: {
  readonly token: string;
  readonly issuer: string;
  readonly allowedUserIds: ReadonlySet<string>;
  readonly getKey: JWTVerifyGetKey;
  readonly now?: Date;
}): Promise<VerifiedSupabaseAccessToken> {
  let subject: unknown;
  try {
    const verifyOptions =
      input.now === undefined
        ? { issuer: input.issuer, audience: SUPABASE_AUTH_AUDIENCE }
        : { issuer: input.issuer, audience: SUPABASE_AUTH_AUDIENCE, currentDate: input.now };
    const { payload } = await jwtVerify(input.token, input.getKey, verifyOptions);
    subject = payload.sub;
  } catch (cause) {
    throw new SupabaseTokenRejected(failureReason(cause), { cause });
  }
  if (typeof subject !== "string" || subject.length === 0) {
    throw new SupabaseTokenRejected("missing_subject");
  }
  const sub = subject.toLowerCase();
  if (!input.allowedUserIds.has(sub)) {
    throw new SupabaseTokenRejected("not_allowlisted");
  }
  return { sub };
}
