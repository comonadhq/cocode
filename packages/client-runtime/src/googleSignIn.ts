import { GOOGLE_SIGN_IN_DID_NOT_FINISH, type AuthCallback } from "@cocode/shared/auth";
import {
  isAuthRetryableFetchError,
  isAuthSessionMissingError,
  type SupabaseClient,
} from "@supabase/supabase-js";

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

export type SignOutReach = "this-device" | "other-devices";
export type SignOutResult =
  | { readonly kind: "done" }
  | { readonly kind: "failed"; readonly reason: "unreachable" | "other" };

const signOutFailed = (error: unknown): SignOutResult => ({
  kind: "failed",
  reason: isAuthRetryableFetchError(error) ? "unreachable" : "other",
});

interface SignOutClient {
  readonly auth: Pick<SupabaseAuth, "signOut" | "getUser" | "getSession"> & {
    readonly admin: Pick<SupabaseAuth["admin"], "signOut">;
  };
}

async function endThisDevice({ auth }: SignOutClient): Promise<SignOutResult> {
  const { error } = await auth.signOut({ scope: "local" });
  if (error === null) return { kind: "done" };
  if (!isAuthSessionMissingError(error)) return signOutFailed(error);
  // supabase-js keeps a session that the server already ended. Only `getUser` removes it.
  const { error: endedError } = await auth.getUser();
  return isAuthSessionMissingError(endedError) ? { kind: "done" } : signOutFailed(endedError);
}

async function endOtherDevices({ auth }: SignOutClient): Promise<SignOutResult> {
  const { data, error: sessionError } = await auth.getSession();
  if (data.session === null) return signOutFailed(sessionError);
  // `auth.signOut` drops a 401, 403 or 404. This call returns it, and needs only the person's token.
  const { error } = await auth.admin.signOut(data.session.access_token, "others");
  return error === null ? { kind: "done" } : signOutFailed(error);
}

/** Resolves for every outcome. A failed or rejected call never reads as done. */
export async function endSession(
  client: SignOutClient,
  reach: SignOutReach,
): Promise<SignOutResult> {
  try {
    return await (reach === "this-device" ? endThisDevice(client) : endOtherDevices(client));
  } catch (error) {
    return signOutFailed(error);
  }
}
