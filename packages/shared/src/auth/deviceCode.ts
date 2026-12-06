import { parseUrl } from "../url.ts";

export const DEVICE_CODE_TTL_MS = 10 * 60 * 1000;
export const DEVICE_POLL_INTERVAL_SECONDS = 5;
const DEVICE_SLOW_DOWN_INCREMENT_SECONDS = 5;

const USER_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export type LoginCodeKind = "device" | "loopback";
export type LoginCodeStatus = "pending" | "approved" | "denied" | "consumed";

export interface ApprovedSession {
  readonly userId: string;
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly expiresIn: number;
}

export interface LoginCodeRecord {
  readonly codeHash: string;
  readonly kind: LoginCodeKind;
  readonly userCode: string | null;
  readonly codeChallenge: string | null;
  readonly status: LoginCodeStatus;
  readonly userId: string | null;
  readonly accessToken: string | null;
  readonly refreshToken: string | null;
  readonly expiresIn: number | null;
  readonly expiresAtEpochMs: number;
  readonly pollIntervalSeconds: number;
  readonly nextPollAtEpochMs: number | null;
}

export interface IssuedDeviceCode {
  readonly deviceCode: string;
  readonly userCode: string;
  readonly record: LoginCodeRecord;
}

export type DevicePollResult =
  | {
      readonly error: "authorization_pending" | "slow_down" | "expired_token" | "access_denied";
      readonly record: LoginCodeRecord;
    }
  | {
      readonly error: null;
      readonly accessToken: string;
      readonly refreshToken: string;
      readonly expiresIn: number;
      readonly record: LoginCodeRecord;
    };

function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

function randomToken(byteLength = 32): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return base64Url(bytes);
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function pkceS256Challenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return base64Url(new Uint8Array(digest));
}

export function normalizeUserCode(value: string): string {
  return value.replace(/[^a-z0-9]/giu, "").toUpperCase();
}

function rawUserCode(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  let code = "";
  for (const byte of bytes) {
    code += USER_CODE_ALPHABET[byte % USER_CODE_ALPHABET.length];
  }
  return code;
}

export function formatUserCode(raw: string): string {
  return `${raw.slice(0, 4)}-${raw.slice(4)}`;
}

function blankRecord(
  input: Pick<LoginCodeRecord, "codeHash" | "kind" | "expiresAtEpochMs"> & Partial<LoginCodeRecord>,
): LoginCodeRecord {
  return {
    userCode: null,
    codeChallenge: null,
    status: "pending",
    userId: null,
    accessToken: null,
    refreshToken: null,
    expiresIn: null,
    pollIntervalSeconds: DEVICE_POLL_INTERVAL_SECONDS,
    nextPollAtEpochMs: null,
    ...input,
  };
}

export async function issueDeviceCode(nowEpochMs: number): Promise<IssuedDeviceCode> {
  const deviceCode = randomToken();
  const raw = rawUserCode();
  const userCode = formatUserCode(raw);
  return {
    deviceCode,
    userCode,
    record: blankRecord({
      codeHash: await sha256Hex(deviceCode),
      kind: "device",
      userCode,
      expiresAtEpochMs: nowEpochMs + DEVICE_CODE_TTL_MS,
    }),
  };
}

function consumed(record: LoginCodeRecord): LoginCodeRecord {
  return { ...record, status: "consumed", accessToken: null, refreshToken: null };
}

export function pollDeviceCode(record: LoginCodeRecord, nowEpochMs: number): DevicePollResult {
  if (
    record.kind !== "device" ||
    nowEpochMs >= record.expiresAtEpochMs ||
    record.status === "consumed"
  ) {
    return { error: "expired_token", record: consumed(record) };
  }
  if (record.status === "denied") {
    return { error: "access_denied", record };
  }
  if (record.nextPollAtEpochMs !== null && nowEpochMs < record.nextPollAtEpochMs) {
    const pollIntervalSeconds = record.pollIntervalSeconds + DEVICE_SLOW_DOWN_INCREMENT_SECONDS;
    return {
      error: "slow_down",
      record: {
        ...record,
        pollIntervalSeconds,
        nextPollAtEpochMs: nowEpochMs + pollIntervalSeconds * 1000,
      },
    };
  }
  const nextPollAtEpochMs = nowEpochMs + record.pollIntervalSeconds * 1000;
  if (
    record.status === "approved" &&
    record.accessToken &&
    record.refreshToken &&
    record.expiresIn !== null
  ) {
    return {
      error: null,
      accessToken: record.accessToken,
      refreshToken: record.refreshToken,
      expiresIn: record.expiresIn,
      record: { ...consumed(record), nextPollAtEpochMs },
    };
  }
  return { error: "authorization_pending", record: { ...record, nextPollAtEpochMs } };
}

export function approveDeviceCode(
  record: LoginCodeRecord,
  session: ApprovedSession,
  nowEpochMs: number,
): LoginCodeRecord | "expired" | "not_pending" {
  if (nowEpochMs >= record.expiresAtEpochMs || record.status === "consumed") return "expired";
  if (record.status !== "pending") return "not_pending";
  return {
    ...record,
    status: "approved",
    userId: session.userId,
    accessToken: session.accessToken,
    refreshToken: session.refreshToken,
    expiresIn: session.expiresIn,
  };
}

export function denyDeviceCode(
  record: LoginCodeRecord,
  nowEpochMs: number,
): LoginCodeRecord | "expired" {
  if (nowEpochMs >= record.expiresAtEpochMs || record.status === "consumed") return "expired";
  if (record.status === "denied") return record;
  return { ...record, status: "denied", accessToken: null, refreshToken: null };
}

export async function issueLoopbackCode(input: {
  readonly nowEpochMs: number;
  readonly codeChallenge: string;
  readonly session: ApprovedSession;
}): Promise<{ readonly code: string; readonly record: LoginCodeRecord }> {
  const code = randomToken();
  return {
    code,
    record: blankRecord({
      codeHash: await sha256Hex(code),
      kind: "loopback",
      codeChallenge: input.codeChallenge,
      status: "approved",
      userId: input.session.userId,
      accessToken: input.session.accessToken,
      refreshToken: input.session.refreshToken,
      expiresIn: input.session.expiresIn,
      expiresAtEpochMs: input.nowEpochMs + DEVICE_CODE_TTL_MS,
    }),
  };
}

export async function redeemLoopbackCode(
  record: LoginCodeRecord,
  verifier: string,
  nowEpochMs: number,
): Promise<
  | {
      readonly ok: true;
      readonly accessToken: string;
      readonly refreshToken: string;
      readonly expiresIn: number;
      readonly record: LoginCodeRecord;
    }
  | { readonly ok: false; readonly error: "invalid_grant"; readonly record: LoginCodeRecord }
> {
  if (
    record.kind !== "loopback" ||
    record.status === "consumed" ||
    nowEpochMs >= record.expiresAtEpochMs
  ) {
    return {
      ok: false,
      error: "invalid_grant",
      record: record.kind === "loopback" ? consumed(record) : record,
    };
  }
  const challenge = await pkceS256Challenge(verifier);
  if (
    record.status !== "approved" ||
    record.codeChallenge !== challenge ||
    !record.accessToken ||
    !record.refreshToken ||
    record.expiresIn === null
  ) {
    return { ok: false, error: "invalid_grant", record };
  }
  return {
    ok: true,
    accessToken: record.accessToken,
    refreshToken: record.refreshToken,
    expiresIn: record.expiresIn,
    record: consumed(record),
  };
}

export function deviceVerificationUrls(
  hostedAppUrl: string,
  userCode: string,
): { readonly verificationUri: string; readonly verificationUriComplete: string } {
  const verificationUri = new URL("/device", hostedAppUrl).toString();
  const complete = new URL("/device", hostedAppUrl);
  complete.searchParams.set("code", userCode);
  return { verificationUri, verificationUriComplete: complete.toString() };
}

export function desktopAuthRedirect(protocol: string): string {
  const scheme = protocol.endsWith(":") ? protocol : `${protocol}:`;
  return `${scheme}//auth/callback`;
}

export type AuthCallback =
  | { readonly kind: "code"; readonly code: string }
  | { readonly kind: "error"; readonly message: string };

export const GOOGLE_SIGN_IN_DID_NOT_FINISH = "Google sign-in did not finish. Try again.";
const GOOGLE_ACCOUNT_NOT_LINKED =
  "This Google account is not linked to a CoCode account. Choose another account and try again.";

const callbackPath = (url: URL) => url.pathname.replace(/\/+$/u, "");

const readAuthError = (params: URLSearchParams): string | undefined => {
  if (!params.has("error") && !params.has("error_description")) return undefined;
  return params.get("error_code") === "signup_disabled"
    ? GOOGLE_ACCOUNT_NOT_LINKED
    : GOOGLE_SIGN_IN_DID_NOT_FINISH;
};

/**
 * The Supabase OAuth result of a URL with the protocol, host and path of `redirectUri`, else null.
 * GoTrue can put the error in the query or the hash, so it reads both.
 * An error `message` is fixed text, never the URL's `error_description`.
 */
export function readAuthCallback(value: string, redirectUri: string): AuthCallback | null {
  const url = parseUrl(value);
  const redirect = parseUrl(redirectUri);
  if (
    url === null ||
    redirect === null ||
    url.protocol !== redirect.protocol ||
    url.host !== redirect.host ||
    callbackPath(url) !== callbackPath(redirect)
  ) {
    return null;
  }
  const message =
    readAuthError(url.searchParams) ?? readAuthError(new URLSearchParams(url.hash.slice(1)));
  if (message !== undefined) return { kind: "error", message };
  const code = url.searchParams.get("code")?.trim();
  return code ? { kind: "code", code } : null;
}
