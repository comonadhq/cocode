import { GOOGLE_SIGN_IN_DID_NOT_FINISH, type AuthCallback } from "@cocode/shared/auth";
import { isAuthRetryableFetchError, type SupabaseClient } from "@supabase/supabase-js";

type SupabaseAuth = SupabaseClient["auth"];

interface GoogleSignInFailed {
  readonly kind: "failed";
  readonly message: string;
}

export type GoogleSignInOutcome = { readonly kind: "idle" } | GoogleSignInFailed;

type GoogleSignInStart = { readonly kind: "started"; readonly url: string } | GoogleSignInFailed;

interface GoogleOAuthRedirect {
  readonly redirectTo: string;
  readonly skipBrowserRedirect?: true;
}

export const GOOGLE_SIGN_IN_NOT_STARTED = "Could not start Google sign-in. Try again.";
const OFFLINE = "Could not reach the sign-in service. Check your connection and try again.";

const idle: GoogleSignInOutcome = { kind: "idle" };
const failed = (message: string): GoogleSignInFailed => ({ kind: "failed", message });

export async function requestGoogleSignIn(
  client: { readonly auth: Pick<SupabaseAuth, "signInWithOAuth"> },
  redirect: GoogleOAuthRedirect,
): Promise<GoogleSignInStart> {
  try {
    const { data, error } = await client.auth.signInWithOAuth({
      provider: "google",
      options: { ...redirect, queryParams: { prompt: "select_account" } },
    });
    return error === null ? { kind: "started", url: data.url } : failed(GOOGLE_SIGN_IN_NOT_STARTED);
  } catch {
    return failed(GOOGLE_SIGN_IN_NOT_STARTED);
  }
}

interface ExchangeClient {
  readonly auth: Pick<SupabaseAuth, "exchangeCodeForSession" | "getSession">;
}

const exchanges = new Map<string, Promise<GoogleSignInOutcome>>();

export function completeAuthCallback(
  client: ExchangeClient,
  callback: AuthCallback,
): Promise<GoogleSignInOutcome> {
  if (callback.kind === "error") return Promise.resolve(failed(callback.message));
  const pending = exchanges.get(callback.code);
  if (pending !== undefined) return pending;
  const exchange = exchangeCode(client, callback.code);
  exchanges.set(callback.code, exchange);
  return exchange;
}

async function exchangeCode(client: ExchangeClient, code: string): Promise<GoogleSignInOutcome> {
  try {
    const { error } = await client.auth.exchangeCodeForSession(code);
    if (error === null) return idle;
    const { data } = await client.auth.getSession();
    if (data.session !== null) return idle;
    return failed(isAuthRetryableFetchError(error) ? OFFLINE : GOOGLE_SIGN_IN_DID_NOT_FINISH);
  } catch {
    return failed(GOOGLE_SIGN_IN_DID_NOT_FINISH);
  }
}
