import * as Base64Url from "effect/encoding/Base64Url";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { createRemoteJWKSet, errors as joseErrors, jwtVerify, type JWTVerifyGetKey } from "jose";

import { SUPABASE_AUTH_AUDIENCE } from "./config.ts";

const SupabaseJwtFailure = Schema.Literals([
  "malformed",
  "expired",
  "issuer",
  "audience",
  "signature",
  "missing_subject",
  "not_allowlisted",
]);
export type SupabaseJwtFailure = typeof SupabaseJwtFailure.Type;

export class SupabaseTokenRejected extends Schema.TaggedError<SupabaseTokenRejected>()(
  "SupabaseTokenRejected",
  {
    reason: SupabaseJwtFailure,
    cause: Schema.optionalKey(Schema.Defect()),
  },
) {
  override get message() {
    return `Supabase access token rejected (${this.reason}).`;
  }
}

export interface VerifiedSupabaseAccessToken {
  readonly sub: string;
}

const SupabaseSessionIdPayload = Schema.fromJsonString(
  Schema.Struct({
    session_id: Schema.NonEmptyString,
  }),
);
const decodeSupabaseSessionId = Schema.decodeUnknownOption(SupabaseSessionIdPayload);

/** Reads `session_id` from a Supabase JWT payload without verifying it. Never authorize on this. */
export function supabaseSessionIdFromAccessToken(token: string): string | null {
  const firstDot = token.indexOf(".");
  if (firstDot < 1) return null;
  const secondDot = token.indexOf(".", firstDot + 1);
  if (secondDot <= firstDot + 1) return null;
  if (token.indexOf(".", secondDot + 1) !== -1) return null;
  const decoded = Base64Url.decodeString(token.slice(firstDot + 1, secondDot));
  if (Result.isFailure(decoded)) return null;
  const parsed = decodeSupabaseSessionId(decoded.success);
  return Option.isSome(parsed) ? parsed.value.session_id : null;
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
    throw new SupabaseTokenRejected({ reason: failureReason(cause), cause });
  }
  if (typeof subject !== "string" || subject.length === 0) {
    throw new SupabaseTokenRejected({ reason: "missing_subject" });
  }
  const sub = subject.toLowerCase();
  if (!input.allowedUserIds.has(sub)) {
    throw new SupabaseTokenRejected({ reason: "not_allowlisted" });
  }
  return { sub };
}
